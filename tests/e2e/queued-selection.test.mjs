/* extension#41: a press of the button or of the key, with text selected, that could not go out at once (the browser
   was offline, or it was not connected) and waits in the queue with the selected text in it.

   When such a save is sent later and the page had been saved before, the core answers "already saved" and adds
   nothing of the request, the selected text neither. Before, the text was then nowhere. Now it is saved as an item
   of its own, through the one place that does it for a press that is answered at once (extension#39; lib/queue.ts,
   `selectionLeft`), and:

     - when that worked, nothing is said anywhere: no sentence in any page, no mark on the button, no system
       notification. The text is in "Today". Whether the person is still on the page or not makes no difference;
     - the extension goes into no page and asks the browser about no tab while it sends what waited: nobody pressed
       anything. Every call the worker makes of chrome.scripting and of chrome.tabs is noted (`WATCH`); the press,
       which does go into the page, is seen by it, and sending what waited leaves nothing noted;
     - what is kept of the queued save is what was kept before this change: its key, the request and the time;
     - when the text was there already, nothing is said either (a queued save that is answered is silent, as before);
     - when it could not go out, the queued save stays in the queue by the queue's own rules and both go out again
       later, each under the key it had: the page under its own, the text under the page's key and ":selection";
     - when it ended without being saved (the core refused it, or the sixth 409), it ends as any queued save ends:
       a line on the options page, the "!" on the button, and what is said outside the page.

   Not sent twice: whatever happens between the two requests (no answer, a core that took the text and whose answer
   never arrived because the worker was stopped, two looks at the queue at once), the text is at the core once. And
   the two saves are two keys at the core, each with its own record and its own answer (read there, in one case).

   In a real Chromium with the unpacked test build, against the fake core on this machine. The packaged build, with a
   real press of the toolbar button and no permission but its own: tests/e2e/queued-selection-packaged.test.mjs.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). Everything saved here is
   made up; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { IN_PROGRESS, MANAGE_CREDENTIAL } from '../../dev/fake-core.mjs';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
let backend, site, context, id, options, aside, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* The settled words of extension#31, as they must come out; none of them is new. */
const LINES = { zh: { head: '有 $1 条没存进去：', seen: '知道了' }, en: { head: '$1 not saved:', seen: 'Got it' } };
/** What is kept of a save that waits, as it was before this change: nothing about the tab or the page it was
    pressed on. A save that something answered and could not take just now also has `reached`, as before. */
const KEPT = ['at', 'key', 'request'];
const KEPT_OF_THE_REQUEST = ['entry', 'kind', 'text', 'title', 'url'];
/** what the test site calls a page: its title */
const titleOf = (path) => `把定时任务做成幂等的七种写法 ${path.slice(1)}`;

/* ---------------------------------------------------------------- the browser and the worker */

/** whether this worker answers; one that is being ended may never do */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if the browser put it to sleep (from a page of the extension that is not
    the options page, so that waking it never depends on what the options page is doing). */
async function sw() {
  await aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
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
/** What the worker itself does with pages is noted: every call it makes of chrome.scripting (a function put into a
    page) and of chrome.tabs (the browser asked about a tab, a message sent to one), by name, one after the other,
    kept where a worker that starts again still finds it. The calls go through as they are. A press is seen by it
    (it reads the selection and shows its sentence in the page); so if sending what waited did any of it, it would
    be seen too. */
const WATCH = () => {
  if (globalThis.keWatch) return;
  globalThis.keWatch = true;
  let noted = Promise.resolve();
  globalThis.keNoted = () => noted; // every note asked for so far is written when this is
  const note = (what) => {
    noted = noted.then(async () => {
      const { keTouched = [] } = await chrome.storage.session.get('keTouched');
      await chrome.storage.session.set({ keTouched: [...keTouched, what] });
    });
  };
  for (const [space, api] of [['scripting', chrome.scripting], ['tabs', chrome.tabs]]) {
    for (const name of Object.keys(api)) {
      const real = api[name];
      if (typeof real !== 'function') continue;
      api[name] = (...args) => {
        note(`${space}.${name}`);
        return real.apply(api, args);
      };
    }
  }
};
const inWorker = async (fn, arg) => {
  const worker = await sw();
  await worker.evaluate(QUIET);
  await worker.evaluate(WATCH);
  return worker.evaluate(fn, arg);
};
/** Whether the worker that answers now is one that is watched. Asked without putting the watch in place, as is
    everything below: a worker that started in between, unwatched, must not be taken for one that did nothing. */
const watching = async () => (await sw()).evaluate(() => globalThis.keWatch === true);
/** every note the worker still had to write is written */
const settled = async () => (await sw()).evaluate(() => globalThis.keNoted?.());
/** what the worker did with pages since it was last forgotten (`WATCH`) */
const touched = async () => {
  await settled();
  return aside.evaluate(async () => (await chrome.storage.session.get('keTouched')).keTouched ?? []);
};
const forgetTouched = async () => {
  await settled();
  await aside.evaluate(() => chrome.storage.session.remove('keTouched'));
};
/** read from a page of the extension, so that reading never wakes the worker */
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const wouldNotify = () => aside.evaluate(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
const forgetNotified = () => aside.evaluate(() => chrome.storage.session.remove('keWouldNotify'));
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
const word = (key, sub) => aside.evaluate(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((e) => e.request.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));

/** The worker ended the way the browser ends it; whatever it was doing is gone with it. The next thing that is
    asked of it starts a new one. */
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

/* ---------------------------------------------------------------- the core */

/** everything at the core for one page: the page itself and what was saved from it */
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
const kinds = async (pageUrl) => (await atTheCore(pageUrl)).map((i) => i.kind).sort();
/** the saves this browser sent for a page, in the order they arrived: what was saved, and under which key */
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => [r.body.kind, r.headers['idempotency-key']]);
let elsewhere = 0;
/** The page is at the core already, saved from somewhere else (another device of the same person): the browser of
    these cases has never sent it. */
async function savedElsewhere(path) {
  const pageUrl = `${site.url}${path}`;
  const r = await fetch(`${backend.url}/v1/items`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, 'Content-Type': 'application/json', 'Idempotency-Key': `q41-from-elsewhere-${++elsewhere}-${Date.now()}` },
    body: JSON.stringify({ kind: 'link', url: pageUrl, title: titleOf(path) }),
  });
  assert.equal(r.status, 201, 'the page is saved, from somewhere else');
  return pageUrl;
}
/** Nothing answers a save from now on: the browser hands the extension nothing, as when it is offline. */
const noAnswer = () => {
  backend.fake.state.inFront = { status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` }, where: (method, path) => method === 'POST' && path === '/v1/items' };
};
/** Only the second save from now on is answered by this instead of the core: the first one, the page, reaches the
    core; the second is the selected text. */
function onlyTheSecondSave(answer) {
  let saves = 0;
  backend.fake.state.inFront = { ...answer, where: (method, path) => method === 'POST' && path === '/v1/items' && ++saves === 2 };
}
const answersAgain = () => {
  backend.fake.state.inFront = null;
};

/* ---------------------------------------------------------------- pages, presses and what a page says */

async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
/** the number the browser has for the tab that is in front */
const tabInFront = () => until('the tab in front', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
async function press(page, how = 'toolbar') {
  await page.bringToFront();
  const tabId = await tabInFront();
  await inWorker(([h, t]) => void globalThis.keTest[h](t), [how, tabId]);
  return tabId;
}
/** Selects the paragraph of the page after one more line was put into it that only this page has: the core takes
    a text that is saved again as a duplicate by its words, wherever it comes from, so each case selects words of
    its own. Returns the selected text as it is sent. */
async function selectOwnWords(page, only) {
  await page.evaluate((line) => {
    document.querySelector('#para').textContent += `\n${line}`;
  }, `只有这一页有的一行：${only}`);
  return (
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#para'));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return String(sel);
    })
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
/** The sentence the page shows is taken away now, so that what comes next is the only thing that speaks. It would
    leave by itself after its seconds (six, for a save that waits); no case waits for that. Its own timer finds it
    gone and does nothing. */
const silent = async (page) => {
  await page.evaluate(() => void document.getElementById('keepessence-toast')?.remove());
  assert.equal(await toast(page).count(), 0, 'the page is silent');
};
const shows = (page, text) => until(`the sentence ${JSON.stringify(text)}`, async () => (await toast(page).allTextContents())[0] === text, 20000);

/** A press with text selected that gets no answer, on a page of the test site: it waits in the queue, the page
    says so, and then says nothing more. Nothing answers a save when this returns (`noAnswer` is still in place): the
    case says when the core answers again. `pageUrl` must be at the core already when the case wants the page
    answered "already saved". */
async function pressedWithSelectionNoAnswer(page, pageUrl, only, how = 'toolbar') {
  const words = await selectOwnWords(page, only);
  noAnswer();
  const tabId = await press(page, how);
  await shows(page, say('queued_offline'));
  const waiting = await queued(pageUrl);
  assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text]), [['link', words]], 'the page waits, with the selected text in it');
  assert.deepEqual(waiting.map((e) => Object.keys(e).sort()), [KEPT], 'what is kept of it is what was kept before: nothing about the tab or the page it was pressed on');
  await silent(page);
  return { words, tabId, key: waiting[0].key };
}
/** the core answers again, and the queue is looked at */
async function goesOut() {
  answersAgain();
  await wake();
}
const emptied = (pageUrl) => until('the queue to empty', async () => (await queued(pageUrl)).length === 0, 30000);
/** What each of these pages says from now on, while `step` is done and for `tail` after it: every sentence, in the
    order they came. The listening starts before the step, so a sentence that comes at once is not missed; the step
    ends when what it started is over (the queue is empty), and what is said about that is said within a moment of
    it, so the time after it is short. */
async function during(pages, step, tail = 2000) {
  let on = true;
  const seen = pages.map(() => []);
  const listening = (async () => {
    while (on) {
      for (const [i, p] of pages.entries()) for (const text of await toast(p).allTextContents().catch(() => [])) if (!seen[i].includes(text)) seen[i].push(text);
      await sleep(80);
    }
  })();
  try {
    await step();
    await sleep(tail);
  } finally {
    on = false;
    await listening;
  }
  return seen;
}

/* ---------------------------------------------------------------- the lines of the options page */

const card = () =>
  options.evaluate(() => {
    const rows = [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      return { text: name.textContent, link: name.tagName === 'A' ? name.getAttribute('href') : null, button: li.querySelector('button')?.textContent ?? null };
    });
    return { seen: document.getElementById('not-saved').checkVisibility(), head: document.getElementById('not-saved-line').textContent, rows };
  });
const oneLine = (text, link) => ({ seen: true, head: LINES[lang].head.replace('$1', '1'), rows: [{ text, link, button: LINES[lang].seen }] });
const NO_LINES = { seen: false, head: '', rows: [] };
const cardShows = (what, wanted) => until(what, async () => JSON.stringify(await card()) === JSON.stringify(wanted), 10000).catch(async () => assert.deepEqual(await card(), wanted, what));
/** "Got it" on the one line there is: the page and the button are as they were before the case */
async function gotIt() {
  await options.locator('#not-saved-list li').first().locator('button').click();
  await cardShows('no line is left', NO_LINES);
  await until('the mark to go', async () => (await mark()) === '');
}

before(async () => {
  backend = await startBackend();
  assert.ok(backend.fake, 'the fake core');
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext41-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  lang = await word('lang');
  /* connected, as a user's browser is */
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  /* and used before: one page saved with text selected, so that the rules the core serves are with this browser
     (a press with text that cannot be held to them is not queued at all) */
  const first = await open(`${site.url}/q41-first-use`);
  await selectOwnWords(first, 'first-use');
  await press(first);
  await shows(first, say('saved'));
  await first.close();
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Every case starts from the same state, whatever the case before it did or left undone: the core answers, no
   answer is held back, nothing waits in the queue, no line is kept, nothing is noted (as a notification, or of what
   the worker did with pages), this browser is connected, and no page of the test site is open. */
beforeEach(async () => {
  backend.fake.state.inFront = null;
  backend.fake.state.holdAnswer = null;
  for (const p of context.pages()) if (p !== options && p !== aside) await p.close().catch(() => {});
  if (((await stored('queue')) ?? []).length) await inWorker(() => chrome.storage.local.set({ queue: [] }));
  if (((await stored('notSaved')) ?? []).length) await inWorker(() => chrome.storage.local.remove('notSaved'));
  await forgetNotified();
  await forgetTouched();
  if ((await view()) !== 'connected') {
    assert.equal((await backend.approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected');
  }
});

after(async () => {
  /* whatever happened: nothing stands in front of the fake core, no answer is held, the browser is closed, the site
     and the fake core are stopped, the profile is removed */
  if (backend?.fake) {
    backend.fake.state.inFront = null;
    backend.fake.state.holdAnswer = null;
  }
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  if (profile) await quietly(() => rmSync(profile, { recursive: true, force: true }));
});

for (const how of ['toolbar', 'shortcut']) {
  test(`${how}: offline, text selected, pressed; back online, the page is answered "already saved": the selected text is in Today, once, as an item of its own that comes from this page; nothing is said anywhere, with the person still on the page; the extension goes into no page (extension#41)`, T, async () => {
    const path = `/q41-offline-${how}`;
    const pageUrl = `${site.url}${path}`;
    /* this browser saved the page before, with nothing selected */
    const page = await open(pageUrl);
    await press(page, how);
    await shows(page, say('saved'));
    await silent(page);
    assert.deepEqual(await kinds(pageUrl), ['link']);
    const words = await selectOwnWords(page, `offline-${how}`);
    const sentBefore = savesOf(pageUrl).length;

    let key, tabId;
    await forgetTouched();
    await backend.stop(); // the core cannot be reached: as offline
    try {
      tabId = await press(page, how);
      await shows(page, say('queued_offline'));
      const waiting = await queued(pageUrl);
      assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text, e.request.entry]), [['link', words, how]], 'the page waits, with the selected text in it');
      assert.deepEqual(waiting.map((e) => [Object.keys(e).sort(), Object.keys(e.request).sort()]), [[KEPT, KEPT_OF_THE_REQUEST]], 'what is kept of it is what was kept before this change: nothing about the tab or the page it was pressed on');
      key = waiting[0].key;
      await silent(page);
    } finally {
      await backend.restart();
    }
    assert.deepEqual(await kinds(pageUrl), ['link'], 'nothing of it is at the core yet');
    /* the press went into the page (it read the selection and showed its sentence there), and that is seen */
    const atThePress = await touched();
    assert.ok(atThePress.includes('scripting.executeScript'), `what the worker did with the page at the press is noted: ${JSON.stringify(atThePress)}`);
    /* the person is still on the page: its tab is the one in front, at the address that was saved */
    assert.equal(await tabInFront(), tabId);
    assert.equal(page.url(), pageUrl);
    await forgetTouched();

    const [seen] = await during([page], async () => {
      await wake(); // back online
      await emptied(pageUrl);
    });
    assert.deepEqual(seen, [], 'nothing is said in the page');
    assert.deepEqual(await touched(), [], 'while it sent what waited, the worker put nothing into any page, asked the browser about no tab and sent none a message');
    assert.equal(await watching(), true, 'and the worker that did it is the one that was watched');
    console.log(`# found (${how}): the worker's calls at the press ${JSON.stringify(atThePress)}; while what waited was sent ${JSON.stringify(await touched())}; the page said ${JSON.stringify(seen)}`);

    const items = await atTheCore(pageUrl);
    assert.deepEqual(items.map((i) => i.kind).sort(), ['link', 'text'], 'one item more: a text');
    const text = items.find((i) => i.kind === 'text');
    assert.equal(text.body, words, 'the selected text, with its line breaks');
    assert.equal(text.url, pageUrl, 'it comes from this page');
    assert.equal(text.title, titleOf(path), 'under the title of the page');
    const today = await backend.call('GET', '/v1/items?state=today&limit=100');
    assert.equal(today.data.items.filter((i) => i.id === text.id).length, 1, 'in Today, once');
    /* what went out when the browser was back: the page as it was queued, under the key of the press, then the
       selected text under that key and ":selection" */
    assert.deepEqual(savesOf(pageUrl).slice(sentBefore), [['link', key], ['text', `${key}:selection`]]);
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.deepEqual(await wouldNotify(), [], 'nothing was handed to a system notification');
    assert.equal(await mark(), '', 'no mark on the button');
    assert.deepEqual(await card(), NO_LINES, 'no line on the options page');
    await page.close();
  });
}

test('unchanged: a queued page answered "already saved" that carried no selection sends nothing more; a queued page that is new is saved with its selection in it; both silently (extension#41)', T, async () => {
  /* already saved, nothing selected */
  const bareUrl = await savedElsewhere('/q41-no-selection');
  const bare = await open(bareUrl);
  noAnswer();
  await press(bare);
  await shows(bare, say('queued_offline'));
  const [waiting] = await queued(bareUrl);
  assert.deepEqual([waiting.request.kind, 'text' in waiting.request, Object.keys(waiting).sort()], ['link', false, KEPT], 'no selection: no text; kept as any save that waits');
  await silent(bare);

  /* a page the core does not have, with text selected */
  const newUrl = `${site.url}/q41-new-page`;
  const fresh = await open(newUrl);
  const { words, key } = await pressedWithSelectionNoAnswer(fresh, newUrl, 'new-page');

  const [saidBare, saidFresh] = await during([bare, fresh], async () => {
    await goesOut();
    await emptied(bareUrl);
    await emptied(newUrl);
  });
  assert.deepEqual([saidBare, saidFresh], [[], []], 'sent silently, as before');
  assert.deepEqual(await kinds(bareUrl), ['link'], 'nothing was added');
  assert.deepEqual(savesOf(bareUrl).slice(-1), [['link', waiting.key]], 'one request went out for it when the core answered again: the page, under the key of the press');
  assert.ok(savesOf(bareUrl).every(([kind]) => kind === 'link'), 'and never a text');
  assert.deepEqual((await atTheCore(newUrl)).map((i) => [i.kind, i.body]), [['link', words]], 'one item: the page, with the selected text in it');
  assert.ok(savesOf(newUrl).every(([kind, k]) => kind === 'link' && k === key), 'only the page was sent, under the key of the press');
  assert.deepEqual(await wouldNotify(), []);
  await bare.close();
  await fresh.close();
});

test('the selected text was at the core already: it is sent, the core answers that it is there, nothing is added and nothing is said (extension#41)', T, async () => {
  const firstUrl = await savedElsewhere('/q41-same-words-1');
  const first = await open(firstUrl);
  const one = await pressedWithSelectionNoAnswer(first, firstUrl, 'same-words');
  await goesOut();
  await emptied(firstUrl);
  assert.deepEqual((await atTheCore(firstUrl)).filter((i) => i.kind === 'text').map((i) => i.body), [one.words], 'the words are at the core, from the first page');
  await first.close();

  /* the same words, selected on another page that was saved before */
  const pageUrl = await savedElsewhere('/q41-same-words-2');
  const page = await open(pageUrl);
  const two = await pressedWithSelectionNoAnswer(page, pageUrl, 'same-words');
  assert.equal(two.words, one.words, 'the same words');
  const [seen] = await during([page], async () => {
    await goesOut();
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said');
  assert.deepEqual(await kinds(pageUrl), ['link'], 'nothing was added for this page');
  assert.deepEqual(savesOf(pageUrl).slice(-2), [['link', two.key], ['text', `${two.key}:selection`]], 'the text was sent, and the core answered that it was there');
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the person is gone, or is not: one look at the queue, three pages (one in front, one whose tab is open and not in front, one that was closed): nothing is said on any, every text is at the core once, and the extension goes into none of them (extension#41)', T, async () => {
  const urls = await Promise.all(['/q41-closed', '/q41-behind', '/q41-in-front'].map(savedElsewhere));
  const [closed, behind, inFront] = [await open(urls[0]), await open(urls[1]), await open(urls[2])];
  const pressed = [];
  pressed.push(await pressedWithSelectionNoAnswer(closed, urls[0], 'closed'));
  pressed.push(await pressedWithSelectionNoAnswer(behind, urls[1], 'behind'));
  pressed.push(await pressedWithSelectionNoAnswer(inFront, urls[2], 'in-front'));
  assert.equal(new Set(pressed.map((p) => p.tabId)).size, 3, 'three tabs');
  await closed.close();
  await inFront.bringToFront();
  assert.equal(await tabInFront(), pressed[2].tabId, 'the last one is in front');
  await forgetTouched();

  const [saidBehind, saidInFront] = await during([behind, inFront], async () => {
    await goesOut();
    for (const url of urls) await emptied(url);
  });
  assert.deepEqual([saidInFront, saidBehind], [[], []], 'nothing is said: not on the page in front, not on the one behind it');
  assert.deepEqual(await touched(), [], 'the worker put nothing into any page and asked the browser about no tab');
  assert.equal(await watching(), true);
  for (const [i, url] of urls.entries()) {
    const texts = (await atTheCore(url)).filter((x) => x.kind === 'text');
    assert.deepEqual(texts.map((x) => x.body), [pressed[i].words], `the text of ${url} is at the core, once`);
    assert.deepEqual(savesOf(url).slice(-2), [['link', pressed[i].key], ['text', `${pressed[i].key}:selection`]]);
  }
  assert.deepEqual(await wouldNotify(), [], 'and nothing is said anywhere else: no system notification');
  assert.equal(await mark(), '');
  await behind.close();
  await inFront.close();
});

test('not connected, text selected, pressed; then allowed: the selected text is saved once; nothing is said, on the page or anywhere else (extension#41)', T, async () => {
  const pageUrl = await savedElsewhere('/q41-not-connected');
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'not-connected');
  await options.bringToFront();
  await options.locator('#disconnect').click();
  await until('the connect view, with a code', async () => (await view()) === 'connect' && /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()));

  await press(page);
  await shows(page, await word('not_connected'));
  const waiting = await queued(pageUrl);
  assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text, Object.keys(e).sort()]), [['link', words, KEPT]]);
  await silent(page);
  await options.bringToFront(); // the press opened this page: connecting happens here

  const [seen] = await during([page], async () => {
    assert.equal((await backend.approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected');
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said on the page');
  assert.deepEqual((await atTheCore(pageUrl)).filter((i) => i.kind === 'text').map((i) => i.body), [words], 'the text is at the core, once');
  assert.deepEqual(savesOf(pageUrl).slice(-2), [['link', waiting[0].key], ['text', `${waiting[0].key}:selection`]]);
  assert.deepEqual(await wouldNotify(), [], 'no system notification');
  assert.equal(await mark(), '');
  await page.close();
});

test('the selected text could not be taken just now (503): the page stays in the queue as it was, nothing is said; the next look sends both again under the same two keys; one item, and nothing is said then either (extension#41)', T, async () => {
  const pageUrl = await savedElsewhere('/q41-503');
  const page = await open(pageUrl);
  const { words, key } = await pressedWithSelectionNoAnswer(page, pageUrl, '503');
  const sentBefore = savesOf(pageUrl).length;

  onlyTheSecondSave({ status: 503, body: 'made-up: busy' });
  await wake();
  await until('the text to have been sent', () => savesOf(pageUrl).slice(sentBefore).some(([kind]) => kind === 'text'));
  assert.deepEqual(await sentences(page, 1500), [], 'nothing is said while it waits');
  const waiting = await queued(pageUrl);
  assert.deepEqual(waiting.map((e) => [e.key, e.request.kind, e.request.text, e.reached]), [[key, 'link', words, true]], 'the page is still what waits, under its key, with the text; something answered and could not take it');
  assert.deepEqual(waiting.map((e) => Object.keys(e).sort()), [[...KEPT, 'reached'].sort()], 'kept as any save that something answered and could not take');
  assert.deepEqual(await kinds(pageUrl), ['link'], 'the text is not at the core');
  assert.deepEqual(await wouldNotify(), []);

  const [seen] = await during([page], async () => {
    await goesOut();
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said');
  assert.deepEqual((await atTheCore(pageUrl)).filter((i) => i.kind === 'text').map((i) => i.body), [words], 'one item');
  const sent = savesOf(pageUrl).slice(sentBefore);
  assert.ok(sent.filter(([kind]) => kind === 'text').length >= 2, 'the text went out more than once');
  assert.ok(sent.every(([kind, k]) => k === (kind === 'link' ? key : `${key}:selection`)), `every request under the same two keys: ${JSON.stringify(sent)}`);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the core took the selected text, and the worker was stopped before the answer came: a new worker sends both again under the same keys; one item, not two, not none; nothing is said (extension#41)', T, async () => {
  const pageUrl = await savedElsewhere('/q41-worker-stopped');
  const page = await open(pageUrl);
  const { words, key } = await pressedWithSelectionNoAnswer(page, pageUrl, 'worker-stopped');
  const sentBefore = savesOf(pageUrl).length;

  /* the core writes the text and keeps its answer back */
  let release = () => {};
  backend.fake.state.holdAnswer = (request) => (request.kind === 'text' && request.url === pageUrl ? new Promise((ok) => (release = ok)) : undefined);
  try {
    await goesOut();
    await until('the text to be at the core', async () => (await kinds(pageUrl)).includes('text'));
    assert.deepEqual((await queued(pageUrl)).map((e) => e.key), [key], 'this browser has no answer yet: the page still waits');
    await stopWorker(); // between the answer about the page and the answer about the text
  } finally {
    backend.fake.state.holdAnswer = null;
    release(); // the answer goes nowhere: the worker that asked is gone
  }
  assert.deepEqual((await queued(pageUrl)).map((e) => e.key), [key], 'what is stored is as it was: the page waits');

  await page.bringToFront();
  const [seen] = await during([page], async () => {
    await wake(); // a new worker; it looks at the queue when it starts, and when it is told the browser is online
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said');
  assert.deepEqual((await atTheCore(pageUrl)).filter((i) => i.kind === 'text').map((i) => i.body), [words], 'one item, not two, not none');
  const sent = savesOf(pageUrl).slice(sentBefore);
  assert.equal(sent.filter(([kind]) => kind === 'text').length, 2, 'the text went out twice');
  assert.ok(sent.every(([kind, k]) => k === (kind === 'link' ? key : `${key}:selection`)), `every request under the same two keys: ${JSON.stringify(sent)}`);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

test('the queue is looked at again and again while the answer about the selected text is still out: the text goes out once, and is at the core once (extension#41)', T, async () => {
  const pageUrl = await savedElsewhere('/q41-two-looks');
  const page = await open(pageUrl);
  const { words, key } = await pressedWithSelectionNoAnswer(page, pageUrl, 'two-looks');
  const sentBefore = savesOf(pageUrl).length;

  let release = () => {};
  backend.fake.state.holdAnswer = (request) => (request.kind === 'text' && request.url === pageUrl ? new Promise((ok) => (release = ok)) : undefined);
  const [seen] = await during([page], async () => {
    try {
      await goesOut();
      await until('the text to be at the core', async () => (await kinds(pageUrl)).includes('text'));
      await wake();
      await wake();
      await aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-flush' }).catch(() => {})); // what the options page asks when it has just connected
      await sleep(1200);
      assert.equal(savesOf(pageUrl).slice(sentBefore).filter(([kind]) => kind === 'text').length, 1, 'no second request while the first is out');
    } finally {
      backend.fake.state.holdAnswer = null;
      release();
    }
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said');
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore), [['link', key], ['text', `${key}:selection`]], 'one request each');
  assert.deepEqual((await atTheCore(pageUrl)).filter((i) => i.kind === 'text').map((i) => i.body), [words]);
  assert.deepEqual(await wouldNotify(), []);
  await page.close();
});

/* The two points cto asked to be pinned (the ticket, comment 8098057332): (a) the same page with the same selected
   text sent again several times: the key does not change, and one item is saved; (b) the selection's save and the
   page's save are each told apart on their own, and neither stands in the other's way.
   Read at the fake core itself: what it keeps under each Idempotency-Key. As a real core, the fake one also takes
   a text that is saved again as a duplicate by its words, so "one item" alone would not tell a key that stays from
   a key that changes; what it keeps does: one record under the page's key and one under the text's, each with its
   own answer, and no third. */
test('the same press sent four times (a 503 for the page; a 503 for the text; then the text taken and its answer lost with the worker; then answered): the page goes out under its key and the text under its own every time; the core keeps two records, one for each key, each with its own answer, and no third; one text (extension#41)', T, async () => {
  const pageUrl = await savedElsewhere('/q41-two-keys');
  const page = await open(pageUrl);
  const { words, key } = await pressedWithSelectionNoAnswer(page, pageUrl, 'two-keys');
  const sentBefore = savesOf(pageUrl).length;
  const sent = () => savesOf(pageUrl).slice(sentBefore);
  const textsSent = () => sent().filter(([kind]) => kind === 'text').length;
  /* what the core keeps that it did not keep before this press: the key, and the answer kept under it */
  const keptBefore = new Set(backend.fake.state.idempotency.keys());
  const kept = () => [...backend.fake.state.idempotency].filter(([k]) => !keptBefore.has(k)).map(([k, answer]) => [k.split(' ').at(-1), answer.status, answer.body.status, answer.body.item_id]);
  const [thePage] = await atTheCore(pageUrl);
  const ofThePage = [key, 200, 'duplicate', thePage.id];

  /* 0: the page itself gets a 503 from what stands in front of the core. The text is not sent, and nothing of the
        save counts as done: the page waits as it was, with the text in it */
  backend.fake.state.inFront = { status: 503, body: 'made-up: busy', where: (method, path) => method === 'POST' && path === '/v1/items' };
  await wake();
  await until('the page to have been sent', () => sent().length >= 1);
  await until('the page to wait, as one that something answered', async () => (await queued(pageUrl))[0]?.reached === true);
  assert.deepEqual(sent(), [['link', key]], 'the text is not sent before the page was answered');
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.key, e.request.kind, e.request.text]), [[key, 'link', words]], 'the page waits as it was, with the selected text in it');
  assert.deepEqual(kept(), [], 'nothing reached the core');

  /* 1: the page is answered "already saved"; the text gets a 503 */
  onlyTheSecondSave({ status: 503, body: 'made-up: busy' });
  await wake();
  await until('the text to have been sent', () => textsSent() === 1);
  await until('the look at the queue to be over', async () => (await kinds(pageUrl)).length === 1 && kept().length === 1 && (await queued(pageUrl)).length === 1);
  await sleep(300);
  assert.deepEqual(kept(), [ofThePage], 'the page\'s key has its record; the text never reached the core');
  assert.deepEqual(await kinds(pageUrl), ['link']);
  assert.deepEqual((await queued(pageUrl)).map((e) => [e.key, e.request.text]), [[key, words]], 'the page still waits, with the text');

  /* 2: the page is answered from its record; that does not keep the text from being sent and taken. The core
        writes the text and keeps its answer back, and the worker is stopped */
  let release = () => {};
  backend.fake.state.holdAnswer = (request) => (request.kind === 'text' && request.url === pageUrl ? new Promise((ok) => (release = ok)) : undefined);
  try {
    await goesOut();
    await until('the text to be at the core', async () => (await kinds(pageUrl)).includes('text'));
    await stopWorker();
  } finally {
    backend.fake.state.holdAnswer = null;
    release(); // the answer goes nowhere
  }
  const theText = (await atTheCore(pageUrl)).find((i) => i.kind === 'text');
  const ofTheText = [`${key}:selection`, 201, 'saved', theText.id];
  assert.notEqual(theText.id, thePage.id);
  assert.deepEqual(kept(), [ofThePage, ofTheText], 'two keys, two records, two answers: the page\'s names the page\'s item, the text\'s names the text\'s');
  assert.deepEqual((await queued(pageUrl)).map((e) => e.key), [key], 'this browser has no answer about the text: the page still waits');

  /* 3: a new worker sends both again; each is answered from its own record */
  await page.bringToFront();
  const [seen] = await during([page], async () => {
    await wake();
    await emptied(pageUrl);
  });
  assert.deepEqual(seen, [], 'nothing is said');
  assert.ok(textsSent() >= 3 && sent().length >= 7, `the page went out four times and the text three: ${JSON.stringify(sent())}`);
  assert.ok(sent().every(([kind, k]) => k === (kind === 'link' ? key : `${key}:selection`)), `every request under the same two keys: ${JSON.stringify(sent())}`);
  assert.deepEqual(kept(), [ofThePage, ofTheText], 'the same two records, as they were: no third key reached the core, and neither answer changed');
  assert.deepEqual((await atTheCore(pageUrl)).map((i) => [i.kind, i.id]).sort(), [['link', thePage.id], ['text', theText.id]].sort(), 'one text, the one that was taken the first time');
  assert.equal(theText.body, words);
  assert.deepEqual(await wouldNotify(), []);
  assert.equal(await mark(), '');
  assert.deepEqual(await card(), NO_LINES);
  await page.close();
});

test('the core refuses the selected text: the queued save ended without being saved, as any does: a line on the options page with the page\'s title and its address, the "!" on the button, and it is said outside the page; nothing waits (extension#41)', T, async () => {
  const path = '/q41-refused';
  const pageUrl = await savedElsewhere(path);
  const page = await open(pageUrl);
  const { words } = await pressedWithSelectionNoAnswer(page, pageUrl, 'refused');
  await forgetNotified();
  const reason = lang === 'zh' ? '这段字存不了（编造的原因）。' : 'This text cannot be saved (a made-up reason).';

  onlyTheSecondSave({ status: 400, type: 'application/json', body: JSON.stringify({ error: { code: 'bad_request', message: reason } }) });
  try {
    await wake();
    await emptied(pageUrl);
    await cardShows('the line of the save that ended', oneLine(titleOf(path), pageUrl));
  } finally {
    answersAgain();
  }
  assert.equal(await mark(), '!', 'the mark that stays');
  assert.deepEqual(await wouldNotify(), [say('failed').replace('{reason}', reason)], 'said where a queued save that ended is said: outside the page');
  assert.deepEqual(await sentences(page, 1500), [], 'not in the page');
  assert.deepEqual(await kinds(pageUrl), ['link'], 'the text is not at the core');
  const kept = (await stored('notSaved')) ?? [];
  assert.equal(kept.length, 1);
  assert.ok(!JSON.stringify(kept).includes(words.split('\n').pop()), 'nothing of the selected text is kept in the line');
  await gotIt();
  await page.close();
});

test('the selected text is answered 409 for the sixth time: the queued save is given up, as any is: its line, the "!", and the sentence that names the page, outside the page (extension#41)', T, async () => {
  const path = '/q41-given-up';
  const pageUrl = await savedElsewhere(path);
  const page = await open(pageUrl);
  const words = await selectOwnWords(page, 'given-up');
  noAnswer();
  await press(page);
  await shows(page, say('queued_offline'));
  /* as after five 409s, the last of them two minutes ago: no case waits ten minutes */
  const waiting = await queued(pageUrl);
  assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text]), [['link', words]]);
  await inWorker(async (url) => {
    const { queue = [] } = await chrome.storage.local.get('queue');
    await chrome.storage.local.set({ queue: queue.map((e) => (e.request.url === url ? { ...e, busy: { times: 5, until: Date.now() - 1 }, reached: true } : e)) });
  }, pageUrl);
  await silent(page);
  assert.deepEqual((await queued(pageUrl)).map((e) => e.busy?.times), [5], 'the queue is as the case left it');
  await forgetNotified();

  onlyTheSecondSave({ status: 409, type: 'application/json', body: JSON.stringify({ error: { code: 'conflict', message: IN_PROGRESS[lang] } }) });
  try {
    await wake();
    await emptied(pageUrl);
    await cardShows('the line of the save that was given up', oneLine(titleOf(path), pageUrl));
  } finally {
    answersAgain();
  }
  assert.equal(await mark(), '!');
  assert.deepEqual(await wouldNotify(), [await word('gave_up_busy', titleOf(path))], 'the sentence of a save that was given up, with the name of the page');
  assert.deepEqual(await sentences(page, 1500), [], 'not in the page');
  assert.deepEqual(await kinds(pageUrl), ['link'], 'the text is not at the core');
  await gotIt();
  await page.close();
});

/* The address a save waits with, is sent again with and reaches the core with has no `user:password@` part
   (extension#81: the queue is read without it). The selected text's own save is made from the page that waited,
   when that page is answered "already saved"; it is not made where a press becomes a save. This case reads that it
   has no part either, for a page that a version before that change left in the queue with the part. Made-up words:
   nobody's name and nobody's password; nothing asks example.com for anything, the address is text. */
test('a page that an older version queued with a `user:password@` part in its address, and with selected text: sent again, the page is answered "already saved" and the selected text goes out by itself with the address without the part, under the key the page waited with and ":selection", the second time too after a 503; what waits in between is without the part; one text at the core, and nothing is said (extension#41)', T, async () => {
  const rest = '/q41-queued-by-an-older-version?step=2&from=made-up#part-3';
  const came = `https://someone:made-up-word@example.com${rest}`;
  const without = `https://example.com${rest}`;
  const PART = /someone|made-up-word/;
  const title = titleOf('/q41-queued-by-an-older-version');
  const words = '旧版本排进去的那一页上选中的一段编造的字。\n只有这一条用例有的一行：an-older-version';
  const key = 'made-up-41-queued-by-an-older-version';
  /** as a version before extension#81 stored it: the address as it came */
  const old = { key, request: { kind: 'link', url: came, title, text: words, entry: 'toolbar' }, at: Date.now() - 600000 };

  /* The page is at the core already, saved from somewhere else: under the address without the part, and also under
     the address as it came (as a version that sent the part would have left it). So the page is answered "already
     saved" whichever of the two this browser sends, and the selected text's own save is always made: this case can
     then tell what address THAT one carries, also when the part is not taken out at all. */
  for (const [n, url] of [without, came].entries()) {
    const r = await fetch(`${backend.url}/v1/items`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, 'Content-Type': 'application/json', 'Idempotency-Key': `q41-older-version-from-elsewhere-${n}-${Date.now()}` },
      body: JSON.stringify({ kind: 'link', url, title }),
    });
    assert.equal(r.status, 201, 'the page is saved, from somewhere else');
  }
  const from = backend.fake.state.requests.length;
  /** the saves this browser sent since: what, under which key, with which address */
  const sent = () => backend.fake.state.requests.slice(from).filter((r) => r.method === 'POST' && r.path === '/v1/items').map((r) => [r.body.kind, r.headers['idempotency-key'], r.body.url]);
  const waits = async () => (await stored('queue')) ?? [];
  const asItShould = ([kind, k, url]) => url === without && k === (kind === 'link' ? key : `${key}:selection`);

  /* the first time the selected text is answered 503 */
  onlyTheSecondSave({ status: 503, body: 'made-up: busy' });
  const asStored = await inWorker(async (queue) => {
    await chrome.storage.local.set({ queue });
    return (await chrome.storage.local.get('queue')).queue;
  }, [old]);
  assert.deepEqual(asStored, [old], 'the page waits as the older version left it: with the part in its address');
  await wake();
  await until('the text to have been sent', () => sent().some(([kind]) => kind === 'text'));
  await until('the page to wait as one that something answered', async () => (await waits())[0]?.reached === true);
  assert.deepEqual(sent().slice(0, 2), [['link', key, without], ['text', `${key}:selection`, without]], 'the page and then the text, both without the part; the text under the page\'s key and ":selection"');
  assert.deepEqual(await waits(), [{ ...old, request: { ...old.request, url: without }, reached: true }], 'what waits on is the page without the part; its key, title, text and time are what they were');
  assert.deepEqual((await backend.items()).filter((i) => i.kind === 'text' && i.body === words), [], 'the text is not at the core yet');

  /* the core answers again */
  await goesOut();
  await until('the queue to be empty', async () => (await waits()).length === 0, 30000);
  await sleep(2000);
  const all = sent();
  assert.ok(all.filter(([kind]) => kind === 'text').length >= 2, 'the text went out more than once');
  assert.ok(all.every(asItShould), `every request without the part, under the same two keys: ${JSON.stringify(all)}`);
  assert.ok(!PART.test(JSON.stringify(backend.fake.state.requests.slice(from).map((r) => [r.path, r.body ?? null]))), 'nothing this browser sent has the part, in any field');
  assert.deepEqual((await backend.items()).filter((i) => i.kind === 'text' && i.body === words).map((i) => i.url), [without], 'one text at the core, from the address without the part');
  const records = [...backend.fake.state.idempotency.keys()].filter((k) => k.includes(key)).map((k) => k.slice(k.indexOf(key))).sort();
  assert.deepEqual(records, [key, `${key}:selection`], 'the core keeps two records: the key the page waited with, and that key and ":selection"');

  assert.deepEqual(await wouldNotify(), [], 'nothing was handed to a system notification');
  assert.equal(await mark(), '', 'no mark');
  assert.deepEqual(await card(), NO_LINES, 'no line');
  assert.deepEqual(await touched(), [], 'the worker put nothing into any page and asked the browser about no tab');
  assert.equal(await watching(), true);
});
