/* extension#30. After the browser was closed and started again, the alarm of a save that waits is set again.

   An alarm does not outlast the browser. Measured for this ticket: an alarm set before the browser was closed was
   gone when the browser was open again, 4 runs of 4, and never fired. So the extension does not count on it either
   way: whenever something waits after the browser is back, an alarm is set from then.

   In a real Chromium with the unpacked test build, against the fake core on this machine, one case:

     a page is saved while the core cannot take a save (503): the save waits, and its alarm is set. The browser is
     closed and started again on the same profile, and nothing is pressed. Held: the alarm is there again, set after
     the browser was back (later than the one before, thirty seconds from then), once, under its one name; the save
     still waits under its key. Then the core takes saves and the queue is looked at: the save is saved once,
     nothing waits and no alarm is left; nothing was said outside a page.

   Two things set the alarm when the browser is back, and this case cannot tell which of them did: the look every
   worker does when it starts (it leaves the save waiting, so it sets the alarm, as any such look does), and the
   browser's own start event (`runtime.onStartup`; `runtime.onInstalled` for an update), at which the alarm is set
   again if something waits. That the two events do it by themselves, also when this browser is not connected and
   the look reads nothing, is held in tests/e2e/wake-cleared-when-nothing-waits.test.mjs, where the events are
   raised in the worker that is there.

   Read, and printed, but not held, because it is the browser's business and not the extension's: whether a browser
   started this way (the unpacked build named on the command line) raises one of those events at all. For that the
   connection is taken out of what is stored by hand, the alarm is taken away by hand, and the browser is closed
   and started once more: a look reads nothing then, so an alarm that is there afterwards was set at an event.

   What the extension stores, its mark, its alarm and its notifications are read from a page of the extension that
   is not the worker.

   This file is for a machine where nobody sits (CI): a worker that the browser starts by itself cannot be told
   beforehand to note a system notification instead of showing it. None is expected here.
   Made-up pages and words only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 150000 };
/** the name the extension sets its one alarm under, and how far ahead (src/background.ts, WAKE and WAKE_MS) */
const ALARM = 'ke-queue';
const AHEAD = 30000;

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
/** The service worker that answers, woken if need be. Only used before the browser is closed. */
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
  await until('a page of the extension', async () => {
    await aside.goto(`chrome-extension://${id}/manifest.json`, { timeout: 5000 });
    return true;
  }, 15000);
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k] ?? null, key);
const queued = async () => (await stored('queue')) ?? [];
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** the system notifications the browser holds for the extension now */
const notifications = async () => Object.keys(await aside.evaluate(() => chrome.notifications.getAll())).length;
/** the extension's alarm as the browser has it (null: there is none) */
const alarm = () => aside.evaluate(async (n) => (await chrome.alarms.get(n)) ?? null, ALARM);
const alarms = () => aside.evaluate(async () => (await chrome.alarms.getAll()).map((a) => a.name));
/** Something is put into what is stored as it is given, by this page and not by the worker. */
const seed = (items) => aside.evaluate((i) => chrome.storage.local.set(i), items);
/** the worker is asked to look at the queue, by the message the options page sends when it has just connected */
const look = () => aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-flush' }).catch(() => {}));

const OPTIONS = () => `chrome-extension://${id}/options.html`;
const optionsPages = () => context.pages().filter((p) => p.url().startsWith(OPTIONS()));

/** The browser is closed and started again on the same profile, with the build loaded from the same folder. Handed
    back: when it was closed, when it was back, and whether the extension's options page opened by itself (it does
    when the browser says the extension was installed). The page that stands aside is opened again. */
async function closedAndStartedAgain() {
  const was = id;
  const closedAt = Date.now();
  await context.close();
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  const backAt = Date.now();
  assert.equal(id, was, 'the extension has the id it had');
  await standAside();
  await sleep(1500);
  return { closedAt, backAt, optionsOpenedByItself: optionsPages().length > 0 };
}

/* ---------------------------------------------------------------- the options page: only to connect */

async function closeOptions() {
  for (const p of optionsPages()) await p.close();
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
  const first = await until('the options page of the first start', () => optionsPages()[0]);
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

test('a save waits and its alarm is set; the browser is closed and started again on the same profile: the alarm is set again, from when the browser was back; the save still waits, and is saved once when the core takes it; then no alarm is left (extension#30)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to answer 503 from here; covered against the fake core');
  const pageUrl = `${site.url}/wake-30-over-a-browser-that-starts-again`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  const found = {};

  /* a save waits, and its alarm is set */
  busy();
  await press(page);
  const entry = await waiting(pageUrl);
  const first = await until('the alarm of the save that waits', alarm, 8000);

  /* the browser is closed and started again; nothing is pressed */
  const one = await closedAndStartedAgain();
  const again = await until('the alarm to be set again', async () => {
    const now = await alarm();
    return now && now.scheduledTime > first.scheduledTime ? now : null;
  }, 15000).catch(() => null);
  found.started_again = {
    closed_before_the_first_alarms_time: first.scheduledTime - one.closedAt,
    the_alarm: again ? { later_than_the_one_before: again.scheduledTime - first.scheduledTime, ahead_of_the_close: again.scheduledTime - one.closedAt, repeats: again.periodInMinutes ?? null } : await alarm(),
    all: await alarms(),
    waits: (await queued()).map((e) => e.key === entry.key),
    sent_since_the_close: sends(entry.key, one.closedAt).length,
    options_page_opened_by_itself: one.optionsOpenedByItself,
  };
  assert.ok(again, `the alarm is set again after the browser was started again, later than the one before: ${JSON.stringify(found)}`);
  assert.ok(again.scheduledTime - one.closedAt >= AHEAD - 1000, `thirty seconds from when the browser was back: ${JSON.stringify(found)}`);
  assert.equal(again.periodInMinutes, undefined, 'it does not repeat');
  assert.deepEqual(found.started_again.all, [ALARM], 'the one alarm');
  assert.deepEqual(found.started_again.waits, [true], 'the save still waits, under its key');

  /* read, not held: does a browser started this way raise its start event? Not connected, no alarm, started again */
  const connection = await aside.evaluate(() => chrome.storage.local.get(['credential', 'device']));
  assert.ok(connection.credential && connection.device, 'connected before this step');
  await aside.evaluate(() => chrome.storage.local.remove(['credential', 'device']));
  await aside.evaluate((n) => chrome.alarms.clear(n), ALARM);
  const two = await closedAndStartedAgain();
  await sleep(1500);
  const byAnEvent = await alarm();
  found.started_again_not_connected = {
    the_alarm_was_set_at_an_event_of_the_browser: byAnEvent !== null,
    ahead_of_the_close: byAnEvent ? byAnEvent.scheduledTime - two.closedAt : null,
    sent_since_the_close: sends(entry.key, two.closedAt).length,
    waits: (await queued()).map((e) => e.key === entry.key),
    options_page_opened_by_itself: two.optionsOpenedByItself,
  };
  assert.equal(found.started_again_not_connected.sent_since_the_close, 0, 'not connected: nothing was sent');
  assert.deepEqual(found.started_again_not_connected.waits, [true], 'not connected: the save still waits, under its key');

  /* connected again, and the core takes saves: the save goes out at the next look, once; no alarm is left */
  await seed(connection);
  takes();
  const lookedAt = Date.now();
  await look();
  await until('the queue to empty', async () => (await queued()).length === 0, 15000);
  await until('the alarm to be taken away', async () => (await alarm()) === null, 8000);
  await sleep(1500);
  found.at_the_end = {
    at_the_core: atTheCore(pageUrl).length,
    sent_at_that_look: sends(entry.key, lookedAt).length,
    waits: (await queued()).length,
    alarms: await alarms(),
    mark: await mark(),
    lines: ((await stored('notSaved')) ?? []).length,
    notifications: await notifications(),
  };
  console.log(`# found, the alarm over a browser that is closed and started again (times in ms), interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.at_the_end, { at_the_core: 1, sent_at_that_look: 1, waits: 0, alarms: [], mark: '', lines: 0, notifications: 0 });
});
