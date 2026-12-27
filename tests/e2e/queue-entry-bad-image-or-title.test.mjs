/* extension#87. An entry of the stored queue that has a request and is broken somewhere else.

   An entry that has a request is a save, whatever else of it is odd (extension#85): it may be somebody's save, so
   it is never dropped. The extension never writes a broken one. When one is in what is stored all the same, the
   worker of v1.4.7 throws in two places, and what is thrown holds up saves that are in order:

     - its picture (`image`) is not a picture. While it waits, the size of the queue cannot be counted, so a save
       that is pressed cannot be put in the queue; and when the picture's bytes cannot be made from what is stored,
       the sending of the queue fails at it, every time, and the saves behind it are never sent.
     - the title of its request is not a text. When the core has refused it, its line among the saves that were
       not saved and what is said about it cannot be made: it gets neither, and nor does a save behind it that
       was refused in the same sending.

   In a real Chromium with the unpacked test build, against the fake core on this machine. The first three cases
   are the failing controls (they are red on v1.4.7):

     1  not connected; an entry whose picture is a record with nothing in it waits. The button is pressed on a
        page: the pressed save waits behind it, the page says that it waits to be connected, the entry is the
        record it was, nothing is thrown.
     2  connected; an entry whose picture cannot be decoded, in front of a save. The queue is sent: the save
        reaches the core once under its key and the queue is empty; the entry is said to be not saved and has
        its line; nothing is thrown.
     3  connected; an entry whose title is a number, a save the core refuses for another reason, and a save. The
        queue is sent: the save reaches the core once; each of the two the core refused is said to be not saved
        and has its line; nothing is thrown.

   What the cases after them hold is said in front of them.

   The worker is ended the way the browser ends it, and the next thing that happens starts a new one; that is done
   only while this browser is not connected, so a worker that has just started sends nothing. What is put into
   what is stored is put there by a page of the extension that is not the worker, as if it had been there before.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`). Made-up titles, addresses and bytes only (example.com); nothing but
   127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
const HOUR = 60 * 60 * 1000;

let backend, site, context, id, profile, aside, options, lang;

/** never throws and never hangs: for the tidy-up */
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the browser and the worker */

/** `step`, or an error that says what was not done in time */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
/** whether this worker answers; one that is being ended may never do */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if the browser put it to sleep, from the page that stands aside. */
async function sw() {
  await within('waking the worker', 8000, aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
}
/** Nothing reaches the desktop: what would be shown as a system notification is noted instead. */
const QUIET = () => {
  if (globalThis.keQuiet) return;
  globalThis.keQuiet = true;
  chrome.notifications.create = async (...args) => {
    const message = args.find((a) => a && typeof a === 'object')?.message ?? '';
    const { keWouldNotify = [] } = await chrome.storage.session.get('keWouldNotify');
    await chrome.storage.session.set({ keWouldNotify: [...keWouldNotify, message] });
    return 'not-shown';
  };
};
/** Every write of the worker to what is stored is counted where it is made, by the names it writes: so also one
    that would write what is there already. Gone with the worker, so a count is only compared within one worker. */
const COUNT = () => {
  if (globalThis.keSets) return;
  globalThis.keSets = [];
  const set = chrome.storage.local.set.bind(chrome.storage.local);
  chrome.storage.local.set = (items, ...rest) => {
    if (items && typeof items === 'object') globalThis.keSets.push(...Object.keys(items));
    return set(items, ...rest);
  };
};
/** What is thrown in the worker and caught by nothing is noted, from here on. Gone with the worker. */
const THROWN = () => {
  if (globalThis.keThrown) return;
  globalThis.keThrown = [];
  self.addEventListener('unhandledrejection', (e) => void globalThis.keThrown.push(String(e.reason)));
  self.addEventListener('error', (e) => void globalThis.keThrown.push(String(e.error ?? e.message)));
};
const inWorker = (fn, arg) =>
  within('a step in the worker', 40000, (async () => {
    const worker = await sw();
    await worker.evaluate(QUIET);
    await worker.evaluate(COUNT);
    await worker.evaluate(THROWN);
    return worker.evaluate(fn, arg);
  })());
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
/** what was thrown in this worker and caught by nothing, since it was last asked to forget */
const thrown = () => inWorker(() => [...globalThis.keThrown]);
/** the queue is looked at again, by the worker that is there: awake, and with what it would say noted */
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online')));
/** a word only this worker knows: another worker (one that started since) does not have it */
const sameWorker = async (word) => (word === undefined ? inWorker(() => (globalThis.keWord ??= crypto.randomUUID())) : (await inWorker(() => globalThis.keWord ?? null)) === word);

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored and
   the mark are read, and the worker is woken, without the options page being there and without the worker being
   asked. It also notes every change of the stored queue and of the stored lines the browser tells of, whole. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  await aside.evaluate(() => {
    window.keChanges = { queue: [], notSaved: [] };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const name of ['queue', 'notSaved']) if (name in changes) window.keChanges[name].push(changes[name].newValue ?? null);
    });
  });
}
/** what is stored under `key`, as it is (null when there is nothing) */
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k] ?? null, key);
const kept = async () => (await stored('notSaved')) ?? [];
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** every change of what is stored under `name` since the last `forget`: what was stored after each */
const written = (name) => aside.evaluate((n) => window.keChanges[n], name);
const forget = () => aside.evaluate(() => void (window.keChanges = { queue: [], notSaved: [] }));
/** Something is put into what is stored as it is given, by this page and not by the worker: as if it had been
    there before. */
const seed = (items) => aside.evaluate((i) => chrome.storage.local.set(i), items);

/** the worker ended the way the browser ends it; the next thing that happens starts a new one */
async function stopWorker() {
  const before = await sameWorker();
  const cdp = await context.newCDPSession(aside);
  try {
    const { targetInfos } = await cdp.send('Target.getTargets');
    const target = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
    assert.ok(target, 'the worker is there to be stopped');
    await cdp.send('Target.closeTarget', { targetId: target.targetId });
  } finally {
    await cdp.detach().catch(() => {});
  }
  await sleep(500);
  await until('the worker to be gone', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return false;
    return true;
  }, 8000);
  return before;
}
/** A new worker: the one that is there is ended, and a message that asks nothing of it starts the next. */
async function aNewWorker() {
  const before = await stopWorker();
  await aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  assert.equal(await sameWorker(before), false, 'a worker that does not know the one before it');
}

/* ---------------------------------------------------------------- the options page: only to connect */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
async function closeOptions() {
  for (const p of context.pages().filter((p) => p.url().startsWith(OPTIONS()))) await p.close();
  options = null;
}
const view = () => options.locator('#connection').getAttribute('data-view');
const code = async () => ((await options.locator('#code').textContent()) ?? '').trim();
/** This browser is connected, by an options page that is closed again: nothing but what a case names looks at the
    queue afterwards. */
async function connected() {
  if (await stored('credential')) return;
  options = await context.newPage();
  await options.goto(OPTIONS());
  await options.waitForLoadState();
  await until('the connect view', async () => (await view()) === 'connect');
  const fresh = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()) ? code() : null));
  assert.equal((await backend.approve(fresh)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
  await closeOptions();
}
/** The connection is taken out of what is stored by hand, and `again` puts it back as it was: while it is out,
    what waits is not sent, so the only thing that touches the queue is the read of it. */
async function notConnected() {
  const connection = await aside.evaluate(() => chrome.storage.local.get(['credential', 'device']));
  assert.ok(connection.credential && connection.device, 'connected before this step');
  await aside.evaluate(() => chrome.storage.local.remove(['credential', 'device']));
  return { again: () => seed(connection) };
}

/* ---------------------------------------------------------------- what the core is given, and what is said */

/** everything the core was sent from the request numbered `from` on: [method, path, key, body] */
const heard = (from) => backend.fake.state.requests.slice(from).map((r) => [r.method, r.path, r.headers['idempotency-key'] ?? null, Buffer.isBuffer(r.body) ? `${r.body.length} bytes` : (r.body ?? null)]);
/** of that, the saves: [key, body] */
const saves = (from) => heard(from).filter(([method, path]) => method === 'POST' && path === '/v1/items').map(([, , key, body]) => [key, body]);
/** a word of the interface, as the browser gives it */
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);
/** what a save that ended without being saved leaves and says: the lines, the mark, what is handed to a notification */
const said = async () => ({ lines: await kept(), mark: await mark(), notified: await wouldNotify() });
const NOTHING_SAID = { lines: [], mark: '', notified: [] };

/** a save as the extension queues one (made up) */
const aSave = (n, more = {}) => ({ key: `made-up-87-save-${n}`, request: { kind: 'link', url: `https://example.com/made-up-87-${n}`, title: `编造的一页 ${n}`, entry: 'toolbar' }, at: Date.now() - HOUR, ...more });

/** every case starts from the same place: connected, the core there, nothing waiting, no line, no mark, nothing
    noted, no options page */
async function fromTheStart() {
  backend.fake.state.stillWorking = false;
  backend.fake.state.inFront = null;
  await closeOptions();
  await until(
    'nothing to wait and no line',
    async () => {
      await inWorker(() => chrome.storage.local.remove(['queue', 'notSaved']));
      await sleep(400); // a look at the queue that was under way may have written it back
      return (await stored('queue')) === null && (await kept()).length === 0;
    },
    20000,
  );
  await connected();
  await until('no mark', async () => (await mark()) === '', 8000);
  await inWorker(async () => {
    await chrome.storage.session.remove('keWouldNotify');
    globalThis.keThrown.length = 0;
  });
  await forget();
}

before(async () => {
  backend = await startBackend();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext87-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* extension#95: the page the browser opens by itself when the extension is installed is waited for first, until it
     is there and has loaded, as options-shown-again.test.mjs, options-queue-change.test.mjs and
     queued-selection.test.mjs do; only then is the page that stands aside opened. The browser opens that options
     page in the page that is in front when that page is still blank: a page of ours that was opened before it was
     taken for it, and its going to the manifest then ended, once, as "Navigation to …/manifest.json is interrupted
     by another navigation to …/options.html". The options page is not used */
  const first = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await first.waitForLoadState();
  await standAside();
  await closeOptions();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   site (when a case started one), the core, the profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.stillWorking = false;
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- what the cases put into the queue */

/** what stands where a picture's SHA-256 stands (made up: it is the hash of nothing) */
const SHA = 'ab'.repeat(32);
/** a picture as the extension queues one, with `image` as the case gives it (made up) */
const aPicture = (n, image) => ({ key: `made-up-87-picture-${n}`, request: { kind: 'image', url: `https://example.com/made-up-87-picture-${n}`, title: `编造的一张图 ${n}`, entry: 'context-menu' }, image, at: Date.now() - 2 * HOUR });
/** how often the core was sent the save under `key`, from the request numbered `from` on */
const atCore = (from, key) => saves(from).filter(([k]) => k === key).length;
/** what the sending of the queue left: how often the save in order reached the core, what is stored, what was
    thrown in the worker, whose lines there are, how many sentences were handed to a notification, the mark */
const left = async (from, good) => ({ goodAtCore: atCore(from, good.key), stored: await stored('queue'), thrown: await thrown(), lines: (await kept()).map((l) => l.key), notified: (await wouldNotify()).length, mark: await mark() });
/** the queue is put into what is stored and sent by the worker that is there; then what that left */
async function sentAndLeft(queue, good, from, ends) {
  await inWorker(() => {}); // awake, and what it would say and what it throws are noted, before anything is there to be sent
  await seed({ queue });
  await wake();
  await until('the save in order at the core', () => atCore(from, good.key) > 0, 6000).catch(() => {});
  await until('what is said', async () => (await wouldNotify()).length >= ends, 4000).catch(() => {});
  await sleep(500);
  return left(from, good);
}

/* ---------------------------------------------------------------- 1 */

test('not connected, and an entry whose picture is not a picture (a record with nothing in it) waits in the queue. The button is pressed on a page: the pressed save waits behind the entry, the page says that it waits to be connected, the entry is the record it was, nothing is sent and nothing is thrown in the worker (extension#87)', T, async () => {
  await fromTheStart();
  site = await startSite();
  const address = `${site.url}/pressed-87`;
  const bad = aPicture(1, {});
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  const page = await context.newPage();
  let read;
  try {
    await inWorker(() => {}); // awake, and what it throws is noted
    await seed({ queue: [bad] });
    await sleep(300);
    await page.goto(address);
    await page.bringToFront();
    const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
    await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
    await until('the pressed save to wait', async () => ((await stored('queue')) ?? []).length > 1, 6000).catch(() => {});
    await sleep(300);
    const queue = (await stored('queue')) ?? [];
    const sentence = await page.locator('#keepessence-toast .text').textContent({ timeout: 5000 }).catch(() => null);
    read = { first: queue[0] ?? null, behind: queue.slice(1).map((e) => e?.request?.url ?? null), sentence, sent: saves(from), thrown: await thrown() };
  } finally {
    await quietly(() => page.close());
    await closeOptions(); // a press while not connected opens the options page
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
    await quietly(() => site?.close());
    site = null;
  }
  console.log(`# found, a press while an entry whose picture is not a picture waits, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    { first: bad, behind: [address], sentence: await word('not_connected'), sent: [], thrown: [] },
    'the pressed save waits behind the entry, which is the record it was; the page says that the save waits to be connected; nothing is sent and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 2 */

test('connected, and an entry whose picture cannot be decoded (the rest of the picture is as a picture is) is in what is stored, in front of a save. The queue is sent: the save reaches the core once under its key and the queue is empty; the entry is said to be not saved, once, and has its line; the mark is there; nothing is thrown in the worker (extension#87)', T, async () => {
  await fromTheStart();
  const bad = aPicture(2, { base64: '***', sha256: SHA, bytes: 12, content_type: 'image/webp' });
  const good = aSave(2);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    read = await sentAndLeft([bad, good], good, from, 1);
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, an entry whose picture cannot be decoded in front of a save, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    { goodAtCore: 1, stored: [], thrown: [], lines: [bad.key], notified: 1, mark: '!' },
    'the save behind the entry reaches the core once and the queue is empty; the entry is said to be not saved, once, and has its line; nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 3 */

test('connected, and what is stored holds an entry whose title is not a text (a number), then a save the core refuses for another reason (a link without an address), then a save. The queue is sent: the save reaches the core once under its key and the queue is empty; each of the two the core refused is said to be not saved, once, and has its line, in their order; the mark is there; nothing is thrown in the worker (extension#87)', T, async () => {
  await fromTheStart();
  const bad = { key: 'made-up-87-title-is-a-number', request: { kind: 'link', url: 'https://example.com/made-up-87-title?n=1', title: 2024, entry: 'toolbar' }, at: Date.now() - 2 * HOUR };
  const refusedToo = { key: 'made-up-87-link-without-address', request: { kind: 'link', title: '编造的没有地址的一页', entry: 'toolbar' }, at: Date.now() - HOUR };
  const good = aSave(3);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    read = await sentAndLeft([bad, refusedToo, good], good, from, 2);
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, an entry whose title is a number, a save the core refuses, a save, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    { goodAtCore: 1, stored: [], thrown: [], lines: [bad.key, refusedToo.key], notified: 2, mark: '!' },
    'the save reaches the core once and the queue is empty; each of the two the core refused is said to be not saved, once, and has its line; nothing is thrown',
  );
});

/* ================================================================ the cases after the controls

     4  connected; every kind of picture that is not a picture, each an entry of one queue, and a save behind them.
        The queue is sent: the save reaches the core once and the queue is empty; every entry is said to be not
        saved, once, in its order, and has its line; no bytes are uploaded. The ones whose upload the core is
        asked for as the entry has it are refused by the core, with the core's words; the ones whose bytes cannot
        be made are ended here, with the words for a picture that cannot be read.
     5  not connected; every kind waits. When the browser starts, when the extension is updated and when the queue
        is looked at, nothing is written and each entry is the record it was (none is dropped). The button is
        pressed: the pressed save waits behind them all.
     6  connected; every kind of title that is not a text, and a save behind them. The core refuses each: each has
        its line, without a title, and is said to be not saved; the options page shows the address of each up to
        its "?" as a link, and its words for an item with no title where there is no web address.
     7  the core still works on the key at the sixth 409 in a row and the title is not a text: the save is given up
        and named by the host of its address, or by the sentence without a name; each has its line.
     8  a picture that is in order, queued, is sent as before: its bytes are uploaded and it is saved. */
import { createHash } from 'node:crypto';
import { contract } from './helpers.mjs';

/** the contract's sentence for a save that was not saved, with its reason */
const notSavedSays = (reason) => contract['x-shared-rules'].save_messages.failed[lang].replace('{reason}', reason);
/** the fake core's sentence for a request it cannot take as it is (400 `bad_request`) */
const MALFORMED = () => ({ zh: '请求不对。', en: 'The request is malformed.' })[lang];
/** how often this worker wrote `name` since its writes are counted (`COUNT`) */
const sets = (name) => inWorker((n) => globalThis.keSets.filter((k) => k === n).length, name);
/** the browser's own events, raised in the worker that is there: the browser is not started again and no extension
    is installed over another */
const theBrowserStarts = () => inWorker(() => void chrome.runtime.onStartup.dispatch());
const theExtensionIsUpdated = () => inWorker(() => void chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.7' }));
/** what the core was asked about pictures and saves, from the request numbered `from` on: "METHOD path", an asset's
    own name left out */
const asked = (from) => heard(from).map(([method, path]) => `${method} ${path.replace(/asset_[0-9a-f]+/, 'ID')}`).filter((line) => /\/v1\/assets|\/upload\/|\/v1\/items/.test(line));
/** the queue is put into what is stored and sent by the worker that is there; `ends` sentences are waited for */
async function sent(queue, good, from, ends) {
  await inWorker(() => {}); // awake, and what it would say and what it throws are noted, before anything is there to be sent
  await seed({ queue });
  await wake();
  await until('the save in order at the core', () => atCore(from, good.key) > 0, 15000).catch(() => {});
  await until('what is said', async () => (await wouldNotify()).length >= ends, 15000).catch(() => {});
  await sleep(500);
  return left(from, good);
}
/** the rest of a picture as a picture has it, around what the case puts as its `base64` */
const around = (base64) => ({ base64, sha256: SHA, bytes: 12, content_type: 'image/webp' });
/** Every kind of picture that is not a picture: [what it is, what stands as `image`, who ends the save: the core,
    which refuses what it is asked, or the worker here, which cannot make the bytes]. The same kinds as
    tests/unit/bad-image-or-title.test.ts. */
const NOT_PICTURES = [
  ['a record with nothing in it', {}, 'core'],
  ['a text', 'made-up', 'core'],
  ['an empty text', '', 'core'],
  ['true', true, 'core'],
  ['false', false, 'core'],
  ['a number', 5, 'core'],
  ['zero', 0, 'core'],
  ['a list', [], 'core'],
  ['a list that holds a picture', [around('AAAA')], 'core'],
  ['a picture without base64', { sha256: SHA, bytes: 12, content_type: 'image/webp' }, 'here'],
  ['its base64 is null', around(null), 'here'],
  ['its base64 is a number', around(5), 'here'],
  ['its base64 is true', around(true), 'here'],
  ['its base64 is a record', around({}), 'here'],
  ['its base64 is a list', around(['AAAA']), 'here'],
  ['its base64 cannot be decoded', around('***'), 'here'],
  ['its base64 is cut off', around('AAAAA'), 'here'],
];
/** Every kind of title that is not a text: [what it is, what stands as `title`]. */
const NOT_TITLES = [
  ['a number', 2024],
  ['zero', 0],
  ['true', true],
  ['false', false],
  ['a record', { text: '编造的标题' }],
  ['a list', []],
  ['a list of texts', ['编造的', '标题']],
];
/** a line as it is kept, without its time */
const timeless = (lines) => lines.map(({ at: _, ...rest }) => rest);

/* ---------------------------------------------------------------- 4 */

test('connected, and every kind of picture that is not a picture is in what is stored, each an entry of its own, with a save behind them. The queue is sent: the save reaches the core once and the queue is empty; each entry is said to be not saved, once, in its order, and has its line; the core`s words where the core refused it, the words for a picture that cannot be read where its bytes cannot be made; no bytes are uploaded; nothing is thrown', T, async () => {
  await fromTheStart();
  const bad = NOT_PICTURES.map(([, image], i) => aPicture(10 + i, image));
  const good = aSave(4);
  const from = backend.fake.state.requests.length;
  let read, sentences, lines, requests;
  try {
    read = await sent([...bad, good], good, from, bad.length);
    sentences = await wouldNotify();
    lines = timeless(await kept());
    requests = asked(from);
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  const here = notSavedSays(await word('why_image'));
  const core = notSavedSays(MALFORMED());
  console.log(`# found, every kind of picture that is not a picture, sent, interface ${lang}: ${JSON.stringify({ ...read, lines: read.lines.length, sentences: [...new Set(sentences)], requests: requests.reduce((n, line) => ({ ...n, [line]: (n[line] ?? 0) + 1 }), {}) })}`);
  assert.deepEqual(read, { goodAtCore: 1, stored: [], thrown: [], lines: bad.map((e) => e.key), notified: bad.length, mark: '!' }, 'the save reaches the core once and the queue is empty; each entry has its line and is said once; nothing is thrown');
  assert.deepEqual(sentences, NOT_PICTURES.map(([, , who]) => (who === 'here' ? here : core)), 'each in its order: the core`s words where the core refused it, the words for a picture that cannot be read where the bytes cannot be made');
  assert.deepEqual(lines, bad.map((e) => ({ key: e.key, title: e.request.title, url: e.request.url })), 'each line holds the title and the address of its save');
  assert.equal(requests.filter((line) => line.startsWith('PUT ')).length, 0, 'no bytes were uploaded');
  assert.equal(requests.filter((line) => line === 'POST /v1/assets').length, NOT_PICTURES.filter(([, image]) => image).length, 'an upload was asked for every picture that is something, as the entry has it');
  assert.equal(requests.filter((line) => line === 'POST /v1/items').length, 1 + NOT_PICTURES.filter(([, image]) => !image).length, 'the save in order, and the entries whose picture is nothing: their request went out without a picture and the core refused it');
});

/* ---------------------------------------------------------------- 5 */

test('not connected, and every kind of picture that is not a picture waits in the queue. When the browser starts, when the extension is updated and when the queue is looked at, the worker writes nothing and each entry is the record it was: none is dropped. The button is pressed on a page: the pressed save waits behind them all, and the page says that it waits to be connected; nothing is sent, nothing is thrown, nothing is said', T, async () => {
  await fromTheStart();
  site = await startSite();
  const address = `${site.url}/pressed-while-they-wait-87`;
  const queue = NOT_PICTURES.map(([, image], i) => aPicture(30 + i, image));
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  const page = await context.newPage();
  let quiet, pressed;
  try {
    await inWorker(() => {});
    await seed({ queue });
    await sleep(300);
    await forget();
    const before = await sets('queue');
    await theBrowserStarts();
    await theExtensionIsUpdated();
    await wake();
    await sleep(800);
    quiet = { writes: (await sets('queue')) - before, changes: await written('queue'), stored: await stored('queue') };
    await page.goto(address);
    await page.bringToFront();
    const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
    await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
    await until('the pressed save to wait', async () => ((await stored('queue')) ?? []).length > queue.length, 8000).catch(() => {});
    await sleep(300);
    const now = (await stored('queue')) ?? [];
    const sentence = await page.locator('#keepessence-toast .text').textContent({ timeout: 5000 }).catch(() => null);
    pressed = { waiting: now.slice(0, queue.length), behind: now.slice(queue.length).map((e) => e?.request?.url ?? null), sentence, sent: saves(from), thrown: await thrown(), ...(await said()) };
  } finally {
    await quietly(() => page.close());
    await closeOptions(); // a press while not connected opens the options page
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
    await quietly(() => site?.close());
    site = null;
  }
  console.log(`# found, every kind of picture that is not a picture waits, not connected, interface ${lang}: ${JSON.stringify({ quiet: { ...quiet, stored: quiet.stored?.length }, pressed: { ...pressed, waiting: pressed.waiting.length } })}`);
  assert.deepEqual(quiet, { writes: 0, changes: [], stored: queue }, 'nothing is written, and each entry is the record it was');
  assert.deepEqual(pressed, { waiting: queue, behind: [address], sentence: await word('not_connected'), sent: [], thrown: [], ...NOTHING_SAID }, 'the pressed save waits behind them all; the page says that it waits to be connected; nothing is sent, thrown or said');
});

/* ---------------------------------------------------------------- 6 */

test('connected, and what is stored holds an entry for every kind of title that is not a text, one more that has no web address, and a save behind them. The queue is sent and the core refuses each of them: each has its line, without a title, and is said to be not saved, once, in its order; the save reaches the core once; the options page shows each address up to its "?" as a link to the whole address, and its words for an item with no title where there is no web address; nothing is thrown, in the worker or on the page', T, async () => {
  await fromTheStart();
  const withAddress = NOT_TITLES.map(([, title], i) => ({ key: `made-up-87-title-${i}`, request: { kind: 'link', url: `https://example.com/made-up-87-title-${i}?step=2#part-3`, title, entry: 'toolbar' }, at: Date.now() - 2 * HOUR }));
  const without = { key: 'made-up-87-title-no-address', request: { kind: 'text', text: '编造的一段选中的字', title: 2024, entry: 'context-menu' }, at: Date.now() - 2 * HOUR };
  const bad = [...withAddress, without];
  const good = aSave(6);
  const from = backend.fake.state.requests.length;
  const pageThrew = [];
  let read, sentences, lines, shown;
  try {
    read = await sent([...bad, good], good, from, bad.length);
    sentences = await wouldNotify();
    lines = timeless(await kept());
    options = await context.newPage();
    await options.addInitScript(() => {
      window.keThrown = [];
      window.addEventListener('unhandledrejection', (e) => void window.keThrown.push(String(e.reason)));
      window.addEventListener('error', (e) => void window.keThrown.push(String(e.error ?? e.message)));
    });
    options.on('pageerror', (e) => void pageThrew.push(String(e)));
    await options.goto(OPTIONS());
    await options.waitForLoadState();
    await until('the lines on the page', async () => (await options.locator('#not-saved-list li').count()) >= bad.length, 10000).catch(() => {});
    shown = {
      head: ((await options.locator('#not-saved-line').textContent()) ?? '').trim(),
      next: ((await options.locator('#not-saved-next').textContent()) ?? '').trim(),
      rows: await options.locator('#not-saved-list li').evaluateAll((rows) => rows.map((row) => [row.firstElementChild.tagName, row.firstElementChild.textContent, row.firstElementChild.getAttribute('href')])),
      thrown: [...(await options.evaluate(() => window.keThrown)), ...pageThrew],
    };
  } finally {
    await closeOptions();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, every kind of title that is not a text, refused by the core, interface ${lang}: ${JSON.stringify({ ...read, sentences: [...new Set(sentences)], lines, shown })}`);
  assert.deepEqual(read, { goodAtCore: 1, stored: [], thrown: [], lines: bad.map((e) => e.key), notified: bad.length, mark: '!' }, 'the save reaches the core once and the queue is empty; each refused entry has its line and is said once; nothing is thrown');
  assert.deepEqual(sentences, bad.map(() => notSavedSays(MALFORMED())), 'each is said to be not saved, with what the core said');
  assert.deepEqual(lines, [...withAddress.map((e) => ({ key: e.key, url: e.request.url })), { key: without.key }], 'each line holds the key and the address, and no title');
  assert.deepEqual(
    shown,
    {
      head: await word('opt_not_saved', String(bad.length)),
      next: await word('opt_not_saved_next'),
      rows: [...withAddress.map((e) => ['A', e.request.url.replace(/\?.*$/, ''), e.request.url]), ['SPAN', await word('opt_not_saved_untitled'), null]],
      thrown: [],
    },
    'the page shows each address up to its "?" as a link to the whole address, and its words for an item with no title where there is no web address; nothing is thrown on the page',
  );
});

/* ---------------------------------------------------------------- 7 */

test('the core still works on the key at the sixth 409 in a row, and the title of the save is not a text: the save is given up, has its line without a title, and is named in what is said by the host of its address; one that has no address either is said with the sentence that names nothing; the save behind them waits its two minutes; nothing is thrown', T, async () => {
  await fromTheStart();
  const now = Date.now();
  const fifth = { busy: { times: 5, until: now - 1000 }, reached: true };
  const held = { key: 'made-up-87-held-title-is-a-number', request: { kind: 'link', url: 'https://example.com/made-up-87-held?x=1', title: 2024, entry: 'toolbar' }, at: now - 2 * HOUR, ...fifth };
  const heldToo = { key: 'made-up-87-held-no-address', request: { kind: 'text', text: '编造的一段选中的字', title: true, entry: 'context-menu' }, at: now - 2 * HOUR, ...fifth };
  const good = aSave(7);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    backend.fake.state.stillWorking = true;
    await inWorker(() => {});
    await seed({ queue: [held, heldToo, good] });
    await wake();
    await until('what is said', async () => (await wouldNotify()).length >= 2, 15000).catch(() => {});
    await sleep(500);
    read = {
      stored: ((await stored('queue')) ?? []).map((e) => [e.key, e.busy?.times ?? null, e.reached ?? null]),
      lines: timeless(await kept()),
      sentences: await wouldNotify(),
      thrown: await thrown(),
      mark: await mark(),
      atCore: [held, heldToo, good].map((e) => atCore(from, e.key)),
    };
  } finally {
    backend.fake.state.stillWorking = false;
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, given up at the sixth 409 with a title that is not a text, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    {
      stored: [[good.key, 1, true]],
      lines: [{ key: held.key, url: held.request.url }, { key: heldToo.key }],
      sentences: [await word('gave_up_busy', 'example.com'), await word('gave_up_busy_unnamed')],
      thrown: [],
      mark: '!',
      atCore: [1, 1, 1],
    },
    'each given up with its line, without a title; named by the host of its address, or not named; the save behind them waits; nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 8 */

test('a picture that is in order, queued, is sent as before: the upload is asked for, its bytes are uploaded as they were made, the upload is completed and the picture is saved; the save behind it reaches the core; the queue is empty; nothing is said and nothing is thrown', T, async () => {
  await fromTheStart();
  /* a picture as the extension prepares one: a WebP this browser made, with the number of its bytes and their sum */
  const base64 = await aside.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const g = canvas.getContext('2d');
    g.fillStyle = '#1e6ac8';
    g.fillRect(0, 0, 8, 8);
    const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/webp', 1));
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  });
  const data = Buffer.from(base64, 'base64');
  const entry = aPicture(8, { base64, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, content_type: 'image/webp' });
  const good = aSave(8);
  const from = backend.fake.state.requests.length;
  let read, requests, held;
  try {
    read = await sent([entry, good], good, from, 0);
    requests = asked(from);
    const item = backend.fake.state.items.find((i) => i.request.url === entry.request.url);
    const asset = item ? backend.fake.state.assets.get(item.request.asset_id) : null;
    held = { saved: !!item, kind: item?.request.kind ?? null, stored: asset?.stored ?? null, sameBytes: asset?.data ? Buffer.compare(asset.data, data) === 0 : null };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, a picture that is in order, sent, interface ${lang}: ${JSON.stringify({ ...read, requests, held, bytes: data.length })}`);
  assert.deepEqual(read, { goodAtCore: 1, stored: [], thrown: [], lines: [], notified: 0, mark: '' }, 'both are sent and the queue is empty; nothing is said and nothing is thrown');
  assert.deepEqual(requests, ['POST /v1/assets', 'PUT /upload/ID', 'POST /v1/assets/ID/complete', 'POST /v1/items', 'POST /v1/items'], 'the upload is asked for, the bytes are uploaded, the upload is completed, the picture is saved; then the save behind it');
  assert.deepEqual(held, { saved: true, kind: 'image', stored: true, sameBytes: true }, 'the core holds the picture, and its bytes are the bytes it was made of');
});

/* ================================================================ extension#93: a save that has no key, or whose key is not a text

   An entry that has a request is a save whatever its key is (extension#85), and the extension never writes one
   without a key or with a key that is not a text. When one is in what is stored all the same, v1.4.8 sends it with
   its key as it is: a save without a key goes out under the head `Idempotency-Key: undefined`. The core takes the
   first of them for a save under the key "undefined"; every one after it is answered as that same save again, so
   the core keeps nothing of it, and here there is no line and no sentence and the queue is empty: it is gone
   quietly. And when the core refuses such a save, its line cannot be taken away with "Got it" (only a key that is
   a text is listened to), and two of them leave one line between them (a line is told from another by its key).

   The two cases are the failing controls (they are red on v1.4.8):

     9  connected; saves without a key and saves whose key is not a text, each of a page of its own, and a save in
        order behind them. The queue is sent: each gets a key of its own, a UUID, written into what is stored
        before any of them is sent; each reaches the core once under that key and the core keeps each page.
    10  connected; two saves without a key and one whose key is a number, which the core refuses. Each is said to
        be not saved and has a line of its own; "Got it" takes away the line it is pressed on, and only that one.

   Behind them, what the two do not show:

    11  not connected; saves without a key next to everything else a read of the queue changes (an entry that is
        not a save, an address with a `user:password@` part) and a picture that is not a picture. One read writes
        the queue once, with all of it; every read after it, in this worker and in a new one, writes nothing, and
        each save has the key it got. Connected again, each goes out under the key that is stored, a selection
        under its page's key and ":selection", and a save that ends as not saved has its line under its key.
    12  connected; the write of the queue with its new keys fails. Nothing is sent, and what is stored is as it
        was. The next time the queue is looked at, the save gets a key, the queue is written, and the save goes
        out under the key that was written.

   And two more, for what was settled on the ticket afterwards: a key that is an empty text is no key either, and
   the lines that were left before this, under a key that is none, get one as well.

    13  connected; two saves whose key is an empty text. Each gets a key of its own, written before it is sent,
        and the core keeps each page. (Before: each went out under an empty head, the core refused it, and the
        two left one line between them.)
    14  lines left before, under no key, an empty key or a key that is not a text, and the options page shows
        them. The extension is updated: the lines are written once, each with a key of its own; "Got it" takes
        away the line it is pressed on, and only that one. (Before: "Got it" on such a line did nothing, and on
        a line with an empty key it took away every line that had one.) */

/** stands where an entry has no key at all */
const ABSENT = Symbol('no key');
/** Every kind of key that is not a text: [what it is, what stands as `key`]. Two have none, so that each of two
    alike gets its own. */
const NOT_KEYS = [
  ['no key', ABSENT],
  ['no key either', ABSENT],
  ['null', null],
  ['a number', 5],
  ['true', true],
  ['a record', {}],
  ['a list', []],
];
/** an entry that has a request and `key` as the case gives it (made up) */
const keyed = (key, request) => ({ ...(key === ABSENT ? {} : { key }), request, at: Date.now() - 2 * HOUR });
/** a key as the extension makes one */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Keys as they are told apart here. A key that is a UUID is "a UUID, number n", by the order it is first met in:
    the same UUID is the same words wherever it is met, and two UUIDs are never the same words. Any other key is
    what it is. */
const namer = () => {
  const met = [];
  return (key) => (typeof key === 'string' && UUID.test(key) ? `a UUID, number ${met.includes(key) ? met.indexOf(key) + 1 : met.push(key)}` : key);
};
/** What this worker does about the queue, in the order it does it, from here on: each write of the queue to what
    is stored, noted when the write is done, with the keys of what was written; and each save it sends, noted when
    it is handed to the network, with the key in its head. Gone with the worker. */
const ORDER = () => {
  if (globalThis.keOrder) return;
  globalThis.keOrder = [];
  const set = chrome.storage.local.set.bind(chrome.storage.local);
  chrome.storage.local.set = async (items, ...rest) => {
    const done = await set(items, ...rest);
    if (items && typeof items === 'object' && Array.isArray(items.queue)) globalThis.keOrder.push(['written', items.queue.map((e) => (e && typeof e === 'object' ? (e.key ?? null) : null))]);
    return done;
  };
  const send = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const path = new URL(typeof input === 'string' ? input : input.url).pathname;
    if (init?.method === 'POST' && path === '/v1/items') globalThis.keOrder.push(['sent', new Headers(init.headers ?? {}).get('Idempotency-Key')]);
    return send(input, init);
  };
};

/* ---------------------------------------------------------------- 9 */

test('connected, and what is stored holds saves that have no key and saves whose key is not a text (null, a number, true, a record, a list), each of a page of its own, with a save in order behind them. The queue is sent: each of them gets a key of its own, a UUID, and the queue is written with those keys before any save is sent; each reaches the core once under the key it got and the core keeps each page; the save in order goes under the key it had; the queue is empty; nothing is said, no line is kept, nothing is thrown (extension#93)', T, async () => {
  await fromTheStart();
  const bad = NOT_KEYS.map(([, key], i) => keyed(key, { kind: 'link', url: `https://example.com/made-up-93-key-${i}`, title: `编造的一页 93-${i}`, entry: 'toolbar' }));
  const good = aSave(9);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...bad, good], good, from, 0);
    const name = namer();
    const order = (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    read = {
      ...after,
      order,
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves without a key and saves whose key is not a text, sent, interface ${lang}: ${JSON.stringify(read)}`);
  const keys = bad.map((_, i) => `a UUID, number ${i + 1}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      order: [['written', [...keys, good.key]], ...keys.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
      atCore: [...bad.map((e, i) => [keys[i], e.request.url]), [good.key, good.request.url]],
      keptByCore: [...bad, good].map(() => 1),
    },
    'each save without a key that is a text gets a UUID of its own; the queue is written with those keys before the first save is sent; each reaches the core once under its key and the core keeps each page; the queue is empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 10 */

test('connected, and what is stored holds two saves that have no key and one whose key is a number, each a link without an address, which the core refuses, with a save in order behind them. The queue is sent: each of the three is said to be not saved, once, and has a line of its own under the key it got; the options page shows the three lines; "Got it" is pressed on the second: that line is gone, from the page and from what is stored, and the other two are there, with the mark; it is pressed on the two that are left: no line is left and the mark is gone; nothing is thrown (extension#93)', T, async () => {
  await fromTheStart();
  const bad = [ABSENT, ABSENT, 5].map((key, i) => keyed(key, { kind: 'link', title: `编造的没有地址的一页 93-${i}`, entry: 'toolbar' }));
  const titles = bad.map((e) => e.request.title);
  const good = aSave(10);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    const after = await sentAndLeft([...bad, good], good, from, bad.length);
    const name = namer();
    const lines = async () => (await kept()).map((line) => [name(line.key ?? null), line.title ?? null]);
    const afterSending = { ...after, lines: await lines(), sentences: await wouldNotify() };
    options = await context.newPage();
    await options.goto(OPTIONS());
    await options.waitForLoadState();
    const rows = () => options.locator('#not-saved-list li');
    const shown = () => rows().evaluateAll((all) => all.map((row) => row.firstElementChild.textContent));
    /** "Got it" on the line at this place, when there is one */
    const gotIt = async (place) => {
      if ((await rows().count()) > place) await rows().nth(place).locator('button').click({ timeout: 3000 }).catch(() => {});
    };
    const linesToBe = (n) => until(`${n} lines on the page and in what is stored`, async () => (await rows().count()) === n && (await kept()).length === n, 5000).catch(() => {});
    await linesToBe(3);
    const onThePage = await shown();
    await gotIt(1);
    await linesToBe(2);
    const afterTheSecond = { shown: await shown(), lines: await lines(), mark: await mark() };
    await gotIt(0);
    await linesToBe(1);
    await gotIt(0);
    await linesToBe(0);
    await until('no mark', async () => (await mark()) === '', 5000).catch(() => {});
    read = { afterSending, onThePage, afterTheSecond, afterAll: { shown: await shown(), lines: await lines(), mark: await mark(), thrown: await thrown() } };
  } finally {
    await closeOptions();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, two saves without a key and one whose key is a number, refused by the core, interface ${lang}: ${JSON.stringify(read)}`);
  const own = titles.map((title, i) => [`a UUID, number ${i + 1}`, title]);
  assert.deepEqual(
    read,
    {
      afterSending: { goodAtCore: 1, stored: [], thrown: [], lines: own, notified: 3, mark: '!', sentences: bad.map(() => notSavedSays(MALFORMED())) },
      onThePage: titles,
      afterTheSecond: { shown: [titles[0], titles[2]], lines: [own[0], own[2]], mark: '!' },
      afterAll: { shown: [], lines: [], mark: '', thrown: [] },
    },
    'each refused save has a line of its own under the key it got and is said once; "Got it" takes away the line it is pressed on and no other; with the last line the mark goes; nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 11 */

/** a key as `namer` tells it, and the key of a selection's own save as its page's key and ":selection" */
const withSelection = (name) => (key) => (typeof key === 'string' && key.endsWith(':selection') ? `${name(key.slice(0, -':selection'.length))}:selection` : name(key));

test('not connected, and what is stored holds an entry that is not a save, a save without a key whose address has a `user:password@` part, a save with a key whose address has one, a save whose key is null and whose picture is not a picture, a page under its key, the same page once more without a key and with selected text, and a save in order. The browser starts: the queue is written once, with all of it: the entry that is not a save is left out, the part is out of both addresses, each of the three saves without a key that is a text has a UUID of its own, and everything else is as it was. The extension is updated, the browser starts again, the queue is looked at, a new worker starts: nothing more is written, and each save has the key it got. Connected again, the queue is sent: nothing is written before the first save goes out; each goes out under the key that is stored, the selection under its page`s key and ":selection"; the one with the picture is said to be not saved and has its line under its key; the part reaches nobody; nothing is thrown (extension#93)', T, async () => {
  await fromTheStart();
  const PART = 'someone:made-up-word@'; // made-up words: nobody's name and nobody's password
  const at = Date.now() - 2 * HOUR;
  const pageAt = 'https://example.com/made-up-93-page';
  const noKeyWithPart = keyed(ABSENT, { kind: 'link', url: `https://${PART}example.com/made-up-93-a?step=2#part-3`, title: '编造的一页 93-a', entry: 'toolbar' });
  const keyWithPart = { key: 'made-up-93-with-a-key', request: { kind: 'link', url: `https://${PART}example.com/made-up-93-b`, title: '编造的一页 93-b', entry: 'toolbar' }, at };
  const badPicture = { ...keyed(null, { kind: 'image', url: 'https://example.com/made-up-93-picture', title: '编造的一张图 93', entry: 'context-menu' }), image: {} };
  const page = { key: 'made-up-93-page-first', request: { kind: 'link', url: pageAt, title: '编造的一页 93-p', entry: 'toolbar' }, at };
  const pageAgain = keyed(ABSENT, { kind: 'link', url: pageAt, title: '编造的一页 93-p', text: '编造的一段选中的字 93', entry: 'toolbar' });
  const good = aSave(11);
  const bare = (entry) => ({ ...entry, request: { ...entry.request, url: entry.request.url.replace(PART, '') } });
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  let read;
  try {
    await inWorker(() => {}); // awake, and its writes are counted
    await seed({ queue: [5, noKeyWithPart, keyWithPart, badPicture, page, pageAgain, good] });
    await sleep(300);
    await forget();
    const name = withSelection(namer());
    /** the queue as it is stored, each key as it is told here */
    const waiting = (queue) => (queue ?? []).map((e) => (e && typeof e === 'object' ? { ...e, key: name(e.key ?? null) } : e));
    const before = await sets('queue');
    await theBrowserStarts();
    await until('the queue to be written', async () => (await written('queue')).length > 0, 6000).catch(() => {});
    await sleep(500);
    const asWritten = await stored('queue');
    const atTheStart = { writes: (await sets('queue')) - before, changes: (await written('queue')).map(waiting), stored: waiting(asWritten) };
    const same = async () => JSON.stringify(await stored('queue')) === JSON.stringify(asWritten);
    await theExtensionIsUpdated();
    await theBrowserStarts();
    await wake();
    await sleep(800);
    const readAgain = { writes: (await sets('queue')) - before, changes: (await written('queue')).length, same: await same() };
    await aNewWorker();
    await theBrowserStarts();
    await sleep(800);
    const inANewWorker = { writes: await sets('queue'), changes: (await written('queue')).length, same: await same(), sent: saves(from), thrown: await thrown(), ...(await said()) };
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    await connection.again();
    await wake();
    await until('the save in order at the core', () => atCore(from, good.key) > 0, 8000).catch(() => {});
    await until('what is said', async () => (await wouldNotify()).length >= 1, 6000).catch(() => {});
    await sleep(500);
    read = {
      atTheStart,
      readAgain,
      inANewWorker,
      sending: {
        order: (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]),
        atCore: saves(from).map(([key, body]) => [name(key), body?.kind ?? null, body?.url ?? null]),
        keptByCore: [bare(noKeyWithPart), bare(keyWithPart), badPicture, page, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
        thePartWentOut: /someone|made-up-word/.test(JSON.stringify(heard(from))),
        stored: await stored('queue'),
        lines: timeless(await kept()).map((line) => ({ ...line, key: name(line.key ?? null) })),
        sentences: await wouldNotify(),
        mark: await mark(),
        thrown: await thrown(),
      },
    };
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves without a key next to what else a read changes, read while not connected and then sent, interface ${lang}: ${JSON.stringify({ ...read, atTheStart: { ...read.atTheStart, changes: read.atTheStart.changes.map((queue) => queue.map((e) => [e?.key ?? null, e?.request?.url ?? null])), stored: read.atTheStart.stored.map((e) => [e?.key ?? null, e?.request?.url ?? null]) } })}`);
  const [first, second, third] = [1, 2, 3].map((n) => `a UUID, number ${n}`);
  const asItWaits = [{ ...bare(noKeyWithPart), key: first }, bare(keyWithPart), { ...badPicture, key: second }, page, { ...pageAgain, key: third }, good];
  assert.deepEqual(
    read.atTheStart,
    { writes: 1, changes: [asItWaits], stored: asItWaits },
    'one write, with all of it: the entry that is not a save is left out, the part is out of both addresses, each save without a key that is a text has a UUID of its own, everything else is as it was',
  );
  assert.deepEqual(
    { readAgain: read.readAgain, inANewWorker: read.inANewWorker },
    { readAgain: { writes: 1, changes: 1, same: true }, inANewWorker: { writes: 0, changes: 1, same: true, sent: [], thrown: [], ...NOTHING_SAID } },
    'read again, in this worker and in a new one: nothing more is written and what is stored is what was written, so each save has the key it got; nothing is sent, said or thrown',
  );
  assert.deepEqual(
    read.sending,
    {
      order: [['sent', first], ['sent', keyWithPart.key], ['sent', page.key], ['sent', third], ['sent', `${third}:selection`], ['sent', good.key], ['written', []]],
      atCore: [
        [first, 'link', bare(noKeyWithPart).request.url],
        [keyWithPart.key, 'link', bare(keyWithPart).request.url],
        [page.key, 'link', pageAt],
        [third, 'link', pageAt],
        [`${third}:selection`, 'text', pageAt],
        [good.key, 'link', good.request.url],
      ],
      keptByCore: [1, 1, 0, 2, 1],
      thePartWentOut: false,
      stored: [],
      lines: [{ key: second, title: badPicture.request.title, url: badPicture.request.url }],
      sentences: [notSavedSays(MALFORMED())],
      mark: '!',
      thrown: [],
    },
    'nothing is written before the first save goes out; each goes out under the key that is stored, the selection under its page`s key and ":selection"; the core keeps each page once and the selected text; the one with the picture is said to be not saved and has its line under its key; nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 12 */

/** The next writes of the queue by this worker fail, as many as `keFails` says: nothing is written, and what is
    handed back is what a write that failed hands back. Noted in the order of `ORDER`, which is there before this.
    Gone with the worker. */
const FAILS = () => {
  if (globalThis.keFails !== undefined) return;
  globalThis.keFails = 0;
  const set = chrome.storage.local.set.bind(chrome.storage.local);
  chrome.storage.local.set = (items, ...rest) => {
    if (globalThis.keFails > 0 && items && typeof items === 'object' && Array.isArray(items.queue)) {
      globalThis.keFails -= 1;
      globalThis.keOrder.push(['not written', items.queue.map((e) => (e && typeof e === 'object' ? (e.key ?? null) : null))]);
      return Promise.reject(new Error('made up: the queue could not be written'));
    }
    return set(items, ...rest);
  };
};

test('connected, and a save without a key waits in front of a save in order; the write of the queue with its new key fails. Nothing is sent, what is stored is what it was, and no line is kept and nothing is said; what the write threw is what is thrown. The queue is looked at again: the save gets a key, another one, the queue is written with it, and then the save goes out under the key that was written, once, and the save behind it; the queue is empty (extension#93)', T, async () => {
  await fromTheStart();
  const bad = keyed(ABSENT, { kind: 'link', url: 'https://example.com/made-up-93-not-written', title: '编造的一页 93-w', entry: 'toolbar' });
  const good = aSave(12);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(FAILS);
    await inWorker(() => {
      globalThis.keOrder.length = 0;
      globalThis.keFails = 1;
    });
    await seed({ queue: [bad, good] });
    await wake();
    await until('the write that fails', () => inWorker(() => globalThis.keOrder.length > 0), 6000).catch(() => {});
    await sleep(800);
    const name = namer();
    const order = async () => (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    const notWritten = { order: await order(), sent: saves(from), stored: await stored('queue'), thrown: await thrown(), ...(await said()) };
    await inWorker(() => void (globalThis.keThrown.length = 0));
    await wake();
    await until('the save in order at the core', () => atCore(from, good.key) > 0, 8000).catch(() => {});
    await sleep(500);
    const lookedAtAgain = {
      order: (await order()).slice(notWritten.order.length),
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
      stored: await stored('queue'),
      thrown: await thrown(),
      ...(await said()),
    };
    read = { notWritten, lookedAtAgain };
  } finally {
    await quietly(() => inWorker(() => void (globalThis.keFails = 0)));
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, the write of the queue with its new key fails, interface ${lang}: ${JSON.stringify(read)}`);
  const [first, second] = [1, 2].map((n) => `a UUID, number ${n}`);
  assert.deepEqual(
    read,
    {
      notWritten: { order: [['not written', [first, good.key]]], sent: [], stored: [bad, good], thrown: ['Error: made up: the queue could not be written'], ...NOTHING_SAID },
      lookedAtAgain: {
        order: [['written', [second, good.key]], ['sent', second], ['sent', good.key], ['written', []]],
        atCore: [[second, bad.request.url], [good.key, good.request.url]],
        keptByCore: [1, 1],
        stored: [],
        thrown: [],
        ...NOTHING_SAID,
      },
    },
    'the write fails: nothing is sent and what is stored is what it was; looked at again: the save has another key, the queue is written with it, and the save goes out under that key, once',
  );
});

/* ---------------------------------------------------------------- 13 */

test('connected, and what is stored holds two saves whose key is an empty text, each of a page of its own, with a save in order behind them. The queue is sent: each of the two gets a key of its own, a UUID, and the queue is written with those keys before any save is sent; each reaches the core once under the key it got and the core keeps each page; the save in order goes under the key it had; the queue is empty; nothing is said, no line is kept, nothing is thrown (extension#93)', T, async () => {
  await fromTheStart();
  const bad = [0, 1].map((i) => keyed('', { kind: 'link', url: `https://example.com/made-up-93-empty-key-${i}`, title: `编造的一页 93-e${i}`, entry: 'toolbar' }));
  const good = aSave(13);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...bad, good], good, from, 0);
    const name = namer();
    const order = (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    read = {
      ...after,
      order,
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, two saves whose key is an empty text, sent, interface ${lang}: ${JSON.stringify(read)}`);
  const keys = bad.map((_, i) => `a UUID, number ${i + 1}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      order: [['written', [...keys, good.key]], ...keys.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
      atCore: [...bad.map((e, i) => [keys[i], e.request.url]), [good.key, good.request.url]],
      keptByCore: [1, 1, 1],
    },
    'each save whose key is an empty text gets a UUID of its own; the queue is written with those keys before the first save is sent; each reaches the core once under its key and the core keeps each page; the queue is empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 14 */

/** Every kind of key a line can have been left under that is no key: none, an empty text, or what is not a text.
    Two have none and two an empty text, so that each of two alike gets its own. */
const NOT_LINE_KEYS = [ABSENT, ABSENT, '', '', null, 5, true, {}, []];

test('lines that were left before, under no key, an empty key or a key that is not a text, with a line under a key in order behind them, and the options page is open and shows them. The extension is updated: the lines are written once, each of those with a key of its own, a UUID, and everything else of every line as it was; the page shows the same lines; when the browser starts and the extension is updated once more, nothing more is written. "Got it" is pressed on the second line: that line is gone, from the page and from what is stored, and no other; on the second of the two that had an empty key: that one is gone and the first of them is there; then on each line that is left: no line is left and the mark is gone; nothing is thrown (extension#93)', T, async () => {
  await fromTheStart();
  const at = Date.now() - HOUR;
  const bad = NOT_LINE_KEYS.map((key, i) => ({ ...(key === ABSENT ? {} : { key }), title: `编造的没存进去的一页 93-${i}`, url: `https://example.com/made-up-93-line-${i}`, at: at + i }));
  const inOrder = { key: 'made-up-93-line-in-order', title: '编造的没存进去的一页 93-in-order', url: 'https://example.com/made-up-93-line-in-order', at: at + 100 };
  const all = [...bad, inOrder];
  let read;
  try {
    await inWorker(() => {}); // awake, and its writes are counted
    await seed({ notSaved: all });
    await until('the mark', async () => (await mark()) === '!', 5000).catch(() => {});
    options = await context.newPage();
    await options.goto(OPTIONS());
    await options.waitForLoadState();
    const rows = () => options.locator('#not-saved-list li');
    const shown = () => rows().evaluateAll((list) => list.map((row) => row.firstElementChild.textContent));
    await until('the lines on the page', async () => (await rows().count()) === all.length, 8000).catch(() => {});
    await forget();
    const before = await sets('notSaved');
    const name = namer();
    await theExtensionIsUpdated();
    await until('every line to have a key', async () => (await kept()).every((line) => typeof line.key === 'string' && line.key !== ''), 4000).catch(() => {});
    await sleep(500);
    const asWritten = await kept();
    const updated = { writes: (await sets('notSaved')) - before, changes: (await written('notSaved')).length, lines: asWritten.map((line) => ({ ...line, key: name(line.key ?? null) })), shown: await shown() };
    await theBrowserStarts();
    await theExtensionIsUpdated();
    await sleep(800);
    const readAgain = { writes: (await sets('notSaved')) - before, changes: (await written('notSaved')).length, same: JSON.stringify(await kept()) === JSON.stringify(asWritten) };
    /** "Got it" on the line at this place, when there is one */
    const gotIt = async (place) => {
      if ((await rows().count()) > place) await rows().nth(place).locator('button').click({ timeout: 3000 }).catch(() => {});
    };
    const linesToBe = (n) => until(`${n} lines on the page and in what is stored`, async () => (await rows().count()) === n && (await kept()).length === n, 3000).catch(() => {});
    const titles = async () => ({ shown: await shown(), kept: (await kept()).map((line) => line.title ?? null), mark: await mark() });
    await gotIt(1);
    await linesToBe(all.length - 1);
    const afterTheSecond = await titles();
    await gotIt(2); // in front of it now: the first of the two without a key, and the first of the two with an empty key
    await linesToBe(all.length - 2);
    const afterTheEmpty = await titles();
    for (let left = all.length - 2; left > 0; left--) {
      await gotIt(0);
      await linesToBe(left - 1);
    }
    await until('no mark', async () => (await mark()) === '', 4000).catch(() => {});
    read = { updated, readAgain, afterTheSecond, afterTheEmpty, afterAll: { ...(await titles()), thrown: await thrown() } };
  } finally {
    await closeOptions();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, lines left under no key, an empty key or a key that is not a text, interface ${lang}: ${JSON.stringify({ ...read, updated: { ...read.updated, lines: read.updated.lines.map((line) => line.key) } })}`);
  const titles = all.map((line) => line.title);
  const without = (...places) => titles.filter((_, i) => !places.includes(i));
  assert.deepEqual(
    read,
    {
      updated: { writes: 1, changes: 1, lines: [...bad.map((line, i) => ({ ...line, key: `a UUID, number ${i + 1}` })), inOrder], shown: titles },
      readAgain: { writes: 1, changes: 1, same: true },
      afterTheSecond: { shown: without(1), kept: without(1), mark: '!' },
      afterTheEmpty: { shown: without(1, 3), kept: without(1, 3), mark: '!' },
      afterAll: { shown: [], kept: [], mark: '', thrown: [] },
    },
    'the lines are written once, each that had no key with a UUID of its own and everything else as it was; read again, nothing more is written; "Got it" takes away the line it is pressed on and no other; with the last line the mark goes; nothing is thrown',
  );
});

/* ================================================================ extension#98: a save whose key is a text no request can be made with

   The key of a save goes out as the head `Idempotency-Key`, and the browser does not make a request with every
   text there. It takes the tabs, blanks, line feeds and carriage returns off both ends of the text; what is left
   may hold no NUL, no line feed and no carriage return, and no character above U+00FF (the Fetch standard's
   "header value", https://fetch.spec.whatwg.org/#header-value, and a head is bytes: one for each character).
   With any other text `fetch` ends before anything is sent. v1.4.9 took that for "no answer, try again later":
   the save stayed at the head of the queue and was tried again at every look, the saves behind it were never
   sent, and nothing was said. The extension never writes such a key; it is for what is stored all the same.

   A request was never made with such a key, so the core has nothing under it. The save is given a new key when
   the queue is read, as a save without a key is (extension#93), and the queue is written before it goes out. A
   key the browser makes a request with is left as it is, whatever the core makes of it.

   The two cases are the failing controls (they are red on v1.4.9):

    15  connected; saves under such keys, each of a page of its own, and a save in order behind them, in a worker
        that is a new one, so that the `fetch` the extension calls is the browser's own. The queue is sent: each
        reaches the core once under a key of its own, a UUID, and the core keeps each page; the save in order
        reaches the core under the key it had; what is stored was written with the new keys, and then empty.
    16  the same, with what the worker does noted in the order it does it: the queue is written with the new
        keys before any save is sent.

   Behind them, what the two do not show:

    17  connected; saves whose key is a text a request is made with (a tab or a blank in it, a letter up to
        U+00FF, line feeds and blanks at its ends, which the browser takes off). Nothing is written before the
        first goes out; each goes out under the key that is stored, as the head carries it; the queue is written
        once, empty.
    18  this browser is asked: with each key of 15 no head, no request and no `fetch` is made and the core hears
        nothing; with each key of 17 all three are made and the core hears the key as the head carries it. So
        the keys of 15 and of 17 are on the two sides of where this browser draws the line. */

/** Texts no request can be made with as the key: [what it is, the text] */
const NOT_FOR_A_HEAD = [
  ['a line feed in it', 'made-up\n98-key'],
  ['a carriage return in it', 'made-up\r98-key'],
  ['a carriage return and a line feed in it', 'made-up\r\n98-key'],
  ['NUL in it', 'made-up\u000098-key'],
  ['NUL at its start', '\u0000made-up-98-key'],
  ['NUL at its end', 'made-up-98-key\u0000'],
  ['the first letter above U+00FF (U+0100)', 'made-up-\u0100-98-key'],
  ['a line separator (U+2028)', 'made-up\u202898-key'],
  ['Chinese', '编造的-98-key'],
  ['an emoji', 'made-up-\u{1F600}-98-key'],
];
/** Texts a request is made with as the key: [what it is, the text, what the head carries of it] */
const FOR_A_HEAD = [
  ['in order', 'made-up-98-in-order', 'made-up-98-in-order'],
  ['a tab in it', 'made-up\t98-tab', 'made-up\t98-tab'],
  ['a blank in it', 'made-up 98-blank', 'made-up 98-blank'],
  ['a letter below U+0100 (U+00E9)', 'made-up-\u00e9-98', 'made-up-\u00e9-98'],
  ['the last letter below U+0100 (U+00FF)', 'made-up-\u00ff-98', 'made-up-\u00ff-98'],
  ['a line feed before it and after it', '\nmade-up-98-lf-around\n', 'made-up-98-lf-around'],
  ['a carriage return, a line feed, a blank and a tab before it and after it', '\r\n \tmade-up-98-all-around\t \r\n', 'made-up-98-all-around'],
];
/** a page of its own for the save at place `i` of a case (made up) */
const page98 = (which, i) => ({ kind: 'link', url: `https://example.com/made-up-98-${which}-${i}`, title: `编造的一页 98-${which}-${i}`, entry: 'toolbar' });
/** every change of the stored queue since the last `forget`, as the keys that were stored after each */
const keysWritten = async (name) => (await written('queue')).map((queue) => (queue ?? []).map((e) => name(e?.key ?? null)));
/** A new worker, started while this browser is not connected (so it sends nothing as it starts), and connected
    again: nothing a case before this one put between the extension and the browser is there any more. */
async function inANewWorker() {
  const connection = await notConnected();
  try {
    await aNewWorker();
  } finally {
    await connection.again();
  }
  await sleep(300);
  await inWorker(() => void (globalThis.keThrown.length = 0));
  await forget();
}

/* ---------------------------------------------------------------- 15 */

test('connected, and what is stored holds saves whose key is a text no request can be made with (a line feed, a carriage return or NUL in it, or a character above U+00FF), each of a page of its own, with a save in order behind them; the worker is a new one. The queue is sent: each of them reaches the core once, under a key of its own that is a UUID, and the core keeps each page; the save in order reaches the core once under the key it had; what is stored was written with the new keys and then empty; nothing is said, no line is kept, nothing is thrown (extension#98)', T, async () => {
  await fromTheStart();
  await inANewWorker();
  const bad = NOT_FOR_A_HEAD.map(([, key], i) => keyed(key, page98('not-for-a-head', i)));
  const good = aSave(15);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    const after = await sentAndLeft([...bad, good], good, from, 0);
    const name = namer();
    read = {
      ...after,
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
      written: await keysWritten(name),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves whose key is a text no request can be made with, sent by a new worker, interface ${lang}: ${JSON.stringify(read)}`);
  const keys = bad.map((_, i) => `a UUID, number ${i + 1}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      atCore: [...bad.map((e, i) => [keys[i], e.request.url]), [good.key, good.request.url]],
      keptByCore: [...bad, good].map(() => 1),
      written: [[...bad.map((e) => e.key), good.key], [...keys, good.key], []],
    },
    'each save whose key no request can be made with reaches the core once under a UUID of its own, and the core keeps each page; the save behind them reaches the core under its key; what is stored was written with the new keys and then empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 16 */

/* The note of a save that is sent (`ORDER`) reads the key as a head carries it, so with a key no request can be
   made with it ends where the browser's own `fetch` ends, before anything is sent, and of the same thing. The case
   before this one has no such note between the extension and the browser. */
test('connected, and what is stored holds saves whose key is a text no request can be made with, each of a page of its own, with a save in order behind them; what the worker does is noted in the order it does it. The queue is sent: the queue is written with a key of its own for each, a UUID, before any save is sent; then each goes out under the key it got, in the order they waited in, and the save in order under the key it had; then the queue is written empty; each reaches the core once and the core keeps each page; nothing is said, no line is kept, nothing is thrown (extension#98)', T, async () => {
  await fromTheStart();
  const bad = NOT_FOR_A_HEAD.map(([, key], i) => keyed(key, page98('noted', i)));
  const good = aSave(16);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...bad, good], good, from, 0);
    const name = namer();
    const order = (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    read = {
      ...after,
      order,
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves whose key is a text no request can be made with, sent, in the order the worker did it, interface ${lang}: ${JSON.stringify(read)}`);
  const keys = bad.map((_, i) => `a UUID, number ${i + 1}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      order: [['written', [...keys, good.key]], ...keys.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
      atCore: [...bad.map((e, i) => [keys[i], e.request.url]), [good.key, good.request.url]],
      keptByCore: [...bad, good].map(() => 1),
    },
    'the queue is written with a UUID of its own for each save whose key no request can be made with, before the first save is sent; each goes out under the key it got and the save behind them under its own; the queue is empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 17 */

test('connected, and what is stored holds saves whose key is a text a request is made with (one in order; a tab or a blank in it; a letter up to U+00FF in it; line feeds, carriage returns, blanks and tabs at its ends, which the browser takes off), each of a page of its own, with a save in order behind them. The queue is sent: nothing is written before the first save goes out; each goes out once under the key that is stored, as the head carries it, and the core keeps each page; then the queue is written, once, empty; nothing is said, no line is kept, nothing is thrown (extension#98)', T, async () => {
  await fromTheStart();
  const bad = FOR_A_HEAD.map(([, key], i) => keyed(key, page98('for-a-head', i)));
  const carried = FOR_A_HEAD.map(([, , asCarried]) => asCarried);
  const good = aSave(17);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...bad, good], good, from, 0);
    const name = namer();
    const order = (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    read = {
      ...after,
      order,
      atCore: saves(from).map(([key, body]) => [name(key), body?.url ?? null]),
      keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
      written: await keysWritten(name),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves whose key is a text a request is made with, sent, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      order: [...carried.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
      atCore: [...bad.map((e, i) => [carried[i], e.request.url]), [good.key, good.request.url]],
      keptByCore: [...bad, good].map(() => 1),
      written: [[...bad.map((e) => e.key), good.key], []],
    },
    'a key a request is made with is the key it was: nothing is written before the first save goes out, each goes out under the key that is stored as the head carries it, and the queue is written once, empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 18 */

test('this browser is asked, in a worker that is a new one, what it does with each of those keys as the head `Idempotency-Key`. With each key of the first kind no head and no request is made, `fetch` ends before anything is sent, and the core hears nothing; with each key of the second kind a head and a request are made, `fetch` is answered, and the core hears the key as the head carries it (extension#98)', T, async () => {
  await fromTheStart();
  await inANewWorker();
  /** for each key: is a head made with it, is a request made with it, is `fetch` answered */
  const ask = (keys) =>
    inWorker(
      async ([address, all]) => {
        const made = (step) => {
          try {
            step();
            return true;
          } catch {
            return false;
          }
        };
        const out = [];
        for (const key of all) {
          const head = made(() => new Headers([['Idempotency-Key', key]]));
          const request = made(() => new Request(address, { method: 'POST', headers: { 'Idempotency-Key': key } }));
          const answered = await Promise.resolve()
            .then(() => fetch(address, { method: 'POST', headers: { 'Idempotency-Key': key, 'Content-Type': 'application/json' }, body: '{}' }))
            .then(() => true, () => false);
          out.push([head, request, answered]);
        }
        return out;
      },
      [`${backend.url}/v1/items`, keys],
    );
  let from = backend.fake.state.requests.length;
  const notForAHead = await ask(NOT_FOR_A_HEAD.map(([, key]) => key));
  await sleep(300);
  const heardOfThem = saves(from).map(([key]) => key);
  from = backend.fake.state.requests.length;
  const forAHead = await ask(FOR_A_HEAD.map(([, key]) => key));
  await sleep(300);
  const heardOfThose = saves(from).map(([key]) => key);
  const read = { notForAHead, heardOfThem, forAHead, heardOfThose };
  console.log(`# found, this browser asked about the keys, ${context.browser()?.version() ?? ''}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    {
      notForAHead: NOT_FOR_A_HEAD.map(() => [false, false, false]),
      heardOfThem: [],
      forAHead: FOR_A_HEAD.map(() => [true, true, true]),
      heardOfThose: FOR_A_HEAD.map(([, , asCarried]) => asCarried),
    },
    'with a key of the first kind this browser makes no head and no request, `fetch` ends before anything is sent and the core hears nothing; with a key of the second kind it makes all three and the core hears the key as the head carries it',
  );
});

/* ================================================================ extension#100: a page whose key ends in a line break, with selected text

   A page that was pressed with text selected and that the core has already is answered "already saved"; the
   selected text is then sent by itself, under the page's key and ":selection" (extension#41; lib/queue.ts,
   `selectionLeft`). The page's own request goes out under its key as the head carries it: the browser takes the
   tabs, blanks, line feeds and carriage returns off both ends. When the page's key ends in a line feed or a
   carriage return, that line break stands in the middle once ":selection" is put after it, and with such a text
   the browser makes no request (extension#98). v1.4.10 took that for "no answer, try again later": the page was
   answered, its selection was never sent, the page stayed at the head of the queue, and the saves behind it were
   never sent. Nothing was said. The extension never writes such a key; it is for what is stored all the same.

   The page's key cannot be given up for another (extension#98 does that for a key no request was ever made
   with): the page did go out under it. So the page's key stays what it is, and only when no request can be
   made with the page's key and ":selection" is the selection's key made of the page's key as the page went out
   under it, and ":selection". No request was ever made with the text that stood there before, so the core has
   nothing under it. A selection's key a request is made with is the key it was, letter for letter: it may have
   reached the core.

   The first case is the failing control (it is red on v1.4.10):

    19  connected; pages the core has already, each with selected text, each under a key that ends in a line
        feed or a carriage return (alone, or among blanks and tabs), in front of a save in order; the worker is
        a new one. The queue is sent: each page goes out under its key as the head carries it and is answered
        "already saved"; its selection goes out under that key and ":selection" and the core keeps the text;
        the save in order reaches the core; the queue is empty and what was stored was never written with
        another key.

   Behind it, what it does not show:

    20  the same with keys that make a request with ":selection" after them too (in order; line feeds, blanks
        and tabs before it; a blank, a tab or U+00A0 after it): each selection goes out under the key it went
        out under before, a blank or a tab in the middle of it where the page's key ends in one.
    21  this browser is asked what it makes of a key with each of these at its ends: it takes off tabs, blanks,
        line feeds and carriage returns and nothing else, and the core hears what the head is said to carry. */

/** a key in order (made up): the piece each key of these cases is made around */
const piece100 = (which, i) => `made-up-100-${which}-key-${i}`;
/** Ends of a page's key with which a request is made with ":selection" after it too: [what it is, the page's key
    from its piece, what the head carries of the page's key, what the head carries of the selection's key] */
const ENDS_AS_BEFORE = [
  ['in order', (k) => k, (k) => k, (k) => `${k}:selection`],
  ['a line feed before it', (k) => `\n${k}`, (k) => k, (k) => `${k}:selection`],
  ['a carriage return, a line feed, a blank and a tab before it', (k) => `\r\n \t${k}`, (k) => k, (k) => `${k}:selection`],
  ['a blank after it', (k) => `${k} `, (k) => k, (k) => `${k} :selection`],
  ['a tab after it', (k) => `${k}\t`, (k) => k, (k) => `${k}\t:selection`],
  ['a line feed before it and a blank after it', (k) => `\n${k} `, (k) => k, (k) => `${k} :selection`],
  ['U+00A0 after it (a no-break space: the browser leaves it)', (k) => `${k}\u00a0`, (k) => `${k}\u00a0`, (k) => `${k}\u00a0:selection`],
];
/** Ends of a page's key with which no request is made once ":selection" is put after it: [what it is, the page's
    key from its piece, what the head carries of the page's key]. The selection goes out under that and
    ":selection". */
const ENDS_IN_A_LINE_BREAK = [
  ['a line feed after it', (k) => `${k}\n`, (k) => k],
  ['a carriage return after it', (k) => `${k}\r`, (k) => k],
  ['a carriage return and a line feed after it', (k) => `${k}\r\n`, (k) => k],
  ['a blank and a line feed after it', (k) => `${k} \n`, (k) => k],
  ['a line feed and a blank after it', (k) => `${k}\n `, (k) => k],
  ['a line feed before it and after it', (k) => `\n${k}\n`, (k) => k],
  ['a carriage return, a line feed and a tab after it', (k) => `${k}\r\n\t`, (k) => k],
  ['U+00A0 and a line feed after it (the browser takes off the line feed and leaves the no-break space)', (k) => `${k}\u00a0\n`, (k) => `${k}\u00a0`],
];
/** Pages the core has already (each saved before under a key of its own, without a selection), then the same
    pages again, each with selected text and under the key the case gives it, in front of a save in order; the
    queue is sent by a worker that is a new one, so the `fetch` the extension calls is the browser's own. What
    that left: what the sending of a queue leaves (`left`), every save the core was sent, in order, with its key
    as the core heard it, what the core keeps of each page, and the keys of the queue each time it was written. */
async function pagesTheCoreHas(which, ends, n) {
  await fromTheStart();
  await inANewWorker();
  const pages = ends.map(([, make], i) => ({
    key: make(piece100(which, i)),
    url: `https://example.com/made-up-100-${which}-${i}`,
    title: `编造的一页 100-${which}-${i}`,
    words: `编造的选中文字 100-${which}-${i}`,
  }));
  const before = pages.map((p, i) => ({ key: `made-up-100-${which}-before-${i}`, request: { kind: 'link', url: p.url, title: p.title, entry: 'toolbar' }, at: Date.now() - 3 * HOUR }));
  const from0 = backend.fake.state.requests.length;
  const first = await sentAndLeft(before, before.at(-1), from0, 0);
  assert.deepEqual(
    [first.stored, first.thrown, saves(from0).map(([key]) => key), pages.map((p) => backend.fake.state.items.filter((i) => i.request.url === p.url).map((i) => i.request.kind))],
    [[], [], before.map((e) => e.key), pages.map(() => ['link'])],
    'before the case: the core has each page, once, as a link',
  );
  const again = pages.map((p) => ({ key: p.key, request: { kind: 'link', url: p.url, title: p.title, text: p.words, entry: 'toolbar' }, at: Date.now() - 2 * HOUR }));
  const good = aSave(n);
  await forget();
  const from = backend.fake.state.requests.length;
  let read;
  try {
    const after = await sentAndLeft([...again, good], good, from, 0);
    read = {
      ...after,
      atCore: saves(from).map(([key, body]) => [key, body?.kind ?? null, body?.url ?? null]),
      keptByCore: pages.map((p) => backend.fake.state.items.filter((i) => i.request.url === p.url).map((i) => [i.request.kind, i.request.text ?? null])),
      written: (await written('queue')).map((queue) => (queue ?? []).map((e) => e?.key ?? null)),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  return { pages, again, good, read };
}
/** what such a sending leaves when every page was answered, every selection was sent and kept, and the save in
    order arrived: `carried[i]` is what the head carries of page i's key and of its selection's key */
const allArrived = ({ pages, again, good }, carried) => ({
  goodAtCore: 1,
  stored: [],
  thrown: [],
  lines: [],
  notified: 0,
  mark: '',
  atCore: [...pages.flatMap((p, i) => [[carried[i][0], 'link', p.url], [carried[i][1], 'text', p.url]]), [good.key, 'link', good.request.url]],
  keptByCore: pages.map((p) => [['link', null], ['text', p.words]]),
  written: [[...again.map((e) => e.key), good.key], []],
});

/* ---------------------------------------------------------------- 19 */

test('connected, and what is stored holds pages the core has already, each with selected text and each under a key that ends in a line feed or a carriage return (alone, or with blanks and tabs around it), with a save in order behind them; the worker is a new one. The queue is sent: each page goes out once under its key as the head carries it and is answered "already saved"; its selected text goes out once under that key and ":selection", and the core keeps the text; the save in order reaches the core once under the key it had; the queue is written once, empty, and never with another key; nothing is said, no line is kept, nothing is thrown (extension#100)', T, async () => {
  const sending = await pagesTheCoreHas('line-break', ENDS_IN_A_LINE_BREAK, 19);
  console.log(`# found, pages the core has, with selected text, under keys that end in a line break, sent by a new worker, interface ${lang}: ${JSON.stringify(sending.read)}`);
  const carried = ENDS_IN_A_LINE_BREAK.map(([, , asCarried], i) => [asCarried(piece100('line-break', i)), `${asCarried(piece100('line-break', i))}:selection`]);
  assert.deepEqual(
    sending.read,
    allArrived(sending, carried),
    'each page goes out under its key as the head carries it and its selection under that key and ":selection"; the core keeps each text; the save behind them reaches the core; the queue is empty and was never written with another key; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 20 */

test('connected, and what is stored holds pages the core has already, each with selected text and each under a key a request is made with also when ":selection" stands after it (one in order; line feeds, carriage returns, blanks and tabs before it; a blank, a tab or a no-break space after it), with a save in order behind them; the worker is a new one. The queue is sent: each selected text goes out once under the page`s key as it is stored and ":selection", as the head carries that: a blank or a tab in the middle of it where the page`s key ends in one; the core keeps each text; the save in order reaches the core; the queue is written once, empty; nothing is said, no line is kept, nothing is thrown (extension#100)', T, async () => {
  const sending = await pagesTheCoreHas('as-before', ENDS_AS_BEFORE, 20);
  console.log(`# found, pages the core has, with selected text, under keys a request is made with also with ":selection" after them, sent by a new worker, interface ${lang}: ${JSON.stringify(sending.read)}`);
  const carried = ENDS_AS_BEFORE.map(([, , ofThePage, ofTheSelection], i) => [ofThePage(piece100('as-before', i)), ofTheSelection(piece100('as-before', i))]);
  assert.deepEqual(
    sending.read,
    allArrived(sending, carried),
    'a selection`s key a request is made with is the key it was: the page`s key as it is stored and ":selection", as the head carries it, with the blank or the tab the page`s key ends in standing in the middle; the queue is written once, empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 21 */

/** What this browser makes of a key with something at its ends: [what it is, the text, what the head carries of
    it]. Each is one a request is made with and the core hears. */
const AT_THE_ENDS = [
  ['a line feed before it', '\nmade-up-100-ends', 'made-up-100-ends'],
  ['a line feed after it', 'made-up-100-ends\n', 'made-up-100-ends'],
  ['a carriage return before it', '\rmade-up-100-ends', 'made-up-100-ends'],
  ['a carriage return after it', 'made-up-100-ends\r', 'made-up-100-ends'],
  ['a tab before it', '\tmade-up-100-ends', 'made-up-100-ends'],
  ['a tab after it', 'made-up-100-ends\t', 'made-up-100-ends'],
  ['a blank before it', ' made-up-100-ends', 'made-up-100-ends'],
  ['a blank after it', 'made-up-100-ends ', 'made-up-100-ends'],
  ['a carriage return and a line feed before it', '\r\nmade-up-100-ends', 'made-up-100-ends'],
  ['a carriage return and a line feed after it', 'made-up-100-ends\r\n', 'made-up-100-ends'],
  ['a blank and a line feed after it', 'made-up-100-ends \n', 'made-up-100-ends'],
  ['a line feed and a blank after it', 'made-up-100-ends\n ', 'made-up-100-ends'],
  ['a line feed before it and after it', '\nmade-up-100-ends\n', 'made-up-100-ends'],
  ['a carriage return, a line feed and a tab after it', 'made-up-100-ends\r\n\t', 'made-up-100-ends'],
  ['all four before it and after it', ' \t\r\nmade-up-100-ends\n\r\t ', 'made-up-100-ends'],
  ['a blank in it and a line feed after it', 'made-up 100-ends\n', 'made-up 100-ends'],
  ['U+00A0 before it (a no-break space)', '\u00a0made-up-100-ends', '\u00a0made-up-100-ends'],
  ['U+00A0 after it', 'made-up-100-ends\u00a0', 'made-up-100-ends\u00a0'],
  ['U+00A0 and a line feed after it', 'made-up-100-ends\u00a0\n', 'made-up-100-ends\u00a0'],
  ['U+0085 after it (a next line)', 'made-up-100-ends\u0085', 'made-up-100-ends\u0085'],
  ['U+0085 and a carriage return after it', 'made-up-100-ends\u0085\r', 'made-up-100-ends\u0085'],
];

test('this browser is asked, in a worker that is a new one, what it makes of a key with tabs, blanks, line feeds, carriage returns, no-break spaces and next-line characters at its ends, as the head `Idempotency-Key`: the head it makes, the head of the request it makes and the key the core hears of a `fetch` that is sent are the same text, the key without the tabs, blanks, line feeds and carriage returns at its two ends, and with everything else of it as it was (extension#100)', T, async () => {
  await fromTheStart();
  await inANewWorker();
  const from = backend.fake.state.requests.length;
  const asked = await inWorker(
    async ([address, all]) => {
      const out = [];
      for (let i = 0; i < all.length; i++) {
        const key = all[i];
        const head = new Headers([['Idempotency-Key', key]]).get('Idempotency-Key');
        const request = new Request(address, { method: 'POST', headers: { 'Idempotency-Key': key } }).headers.get('Idempotency-Key');
        const answered = await fetch(address, { method: 'POST', headers: { 'Idempotency-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ asked: i }) }).then(() => true, () => false);
        out.push([head, request, answered]);
      }
      return out;
    },
    [`${backend.url}/v1/items`, AT_THE_ENDS.map(([, key]) => key)],
  );
  await sleep(300);
  const heardOfThem = saves(from);
  const read = AT_THE_ENDS.map((_, i) => [...asked[i], heardOfThem.filter(([, body]) => body?.asked === i).map(([key]) => key)]);
  console.log(`# found, this browser asked about the ends of a key, ${context.browser()?.version() ?? ''}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    AT_THE_ENDS.map(([, , asCarried]) => [asCarried, asCarried, true, [asCarried]]),
    'the head, the head of the request and the key the core hears are the key without the tabs, blanks, line feeds and carriage returns at its ends; a no-break space and a next-line character stay where they are',
  );
});

/* ================================================================ extension#103: a save whose key goes out as no key at all

   The key of a save goes out as the head `Idempotency-Key`, and the browser takes the tabs, blanks, line feeds
   and carriage returns off both ends of it. Of a key that is made of nothing else, nothing is left: the request is
   made, under a head that carries no key. The core refuses a save without a key (400,
   `idempotency_key_required`). v1.4.11 sent it so: the save ended as not saved, with its line, its notification
   and the mark; and when it was a page with selected text that the core has already, the text was never sent,
   because it is sent only after the page was answered "already saved". The extension never writes such a key; it
   is for what is stored all the same.

   No key ever reached the core with such a save, so the core has nothing under it. The save is given a new key
   when the queue is read, as a save without a key and one under an empty key are (extension#93), and the queue
   is written before it goes out. The browser is asked what the head carries of the key: a key that has anything
   else in it (a no-break space too, which `trim` would take off) is left as it is, whatever the core makes of
   it; and so is a line that was left under such a key, which is never sent.

   The first two cases are the failing controls (they are red on v1.4.11):

    22  connected; pages the core has already, each with selected text, each under a key that is nothing but
        tabs, blanks, line feeds and carriage returns (two of them under the same one), in front of a save in
        order; what the worker does is noted in the order it does it. The queue is sent: it is written with a
        UUID for each page before any save goes out; each page goes out under its UUID and is answered "already
        saved"; its selection goes out under that UUID and ":selection" and the core keeps the text; the save
        in order reaches the core; the queue is empty; nothing is said.
    23  not connected; saves under such keys, each of a page the core does not have, without selected text, in
        front of a save in order. The browser starts: the queue is written once, with a UUID for each. Read
        again, in this worker and in a new one: nothing more is written. Connected again, the queue is sent:
        nothing is written before the first save goes out, each goes out under the key that is stored, and the
        core keeps each page.

   Behind them, what the two do not show:

    24  lines that were left under such keys are not written, and are the records they were after a line was
        added to them; saves under keys that only look as empty (no-break spaces; a key in order between
        blanks and line breaks) go out under the key that is stored, as the head carries it, and nothing is
        written before the first goes out; the one under a single no-break space the core refuses, and it has
        its line under that key.
    25  this browser is asked what it makes of such keys: of a key that is nothing but tabs, blanks, line
        feeds and carriage returns the head carries nothing, a request is made, and the core hears an empty
        key; of a no-break space and of a next-line character it carries all. */

/** Keys that are nothing but tabs, blanks, line feeds and carriage returns: [what it is, the key]. The first five
    are the ones that were measured on the ticket; the sixth is the first once more, so that two saves under the
    same such key are there. */
const NOTHING_BUT_ENDS = [
  ['a blank', ' '],
  ['a line feed', '\n'],
  ['a blank, a line feed and a blank', ' \n '],
  ['a tab', '\t'],
  ['a carriage return and a line feed', '\r\n'],
  ['a blank, once more', ' '],
];
/** what the fake core says to a save whose head carries no key it takes */
const NO_KEY = () => ({ zh: '缺少 Idempotency-Key。', en: 'The Idempotency-Key header is missing.' })[lang];

/* ---------------------------------------------------------------- 22 */

test('connected, and what is stored holds pages the core has already, each with selected text and each under a key that is nothing but tabs, blanks, line feeds and carriage returns (two of them under the same one), with a save in order behind them; what the worker does is noted in the order it does it. The queue is sent: the queue is written with a key of its own for each page, a UUID, before any save is sent; each page goes out once under the key it got and is answered "already saved"; its selected text goes out once under that key and ":selection", and the core keeps each text once; the save in order reaches the core once under the key it had; then the queue is written empty; nothing is said, no line is kept, nothing is thrown (extension#103)', T, async () => {
  await fromTheStart();
  const pages = NOTHING_BUT_ENDS.map(([, key], i) => ({ key, url: `https://example.com/made-up-103-has-${i}`, title: `编造的一页 103-has-${i}`, words: `编造的选中文字 103-${i}` }));
  const before = pages.map((p, i) => ({ key: `made-up-103-before-${i}`, request: { kind: 'link', url: p.url, title: p.title, entry: 'toolbar' }, at: Date.now() - 3 * HOUR }));
  const from0 = backend.fake.state.requests.length;
  const first = await sentAndLeft(before, before.at(-1), from0, 0);
  assert.deepEqual(
    [first.stored, first.thrown, saves(from0).map(([key]) => key), pages.map((p) => backend.fake.state.items.filter((i) => i.request.url === p.url).map((i) => i.request.kind))],
    [[], [], before.map((e) => e.key), pages.map(() => ['link'])],
    'before the case: the core has each page, once, as a link',
  );
  const again = pages.map((p) => ({ key: p.key, request: { kind: 'link', url: p.url, title: p.title, text: p.words, entry: 'toolbar' }, at: Date.now() - 2 * HOUR }));
  const good = aSave(22);
  await forget();
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...again, good], good, from, 0);
    const name = withSelection(namer());
    const order = (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]);
    read = {
      ...after,
      order,
      atCore: saves(from).map(([key, body]) => [name(key), body?.kind ?? null, body?.url ?? null]),
      keptByCore: pages.map((p) => backend.fake.state.items.filter((i) => i.request.url === p.url).map((i) => [i.request.kind, i.request.text ?? null])),
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, pages the core has, with selected text, under keys that are nothing but tabs, blanks, line feeds and carriage returns, sent, in the order the worker did it, interface ${lang}: ${JSON.stringify(read)}`);
  const keys = pages.map((_, i) => `a UUID, number ${i + 1}`);
  assert.deepEqual(
    read,
    {
      goodAtCore: 1,
      stored: [],
      thrown: [],
      lines: [],
      notified: 0,
      mark: '',
      order: [['written', [...keys, good.key]], ...keys.flatMap((key) => [['sent', key], ['sent', `${key}:selection`]]), ['sent', good.key], ['written', []]],
      atCore: [...pages.flatMap((p, i) => [[keys[i], 'link', p.url], [`${keys[i]}:selection`, 'text', p.url]]), [good.key, 'link', good.request.url]],
      keptByCore: pages.map((p) => [['link', null], ['text', p.words]]),
    },
    'the queue is written with a UUID of its own for each page before the first save is sent; each page goes out under the key it got and its selection under that key and ":selection"; the core keeps each text once; the save behind them reaches the core; the queue is empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 23 */

test('not connected, and what is stored holds saves under keys that are nothing but tabs, blanks, line feeds and carriage returns (two of them under the same one), each of a page of its own that the core does not have, without selected text, with a save in order behind them. The browser starts: the queue is written once, each of them with a key of its own, a UUID, and everything else of it as it was. The extension is updated, the browser starts again, the queue is looked at, a new worker starts: nothing more is written, and each save has the key it got. Connected again, the queue is sent: nothing is written before the first save goes out; each goes out once under the key that is stored and the core keeps each page; the save in order goes under the key it had; the queue is written once, empty; nothing is said, no line is kept, nothing is thrown (extension#103)', T, async () => {
  await fromTheStart();
  const bad = NOTHING_BUT_ENDS.map(([, key], i) => keyed(key, { kind: 'link', url: `https://example.com/made-up-103-new-${i}`, title: `编造的一页 103-new-${i}`, entry: 'toolbar' }));
  const good = aSave(23);
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  let read;
  try {
    await inWorker(() => {}); // awake, and its writes are counted
    await seed({ queue: [...bad, good] });
    await sleep(300);
    await forget();
    const name = namer();
    /** the queue as it is stored, each key as it is told here */
    const waiting = (queue) => (queue ?? []).map((e) => (e && typeof e === 'object' ? { ...e, key: name(e.key ?? null) } : e));
    const before = await sets('queue');
    await theBrowserStarts();
    await until('the queue to be written', async () => (await written('queue')).length > 0, 6000).catch(() => {});
    await sleep(500);
    const asWritten = await stored('queue');
    const atTheStart = { writes: (await sets('queue')) - before, changes: (await written('queue')).map(waiting), stored: waiting(asWritten) };
    const same = async () => JSON.stringify(await stored('queue')) === JSON.stringify(asWritten);
    await theExtensionIsUpdated();
    await theBrowserStarts();
    await wake();
    await sleep(800);
    const readAgain = { writes: (await sets('queue')) - before, changes: (await written('queue')).length, same: await same() };
    await aNewWorker();
    await theBrowserStarts();
    await sleep(800);
    const inANewWorker = { writes: await sets('queue'), changes: (await written('queue')).length, same: await same(), sent: saves(from), thrown: await thrown(), ...(await said()) };
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    await connection.again();
    await wake();
    await until('the save in order at the core', () => atCore(from, good.key) > 0, 8000).catch(() => {});
    await sleep(500);
    read = {
      atTheStart,
      readAgain,
      inANewWorker,
      sending: {
        order: (await inWorker(() => globalThis.keOrder)).map(([what, keys]) => [what, Array.isArray(keys) ? keys.map(name) : name(keys)]),
        atCore: saves(from).map(([key, body]) => [name(key), body?.kind ?? null, body?.url ?? null]),
        keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
        stored: await stored('queue'),
        thrown: await thrown(),
        ...(await said()),
      },
    };
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, saves under keys that are nothing but tabs, blanks, line feeds and carriage returns, read while not connected and then sent, interface ${lang}: ${JSON.stringify({ ...read, atTheStart: { ...read.atTheStart, changes: read.atTheStart.changes.map((queue) => queue.map((e) => e?.key ?? null)), stored: read.atTheStart.stored.map((e) => e?.key ?? null) } })}`);
  const keys = bad.map((_, i) => `a UUID, number ${i + 1}`);
  const asItWaits = [...bad.map((e, i) => ({ ...e, key: keys[i] })), good];
  assert.deepEqual(
    read.atTheStart,
    { writes: 1, changes: [asItWaits], stored: asItWaits },
    'one write: each save under such a key has a UUID of its own, everything else of it is as it was, and the save in order is as it was',
  );
  assert.deepEqual(
    { readAgain: read.readAgain, inANewWorker: read.inANewWorker },
    { readAgain: { writes: 1, changes: 1, same: true }, inANewWorker: { writes: 0, changes: 1, same: true, sent: [], thrown: [], ...NOTHING_SAID } },
    'read again, in this worker and in a new one: nothing more is written and what is stored is what was written, so each save has the key it got; nothing is sent, said or thrown',
  );
  assert.deepEqual(
    read.sending,
    {
      order: [...keys.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
      atCore: [...bad.map((e, i) => [keys[i], 'link', e.request.url]), [good.key, 'link', good.request.url]],
      keptByCore: [...bad, good].map(() => 1),
      stored: [],
      thrown: [],
      ...NOTHING_SAID,
    },
    'nothing is written before the first save goes out; each goes out once under the key that is stored and the core keeps each page; the queue is empty; nothing is said and nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 24 */

/** Keys that only look as empty: [what it is, the key, what the head carries of it]. A request is made with each,
    and the head carries something. The last is one the fake core does not take (shorter than eight). */
const LOOKS_EMPTY = [
  ['eight no-break spaces', '\u00a0'.repeat(8), '\u00a0'.repeat(8)],
  ['nine no-break spaces between two blanks', ` ${'\u00a0'.repeat(9)} `, '\u00a0'.repeat(9)],
  ['a key in order between tabs, blanks, line feeds and carriage returns', ' \t\r\nmade-up-103-in-order\n\r\t ', 'made-up-103-in-order'],
  ['one no-break space', '\u00a0', '\u00a0'],
];

test('connected, and what is stored holds lines that were left under keys that are nothing but tabs, blanks, line feeds and carriage returns, and saves under keys that only look as empty (eight no-break spaces; nine of them between two blanks; a key in order between tabs, blanks, line feeds and carriage returns; one no-break space), each of a page of its own, with a save in order behind them. The extension is updated and the browser starts: the lines are not written. The queue is sent: nothing is written before the first save goes out; each goes out once under the key that is stored, as the head carries it, and the core keeps the page of each key it takes; the one under one no-break space the core refuses: it is said to be not saved, once, and has its line under the key it had, behind the lines that were there, which are the records they were; the queue is written once, empty; nothing is thrown (extension#103)', T, async () => {
  await fromTheStart();
  const at = Date.now() - HOUR;
  const lines = NOTHING_BUT_ENDS.slice(0, 5).map(([, key], i) => ({ key, title: `编造的没存进去的一页 103-${i}`, url: `https://example.com/made-up-103-line-${i}`, at: at + i }));
  const bad = LOOKS_EMPTY.map(([, key], i) => keyed(key, { kind: 'link', url: `https://example.com/made-up-103-looks-empty-${i}`, title: `编造的一页 103-looks-empty-${i}`, entry: 'toolbar' }));
  const carried = LOOKS_EMPTY.map(([, , asCarried]) => asCarried);
  const good = aSave(24);
  const from = backend.fake.state.requests.length;
  let read;
  try {
    await inWorker(() => {}); // awake, and its writes are counted
    await seed({ notSaved: lines });
    await until('the mark', async () => (await mark()) === '!', 5000).catch(() => {});
    await forget();
    const before = await sets('notSaved');
    await theExtensionIsUpdated();
    await theBrowserStarts();
    await sleep(800);
    const updated = { writes: (await sets('notSaved')) - before, changes: (await written('notSaved')).length, kept: await kept() };
    await inWorker(ORDER);
    await inWorker(() => void (globalThis.keOrder.length = 0));
    const after = await sentAndLeft([...bad, good], good, from, 1);
    read = {
      updated,
      sending: {
        ...after,
        order: await inWorker(() => globalThis.keOrder),
        atCore: saves(from).map(([key, body]) => [key, body?.url ?? null]),
        keptByCore: [...bad, good].map((e) => backend.fake.state.items.filter((i) => i.request.url === e.request.url).length),
        written: (await written('queue')).map((queue) => (queue ?? []).map((e) => e?.key ?? null)),
        kept: timeless(await kept()),
        sentences: await wouldNotify(),
      },
    };
  } finally {
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, lines under keys that are nothing but tabs, blanks, line feeds and carriage returns, and saves under keys that only look as empty, interface ${lang}: ${JSON.stringify(read)}`);
  const refused = bad.at(-1);
  assert.deepEqual(
    read,
    {
      updated: { writes: 0, changes: 0, kept: lines },
      sending: {
        goodAtCore: 1,
        stored: [],
        thrown: [],
        lines: [...lines.map((line) => line.key), refused.key],
        notified: 1,
        mark: '!',
        order: [...carried.map((key) => ['sent', key]), ['sent', good.key], ['written', []]],
        atCore: [...bad.map((e, i) => [carried[i], e.request.url]), [good.key, good.request.url]],
        keptByCore: [1, 1, 1, 0, 1],
        written: [[...bad.map((e) => e.key), good.key], []],
        kept: [...timeless(lines), { key: refused.key, title: refused.request.title, url: refused.request.url }],
        sentences: [notSavedSays(NO_KEY())],
      },
    },
    'a line under such a key is not written and is the record it was; a save under a key that only looks as empty goes out under the key that is stored, as the head carries it, and nothing is written before the first goes out; the one the core refuses has its line under the key it had; nothing is thrown',
  );
});

/* ---------------------------------------------------------------- 25 */

/** What this browser makes of a key that is nothing but tabs, blanks, line feeds and carriage returns, and of one
    that only looks as empty: [what it is, the text, what the head carries of it]. A request is made with each. */
const NOTHING_OR_SOMETHING = [
  ...NOTHING_BUT_ENDS.slice(0, 5).map(([what, key]) => [what, key, '']),
  ['three blanks', '   ', ''],
  ['all four, there and back', '\t \r\n\n\r \t', ''],
  ['one no-break space (U+00A0)', '\u00a0', '\u00a0'],
  ['eight no-break spaces', '\u00a0'.repeat(8), '\u00a0'.repeat(8)],
  ['a no-break space between two blanks', ' \u00a0 ', '\u00a0'],
  ['a no-break space between two line feeds', '\n\u00a0\n', '\u00a0'],
  ['a next line (U+0085)', '\u0085', '\u0085'],
  ['a key in order between all four', ' \t\r\nmade-up-103-asked\n\r\t ', 'made-up-103-asked'],
];

test('this browser is asked, in a worker that is a new one, what it makes of a key that is nothing but tabs, blanks, line feeds and carriage returns, and of a key that only looks as empty, as the head `Idempotency-Key`: with each a head and a request are made and `fetch` is answered; of the first kind the head, the head of the request and the key the core hears are an empty text; of a no-break space and of a next-line character they are the key as it is, alone or with the tabs, blanks, line feeds and carriage returns around it taken off, which `trim` would not leave (extension#103)', T, async () => {
  await fromTheStart();
  await inANewWorker();
  const from = backend.fake.state.requests.length;
  const asked = await inWorker(
    async ([address, all]) => {
      const out = [];
      for (let i = 0; i < all.length; i++) {
        const key = all[i];
        const head = new Headers([['Idempotency-Key', key]]).get('Idempotency-Key');
        const request = new Request(address, { method: 'POST', headers: { 'Idempotency-Key': key } }).headers.get('Idempotency-Key');
        const answered = await fetch(address, { method: 'POST', headers: { 'Idempotency-Key': key, 'Content-Type': 'application/json' }, body: JSON.stringify({ asked: i }) }).then(() => true, () => false);
        out.push([head, request, answered, key.trim()]);
      }
      return out;
    },
    [`${backend.url}/v1/items`, NOTHING_OR_SOMETHING.map(([, key]) => key)],
  );
  await sleep(300);
  const heardOfThem = saves(from);
  const read = NOTHING_OR_SOMETHING.map((_, i) => [...asked[i], heardOfThem.filter(([, body]) => body?.asked === i).map(([key]) => key)]);
  console.log(`# found, this browser asked about keys that are nothing but tabs, blanks, line feeds and carriage returns, and keys that only look as empty, ${context.browser()?.version() ?? ''}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    NOTHING_OR_SOMETHING.map(([, key, asCarried]) => [asCarried, asCarried, true, key.trim(), [asCarried]]),
    'of a key that is nothing but tabs, blanks, line feeds and carriage returns the head, the head of the request and the key the core hears are an empty text; a no-break space and a next-line character stay',
  );
  assert.deepEqual(
    NOTHING_OR_SOMETHING.filter(([, key, asCarried]) => key.trim() === '' && asCarried !== '').map(([what]) => what),
    ['one no-break space (U+00A0)', 'eight no-break spaces', 'a no-break space between two blanks', 'a no-break space between two line feeds'],
    'of these four `trim` leaves nothing and the head carries something: `trim` is not what the browser does',
  );
});
