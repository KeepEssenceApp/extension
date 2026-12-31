/* extension#30. The alarm that goes with a save that waits: when it is set, when it is set again, and when it is
   taken away.

   A save that waits is sent again by the worker's own timer, and the timer goes with the worker. Beside the timer
   the extension sets one alarm (`ke-queue`), thirty seconds ahead, for which the browser starts a worker it had
   stopped. This file holds where that alarm is and is not, with the worker awake the whole time:

     1  a press that waits sets the alarm, thirty seconds ahead, once (it does not repeat); a look that leaves the
        save waiting sets it again from then; the look that sends the save takes the alarm away. The save reaches
        the core as often as before: once at the press, once at each look.
     2  nothing waits, and an alarm is there all the same (put there by hand): while this browser is not connected a
        look leaves it alone, as it leaves the queue alone; connected, the next look takes it away, and sends nothing.
     3  the browser starts, and the extension is updated (the browser's own events, raised in the worker that is
        there, as docs/pitfalls.md says a case does it): with a save waiting the alarm is set again, also while this
        browser is not connected; with nothing waiting none is set; the queue is not written and nothing is sent.
     4  the file leaves nothing behind: nothing waits and no alarm is set.

   What is not here, because the worker has to be stopped or the browser closed for it:
   tests/e2e/wake-sends-what-waits.test.mjs, tests/e2e/wake-after-the-browser-starts-again.test.mjs and
   tests/e2e/wake-ends-a-save-as-today.test.mjs.

   The alarm is read from a page of the extension that is not the worker; reading it wakes nobody. The worker is
   never stopped here, and no alarm is left to its time: every case takes its alarm away before it ends.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`). Made-up titles and addresses only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
/** the name the extension sets its one alarm under, and how far ahead (src/background.ts, WAKE and WAKE_MS) */
const ALARM = 'ke-queue';
const AHEAD = 30000;

let backend, site, context, id, profile, aside, options, lang;

/** never throws and never hangs: for the tidy-up */
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the browser and the worker */

/** `step`, or an error that says what was not done in time */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
/** whether this worker answers; one that is being ended may never do */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, from the page that stands aside. */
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
const inWorker = (fn, arg) =>
  within('a step in the worker', 40000, (async () => {
    const worker = await sw();
    await worker.evaluate(QUIET);
    return worker.evaluate(fn, arg);
  })());
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
/** the queue is looked at again, by the worker that is there */
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online')));
/** a word only this worker knows: another worker (one that started since) does not have it */
const sameWorker = async (word) => (word === undefined ? inWorker(() => (globalThis.keWord ??= crypto.randomUUID())) : (await inWorker(() => globalThis.keWord ?? null)) === word);

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored, the
   mark and the alarm are read, without the worker being asked. It also notes every change of the stored queue the
   browser tells of. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  await aside.evaluate(() => {
    window.keChanges = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && 'queue' in changes) window.keChanges.push(changes.queue.newValue ?? null);
    });
  });
}
/** what is stored under `key`, as it is (null when there is nothing) */
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k] ?? null, key);
const queued = async () => (await stored('queue')) ?? [];
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** every change of the stored queue since the last `forget`: what was stored after each */
const written = () => aside.evaluate(() => window.keChanges);
const forget = () => aside.evaluate(() => void (window.keChanges = []));
/** Something is put into what is stored as it is given, by this page and not by the worker. */
const seed = (items) => aside.evaluate((i) => chrome.storage.local.set(i), items);

/** the extension's alarm as the browser has it (null: there is none) */
const alarm = () => aside.evaluate(async (n) => (await chrome.alarms.get(n)) ?? null, ALARM);
/** the names of all the alarms the extension has */
const alarms = () => aside.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name));
/** the alarm is taken away by hand, or put there by hand `minutes` ahead: by this page and not by the worker */
const noAlarm = () => aside.evaluate((n) => chrome.alarms.clear(n), ALARM);
const anAlarm = (minutes) => aside.evaluate(([n, m]) => chrome.alarms.create(n, { delayInMinutes: m }), [ALARM, minutes]);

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
/** The connection is taken out of what is stored by hand, and `again` puts it back as it was: while it is out, a
    look at the queue returns before it reads it. */
async function notConnected() {
  const connection = await aside.evaluate(() => chrome.storage.local.get(['credential', 'device']));
  assert.ok(connection.credential && connection.device, 'connected before this step');
  await aside.evaluate(() => chrome.storage.local.remove(['credential', 'device']));
  return { again: () => seed(connection) };
}

/* ---------------------------------------------------------------- the core, and a press */

/** from here on the core cannot take a save: what stands in front of it answers 503 to each */
const busy = () => void (backend.fake.state.inFront = { status: 503, body: 'made-up: busy', where: (method, path) => method === 'POST' && path === '/v1/items' });
/** from here on the core takes every save */
const takes = () => void (backend.fake.state.inFront = null);
/** the saves of this address that reached the core's port, taken or not: the key each came under */
const sentOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => r.headers['idempotency-key']);
/** every save that reached the core's port since request number `from` */
const savesSince = (from) => backend.fake.state.requests.slice(from).filter((r) => r.method === 'POST' && r.path === '/v1/items').length;
/** what the core holds of this address */
const atTheCore = (pageUrl) => backend.fake.state.items.filter((i) => i.request?.url === pageUrl);

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
/** the toolbar button is pressed on this page */
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
}
/** the save of this page waits in the queue: its entry, as it is stored */
const waiting = (pageUrl) => until('the save of the page to wait in the queue', async () => (await queued()).find((e) => e.request?.url === pageUrl), 20000);

/** a save as the extension queues one (made up) */
const aSave = (n) => ({ key: `made-up-30-save-${n}`, request: { kind: 'link', url: `https://example.com/made-up-30-${n}`, title: `编造的一页 ${n}`, entry: 'toolbar' }, at: Date.now() - 60000 });

/** every case starts from the same place: connected, the core there, nothing waiting, no line, no mark, no alarm,
    nothing noted, no options page */
async function fromTheStart() {
  backend.fake.state.stillWorking = false;
  takes();
  await closeOptions();
  await until(
    'nothing to wait and no line',
    async () => {
      await inWorker(() => chrome.storage.local.remove(['queue', 'notSaved']));
      await sleep(400); // a look at the queue that was under way may have written it back
      return (await stored('queue')) === null && ((await stored('notSaved')) ?? []).length === 0;
    },
    20000,
  );
  await connected();
  await noAlarm();
  await until('no mark', async () => (await mark()) === '', 8000);
  await inWorker(() => chrome.storage.session.remove('keWouldNotify'));
  await forget();
}
/** what a case leaves: nothing waits, no alarm, nothing said outside a page */
async function nothingLeft(what) {
  assert.deepEqual(await queued(), [], `${what}: nothing waits`);
  assert.deepEqual(await alarms(), [], `${what}: no alarm is set`);
  assert.deepEqual([(await stored('notSaved')) ?? [], await mark(), await wouldNotify()], [[], '', []], `${what}: no line, no mark, nothing handed to a notification`);
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext30-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* the page the browser opens by itself when the extension is installed is waited for first, until it is there and
     has loaded; only then is the page that stands aside opened (extension#95) */
  const first = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await first.waitForLoadState();
  await standAside();
  await closeOptions();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   site, the core, the profile. The alarm goes with the browser's profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.inFront = null;
  await quietly(() => aside?.evaluate((n) => chrome.alarms.clear(n), ALARM));
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('a press that waits sets the alarm thirty seconds ahead, once; a look that leaves the save waiting sets it again from then; the look that sends the save takes the alarm away (extension#30)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to answer 503 from here; covered against the fake core');
  await fromTheStart();
  const pageUrl = `${site.url}/wake-30-set-and-taken-away`;
  const page = await open(pageUrl);
  const found = {};
  try {
    assert.equal(await alarm(), null, 'nothing waits: no alarm');
    busy();
    const pressedAt = Date.now();
    await press(page);
    const entry = await waiting(pageUrl);
    const first = await until('the alarm of the save that waits', alarm, 8000);
    found.at_the_press = { ahead_of_the_press: first.scheduledTime - pressedAt, repeats: first.periodInMinutes ?? null, all: await alarms() };
    assert.equal(first.name, ALARM);
    assert.ok(first.scheduledTime - pressedAt >= AHEAD - 1000 && first.scheduledTime - Date.now() <= AHEAD, `thirty seconds from when it was set: ${JSON.stringify(found.at_the_press)}`);
    assert.equal(first.periodInMinutes, undefined, 'it does not repeat: the look it is for sets the next one');
    assert.deepEqual(found.at_the_press.all, [ALARM], 'the one alarm');
    assert.deepEqual(sentOf(pageUrl), [entry.key], 'the save reached the core\'s port once, at the press');

    /* a look that leaves it waiting: the alarm is counted from that look */
    await sleep(1500);
    await wake();
    const second = await until('the alarm to be set again', async () => {
      const now = await alarm();
      return now && now.scheduledTime > first.scheduledTime ? now : null;
    }, 8000);
    found.after_a_look_that_left_it = { later_by: second.scheduledTime - first.scheduledTime, all: await alarms() };
    assert.ok(second.scheduledTime - first.scheduledTime >= 1000, JSON.stringify(found.after_a_look_that_left_it));
    assert.deepEqual(found.after_a_look_that_left_it.all, [ALARM], 'still the one alarm: set again, it took the place of the one before');
    assert.deepEqual((await queued()).map((e) => e.key), [entry.key], 'the save still waits, under its key');
    assert.deepEqual(sentOf(pageUrl), [entry.key, entry.key], 'sent once more, by that look');

    /* the look that sends it */
    takes();
    await wake();
    await until('the queue to empty', async () => (await queued()).length === 0);
    await until('the alarm to be taken away', async () => (await alarm()) === null, 8000);
    found.after_the_look_that_sent_it = { all: await alarms(), at_the_core: atTheCore(pageUrl).length, sent: sentOf(pageUrl).length };
    assert.deepEqual(found.after_the_look_that_sent_it, { all: [], at_the_core: 1, sent: 3 }, 'saved once; nothing waits; no alarm');
    console.log(`# found, the alarm of a save that waits, interface ${lang}: ${JSON.stringify(found)}`);
    await nothingLeft('after the save went out');
  } finally {
    takes();
    await page.close().catch(() => {});
  }
});

/* ---------------------------------------------------------------- 2 */

test('nothing waits and an alarm is there all the same: not connected, a look leaves it alone; connected, the next look takes it away and sends nothing (extension#30)', T, async () => {
  await fromTheStart();
  const from = backend.fake?.state.requests.length ?? 0;
  const found = {};
  /* not connected first, so that no look takes away the alarm that is put there by hand before it is read */
  const connection = await notConnected();
  try {
    await anAlarm(10);
    const there = await until('the alarm that was put there', alarm, 5000);
    await wake();
    await sleep(800);
    found.not_connected = (await alarm())?.scheduledTime === there.scheduledTime;
    assert.equal(found.not_connected, true, 'not connected: the look returns before it reads the queue, and the alarm is as it was');
  } finally {
    await connection.again();
  }
  await wake();
  await until('the alarm to be taken away', async () => (await alarm()) === null, 8000);
  found.connected = await alarms();
  if (backend.fake) assert.equal(savesSince(from), 0, 'nothing was sent: nothing waits');
  console.log(`# found, an alarm with nothing waiting, interface ${lang}: ${JSON.stringify(found)}`);
  await nothingLeft('after the look');
});

/* ---------------------------------------------------------------- 3 */

test('the browser starts, the extension is updated: with a save waiting the alarm is set again, connected or not; with nothing waiting none is set; the queue is not written and nothing is sent (extension#30)', T, async () => {
  await fromTheStart();
  const from = backend.fake?.state.requests.length ?? 0;
  const found = {};
  const STARTS = () => void chrome.runtime.onStartup.dispatch();
  const UPDATED = () => void chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.16' });
  /* not connected: a look sends nothing and leaves the alarm alone, so what is read is what the two events did */
  const connection = await notConnected();
  try {
    const word = await sameWorker();
    const waits = [aSave(1), aSave(2)];
    for (const [place, event] of [['the browser starts', STARTS], ['the extension is updated', UPDATED]]) {
      /* a save waits (put there as if it had waited before), and there is no alarm */
      await seed({ queue: waits });
      await noAlarm();
      await forget();
      assert.equal(await alarm(), null, `${place}: no alarm before`);
      const before = Date.now();
      await inWorker(event);
      const set = await until(`${place}: the alarm`, alarm, 8000);
      await sleep(600);
      const one = { ahead: set.scheduledTime - before, repeats: set.periodInMinutes ?? null, all: await alarms(), written: (await written()).length };
      assert.ok(one.ahead >= AHEAD - 1000 && set.scheduledTime - Date.now() <= AHEAD, `${place}: thirty seconds from then: ${JSON.stringify(one)}`);
      assert.deepEqual([one.repeats, one.all, one.written], [null, [ALARM], 0], `${place}: the one alarm, once; the queue was read and not written`);
      assert.deepEqual(await queued(), waits, `${place}: what waits is as it was`);

      /* nothing waits: none is set */
      await seed({ queue: [] });
      await noAlarm();
      await forget();
      await inWorker(event);
      await sleep(1200);
      one.with_nothing_waiting = { all: await alarms(), written: (await written()).length };
      assert.deepEqual(one.with_nothing_waiting, { all: [], written: 0 }, `${place}: nothing waits, no alarm`);
      found[place] = one;
    }
    assert.ok(await sameWorker(word), 'one worker for both places: neither was a worker starting');
    if (backend.fake) assert.equal(savesSince(from), 0, 'not connected: nothing was sent at either place');
  } finally {
    await seed({ queue: [] });
    await noAlarm();
    await connection.again();
  }
  console.log(`# found, the alarm at the browser's start and at an update, interface ${lang}: ${JSON.stringify(found)}`);
  await nothingLeft('after both places');
});

/* ---------------------------------------------------------------- 4 */

test('the file leaves nothing behind: nothing waits and no alarm is set (extension#30)', T, async () => {
  await fromTheStart();
  await wake();
  await sleep(800);
  await nothingLeft('at the end');
});
