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
  await standAside();
  /* the page the browser opens by itself when the extension is installed is not used */
  await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())), 4000).catch(() => null);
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
        be not saved and has a line of its own; "Got it" takes away the line it is pressed on, and only that one. */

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
