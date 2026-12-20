/* extension#50: a press with text selected on a page that was saved before, where the text could not go out now.

   What the page says then is put together in src/background.ts: "this page was already saved" goes in front of
   what is said about the text (`pageWasSaved`, handed on as `said`). Three of those places had no case that goes
   through the extension's own code; tests/unit/words.test.ts puts the sentences together by itself. Each is
   pressed here in a browser, and the whole sentence is held to the words settled in extension#39:
     the text waits, no answer came (as without a network)     `waits`: the contract's sentence of a queued save;
     the text waits, this browser is not connected             `notConnected`, reached two ways: the core answers
                                                               the text that this device was revoked, or the
                                                               credential is gone when the text is about to go;
     the queue is full                                         "not saved" and the reason, from `waits` and from
                                                               `notConnected`.
   With them: a reason of the core's that holds colons and "$" marks is shown whole after the half sentence, and
   a connected browser's options page does not say that what waits is waiting to be connected.

   The words are held here as they must come out on the page (extension#39, comment 7878261090). Everything saved
   or queued here is made up; the backend is the fake core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* the whole sentences, as settled (extension#44: the reason of a full queue ends with its full stop) */
const WHOLE = {
  offline: { zh: '这一页之前存过了。选中的文字：还没存入，排着队，联网后自动存入。', en: 'This page was already saved. Your selected text: Not saved yet. Queued, and it will be saved when you are back online.' },
  notConnected: { zh: '这一页之前存过了。选中的文字：还没存入，排着队。这个浏览器还没接入，接入后自动存入。', en: 'This page was already saved. Your selected text: Not saved yet, queued. This browser isn’t connected; it’ll be saved once you connect.' },
  queueFull: { zh: '这一页之前存过了。选中的文字没存入：排着队的太多了，先联网让它们存入。', en: 'This page was already saved. Your selected text wasn’t saved: too many are queued; go online so they can be saved.' },
};
const TEXT_NOT_SAVED = { zh: '这一页之前存过了。选中的文字没存入：$1', en: 'This page was already saved. Your selected text wasn’t saved: $1' };
/** what is said about the page and that the selected text was not saved, then the reason */
const textNotSaved = (reason) => TEXT_NOT_SAVED[lang].split('$1').join(reason);

/** how many saves the queue holds at the most, as the extension has it */
const QUEUE_MAX_ITEMS = Number(/^export const QUEUE_MAX_ITEMS = (\d+);$/m.exec(readFileSync(join(root, 'src/lib/queue.ts'), 'utf8'))?.[1]);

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
const queue = async () => (await stored('queue')) ?? [];
const queued = async (pageUrl) => (await queue()).filter((e) => e.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
/** the saves this browser sent for a page, in the order they arrived */
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
let lastCode = '';
/** a short code that was not used yet */
const aCode = async () => (lastCode = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) && (await shortCode()) !== lastCode ? shortCode() : null)));

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function press(page) {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker((t) => void globalThis.keTest.toolbar(t), tabId);
  return tabId;
}
/** Selects the paragraph of the page after one more line was put into it that only this page has: the core takes
    a text that is saved again as a duplicate by its words, wherever it comes from, so each case selects words of
    its own. Returns the selected text as it is sent. */
async function selectOwnWords(page, only) {
  return (
    await page.evaluate((line) => {
      const para = document.querySelector('#para');
      para.textContent += `\n${line}`;
      const range = document.createRange();
      range.selectNodeContents(para);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return String(sel);
    }, `只有这一页有的一行：${only}`)
  ).trim();
}
const toast = (page) => page.locator('#keepessence-toast .text');
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await toast(page).allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}
/** waits until the page shows no sentence, so that the next press is the only thing that speaks */
const silent = (page) => until('the page to be silent', async () => (await toast(page).count()) === 0, 20000);
/** one press, and everything the page says in the seconds after it */
async function pressAndListen(page) {
  await silent(page);
  await press(page);
  return sentences(page, 3500);
}
/** a page of the test site that is at the core already (saved once, with nothing selected), now with words of its
    own selected on it */
async function savedBeforeNowSelected(path, only) {
  await fromTheStart();
  const pageUrl = `${site.url}${path}`;
  const page = await open(pageUrl);
  assert.deepEqual(await pressAndListen(page), [say('saved')], 'the page is saved, with nothing selected');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link']);
  assert.deepEqual(await queue(), [], 'nothing waits before the press');
  return { page, pageUrl, words: await selectOwnWords(page, only), sentBefore: savesOf(pageUrl).length };
}

/* ---- what the text meets. In each, the first save from now on, the page, reaches the core and is answered
   "already saved"; only the text meets it. */

/** The second save gets no answer at all: it is answered with a redirect to an address the extension may not
    reach, and the browser hands nothing on, which is what a press without a network gets. */
function noAnswerToTheSecondSave() {
  let saves = 0;
  backend.fake.state.inFront = { status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` }, where: (method, path) => method === 'POST' && path === '/v1/items' && ++saves === 2 };
}
/** The second save is answered by something that stands in front of the core. */
function onlyTheSecondSave(answer) {
  let saves = 0;
  backend.fake.state.inFront = { ...answer, where: (method, path) => method === 'POST' && path === '/v1/items' && ++saves === 2 };
}
/** This browser's device is revoked at the core when the second save arrives (as on the devices page, between the
    two): the core itself answers that one 401 `unauthorized`. */
function revokedBeforeTheSecondSave() {
  let saves = 0;
  const state = backend.fake.state;
  state.inFront = {
    status: 0,
    where: (method, path) => {
      if (method === 'POST' && path === '/v1/items' && ++saves === 2) state.devices.delete(/^Bearer (.+)$/.exec(state.requests.at(-1).headers.authorization ?? '')?.[1]);
      return false; // nothing stands in front: the core answers
    },
  };
}
/** This browser is disconnected while the answer about the page is on its way: once the first save is answered,
    and before the extension gets that answer, what the browser keeps of its connection is removed (as "disconnect"
    on the options page and a revoked device both do). Put on the worker's `fetch` for this one request only. */
const disconnectedAfterTheFirstSave = () =>
  inWorker(() => {
    const real = globalThis.fetch;
    globalThis.keFetch = real;
    globalThis.fetch = async (input, init) => {
      const answer = await real(input, init);
      if (init?.method === 'POST' && new URL(String(input)).pathname === '/v1/items') {
        globalThis.fetch = real;
        await chrome.storage.local.remove(['credential', 'device']);
      }
      return answer;
    };
  });
const fetchAsItWas = () => inWorker(() => void (globalThis.keFetch && (globalThis.fetch = globalThis.keFetch)));

/** The stored queue filled to its limit with made-up saves. The first of them waits out the core's two minutes
    (as after a 409), so nothing of it is sent while the case runs: a look at the queue stops there. */
async function aFullQueue() {
  assert.ok(QUEUE_MAX_ITEMS > 0, 'the limit, read from src/lib/queue.ts');
  const now = Date.now();
  const full = Array.from({ length: QUEUE_MAX_ITEMS }, (_, n) => ({
    key: `made-up-${n}`,
    request: { kind: 'link', url: `https://example.com/made-up/${n}`, title: `编造的第 ${n + 1} 条`, entry: 'toolbar' },
    at: now,
    ...(n === 0 ? { busy: { times: 1, until: now + 10 * 60 * 1000 }, reached: true } : {}),
  }));
  await inWorker((q) => chrome.storage.local.set({ queue: q }), full);
  return full.map((e) => e.key);
}
/** the made-up queue is taken away again (and stays away: a look at the queue that was under way may write it back) */
const nothingWaitsAgain = () =>
  until('the queue to be empty again', async () => {
    if ((await queue()).length) await inWorker(() => chrome.storage.local.set({ queue: [] }));
    await sleep(400);
    return (await queue()).length === 0;
  });
const sentOfTheMadeUpQueue = () => backend.fake.state.requests.filter((r) => String(r.body?.url ?? '').startsWith('https://example.com/made-up/')).length;

/** this browser is allowed again, on the options page that the press opened */
async function connectedAgain() {
  await until('the options page to ask for connecting', async () => (await view()) === 'connect');
  assert.equal(await stored('credential'), undefined, 'this browser keeps no credential');
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
}
/** Every case starts from a browser that is connected, with nothing waiting and nothing standing in front of the
    core: also after a case that ended half way, so that one failure is not followed by others. */
async function fromTheStart() {
  backend.fake.state.inFront = null;
  await fetchAsItWas();
  if (!(await stored('credential'))) await connectedAgain();
  await nothingWaitsAgain();
}
/** the text that waited arrives by itself, and nothing is said about it */
async function arrivesByItself(page, pageUrl, words) {
  await until('the text to arrive', async () => (await atTheCore(pageUrl)).some((i) => i.kind === 'text' && i.body === words), 30000);
  await until('the queue to empty', async () => (await queue()).length === 0);
  assert.deepEqual(await sentences(page, 1500), [], 'sent silently');
  assert.deepEqual(await wouldNotify(), []);
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext50-'));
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

test('the three whole sentences settled in extension#39 are what the words of this build make (extension#50)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(await word('page_dup_then', say('queued_offline')), WHOLE.offline[lang]);
  assert.equal(await word('page_dup_then', await word('not_connected')), WHOLE.notConnected[lang]);
  assert.equal(await word('page_dup_text_failed', await word('why_queue_full')), WHOLE.queueFull[lang]);
  assert.equal(await word('page_dup_text_failed', 'X'), textNotSaved('X'));
});

test('the page was saved before and the text gets no answer, as without a network: "this page was already saved", then the sentence of a queued save; the text goes out by itself later (extension#50)', T, async () => {
  const { page, pageUrl, words } = await savedBeforeNowSelected('/joins-no-answer', 'no answer');
  let seen;
  try {
    noAnswerToTheSecondSave();
    seen = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
  }
  console.log(`# found, the text got no answer: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [WHOLE.offline[lang]], 'the half sentence about the page, then the sentence of a save that waits for the network');
  assert.notEqual(seen[0], say('queued_offline'), 'not the sentence of a save that stands by itself');
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.request.kind, e.request.text, e.reached]), [['text', words, undefined]], 'the text waits in the queue, for the network; the page does not');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link'], 'and is not at the core yet');
  /* this browser is connected: its options page says that one waits, not that it waits to be connected */
  await until('the options page to say one is queued', async () => (await options.locator('#queued-line').textContent()) === (await word('opt_queued', '1')));
  assert.equal(await options.locator('#waiting-line').isVisible(), false, 'connected: nothing is said about waiting to be connected');

  await silent(page);
  await wake();
  await arrivesByItself(page, pageUrl, words);
  await page.close();
});

test('the page was saved before and the queue is full when the text gets no answer: "this page was already saved, your selected text wasn\'t saved:", then that too many are queued; the text is not kept (extension#50)', T, async () => {
  const { page, pageUrl } = await savedBeforeNowSelected('/joins-queue-full-no-answer', 'queue full, no answer');
  let seen, kept, madeUp;
  try {
    madeUp = await aFullQueue();
    noAnswerToTheSecondSave();
    seen = await pressAndListen(page);
    kept = (await queue()).map((e) => e.key);
  } finally {
    backend.fake.state.inFront = null;
    await nothingWaitsAgain();
  }
  console.log(`# found, the queue was full (${madeUp.length}) and the text got no answer: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [WHOLE.queueFull[lang]]);
  assert.equal(seen[0], textNotSaved(await word('why_queue_full')), 'the reason alone after the half sentence');
  assert.notEqual(seen[0], say('failed').replace('{reason}', await word('why_queue_full')), 'not the sentence of a save that stands by itself');
  assert.deepEqual(kept, madeUp, 'the queue is what it was: the text was not added, and nothing left it');
  assert.equal(sentOfTheMadeUpQueue(), 0, 'nothing of the made-up queue was sent');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link'], 'the text is nowhere, as the page said');
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the page was saved before and the core answers the text that this device was revoked: "this page was already saved", then that this browser is not connected; allowed again, the text goes out by itself (extension#50)', T, async () => {
  const { page, pageUrl, words, sentBefore } = await savedBeforeNowSelected('/joins-revoked', 'revoked');
  let seen;
  try {
    revokedBeforeTheSecondSave();
    seen = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
  }
  console.log(`# found, the device was revoked before the text arrived: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [WHOLE.notConnected[lang]], 'the half sentence about the page, then the sentence of a browser that is not connected');
  assert.notEqual(seen[0], await word('not_connected'), 'not the sentence of a save that stands by itself');
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore).map((r) => r.body.kind), ['link', 'text'], 'the page was answered, then the text was sent and refused');
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.request.kind, e.request.text]), [['text', words]], 'the text waits in the queue');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link']);
  assert.deepEqual(await wouldNotify(), [], 'the page said it: nothing was said anywhere else');

  await silent(page);
  await connectedAgain();
  await arrivesByItself(page, pageUrl, words);
  await page.close();
});

test('the page was saved before and the queue is full when the core answers the text that this device was revoked: "this page was already saved, your selected text wasn\'t saved:", then that too many are queued (extension#50)', T, async () => {
  const { page, pageUrl } = await savedBeforeNowSelected('/joins-queue-full-revoked', 'queue full, revoked');
  let seen, kept, madeUp;
  try {
    madeUp = await aFullQueue();
    revokedBeforeTheSecondSave();
    seen = await pressAndListen(page);
    kept = (await queue()).map((e) => e.key);
  } finally {
    backend.fake.state.inFront = null;
    await nothingWaitsAgain(); // before this browser is allowed again: nothing made up is sent then
  }
  console.log(`# found, the queue was full (${madeUp.length}) and the device was revoked before the text arrived: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [WHOLE.queueFull[lang]]);
  assert.equal(seen[0], textNotSaved(await word('why_queue_full')), 'the reason alone after the half sentence');
  assert.deepEqual(kept, madeUp, 'the queue is what it was: the text was not added');
  assert.deepEqual(await wouldNotify(), []);

  await silent(page);
  await connectedAgain();
  await sleep(1500);
  assert.equal(sentOfTheMadeUpQueue(), 0, 'nothing of the made-up queue was sent');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link'], 'the text is nowhere, as the page said');
  assert.deepEqual(await queue(), []);
  await page.close();
});

test('the page was saved before and this browser is disconnected before the text is sent: "this page was already saved", then that this browser is not connected; the text does not leave until it is allowed again (extension#50)', T, async () => {
  const { page, pageUrl, words, sentBefore } = await savedBeforeNowSelected('/joins-disconnected', 'disconnected');
  let seen;
  try {
    await disconnectedAfterTheFirstSave();
    seen = await pressAndListen(page);
  } finally {
    await fetchAsItWas();
  }
  console.log(`# found, disconnected between the page's answer and the text: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [WHOLE.notConnected[lang]], 'the half sentence about the page, then the sentence of a browser that is not connected');
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore).map((r) => r.body.kind), ['link'], 'only the page was sent: the text did not leave this browser');
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.request.kind, e.request.text]), [['text', words]], 'the text waits in the queue');
  assert.deepEqual(await wouldNotify(), [], 'the page said it: nothing was said anywhere else');

  await silent(page);
  await connectedAgain();
  await arrivesByItself(page, pageUrl, words);
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore).map((r) => r.body.kind), ['link', 'text']);
  await page.close();
});

/* The core's reasons often hold a colon ("Field text: ..."), and a reason is somebody else's words: it may hold
   what a replacement would take for a mark. It is put after the half sentence whole and as it is. */
test('the page was saved before and the core refuses the text with a reason that holds colons and "$" marks: the reason is shown whole and as it is after "your selected text wasn\'t saved:" (extension#50)', T, async () => {
  const { page, pageUrl } = await savedBeforeNowSelected('/joins-reason-as-it-is', 'a reason with colons');
  const reason = lang === 'zh' ? 'Field text: 这段字存不了：编造的原因，带着 $& $1 $$ $` $\' 这些记号。' : 'Field text: cannot be saved: a made-up reason, with the marks $& $1 $$ $` $\' in it.';
  let seen;
  try {
    onlyTheSecondSave({ status: 400, type: 'application/json', body: JSON.stringify({ error: { code: 'bad_request', message: reason } }) });
    seen = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
  }
  console.log(`# found, the core refused the text with a reason that holds colons and "$" marks: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [textNotSaved(reason)]);
  assert.equal((await queued(pageUrl)).length, 0, 'a refusal is final: nothing waits');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link']);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});
