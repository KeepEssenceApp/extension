/* extension#44: what was not saved, not disconnected, or not fetched says its own reason, as one whole sentence.

   Pressed here in a real Chromium with the unpacked test build, and held to the words settled on the ticket (its
   body; comments 7878318765, 7879263780 and 7881016136; the table in comment 7880968992):
     what cannot be saved      a web page whose address is too long, a link that is not a web address, and a link
                               whose web address is too long each say their own sentence; the browser's own pages
                               keep theirs;
     not saved, and why        a reason ends its sentence with one full stop, never two: this extension's own
                               reasons carry theirs, and the core's sentence gets one when it comes without;
     no reason came            the sentence says what to do, and shows no status: not in the page, not in what is
                               handed to a notification;
     the options page          "not disconnected" and "no code" are whole sentences without a status; the core's
                               own reason is said, closed, and for "Disconnect" also that this browser is still
                               connected.

   Each case prints what happened (lines starting "# found"). Everything saved, queued or answered here is made up;
   the backend is the fake core on this machine.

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

/* the whole sentences, as settled */
const SAYS = {
  pageTooLong: { zh: '这一页存不了：它的地址太长了。', en: 'This page can’t be saved: its address is too long.' },
  linkNotWeb: { zh: '这个链接存不了：它不是网页的地址。', en: 'This link can’t be saved: it isn’t a web address.' },
  linkTooLong: { zh: '这个链接存不了：它的地址太长了。', en: 'This link can’t be saved: its address is too long.' },
  ownPage: {
    zh: '这一页存不了。浏览器自己的页面（比如新标签页、设置、电脑上的文件）不能存入。',
    en: 'This page can’t be saved. The browser’s own pages, such as a new tab, settings or a file on this computer, can’t be saved.',
  },
  noReasonText: {
    zh: '这一页之前存过了。选中的文字没存入：KeepEssence 那边出了点问题，过一会儿再试。',
    en: 'This page was already saved. Your selected text wasn’t saved: something went wrong at KeepEssence. Try again in a moment.',
  },
  notDisconnected: {
    zh: '没断开：现在连不上 KeepEssence。这个浏览器还接入着，过一会儿再点一次「断开」。',
    en: 'Not disconnected: KeepEssence can’t be reached right now. This browser is still connected. Try “Disconnect” again in a moment.',
  },
  noCode: { zh: '没取到短码：现在连不上 KeepEssence，过一会儿再试。', en: 'No code: KeepEssence can’t be reached right now. Try again in a moment.' },
};
/* "Not saved:" and each reason of this extension's own, by the name the reason has in the locale files */
const NOT_SAVED_BECAUSE = {
  why_permission: { zh: '没存入：浏览器还没允许扩展访问你填的地址。', en: 'Not saved: the browser has not allowed the extension to reach the address you set.' },
  why_unreachable: { zh: '没存入：连不上 KeepEssence，没法先检查这段文字。', en: 'Not saved: KeepEssence could not be reached to check this text first.' },
  why_cannot_ask: { zh: '没存入：这段内容看起来像密码或凭据，这个页面上没法问你。', en: 'Not saved: this looks like a password or a credential, and this page cannot show the question.' },
  why_image: { zh: '没存入：读不到这张图片。', en: 'Not saved: the image could not be read.' },
  why_image_large: { zh: '没存入：图片太大。', en: 'Not saved: the image is too large.' },
  why_queue_full: { zh: '没存入：排着队的太多了，先联网让它们存入。', en: 'Not saved: too many are queued; go online so they can be saved.' },
  why_status: { zh: '没存入：KeepEssence 那边出了点问题，过一会儿再试。', en: 'Not saved: something went wrong at KeepEssence. Try again in a moment.' },
};
/* a reason as a core might give it, made up: without a full stop, with one, and ending with a question mark */
const CORE_SAID = {
  open: { zh: '请求太多，请稍后再试', en: 'Too many requests' },
  closed: { zh: '请求太多，请稍后再试。', en: 'Too many requests.' },
  asks: { zh: '这一条真的要存入吗？', en: 'Is this one really meant to be saved?' },
};
/* the sentences that carry the core's reason, with the reason where it goes */
const WITH = {
  notSaved: { zh: (reason) => `没存入：${reason}`, en: (reason) => `Not saved: ${reason}` },
  textNotSaved: { zh: (reason) => `这一页之前存过了。选中的文字没存入：${reason}`, en: (reason) => `This page was already saved. Your selected text wasn’t saved: ${reason}` },
  notDisconnected: { zh: (reason) => `没断开：${reason}这个浏览器还接入着。`, en: (reason) => `Not disconnected: ${reason} This browser is still connected.` },
  noCode: { zh: (reason) => `没取到短码：${reason}`, en: (reason) => `No code: ${reason}` },
};

/** how long an address the contract takes, as the extension has it */
const URL_MAX = Number(/^const URL_MAX = (\d+);$/m.exec(readFileSync(join(root, 'src/lib/items.ts'), 'utf8'))?.[1]);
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
const itemsAt = async (url) => (await backend.items()).filter((i) => i.url === url);
/** how many requests of this kind the fake core has seen */
const asked = (method, path) => backend.fake.state.requests.filter((r) => r.method === method && r.path === path).length;
const saves = () => asked('POST', '/v1/items');
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
let lastCode = '';
/** a short code that was not used yet */
const aCode = async () => (lastCode = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) && (await shortCode()) !== lastCode ? shortCode() : null)));
/** what the core itself says about this credential, asked as the device would */
const knownAtTheCore = async (credential) => (await backend.call('GET', '/v1/devices/me', { credential })).status;

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
async function tabIdOf(page) {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
}
const toast = (page) => page.locator('#keepessence-toast .text');
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms = 3000) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await toast(page).allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}
/** the button or the key is pressed on this page (`as`: what the tab is taken to be), and everything the page says
    in the seconds after it */
async function pressAndListen(page, how = 'toolbar', as) {
  const tabId = await tabIdOf(page);
  await inWorker(([h, t, a]) => void globalThis.keTest[h](t, a), [how, tabId, as]);
  return sentences(page);
}
/** the same for an entry of the right-click menu */
async function menuAndListen(page, info) {
  const tabId = await tabIdOf(page);
  await inWorker(([i, t]) => void globalThis.keTest.menu(i, t), [info, tabId]);
  return sentences(page);
}
/** a page of its own for one press, so that nothing an earlier press said is still on it */
async function onAPageOfItsOwn(url, act) {
  const page = await open(url);
  try {
    return await act(page);
  } finally {
    await page.close();
  }
}
/** Selects the paragraph of the page after one more line was put into it that only this page has (the core takes a
    text that is saved again as a duplicate by its words, wherever it comes from). */
const selectOwnWords = (page, only) =>
  page.evaluate((line) => {
    const para = document.querySelector('#para');
    para.textContent += `\n${line}`;
    const range = document.createRange();
    range.selectNodeContents(para);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }, `只有这一页有的一行：${only}`);

/* ---- what stands in the core's place, or what the core itself answers */

const A_PAGE = (status) => ({ status, body: `<html><body><h1>${status} made up</h1></body></html>` }); // text/html: not the core's
const NO_ANSWER = () => ({ status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` } }); // the browser hands nothing on
const THE_CORE_REFUSES = (status, code, reason) => ({ status, type: 'application/json', body: JSON.stringify({ error: { code, message: reason } }) });
const ONLY = (method, path) => (m, p) => m === method && p === path;
/** only the second save from now on meets `answer`: the first, the page, reaches the core */
function onlyTheSecondSave(answer) {
  let n = 0;
  backend.fake.state.inFront = { ...answer, where: (m, p) => m === 'POST' && p === '/v1/items' && ++n === 2 };
}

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
/** nothing waits (and stays so: a look at the queue that was under way may write it back) */
const nothingWaits = () =>
  until('the queue to be empty', async () => {
    if ((await queue()).length) await inWorker(() => chrome.storage.local.set({ queue: [] }));
    await sleep(400);
    return (await queue()).length === 0;
  });
/** Every case starts from a browser that is connected, with nothing waiting and nothing standing in front of the
    core: also after a case that ended half way, so that one failure is not followed by others. */
async function fromTheStart() {
  backend.fake.state.inFront = null;
  if (!(await stored('credential'))) {
    await until('the options page to ask for connecting', async () => (await view()) === 'connect');
    /* a case that ended half way while no code came left none on the page: "get another code" is offered instead */
    if (!(await options.locator('#again').isHidden())) await options.locator('#again').click();
    assert.equal((await backend.approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected', 30000);
  }
  await nothingWaits();
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext44-'));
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

test('the whole sentences settled in extension#44 are what the words of this build make (extension#44)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(await word('page_too_long'), SAYS.pageTooLong[lang]);
  assert.equal(await word('link_not_web'), SAYS.linkNotWeb[lang]);
  assert.equal(await word('link_too_long'), SAYS.linkTooLong[lang]);
  assert.equal(await word('not_web'), SAYS.ownPage[lang]);
  assert.equal(say('failed'), WITH.notSaved[lang]('{reason}'), 'the sentence of the contract is the one this file knows');
  for (const [key, whole] of Object.entries(NOT_SAVED_BECAUSE)) assert.equal(WITH.notSaved[lang](await word(key)), whole[lang], key);
  assert.equal(await word('page_dup_text_failed', await word('why_status')), SAYS.noReasonText[lang]);
  assert.equal(await word('opt_disconnect_unreachable'), SAYS.notDisconnected[lang]);
  assert.equal(await word('opt_code_unreachable'), SAYS.noCode[lang]);
  assert.equal(await word('opt_disconnect_failed', CORE_SAID.closed[lang]), WITH.notDisconnected[lang](CORE_SAID.closed[lang]));
  assert.equal(await word('opt_code_failed', CORE_SAID.closed[lang]), WITH.noCode[lang](CORE_SAID.closed[lang]));
  assert.equal(await word('opt_unreachable'), '', 'the half sentence the two lines of the options page shared is gone');
});

test('a web page whose address is too long says so, from the button, the key and the menu; one of exactly the length the contract takes is saved; a page of the browser\'s own keeps its sentence (extension#44)', T, async () => {
  await fromTheStart();
  assert.equal(URL_MAX, 2000, 'the limit, read from src/lib/items.ts');
  const ofLength = (n) => `${site.url}/a-long-address/${'a'.repeat(n - `${site.url}/a-long-address/`.length)}`;
  const tooLong = ofLength(URL_MAX + 1);
  const atTheLimit = ofLength(URL_MAX);
  assert.deepEqual([tooLong.length, atTheLimit.length], [2001, 2000]);
  const before = { saves: saves(), notified: (await wouldNotify()).length };

  const seen = {
    toolbar: await onAPageOfItsOwn(tooLong, (page) => pressAndListen(page, 'toolbar')),
    shortcut: await onAPageOfItsOwn(tooLong, (page) => pressAndListen(page, 'shortcut')),
    menu: await onAPageOfItsOwn(tooLong, (page) => menuAndListen(page, { menuItemId: 'save-page', pageUrl: tooLong })),
  };
  console.log(`# found, a page whose address has ${tooLong.length} characters: the page said ${JSON.stringify(seen)}; sent to the core ${saves() - before.saves}; in the queue ${(await queue()).length}`);
  for (const [how, said] of Object.entries(seen)) assert.deepEqual(said, [SAYS.pageTooLong[lang]], how);
  assert.equal(saves(), before.saves, 'nothing was sent');
  assert.deepEqual(await queue(), [], 'and nothing waits');
  assert.equal((await wouldNotify()).length, before.notified, 'the page said it: nothing is handed to a notification');

  /* exactly the length the contract takes: saved as ever */
  const saved = await onAPageOfItsOwn(atTheLimit, (page) => pressAndListen(page, 'toolbar'));
  console.log(`# found, a page whose address has ${atTheLimit.length} characters: the page said ${JSON.stringify(saved)}; at the core ${(await itemsAt(atTheLimit)).length}`);
  assert.deepEqual(saved, [say('saved')]);
  assert.equal((await itemsAt(atTheLimit)).length, 1);

  /* a page of the browser's own: its sentence, as before (the tab is taken to be one, and this page shows what is said) */
  const own = await onAPageOfItsOwn(`${site.url}/stands-for-a-page-of-the-browser`, (page) => pressAndListen(page, 'toolbar', { url: 'chrome://settings/' }));
  console.log(`# found, a press where the tab's address is chrome://settings/: the page said ${JSON.stringify(own)}`);
  assert.deepEqual(own, [SAYS.ownPage[lang]]);
  assert.equal(saves(), before.saves + 1, 'only the page at the limit was sent');
});

test('"Save link" on a link that is not a web address, and on one whose web address is too long: each says its own sentence and nothing is sent; a web link is saved as ever (extension#44)', T, async () => {
  await fromTheStart();
  const pageUrl = `${site.url}/a-page-with-links`;
  const tooLong = `https://blog.example.dev/${'a'.repeat(URL_MAX)}`;
  const before = { saves: saves(), notified: (await wouldNotify()).length };
  const on = (linkUrl) => onAPageOfItsOwn(pageUrl, (page) => menuAndListen(page, { menuItemId: 'save-link', pageUrl, linkUrl }));

  const seen = { mail: await on('mailto:hello@example.com'), script: await on('javascript:void(0)'), tooLong: await on(tooLong) };
  console.log(`# found, "Save link" on mailto:, on javascript: and on a web address of ${tooLong.length} characters: the page said ${JSON.stringify(seen)}; sent to the core ${saves() - before.saves}; in the queue ${(await queue()).length}`);
  assert.deepEqual(seen.mail, [SAYS.linkNotWeb[lang]]);
  assert.deepEqual(seen.script, [SAYS.linkNotWeb[lang]]);
  assert.deepEqual(seen.tooLong, [SAYS.linkTooLong[lang]]);
  for (const said of Object.values(seen)) assert.notEqual(said[0], SAYS.ownPage[lang], "not the sentence about the browser's own pages");
  assert.equal(saves(), before.saves, 'nothing was sent');
  assert.deepEqual(await queue(), [], 'and nothing waits');
  assert.equal((await wouldNotify()).length, before.notified, 'the page said it: nothing is handed to a notification');

  const linkUrl = `${site.url}/outbox-of-this-case`;
  const saved = await on(linkUrl);
  console.log(`# found, "Save link" on a web link: the page said ${JSON.stringify(saved)}; at the core ${(await itemsAt(linkUrl)).length}`);
  assert.deepEqual(saved, [say('saved')]);
  assert.equal((await itemsAt(linkUrl)).length, 1);
});

test('an answer that gives no reason: the sentence says what to do and shows no status, in the page, after "this page was already saved", and in what is handed to a notification (extension#44)', T, async () => {
  await fromTheStart();
  const whole = NOT_SAVED_BECAUSE.why_status[lang];
  const notifiedBefore = (await wouldNotify()).length;

  /* a press answered 403 by something that is not the core */
  const pageUrl = `${site.url}/no-reason-came`;
  let alone;
  try {
    backend.fake.state.inFront = { ...A_PAGE(403), where: ONLY('POST', '/v1/items') };
    alone = await onAPageOfItsOwn(pageUrl, (page) => pressAndListen(page));
  } finally {
    backend.fake.state.inFront = null;
  }
  assert.deepEqual(alone, [whole]);
  assert.deepEqual(await queue(), [], 'said to be not saved: nothing waits');
  assert.equal((await itemsAt(pageUrl)).length, 0);

  /* the same answer to the text of a page that was saved before */
  const savedUrl = `${site.url}/saved-before-no-reason-came`;
  const page = await open(savedUrl);
  let joined;
  try {
    assert.deepEqual(await pressAndListen(page), [say('saved')], 'the page is saved, with nothing selected');
    await until('the page to be silent', async () => (await toast(page).count()) === 0, 20000);
    await selectOwnWords(page, 'no reason came');
    onlyTheSecondSave(A_PAGE(403));
    joined = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
    await page.close();
  }
  assert.deepEqual(joined, [SAYS.noReasonText[lang]]);

  /* where the page cannot show it (a host the build may not script, as the web store is): what goes to the notification */
  const closedUrl = `${site.closedUrl}/no-reason-came-and-the-page-cannot-say-it`;
  let onClosed;
  try {
    backend.fake.state.inFront = { ...A_PAGE(403), where: ONLY('POST', '/v1/items') };
    onClosed = await onAPageOfItsOwn(closedUrl, (p) => pressAndListen(p, 'toolbar', { url: closedUrl, title: 'A made-up page' }));
  } finally {
    backend.fake.state.inFront = null;
  }
  const handed = await until('what was handed to the notification', async () => {
    const all = (await wouldNotify()).slice(notifiedBefore);
    return all.length ? all : null;
  });
  console.log(`# found, a save answered 403 by something that is not the core: the page said ${JSON.stringify(alone)}; after "already saved" ${JSON.stringify(joined)}; on a page that cannot show it, the page said ${JSON.stringify(onClosed)} and the notification was handed ${JSON.stringify(handed)}`);
  assert.deepEqual(onClosed, [], 'that page cannot show a sentence');
  assert.deepEqual(handed, [whole]);
  for (const s of [...alone, ...joined, ...handed]) assert.ok(!/\d/.test(s), `no status, no number at all: ${s}`);
});

test('the core\'s own reason after "Not saved:": one that has no full stop gets one, one that ends its sentence is left as it is, also after "this page was already saved" (extension#44)', T, async () => {
  await fromTheStart();
  const refusedWith = async (slug, reason) => {
    try {
      backend.fake.state.inFront = { ...THE_CORE_REFUSES(400, 'bad_request', reason), where: ONLY('POST', '/v1/items') };
      return await onAPageOfItsOwn(`${site.url}/refused-${slug}`, (page) => pressAndListen(page));
    } finally {
      backend.fake.state.inFront = null;
    }
  };
  const seen = {
    open: await refusedWith('without-a-full-stop', CORE_SAID.open[lang]),
    closed: await refusedWith('with-a-full-stop', CORE_SAID.closed[lang]),
    asks: await refusedWith('with-a-question-mark', CORE_SAID.asks[lang]),
  };
  /* the text of a page that was saved before, refused with the reason that has no full stop */
  const savedUrl = `${site.url}/saved-before-refused-without-a-full-stop`;
  const page = await open(savedUrl);
  let joined;
  try {
    assert.deepEqual(await pressAndListen(page), [say('saved')], 'the page is saved, with nothing selected');
    await until('the page to be silent', async () => (await toast(page).count()) === 0, 20000);
    await selectOwnWords(page, 'refused without a full stop');
    onlyTheSecondSave(THE_CORE_REFUSES(400, 'bad_request', CORE_SAID.open[lang]));
    joined = await pressAndListen(page);
  } finally {
    backend.fake.state.inFront = null;
    await page.close();
  }
  console.log(`# found, the core refuses with ${JSON.stringify([CORE_SAID.open[lang], CORE_SAID.closed[lang], CORE_SAID.asks[lang]])}: the page said ${JSON.stringify(seen)}; after "already saved", for the first: ${JSON.stringify(joined)}`);
  assert.deepEqual(seen.open, [WITH.notSaved[lang](CORE_SAID.closed[lang])], 'the full stop of this language was added');
  assert.deepEqual(seen.closed, [WITH.notSaved[lang](CORE_SAID.closed[lang])], 'nothing was added: not two full stops');
  assert.deepEqual(seen.asks, [WITH.notSaved[lang](CORE_SAID.asks[lang])], 'a question mark ends the sentence already');
  assert.deepEqual(joined, [WITH.textNotSaved[lang](CORE_SAID.closed[lang])]);
  for (const s of [...seen.open, ...seen.closed, ...seen.asks, ...joined]) assert.ok(!/。。|\.\.|？。|\?\./.test(s), s);
  assert.deepEqual(await queue(), [], 'a refusal is final: nothing waits');
});

test('the queue is full and a save gets no answer: "Not saved:" and the reason, ending with its full stop (extension#44)', T, async () => {
  await fromTheStart();
  const pageUrl = `${site.url}/the-queue-is-full`;
  let seen, kept, madeUp;
  try {
    madeUp = await aFullQueue();
    backend.fake.state.inFront = { ...NO_ANSWER(), where: ONLY('POST', '/v1/items') };
    seen = await onAPageOfItsOwn(pageUrl, (page) => pressAndListen(page));
    kept = (await queue()).map((e) => e.key);
  } finally {
    backend.fake.state.inFront = null;
    await nothingWaits();
  }
  console.log(`# found, the queue was full (${madeUp.length}) and the save got no answer: the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, [NOT_SAVED_BECAUSE.why_queue_full[lang]]);
  assert.deepEqual(kept, madeUp, 'the queue is what it was: the save was not added, and nothing left it');
});

test('the options page, "Disconnect" that did not do it: one whole sentence without a status when the answer is not the core\'s or none came; the core\'s own reason, closed, and that this browser is still connected (extension#44)', T, async () => {
  await fromTheStart();
  const credential = await stored('credential');
  assert.ok(credential, 'this browser holds a credential');
  await options.bringToFront();
  const disconnectMeets = async (answer) => {
    const before = asked('DELETE', '/v1/devices/me');
    try {
      backend.fake.state.inFront = { ...answer, where: ONLY('DELETE', '/v1/devices/me') };
      await options.locator('#disconnect').click();
      await until('the request to be made', () => asked('DELETE', '/v1/devices/me') === before + 1);
      return await until('the line that says so', async () => (await options.locator('#disconnect-error').textContent()) || null);
    } finally {
      backend.fake.state.inFront = null;
    }
  };
  const seen = {
    'a page, 503': await disconnectMeets(A_PAGE(503)),
    "somebody else's JSON, 500": await disconnectMeets({ status: 500, type: 'application/json', body: JSON.stringify({ message: 'Internal Server Error', portal: 'made-up' }) }),
    'a page, 401': await disconnectMeets(A_PAGE(401)),
    'no answer': await disconnectMeets(NO_ANSWER()),
    'the core, a reason without a full stop': await disconnectMeets(THE_CORE_REFUSES(429, 'rate_limited', CORE_SAID.open[lang])),
    'the core, a reason with its full stop': await disconnectMeets(THE_CORE_REFUSES(429, 'rate_limited', CORE_SAID.closed[lang])),
  };
  await sleep(500); // whatever the page does with the last answer has been done
  const after = { view: await view(), credential: (await stored('credential')) === credential ? 'kept' : 'gone', atTheCore: await knownAtTheCore(credential) };
  console.log(`# found, "Disconnect" that did not do it: ${JSON.stringify(seen)}; afterwards ${JSON.stringify(after)}`);
  for (const what of ['a page, 503', "somebody else's JSON, 500", 'a page, 401', 'no answer']) assert.equal(seen[what], SAYS.notDisconnected[lang], what);
  const withReason = WITH.notDisconnected[lang](CORE_SAID.closed[lang]);
  assert.equal(seen['the core, a reason without a full stop'], withReason, 'the reason was closed before what follows it');
  assert.equal(seen['the core, a reason with its full stop'], withReason, 'not two full stops');
  assert.equal(withReason, { zh: '没断开：请求太多，请稍后再试。这个浏览器还接入着。', en: 'Not disconnected: Too many requests. This browser is still connected.' }[lang]);
  for (const [what, line] of Object.entries(seen)) assert.ok(!/\d/.test(line), `no status, no number at all (${what}): ${line}`);
  assert.deepEqual(after, { view: 'connected', credential: 'kept', atTheCore: 200 }, 'this browser is still connected, as the sentence says');
});

test('the options page, a code that did not come: one whole sentence without a status when the answer is not the core\'s or none came; the core\'s own reason, closed (extension#44)', T, async () => {
  await fromTheStart();
  await options.bringToFront();
  await options.locator('#disconnect').click(); // the core itself answers: disconnected
  await until('the connect view', async () => (await view()) === 'connect');
  await aCode();
  const state = () => options.locator('#code-state').textContent();
  let n = 0;
  const askingMeets = async (answer) => {
    const before = asked('POST', '/v1/device-codes');
    try {
      backend.fake.state.inFront = { ...answer, where: ONLY('POST', '/v1/device-codes') };
      /* a new name asks for a new code */
      await options.locator('#name').evaluate((el, name) => {
        el.value = name;
        el.dispatchEvent(new Event('change'));
      }, `A made-up browser ${++n}`);
      await until('the request to be made', () => asked('POST', '/v1/device-codes') === before + 1);
      await until('"get another code" to be offered', async () => !(await options.locator('#again').isHidden()));
      return { line: await state(), code: await shortCode() };
    } finally {
      backend.fake.state.inFront = null;
    }
  };
  const seen = {
    'a page, 503': await askingMeets(A_PAGE(503)),
    'a page, 403': await askingMeets(A_PAGE(403)),
    'no answer': await askingMeets(NO_ANSWER()),
    'the core, a reason without a full stop': await askingMeets(THE_CORE_REFUSES(429, 'rate_limited', CORE_SAID.open[lang])),
    'the core, a reason with its full stop': await askingMeets(THE_CORE_REFUSES(429, 'rate_limited', CORE_SAID.closed[lang])),
  };
  console.log(`# found, asking for a code that did not come: ${JSON.stringify(seen)}`);
  for (const what of ['a page, 503', 'a page, 403', 'no answer']) assert.equal(seen[what].line, SAYS.noCode[lang], what);
  const withReason = WITH.noCode[lang](CORE_SAID.closed[lang]);
  assert.equal(seen['the core, a reason without a full stop'].line, withReason, 'the reason was closed');
  assert.equal(seen['the core, a reason with its full stop'].line, withReason, 'not two full stops');
  for (const [what, found] of Object.entries(seen)) {
    assert.ok(!/\d/.test(found.line), `no status, no number at all (${what}): ${found.line}`);
    assert.equal(found.code, '', `nothing is shown as a code (${what})`);
  }
  /* the core answers again: a code comes, and the browser connects */
  await options.locator('#again').click();
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
});

/* ---------------------------------------------------------------- extension#56

   The core's reason follows the language of the account, the interface follows the browser: the two need not be the
   same. The full stop a reason gets, and whether a space follows it, are told by the reason itself and never by the
   interface. The whole sentences marked "the table" and those with an ellipsis are the user-experience review's,
   word for word (the table in extension#44 comment 7883862738, the ellipsis in extension#56 comment 7883907829);
   the others are made here by what it settled in extension#56 comment 7884364468 ("。" when the reason holds a
   Chinese character anywhere). A build has one interface, so each build walks the sentences of its own (the unit
   cases hold all of them for both, tests/unit/words.test.ts). Every reason is made up. */
const TOLD_BY_THE_REASON = {
  /* [what the core says, the whole line under "Disconnect"] */
  notDisconnected: {
    en: [
      ['请求太多，请稍后再试', 'Not disconnected: 请求太多，请稍后再试。This browser is still connected.'], // the table, row 1
      ['请求太多，请稍后再试。', 'Not disconnected: 请求太多，请稍后再试。This browser is still connected.'], // row 2
      ['还在处理……', 'Not disconnected: 还在处理……This browser is still connected.'],
      ['Still working…', 'Not disconnected: Still working… This browser is still connected.'],
      ['文件不能超过 20 MB', 'Not disconnected: 文件不能超过 20 MB。This browser is still connected.'], // a Chinese sentence that ends with an English word
      ['The title “编造的标题” is too long', 'Not disconnected: The title “编造的标题” is too long。This browser is still connected.'], // an English one that holds Chinese characters
    ],
    zh: [
      ['Too many requests.', '没断开：Too many requests. 这个浏览器还接入着。'], // the table, row 3
      ['Too many requests', '没断开：Too many requests. 这个浏览器还接入着。'],
      ['Still working...', '没断开：Still working... 这个浏览器还接入着。'],
      ['还在处理…', '没断开：还在处理…这个浏览器还接入着。'],
      ['文件不能超过 20 MB', '没断开：文件不能超过 20 MB。这个浏览器还接入着。'], // a Chinese sentence that ends with an English word: as it was before extension#56
      ['他说“不行”', '没断开：他说“不行”。这个浏览器还接入着。'], // a closing quotation mark: the full stop comes after it
    ],
  },
  /* [what the core says, the whole line where the code would be] */
  noCode: {
    en: [
      ['The core says:', 'No code: The core says.'], // the table, row 4
      ['请求太多，请稍后再试', 'No code: 请求太多，请稍后再试。'],
    ],
    zh: [
      ['The core says:', '没取到短码：The core says.'], // the table, row 4
      ['Too many requests', '没取到短码：Too many requests.'],
    ],
  },
  /* [what the core says, the whole sentence the page says] */
  notSaved: {
    en: [
      ['请求太多，请稍后再试', 'Not saved: 请求太多，请稍后再试。'],
      ['文件不能超过 20 MB', 'Not saved: 文件不能超过 20 MB。'],
      ['The title “编造的标题” is too long', 'Not saved: The title “编造的标题” is too long。'],
    ],
    zh: [
      ['Too many requests', '没存入：Too many requests.'],
      ['文件不能超过 20 MB', '没存入：文件不能超过 20 MB。'], // as it was before extension#56
      ['他说“不行。”', '没存入：他说“不行。”'], // a closing quotation mark after a full stop: nothing is added
    ],
  },
};

test('the options page, "Disconnect" refused with a reason in another language than the interface\'s, or of two scripts: the full stop and the space after the reason are told by the reason (extension#56)', T, async () => {
  await fromTheStart();
  const credential = await stored('credential');
  assert.ok(credential, 'this browser holds a credential');
  await options.bringToFront();
  const seen = [];
  for (const [reason] of TOLD_BY_THE_REASON.notDisconnected[lang]) {
    const before = asked('DELETE', '/v1/devices/me');
    try {
      backend.fake.state.inFront = { ...THE_CORE_REFUSES(429, 'rate_limited', reason), where: ONLY('DELETE', '/v1/devices/me') };
      await options.locator('#disconnect').click();
      await until('the request to be made', () => asked('DELETE', '/v1/devices/me') === before + 1);
      seen.push([reason, await until('the line that says so', async () => (await options.locator('#disconnect-error').textContent()) || null)]);
    } finally {
      backend.fake.state.inFront = null;
    }
  }
  await sleep(500); // whatever the page does with the last answer has been done
  const after = { view: await view(), credential: (await stored('credential')) === credential ? 'kept' : 'gone', atTheCore: await knownAtTheCore(credential) };
  console.log(`# found, "Disconnect" refused with reasons that tell their own full stop, interface ${lang}: ${JSON.stringify(seen)}; afterwards ${JSON.stringify(after)}`);
  assert.deepEqual(seen, TOLD_BY_THE_REASON.notDisconnected[lang]);
  assert.deepEqual(after, { view: 'connected', credential: 'kept', atTheCore: 200 }, 'this browser is still connected, as the sentence says');
});

test('the options page, a code refused with a reason that ends with a colon, and with one in another language than the interface\'s: the colon goes, and the full stop is told by the reason (extension#56)', T, async () => {
  await fromTheStart();
  await options.bringToFront();
  await options.locator('#disconnect').click(); // the core itself answers: disconnected
  await until('the connect view', async () => (await view()) === 'connect');
  await aCode();
  const seen = [];
  let n = 0;
  for (const [reason] of TOLD_BY_THE_REASON.noCode[lang]) {
    const before = asked('POST', '/v1/device-codes');
    try {
      backend.fake.state.inFront = { ...THE_CORE_REFUSES(429, 'rate_limited', reason), where: ONLY('POST', '/v1/device-codes') };
      /* a new name asks for a new code */
      await options.locator('#name').evaluate((el, name) => {
        el.value = name;
        el.dispatchEvent(new Event('change'));
      }, `Another made-up browser ${++n}`);
      await until('the request to be made', () => asked('POST', '/v1/device-codes') === before + 1);
      await until('"get another code" to be offered', async () => !(await options.locator('#again').isHidden()));
      seen.push([reason, await options.locator('#code-state').textContent()]);
    } finally {
      backend.fake.state.inFront = null;
    }
  }
  console.log(`# found, a code refused with reasons that tell their own full stop, interface ${lang}: ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, TOLD_BY_THE_REASON.noCode[lang]);
  /* the core answers again: a code comes, and the browser connects */
  await options.locator('#again').click();
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
});

test('"Not saved:" with the core\'s reason in another language than the interface\'s, or of two scripts: the full stop is told by the reason (extension#56)', T, async () => {
  await fromTheStart();
  const seen = [];
  let n = 0;
  for (const [reason] of TOLD_BY_THE_REASON.notSaved[lang]) {
    try {
      backend.fake.state.inFront = { ...THE_CORE_REFUSES(400, 'bad_request', reason), where: ONLY('POST', '/v1/items') };
      seen.push([reason, (await onAPageOfItsOwn(`${site.url}/refused-in-another-language-${++n}`, (page) => pressAndListen(page))).join(' | ')]);
    } finally {
      backend.fake.state.inFront = null;
    }
  }
  console.log(`# found, the core refuses a save with reasons that tell their own full stop, interface ${lang}: ${JSON.stringify(seen)}`);
  assert.deepEqual(seen, TOLD_BY_THE_REASON.notSaved[lang]);
  assert.deepEqual(await queue(), [], 'a refusal is final: nothing waits');
});
