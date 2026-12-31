/* extension#114: the same thing pressed again before the answer to the first press is back.

   Between a press and the core's answer the page shows nothing. A person who sees nothing presses again. Before:
   each press was a save of its own. The core got the page twice and answered the second one "already saved"; the
   selected text of that one then went out by itself (extension#39) and was taken as a new item. One item too
   many, by nothing but a quick second press. What extension#45 remembers did not help: it is written when the
   core has answered "saved", and here the answer is not back yet.
   Now: the same save, pressed again in the same tab while the first one is under way, joins it. Nothing is sent
   for it and nothing is said for it; the one sentence that comes with the first answer is the answer to both.
   Once the first has ended, however it ended, the next press is a press as ever: after "saved" it is what
   extension#45 made it, and after "not saved" it is really sent again.

   In every case the fake core keeps the answer to ONE save back for about two seconds (`holdAnswer`: the save
   is written, its answer waits), and the further presses are made in that time. Each case prints what it found
   (`# found`) before it holds it to what is expected, so a run on the code as it was gives its numbers too.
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
/** how long the fake core keeps the first answer back */
const HOLD_MS = 2000;
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* the two sentences of extension#39 and extension#45, as they were settled there: no word of this file is new */
const TEXT_SAVED = { zh: '这一页之前存过了。选中的文字另存了一条。', en: 'This page was already saved. The selected text was saved as a new item.' };
const BOTH_THERE = { zh: '这一页和选中的文字之前都存过了，没有重复存。', en: 'This page and the selected text were already saved. Nothing was added.' };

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
/** everything the extension keeps: what the browser holds in memory for it, and what is written to disk */
const keeps = () => inWorker(async () => ({ memory: await chrome.storage.session.get(null), disk: await chrome.storage.local.get(null) }));
const queued = async (pageUrl) => ((await keeps()).disk.queue ?? []).filter((e) => e.request.url === pageUrl);
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
/** how many requests the core has been sent so far, whatever they were */
const sentSoFar = () => backend.fake.state.requests.length;
/** every request the core was sent after the first `n`: the method and the path of each */
const sentSince = (n) => backend.fake.state.requests.slice(n).map((r) => `${r.method} ${r.path}`);
/** the saves this browser sent for a page after the first `n` requests, in the order they arrived */
const savesSince = (n, pageUrl) => backend.fake.state.requests.slice(n).filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => [r.body.kind, r.body.text ?? null]);
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
/** the tab of a page, which is brought to the front for it */
const tabOf = async (page) => {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
};
/** A press of the button (`toolbar`) or of the key (`shortcut`) in a tab. It is not waited for: this returns when
    the press was handed to the worker. */
const pressIn = (tabId, how = 'toolbar') => inWorker(([h, t]) => void globalThis.keTest[h](t), [how, tabId]);
/** the right-click menu in a tab, handed over in the same way */
const menuIn = (tabId, info) => inWorker(([i, t]) => void globalThis.keTest.menu(i, t), [info, tabId]);
/** a press in the tab of this page; returns the tab */
async function press(page, how = 'toolbar') {
  const tabId = await tabOf(page);
  await pressIn(tabId, how);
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
    own. Returns the selected text as it is sent. */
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
const selected = async (page) => (await page.evaluate(() => String(getSelection()))).trim();
const toast = (page) => page.locator('#keepessence-toast .text');
/** The sentence the page shows is taken away now, so that what comes next is the only thing that speaks. Its own
    timer finds it gone and does nothing. */
const silent = async (page) => {
  await page.evaluate(() => void document.getElementById('keepessence-toast')?.remove());
  assert.equal(await toast(page).count(), 0, 'the page is silent');
};
const shows = (page, text) => until(`the sentence ${JSON.stringify(text)}`, async () => (await toast(page).allTextContents())[0] === text, 10000);
/** From now on every sentence put into this page is noted, each time one is put there: two that say the same are
    two. (The extension puts a sentence in as a new element of the page; the page itself is what counts them.) */
const listen = (page) =>
  page.evaluate(() => {
    window.keSaid = [];
    if (window.keListens) return;
    window.keListens = true;
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) if (node.id === 'keepessence-toast') window.keSaid.push(node.shadowRoot?.querySelector('.text')?.textContent ?? '');
      }
    }).observe(document.documentElement, { childList: true, subtree: true });
  });
/** every sentence put into the page since `listen`, in the order they came */
const saidSoFar = (page) => page.evaluate(() => window.keSaid);

/** The fake core keeps the answer to the next save back for `HOLD_MS`: the save is written and its answer waits, as
    with a core that is slow to answer. Only that one save: whatever arrives after it is answered at once. What
    comes back tells when the answer was kept (`from`) and when it was let go (`to`, 0 until then). */
function keepsTheNextAnswerBack() {
  const kept = { from: 0, to: 0 };
  backend.fake.state.holdAnswer = async () => {
    backend.fake.state.holdAnswer = null;
    kept.from = Date.now();
    await sleep(HOLD_MS);
    kept.to = Date.now();
  };
  return kept;
}
/** The first press, made by `first`, with its answer kept back: this returns once that save has reached the core.
    From here until `answered` the first answer is not back. */
async function underWay(page, pageUrl, first) {
  await silent(page);
  await listen(page);
  const sent = sentSoFar();
  const kept = keepsTheNextAnswerBack();
  const tabId = await first();
  await until('the first save to reach the core', () => savesSince(sent, pageUrl).length >= 1);
  return { sent, kept, tabId };
}
/** Whether the first answer is still kept back a moment after a press: that press was made, and taken in, before
    the answer came. */
const stillKeptBack = async (kept) => {
  await sleep(300);
  return kept.to === 0;
};
/** The first answer is let go, and what follows it has had its time. */
async function answered(kept) {
  await until('the first answer to be let go', () => kept.to > 0, HOLD_MS + 15000);
  await sleep(1500);
}
/** One press, and while its answer is kept back the presses of `again` (each handed the tab), one after the other.
    Returns what the core was sent from the first press on, what it holds for the page, and everything the page
    said. Printed first: the texts themselves are not printed, only whether a save carried one. */
async function pressedAgainMeanwhile(what, page, pageUrl, first, again) {
  const { sent, kept, tabId } = await underWay(page, pageUrl, first);
  const shownAtEachFurtherPress = [];
  let beforeTheAnswer = true;
  let keptMeanwhile;
  try {
    for (const one of again) {
      shownAtEachFurtherPress.push(await toast(page).count());
      await one(tabId);
      beforeTheAnswer = (await stillKeptBack(kept)) && beforeTheAnswer;
    }
    keptMeanwhile = await keeps();
    beforeTheAnswer = kept.to === 0 && beforeTheAnswer;
    await answered(kept);
  } finally {
    backend.fake.state.holdAnswer = null;
  }
  const found = {
    requests: sentSince(sent),
    saves: savesSince(sent, pageUrl),
    items: (await atTheCore(pageUrl)).map((i) => [i.kind, i.body]).sort(),
    said: await saidSoFar(page),
    shownAtEachFurtherPress,
    waiting: (await queued(pageUrl)).length,
    notified: await wouldNotify(),
    beforeTheAnswer,
  };
  const keptBackMs = kept.to - kept.from;
  console.log(`# found, ${what}: ${1 + again.length} presses; the core received ${found.requests.length} request(s) ${JSON.stringify(found.saves.map(([kind, text]) => (text == null ? kind : `${kind} with text`)))}; items at the core for the page: ${found.items.length}; the page said ${found.said.length} sentence(s) ${JSON.stringify(found.said)}; shown at each further press: ${JSON.stringify(shownAtEachFurtherPress)}; every further press before the first answer: ${beforeTheAnswer}; the first answer was kept back ${keptBackMs} ms`);
  assert.ok(keptBackMs >= HOLD_MS - 20, `the first answer was kept back about two seconds (${keptBackMs} ms)`);
  return { found, sent, tabId, keptMeanwhile };
}
/** what a case of one page and one save expects of `pressedAgainMeanwhile` */
const oneSave = (kind, text, further, said = [say('saved')]) => ({
  requests: ['POST /v1/items'],
  saves: [[kind, text]],
  items: [[kind, text]],
  said,
  shownAtEachFurtherPress: Array(further).fill(0),
  waiting: 0,
  notified: [],
  beforeTheAnswer: true,
});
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
  profile = mkdtempSync(join(tmpdir(), 'ke-ext114-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  /* connected, as a user's browser is */
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  /* and it has saved a passage before, as a user's has: the rules about what looks like a password are there, so
     no press of this file asks the core for them, and what a press sends can be counted to the request */
  const warm = await open(`${site.url}/twice-before-anything`);
  await selectOwnWords(warm, 'before-anything');
  await press(warm);
  await shows(warm, say('saved'));
  await warm.close();
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

after(async () => {
  /* whatever happened: the browser is closed, the site and the fake core are stopped, the profile is removed */
  if (backend?.fake) {
    backend.fake.state.inFront = null;
    backend.fake.state.holdAnswer = null;
  }
  await context?.close().catch(() => {});
  await site?.close().catch(() => {});
  await backend?.close().catch(() => {});
  if (profile) rmSync(profile, { recursive: true, force: true });
});

for (const [how, times] of [['toolbar', 2], ['shortcut', 3]]) {
  test(`${how}: a page with a passage selected, pressed ${times} times before the first answer is back: one request, one item, one sentence; nothing of it is kept meanwhile; and pressed again after the answer it is what extension#45 made it (extension#114)`, T, async () => {
    assert.ok(backend.fake, 'the fake core');
    const pageUrl = `${site.url}/twice-${how}`;
    const page = await open(pageUrl);
    const words = await selectOwnWords(page, `twice-${how}`);
    const keptBefore = await keeps();
    const further = Array.from({ length: times - 1 }, () => (tabId) => pressIn(tabId, how));
    const { found, keptMeanwhile } = await pressedAgainMeanwhile(`${how}, a passage selected`, page, pageUrl, () => press(page, how), further);
    assert.deepEqual(found, oneSave('link', words, times - 1), 'the page with the passage in it, once; the further presses sent nothing and said nothing');

    /* while the first was under way: nothing was added to what the extension keeps, in memory or on disk, and the
       passage is nowhere in it */
    assert.deepEqual([Object.keys(keptMeanwhile.memory).sort(), Object.keys(keptMeanwhile.disk).sort()], [Object.keys(keptBefore.memory).sort(), Object.keys(keptBefore.disk).sort()], 'no name was added to what is kept');
    for (const piece of [words, ...words.split('\n'), '只有这一条用例有的一行', pageUrl]) assert.ok(!JSON.stringify(keptMeanwhile).includes(piece), `not kept anywhere: ${piece}`);

    /* the answer is back: pressed again, it is as extension#45 does it; not touched */
    assert.equal(await selected(page), words, 'the same passage is still selected');
    const sent = sentSoFar();
    await silent(page);
    await listen(page);
    await press(page, how);
    await shows(page, BOTH_THERE[lang]);
    await sleep(700);
    assert.deepEqual([sentSince(sent), await saidSoFar(page), (await atTheCore(pageUrl)).length], [[], [BOTH_THERE[lang]], 1], 'no request, and the one sentence: both were saved before');
    await page.close();
  });
}

for (const [what, first, second] of [
  ['the button twice', 'toolbar', 'toolbar'],
  ['the button, then the right-click menu\'s "save this page"', 'toolbar', 'menu'],
  ['the right-click menu\'s "save this page" twice', 'menu', 'menu'],
]) {
  test(`a page with nothing selected, ${what}, before the first answer is back: one request, one item, one sentence; and pressed again after the answer it goes to the core as ever (extension#114)`, T, async () => {
    const pageUrl = `${site.url}/twice-page-${first}-${second}`;
    const page = await open(pageUrl);
    const go = (way) => (tabId) => (way === 'menu' ? menuIn(tabId, { menuItemId: 'save-page', pageUrl }) : pressIn(tabId, way));
    const { found } = await pressedAgainMeanwhile(`nothing selected, ${what}`, page, pageUrl, async () => {
      const tabId = await tabOf(page);
      await go(first)(tabId);
      return tabId;
    }, [go(second)]);
    assert.deepEqual(found, oneSave('link', null, 1), 'the page, once: the button and the menu send the same page');

    /* the answer is back: a press is a press as ever, and the core says the page was saved before */
    const sent = sentSoFar();
    await silent(page);
    await listen(page);
    await press(page);
    await shows(page, say('duplicate'));
    await sleep(700);
    assert.deepEqual([sentSince(sent), await saidSoFar(page), (await atTheCore(pageUrl)).length], [['POST /v1/items'], [say('duplicate')], 1], 'sent, answered "already saved", nothing added');
    await page.close();
  });
}

test('the right-click menu\'s "save selection" twice before the first answer is back: one request, one item, one sentence; and pressed again after the answer it goes to the core as ever (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-menu-selection`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'menu-selection');
  const info = { menuItemId: 'save-selection', pageUrl, selectionText: words.replaceAll('\n', ' ') };
  const { found, tabId } = await pressedAgainMeanwhile('the menu\'s "save selection" twice', page, pageUrl, async () => {
    const tab = await tabOf(page);
    await menuIn(tab, info);
    return tab;
  }, [(tab) => menuIn(tab, info)]);
  assert.deepEqual(found, oneSave('text', words, 1), 'the passage by itself, once');

  const sent = sentSoFar();
  await silent(page);
  await listen(page);
  await menuIn(tabId, info);
  await shows(page, say('duplicate'));
  await sleep(700);
  assert.deepEqual([sentSince(sent), await saidSoFar(page), (await atTheCore(pageUrl)).length], [['POST /v1/items'], [say('duplicate')], 1], 'sent, answered "already saved", nothing added');
  await page.close();
});

test('unchanged: the button with a passage selected, and before its answer is back the right-click menu\'s "save selection" of that passage: the menu still saves the passage as an item of its own, and each is answered (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-button-then-menu-selection`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'button-then-menu-selection');
  const { found } = await pressedAgainMeanwhile('the button, then the menu\'s "save selection"', page, pageUrl, () => press(page), [(tabId) => menuIn(tabId, { menuItemId: 'save-selection', pageUrl, selectionText: words.replaceAll('\n', ' ') })]);
  assert.deepEqual(found, {
    requests: ['POST /v1/items', 'POST /v1/items'],
    saves: [['link', words], ['text', words]],
    items: [['link', words], ['text', words]],
    said: [say('saved'), say('saved')],
    shownAtEachFurtherPress: [0],
    waiting: 0,
    notified: [],
    beforeTheAnswer: true,
  }, 'two saves, two items, two sentences: the page with the passage in it, and the passage by itself');
  await page.close();
});

test('another passage selected on the same page before the first answer is back: it is a save of its own, as before (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-another-passage`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'the-first-passage');
  let other;
  const { found } = await pressedAgainMeanwhile('another passage on the same page', page, pageUrl, () => press(page), [async (tabId) => {
    other = await selectOwnWords(page, 'one-line-more');
    assert.ok(other.startsWith(`${words}\n`) && other !== words, 'another passage: the first one and a line more');
    await pressIn(tabId);
  }]);
  /* the page was there when the second one arrived (the first was written, its answer kept back), so the core
     answered "already saved" and the second passage went out by itself: extension#39, not touched */
  assert.deepEqual(found, {
    requests: ['POST /v1/items', 'POST /v1/items', 'POST /v1/items'],
    saves: [['link', words], ['link', other], ['text', other]],
    items: [['link', words], ['text', other]],
    said: [TEXT_SAVED[lang], say('saved')],
    shownAtEachFurtherPress: [0],
    waiting: 0,
    notified: [],
    beforeTheAnswer: true,
  }, 'each passage is saved: the first in the page, the other by itself; and each press is answered');
  await page.close();
});

test('another page in another tab, with the same passage selected, pressed before the first answer is back: each page is saved by itself and each tab is answered (extension#114)', T, async () => {
  const [oneUrl, otherUrl] = [`${site.url}/twice-one-page`, `${site.url}/twice-another-page`];
  const one = await open(oneUrl);
  const other = await open(otherUrl);
  const words = await selectOwnWords(one, 'two-pages');
  await selectThese(other, words);
  await silent(other);
  await listen(other);
  const { sent, kept, tabId } = await underWay(one, oneUrl, () => press(one));
  let beforeTheAnswer;
  try {
    const otherTab = await press(other);
    assert.notEqual(otherTab, tabId, 'another tab');
    beforeTheAnswer = await stillKeptBack(kept);
    await answered(kept);
  } finally {
    backend.fake.state.holdAnswer = null;
  }
  const found = {
    requests: sentSince(sent),
    saves: [savesSince(sent, oneUrl), savesSince(sent, otherUrl)],
    items: [(await atTheCore(oneUrl)).map((i) => [i.kind, i.body]), (await atTheCore(otherUrl)).map((i) => [i.kind, i.body])],
    said: [await saidSoFar(one), await saidSoFar(other)],
    beforeTheAnswer,
  };
  console.log(`# found, another page in another tab: 2 presses; the core received ${found.requests.length} request(s); items at the core: ${found.items[0].length} and ${found.items[1].length}; each tab said ${JSON.stringify(found.said)}`);
  assert.deepEqual(found, {
    requests: ['POST /v1/items', 'POST /v1/items'],
    saves: [[['link', words]], [['link', words]]],
    items: [[['link', words]], [['link', words]]],
    said: [[say('saved')], [say('saved')]],
    beforeTheAnswer: true,
  });
  await one.close();
  await other.close();
});

test('unchanged: the same address open in another tab is another page, as it is to what extension#45 remembers: its press, made before the first answer is back, is sent and is answered in its own tab (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-same-address-two-tabs`;
  const one = await open(pageUrl);
  const other = await open(pageUrl);
  const words = await selectOwnWords(one, 'same-address-two-tabs');
  assert.equal(await selectOwnWords(other, 'same-address-two-tabs'), words, 'the same passage, on the same address');
  await silent(other);
  await listen(other);
  const { sent, kept, tabId } = await underWay(one, pageUrl, () => press(one));
  let beforeTheAnswer;
  try {
    const otherTab = await press(other);
    assert.notEqual(otherTab, tabId, 'another tab');
    beforeTheAnswer = await stillKeptBack(kept);
    await answered(kept);
  } finally {
    backend.fake.state.holdAnswer = null;
  }
  const found = { saves: savesSince(sent, pageUrl), said: [await saidSoFar(one), await saidSoFar(other)], beforeTheAnswer };
  console.log(`# found, the same address in another tab: 2 presses; the core received ${found.saves.length} request(s); each tab said ${JSON.stringify(found.said)}`);
  /* as it was: the second tab's page is answered "already saved" and its passage goes out by itself (extension#39) */
  assert.deepEqual(found, { saves: [['link', words], ['link', words], ['text', words]], said: [[say('saved')], [TEXT_SAVED[lang]]], beforeTheAnswer: true }, 'the tab that was pressed in is the tab that is told');
  await one.close();
  await other.close();
});

test('the first press was not saved, the core refused it: pressed again it is really sent again, each time; and once the core takes it, pressed twice, it is saved once (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-after-not-saved`;
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'after-not-saved');
  const reason = { zh: '一句编出来的、核心拒绝时说的话。', en: 'A made-up sentence the core says when it refuses.' }[lang];
  const notSaved = say('failed').replace('{reason}', () => reason);
  const sent = sentSoFar();
  try {
    backend.fake.state.inFront = refusing(reason);
    for (const nth of [1, 2, 3]) {
      await silent(page);
      await listen(page);
      await press(page);
      await shows(page, notSaved);
      await sleep(500);
      const found = { saves: savesSince(sent, pageUrl), said: await saidSoFar(page), items: (await atTheCore(pageUrl)).length, waiting: (await queued(pageUrl)).length };
      console.log(`# found, press ${nth} while the core refuses: the core has received ${found.saves.length} request(s) for the page; the page said ${JSON.stringify(found.said)}`);
      assert.deepEqual(found, { saves: Array(nth).fill(['link', words]), said: [notSaved], items: 0, waiting: 0 }, `press ${nth}: sent, refused, and said so; nothing is saved and nothing waits`);
    }
  } finally {
    backend.fake.state.inFront = null;
  }
  /* the core takes it now */
  const { found } = await pressedAgainMeanwhile('after three refusals, a passage selected', page, pageUrl, () => press(page), [(tabId) => pressIn(tabId)]);
  assert.deepEqual(found, oneSave('link', words, 1), 'sent once more, and saved once');
  await page.close();
});

test('a passage that looks like a password, asked about and answered yes, and the button pressed again before the answer is back: no second question, one request, one sentence (extension#114)', T, async () => {
  const pageUrl = `${site.url}/twice-secret`;
  const page = await open(pageUrl);
  assert.equal((await select(page, '#secret')).trim(), SECRET);
  await silent(page);
  await listen(page);
  const tabId = await press(page);
  await shows(page, say('secret_like_question'));
  const sent = sentSoFar();
  const kept = keepsTheNextAnswerBack();
  let beforeTheAnswer;
  try {
    await page.locator('#keepessence-toast button[data-answer="yes"]').click();
    await until('the save to reach the core', () => savesSince(sent, pageUrl).length >= 1);
    assert.equal(await selected(page), SECRET, 'the same passage is still selected');
    await pressIn(tabId);
    beforeTheAnswer = await stillKeptBack(kept);
    await answered(kept);
  } finally {
    backend.fake.state.holdAnswer = null;
  }
  const found = {
    requests: sentSince(sent),
    saves: savesSince(sent, pageUrl).map(([kind, text]) => [kind, text === SECRET]),
    items: (await atTheCore(pageUrl)).map((i) => [i.kind, i.body === SECRET]),
    said: await saidSoFar(page),
    stillAsked: Object.keys((await keeps()).memory.asks ?? {}).length,
    notified: await wouldNotify(),
    beforeTheAnswer,
  };
  console.log(`# found, asked about and answered yes: 2 presses; the core received ${found.requests.length} request(s); items at the core for the page: ${found.items.length}; the page said ${found.said.length} sentence(s) ${JSON.stringify(found.said)}; questions still waiting: ${found.stillAsked}`);
  assert.deepEqual(found, {
    requests: ['POST /v1/items'],
    saves: [['link', true]],
    items: [['link', true]],
    said: [say('secret_like_question'), say('saved')],
    stillAsked: 0,
    notified: [],
    beforeTheAnswer: true,
  }, 'asked once, saved once, said once');
  await page.close();
});
