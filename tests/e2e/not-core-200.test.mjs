/* extension#29, a reproduction only: nothing in src/ is changed, and the cases marked REPRODUCTION are RED on purpose.
   They say what should hold and does not yet.

   The fake core is put behind something that answers 200 with a body that is not the core's: the login page of a
   network that wants a sign-in first (HTML), or a JSON of its own. Then the two ways a save is sent are walked in a
   real Chromium with the unpacked test build: a press, and a queued save that is sent again.

   Each case prints what happened (lines starting "# found"), so that the red says more than "red".
   Everything here is made up; the backend is the fake core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`quiet`). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 60000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

async function sw() {
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  return until('the service worker', () => context.serviceWorkers().find((w) => w.url().includes(id)));
}
const inWorker = async (fn, arg) => (await sw()).evaluate(fn, arg);
const stored = (key) => inWorker(async (k) => (await chrome.storage.local.get(k))[k], key);
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((q) => q.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl).length;
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again

/** Nothing reaches the desktop: what would be shown as a system notification is noted instead. */
const quiet = () =>
  inWorker(() => {
    if (globalThis.keWouldNotify) return;
    globalThis.keWouldNotify = [];
    chrome.notifications.create = async (...args) => {
      globalThis.keWouldNotify.push(args.find((a) => a && typeof a === 'object')?.message ?? '');
      return 'not-shown';
    };
  });
const wouldNotify = () => inWorker(() => globalThis.keWouldNotify ?? []);

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await quiet();
  await inWorker(([t]) => void globalThis.keTest.toolbar(t), [tabId]);
}
/** every sentence the page shows during `ms` */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await page.locator('#keepessence-toast .text').allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}

/* what stands in front of the core and answers 200 */
const LOGIN_PAGE = { status: 200, body: '<html><body><form action="/login">Sign in to use this network</form></body></html>' }; // text/html
const OTHER_JSON = { status: 200, body: JSON.stringify({ ok: true, portal: 'made-up' }), type: 'application/json' };

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext29-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  await quiet();
  /* connected, as a user's browser is */
  await until('a short code', async () => /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(((await options.locator('#code').textContent()) ?? '').trim()));
  assert.equal((await backend.approve(((await options.locator('#code').textContent()) ?? '').trim())).status, 200);
  await until('the connected view', async () => (await options.locator('#connection').getAttribute('data-view')) === 'connected');
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

after(async () => {
  /* whatever happened: the browser is closed, the site and the fake core are stopped, the profile is removed */
  if (backend?.fake) backend.fake.state.inFront = null;
  await context?.close().catch(() => {});
  await site?.close().catch(() => {});
  await backend?.close().catch(() => {});
  if (profile) rmSync(profile, { recursive: true, force: true });
});

test('control: with the core itself answering, a press says saved and the item is at the core', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  const pageUrl = `${site.url}/control`;
  const page = await open(pageUrl);
  await press(page);
  const seen = await sentences(page, 2500);
  assert.deepEqual(seen, [say('saved')]);
  assert.equal(await atTheCore(pageUrl), 1);
  await page.close();
});

for (const [what, inFront] of [['the login page of a network (HTML)', LOGIN_PAGE], ["somebody else's JSON", OTHER_JSON]]) {
  test(`REPRODUCTION (extension#29), expected RED: a press answered 200 with ${what} is not said to be saved, and the save is not lost without a word`, T, async () => {
    const pageUrl = `${site.url}/pressed-behind-${inFront === LOGIN_PAGE ? 'a-login-page' : 'other-json'}`;
    const page = await open(pageUrl);
    let seen, kept;
    try {
      backend.fake.state.inFront = inFront;
      await press(page);
      seen = await sentences(page, 5000);
      kept = (await queued(pageUrl)).length;
    } finally {
      backend.fake.state.inFront = null;
    }
    const arrived = await atTheCore(pageUrl);
    console.log(`# found, a press, 200 + ${what}: the page said ${JSON.stringify(seen)}; in the queue ${kept}; at the core ${arrived}; sent to the address ${savesOf(pageUrl).length} time(s); would have notified ${JSON.stringify(await wouldNotify())}`);
    await page.close();
    assert.equal(arrived, 0, 'the core never got it (this much is as it must be: something else answered)');
    assert.ok(!seen.includes(say('saved')) && !seen.includes(say('duplicate')), `the page said it was saved: ${JSON.stringify(seen)}`);
    assert.ok(kept === 1 || seen.length > 0, 'the save is neither waiting in the queue nor spoken about: it is gone without a word');
  });
}

for (const [what, inFront] of [['the login page of a network (HTML)', LOGIN_PAGE], ["somebody else's JSON", OTHER_JSON]]) {
  test(`REPRODUCTION (extension#29), expected RED: a queued save sent again and answered 200 with ${what} stays in the queue, and arrives once the core answers`, T, async () => {
    const pageUrl = `${site.url}/queued-behind-${inFront === LOGIN_PAGE ? 'a-login-page' : 'other-json'}`;
    const page = await open(pageUrl);
    /* queued the ordinary way: nothing came back when it was pressed */
    await backend.stop();
    let keptBefore, keptAfter, sentAgain;
    try {
      await press(page);
      await until('the save to be queued', async () => (await queued(pageUrl)).length === 1);
      keptBefore = (await queued(pageUrl)).length;
    } finally {
      await backend.restart();
    }
    try {
      backend.fake.state.inFront = inFront;
      await wake();
      await until('the queued save to be sent again', () => savesOf(pageUrl).length >= 1);
      await sleep(1000);
      sentAgain = savesOf(pageUrl).length;
      keptAfter = (await queued(pageUrl)).length;
    } finally {
      backend.fake.state.inFront = null;
    }
    /* the core answers again: what is still queued goes out now */
    await wake();
    await sleep(3000);
    const arrived = await atTheCore(pageUrl);
    console.log(`# found, a queued save, 200 + ${what}: in the queue before ${keptBefore}, sent again ${sentAgain} time(s), in the queue after ${keptAfter}; at the core once the core answers again ${arrived}; would have notified ${JSON.stringify(await wouldNotify())}`);
    await page.close();
    assert.equal(keptBefore, 1);
    assert.equal(keptAfter, 1, 'the queued save was taken out of the queue although the core never answered');
    assert.equal(arrived, 1, 'and so it never arrives');
  });
}
