/* extension#30. The worker is stopped while a save waits: the save goes out because of the alarm.

   A save that waits was sent again by the worker's own timer, and the timer goes with the worker: once the browser
   had stopped the worker, the save stayed where it was until something else started a worker (a press, the options
   page, the browser starting). Now an alarm is set beside the timer, thirty seconds ahead, and the browser starts a
   worker for it; a worker that starts looks at the queue.

   In a real Chromium with the unpacked test build, against the fake core on this machine, one case:

     a page is saved while the core cannot take a save (503): the save waits, and its alarm is set. The worker is
     ended the way the browser ends it. From then on nothing is pressed, no page of the extension is touched and the
     worker is asked nothing. At the alarm's time, and not before, the save reaches the core's port: once. The core
     still cannot take it, so it waits on, under its key, and the alarm is set again, thirty seconds from that look.
     The worker is ended again, and now the core takes saves: at the second alarm's time the save reaches the core
     once more and is saved, once. Nothing waits then, and no alarm is left. Nothing was said outside a page: no
     mark on the button, no line among the saves that were not saved, no notification.

   "Once" at the first alarm is what holds that the alarm starts one look and not two: a save the core answers 503
   is sent again at every look.

   What is read while the worker is stopped is read from this process (what reached the core's port, and when) and
   from the browser's list of targets; neither wakes a worker. What the extension stores, its mark and its alarm are
   read from a page of the extension that is not the worker.

   This file is for a machine where nobody sits (CI): a worker that the browser starts by itself cannot be told
   beforehand to note a system notification instead of showing it. None is expected here.
   Made-up pages and words only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 170000 };
/** the name the extension sets its one alarm under, and how far ahead (src/background.ts, WAKE and WAKE_MS) */
const ALARM = 'ke-queue';
const AHEAD = 30000;
/** how long after an alarm's time the save is waited for, and how much earlier than that time counts as "at" it */
const LATE = 20000;
const EARLY = 2000;

let backend, site, context, id, profile, aside, options, lang;
/** when each request reached the core's port, by this process's clock (the fake core keeps no times) */
const arrivals = [];

/** never throws and never hangs: for the tidy-up */
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the browser and the worker */

/** `step`, or an error that says what was not done in time */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
/** whether this worker answers; one that is being ended may never do */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if need be. Only used before the worker is stopped. */
async function sw() {
  await within('waking the worker', 8000, aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
}
const inWorker = (fn, arg) => within('a step in the worker', 40000, (async () => (await sw()).evaluate(fn, arg))());

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored, the
   mark, the alarm and the notifications are read, without the worker being asked. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k] ?? null, key);
const queued = async () => (await stored('queue')) ?? [];
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** the system notifications the browser holds for the extension now */
const notifications = async () => Object.keys(await aside.evaluate(() => chrome.notifications.getAll())).length;
/** the extension's alarm as the browser has it (null: there is none) */
const alarm = () => aside.evaluate(async (n) => (await chrome.alarms.get(n)) ?? null, ALARM);
const alarms = () => aside.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name));

/** The worker is ended the way the browser ends it (docs/pitfalls.md). Nothing starts another one here. */
async function stopWorker() {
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
}
/** Nothing is asked of the worker and nothing is pressed, until `done()` is true or the time `endAt` has come. Four
    times a second the browser is asked which targets it has (asking wakes nobody): every change of "a worker of the
    extension is listed" is handed back, with its time. */
async function nobodyTouchesIt(endAt, done) {
  const listed = [];
  const cdp = await context.newCDPSession(aside);
  let last;
  try {
    for (;;) {
      const there = await cdp.send('Target.getTargets').then((r) => r.targetInfos.some((t) => t.type === 'service_worker' && t.url.includes(id)), () => undefined);
      if (there !== undefined && there !== last) listed.push({ at: Date.now(), there });
      if (there !== undefined) last = there;
      if ((await done()) || Date.now() >= endAt) break;
      await sleep(250);
    }
  } finally {
    await cdp.detach().catch(() => {});
  }
  return listed;
}

/* ---------------------------------------------------------------- the options page: only to connect */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
async function closeOptions() {
  for (const p of context.pages().filter((p) => p.url().startsWith(OPTIONS()))) await p.close();
  options = null;
}
const view = () => options.locator('#connection').getAttribute('data-view');
const code = async () => ((await options.locator('#code').textContent()) ?? '').trim();
/** This browser is connected, by an options page that is closed again. */
async function connected() {
  options = await context.newPage();
  await options.goto(OPTIONS());
  await options.waitForLoadState();
  await until('the connect view', async () => (await view()) === 'connect');
  const fresh = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()) ? code() : null));
  assert.equal((await backend.approve(fresh)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
  await closeOptions();
}

/* ---------------------------------------------------------------- the core, and a press */

/** from here on the core cannot take a save: what stands in front of it answers 503 to each */
const busy = () => void (backend.fake.state.inFront = { status: 503, body: 'made-up: busy', where: (method, path) => method === 'POST' && path === '/v1/items' });
/** from here on the core takes every save */
const takes = () => void (backend.fake.state.inFront = null);
/** the saves under this key that reached the core's port since `since`, taken or not */
const sends = (key, since = 0) => arrivals.filter((a) => a.at >= since && a.method === 'POST' && a.path === '/v1/items' && a.key === key);
/** what the core holds of this address */
const atTheCore = (pageUrl) => backend.fake.state.items.filter((i) => i.request?.url === pageUrl);

/** the toolbar button is pressed on this page */
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
}
/** the save of this page waits in the queue: its entry, as it is stored */
const waiting = (pageUrl) => until('the save of the page to wait in the queue', async () => (await queued()).find((e) => e.request?.url === pageUrl), 20000);

before(async () => {
  backend = await startBackend();
  if (backend.fake) {
    const requests = backend.fake.state.requests;
    const push = requests.push.bind(requests);
    requests.push = (r) => {
      arrivals.push({ at: Date.now(), method: r.method, path: r.path, key: r.headers?.['idempotency-key'] ?? null });
      return push(r);
    };
  }
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext30-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* the page the browser opens by itself when the extension is installed is waited for first, until it is there and
     has loaded; only then is the page that stands aside opened (extension#95) */
  const first = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await first.waitForLoadState();
  await standAside();
  await closeOptions();
  await connected();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the case did: the browser, the
   site, the core, the profile. The alarm goes with the browser's profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.inFront = null;
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

test('the worker is stopped while a save waits: at the alarm\'s time, and not before, the save reaches the core once; it still waits, and the alarm is set again; the worker stopped again, the save goes out at that alarm\'s time and is saved once; then nothing waits and no alarm is left (extension#30)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to answer 503 from here; covered against the fake core');
  const pageUrl = `${site.url}/wake-30-sent-by-the-alarm`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  const found = {};

  /* a save waits, and its alarm is set */
  busy();
  const pressedAt = Date.now();
  await press(page);
  const entry = await waiting(pageUrl);
  const first = await until('the alarm of the save that waits', alarm, 8000);
  const S1 = first.scheduledTime;
  assert.ok(S1 - pressedAt >= AHEAD - 1000, `thirty seconds from when it was set: ${S1 - pressedAt} ms after the press`);
  assert.deepEqual(await alarms(), [ALARM], 'the one alarm');
  assert.equal(sends(entry.key).length, 1, 'the save reached the core\'s port once, at the press');

  /* the worker is stopped; nobody touches the extension */
  await stopWorker();
  const stoppedAt = Date.now();
  assert.ok(S1 - stoppedAt > 10000, `the worker was stopped well before the alarm's time: ${S1 - stoppedAt} ms before it`);
  const listed1 = await nobodyTouchesIt(S1 + LATE, () => sends(entry.key, stoppedAt).length > 0);
  const got1 = sends(entry.key, stoppedAt)[0];
  found.first_alarm = {
    set_after_the_press: S1 - pressedAt,
    stopped_before_its_time: S1 - stoppedAt,
    the_save_reached_the_core_after_its_time: got1 ? got1.at - S1 : null,
    a_worker_was_listed: listed1.map((l) => [l.at - S1, l.there]),
  };
  assert.ok(got1, `the save reached the core's port again with the worker stopped and nobody touching the extension: ${JSON.stringify(found)}`);
  assert.ok(got1.at >= S1 - EARLY, `at the alarm's time and not before: ${JSON.stringify(found)}`);

  /* one look: the save, which is sent again at every look while the core answers 503, was sent once */
  await sleep(4000);
  const second = await alarm();
  found.after_the_first_alarm = { sent: sends(entry.key, stoppedAt).length, waits: (await queued()).map((e) => e.key === entry.key), alarm_from_that_look: second ? second.scheduledTime - got1.at : null, all: await alarms() };
  assert.equal(found.after_the_first_alarm.sent, 1, `one look at the queue: ${JSON.stringify(found)}`);
  assert.deepEqual(found.after_the_first_alarm.waits, [true], 'the core could not take it: the save still waits, under its key');
  assert.ok(second && second.scheduledTime > S1 && second.scheduledTime - got1.at >= AHEAD - EARLY, `the alarm is set again, thirty seconds from that look: ${JSON.stringify(found)}`);
  assert.deepEqual(found.after_the_first_alarm.all, [ALARM], 'still the one alarm');
  const S2 = second.scheduledTime;

  /* the core takes saves again; the worker the alarm started is stopped too, and with it its timer */
  takes();
  await stopWorker();
  const stoppedAgainAt = Date.now();
  assert.ok(S2 - stoppedAgainAt > 10000, `stopped well before the second alarm's time: ${S2 - stoppedAgainAt} ms before it`);
  const listed2 = await nobodyTouchesIt(S2 + LATE, () => atTheCore(pageUrl).length > 0);
  const got2 = sends(entry.key, stoppedAgainAt)[0];
  found.second_alarm = {
    stopped_before_its_time: S2 - stoppedAgainAt,
    the_save_reached_the_core_after_its_time: got2 ? got2.at - S2 : null,
    a_worker_was_listed: listed2.map((l) => [l.at - S2, l.there]),
  };
  assert.ok(got2, `the save reached the core's port with the worker stopped and nobody touching the extension: ${JSON.stringify(found)}`);
  assert.ok(got2.at >= S2 - EARLY, `at the second alarm's time and not before: ${JSON.stringify(found)}`);

  /* saved once; nothing waits; no alarm; nothing said outside a page */
  await until('the queue to empty', async () => (await queued()).length === 0, 15000);
  await until('the alarm to be taken away', async () => (await alarm()) === null, 8000);
  await sleep(2000);
  found.at_the_end = {
    at_the_core: atTheCore(pageUrl).length,
    sent_in_all: sends(entry.key).length,
    sent_after_the_second_stop: sends(entry.key, stoppedAgainAt).length,
    waits: (await queued()).length,
    alarms: await alarms(),
    mark: await mark(),
    lines: ((await stored('notSaved')) ?? []).length,
    notifications: await notifications(),
  };
  console.log(`# found, a save sent by the alarm with the worker stopped (times in ms), interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.at_the_end, { at_the_core: 1, sent_in_all: 3, sent_after_the_second_stop: 1, waits: 0, alarms: [], mark: '', lines: 0, notifications: 0 });
  await page.close().catch(() => {});
});
