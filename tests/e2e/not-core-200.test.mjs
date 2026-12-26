/* extension#29: a 2xx that is not the core's answer is not "the core answered".

   The fake core is put behind something that answers in its place with a 200: a page of its own (HTML), or a JSON of
   its own. Then every way a request of this extension goes is walked in a real Chromium with the unpacked test build:
   a press, a queued save that is sent again, a save with a picture (its upload steps), a redirect to a page at
   another address, and the options page (asking for a code, waiting to be allowed, disconnecting).

   What must hold: such an answer never says "saved", never takes a save out of the queue, and never ends anything
   on the options page as if the core had spoken. The save waits and goes out by itself once the core answers.

   Each case prints what happened (lines starting "# found"). Everything here is made up; the backend is the fake
   core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`quiet`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { NOT_ARRIVED } from '../../dev/fake-core.mjs';
import { contract, launch, png, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* The words of the user-experience review, extension#29 comment 7865800621, as they must come out on the page. */
const NOT_CORE = {
  zh: '还没存入，排着队。现在连不上 KeepEssence，连上后自动存入，不用再点。',
  en: 'Not saved yet, queued. KeepEssence can’t be reached right now; it’ll be saved automatically once it can. No need to press again.',
};
/* The options page's line while such a save waits: the one that was there (extension#13), which fits here too. Its
   English wording is that of extension#31 (extension#13 comment 7865428585): one item is not "they". */
const QUEUED_LINE = { zh: '有 1 条排着队，会自动存入。', en: '1 queued, to be saved automatically.' };

async function sw() {
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  return until('the service worker', () => context.serviceWorkers().find((w) => w.url().includes(id)));
}
/** Nothing reaches the desktop: what would be shown as a system notification is noted instead (kept where a worker
    that starts again still finds it). */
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
const inWorker = async (fn, arg) => {
  const worker = await sw();
  await worker.evaluate(QUIET);
  return worker.evaluate(fn, arg);
};
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);
const stored = (key) => inWorker(async (k) => (await chrome.storage.local.get(k))[k], key);
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((q) => q.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
const requests = (method, path) => backend.fake.state.requests.filter((r) => r.method === method && (path instanceof RegExp ? path.test(r.path) : r.path === path));
const savesOf = (pageUrl) => requests('POST', '/v1/items').filter((r) => r.body?.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function tabIdOf(page) {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
}
async function press(page) {
  const tabId = await tabIdOf(page);
  await inWorker(([t]) => void globalThis.keTest.toolbar(t), [tabId]);
  return tabId;
}
async function saveImage(page, pageUrl, srcUrl) {
  const tabId = await tabIdOf(page);
  await inWorker(([i, t]) => void globalThis.keTest.menu(i, t), [{ menuItemId: 'save-image', pageUrl, srcUrl }, tabId]);
  return tabId;
}
const badgeOf = (tabId) => inWorker((t) => chrome.action.getBadgeText({ tabId: t }), tabId);
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await page.locator('#keepessence-toast .text').allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}
/** the first sentence the page shows, waited for (a save with a picture takes a while to get there) */
const firstSentence = (page) => until('a sentence on the page', async () => (await page.locator('#keepessence-toast .text').allTextContents())[0] || null, 30000);

/* what answers in the core's place, with a 200 */
const A_PAGE = { status: 200, body: '<html><body><h1>One moment</h1><p>A page that is nobody\'s answer to the request.</p></body></html>' }; // text/html
const OTHER_JSON = { status: 200, body: JSON.stringify({ ok: true, portal: 'made-up' }), type: 'application/json' };
const BOTH = [
  ['a page of its own (HTML)', A_PAGE, 'a-page'],
  ["somebody else's JSON", OTHER_JSON, 'other-json'],
];

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext29-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  /* connected, as a user's browser is */
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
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
  assert.equal(await word('queued_not_core'), NOT_CORE[lang], 'the sentence of this build is the settled one');
  const pageUrl = `${site.url}/control`;
  const page = await open(pageUrl);
  await press(page);
  const seen = await sentences(page, 2500);
  assert.deepEqual(seen, [say('saved')]);
  assert.equal((await atTheCore(pageUrl)).length, 1);
  await page.close();
});

for (const [what, inFront, slug] of BOTH) {
  test(`a press answered 200 with ${what}: it is not said to be saved; it waits in the queue and the page says so; it goes out by itself once the core answers (extension#29)`, T, async () => {
    const pageUrl = `${site.url}/pressed-behind-${slug}`;
    const page = await open(pageUrl);
    let seen, kept, line, badge;
    try {
      backend.fake.state.inFront = inFront;
      const tabId = await press(page);
      seen = await sentences(page, 3000);
      kept = await queued(pageUrl);
      line = await until('the line of the options page', async () => (await options.locator('#queued-line').textContent()) || null);
      badge = await badgeOf(tabId);
    } finally {
      backend.fake.state.inFront = null;
    }
    const arrivedBefore = (await atTheCore(pageUrl)).length;
    const sentBefore = savesOf(pageUrl).length;
    /* the core answers again: what waits goes out now, and nothing more is said */
    await wake();
    await until('the save to arrive', async () => (await atTheCore(pageUrl)).length === 1);
    const later = await sentences(page, 2500);
    const keptAfter = await queued(pageUrl);
    const notified = await wouldNotify();
    console.log(`# found, a press, 200 + ${what}: the page said ${JSON.stringify(seen)}; in the queue ${kept.length}; options page ${JSON.stringify(line)}; at the core ${arrivedBefore}; once the core answers: at the core 1, in the queue ${keptAfter.length}, sent ${savesOf(pageUrl).length} time(s) in all; would have notified ${JSON.stringify(notified)}`);
    await page.close();
    assert.deepEqual(seen, [NOT_CORE[lang]], 'the one sentence, word for word, and no other');
    assert.equal(kept.length, 1, 'it waits in the queue');
    assert.equal(kept[0].reached, true);
    assert.equal(arrivedBefore, 0, 'the core never got it while something else answered');
    assert.equal(sentBefore, 1, 'it was sent once, not again and again');
    assert.equal(line, QUEUED_LINE[lang]);
    assert.equal(line, await word('opt_queued_busy', '1'));
    assert.equal(badge, '', 'the page showed the sentence: no mark on the button');
    assert.equal(keptAfter.length, 0, 'it left the queue when the core took it');
    assert.equal(savesOf(pageUrl).length, 2);
    assert.ok(later.every((text) => text === NOT_CORE[lang]), `going out by itself said something: ${JSON.stringify(later)}`);
    assert.deepEqual(notified, []);
  });
}

for (const [what, inFront, slug] of BOTH) {
  test(`a queued save sent again and answered 200 with ${what}: it stays in the queue without a word, and arrives once the core answers (extension#29)`, T, async () => {
    const pageUrl = `${site.url}/queued-behind-${slug}`;
    const page = await open(pageUrl);
    /* queued the ordinary way: nothing came back when it was pressed */
    await backend.stop();
    let keptBefore, keptAfter, sentAgain, seen;
    try {
      await press(page);
      await until('the save to be queued', async () => (await queued(pageUrl)).length === 1);
      keptBefore = await queued(pageUrl);
    } finally {
      await backend.restart();
    }
    try {
      backend.fake.state.inFront = inFront;
      await wake();
      await until('the queued save to be sent again', () => savesOf(pageUrl).length >= 1);
      seen = await sentences(page, 1500);
      sentAgain = savesOf(pageUrl).length;
      keptAfter = await queued(pageUrl);
    } finally {
      backend.fake.state.inFront = null;
    }
    /* the core answers again: what is still queued goes out now */
    await wake();
    await until('the save to arrive', async () => (await atTheCore(pageUrl)).length === 1);
    const left = await queued(pageUrl);
    const notified = await wouldNotify();
    console.log(`# found, a queued save, 200 + ${what}: in the queue before ${keptBefore.length}, sent again ${sentAgain} time(s), in the queue after ${keptAfter.length}; the page said ${JSON.stringify(seen)}; once the core answers: at the core 1, in the queue ${left.length}; would have notified ${JSON.stringify(notified)}`);
    await page.close();
    assert.equal(keptBefore.length, 1);
    assert.equal(keptBefore[0].reached, undefined, 'it waited for the network');
    assert.equal(keptAfter.length, 1, 'the queued save was taken out of the queue although the core never answered');
    assert.equal(keptAfter[0].reached, true, 'what it waits for now: something answered, and it was not the core');
    assert.ok(seen.every((text) => text === say('queued_offline')), `the resend said something of its own: ${JSON.stringify(seen)}`);
    assert.equal(left.length, 0);
    assert.deepEqual(notified, []);
  });
}

test('a picture whose upload and "complete" are both answered 200 by something else: the save waits in the queue with the same sentence, and arrives once the core answers (extension#29)', T, async () => {
  site.put('/picture-one.png', 'image/png', png(320, 200));
  const pageUrl = `${site.url}/picture-behind-upload-and-complete`;
  const page = await open(pageUrl);
  const steps = () => ({ asked: requests('POST', '/v1/assets').length, put: requests('PUT', /^\/upload\//).length, completed: requests('POST', /\/complete$/).length, saved: savesOf(pageUrl).length });
  const start = steps();
  let first, kept, during;
  try {
    backend.fake.state.inFront = { ...A_PAGE, where: (method, path) => method === 'PUT' || /\/complete$/.test(path) };
    await saveImage(page, pageUrl, `${site.url}/picture-one.png`);
    first = await firstSentence(page);
    kept = await queued(pageUrl);
    during = steps();
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrivedBefore = (await atTheCore(pageUrl)).length;
  await wake();
  const item = await until('the picture to arrive', async () => (await atTheCore(pageUrl))[0], 30000);
  const left = await queued(pageUrl);
  const notified = await wouldNotify();
  console.log(`# found, a picture, the PUT and complete answered 200 by something else: the page said ${JSON.stringify(first)}; in the queue ${kept.length}; requests ${JSON.stringify({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved })}; at the core ${arrivedBefore}; once the core answers: kind ${item.kind}, in the queue ${left.length}; would have notified ${JSON.stringify(notified)}`);
  await page.close();
  assert.equal(first, NOT_CORE[lang]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reached, true);
  assert.ok(kept[0].image?.base64, 'the picture waits with it');
  assert.deepEqual({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved }, { asked: 1, put: 1, completed: 0, saved: 0 }, 'the upload was not answered by the core\'s 204: "complete" was not asked, and the save itself was not sent (extension#36)');
  assert.equal(arrivedBefore, 0);
  assert.equal(item.kind, 'image');
  assert.equal(left.length, 0);
  assert.deepEqual(notified, []);
});

test('a picture whose upload alone is answered 200 by something else: "complete" is not asked; the save waits in the queue with the same sentence, and arrives once the core answers (extension#36)', T, async () => {
  site.put('/picture-two.png', 'image/png', png(200, 320));
  const pageUrl = `${site.url}/picture-behind-upload-only`;
  const page = await open(pageUrl);
  const steps = () => ({ asked: requests('POST', '/v1/assets').length, put: requests('PUT', /^\/upload\//).length, completed: requests('POST', /\/complete$/).length, saved: savesOf(pageUrl).length });
  const start = steps();
  let first, kept, during;
  try {
    backend.fake.state.inFront = { ...A_PAGE, where: (method) => method === 'PUT' };
    await saveImage(page, pageUrl, `${site.url}/picture-two.png`);
    first = await firstSentence(page);
    await sleep(500);
    kept = await queued(pageUrl);
    during = steps();
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrivedBefore = (await atTheCore(pageUrl)).length;
  await wake();
  const item = await until('the picture to arrive', async () => (await atTheCore(pageUrl))[0], 30000);
  const left = await queued(pageUrl);
  const notified = await wouldNotify();
  console.log(`# found, a picture, only the PUT answered 200 by something else: the page said ${JSON.stringify(first)}; in the queue ${kept.length}; requests ${JSON.stringify({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved })}; at the core ${arrivedBefore}; once the core answers: kind ${item.kind}, in the queue ${left.length}; would have notified ${JSON.stringify(notified)}`);
  await page.close();
  /* the contract says that an upload that went through is answered 204 with no body and by nothing else (spec#76):
     a 200 is not the core's answer, so the save waits as every other save does that got such an answer */
  assert.equal(first, NOT_CORE[lang]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reached, true);
  assert.ok(kept[0].image?.base64, 'the picture waits with it');
  assert.deepEqual({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved }, { asked: 1, put: 1, completed: 0, saved: 0 }, '"complete" was not asked, and the save itself was not sent');
  assert.equal(arrivedBefore, 0);
  assert.equal(item.kind, 'image');
  assert.equal(left.length, 0);
  assert.deepEqual(notified, []);
});

test('a picture whose "complete" alone is answered 200 by something else: the upload itself reached the core; the save waits in the queue with the same sentence, and arrives once the core answers (extension#36)', T, async () => {
  site.put('/picture-three.png', 'image/png', png(240, 180));
  const pageUrl = `${site.url}/picture-behind-complete-only`;
  const page = await open(pageUrl);
  const steps = () => ({ asked: requests('POST', '/v1/assets').length, put: requests('PUT', /^\/upload\//).length, completed: requests('POST', /\/complete$/).length, saved: savesOf(pageUrl).length });
  const start = steps();
  let first, kept, during;
  try {
    backend.fake.state.inFront = { ...A_PAGE, where: (method, path) => /\/complete$/.test(path) };
    await saveImage(page, pageUrl, `${site.url}/picture-three.png`);
    first = await firstSentence(page);
    kept = await queued(pageUrl);
    during = steps();
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrivedBefore = (await atTheCore(pageUrl)).length;
  await wake();
  const item = await until('the picture to arrive', async () => (await atTheCore(pageUrl))[0], 30000);
  const left = await queued(pageUrl);
  const notified = await wouldNotify();
  console.log(`# found, a picture, only complete answered 200 by something else: the page said ${JSON.stringify(first)}; in the queue ${kept.length}; requests ${JSON.stringify({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved })}; at the core ${arrivedBefore}; once the core answers: kind ${item.kind}, in the queue ${left.length}; would have notified ${JSON.stringify(notified)}`);
  await page.close();
  assert.equal(first, NOT_CORE[lang]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reached, true);
  assert.ok(kept[0].image?.base64, 'the picture waits with it');
  assert.deepEqual({ asked: during.asked - start.asked, put: during.put - start.put, completed: during.completed - start.completed, saved: during.saved }, { asked: 1, put: 1, completed: 1, saved: 0 }, 'the save itself was not sent: complete was not the core\'s 204');
  assert.equal(arrivedBefore, 0);
  assert.equal(item.kind, 'image');
  assert.equal(left.length, 0);
  assert.deepEqual(notified, []);
});

test('a picture whose upload alone is answered 204 with no body by something else: that is the answer the contract gives an upload that went through, so "complete" is asked; the core says the bytes never came; the page says not saved with that reason, and nothing waits (extension#36)', T, async () => {
  site.put('/picture-four.png', 'image/png', png(180, 240));
  const pageUrl = `${site.url}/picture-behind-upload-answered-204`;
  const page = await open(pageUrl);
  let first, kept;
  try {
    backend.fake.state.inFront = { status: 204, body: '', where: (method) => method === 'PUT' };
    await saveImage(page, pageUrl, `${site.url}/picture-four.png`);
    first = await firstSentence(page);
    await sleep(500);
    kept = await queued(pageUrl);
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrived = (await atTheCore(pageUrl)).length;
  const notified = await wouldNotify();
  console.log(`# found, a picture, only the PUT answered 204 by something else: the page said ${JSON.stringify(first)}; in the queue ${kept.length}; at the core ${arrived}; sent as a save ${savesOf(pageUrl).length} time(s); would have notified ${JSON.stringify(notified)}`);
  await page.close();
  /* out loud, with the core's own reason: what the upload step cannot tell, the step after it does */
  assert.equal(first, say('failed').replace('{reason}', NOT_ARRIVED[lang]));
  assert.equal(kept.length, 0);
  assert.equal(arrived, 0);
  assert.equal(savesOf(pageUrl).length, 0);
  assert.deepEqual(notified, []);
});

test('a press answered with a redirect to a page at another address the extension may reach: the page that comes back with a 200 is not the core\'s answer; the save waits (extension#29)', T, async () => {
  const pageUrl = `${site.url}/pressed-behind-a-redirect`;
  const page = await open(pageUrl);
  let seen, kept;
  try {
    backend.fake.state.inFront = { status: 302, body: '', headers: { Location: `${site.url}/a-page-elsewhere` } };
    await press(page);
    seen = await sentences(page, 3000);
    kept = await queued(pageUrl);
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrivedBefore = (await atTheCore(pageUrl)).length;
  await wake();
  await until('the save to arrive', async () => (await atTheCore(pageUrl)).length === 1);
  console.log(`# found, a press, 302 to a page at an address the extension may reach: the page said ${JSON.stringify(seen)}; in the queue ${kept.length}; at the core ${arrivedBefore}, and 1 once the core answers`);
  await page.close();
  assert.deepEqual(seen, [NOT_CORE[lang]]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reached, true);
  assert.equal(arrivedBefore, 0);
  assert.equal((await queued(pageUrl)).length, 0);
});

test('a press answered with a redirect to a page at an address the extension may not reach: the browser hands on no answer at all; the save waits as it does without a network (extension#29)', T, async () => {
  const pageUrl = `${site.url}/pressed-behind-a-redirect-elsewhere`;
  const page = await open(pageUrl);
  let seen, kept;
  try {
    backend.fake.state.inFront = { status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` } };
    await press(page);
    seen = await sentences(page, 3000);
    kept = await queued(pageUrl);
  } finally {
    backend.fake.state.inFront = null;
  }
  const arrivedBefore = (await atTheCore(pageUrl)).length;
  await wake();
  await until('the save to arrive', async () => (await atTheCore(pageUrl)).length === 1);
  console.log(`# found, a press, 302 to a page at an address the extension may not reach: the page said ${JSON.stringify(seen)}; in the queue ${kept.length} (reached: ${kept[0]?.reached}); at the core ${arrivedBefore}, and 1 once the core answers`);
  await page.close();
  assert.deepEqual(seen, [say('queued_offline')], 'the sentence of a save that got no answer, as before');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].reached, undefined);
  assert.equal(arrivedBefore, 0);
  assert.equal((await queued(pageUrl)).length, 0);
});

test('the options page, "Disconnect" answered 200 by something else: the browser stays connected and the page says it was not disconnected (extension#29)', T, async () => {
  const credential = await stored('credential');
  assert.ok(credential);
  let line;
  try {
    backend.fake.state.inFront = A_PAGE;
    await options.bringToFront();
    await options.locator('#disconnect').click();
    line = await until('the line that says so', async () => (await options.locator('#disconnect-error').textContent()) || null);
  } finally {
    backend.fake.state.inFront = null;
  }
  console.log(`# found, Disconnect answered 200 by something else: the page said ${JSON.stringify(line)}; view ${await view()}; the credential is ${(await stored('credential')) === credential ? 'kept' : 'gone'}`);
  assert.equal(line, await word('opt_disconnect_unreachable'));
  assert.equal(line, { zh: '没断开：现在连不上 KeepEssence。这个浏览器还接入着，过一会儿再点一次「断开」。', en: 'Not disconnected: KeepEssence can’t be reached right now. This browser is still connected. Try “Disconnect” again in a moment.' }[lang]);
  assert.equal(await view(), 'connected');
  assert.equal(await stored('credential'), credential, 'the core still knows this browser, so the browser keeps its credential');
});

test('the options page, connecting while something else answers 200: no code is taken from it, the wait for "Allow" is not ended by it, and the browser connects once the core answers (extension#29)', T, async () => {
  await options.bringToFront();
  await options.locator('#disconnect').click(); // the core itself answers: disconnected
  await until('the connect view', async () => (await view()) === 'connect');
  await aCode();
  const state = () => options.locator('#code-state').textContent();
  /* asking for a code */
  let noCode;
  try {
    backend.fake.state.inFront = A_PAGE;
    await options.locator('#name').evaluate((el) => {
      el.value = 'A made-up browser';
      el.dispatchEvent(new Event('change'));
    });
    const expected = await word('opt_code_unreachable');
    noCode = await until('the line that says no code came', async () => ((await state()) === expected ? expected : null));
    assert.equal(await shortCode(), '', 'nothing of the page that came back is shown as a code');
    assert.equal(await options.locator('#again').isHidden(), false);
  } finally {
    backend.fake.state.inFront = null;
  }
  assert.equal(noCode, { zh: '没取到短码：现在连不上 KeepEssence，过一会儿再试。', en: 'No code: KeepEssence can’t be reached right now. Try again in a moment.' }[lang]);
  await options.locator('#again').click();
  const code = await aCode();
  const waiting = await state();
  /* waiting to be allowed */
  const polls = () => requests('GET', `/v1/device-codes/${code}`).length;
  let during;
  try {
    backend.fake.state.inFront = A_PAGE;
    const asked = polls();
    await until('two more questions to the core', () => polls() >= asked + 2, 20000);
    during = { state: await state(), code: await shortCode(), again: !(await options.locator('#again').isHidden()), view: await view() };
  } finally {
    backend.fake.state.inFront = null;
  }
  console.log(`# found, connecting while something else answers 200: asking for a code said ${JSON.stringify(noCode)}; while waiting: ${JSON.stringify(during)}`);
  assert.deepEqual(during, { state: waiting, code, again: false, view: 'connect' }, 'the wait goes on as it was: not expired, not ended');
  assert.notEqual(during.state, await word('opt_code_expired'));
  assert.equal((await backend.approve(code)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  assert.ok(await stored('credential'));
});
