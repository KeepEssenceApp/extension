/* extension#31. A queued save that ended without being saved keeps a line on the options page until "Got it" is
   pressed on it, and the button in the toolbar keeps the mark "!" as long as a line is left.

   Before, such a save was said only where a page cannot show it: the mark "!" on the button, which left after five
   seconds, and a system notification. A person who was not at the computer, or has notifications switched off, never
   learnt that something was not saved.

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  given up at the sixth 409: the line (the page's title, a link that opens the page in a new tab, the button),
        the head that counts the lines, the mark past its old five seconds; "Got it" takes the line and the mark away
     2  several, of both endings (given up; refused by the core when sent again), in the order they ended: a save
        without a title shows its address (extension#73: up to its "?"; before, the whole of it), a title without an
        address is not a link, a save with neither has the
        settled words of extension#69 and is not a link (before, it left no line); "Got it" takes away its own
        line only, and the mark stays until the last one is gone
     3  a tab's own mark (a page that cannot be scripted) still shows for its five seconds and still goes: to nothing
        when no line is left, to the button's "!" when one is
     4  the lines and the mark outlive a disconnect, a revocation that the browser finds out, and a new connection,
        as the queue does
     5  changing the address drops the lines together with the queue, and the mark goes with them
     6  the line of a queue that is sent by itself, with 1 and with several (the English wording of extension#31)
     7  the worker started again, and the browser started again with the same profile: the mark is back as long as a
        line is left, and the line is on the page
     8  a save that ended with neither a title nor an address, by itself (extension#69): a line with the settled
        words, not a link and nothing that opens a tab; its "!" stays past its five seconds as that of every other
        line; "Got it" takes both away. Before (extension#31, the user-experience review's comment 8086175669: a
        "!" that stays must have a line to show for it) it had no line and its "!" left after its five seconds.
     9  the line of such a save: opening the options page alone (loaded again; a second one) leaves the line and
        the mark; the worker started again puts the mark back; only "Got it" takes them away (extension#69)

   extension#71 (the user-experience review after extension#31 was merged): the sentence that counts the lines is
   the card's heading, one small line under it says what to do next, and a line that is cut has the browser's own
   tooltip, which says the whole of what the line shows.

    10  the heading: the same sentence, with the size and the weight of the heading of the card that connects
        (compared with that element, not with a number), and the list is still named by it; the small line: the
        settled sentence byte for byte, looking as a small line that was there before; no line: no card, both empty
    11  which sentence the small line says: the one about opening a title only while a line is a link, the shorter
        one while none is; it changes both ways on the page as it stands
    12  the tooltip: on a line that is cut, the line's own text whole (the title of a line that shows a title, not
        its address; the address of a line that shows its address, as far as the line shows it: extension#73, up to
        its "?"); none on a line that fits; the buttons are given to assistive technology as before
    13  the tooltip follows the window: wide, narrow, wide, narrow; and one pixel at a time across the place where
        each line starts to fit (found at run time), a line has it exactly when its text is wider than its box

   extension#73: a line without a title shows its address only up to the "?", and its link goes to the whole
   address as before. Cases 2 and 12 had such a line whose address was long in its query string; it is long in its
   path now, with a query string after it, so that the line is still one that is cut, and each case has one more
   line whose address is long only in its query string. What is kept of an address, how long a line stays and where
   the lines that have been there seven days are taken out: tests/e2e/not-saved-kept.test.mjs.

   The words are the user-experience review's (extension#31 comment 7877061454; the English line of 6: extension#13
   comment 7865428585; the line of a save with neither: extension#31 comment 8086175669, the same in the body of
   extension#69; the small line of 10 and 11: extension#31 comment 8088205041 and, the shorter one, the comment
   8092098991 on extension PR #76, both the same in the body of extension#71), put here by program from those
   comments.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). Made-up titles and
   addresses only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFakeCore } from '../../dev/fake-core.mjs';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
/* The settled words, by the language of the build; "$1" is where the number goes. */
const WORDS = {
  zh: { head: '有 $1 条没存进去：', seen: '知道了' },
  en: { head: '$1 not saved:', seen: 'Got it' },
};
const QUEUED_BY_ITSELF = { zh: '有 $1 条排着队，会自动存入。', en: '$1 queued, to be saved automatically.' };
/** extension#69: what the line of a save with neither a title nor an address says */
const UNTITLED = { zh: '一条没有标题的内容', en: 'An item with no title' };
/** extension#71: the small line under the head. While a line is a link (it has an address to go to) it says to open
    a title and save again; while none is, only what the button is for. */
const NEXT = {
  link: { zh: '点开标题回到那一页，再存一次。存好了，或者不要了，点「知道了」。', en: 'Open a title to go back to that page and save it again. Once it’s saved, or you no longer want it, press Got it.' },
  nolink: { zh: '重新存过了，或者不要了，点「知道了」。', en: 'Once you’ve saved it again, or you no longer want it, press Got it.' },
};
/** how long a mark that says one sentence stays (src/background.ts, MARK_MS); before extension#31 the "!" of a save
    that was given up left after it too */
const MARK_MS = 5000;
let backend, site, context, id, options, lang, profile;
/** every other core a case started, until it is stopped: the file's own tidy-up stops what a case left behind */
const others = new Set();
/** one step of tidying up, by itself: a step that fails, or is not done after eight seconds, does not keep the next
    from being done (the timer that counts them does not keep the process alive) */
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the browser and the core */

/** the service worker that answers, woken if the browser put it to sleep */
async function sw() {
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await w.evaluate(() => true).catch(() => false)) return w;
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
const inWorker = async (fn, arg) => {
  const worker = await sw();
  await worker.evaluate(QUIET);
  return worker.evaluate(fn, arg);
};
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);
const stored = (key) => inWorker(async (k) => (await chrome.storage.local.get(k))[k], key);
const view = () => options.locator('#connection').getAttribute('data-view');
const code = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const itemsWith = async (pred) => (await backend.items()).filter(pred);

async function tabIdOf(page) {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
}
const pressOn = (tabId, as) => inWorker(([t, a]) => void globalThis.keTest.toolbar(t, a), [tabId, as]);

async function start() {
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)), 4000).catch(() => null);
  if (!options) {
    options = await context.newPage();
    await options.goto(`chrome-extension://${id}/options.html`);
  }
  await options.waitForLoadState();
}

async function connect() {
  if ((await view()) === 'connected') return;
  await until('the connect view', async () => (await view()) === 'connect');
  const fresh = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()) ? code() : null));
  assert.equal((await backend.approve(fresh)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
}

/* ---------------------------------------------------------------- the mark, the lines, and saves that end */

/** The mark on the button, for the whole button or as one tab shows it. Read from the options page (an extension's
    page may ask too), so that reading it never wakes the worker. */
const mark = (tabId) => options.evaluate((t) => chrome.action.getBadgeText(t == null ? {} : { tabId: t }), tabId ?? null);

/** reads `what()` about every 50 ms for `ms`: [ms since `start`, value] each time the value changed */
async function watch(what, ms, start = Date.now()) {
  const changes = [];
  let last;
  while (Date.now() - start < ms) {
    const v = await what();
    if (v !== last) changes.push([Date.now() - start, v]);
    last = v;
    await sleep(50);
  }
  return changes;
}
const valuesOf = (changes) => changes.map(([, v]) => v);

/** the card of the lines as the page shows it */
const card = () =>
  options.evaluate(() => {
    const box = document.getElementById('not-saved');
    const rows = [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      return { text: name.textContent, link: name.tagName === 'A' ? name.getAttribute('href') : null, button: li.querySelector('button')?.textContent ?? null };
    });
    return { seen: box.checkVisibility(), head: document.getElementById('not-saved-line').textContent, rows };
  });
const head = (n) => WORDS[lang].head.replace('$1', String(n));
const row = (text, link) => ({ text, link, button: WORDS[lang].seen });
const lines = (...rows) => ({ seen: true, head: head(rows.length), rows });
const NO_LINES = { seen: false, head: '', rows: [] };
const shows = (what, wanted) => until(what, async () => JSON.stringify(await card()) === JSON.stringify(wanted), 10000).catch(async () => assert.deepEqual(await card(), wanted, what));
const gotIt = (n) => options.locator('#not-saved-list li').nth(n).locator('button').click();

/** extension#69. What the browser's own accessibility tree has for the button of each line, read through the
    debugging protocol: its role, what it is called, and what it is described by. This is what assistive technology
    is given. */
async function readOut(page = options) {
  const cdp = await context.newCDPSession(page);
  try {
    const { result } = await cdp.send('Runtime.evaluate', { expression: "[...document.querySelectorAll('#not-saved-list li button')]" });
    const { result: own } = await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const out = [];
    for (const p of own.filter((x) => /^\d+$/.test(x.name)).sort((a, b) => Number(a.name) - Number(b.name))) {
      const { node } = await cdp.send('DOM.describeNode', { objectId: p.value.objectId });
      const button = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId && !n.ignored);
      out.push(button ? { role: button.role?.value ?? null, name: button.name?.value ?? null, description: button.description?.value ?? null } : null);
    }
    return out;
  } finally {
    await cdp.detach().catch(() => {});
  }
}
/** how the name of each line is made, and what its button points to: nothing here is read from the words */
const made = (page = options) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      const by = document.getElementById(li.querySelector('button').getAttribute('aria-describedby'));
      return { tag: name.tagName, href: name.getAttribute('href'), target: name.getAttribute('target'), role: name.getAttribute('role'), tabindex: name.getAttribute('tabindex'), describedByItsOwnLine: by === name, parts: li.children.length };
    }),
  );

/* ---------------------------------------------------------------- extension#71: the heading, the small line, the tooltip */

/** the small line under the head, as the page shows it */
const next = (page = options) =>
  page.evaluate(() => {
    const p = document.getElementById('not-saved-next');
    return { text: p.textContent, seen: p.checkVisibility() };
  });
const says = (what, text) => until(what, async () => (await next()).text === text, 10000).catch(async () => assert.equal((await next()).text, text, what));

/** how an element looks, as the browser worked it out: what makes a heading a heading and a small line a small line */
const LOOK = ['fontSize', 'fontWeight', 'fontStyle', 'fontFamily', 'lineHeight', 'letterSpacing', 'color', 'textTransform', 'textDecorationLine', 'textAlign', 'marginTop', 'marginBottom', 'display'];
const look = (selector, page = options) =>
  page.evaluate(
    ([s, props]) => {
      const worked = getComputedStyle(document.querySelector(s));
      return Object.fromEntries(props.map((p) => [p, worked[p]]));
    },
    [selector, LOOK],
  );

/** Of every line: what it shows, the tooltip it has (null: none), and whether its text is wider than the box it has in
    the line. The last is found with nothing the page's own script uses: a copy of the name is laid out by itself,
    where nothing cuts it, and its width is compared with the width of the name's box, both as the browser has them,
    fractions of a pixel included. `whole` is what the browser's whole-pixel widths would say (docs/pitfalls.md: they
    miss a text that is wider than its box by less than a pixel). */
const fitting = (page = options) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      const copy = name.cloneNode(true);
      copy.removeAttribute('id');
      copy.removeAttribute('title');
      copy.style.cssText = 'position:absolute;visibility:hidden;flex:none;width:max-content;min-width:0;overflow:visible;text-overflow:clip;white-space:nowrap;left:0;top:0';
      li.append(copy);
      const alone = copy.getBoundingClientRect().width;
      copy.remove();
      return { text: name.textContent, tip: name.getAttribute('title'), wider: alone > name.getBoundingClientRect().width, whole: name.scrollWidth > name.clientWidth };
    }),
  );
const tipsOf = async (page = options) => (await fitting(page)).map((l) => l.tip);

/** what the browser's accessibility tree has for the elements a selector finds (as `readOut` reads the buttons) */
async function given(selector, page = options) {
  const cdp = await context.newCDPSession(page);
  try {
    const { result } = await cdp.send('Runtime.evaluate', { expression: `[...document.querySelectorAll(${JSON.stringify(selector)})]` });
    const { result: own } = await cdp.send('Runtime.getProperties', { objectId: result.objectId, ownProperties: true });
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const out = [];
    for (const p of own.filter((x) => /^\d+$/.test(x.name)).sort((a, b) => Number(a.name) - Number(b.name))) {
      const { node } = await cdp.send('DOM.describeNode', { objectId: p.value.objectId });
      const found = nodes.find((n) => n.backendDOMNodeId === node.backendNodeId && !n.ignored);
      out.push(found ? { role: found.role?.value ?? null, name: found.name?.value ?? null, description: found.description?.value ?? null } : null);
    }
    return out;
  } finally {
    await cdp.detach().catch(() => {});
  }
}
/** every line cleared with its button, the first one each time, until the card is gone */
async function allCleared() {
  for (let left = (await card()).rows.length; left > 0; left--) {
    await gotIt(0);
    await until('one line fewer', async () => (await card()).rows.length === left - 1, 10000);
  }
  await shows('the card gone', NO_LINES);
}

/** a made-up save as it waits in the queue; the keys are this file's own */
const madeUp = (name, request, more = {}) => ({ key: `made-up-31-${name}`, request, at: Date.now() - 600000, ...more });
const waits = { busy: { times: 1, until: Date.now() + 600000 }, reached: true }; // answered 409 once: not sent again for its two minutes
/** these saves are put in the queue, and the queue is looked at until none of them is left in it */
async function goOut(entries) {
  await inWorker((queue) => chrome.storage.local.set({ queue }), entries);
  await until(
    'the queue to be empty',
    async () => {
      await wake();
      return ((await stored('queue')) ?? []).length === 0;
    },
    30000,
  );
}
/** The save is given up: the ten minutes are not waited out; it is put where four more 409s, two minutes apart,
    leave it (as tests/e2e/extension.test.mjs does), and the next answer is the sixth 409. */
async function givenUp(entry) {
  backend.fake.state.stillWorking = true;
  try {
    await goOut([{ ...entry, busy: { times: 5, until: Date.now() - 1 }, reached: true }]);
  } finally {
    backend.fake.state.stillWorking = false;
  }
}
/** an asset the core has never heard of: it refuses a save that names it (404 `not_found`, its own answer) */
const REFUSED = { asset_id: 'as_made_up_31' };

/** every case starts from the same place: connected, nothing waiting, no line, no mark */
async function fromTheStart() {
  backend.fake.state.stillWorking = false;
  backend.fake.state.inFront = null;
  await until(
    'nothing to wait and no line',
    async () => {
      await inWorker(() => chrome.storage.local.remove(['queue', 'notSaved']));
      await sleep(400); // a look at the queue that was under way may have written it back
      return ((await stored('queue')) ?? []).length === 0 && ((await stored('notSaved')) ?? []).length === 0;
    },
    20000,
  );
  await connect();
  await until('no mark', async () => (await mark()) === '', 8000);
  await shows('no card', NO_LINES);
  await inWorker(() => chrome.storage.session.remove('keWouldNotify'));
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext31-'));
  await start();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, a second
   core a case may have left, the site, the core, the profile. A core or a browser that is left behind keeps this
   file's process from ending, and then a red case does not end the run. */
after(async () => {
  if (backend?.fake) backend.fake.state.stillWorking = false;
  await quietly(() => context?.close());
  for (const other of others) await quietly(() => other.stop());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('a queued save that is given up at the sixth 409 keeps a line on the options page: its title, a link to its page, "Got it"; the "!" on the button stays past its old five seconds; "Got it" takes the line and the mark away (extension#31)', T, async () => {
  await fromTheStart();
  const pageUrl = `${site.url}/held-31`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  const title = await page.title();
  assert.ok(title && [...title].length <= 30, `a title a notification shows whole: ${title}`);
  let key;
  try {
    /* pressed as a user presses it; the core still works on it */
    backend.fake.state.stillWorking = true;
    await pressOn(await tabIdOf(page));
    const kept = await until('the save to wait', async () => ((await stored('queue')) ?? [])[0]);
    key = kept.key;
    assert.equal(kept.request.url, pageUrl);
    assert.deepEqual([await mark(), await card()], ['', NO_LINES], 'while it waits: no mark, no line');

    const started = Date.now();
    const watched = MARK_MS + 2500;
    const whole = watch(() => mark(), watched, started); // read from before it is given up until well past the five seconds
    await until(
      'the save to be given up',
      async () => {
        await inWorker(async (k) => {
          const { queue = [] } = await chrome.storage.local.get('queue');
          const e = queue.find((q) => q.key === k);
          if (!e || (e.busy?.times === 5 && e.busy.until <= Date.now())) return;
          e.busy = { times: 5, until: Date.now() };
          await chrome.storage.local.set({ queue });
        }, key);
        await wake();
        return ((await stored('queue')) ?? []).every((q) => q.key !== key);
      },
      30000,
    );
    /* the mark: there from now on, and still there well after the five seconds it had before */
    const seen = await whole;
    const on = seen.find(([, v]) => v === '!')?.[0];
    const kept31 = await stored('notSaved');
    const notified = await wouldNotify();
    const shown = await card();
    console.log(`# found, a queued save given up, interface ${lang}: the mark on the button ${JSON.stringify(seen)}, read until ${watched - on} ms after it came; the page ${JSON.stringify(shown)}; kept ${JSON.stringify(kept31.map((l) => Object.keys(l).sort()))}; handed to a notification ${JSON.stringify(notified)}`);
    assert.deepEqual(valuesOf(seen), ['', '!'], 'the mark came and did not go');
    assert.ok(watched - on > MARK_MS + 1000, `read for more than a second past the five seconds it had before: ${watched - on} ms`);
    /* the line */
    assert.deepEqual(shown, lines(row(title, pageUrl)));
    assert.equal(shown.head, await word('opt_not_saved', '1'));
    assert.equal(shown.rows[0].button, await word('opt_not_saved_seen'));
    /* what is kept of it: what it is called and where it was pressed; nothing of what was to be saved */
    assert.deepEqual(kept31.map((l) => [l.key, l.title, l.url, Object.keys(l).sort().join()]), [[key, title, pageUrl, 'at,key,title,url']]);
    assert.ok(Date.now() - kept31[0].at < 60000);
    /* said as before, too: the notification with this extension's own sentence, once */
    assert.deepEqual(notified, [await word('gave_up_busy', title)]);
    assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 0, 'nothing was saved');
  } finally {
    backend.fake.state.stillWorking = false;
    await page.close();
  }

  /* the title is a link: pressing it goes back to that page, in a new tab */
  await options.bringToFront();
  const link = options.locator('#not-saved-list li a');
  assert.deepEqual([await link.getAttribute('target'), await link.getAttribute('rel')], ['_blank', 'noopener noreferrer']);
  const [opened] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await opened.waitForLoadState();
  assert.equal(opened.url(), pageUrl);
  await opened.close();
  assert.deepEqual(await card(), lines(row(title, pageUrl)), 'going there leaves the line');
  assert.equal(await mark(), '!', 'and the mark');

  /* "Got it": the line goes, the card with it, and the mark */
  await options.bringToFront();
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
  assert.deepEqual((await stored('notSaved')) ?? [], []);
});

/* ---------------------------------------------------------------- 2 */

test('several saves that ended, of both endings, each on its line in the order they ended: without a title the address, up to its "?" (extension#73; before, the whole address), a title without an address is not a link, a save with neither has the settled words and is not a link either; "Got it" takes its own line away and the "!" stays until the last line is cleared (extension#31; the line of the save with neither: extension#69, before it left none)', T, async () => {
  await fromTheStart();
  /* extension#73: a line without a title shows its address up to the "?". The address is long in its path, so that
     the line is still cut where it does not fit, and a query string and a part after "#" follow, which the line does
     not show; the link goes to the whole address. Before, the address was long in its query string
     (`…/a-link?xxx…`) and the line showed the whole of it. */
  const longShown = `https://made-up.invalid/31/a-link/${'x'.repeat(400)}`;
  const long = `${longShown}?made=up&${'q'.repeat(40)}#part-3`;
  const first = madeUp('first', { kind: 'link', url: 'https://made-up.invalid/31/first', title: '编造的第一页', entry: 'toolbar' });
  /* refused by the core when they are sent again: a link saved from the right-click menu (it never has a title); a
     selection from a page that is not a web page (a title, no address); a selection that has neither */
  const link = madeUp('a-link', { kind: 'link', url: long, entry: 'context-menu', ...REFUSED });
  const file = madeUp('a-file', { kind: 'text', text: '编造的一段字，三十一', title: '编造的文件页', entry: 'context-menu', ...REFUSED });
  const bare = madeUp('neither', { kind: 'text', text: '编造的另一段字，三十一', entry: 'context-menu', ...REFUSED });

  await givenUp(first);
  await shows('the first line', lines(row('编造的第一页', 'https://made-up.invalid/31/first')));
  await goOut([link, file, bare]);
  /* extension#69: the save with neither has a line too, the fourth (it ended last), with the catalogue's words and
     no link. Before, there were three lines. */
  const untitled = row(UNTITLED[lang], null);
  const four = lines(row('编造的第一页', 'https://made-up.invalid/31/first'), row(longShown, long), row('编造的文件页', null), untitled);
  await shows('four lines, in the order the saves ended', four);
  const kept = await stored('notSaved');
  const notified = await until('all four to be said', async () => ((await wouldNotify()).length >= 4 ? wouldNotify() : null));
  /* the long address: one line, cut where it does not fit, the button whole and inside the card */
  const fit = await options.evaluate(() => {
    const box = document.getElementById('not-saved').getBoundingClientRect();
    return [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      const button = li.querySelector('button').getBoundingClientRect();
      return { cut: name.scrollWidth > name.clientWidth, oneLine: li.getBoundingClientRect().height <= button.height + 2, inside: button.right <= box.right && button.left >= box.left && button.width > 20 };
    });
  });
  console.log(`# found, four saves that ended (one given up, three refused), interface ${lang}: the page ${JSON.stringify({ ...(await card()), rows: (await card()).rows.map((r) => ({ ...r, text: r.text.slice(0, 60), link: r.link?.slice(0, 60) ?? null })) })}; kept keys ${JSON.stringify(kept.map((l) => l.key))}; how they fit ${JSON.stringify(fit)}; handed to notifications ${notified.length}; the mark ${JSON.stringify(await mark())}`);
  assert.deepEqual(kept.map((l) => l.key), [first.key, link.key, file.key, bare.key], 'the one with neither a title nor an address has a line too, the last: it ended last');
  assert.deepEqual(kept.map((l) => Object.keys(l).sort().join()), ['at,key,title,url', 'at,key,url', 'at,key,title', 'at,key'], 'no text and no picture is kept; of the one with neither, its key and when it ended');
  assert.equal(notified.length, 4, 'each of the four was said as before');
  assert.equal(notified[0], await word('gave_up_busy', '编造的第一页'));
  assert.deepEqual(fit, [{ cut: false, oneLine: true, inside: true }, { cut: true, oneLine: true, inside: true }, { cut: false, oneLine: true, inside: true }, { cut: false, oneLine: true, inside: true }]);
  /* extension#69: the head counts the four, and the fourth line says the words, both as the catalogue has them */
  assert.equal((await card()).head, await word('opt_not_saved', '4'));
  assert.equal((await card()).rows[3].text, await word('opt_not_saved_untitled'));
  assert.equal(await mark(), '!');
  assert.equal((await backend.items()).filter((i) => (i.url ?? '').startsWith('https://made-up.invalid/31/')).length, 0, 'none of them was saved');

  /* each button is described by what its line is called, and the list is named by its head: no words are added */
  const described = await options.evaluate(() => [...document.querySelectorAll('#not-saved-list li')].map((li) => document.getElementById(li.querySelector('button').getAttribute('aria-describedby')) === li.firstElementChild));
  assert.deepEqual([described, await options.locator('#not-saved-list').getAttribute('aria-labelledby')], [[true, true, true, true], 'not-saved-line']);
  /* extension#71: nothing in the card is given a label of its own, as before. Of a tooltip there is exactly one: on
     the line that is cut (the long address), and it says that line's own text; the three lines that fit have none.
     Before extension#71 nothing in the card had a tooltip at all.
     extension#73: that line's own text is the address up to the "?", so that is what the tooltip says: nothing of
     the query string and nothing of what follows "#". Before, it was the whole address. */
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved [aria-label]').length), 0);
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved [title]').length), 1);
  assert.deepEqual(await tipsOf(), [null, longShown, null, null]);
  assert.equal((await card()).rows[1].text, longShown, 'the tooltip of the line that is cut is the text of that line');
  assert.ok(!/[?#]/.test(longShown) && long.startsWith(`${longShown}?`), 'which ends before the "?"');
  assert.equal((await card()).rows[1].link, long, 'and the link goes to the whole address');
  /* extension#69: the line of the save with neither is made as the line with a title and no address is made (a span,
     nothing to press), and its button is given to assistive technology the same way: called by its word, described
     by the text of its own line */
  const how = await made();
  assert.deepEqual(how.map((h) => h.tag), ['A', 'A', 'SPAN', 'SPAN']);
  assert.deepEqual(how[3], how[2], 'made as the other line that is not a link');
  assert.deepEqual(how[3], { tag: 'SPAN', href: null, target: null, role: null, tabindex: null, describedByItsOwnLine: true, parts: 2 });
  const told = await readOut();
  console.log(`# found, the buttons of the four lines as the browser gives them to assistive technology, interface ${lang}: ${JSON.stringify(told.map((b) => b && { ...b, description: b.description?.slice(0, 60) ?? null }))}`);
  assert.deepEqual(told, ['编造的第一页', longShown, '编造的文件页', UNTITLED[lang]].map((description) => ({ role: 'button', name: WORDS[lang].seen, description })));

  /* extension#73, seen from the address this case had before: long only in its query string. Its line shows the
     short part before the "?", so it fits: it is not cut and has no tooltip, and its link goes to the whole
     address. Before, this was the line that showed the whole address and was cut. It is a fifth line, and it is
     cleared here, so that what follows finds the four lines it found before. */
  const queryOnlyShown = 'https://made-up.invalid/31/a-link';
  const queryOnly = `${queryOnlyShown}?${'x'.repeat(400)}`;
  const fifth = madeUp('a-link-long-in-its-query-only', { kind: 'link', url: queryOnly, entry: 'context-menu', ...REFUSED });
  await goOut([fifth]);
  await shows('five lines', lines(...four.rows, row(queryOnlyShown, queryOnly)));
  const last = (await fitting())[4];
  console.log(`# found, a line without a title whose address is long only in its query string, interface ${lang}: ${JSON.stringify({ text: last.text, tooltip: last.tip, widerThanItsBox: last.wider, linkLength: (await card()).rows[4].link.length, keptLength: (await stored('notSaved'))[4].url.length })}`);
  assert.deepEqual([last.text, last.tip, last.wider], [queryOnlyShown, null, false], 'shown short, not cut, no tooltip');
  assert.equal((await card()).rows[4].link, queryOnly, 'the link goes to the whole address');
  assert.equal((await stored('notSaved'))[4].url, queryOnly, 'which is what is kept');
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved [title]').length), 1, 'still the one tooltip of the line that is cut');
  await gotIt(4);
  await shows('four lines again', four);

  /* "Got it" on the second line, from the keyboard: that line goes, the others stay where they were, the head counts
     three, and the keyboard is on the button of the line that took its place */
  await options.bringToFront();
  await options.locator('#not-saved-list li').nth(1).locator('button').focus();
  await options.keyboard.press('Enter');
  await shows('three lines', lines(row('编造的第一页', 'https://made-up.invalid/31/first'), row('编造的文件页', null), untitled));
  assert.equal((await card()).head, await word('opt_not_saved', '3'));
  assert.equal(await options.evaluate(() => [...document.querySelectorAll('#not-saved-list button')].indexOf(document.activeElement)), 1, 'the keyboard stays in the list');
  await sleep(600);
  assert.equal(await mark(), '!', 'lines are left: the mark stays');
  await gotIt(0);
  await shows('two lines', lines(row('编造的文件页', null), untitled));
  await sleep(600);
  assert.equal(await mark(), '!', 'two lines are left: the mark stays');
  await gotIt(0);
  /* extension#69: the one line left is the one of the save with neither, and the mark is there as long as it is */
  await shows('one line, of the save with neither', lines(untitled));
  await sleep(600);
  assert.equal(await mark(), '!', 'one line is left: the mark stays');
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone with the last line', async () => (await mark()) === '', 5000);
  assert.deepEqual((await stored('notSaved')) ?? [], []);
});

/* ---------------------------------------------------------------- 3 */

test('a tab\'s own mark, on a page that cannot be scripted: it shows for its five seconds and goes, as before; with no line left the tab then shows nothing, with a line left the button\'s "!" is back on it (extension#31)', T, async () => {
  await fromTheStart();
  /* a host the build may not touch, as the web store is for a packaged build */
  const closed = async (path, wanted) => {
    const url = `${site.closedUrl}/${path}`;
    const page = await context.newPage();
    await page.goto(url);
    const tabId = await tabIdOf(page);
    const before = [await mark(tabId), await mark()];
    const started = Date.now();
    const ofTheTab = watch(() => mark(tabId), MARK_MS + 2200, started);
    const whole = watch(() => mark(), MARK_MS + 2200, started);
    await pressOn(tabId, { url, title: '编造的关着的一页' });
    const [t, w] = await Promise.all([ofTheTab, whole]);
    await page.close();
    const on = t.find(([, v]) => v === '✓')?.[0];
    const off = t.find(([ms, v]) => on !== undefined && ms > on && v !== '✓')?.[0];
    console.log(`# found, a page that cannot be scripted, ${wanted.what}, interface ${lang}: before ${JSON.stringify(before)}; the tab's mark ${JSON.stringify(t)} ("✓" stayed ${off - on} ms); the whole button's meanwhile ${JSON.stringify(w)}`);
    assert.deepEqual(before, [wanted.rest, wanted.rest]);
    assert.deepEqual(valuesOf(t), [wanted.rest, '✓', wanted.rest], 'its own mark came, and after its time the tab shows what the button shows');
    assert.ok(off - on > MARK_MS - 1000 && off - on < MARK_MS + 1500, `the tab's own mark stayed its five seconds: ${off - on} ms`);
    assert.deepEqual(valuesOf(w), [wanted.rest], 'the whole button\'s mark was not touched');
    assert.equal((await itemsWith((i) => i.url === url)).length, 1, 'the page was saved');
  };
  await closed('closed-31-a', { what: 'no line left', rest: '' });

  await givenUp(madeUp('beside-a-tab', { kind: 'link', url: 'https://made-up.invalid/31/beside-a-tab', title: '编造的一页', entry: 'toolbar' }));
  await shows('one line', lines(row('编造的一页', 'https://made-up.invalid/31/beside-a-tab')));
  await until('the mark', async () => (await mark()) === '!');
  await closed('closed-31-b', { what: 'one line left', rest: '!' });

  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
});

/* ---------------------------------------------------------------- 4 */

test('the lines and the "!" outlive a disconnect, a revocation that the browser finds out, and a new connection, as the queue does (extension#31)', T, async () => {
  await fromTheStart();
  await givenUp(madeUp('kept-over', { kind: 'link', url: 'https://made-up.invalid/31/kept-over', title: '编造的留下的一页', entry: 'toolbar' }));
  const one = lines(row('编造的留下的一页', 'https://made-up.invalid/31/kept-over'));
  await shows('one line', one);
  await until('the mark', async () => (await mark()) === '!');
  const found = {};
  const now = async () => [await view(), JSON.stringify(await card()) === JSON.stringify(one), await mark()];

  /* "Disconnect" */
  await options.bringToFront();
  await options.locator('#disconnect').click();
  await until('the connect view', async () => (await view()) === 'connect', 30000);
  await sleep(500);
  found.disconnected = await now();
  /* connected again, with a new code */
  await connect();
  await sleep(500);
  found.connected_again = await now();
  /* revoked at the core, and the browser finds out when it sends what waits (the save stays in the queue, as before) */
  const credential = await stored('credential');
  backend.fake.state.devices.delete(credential);
  const waiting = madeUp('waits-over', { kind: 'link', url: 'https://made-up.invalid/31/waits-over', title: '编造的排着队的一页', entry: 'toolbar' });
  await inWorker((queue) => chrome.storage.local.set({ queue }), [waiting]);
  await wake();
  await until('the connect view', async () => (await view()) === 'connect', 30000);
  await sleep(500);
  found.revoked = await now();
  found.queue_when_revoked = ((await stored('queue')) ?? []).map((q) => q.key);
  /* and connected once more: what waited goes out under the new connection, the line is still there */
  await connect();
  await until('the queue to go out', async () => ((await stored('queue')) ?? []).length === 0, 30000);
  await sleep(500);
  found.connected_once_more = await now();
  console.log(`# found, a line over a disconnect, a new connection, a revocation found out and one more connection, interface ${lang}: [view, the same line, the mark] ${JSON.stringify(found)}`);
  assert.deepEqual(found, {
    disconnected: ['connect', true, '!'],
    connected_again: ['connected', true, '!'],
    revoked: ['connect', true, '!'],
    queue_when_revoked: [waiting.key],
    connected_once_more: ['connected', true, '!'],
  });
  assert.equal((await itemsWith((i) => i.url === 'https://made-up.invalid/31/waits-over')).length, 1, 'the queue was kept over the revocation and sent under the new connection, as before');

  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
});

/* ---------------------------------------------------------------- 5 */

test('changing the KeepEssence address drops the lines together with the queue, and the "!" goes with them (extension#31)', T, async () => {
  await fromTheStart();
  /* another KeepEssence on this machine; the test build may reach 127.0.0.1 on any port, so the browser does not ask */
  const other = createFakeCore();
  others.add(other);
  const otherUrl = await other.start(0);
  try {
    await givenUp(madeUp('at-the-old-address', { kind: 'link', url: 'https://made-up.invalid/31/at-the-old-address', title: '编造的旧地址上的一页', entry: 'toolbar' }));
    const waiting = madeUp('waits-at-the-old-address', { kind: 'link', url: 'https://made-up.invalid/31/waits-at-the-old-address', title: '编造的排着队的一页', entry: 'toolbar' }, waits);
    await inWorker((queue) => chrome.storage.local.set({ queue }), [waiting]);
    await shows('one line', lines(row('编造的旧地址上的一页', 'https://made-up.invalid/31/at-the-old-address')));
    await until('the mark', async () => (await mark()) === '!');
    const before = { queue: ((await stored('queue')) ?? []).length, lines: ((await stored('notSaved')) ?? []).length, mark: await mark() };

    await options.bringToFront();
    await options.locator('#advanced').evaluate((el) => (el.open = true));
    await options.locator('#server').fill(otherUrl);
    await options.locator('#server-save').click();
    await until('the address to be changed', async () => (await stored('server')) === otherUrl, 30000);
    await shows('the card gone', NO_LINES);
    await until('the mark gone', async () => (await mark()) === '', 5000);
    const after = { queue: ((await stored('queue')) ?? []).length, lines: ((await stored('notSaved')) ?? []).length, mark: await mark(), error: await options.locator('#server-error').isHidden() };
    console.log(`# found, the address changed with one line and one save waiting, interface ${lang}: before ${JSON.stringify(before)}; after ${JSON.stringify(after)}`);
    assert.deepEqual(before, { queue: 1, lines: 1, mark: '!' });
    assert.deepEqual(after, { queue: 0, lines: 0, mark: '', error: true });
    assert.equal((await backend.items()).filter((i) => (i.url ?? '').includes('at-the-old-address')).length, 0);
  } finally {
    /* back to the address the test build knows, for the cases after this one. The other core is stopped whatever
       happened before: a listening core that is left behind keeps this file's process from ending. */
    try {
      await options.locator('#advanced').evaluate((el) => (el.open = true));
      await options.locator('#server').fill(backend.url, { timeout: 5000 });
      await options.locator('#server-save').click({ timeout: 5000 });
      await until('the address to be the first again', async () => (await stored('server')) === backend.url, 30000).catch(() => {});
      await options.locator('#advanced').evaluate((el) => (el.open = false));
    } finally {
      await quietly(() => other.stop());
      others.delete(other);
    }
  }
});

/* ---------------------------------------------------------------- 6 */

test('the line of a queue that is sent by itself: the settled sentence with 1 and with several (extension#31: the English one no longer says "they" of one item; the Chinese one is what it was)', T, async () => {
  await fromTheStart();
  const queued = (n) => Array.from({ length: n }, (_, i) => madeUp(`queued-${i}`, { kind: 'link', url: `https://made-up.invalid/31/queued-${i}`, title: `编造的排着队的一页 ${i}`, entry: 'toolbar' }, waits));
  const line = options.locator('#queued-line');
  const found = {};
  try {
    for (const n of [1, 3]) {
      await inWorker((queue) => chrome.storage.local.set({ queue }), queued(n));
      found[n] = await until(`the line with ${n}`, async () => ((await line.isVisible()) && (await line.textContent()) === QUEUED_BY_ITSELF[lang].replace('$1', String(n)) ? line.textContent() : null), 10000).catch(() => line.textContent());
      assert.equal(found[n], QUEUED_BY_ITSELF[lang].replace('$1', String(n)));
      assert.equal(found[n], await word('opt_queued_busy', String(n)));
    }
    console.log(`# found, a queue that is sent by itself, interface ${lang}: ${JSON.stringify(found)}`);
    if (lang === 'en') assert.ok(!/they/i.test(`${found[1]} ${found[3]}`) && found[1] === '1 queued, to be saved automatically.' && found[3] === '3 queued, to be saved automatically.');
    assert.deepEqual(await card(), NO_LINES, 'a save that waits has no line: it was not given up');
    assert.equal(await mark(), '');
  } finally {
    await until(
      'nothing to wait',
      async () => {
        await inWorker(() => chrome.storage.local.remove('queue'));
        await sleep(400);
        return ((await stored('queue')) ?? []).length === 0;
      },
      20000,
    );
  }
  assert.equal((await backend.items()).filter((i) => (i.url ?? '').includes('/31/queued-')).length, 0, 'none of the made-up saves was sent');
});

/* ---------------------------------------------------------------- 7 */

test('the worker started again, and the browser started again with the same profile: the "!" is back as long as a line is left, and the line is on the page (extension#31)', T, async () => {
  await fromTheStart();
  await givenUp(madeUp('over-a-restart', { kind: 'link', url: 'https://made-up.invalid/31/over-a-restart', title: '编造的重启后还在的一页', entry: 'toolbar' }));
  const one = lines(row('编造的重启后还在的一页', 'https://made-up.invalid/31/over-a-restart'));
  await shows('one line', one);
  await until('the mark', async () => (await mark()) === '!');
  assert.equal(((await stored('queue')) ?? []).length, 0, 'nothing waits: a worker that starts again has nothing to say');
  const found = {};

  /* the worker: stopped the way the browser stops it, and woken by the next thing that happens. The mark is taken off
     by hand first (a browser that starts again has none), so that only the waking worker can have put it back. */
  await inWorker(() => void (globalThis.keBefore = true));
  found.set_off_by_hand = await options.evaluate(() => chrome.action.setBadgeText({ text: '' }).then(() => chrome.action.getBadgeText({})));
  const cdp = await context.newCDPSession(options);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
  found.stopped = await cdp.send('Target.closeTarget', { targetId: target.targetId }).then((r) => r.success !== false, (e) => `refused: ${e.message}`);
  await cdp.detach().catch(() => {});
  await sleep(500);
  found.a_new_worker = await until('a worker that does not know the first', () => inWorker(() => globalThis.keBefore !== true), 15000).catch(() => false);
  found.mark_with_the_worker_back = await until('the mark', async () => ((await mark()) === '!' ? '!' : null), 5000).catch(() => mark());
  found.line_with_the_worker_back = JSON.stringify(await card()) === JSON.stringify(one);

  /* the browser: closed, and started again with the same profile, as the repository's cases start it */
  await context.close();
  await start();
  await until('a view', async () => (await view()) !== 'loading');
  found.mark_after_the_browser_started_again = await until('the mark', async () => ((await mark()) === '!' ? '!' : null), 8000).catch(() => mark());
  found.line_after_the_browser_started_again = await shows('the line', one).then(() => true, () => false);
  console.log(`# found, a line over a worker and a browser that start again, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found, {
    set_off_by_hand: '',
    stopped: true,
    a_new_worker: true,
    mark_with_the_worker_back: '!',
    line_with_the_worker_back: true,
    mark_after_the_browser_started_again: '!',
    line_after_the_browser_started_again: true,
  });

  await options.bringToFront();
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
  assert.deepEqual((await stored('notSaved')) ?? [], []);
});

/* ---------------------------------------------------------------- 8 */

test('a save that ended with neither a title nor an address keeps a line too: the settled words, not a link, and nothing that opens a tab; its "!" stays past its five seconds, as that of every other line; "Got it" takes the line and the mark away (extension#69; before, extension#31: no line, and the "!" left after its five seconds)', T, async () => {
  await fromTheStart();
  const bare = madeUp('neither-by-itself', { kind: 'text', text: '编造的又一段字，三十一', entry: 'context-menu', ...REFUSED });
  const items = (await backend.items()).length;
  const started = Date.now();
  const watched = MARK_MS + 3500;
  const whole = watch(() => mark(), watched, started); // read from before it ends until well past the five seconds
  await goOut([bare]);
  const seen = await whole;
  const on = seen.find(([, v]) => v === '!')?.[0];
  const notified = await wouldNotify();
  const shown = await card();
  const kept = (await stored('notSaved')) ?? [];
  const how = await made();
  const told = await readOut();
  console.log(`# found, a save that ended with neither a title nor an address, interface ${lang}: the mark on the button ${JSON.stringify(seen)}, read until ${watched - on} ms after it came; the page ${JSON.stringify(shown)}; kept ${JSON.stringify(kept.map((l) => Object.keys(l).sort()))}; how the line is made ${JSON.stringify(how)}; its button as given to assistive technology ${JSON.stringify(told)}; handed to notifications ${notified.length}`);
  /* the mark: there from now on, and still there well after the five seconds it had before */
  assert.deepEqual(valuesOf(seen), ['', '!'], 'the mark came and did not go');
  assert.ok(watched - on > MARK_MS + 1000, `read for more than a second past the five seconds it had before: ${watched - on} ms`);
  /* the line: the settled words, as the catalogue has them, under a head that counts one */
  assert.deepEqual(shown, lines(row(UNTITLED[lang], null)), 'one line: the words, and no link');
  assert.equal(shown.rows[0].text, await word('opt_not_saved_untitled'));
  assert.equal(shown.head, await word('opt_not_saved', '1'));
  assert.equal(shown.rows[0].button, await word('opt_not_saved_seen'));
  /* what is kept of it: its key and when it ended. Nothing else: there is no title and no address to keep, and
     nothing of what was to be saved is kept */
  assert.deepEqual(kept.map((l) => [l.key, Object.keys(l).sort().join()]), [[bare.key, 'at,key']]);
  assert.ok(Date.now() - kept[0].at < 60000);
  assert.equal(notified.length, 1, 'said as before');
  assert.equal((await backend.items()).length, items, 'it was not saved');

  /* not a link: a span with the button beside it; no anchor and nothing with an address or a link's role anywhere
     in the card; the words cannot be reached with the keyboard */
  assert.deepEqual(how, [{ tag: 'SPAN', href: null, target: null, role: null, tabindex: null, describedByItsOwnLine: true, parts: 2 }]);
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved a, #not-saved [href], #not-saved [role="link"], #not-saved [tabindex]').length), 0);
  /* pressing the words opens no tab and goes nowhere, and leaves the line and the mark */
  await options.bringToFront();
  const before = [context.pages().length, options.url()];
  let opened = 0;
  const counts = () => void opened++;
  context.on('page', counts);
  try {
    await options.locator('#not-saved-list li > :first-child').click();
    await sleep(800);
  } finally {
    context.off('page', counts);
  }
  assert.deepEqual([opened, context.pages().length, options.url()], [0, ...before], 'pressing the words opens nothing');
  assert.deepEqual(await card(), lines(row(UNTITLED[lang], null)), 'and leaves the line');
  assert.equal(await mark(), '!', 'and the mark');
  /* its button, as the browser gives it to assistive technology: called by its word, described by the line's words
     (as case 2 finds it for a line that has a title and no address) */
  assert.deepEqual(told, [{ role: 'button', name: WORDS[lang].seen, description: UNTITLED[lang] }]);

  /* "Got it": the line goes, the card with it, and the mark */
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
  assert.deepEqual((await stored('notSaved')) ?? [], []);
});

/* ---------------------------------------------------------------- 9 */

test('the line of a save with neither a title nor an address: opening the options page alone leaves the line and the "!" (this page loaded again, and a second options page); the worker started again puts the "!" back, and the line is on the page; only "Got it" takes them away (extension#69)', T, async () => {
  await fromTheStart();
  await goOut([madeUp('neither-and-the-page', { kind: 'text', text: '编造的再一段字，六十九', entry: 'context-menu', ...REFUSED })]);
  const one = lines(row(UNTITLED[lang], null));
  await shows('one line', one);
  await until('the mark', async () => (await mark()) === '!');
  assert.equal(((await stored('queue')) ?? []).length, 0, 'nothing waits: a worker that starts again has nothing to say');
  const found = {};
  const cardOf = (page) =>
    page.evaluate(() => ({
      seen: document.getElementById('not-saved').checkVisibility(),
      head: document.getElementById('not-saved-line').textContent,
      rows: [...document.querySelectorAll('#not-saved-list li')].map((li) => ({ text: li.firstElementChild.textContent, link: li.firstElementChild.tagName === 'A' ? li.firstElementChild.getAttribute('href') : null, button: li.querySelector('button')?.textContent ?? null })),
    }));

  /* the options page opened: this one loaded again, then a second one beside it. Each is given the time a mark that
     says one sentence has, and a little more. */
  await options.reload();
  await options.waitForLoadState();
  await until('a view', async () => (await view()) !== 'loading');
  found.line_on_the_page_loaded_again = await shows('the line', one).then(() => true, () => false);
  const second = await context.newPage();
  try {
    await second.goto(`chrome-extension://${id}/options.html`);
    await second.waitForLoadState();
    found.line_on_a_second_options_page = await until('the line on the second page', async () => JSON.stringify(await cardOf(second)) === JSON.stringify(one), 8000).then(() => true, () => false);
    const opened = Date.now();
    const meanwhile = await watch(() => mark(), MARK_MS + 1200, opened);
    found.mark_while_the_pages_were_open = valuesOf(meanwhile);
    found.line_after_that = JSON.stringify(await cardOf(second)) === JSON.stringify(one) && JSON.stringify(await card()) === JSON.stringify(one);
  } finally {
    await second.close().catch(() => {});
  }
  await options.bringToFront();
  found.kept_after_that = ((await stored('notSaved')) ?? []).map((l) => Object.keys(l).sort().join());

  /* the worker: stopped the way the browser stops it, and woken by the next thing that happens (as case 7 does). The
     mark is taken off by hand first, so that only the waking worker can have put it back. */
  await inWorker(() => void (globalThis.keBefore = true));
  found.set_off_by_hand = await options.evaluate(() => chrome.action.setBadgeText({ text: '' }).then(() => chrome.action.getBadgeText({})));
  const cdp = await context.newCDPSession(options);
  const { targetInfos } = await cdp.send('Target.getTargets');
  const target = targetInfos.find((t) => t.type === 'service_worker' && t.url.includes(id));
  found.stopped = await cdp.send('Target.closeTarget', { targetId: target.targetId }).then((r) => r.success !== false, (e) => `refused: ${e.message}`);
  await cdp.detach().catch(() => {});
  await sleep(500);
  found.a_new_worker = await until('a worker that does not know the first', () => inWorker(() => globalThis.keBefore !== true), 15000).catch(() => false);
  found.mark_with_the_worker_back = await until('the mark', async () => ((await mark()) === '!' ? '!' : null), 5000).catch(() => mark());
  found.line_with_the_worker_back = JSON.stringify(await card()) === JSON.stringify(one);
  console.log(`# found, the line of a save with neither a title nor an address over opened options pages and a worker that starts again, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found, {
    line_on_the_page_loaded_again: true,
    line_on_a_second_options_page: true,
    mark_while_the_pages_were_open: ['!'],
    line_after_that: true,
    kept_after_that: ['at,key'],
    set_off_by_hand: '',
    stopped: true,
    a_new_worker: true,
    mark_with_the_worker_back: '!',
    line_with_the_worker_back: true,
  });

  /* only "Got it" takes them away */
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await until('the mark gone', async () => (await mark()) === '', 5000);
  assert.deepEqual((await stored('notSaved')) ?? [], []);
});

/* ---------------------------------------------------------------- 10 */

test('the sentence that counts the lines is the card\'s heading, with the size and the weight of the heading of the card that connects (compared with that element); under it one small line says what to do next, word for word, looking as the small line of the card that connects does; with no line the card is not there and both are empty (extension#71)', T, async () => {
  await fromTheStart();
  /* no line: the card is not there, and neither the heading nor the small line has a word */
  const empty = async () => ({ card: await card(), next: await next(), heading: await options.locator('#not-saved-line').evaluate((h) => ({ tag: h.tagName, seen: h.checkVisibility() })) });
  const NOTHING = { card: NO_LINES, next: { text: '', seen: false }, heading: { tag: 'H2', seen: false } };
  assert.deepEqual(await empty(), NOTHING);

  /* two saves that the core refuses: a page with a title and an address, and a selection with a title only */
  await goOut([
    madeUp('71-a-page', { kind: 'link', url: 'https://made-up.invalid/71/a-page', title: '编造的一页，七十一', entry: 'toolbar', ...REFUSED }),
    madeUp('71-a-file', { kind: 'text', text: '编造的一段字，七十一', title: '编造的文件页，七十一', entry: 'context-menu', ...REFUSED }),
  ]);
  await shows('two lines', lines(row('编造的一页，七十一', 'https://made-up.invalid/71/a-page'), row('编造的文件页，七十一', null)));
  await says('the small line', NEXT.link[lang]);

  const heading = await options.evaluate(() => {
    const [h, small, list] = ['not-saved-line', 'not-saved-next', 'not-saved-list'].map((id) => document.getElementById(id));
    const box = (el) => el.getBoundingClientRect();
    return {
      tag: h.tagName,
      text: h.textContent,
      seen: h.checkVisibility(),
      inTheCard: [...document.getElementById('not-saved').children].map((el) => `${el.tagName}#${el.id}`),
      oneUnderTheOther: box(h).height > 0 && box(small).height > 0 && box(h).bottom <= box(small).top && box(small).bottom <= box(list).top,
      thatOfTheCardThatConnects: document.querySelector('#connection > h2').tagName,
    };
  });
  const [mine, connects, aLine] = [await look('#not-saved-line'), await look('#connection > h2'), await look('#not-saved-list li > :first-child')];
  const small = await options.evaluate(() => {
    const p = document.getElementById('not-saved-next');
    return { tag: p.tagName, class: p.className, text: p.textContent, seen: p.checkVisibility(), elementsInIt: p.childElementCount };
  });
  const [smallLooks, aSmallLine] = [await look('#not-saved-next'), await look('#view-connected > p.hint')];
  const told = { heading: await given('#not-saved-line'), list: await given('#not-saved-list') };
  console.log(`# found, the heading and the small line of the card, interface ${lang}: the heading ${JSON.stringify(heading)}; it looks ${JSON.stringify(mine)}; the heading of the card that connects looks ${JSON.stringify(connects)}; a line of the list looks ${JSON.stringify(aLine)}; the small line ${JSON.stringify(small)} (${Buffer.byteLength(small.text)} bytes) looks ${JSON.stringify(smallLooks)}; the small line of the card that connects looks ${JSON.stringify(aSmallLine)}; as given to assistive technology ${JSON.stringify(told)}`);

  /* the heading: the same sentence as before, in an element of the kind the other card's heading is, looking as it does */
  assert.deepEqual(heading, { tag: 'H2', text: head(2), seen: true, inTheCard: ['H2#not-saved-line', 'P#not-saved-next', 'UL#not-saved-list'], oneUnderTheOther: true, thatOfTheCardThatConnects: 'H2' });
  assert.equal(heading.text, await word('opt_not_saved', '2'), 'the words are what they were, the colon too');
  assert.deepEqual([mine.fontSize, mine.fontWeight], [connects.fontSize, connects.fontWeight], 'the size and the weight of the heading of the card that connects');
  assert.deepEqual(mine, connects, 'and it looks as that heading does in every other way read here');
  assert.notEqual(mine.fontWeight, aLine.fontWeight, 'which is not the weight of the page\'s text (a line of the list)');
  /* the list is still named by it, and it is given as a heading */
  assert.equal(await options.locator('#not-saved-list').getAttribute('aria-labelledby'), 'not-saved-line');
  assert.deepEqual(told.heading.map((h) => [h?.role, h?.name]), [['heading', head(2)]]);
  assert.deepEqual(told.list.map((l) => [l?.role, l?.name]), [['list', head(2)]]);

  /* the small line: the settled sentence, byte for byte, as plain text, with the look of a small line that was
     there before */
  assert.deepEqual(small, { tag: 'P', class: 'hint', text: NEXT.link[lang], seen: true, elementsInIt: 0 });
  assert.equal(Buffer.from(small.text).toString('hex'), Buffer.from(NEXT.link[lang]).toString('hex'));
  assert.equal(small.text, await word('opt_not_saved_next'));
  assert.deepEqual(smallLooks, aSmallLine, 'it looks as the small line of the card that connects does');
  assert.notEqual(smallLooks.color, aLine.color, 'which is not the colour of the page\'s text');
  assert.notEqual(smallLooks.fontWeight, mine.fontWeight, 'nor the weight of a heading');

  /* one line cleared: the heading counts one; the last one cleared: the card is not there and both are empty again */
  await gotIt(1);
  await shows('one line', lines(row('编造的一页，七十一', 'https://made-up.invalid/71/a-page')));
  assert.equal((await card()).head, await word('opt_not_saved', '1'));
  assert.deepEqual(await next(), { text: NEXT.link[lang], seen: true });
  await gotIt(0);
  await shows('the card gone', NO_LINES);
  assert.deepEqual(await empty(), NOTHING);
  await until('the mark gone', async () => (await mark()) === '', 5000);
});

/* ---------------------------------------------------------------- 11 */

test('the small line says the sentence about opening a title only while a line is a link: with lines none of which is one it says the shorter sentence; it changes when a link arrives and when the last link is cleared with "Got it", on the page as it stands (extension#71)', T, async () => {
  await fromTheStart();
  const stamp = await options.evaluate(() => (window.keThisPage = `${performance.timeOrigin}-${Math.random()}`));
  const fileRow = row('编造的文件页，七十一，其二', null);
  const bareRow = row(UNTITLED[lang], null);
  const pageRow = row('编造的第二页，七十一', 'https://made-up.invalid/71/second');
  const addressRow = row('https://made-up.invalid/71/third', 'https://made-up.invalid/71/third');
  const seen = [];
  const note = async (when) => {
    const { text, seen: there } = await next();
    seen.push([when, text === NEXT.link[lang] ? 'open a title' : text === NEXT.nolink[lang] ? 'the shorter one' : text === '' ? 'nothing' : text, there]);
  };
  await note('no line');

  /* only lines that are not links: a selection with a title and no address, and one with neither */
  await goOut([
    madeUp('71-only-a-title', { kind: 'text', text: '编造的一段字，七十一，其二', title: '编造的文件页，七十一，其二', entry: 'context-menu', ...REFUSED }),
    madeUp('71-neither', { kind: 'text', text: '编造的一段字，七十一，其三', entry: 'context-menu', ...REFUSED }),
  ]);
  await shows('two lines, neither a link', lines(fileRow, bareRow));
  await says('the shorter sentence', NEXT.nolink[lang]);
  assert.equal(Buffer.from((await next()).text).toString('hex'), Buffer.from(NEXT.nolink[lang]).toString('hex'));
  assert.equal((await next()).text, await word('opt_not_saved_next_nolink'));
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved a').length), 0, 'there is no title to open');
  await note('two lines, neither a link');

  /* a link arrives: a page with a title and an address */
  await goOut([madeUp('71-a-title-and-an-address', { kind: 'link', url: 'https://made-up.invalid/71/second', title: '编造的第二页，七十一', entry: 'toolbar', ...REFUSED })]);
  await shows('three lines', lines(fileRow, bareRow, pageRow));
  await says('the sentence about opening a title', NEXT.link[lang]);
  assert.equal((await next()).text, await word('opt_not_saved_next'));
  await note('a line with a title and an address arrived');

  /* that link cleared, the other two left */
  await gotIt(2);
  await shows('two lines again', lines(fileRow, bareRow));
  await says('the shorter sentence again', NEXT.nolink[lang]);
  await note('the link cleared');

  /* a line that shows its address is a link too */
  await goOut([madeUp('71-an-address-only', { kind: 'link', url: 'https://made-up.invalid/71/third', entry: 'context-menu', ...REFUSED })]);
  await shows('three lines, the last an address', lines(fileRow, bareRow, addressRow));
  await says('the sentence about opening a title', NEXT.link[lang]);
  await note('a line that shows its address arrived');

  /* a line that is not a link cleared while a link is left: the sentence stays */
  await gotIt(0);
  await shows('two lines, one a link', lines(bareRow, addressRow));
  await says('the same sentence', NEXT.link[lang]);
  await note('a line that is not a link cleared');

  await gotIt(1);
  await shows('one line, not a link', lines(bareRow));
  await says('the shorter sentence', NEXT.nolink[lang]);
  await note('the last link cleared');

  await gotIt(0);
  await shows('the card gone', NO_LINES);
  await note('the last line cleared');
  console.log(`# found, which sentence the small line says, interface ${lang}: ${JSON.stringify(seen)}; the two: ${JSON.stringify([NEXT.link[lang], NEXT.nolink[lang]])}`);
  assert.deepEqual(seen, [
    ['no line', 'nothing', false],
    ['two lines, neither a link', 'the shorter one', true],
    ['a line with a title and an address arrived', 'open a title', true],
    ['the link cleared', 'the shorter one', true],
    ['a line that shows its address arrived', 'open a title', true],
    ['a line that is not a link cleared', 'open a title', true],
    ['the last link cleared', 'the shorter one', true],
    ['the last line cleared', 'nothing', false],
  ]);
  assert.equal(await options.evaluate(() => window.keThisPage), stamp, 'all of it on the one page: it was not opened again');
  await until('the mark gone', async () => (await mark()) === '', 5000);
});

/* ---------------------------------------------------------------- 12 */

test('a line that is cut has the browser\'s own tooltip, and it says the whole of what the line shows: the title of a line that shows a title (not its address), the address of a line that shows its address, as far as the line shows it (up to its "?": extension#73); a line that fits has none; the buttons are given to assistive technology as before (extension#71)', T, async () => {
  await fromTheStart();
  const longTitle = '编造的一篇很长的文章：怎样在一个周末里把二十年的旧照片整理完，又不把自己累垮，还能顺手做一本相册送给家里人，七十一';
  const longTitleOnly = 'A made-up page with a very long title about nothing in particular, written only so that it cannot fit on one line of the card, seventy-one';
  /* extension#73: a line without a title shows its address up to the "?". The address is long in its path, so that
     the line is still one that is cut, and a query string and a part after "#" follow, which the line does not show.
     Before, the address was long in its query string (`…/a-long-address?yyy…`) and the line showed the whole of it. */
  const longAddressShown = `https://made-up.invalid/71/a-long-address/${'y'.repeat(300)}`;
  const longAddress = `${longAddressShown}?made=up&${'q'.repeat(40)}#part-3`;
  const titled = 'https://made-up.invalid/71/the-page-of-the-long-title';
  await goOut([
    madeUp('71-long-title-and-address', { kind: 'link', url: titled, title: longTitle, entry: 'toolbar', ...REFUSED }),
    madeUp('71-long-address', { kind: 'link', url: longAddress, entry: 'context-menu', ...REFUSED }),
    madeUp('71-long-title-no-address', { kind: 'text', text: '编造的一段字，七十一，其四', title: longTitleOnly, entry: 'context-menu', ...REFUSED }),
    madeUp('71-short-title', { kind: 'link', url: 'https://made-up.invalid/71/short', title: '编造的短标题', entry: 'toolbar', ...REFUSED }),
    madeUp('71-neither-fits', { kind: 'text', text: '编造的一段字，七十一，其五', entry: 'context-menu', ...REFUSED }),
  ]);
  const rows = [row(longTitle, titled), row(longAddressShown, longAddress), row(longTitleOnly, null), row('编造的短标题', 'https://made-up.invalid/71/short'), row(UNTITLED[lang], null)];
  await shows('five lines', lines(...rows));
  const found = await fitting();
  const how = await made();
  const told = await readOut();
  const names = await given('#not-saved-list li > :first-child');
  const short = (s) => (s == null ? s : s.length > 44 ? `${s.slice(0, 40)}… (${s.length})` : s);
  console.log(`# found, five lines, three of them cut, interface ${lang}, window ${JSON.stringify(await options.evaluate(() => [window.innerWidth, window.innerHeight]))}: ${JSON.stringify(found.map((l) => ({ text: short(l.text), tooltip: short(l.tip), tooltipIsTheText: l.tip === null ? null : l.tip === l.text, widerThanItsBox: l.wider, wholePixelsSayCut: l.whole })))}; the buttons as given to assistive technology ${JSON.stringify(told.map((b) => b && { ...b, description: short(b.description) }))}; the names of the lines as given ${JSON.stringify(names.map((n) => n && { ...n, name: short(n.name), description: short(n.description) }))}`);

  /* which lines do not fit, found by laying each text out by itself: the first three */
  assert.deepEqual(found.map((l) => l.wider), [true, true, true, false, false]);
  /* a line that is cut says the whole of what it shows; a line that fits has no tooltip */
  assert.deepEqual(found.map((l) => l.tip), [longTitle, longAddressShown, longTitleOnly, null, null]);
  for (const l of found) assert.equal(l.tip, l.wider ? l.text : null);
  /* the line that shows a title: the tooltip is the title. It is not the address, which the line still goes to */
  assert.notEqual(found[0].tip, titled);
  assert.ok(!found[0].tip.includes('made-up.invalid') && !found[0].tip.includes('://'), 'nothing of the address in it');
  assert.equal((await card()).rows[0].link, titled);
  /* the line that shows its address: the tooltip is what the line shows of it, whole (the line draws as much of
     that as fits). extension#73: what the line shows is the address up to the "?", so the tooltip has nothing of the
     query string and nothing of what follows "#"; the link still goes to the whole address. Before, the line showed
     the whole address, and the tooltip was that: the same as the link. */
  assert.equal(found[1].tip, longAddressShown);
  assert.equal(found[1].tip.length, longAddressShown.length);
  assert.ok(!/[?#]/.test(found[1].tip) && !found[1].tip.includes('made=up') && !found[1].tip.includes('part-3'), 'nothing of the query string, nothing of what follows "#"');
  assert.equal((await card()).rows[1].link, longAddress, 'the link goes to the whole address');
  assert.ok(longAddress.startsWith(`${found[1].tip}?`));
  /* the browser's own: an attribute on the name itself. No element is added to a line, nothing in the card has a
     label of its own, and nothing else in the card has a tooltip (not the head, not the small line, not a button) */
  assert.deepEqual(how.map((h) => [h.tag, h.parts, h.describedByItsOwnLine, h.role, h.tabindex]), [['A', 2, true, null, null], ['A', 2, true, null, null], ['SPAN', 2, true, null, null], ['A', 2, true, null, null], ['SPAN', 2, true, null, null]]);
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved [aria-label]').length), 0);
  assert.deepEqual(await options.evaluate(() => [...document.querySelectorAll('#not-saved [title]')].map((el) => [...el.parentElement.parentElement.children].indexOf(el.parentElement))), [0, 1, 2], 'the three names, each in its own line');
  /* the buttons, as the browser gives them to assistive technology: called by their word and described by the text
     of their line, with a tooltip on the line or without, exactly as before */
  assert.deepEqual(told, [longTitle, longAddressShown, longTitleOnly, '编造的短标题', UNTITLED[lang]].map((description) => ({ role: 'button', name: WORDS[lang].seen, description })));

  /* the first line cleared: every other line keeps what it had, on its own line */
  await gotIt(0);
  await shows('four lines', lines(...rows.slice(1)));
  assert.deepEqual(await tipsOf(), [longAddressShown, longTitleOnly, null, null]);
  /* the page loaded again: the same */
  await options.reload();
  await options.waitForLoadState();
  await until('a view', async () => (await view()) !== 'loading');
  await shows('four lines on the page loaded again', lines(...rows.slice(1)));
  assert.deepEqual(await tipsOf(), [longAddressShown, longTitleOnly, null, null]);
  assert.deepEqual(await readOut(), [longAddressShown, longTitleOnly, '编造的短标题', UNTITLED[lang]].map((description) => ({ role: 'button', name: WORDS[lang].seen, description })));
  /* extension#73, seen from the address this case had before: long only in its query string. Its line shows the
     short part before the "?", so it fits: no tooltip, and its link goes to the whole address. Before, this was a
     line that showed the whole address, was cut, and had the whole address as its tooltip. */
  const queryOnlyShown = 'https://made-up.invalid/71/a-long-address';
  const queryOnly = `${queryOnlyShown}?${'y'.repeat(300)}`;
  await goOut([madeUp('71-long-only-in-its-query', { kind: 'link', url: queryOnly, entry: 'context-menu', ...REFUSED })]);
  await shows('five lines, the last one long only in its query string', lines(...rows.slice(1), row(queryOnlyShown, queryOnly)));
  const last = (await fitting()).at(-1);
  console.log(`# found, a line without a title whose address is long only in its query string, interface ${lang}: ${JSON.stringify({ text: last.text, tooltip: last.tip, widerThanItsBox: last.wider, linkLength: (await card()).rows.at(-1).link.length })}`);
  assert.deepEqual([last.text, last.tip, last.wider], [queryOnlyShown, null, false], 'shown short, not cut, no tooltip');
  assert.equal((await card()).rows.at(-1).link, queryOnly, 'the link goes to the whole address');
  assert.deepEqual(await tipsOf(), [longAddressShown, longTitleOnly, null, null, null]);
  await allCleared();
  assert.equal(await options.evaluate(() => document.querySelectorAll('#not-saved [title]').length), 0);
  await until('the mark gone', async () => (await mark()) === '', 5000);
});

/* ---------------------------------------------------------------- 13 */

test('the tooltip follows the window: in a wide window a line that fits has none, in a narrow one it is cut and has it, wide again it is gone, narrow again it is back; and one pixel at a time across the place where each line starts to fit, a line has its tooltip exactly when its text is wider than its box (extension#71)', T, async () => {
  await fromTheStart();
  const always = '编造的一篇很长的文章：怎样在一个周末里把二十年的旧照片整理完，又不把自己累垮，还能顺手做一本相册送给家里人，再把剩下的都装进一个盒子里';
  const english = 'A made-up article: how to brew a good pot of tea';
  const chinese = '编造的一篇文章：怎样泡一壶好茶，三分钟';
  const address = 'https://made-up.invalid/71/a-page-of-middling-length';
  await goOut([
    madeUp('71-wide-always-cut', { kind: 'link', url: 'https://made-up.invalid/71/always', title: always, entry: 'toolbar', ...REFUSED }),
    madeUp('71-wide-english', { kind: 'link', url: 'https://made-up.invalid/71/english', title: english, entry: 'toolbar', ...REFUSED }),
    madeUp('71-wide-chinese', { kind: 'text', text: '编造的一段字，七十一，其六', title: chinese, entry: 'context-menu', ...REFUSED }),
    madeUp('71-wide-address', { kind: 'link', url: address, entry: 'context-menu', ...REFUSED }),
    madeUp('71-wide-neither', { kind: 'text', text: '编造的一段字，七十一，其七', entry: 'context-menu', ...REFUSED }),
  ]);
  /* what the five lines show: a title that fits in no window, an English and a Chinese title, an address, and the
     words of a save with neither */
  const texts = [always, english, chinese, address, UNTITLED[lang]];
  await shows('five lines', lines(row(always, 'https://made-up.invalid/71/always'), row(english, 'https://made-up.invalid/71/english'), row(chinese, null), row(address, address), row(UNTITLED[lang], null)));
  const was = options.viewportSize();
  const before = await options.evaluate(() => [window.innerWidth, window.innerHeight]);
  const atFirst = await tipsOf();
  /* a wide window and a very narrow one. Where a line starts to fit is not written here: it is found below, on the
     machine and with the fonts the case runs on. */
  const [WIDE, NARROW] = [1280, 200];
  let read = 0;
  let late = 0;
  /** The window made `width` wide, and every line as it is then. The page is given two frames to hear of its new
      size. A tooltip that is not yet what the widths say is read again for a second and a half (a slow machine);
      what it is then is what counts. */
  const at = async (width) => {
    await options.setViewportSize({ width, height: before[1] });
    await options.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    assert.equal(await options.evaluate(() => window.innerWidth), width, 'the window is as wide as it was asked to be');
    read++;
    const agree = (now) => now.every((l) => (l.tip !== null) === l.wider);
    let now = await fitting();
    if (!agree(now)) {
      late++;
      now = await until(`the tooltips at ${width}`, async () => { const again = await fitting(); return agree(again) ? again : null; }, 1500).catch(() => fitting());
    }
    for (const [n, l] of now.entries()) {
      assert.equal(l.text, texts[n]);
      assert.equal(l.tip !== null, l.wider, `window ${width}, line ${n}: its text is ${l.wider ? 'wider than its box' : 'not wider than its box'}, and it has ${l.tip === null ? 'no tooltip' : 'a tooltip'}`);
      if (l.tip !== null) assert.equal(l.tip, l.text, `window ${width}, line ${n}: the tooltip is the line's own text`);
    }
    return now;
  };
  const found = {};
  try {
    /* wide, narrow, wide, narrow */
    const ONLY_THE_FIRST = [always, null, null, null, null];
    found.wide = (await at(WIDE)).map((l) => l.tip !== null);
    assert.deepEqual(await tipsOf(), ONLY_THE_FIRST, 'wide: only the title that fits nowhere is cut');
    found.narrow = (await at(NARROW)).map((l) => l.tip !== null);
    assert.deepEqual(await tipsOf(), texts, 'narrow: every line is cut and says its own text, the words of a save with neither too');
    found.wideAgain = (await at(WIDE)).map((l) => l.tip !== null);
    assert.deepEqual(await tipsOf(), ONLY_THE_FIRST, 'wide again: the tooltips are gone');
    found.narrowAgain = (await at(NARROW)).map((l) => l.tip !== null);
    assert.deepEqual(await tipsOf(), texts, 'narrow again: they are back');

    /* where each of the four lines starts to fit: the narrowest window in which it does, found by halving */
    const edge = [];
    for (const n of [1, 2, 3, 4]) {
      let [cutAt, fitsAt] = [NARROW, WIDE];
      while (fitsAt - cutAt > 1) {
        const middle = (cutAt + fitsAt) >> 1;
        if ((await at(middle))[n].wider) cutAt = middle;
        else fitsAt = middle;
      }
      edge[n] = fitsAt;
    }
    /* where the page's text changes its size (the stylesheet has larger text in a narrow window): found the same
       way, if it does change. There a text gets wider or narrower all at once. */
    const size = () => options.evaluate(() => getComputedStyle(document.querySelector('#not-saved-list li > :first-child')).fontSize);
    await at(NARROW);
    const inNarrow = await size();
    await at(WIDE);
    const inWide = await size();
    let turn = null;
    if (inNarrow !== inWide) {
      let [below, above] = [NARROW, WIDE];
      while (above - below > 1) {
        const middle = (below + above) >> 1;
        await at(middle);
        if ((await size()) === inNarrow) below = middle;
        else above = middle;
      }
      turn = above;
    }
    found.startsToFitAt = edge.slice(1);
    found.textChangesSizeAt = turn === null ? null : [turn, inNarrow, inWide];

    /* one pixel at a time across each of those places, getting narrower and then wider again: at every width every
       line has its tooltip exactly when its text is wider than its box (`at` holds that), the same on the way
       back, and each line is cut below the place found for it and fits from there on */
    const BAND = 6;
    const places = [...edge.slice(1), ...(turn === null ? [] : [turn])];
    const widths = [...new Set(places.flatMap((place) => Array.from({ length: 2 * BAND + 1 }, (_, i) => place - BAND + i)))].filter((w) => w >= NARROW && w <= WIDE).sort((a, b) => b - a);
    const down = new Map();
    const missed = new Set();
    for (const width of widths) {
      const now = await at(width);
      down.set(width, now.map((l) => l.tip !== null));
      now.forEach((l, n) => l.whole !== l.wider && missed.add(`${width}:${n}`));
    }
    for (const width of [...widths].reverse()) assert.deepEqual((await at(width)).map((l) => l.tip !== null), down.get(width), `window ${width}: the same getting wider as getting narrower`);
    for (const [width, cutNow] of down) {
      assert.equal(cutNow[0], true, `window ${width}: the title that fits nowhere`);
      for (const n of [1, 2, 3, 4]) assert.equal(cutNow[n], width < edge[n], `window ${width}, line ${n}: it starts to fit at ${edge[n]}`);
    }
    found.widthsSwept = widths.length;
    found.wholePixelsWouldHaveMissed = [...missed];
  } finally {
    if (was) await options.setViewportSize(was);
  }
  await options.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
  const after = await options.evaluate(() => [window.innerWidth, window.innerHeight]);
  console.log(`# found, the tooltips of five lines as the window changes its width, interface ${lang}: ${JSON.stringify(found)}; the window read ${read} times, a tooltip was behind the widths after two frames ${late} times; the window before ${JSON.stringify(before)}, after ${JSON.stringify(after)}; the tooltips before ${JSON.stringify(atFirst.map((t) => t !== null))}, after ${JSON.stringify((await tipsOf()).map((t) => t !== null))}`);
  assert.deepEqual([found.wide, found.narrow, found.wideAgain, found.narrowAgain], [[true, false, false, false, false], [true, true, true, true, true], [true, false, false, false, false], [true, true, true, true, true]]);
  assert.ok(found.startsToFitAt.every((w) => w > NARROW + 6 && w < WIDE - 6), `each of the four starts to fit between the two windows: ${found.startsToFitAt}`);
  assert.ok(found.widthsSwept >= 2 * 6 + 1);
  /* the window is what it was, and so are the tooltips */
  assert.deepEqual(after, before);
  assert.deepEqual(await tipsOf(), atFirst);
  await allCleared();
  await until('the mark gone', async () => (await mark()) === '', 5000);
});
