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
