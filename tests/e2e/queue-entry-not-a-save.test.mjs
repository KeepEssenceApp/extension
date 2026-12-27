/* extension#85. An entry of the stored queue that is not a save.

   What is stored as the queue is a list of saves. The extension never writes anything else into it; when an entry
   of it is not a save all the same (it has no request), the worker of v1.4.4 fails on it every time it reads the
   queue, and the saves behind it are never sent and stay.

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  the failing control. What is stored as the queue has an entry that is not a save (a key and a time, no
        request) in front of a save. Not connected, the worker starts: the entry is gone from what is stored, in
        one write, and the save is the record it was. Connected again, and the queue is sent: the save reaches the
        core once, under its key; the queue is empty; nothing is thrown in the worker; no line among the saves that
        were not saved, no mark on the button, nothing handed to a notification.
     2  connected, every kind of entry that is not a save in one queue, in front of three saves, between them and
        behind them; one of the saves was queued with the `user:password@` part (extension#81). The three saves
        reach the core once each, in their order, that one without the part; the queue is empty after one write.
     3  each kind as the only entry, not connected, when the browser starts: the empty list, in one write.
     4  a queue of saves only: not connected, nothing is written at the browser's start, at the update and at a
        look at the queue; connected, sent as before.
     5  what is stored as the queue is not a list: the empty list after one write; and a press while it is not a
        list puts the save in the queue.
     6  not connected, every kind among three saves, at the browser's start and at the update: the saves, in one
        write, each the record it was but for the part; once more, and nothing is written.
     7  the options page, whose own read of the queue is answered by the case with entries that are not saves:
        it counts the saves, and asks the saves what they wait for; nothing is thrown on the page.

   The kinds are those of tests/unit/not-a-save.test.ts, where each kind is also put in front of, between and
   behind saves by itself.

   The worker is ended the way the browser ends it, and the next thing that happens starts a new one; that is done
   only while this browser is not connected, so a worker that has just started sends nothing. What is put into
   what is stored is put there by a page of the extension that is not the worker, as if it had been there before.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`). Made-up titles and addresses only (example.com); nothing but 127.0.0.1 is
   talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, until } from './helpers.mjs';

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
/** what a save that ended without being saved leaves and says: the lines, the mark, what is handed to a notification */
const said = async () => ({ lines: await kept(), mark: await mark(), notified: await wouldNotify() });
const NOTHING_SAID = { lines: [], mark: '', notified: [] };

/** a save as the extension queues one (made up) */
const aSave = (n, more = {}) => ({ key: `made-up-85-save-${n}`, request: { kind: 'link', url: `https://example.com/made-up-85-${n}`, title: `编造的一页 ${n}`, entry: 'toolbar' }, at: Date.now() - HOUR, ...more });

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
  profile = mkdtempSync(join(tmpdir(), 'ke-ext85-'));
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

/* ---------------------------------------------------------------- 1 */

test('what is stored as the queue has an entry that is not a save (a key and a time, no request) in front of a save. Not connected, the worker starts: the entry is gone from what is stored, in one write, and the save is the record it was. Connected again, the queue is sent: the save reaches the core once under its key and the queue is empty; nothing is thrown in the worker; no line, no mark, nothing handed to a notification (extension#85)', T, async () => {
  await fromTheStart();
  const notASave = { key: 'made-up-85-no-request', at: Date.now() - 2 * HOUR };
  const save = aSave(1);
  const queue = [notASave, save];
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  let read;
  try {
    /* the worker starts, not connected: what waits is read, and nothing is sent */
    await seed({ queue });
    await sleep(300);
    assert.deepEqual(await stored('queue'), queue, 'nothing has read the queue yet');
    await forget();
    await aNewWorker();
    await until('the worker to have written the queue', async () => (await written('queue')).length > 0, 4000).catch(() => {});
    await sleep(300);
    const started = { stored: await stored('queue'), changes: await written('queue'), sent: saves(from) };

    /* connected again, and the queue is looked at by that worker: awake, what it would say and what it throws noted */
    await inWorker(() => {});
    await forget();
    await connection.again();
    await wake();
    await until('the save at the core', () => saves(from).length > 0, 5000).catch(() => {});
    await sleep(500);
    read = { whenTheWorkerStarted: started, sent: saves(from), stored: await stored('queue'), changes: await written('queue'), thrown: await thrown(), ...(await said()) };
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
  console.log(`# found, an entry that is not a save in front of a save, interface ${lang}: ${JSON.stringify(read)}`);
  assert.deepEqual(
    read,
    { whenTheWorkerStarted: { stored: [save], changes: [[save]], sent: [] }, sent: [[save.key, save.request]], stored: [], changes: [[]], thrown: [], ...NOTHING_SAID },
    'when the worker starts the entry that is not a save is gone from what is stored, in one write, and the save is as it was; when the queue is sent the save reaches the core once under its key and the queue is empty; nothing is thrown; no line, no mark, nothing handed to a notification',
  );
});

/* ================================================================ what cases 2 to 7 need beyond the control */

import { startSite } from './helpers.mjs';

/** how often this worker wrote `name` since its writes are counted (`COUNT`) */
const sets = (name) => inWorker((n) => globalThis.keSets.filter((k) => k === n).length, name);
/** a word of the interface, as the browser gives it */
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);
/** the browser's own events, raised in the worker that is there: the browser is not started again and no extension
    is installed over another */
const theBrowserStarts = () => inWorker(() => void chrome.runtime.onStartup.dispatch());
const theExtensionIsUpdated = () => inWorker(() => void chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.4' }));

/** Every kind of entry that is not a save: [what it is, the entry]. The same kinds as tests/unit/not-a-save.test.ts. */
const NOT_SAVES = [
  ['null', null],
  ['a number', 5],
  ['a text', 'made-up'],
  ['true', true],
  ['false', false],
  ['a list', []],
  ['a list that holds a save', [aSave(60)]],
  ['a key and a time, no request', { key: 'made-up-85-no-request', at: 1 }],
  ['a record with nothing in it', {}],
  ['its request is null', { key: 'made-up-85-request-null', request: null, at: 1 }],
  ['its request is a number', { key: 'made-up-85-request-number', request: 5, at: 1 }],
  ['its request is a text', { key: 'made-up-85-request-text', request: 'made-up', at: 1 }],
  ['its request is true', { key: 'made-up-85-request-true', request: true, at: 1 }],
  ['its request is false', { key: 'made-up-85-request-false', request: false, at: 1 }],
  ['its request is a list', { key: 'made-up-85-request-list', request: [], at: 1 }],
  ['its request is a list that holds a request', { key: 'made-up-85-request-list-2', request: [{ kind: 'link', url: 'https://example.com/made-up-85-in-a-list' }], at: 1 }],
];
/** an address as an older version queued it, and the same address as it is to wait and to be sent (extension#81) */
const CAME = 'https://someone:made-up-word@example.com/made-up-85-reset?step=2&from=made-up#part-3';
const WAITS = 'https://example.com/made-up-85-reset?step=2&from=made-up#part-3';
const PART = /someone|made-up-word/;
/** Three saves, the second queued with the part in its address, and every kind that is not a save in front of
    them, between them and behind them: what is stored, and the saves in it as they are to wait. */
const mixed = () => {
  const [a, c] = [aSave(1), aSave(3, { reached: true })];
  const b = aSave(2, { request: { kind: 'link', url: CAME, title: '编造的旧的一页', entry: 'toolbar' } });
  const not = NOT_SAVES.map(([, entry]) => entry);
  return { stored: [...not.slice(0, 6), a, ...not.slice(6, 11), b, ...not.slice(11), c, null], saves: [a, { ...b, request: { ...b.request, url: WAITS } }, c] };
};
/** what happened since `from` and the last `forget`: what the core was sent, what is stored, every change of it */
const looked = async (from) => ({ sent: saves(from), stored: await stored('queue'), changes: await written('queue'), thrown: await thrown(), ...(await said()) });

/* ---------------------------------------------------------------- 2 */

test('connected, and every kind of entry that is not a save is in what is stored, in front of three saves, between them and behind them; the second save was queued with the `user:password@` part by an older version. The queue is sent: the three saves reach the core once each, in their order, under their keys, the second without the part; the queue is empty after one write; nothing is thrown, no line, no mark, nothing handed to a notification', T, async () => {
  await fromTheStart();
  const queue = mixed();
  const from = backend.fake.state.requests.length;
  await inWorker(() => {}); // awake, and what it would say is noted, before anything is there to be sent
  await seed({ queue: queue.stored });
  await wake();
  await until('the three saves at the core', () => saves(from).length >= 3, 10000).catch(() => {});
  await sleep(500);
  const read = await looked(from);
  console.log(`# found, every kind among three saves, sent, interface ${lang}: ${JSON.stringify({ ...read, changes: read.changes.map((q) => (Array.isArray(q) ? q.length : q)) }).replace(PART, 'THE-PART')}`);
  assert.deepEqual(read.sent, queue.saves.map((e) => [e.key, e.request]), 'the three saves, once each, in their order, under their keys; the second without the part');
  assert.ok(!PART.test(JSON.stringify(heard(from))), 'nothing of the part in anything the core was sent');
  assert.deepEqual([read.stored, read.changes.at(-1)], [[], []], 'the queue is empty');
  assert.equal(read.changes.length, 2, 'two changes of what is stored: the one the case put there, and the empty list');
  assert.deepEqual([read.thrown, read.lines, read.mark, read.notified], [[], [], '', []], 'nothing is thrown; no line, no mark, nothing handed to a notification');
});

/* ---------------------------------------------------------------- 3 */

test('each kind of entry that is not a save, as the only entry of what is stored, while this browser is not connected: when the browser starts, what is stored is the empty list after one write of the worker; nothing is sent, nothing is thrown, nothing is said', T, async () => {
  await fromTheStart();
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  const found = {};
  try {
    for (const [what, entry] of NOT_SAVES) {
      await inWorker(() => {});
      await seed({ queue: [entry] });
      await forget();
      const before = await sets('queue');
      await theBrowserStarts();
      await until(`${what}: the worker to have written the queue`, async () => (await written('queue')).length > 0, 4000).catch(() => {});
      await sleep(150);
      found[what] = { stored: await stored('queue'), changes: await written('queue'), writes: (await sets('queue')) - before };
      assert.deepEqual(found[what], { stored: [], changes: [[]], writes: 1 }, `${what}: gone from what is stored, in one write`);
    }
    assert.deepEqual({ sent: saves(from), thrown: await thrown(), ...(await said()) }, { sent: [], thrown: [], ...NOTHING_SAID }, 'nothing is sent, nothing is thrown, nothing is said');
    console.log(`# found, each kind as the only entry, interface ${lang}: ${Object.keys(found).length} kinds, each ${JSON.stringify(found.null)}`);
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
});

/* ---------------------------------------------------------------- 4 */

test('a queue in which every entry is a save. Not connected: when the browser starts, when the extension is updated and when the queue is looked at, the worker writes nothing and what is stored does not change. Connected: the saves are sent as before, in their order, and the one write is the empty list', T, async () => {
  await fromTheStart();
  const queue = [aSave(1), aSave(2, { busy: { times: 1, until: Date.now() - 1000 }, reached: true }), aSave(3)];
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  let quiet;
  try {
    await inWorker(() => {});
    await seed({ queue });
    await forget();
    const before = await sets('queue');
    await theBrowserStarts();
    await theExtensionIsUpdated();
    await wake();
    await sleep(800);
    quiet = { writes: (await sets('queue')) - before, changes: await written('queue'), stored: await stored('queue'), sent: saves(from) };
  } finally {
    await connection.again();
  }
  assert.deepEqual(quiet, { writes: 0, changes: [], stored: queue, sent: [] }, 'not connected: nothing is written, and the queue is as it was put there');
  await inWorker(() => {});
  await forget();
  await wake();
  await until('the three saves at the core', () => saves(from).length >= 3, 10000).catch(() => {});
  await sleep(500);
  const read = await looked(from);
  console.log(`# found, saves only, interface ${lang}: ${JSON.stringify({ quiet: { ...quiet, stored: quiet.stored.length }, sent: read.sent.map(([key]) => key), changes: read.changes, thrown: read.thrown })}`);
  assert.deepEqual(read, { sent: queue.map((e) => [e.key, e.request]), stored: [], changes: [[]], thrown: [], ...NOTHING_SAID }, 'connected: each save once under its key, in its order; one write, the empty list');
});

/* ---------------------------------------------------------------- 5 */

test('what is stored as the queue is not a list (a text, a number, true, a record), while this browser is not connected: when the browser starts it is the empty list after one write, and nothing is thrown. With a text stored there, the button is pressed on a page: the save waits in the queue, by itself, and the page says that it waits to be connected', T, async () => {
  await fromTheStart();
  site = await startSite();
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  const found = {};
  try {
    for (const [what, value] of [['a text', 'made-up'], ['a number', 5], ['true', true], ['a record', { 0: aSave(1) }]]) {
      await inWorker(() => {});
      await seed({ queue: value });
      await forget();
      const before = await sets('queue');
      await theBrowserStarts();
      await until(`${what}: the worker to have written the queue`, async () => (await written('queue')).length > 0, 4000).catch(() => {});
      await sleep(150);
      found[what] = { stored: await stored('queue'), changes: await written('queue'), writes: (await sets('queue')) - before };
      assert.deepEqual(found[what], { stored: [], changes: [[]], writes: 1 }, `${what}: the empty list, in one write`);
    }
    /* a press while what is stored is not a list: the save is put in the queue */
    await inWorker(() => {});
    await seed({ queue: 'made-up' });
    await forget();
    const page = await context.newPage();
    try {
      await page.goto(`${site.url}/not-a-list-85`);
      await page.bringToFront();
      const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
      await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
      await until('the save to wait', async () => Array.isArray(await stored('queue')), 10000).catch(() => {});
      await sleep(300);
      const queue = await stored('queue');
      const sentence = await page.locator('#keepessence-toast .text').textContent({ timeout: 5000 }).catch(() => null);
      found.pressed = { stored: Array.isArray(queue) ? queue.map((e) => e.request?.url) : queue, sentence, sent: saves(from), thrown: await thrown() };
      console.log(`# found, what is stored is not a list, interface ${lang}: ${JSON.stringify(found)}`);
      assert.deepEqual(found.pressed, { stored: [`${site.url}/not-a-list-85`], sentence: await word('not_connected'), sent: [], thrown: [] }, 'the save waits by itself, the page says that it waits to be connected, nothing is sent and nothing is thrown');
    } finally {
      await page.close();
      await closeOptions(); // a press while not connected opens the options page
    }
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
    await quietly(() => site?.close());
    site = null;
  }
});

/* ---------------------------------------------------------------- 6 */

test('not connected, and every kind of entry that is not a save is in what is stored, among three saves: when the browser starts, and when the extension is updated, what is stored is the three saves after one write of the worker, each the record it was but for the part in the address of the second; read again, nothing is written; nothing is sent, nothing is thrown, nothing is said', T, async () => {
  await fromTheStart();
  const from = backend.fake.state.requests.length;
  const connection = await notConnected();
  const found = {};
  try {
    for (const [place, happens] of [['the browser starts', theBrowserStarts], ['the extension is updated', theExtensionIsUpdated]]) {
      const queue = mixed();
      await inWorker(() => {});
      await seed({ queue: queue.stored });
      await forget();
      const before = await sets('queue');
      await happens();
      await until(`${place}: the worker to have written the queue`, async () => (await written('queue')).length > 0, 4000).catch(() => {});
      await sleep(300);
      const once = { stored: await stored('queue'), changes: await written('queue'), writes: (await sets('queue')) - before };
      /* the same place once more: what is stored is the saves now, and nothing is written */
      await forget();
      await happens();
      await sleep(500);
      const again = { changes: await written('queue'), writes: (await sets('queue')) - before - once.writes };
      found[place] = { stored: once.stored.map((e) => e.key), changes: once.changes.length, writes: once.writes, again };
      assert.deepEqual(once, { stored: queue.saves, changes: [queue.saves], writes: 1 }, `${place}: the saves, in one write`);
      assert.deepEqual(again, { changes: [], writes: 0 }, `${place}, once more: nothing is written`);
    }
    console.log(`# found, every kind among three saves, not connected, interface ${lang}: ${JSON.stringify(found)}`);
    assert.deepEqual({ sent: saves(from), thrown: await thrown(), ...(await said()) }, { sent: [], thrown: [], ...NOTHING_SAID }, 'nothing is sent, nothing is thrown, nothing is said');
  } finally {
    await connection.again();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
});

/* ---------------------------------------------------------------- 7 */

test('the options page reads what is stored as the queue by itself. Its read is answered by the case with entries that are not saves around two saves, one of which waits for KeepEssence (what is stored holds no queue, so the worker has nothing to drop): connected, the page says that two wait, to be saved automatically; a change of the queue is followed the same way; not connected, it says that two wait for the connection; nothing is thrown on the page', T, async () => {
  await fromTheStart();
  const handed = [null, aSave(1, { reached: true }), { key: 'made-up-85-no-request', at: 1 }, 'made-up', aSave(2), [], { key: 'made-up-85-request-text', request: 'made-up', at: 1 }];
  options = await context.newPage();
  await options.addInitScript((queue) => {
    window.keThrown = [];
    window.addEventListener('unhandledrejection', (e) => void window.keThrown.push(String(e.reason)));
    window.addEventListener('error', (e) => void window.keThrown.push(String(e.error ?? e.message)));
    const get = globalThis.chrome?.storage?.local?.get?.bind(chrome.storage.local);
    /* what the page reads of the queue is what the case hands it; everything else is what is stored */
    if (get) chrome.storage.local.get = async (keys) => ({ ...(await get(keys)), ...([keys].flat().includes('queue') ? { queue } : {}) });
  }, handed);
  const pageThrew = [];
  options.on('pageerror', (e) => void pageThrew.push(String(e)));
  const connection = { again: async () => {} };
  try {
    await options.goto(OPTIONS());
    await options.waitForLoadState();
    await until('the connected view', async () => (await view()) === 'connected', 30000);
    const line = async (name) => ((await options.locator(`#${name}`).isVisible()) ? ((await options.locator(`#${name}`).textContent()) ?? '').trim() : null);
    const both = async () => ({ top: await line('waiting-line'), small: await line('queued-line') });
    const busy = await word('opt_queued_busy', '2');
    await until('the small line', async () => (await line('queued-line')) !== null, 5000).catch(() => {});
    const opened = await both();
    /* the queue changes in what is stored (a save is put there by the case, and taken out again): the page follows
       it by the names that changed, and reads the queue again */
    await inWorker(() => {});
    await seed({ queue: [aSave(9, { busy: { times: 1, until: Date.now() + 10 * 60 * 1000 }, reached: true })] });
    await sleep(600);
    const followed = await both();
    await aside.evaluate(() => chrome.storage.local.remove('queue'));
    await sleep(300);
    /* not connected: the sentence at the top of the card */
    Object.assign(connection, await notConnected());
    await until('the sentence at the top', async () => (await line('waiting-line')) !== null, 8000).catch(() => {});
    const apart = await both();
    const read = { opened, followed, apart, thrown: [...(await options.evaluate(() => window.keThrown)), ...pageThrew] };
    console.log(`# found, the options page handed entries that are not saves, interface ${lang}: ${JSON.stringify(read)}`);
    assert.deepEqual(read, { opened: { top: null, small: busy }, followed: { top: null, small: busy }, apart: { top: await word('opt_queued_connect', '2'), small: null }, thrown: [] }, 'two saves are counted, and what they wait for is asked of the saves; nothing is thrown on the page');
  } finally {
    await connection.again();
    await closeOptions();
    await quietly(() => inWorker(() => chrome.storage.local.remove(['queue', 'notSaved'])));
  }
});
