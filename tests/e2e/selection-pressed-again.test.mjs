/* extension#45: a page that was saved with selected text in it, and the same text is selected and pressed again.

   Before: the page was answered "already saved", so the selected text went out by itself (extension#39), and the
   core, which tells a text by its words among the texts, took it as a new item. A person who pressed a second time
   because they were not sure the first time had worked had the passage twice, and was told "the selected text was
   saved as a new item".
   Now: while that page is still open, the same passage pressed again sends nothing, and the page says the sentence
   that was there for it already: "This page and the selected text were already saved. Nothing was added."
   Another passage is saved as before. A page that was closed, loaded again, or left and come back to, is another
   page: nothing is known of it, and it is as before. The extension remembers a number made of the passage, in
   memory only; the passage is nowhere in what it keeps.

   Each case guards one thing. Everything saved here is made up; the backend is the fake core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, SECRET, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* the two sentences, as they were settled on extension#39: no word of them is new */
const TEXT_SAVED = { zh: '这一页之前存过了。选中的文字另存了一条。', en: 'This page was already saved. The selected text was saved as a new item.' };
const BOTH_THERE = { zh: '这一页和选中的文字之前都存过了，没有重复存。', en: 'This page and the selected text were already saved. Nothing was added.' };
/** what a save that waits is made of: nothing about the page it was pressed on */
const KEPT = ['at', 'key', 'request'];
const NUMBER = /^[0-9a-f]{64}$/;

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
/** everything the extension keeps: what the browser holds in memory for it, and what is written to disk */
const keeps = () => inWorker(async () => ({ memory: await chrome.storage.session.get(null), disk: await chrome.storage.local.get(null) }));
/** what is remembered of pages saved with selected text, by tab */
const remembered = async () => (await keeps()).memory.savedWith ?? {};
const queued = async (pageUrl) => ((await keeps()).disk.queue ?? []).filter((e) => e.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
/** how many requests the core has been sent so far, whatever they were */
const sentSoFar = () => backend.fake.state.requests.length;
/** every request the core was sent after the first `n`: the method and the path of each */
const sentSince = (n) => backend.fake.state.requests.slice(n).map((r) => `${r.method} ${r.path}`);
/** the saves this browser sent for a page after the first `n` requests, in the order they arrived */
const savesSince = (n, pageUrl) => backend.fake.state.requests.slice(n).filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => [r.body.kind, r.body.text ?? null]);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
/** Nothing answers a save from now on: the browser hands the extension nothing, as when it is offline. */
const noAnswer = () => {
  backend.fake.state.inFront = { status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` }, where: (method, path) => method === 'POST' && path === '/v1/items' };
};
const answersAgain = () => {
  backend.fake.state.inFront = null;
};
const emptied = (pageUrl) => until('the queue to empty', async () => (await queued(pageUrl)).length === 0, 30000);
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
/** Selects the paragraph of the page after one more line was put into it that only this case has: the core takes a
    text that is saved again as a duplicate by its words, wherever it comes from, so each case selects words of its
    own. Returns the selected text as it is sent. Done again on a page that was loaded again, it selects the same
    words. */
async function selectOwnWords(page, only) {
  await page.evaluate((line) => {
    document.querySelector('#para').textContent += `\n${line}`;
  }, `只有这一条用例有的一行：${only}`);
  return (await select(page, '#para')).trim();
}
/** Selects exactly these words: the paragraph is made to hold them and nothing else. */
async function selectThese(page, words) {
  await page.evaluate((text) => {
    document.querySelector('#para').textContent = text;
  }, words);
  assert.equal((await select(page, '#para')).trim(), words);
}
const toast = (page) => page.locator('#keepessence-toast .text');
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await toast(page).allTextContents().catch(() => [])) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}
/** The sentence the page shows is taken away now, so that what comes next is the only thing that speaks. Its own
    timer finds it gone and does nothing. */
const silent = async (page) => {
  await page.evaluate(() => void document.getElementById('keepessence-toast')?.remove());
  assert.equal(await toast(page).count(), 0, 'the page is silent');
};
const shows = (page, text) => until(`the sentence ${JSON.stringify(text)}`, async () => (await toast(page).allTextContents())[0] === text, 20000);
/** one press, and everything the page says in the seconds after it */
async function pressAndListen(page, how) {
  await silent(page);
  await press(page, how);
  return sentences(page, 3500);
}
/** A page of the test site the core does not have, saved now with words of its own selected: one item, the page,
    with those words in it. */
async function savedWithWords(path, only, how) {
  const pageUrl = `${site.url}${path}`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, only);
  await silent(page);
  const tabId = await press(page, how);
  assert.deepEqual(await sentences(page, 3500), [say('saved')], 'the page is new: saved, with the selected text in it');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]), [['link', words]], 'one item: the page, with the passage in it');
  return { page, pageUrl, words, tabId };
}
/** The same passage is pressed again, and nothing at all is sent: the sentence, and the core has heard nothing. */
async function againSendsNothing(page, pageUrl, how, items = 1) {
  const sent = sentSoFar();
  assert.deepEqual(await pressAndListen(page, how), [BOTH_THERE[lang]], 'one sentence: both were saved before');
  await sleep(700);
  assert.deepEqual(sentSince(sent), [], 'no request went out: not the page, not the text, and nothing was asked of the core');
  assert.equal((await atTheCore(pageUrl)).length, items, 'nothing was added');
  assert.equal((await queued(pageUrl)).length, 0, 'nothing waits');
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext45-'));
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

test('the sentence is the one that was settled on extension#39: no word is new (extension#45)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(await word('page_dup_text_dup'), BOTH_THERE[lang]);
  assert.equal(await word('page_dup_text_saved'), TEXT_SAVED[lang]);
});

for (const how of ['toolbar', 'shortcut']) {
  test(`${how}: a page saved with a passage in it, and the same passage pressed again while the page is open: no request is sent, and one sentence says both were saved before; a third time the same (extension#45)`, T, async () => {
    const { page, pageUrl } = await savedWithWords(`/again-${how}`, how, how);
    await againSendsNothing(page, pageUrl, how);
    /* it looks as it does when the core answers that both were there */
    await silent(page);
    await press(page, how);
    await shows(page, BOTH_THERE[lang]);
    assert.equal(await page.locator('#keepessence-toast .toast').getAttribute('data-tone'), 'duplicate');
    assert.equal(await page.locator('#keepessence-toast button').count(), 0, 'a sentence, not a question');
    await againSendsNothing(page, pageUrl, how);
    assert.deepEqual(await wouldNotify(), [], 'the page said it: nothing was said anywhere else');
    await page.close();
  });
}

test('what the extension keeps for it is two numbers for the tab, in memory only: the passage, a piece of it and the address of the page are nowhere in what it keeps, in memory or on disk (extension#45)', T, async () => {
  const { page, pageUrl, words, tabId } = await savedWithWords('/again-what-is-kept', 'what-is-kept');
  await againSendsNothing(page, pageUrl);
  const { memory, disk } = await keeps();
  const record = memory.savedWith?.[tabId];
  assert.deepEqual(Object.keys(record ?? {}).sort(), ['page', 'saved'], 'for the tab: which page, and which passage');
  assert.match(record.page, NUMBER);
  assert.match(record.saved, NUMBER);
  assert.ok(!('savedWith' in disk), 'not written to disk');
  const all = JSON.stringify([memory, disk]);
  for (const piece of [words, ...words.split('\n'), words.slice(0, 12), '只有这一条用例有的一行', 'what-is-kept', pageUrl]) assert.ok(!all.includes(piece), `not kept anywhere: ${piece}`);
  await page.close();
});

test('another passage on that page is saved as before, as an item of its own; and the passage the page was saved with is still known afterwards (extension#45)', T, async () => {
  const { page, pageUrl, words } = await savedWithWords('/again-another-passage', 'the-first');
  const other = await selectOwnWords(page, 'one-line-more');
  assert.ok(other.startsWith(`${words}\n`) && other !== words, 'another passage: the first one and a line more');
  const sent = sentSoFar();
  assert.deepEqual(await pressAndListen(page), [TEXT_SAVED[lang]], 'as before: the page was there, the text is saved by itself');
  assert.deepEqual(savesSince(sent, pageUrl), [['link', other], ['text', other]], 'the page with the passage in it, then the passage by itself');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]).sort(), [['link', words], ['text', other]].sort());

  await selectThese(page, words);
  await againSendsNothing(page, pageUrl, 'toolbar', 2);
  await page.close();
});

test('the page was closed and its address opened again: nothing is known of it, the same passage is sent as before; and what was kept for the closed tab is gone (extension#45)', T, async () => {
  const first = await savedWithWords('/again-closed', 'closed');
  assert.ok(first.tabId in (await remembered()), 'something is remembered for its tab');
  await first.page.close();

  const page = await open(first.pageUrl);
  assert.equal(await selectOwnWords(page, 'closed'), first.words, 'the same passage, on the same address');
  const sent = sentSoFar();
  await silent(page);
  const tabId = await press(page);
  assert.notEqual(tabId, first.tabId, 'another tab');
  assert.deepEqual(await sentences(page, 3500), [TEXT_SAVED[lang]], 'as before this change');
  assert.deepEqual(savesSince(sent, first.pageUrl), [['link', first.words], ['text', first.words]]);
  const kept = await remembered();
  assert.deepEqual([first.tabId in kept, tabId in kept], [false, false], 'what was kept for the tab that was closed was taken out at this press, and nothing is kept for a page that was there before');
  await page.close();
});

for (const [what, leave] of [
  ['loaded again', async (page) => void (await page.reload())],
  ['taken to another address and back', async (page, pageUrl) => {
    await page.goto(`${site.url}/again-somewhere-else`);
    await page.goto(pageUrl);
  }],
]) {
  test(`the page was ${what} in the same tab: it is another page to the browser, nothing is known of it, and the same passage is sent as before (extension#45)`, T, async () => {
    const only = what.replaceAll(' ', '-');
    const { page, pageUrl, words, tabId } = await savedWithWords(`/again-${only}`, only);
    const before = (await remembered())[tabId];
    await leave(page, pageUrl);
    assert.equal(await selectOwnWords(page, only), words, 'the same passage, on the same address, in the same tab');
    const sent = sentSoFar();
    assert.deepEqual(await pressAndListen(page), [TEXT_SAVED[lang]], 'as before this change');
    assert.deepEqual(savesSince(sent, pageUrl), [['link', words], ['text', words]]);
    assert.deepEqual((await remembered())[tabId], before, 'what is still kept for the tab is the number of the page that is gone: it was not told by it');
    await page.close();
  });
}

test('the first save waited in the queue and was saved later, silently, with the page still open: the same passage pressed again sends nothing and says both were saved before; the save that waited had nothing added to it (extension#45)', T, async () => {
  const pageUrl = `${site.url}/again-after-waiting`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'after-waiting');
  try {
    noAnswer();
    await silent(page);
    const tabId = await press(page);
    await shows(page, say('queued_offline'));
    const waiting = await queued(pageUrl);
    assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text, Object.keys(e).sort()]), [['link', words, KEPT]], 'the page waits, with the passage in it, kept as any save that waits');
    const record = (await remembered())[tabId];
    assert.deepEqual([Object.keys(record).sort(), Object.keys(record.waits)], [['page', 'waits'], [waiting[0].key]], 'remembered by the key it waits under; the page is not "saved with it" yet');
  } finally {
    answersAgain();
  }
  await silent(page);
  await wake();
  await emptied(pageUrl);
  assert.deepEqual(await sentences(page, 1500), [], 'sent silently, as before');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]), [['link', words]]);

  await againSendsNothing(page, pageUrl);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the same passage pressed again while the first save still waits: it is not "saved before" yet, so the press is a save as before and the sentence is the one of a save that waits; once the first is saved, the passage is known (extension#45)', T, async () => {
  const pageUrl = `${site.url}/again-while-waiting`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'while-waiting');
  try {
    noAnswer();
    await silent(page);
    await press(page);
    await shows(page, say('queued_offline'));
    await silent(page);
    await press(page);
    await shows(page, say('queued_offline'));
    assert.deepEqual(await sentences(page, 1200), [say('queued_offline')], 'not the sentence about what was saved before');
    const waiting = await queued(pageUrl);
    assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text]), [['link', words], ['link', words]], 'two saves wait, as before');
    assert.notEqual(waiting[0].key, waiting[1].key);
  } finally {
    answersAgain();
  }
  await silent(page);
  await wake();
  await emptied(pageUrl);
  /* unchanged, and not this ticket's: the second save is answered "already saved" when it goes out, and the passage
     it carried is saved by itself (extension#41) */
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]).sort(), [['link', words], ['text', words]].sort());

  await againSendsNothing(page, pageUrl, 'toolbar', 2);
  await page.close();
});

test('a passage that looks like a password, asked about and saved with the page: pressed again, nothing is asked and nothing is sent (extension#45)', T, async () => {
  const pageUrl = `${site.url}/again-secret`;
  const page = await open(pageUrl);
  assert.equal((await select(page, '#secret')).trim(), SECRET);
  await silent(page);
  await press(page);
  await shows(page, say('secret_like_question'));
  await page.locator('#keepessence-toast button[data-answer="yes"]').click();
  assert.deepEqual((await sentences(page, 3500)).filter((s) => s !== say('secret_like_question')), [say('saved')]);
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.body]), [['link', SECRET]]);

  await againSendsNothing(page, pageUrl);
  assert.ok(!JSON.stringify(await keeps()).includes(SECRET), 'and the passage is nowhere in what is kept');
  await page.close();
});

test('unchanged: the right-click menu\'s "save selection" on that page sends the passage as it always did (extension#45)', T, async () => {
  const { page, pageUrl, words, tabId } = await savedWithWords('/again-menu', 'menu');
  const sent = sentSoFar();
  await silent(page);
  await inWorker(([info, t]) => void globalThis.keTest.menu(info, t), [{ menuItemId: 'save-selection', pageUrl, selectionText: words.replaceAll('\n', ' ') }, tabId]);
  assert.deepEqual(await sentences(page, 3500), [say('saved')]);
  assert.deepEqual(savesSince(sent, pageUrl), [['text', words]], 'the text by itself, as from the menu');
  await page.close();
});

/* The last case: it leaves this browser not connected. */
test('this browser is no longer connected: nothing is told from what was remembered, and the press is what it is for a browser that is not connected (extension#45)', T, async () => {
  const { page, pageUrl, words } = await savedWithWords('/again-not-connected', 'not-connected');
  await inWorker(() => chrome.storage.local.remove(['credential', 'device']));
  await silent(page);
  await press(page);
  await shows(page, await word('not_connected'));
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.request.kind, e.request.text]), [['link', words]], 'it waits to be sent once this browser is allowed again');
  await page.close();
});
