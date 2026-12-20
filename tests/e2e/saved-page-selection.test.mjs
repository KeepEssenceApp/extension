/* extension#39: a press of the button or of the key, with text selected, on a page that was saved before.

   The press sends the page with the selection in it. A page that was saved before is answered "already saved" and
   nothing of the request is added, so the selected text was nowhere while the page said only that it had been saved
   before. Now the selection goes out by itself, as the right-click menu sends it, and one sentence says what became
   of the page and of the text:
     the text was saved            one sentence of its own;
     the text was there too        one sentence of its own;
     the text waits                "This page was already saved. Your selected text:" and then the sentence that
                                   any save that waits gets;
     the text is refused           "This page was already saved. Your selected text wasn't saved:" and then the
                                   reason alone (not the core's "Not saved:" and the reason).
   Without a selection nothing changes, and a page that is new is saved with its selection as before.

   The words are the user-experience review's (the ticket), held here as they must come out on the page. Everything
   saved here is made up; the backend is the fake core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, PARAGRAPH, root, SECRET, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

const TEXT_SAVED = { zh: '这一页之前存过了。选中的文字另存了一条。', en: 'This page was already saved. The selected text was saved as a new item.' };
const BOTH_THERE = { zh: '这一页和选中的文字之前都存过了，没有重复存。', en: 'This page and the selected text were already saved. Nothing was added.' };
const PAGE_THEN = { zh: '这一页之前存过了。选中的文字：$1', en: 'This page was already saved. Your selected text: $1' };
const TEXT_NOT_SAVED = { zh: '这一页之前存过了。选中的文字没存入：$1', en: 'This page was already saved. Your selected text wasn’t saved: $1' };
/** what is said about the page and that the rest is about the selected text, then the sentence of a save that waits */
const pageThereThen = (rest) => PAGE_THEN[lang].split('$1').join(rest);
/** what is said about the page and that the selected text was not saved, then the reason */
const textNotSaved = (reason) => TEXT_NOT_SAVED[lang].split('$1').join(reason);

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
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((e) => e.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
/** the saves this browser sent for a page, in the order they arrived */
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function press(page, how = 'toolbar') {
  await page.bringToFront();
  const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
  await inWorker(([h, t]) => void globalThis.keTest[h](t), [how, tabId]);
  return tabId;
}
const select = (page, selector) =>
  page.evaluate((s) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(s));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return String(sel);
  }, selector);
const unselect = (page) => page.evaluate(() => getSelection().removeAllRanges());
/** Selects the paragraph of the page after one more line was put into it that only this page has: the core takes
    a text that is saved again as a duplicate by its words, wherever it comes from, so each case selects words of
    its own. Returns the selected text as it is sent. */
async function selectOwnWords(page, only) {
  await page.evaluate((line) => {
    document.querySelector('#para').textContent += `\n${line}`;
  }, `只有这一页有的一行：${only}`);
  return (await select(page, '#para')).trim();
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
async function pressAndListen(page, how) {
  await silent(page);
  await press(page, how);
  return sentences(page, 3500);
}
/** a page of the test site that is at the core already: saved once, with nothing selected */
async function savedBefore(path) {
  const pageUrl = `${site.url}${path}`;
  const page = await open(pageUrl);
  assert.deepEqual(await pressAndListen(page), [say('saved')], 'the page is saved, with nothing selected');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link']);
  return { page, pageUrl };
}
/** Only the second save from now on is answered by something that stands in front of the core: the first one, the
    page, reaches the core. */
function onlyTheSecondSave(answer) {
  let saves = 0;
  backend.fake.state.inFront = { ...answer, where: (method, path) => method === 'POST' && path === '/v1/items' && ++saves === 2 };
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext39-'));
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

test('the words of this build are the settled ones (extension#39)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(await word('page_dup_text_saved'), TEXT_SAVED[lang]);
  assert.equal(await word('page_dup_text_dup'), BOTH_THERE[lang]);
  assert.equal(await word('page_dup_then', 'X'), pageThereThen('X'));
  assert.equal(await word('page_dup_text_failed', 'X'), textNotSaved('X'));
});

/* What goes where "$1" is comes from outside: a reason the core gave, the title of a page. The browser puts it in
   as it is: "$" followed by something is a mark only in the sentence of the locale file, not in what is put into it. */
test('what is put into a sentence is shown as it is, also when it holds "$" and what a replacement would take for a mark (extension#39)', T, async () => {
  const odd = 'a $& b $1 c $$ d $` e $\' f $2 g';
  assert.equal(await word('page_dup_text_failed', odd), textNotSaved(odd));
  assert.equal(await word('page_dup_then', odd), pageThereThen(odd));
  assert.ok((await word('gave_up_busy', odd)).includes(odd), 'the name of a save that was given up');
});

test('unchanged: a new page is saved with its selection in it; a page saved before, with nothing selected, says only that it was saved before', T, async () => {
  const pageUrl = `${site.url}/new-with-a-selection`;
  const page = await open(pageUrl);
  const selection = await select(page, '#para');
  assert.deepEqual(await pressAndListen(page), [say('saved')]);
  const items = await atTheCore(pageUrl);
  assert.deepEqual(items.map((i) => [i.kind, i.body]), [['link', selection.trim()]], 'one item: the page, with the selected text in it');
  assert.equal(savesOf(pageUrl).length, 1, 'one request');

  await unselect(page);
  assert.deepEqual(await pressAndListen(page), [say('duplicate')], 'nothing selected: the sentence it always was');
  assert.equal((await atTheCore(pageUrl)).length, 1, 'nothing was added');
  assert.deepEqual(savesOf(pageUrl).map((r) => r.body.kind), ['link', 'link'], 'and nothing more was sent than the page');
  await page.close();
});

for (const how of ['toolbar', 'shortcut']) {
  test(`${how}: on a page saved before, the selected text is saved as an item of its own that comes from this page, and one sentence says so; pressed again, one sentence says both were there (extension#39)`, T, async () => {
    const { page, pageUrl } = await savedBefore(`/saved-before-${how}`);
    const words = await selectOwnWords(page, how);
    assert.ok(words.startsWith(`${PARAGRAPH}\n`) && words.endsWith(how));

    assert.deepEqual(await pressAndListen(page, how), [TEXT_SAVED[lang]], 'one sentence, about the page and the text');
    const items = await atTheCore(pageUrl);
    assert.deepEqual(items.map((i) => i.kind).sort(), ['link', 'text'], 'one item more: a text');
    const text = items.find((i) => i.kind === 'text');
    assert.equal(text.body, words, 'the selected text, with its line breaks');
    assert.equal(text.url, pageUrl, 'it comes from this page');
    /* what was sent: the page with the selection in it, then the selection by itself, each under its own key */
    const sent = savesOf(pageUrl).slice(1);
    assert.deepEqual(sent.map((r) => [r.body.kind, r.body.text, r.body.entry]), [['link', words, how], ['text', words, how]]);
    assert.equal(sent[1].body.title, sent[0].body.title, 'the title of the page goes with the text, as from the right-click menu');
    assert.notEqual(sent[0].headers['idempotency-key'], sent[1].headers['idempotency-key']);

    /* the same selection once more: the page and the text are both there */
    assert.deepEqual(await pressAndListen(page, how), [BOTH_THERE[lang]]);
    assert.equal((await atTheCore(pageUrl)).length, 2, 'nothing was added');
    assert.equal((await queued(pageUrl)).length, 0, 'nothing waits');
    assert.deepEqual(await wouldNotify(), [], 'the page said it: nothing was said anywhere else');
    await page.close();
  });
}

test('the same words selected on another page that was saved before: the core has that text already, so one sentence says both were there, and nothing is added (extension#39)', T, async () => {
  const first = await savedBefore('/saved-before-same-words-1');
  assert.equal((await select(first.page, '#para')).trim(), PARAGRAPH);
  assert.deepEqual(await pressAndListen(first.page), [TEXT_SAVED[lang]]);
  await first.page.close();

  const { page, pageUrl } = await savedBefore('/saved-before-same-words-2');
  assert.equal((await select(page, '#para')).trim(), PARAGRAPH);
  assert.deepEqual(await pressAndListen(page), [BOTH_THERE[lang]], 'a text is a duplicate by its words, wherever it was saved from');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link'], 'nothing was added for this page');
  assert.deepEqual(savesOf(pageUrl).slice(1).map((r) => r.body.kind), ['link', 'text'], 'the text was sent, and the core answered that it was there');
  await page.close();
});

for (const [what, answer, own] of [
  ['cannot take it just now (503)', { status: 503, body: 'made-up: busy' }, 'queued_busy'],
  ['is not the core (a 200 with a page of its own)', { status: 200, body: '<html><body><p>A page that is nobody\'s answer to the request.</p></body></html>' }, 'queued_not_core'],
]) {
  test(`the page was saved before and what answers the text ${what}: "this page was already saved", then the sentence of a save that waits; the text goes out by itself later, silently (extension#39)`, T, async () => {
    const { page, pageUrl } = await savedBefore(`/saved-before-text-waits-${own}`);
    const words = await selectOwnWords(page, own);
    let seen;
    try {
      onlyTheSecondSave(answer);
      seen = await pressAndListen(page);
    } finally {
      backend.fake.state.inFront = null;
    }
    assert.deepEqual(seen, [pageThereThen(await word(own))], 'the half sentence about the page, then the sentence that is said about any save that waits for this');
    assert.deepEqual((await queued(pageUrl)).map((e) => [e.request.kind, e.request.text]), [['text', words]], 'the text waits in the queue; the page does not');
    assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link'], 'and is not at the core yet');

    await silent(page);
    await wake();
    await until('the text to arrive', async () => (await atTheCore(pageUrl)).some((i) => i.kind === 'text' && i.body === words), 30000);
    await until('the queue to empty', async () => (await queued(pageUrl)).length === 0);
    assert.deepEqual(await sentences(page, 1500), [], 'sent silently');
    assert.deepEqual(await wouldNotify(), []);
    await page.close();
  });
}

test('the page was saved before and the core refuses the text: "this page was already saved, your selected text wasn\'t saved:", then the core\'s reason alone; nothing waits (extension#39)', T, async () => {
  const { page, pageUrl } = await savedBefore('/saved-before-text-refused');
  await selectOwnWords(page, 'refused');
  const reason = lang === 'zh' ? '这段字存不了（编造的原因）。' : 'This text cannot be saved (a made-up reason).';
  let seen;
  try {
    onlyTheSecondSave({ status: 400, type: 'application/json', body: JSON.stringify({ error: { code: 'bad_request', message: reason } }) });
    seen = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
  }
  assert.deepEqual(seen, [textNotSaved(reason)]);
  assert.notEqual(seen[0], say('failed').replace('{reason}', reason), 'not the sentence of a save that stands by itself');
  assert.ok(!/：没存入：|: Not saved:/.test(seen[0]), 'the core\'s "Not saved:" is not put after another colon');
  assert.equal((await queued(pageUrl)).length, 0, 'a refusal is final: nothing waits');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => i.kind), ['link']);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the page was saved before and the selected text looks like a password: it is asked about once, before anything is sent; "no" sends nothing, "yes" saves the text by itself (extension#39)', T, async () => {
  const { page, pageUrl } = await savedBefore('/saved-before-secret');
  assert.equal((await select(page, '#secret')).trim(), SECRET);
  const sentBefore = savesOf(pageUrl).length;
  const buttons = page.locator('#keepessence-toast button');

  await silent(page);
  await press(page);
  await until('the question', async () => (await toast(page).allTextContents())[0] === say('secret_like_question'));
  assert.equal(await buttons.count(), 2);
  await sleep(1200);
  assert.equal(savesOf(pageUrl).length, sentBefore, 'nothing is sent while the question is open: not the page, not the text');
  await page.locator('#keepessence-toast button[data-answer="no"]').click();
  await until('"not saved"', async () => (await toast(page).allTextContents())[0] === (await word('not_saved')));
  await sleep(1000);
  assert.equal(savesOf(pageUrl).length, sentBefore, '"no" sends nothing');

  await silent(page);
  await press(page);
  await until('the question', async () => (await toast(page).allTextContents())[0] === say('secret_like_question'));
  await page.locator('#keepessence-toast button[data-answer="yes"]').click();
  /* from the answer on, one sentence: the question is not asked a second time for the text */
  const seen = await sentences(page, 3500);
  assert.deepEqual(seen.filter((s) => s !== say('secret_like_question')), [TEXT_SAVED[lang]]);
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore).map((r) => [r.body.kind, r.body.text]), [['link', SECRET], ['text', SECRET]]);
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]).sort(), [['link', null], ['text', SECRET]].sort());
  await page.close();
});
