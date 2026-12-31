/* extension#30. A worker the alarm started ends a save as "not saved" the way a worker that was awake does: the "!"
   on the button, its line among the saves that were not saved, and one system notification. The alarm adds none.

   The alarm only starts a worker. What that worker's look decides, says and counts is what any look decides, says
   and counts. This file holds the one place where that could be seen from outside: a save that waits and is then
   refused by the core for good is said outside a page (the page it was pressed on is not where a queued save
   speaks), by the mark and by a notification. With the alarm there must still be one notification, not two.

   In a real Chromium with the unpacked test build, against the fake core on this machine, one case in two halves:

     as today, the worker awake: a page is saved while the core cannot take a save (503), and waits. The core then
       refuses the save (400, with a made-up reason), and the queue is looked at in the worker that is there. Read:
       the save was sent once at that look; nothing waits; its line is among the saves that were not saved; the
       button has "!"; and how many notifications the browser held for the extension in the six seconds after,
       counted by the names the browser gives them (so one that the system takes off again is still counted).
     the worker stopped: the same with another page, but after the core has begun to refuse, the worker is ended the
       way the browser ends it, and nothing is pressed, no page of the extension is touched and the worker is asked
       nothing. At the alarm's time, and not before, the save reaches the core once. Read then: the same things.

   Held: the two readings are equal, and each is: sent once, nothing waiting, one line, "!", one notification. And
   after the second half no alarm is left: nothing waits.

   What the extension stores, its mark, its alarm and its notifications are read from a page of the extension that
   is not the worker; reading them wakes nobody.

   This file shows two real system notifications, one in each half. It is for a machine where nobody sits (CI): a
   worker that the browser starts by itself cannot be told beforehand to note a notification instead of showing it,
   and the count that is held here is the browser's own.
   Made-up pages and words only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 150000 };
/** the name the extension sets its one alarm under (src/background.ts, WAKE) */
const ALARM = 'ke-queue';
/** how long after the alarm's time the save is waited for, and how much earlier than that time counts as "at" it */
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
/** The service worker that answers, woken if need be. Not used while the worker is stopped. */
async function sw() {
  await within('waking the worker', 8000, aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
}
const inWorker = (fn, arg) => within('a step in the worker', 40000, (async () => (await sw()).evaluate(fn, arg))());
/** the queue is looked at again, by the worker that is there */
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online')));

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored, the
   mark, the alarm and the notifications are read, without the worker being asked. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k] ?? null, key);
const queued = async () => (await stored('queue')) ?? [];
const lines = async () => (await stored('notSaved')) ?? [];
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** the system notifications the browser holds for the extension now: the name the browser gave each (the extension
    asks for each without a name, so every one that is asked for has another) */
const notifications = async () => Object.keys(await aside.evaluate(() => chrome.notifications.getAll()));
/** they are taken away, by this page */
const noNotifications = () => aside.evaluate(async () => void (await Promise.all(Object.keys(await chrome.notifications.getAll()).map((n) => chrome.notifications.clear(n)))));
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
/** Nothing is asked of the worker and nothing is pressed, until `done()` is true or the time `endAt` has come. */
async function nobodyTouchesIt(endAt, done) {
  while (!(await done()) && Date.now() < endAt) await sleep(250);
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

const SAVES = (method, path) => method === 'POST' && path === '/v1/items';
/** from here on the core cannot take a save: what stands in front of it answers 503 to each */
const busy = () => void (backend.fake.state.inFront = { status: 503, body: 'made-up: busy', where: SAVES });
/** from here on the core refuses every save for good, with a made-up reason */
const refuses = () => void (backend.fake.state.inFront = { status: 400, type: 'application/json', body: JSON.stringify({ error: { code: 'bad_request', message: 'A made-up reason for extension#30.' } }), where: SAVES });
/** from here on the core takes every save */
const takes = () => void (backend.fake.state.inFront = null);
/** the saves under this key that reached the core's port since `since`, taken or not */
const sends = (key, since = 0) => arrivals.filter((a) => a.at >= since && a.method === 'POST' && a.path === '/v1/items' && a.key === key);

/** the toolbar button is pressed on this page */
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
}
/** the save of this page waits in the queue: its entry, as it is stored */
const waiting = (pageUrl) => until('the save of the page to wait in the queue', async () => (await queued()).find((e) => e.request?.url === pageUrl), 20000);

/** A page is saved while the core cannot take a save: it waits, and its alarm is set. From then on the core refuses. */
async function aSaveThatWillBeRefused(path) {
  const pageUrl = `${site.url}/${path}`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  busy();
  await press(page);
  const entry = await waiting(pageUrl);
  const set = await until('the alarm of the save that waits', alarm, 8000);
  refuses();
  return { page, pageUrl, key: entry.key, alarmAt: set.scheduledTime };
}
/** What a queued save that ended leaves and says, once it has ended: read when the queue is empty and the line and
    the mark are there. The notifications are counted for `ms` from then, by the names the browser gave them: how
    many there ever were in that time, also when the system has taken one off again by then. */
async function ended(pageUrl, key, since, ms = 6000) {
  await until('the queue to empty', async () => (await queued()).length === 0, 15000);
  const names = new Set();
  const count = async () => {
    for (const name of await notifications()) names.add(name);
  };
  await count();
  await until('the line of the save that was not saved', async () => (await count(), (await lines()).length > 0), 8000);
  await until('the mark', async () => (await count(), (await mark()) === '!'), 8000);
  for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) await count();
  return {
    sent: sends(key, since).length,
    waits: (await queued()).length,
    lines: (await lines()).map((l) => l.key === key && l.url === pageUrl),
    mark: await mark(),
    notifications: names.size,
  };
}
const ENDED = { sent: 1, waits: 0, lines: [true], mark: '!', notifications: 1 };
/** the line is taken away by hand (as "Got it" does), and the notifications: the mark goes with the line */
async function tidy() {
  await aside.evaluate(() => chrome.storage.local.remove('notSaved'));
  await noNotifications();
}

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
  await quietly(() => aside?.evaluate(async () => void (await Promise.all(Object.keys(await chrome.notifications.getAll()).map((n) => chrome.notifications.clear(n))))));
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

test('a save that waits is refused by the core at the look of a worker the alarm started: the "!" on the button, its line, and a system notification, one and no more, as when the worker was awake (extension#30)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to answer 503 and then refuse from here; covered against the fake core');
  const found = {};
  await noNotifications();
  assert.deepEqual([await queued(), await lines(), await mark(), await notifications(), await alarms()], [[], [], '', [], []], 'nothing waits, no line, no mark, no notification and no alarm before');

  /* as today: the worker is awake, and looks at the queue when it is told the browser is online */
  const one = await aSaveThatWillBeRefused('wake-30-refused-with-the-worker-awake');
  const lookedAt = Date.now();
  await wake();
  found.awake = await ended(one.pageUrl, one.key, lookedAt);
  found.awake_alarms = await alarms();
  await one.page.close().catch(() => {});
  await tidy();
  await until('no mark', async () => (await mark()) === '', 15000);
  assert.deepEqual(await notifications(), [], 'the notification of the first half was taken away');

  /* the worker stopped: nobody touches the extension, and the alarm starts a worker */
  const two = await aSaveThatWillBeRefused('wake-30-refused-with-the-worker-stopped');
  await stopWorker();
  const stoppedAt = Date.now();
  assert.ok(two.alarmAt - stoppedAt > 10000, `the worker was stopped well before the alarm's time: ${two.alarmAt - stoppedAt} ms before it`);
  await nobodyTouchesIt(two.alarmAt + LATE, () => sends(two.key, stoppedAt).length > 0);
  const got = sends(two.key, stoppedAt)[0];
  found.the_alarm = { stopped_before_its_time: two.alarmAt - stoppedAt, the_save_reached_the_core_after_its_time: got ? got.at - two.alarmAt : null };
  assert.ok(got, `the save reached the core's port with the worker stopped and nobody touching the extension: ${JSON.stringify(found)}`);
  assert.ok(got.at >= two.alarmAt - EARLY, `at the alarm's time and not before: ${JSON.stringify(found)}`);
  found.woken = await ended(two.pageUrl, two.key, stoppedAt);
  found.woken_alarms = await alarms();
  console.log(`# found, a save refused at the look of a worker that was awake and of one the alarm started (times in ms), interface ${lang}: ${JSON.stringify(found)}`);

  assert.deepEqual(found.awake, ENDED, 'as today, the worker awake: sent once, nothing waits, one line, "!", one notification');
  assert.deepEqual(found.woken, ENDED, 'the worker started by the alarm: the same, and one notification, not two');
  assert.deepEqual(found.woken, found.awake, 'the two are equal');
  assert.deepEqual([found.awake_alarms, found.woken_alarms], [[], []], 'nothing waits after either: no alarm is left');
  await two.page.close().catch(() => {});
  takes();
  await tidy();
});
