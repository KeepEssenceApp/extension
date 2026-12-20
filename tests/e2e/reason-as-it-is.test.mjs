/* extension#46: the reason of a save that was not saved is shown on the page as it is.

   The sentence is the contract's "Not saved: {reason}", and the reason is what the core said when it refused the
   save. A reason that holds "$&", "$$", "$'", "$`", "$1" or "$2" came out garbled, because it was put into the
   sentence with a string replace, which reads those as marks of its own. Here the fake core refuses a press with
   such a reason, in a real Chromium with the unpacked test build, and the page must show the sentence and the
   reason, one after the other, with nothing changed.

   Everything here is made up; the backend is the fake core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`quiet`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* the sentence, word for word as the contract has it, with the reason after it: written out, not put together by
   what is under test */
const NOT_SAVED = { zh: (reason) => `没存入：${reason}`, en: (reason) => `Not saved: ${reason}` };
const PLAIN = { zh: '这一页存不了（编造的原因）。', en: 'This page cannot be saved (a made-up reason).' };
const WITH_MARKS = {
  zh: '编造的原因，里面有 $&、$$、$\'、$`、$1、$2。',
  en: 'A made-up reason with $& and $$ and $\' and $` and $1 and $2 in it.',
};
const MARKS = ['$&', '$$', "$'", '$`', '$1', '$2'];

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
const stored = (key) => inWorker(async (k) => (await chrome.storage.local.get(k))[k], key);
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((q) => q.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker(([t]) => void globalThis.keTest.toolbar(t), [tabId]);
  return tabId;
}
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await page.locator('#keepessence-toast .text').allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}
/** the core refuses the save itself, in its own form, with this reason; everything else it answers as always */
const refusing = (reason) => ({
  status: 400,
  body: JSON.stringify({ error: { code: 'bad_request', message: reason } }),
  type: 'application/json',
  where: (method, path) => method === 'POST' && path === '/v1/items',
});

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext46-'));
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

/** a press the core refuses with `reason`: what the page said, and where the save is afterwards */
async function refusedPress(slug, reason) {
  const pageUrl = `${site.url}/${slug}`;
  const page = await open(pageUrl);
  let seen;
  try {
    backend.fake.state.inFront = refusing(reason);
    await press(page);
    seen = await sentences(page, 3000);
  } finally {
    backend.fake.state.inFront = null;
  }
  const found = { seen, queued: (await queued(pageUrl)).length, atTheCore: (await atTheCore(pageUrl)).length, notified: await wouldNotify() };
  await page.close();
  return found;
}

test('control: a press the core refuses with a reason that holds no "$" says "Not saved:" and that reason', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(say('failed'), { zh: '没存入：{reason}', en: 'Not saved: {reason}' }[lang], 'the sentence of the contract is the one this case knows');
  const found = await refusedPress('refused-plain', PLAIN[lang]);
  console.log(`# found, a refusal without "$": the page said ${JSON.stringify(found.seen)}; in the queue ${found.queued}; at the core ${found.atTheCore}; would have notified ${JSON.stringify(found.notified)}`);
  assert.deepEqual(found.seen, [NOT_SAVED[lang](PLAIN[lang])], 'the one sentence, word for word, and no other');
  assert.equal(found.queued, 0, 'a save the core refused does not wait');
  assert.equal(found.atTheCore, 0);
  assert.deepEqual(found.notified, []);
});

test('a press the core refuses with a reason that holds $&, $$, $\', $`, $1 and $2: the page shows the reason as it is (extension#46)', T, async () => {
  const reason = WITH_MARKS[lang];
  const found = await refusedPress('refused-with-marks', reason);
  console.log(`# found, a refusal with "$" marks: the page said ${JSON.stringify(found.seen)}; in the queue ${found.queued}; at the core ${found.atTheCore}; would have notified ${JSON.stringify(found.notified)}`);
  assert.deepEqual(found.seen, [NOT_SAVED[lang](reason)], 'the sentence and the reason, one after the other, nothing changed');
  for (const mark of MARKS) assert.ok(found.seen[0].includes(mark), `${mark} is still there`);
  assert.ok(!found.seen[0].includes('{reason}'), "nothing of the sentence's own placeholder is left");
  assert.equal(found.seen[0].length, NOT_SAVED[lang]('').length + reason.length, 'nothing was added and nothing was dropped');
  assert.equal(found.queued, 0);
  assert.equal(found.atTheCore, 0);
  assert.deepEqual(found.notified, []);
});
