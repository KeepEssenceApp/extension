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
