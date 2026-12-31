/* extension#73. What is kept of a save that ended without being saved, and for how long (the lines themselves:
   tests/e2e/not-saved-lines.test.mjs).

     - the `user:password@` part of an address is not kept; everything else of the address is kept as it came
     - a line stays seven days at the most, then it goes by itself and without a word; the limit of 100 lines stays
     - a line without a title shows its address up to the "?"; its link goes to the whole address that is kept

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  a save whose address has the part ends without being saved: its line is kept without the part, with the
        query string and what follows "#" byte for byte as they came (since extension#81 it waits in the queue
        without the part too; before, with its address as it came); the same for a row of other addresses, and
        an address that has no such part is kept as it came
     2  seven days, with a clock the case gives the worker and the page: a line that is one millisecond short of
        them is still there, and at the full seven days it is gone, taken out in the same write as the change that
        read the lines (another save that ended; "Got it" on another line); the last line goes when the browser
        starts, and the "!" with it; nothing is handed to a notification for a line that goes
     3  a list as v1.4.1 kept it (lines past their seven days, lines short of them, one of these with the part in
        its address) at each of the four places the lines are looked at without anything else happening: the worker
        starts, the browser starts, the extension is updated, the options page is opened. Each time the lines past
        their seven days are gone from what is stored, the part is gone from the address that had it, the others
        are as they were, and when no line is left the "!" is gone. The options page never draws a line that is to
        go, nor an address with the part
     4  the options page shown again (its tab was not in front): it looks as it does when it is opened. Nothing to
        go: nothing changes and nothing is written. The clock moved past a line's seven days while the page was not
        shown: the line stays on the page until it is shown again, then it is gone, also from what is stored, and
        the "!" with the last one
     5  what a line without a title shows: its address up to the "?" (`https://example.com/reset`), nothing of the
        query string and nothing of what follows "#", in the line, in its tooltip when it is cut, and in what the
        button is described by; the link goes to the whole address, and pressing it opens that; a line with a title
        is as it was; after "Disconnect" the lines are as they were
     6  a hundred lines at the most, as before: with a hundred, one more takes the oldest away; lines past their
        seven days go first, and then the limit takes no more than it must

   The clock. No case waits for time to pass. In 2 and 4 the worker and the options page are told what time it is
   (`Date.now` is replaced in both; the extension reads the time nowhere else for this), and the case moves that
   time. In 3 the lines are written with times that lie seven days back from the real time, so that a worker that
   has just started, and so has the real clock, finds them as they are meant.

   The page shown again. This browser, as these cases start it (headless), never changes a page's visibility:
   with another tab in front, or with the window minimized, `document.visibilityState` stays "visible" and no
   `visibilitychange` is raised (measured, docs/pitfalls.md). So in 4 the page is told by hand: the two properties
   the page's script reads are given the value, and the event is raised on the document. What a real browser does
   when a tab comes to the front is not run here.

   The events of 2 and 3 are raised in the worker with the browser's own `dispatch` of `chrome.runtime.onStartup`
   and `chrome.runtime.onInstalled`, which calls the listeners the worker registered. The browser itself is not
   started again for them, and no extension is installed over another.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). Made-up titles and
   addresses only (example.com and this machine's own site); nothing but 127.0.0.1 is talked to: no link to
   example.com is pressed. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
/* The settled words, by the language of the build; "$1" is where the number goes (extension#31, #69, #71). */
const WORDS = {
  zh: { head: '有 $1 条没存进去：', seen: '知道了' },
  en: { head: '$1 not saved:', seen: 'Got it' },
};
const UNTITLED = { zh: '一条没有标题的内容', en: 'An item with no title' };
const NEXT_LINK = { zh: '点开标题回到那一页，再存一次。存好了，或者不要了，点「知道了」。', en: 'Open a title to go back to that page and save it again. Once it’s saved, or you no longer want it, press Got it.' };
const DAY = 24 * 60 * 60 * 1000;
/** how long a line stays: this file's own number, not read from the source */
const SEVEN_DAYS = 7 * DAY;
/** the part that is never kept, in the made-up addresses of this file */
const PART = /someone|made-up-word|Someone|Made-Up-Word/;

let backend, site, context, id, options, aside, lang, profile;
/** the time the worker and the options page are told it is; null: the real one */
let clock = null;
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the browser, the worker and the clock */

/** `step`, or an error that says what was not done in time: a step that never ends does not hold the file for the
    two minutes a case may take */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
/** whether this worker answers; one that is being ended may never do, so it is not waited for longer than a second
    and a half */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if the browser put it to sleep. It is woken from the page that stands
    aside (below), so that the options page need not be there. */
async function sw() {
  await within('waking the worker', 8000, aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})));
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
/** What time it is, where this is run: `t`, or the real time again with null. */
const CLOCK = (t) => {
  globalThis.keRealNow ??= Date.now;
  Date.now = t == null ? globalThis.keRealNow : () => t;
};
/** Every write of the lines by the worker is counted where it is made, so also one that would write what is there
    already. Gone with the worker, so a count is only compared within one worker. */
const COUNT = () => {
  if (globalThis.keSets) return;
  globalThis.keSets = [];
  const set = chrome.storage.local.set.bind(chrome.storage.local);
  chrome.storage.local.set = (items, ...rest) => {
    if (items && typeof items === 'object' && 'notSaved' in items) globalThis.keSets.push((items.notSaved ?? []).map((l) => l.key));
    return set(items, ...rest);
  };
};
const inWorker = (fn, arg) =>
  within('a step in the worker', 40000, (async () => {
    const worker = await sw();
    await worker.evaluate(QUIET);
    await worker.evaluate(COUNT);
    await worker.evaluate(CLOCK, clock);
    return worker.evaluate(fn, arg);
  })());
/** the clock of the worker and of the options page (when there is one) */
async function clockAt(t) {
  clock = t;
  await inWorker(() => {});
  if (options && !options.isClosed()) await options.evaluate(CLOCK, clock);
}
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
/** how often the worker wrote the lines, since it started */
const sets = () => inWorker(() => globalThis.keSets.length);
/** a word only this worker knows: another worker (one that started since) does not have it */
const sameWorker = async (word) => (word === undefined ? inWorker(() => (globalThis.keWord ??= crypto.randomUUID())) : (await inWorker(() => globalThis.keWord ?? null)) === word);

/* A page of the extension that is not the options page (its manifest, shown as text). From it the stored lines and
   the mark are read, and the worker is woken, without the options page being there and without the worker being
   asked: reading here never wakes it, and never makes anything look at the lines. It also notes every change of the
   stored lines the browser tells of. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  await aside.evaluate(() => {
    window.keChanges = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && 'notSaved' in changes) window.keChanges.push(changes.notSaved.newValue ?? []);
    });
  });
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const kept = async () => (await stored('notSaved')) ?? [];
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** every change of the stored lines since the last `forget`: the keys of the lines after each */
const changes = () => aside.evaluate(() => window.keChanges.map((after) => after.map((l) => l.key)));
/** the same, whole: the lines as they were stored after each change */
const written = () => aside.evaluate(() => window.keChanges);
const forget = () => aside.evaluate(() => void (window.keChanges = []));
/** The lines are put into what is stored as they are given, by this page and not by the worker: as if an earlier
    version had kept them. A worker that is awake hears of it as of any change and puts the mark where it belongs;
    it does not look at the lines for that. */
const seed = (lines) => aside.evaluate((l) => chrome.storage.local.set({ notSaved: l }), lines);

/** the worker ended the way the browser ends it; the next thing that happens starts a new one */
async function stopWorker() {
  const word = await sameWorker();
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
  return word;
}

/* ---------------------------------------------------------------- the options page */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
/** An options page is opened. Before its own script runs, a watcher is put into it that notes every line the page
    ever draws: what it shows and where its link goes. So a line that was drawn and taken away again at once is
    found too. */
async function openOptions() {
  options = await context.newPage();
  await options.addInitScript(() => {
    window.keDrawn = [];
    const note = () => {
      for (const li of document.querySelectorAll('#not-saved-list li')) {
        const name = li.firstElementChild;
        if (name) window.keDrawn.push([name.textContent, name.getAttribute('href'), name.getAttribute('title')]);
      }
    };
    new MutationObserver(note).observe(document, { childList: true, subtree: true, characterData: true, attributes: true });
  });
  if (clock != null) await options.addInitScript(CLOCK, clock); // the case's clock, from the page's first script on
  await options.goto(OPTIONS());
  await options.waitForLoadState();
  await until('a view', async () => (await view()) !== 'loading');
}
async function closeOptions() {
  for (const p of context.pages().filter((p) => p.url().startsWith(OPTIONS()))) await p.close();
  options = null;
}
/** every line this options page ever drew, each once: [what it showed, where its link went, its tooltip] */
const drawn = async () => [...new Set((await options.evaluate(() => window.keDrawn)).map((d) => JSON.stringify(d)))].map((d) => JSON.parse(d));
const view = () => options.locator('#connection').getAttribute('data-view');
const code = async () => ((await options.locator('#code').textContent()) ?? '').trim();
async function connect() {
  if ((await view()) === 'connected') return;
  await until('the connect view', async () => (await view()) === 'connect');
  const fresh = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()) ? code() : null));
  assert.equal((await backend.approve(fresh)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
}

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
/** what is stored, until it is `wanted` (the keys of the lines, in their order) */
const keeps = (what, wanted) => until(what, async () => JSON.stringify((await kept()).map((l) => l.key)) === JSON.stringify(wanted), 10000).catch(async () => assert.deepEqual((await kept()).map((l) => l.key), wanted, what));
const marked = (what, wanted) => until(what, async () => (await mark()) === wanted, 8000).catch(async () => assert.equal(await mark(), wanted, what));

/** Of every line: what it shows, the tooltip it has (null: none), and whether its text is wider than the box it has
    in the line (found with nothing the page's own script uses: a copy of the name laid out by itself). */
const fitting = () =>
  options.evaluate(() =>
    [...document.querySelectorAll('#not-saved-list li')].map((li) => {
      const name = li.firstElementChild;
      const copy = name.cloneNode(true);
      copy.removeAttribute('id');
      copy.removeAttribute('title');
      copy.style.cssText = 'position:absolute;visibility:hidden;flex:none;width:max-content;min-width:0;overflow:visible;text-overflow:clip;white-space:nowrap;left:0;top:0';
      li.append(copy);
      const alone = copy.getBoundingClientRect().width;
      copy.remove();
      return { text: name.textContent, tip: name.getAttribute('title'), wider: alone > name.getBoundingClientRect().width };
    }),
  );
/** what the browser's accessibility tree has for the button of each line: this is what assistive technology is given */
async function readOut() {
  const cdp = await context.newCDPSession(options);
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

/** The page is told that it is hidden, or shown again. By hand (see the head of this file): the two properties the
    page's script reads, and the event. */
const shownAs = (state) =>
  options.evaluate((s) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => s });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => s !== 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
/** the browser's own two properties again */
const shownAsItIs = () =>
  options.evaluate(() => {
    delete document.visibilityState;
    delete document.hidden;
    return [document.visibilityState, document.hidden];
  });

/* ---------------------------------------------------------------- saves that end */

/** a made-up save as it waits in the queue; the keys are this file's own */
const madeUp = (name, request) => ({ key: `made-up-73-${name}`, request, at: Date.now() - 600000 });
const keyOf = (name) => `made-up-73-${name}`;
/** an asset the core has never heard of: it refuses a save that names it (404 `not_found`, its own answer) */
const REFUSED = { asset_id: 'as_made_up_73' };
/** these saves are put in the queue, and the queue is looked at until none of them is left in it: each one is sent
    again, refused by the core, and so ends without being saved */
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
/** what follows the path of an address (from its first "?" or "#"), as the bytes it is made of */
const afterThePath = (url) => Buffer.from(url.slice(url.search(/[?#]/) < 0 ? url.length : url.search(/[?#]/)), 'utf8').toString('hex');

/** every case starts from the same place: the real clock, connected, nothing waiting, no line, no mark, an options
    page and the page that stands aside */
async function fromTheStart() {
  backend.fake.state.stillWorking = false;
  backend.fake.state.inFront = null;
  if (!options || options.isClosed()) await openOptions();
  await clockAt(null);
  await until(
    'nothing to wait and no line',
    async () => {
      await inWorker(() => chrome.storage.local.remove(['queue', 'notSaved']));
      await sleep(400); // a look at the queue that was under way may have written it back
      return ((await stored('queue')) ?? []).length === 0 && (await kept()).length === 0;
    },
    20000,
  );
  await options.bringToFront();
  await connect();
  await marked('no mark', '');
  await shows('no card', NO_LINES);
  await inWorker(() => chrome.storage.session.remove('keWouldNotify'));
  await forget();
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext73-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* extension#95: the page the browser opens by itself when the extension is installed is waited for first, until it
     is there and has loaded, as options-shown-again.test.mjs, options-queue-change.test.mjs and
     queued-selection.test.mjs do; only then is the page that stands aside opened. The browser opens that options
     page in the page that is in front when that page is still blank: a page of ours that was opened before it was
     taken for it, and its going to the manifest then ended, once, as "Navigation to …/manifest.json is interrupted
     by another navigation to …/options.html". The options page is not used: this file opens its own,
     with the watcher in it */
  const first = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await first.waitForLoadState();
  await standAside();
  await closeOptions();
  await openOptions();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   site, the core, the profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.stillWorking = false;
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('a save whose address has a `user:password@` part ends without being saved: its line is kept without that part, and the query string and what follows "#" are byte for byte what came; it waits in the queue without that part too (extension#81; before, with its address as it came); an address without such a part is kept as it came (extension#73)', T, async () => {
  await fromTheStart();
  /* No options page while the saves end: a page that is open looks at the lines whenever they change, and asks the
     worker to take a part out that was kept. Here nothing but the save that ends writes the lines, and every write
     is noted whole: the part must never have been stored, not even for a moment. */
  await closeOptions();
  const CAME = 'https://someone:made-up-word@example.com/reset?step=2&from=made-up#part-3';
  const KEPT = 'https://example.com/reset?step=2&from=made-up#part-3';
  const pageUrl = `${site.url}/kept-73`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  let key;
  try {
    /* saved as a user saves a link from the right-click menu; the core still works on it, so it waits */
    backend.fake.state.stillWorking = true;
    await page.bringToFront();
    const tabId = await until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
    await inWorker(([info, tab]) => void globalThis.keTest.menu(info, tab), [{ menuItemId: 'save-link', pageUrl, linkUrl: CAME }, tabId]);
    const waiting = await until('the save to wait', async () => ((await stored('queue')) ?? [])[0]);
    key = waiting.key;
    /* extension#81: what waits, and so what is sent, is without the part too. Before (extension#73 did not touch
       it) it had the address as it came, and this line held that: `assert.equal(waiting.request.url, CAME, …)` */
    assert.equal(waiting.request.url, KEPT, 'the save waits with its address without the part');
    assert.deepEqual([await mark(), await kept()], ['', []], 'while it waits: no mark, no line');
    /* given up: the ten minutes are not waited out; it is put where four more 409s leave it, and the next is the sixth */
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
  } finally {
    backend.fake.state.stillWorking = false;
    await page.close();
  }
  await keeps('one line', [key]);
  const [line] = await kept();
  const first = await written();
  console.log(`# found, a link saved from the menu and given up, interface ${lang}: came ${JSON.stringify(CAME)}; kept ${JSON.stringify({ ...line, key: 'its key', at: 'when it ended' })}; after the path, as bytes: came ${afterThePath(CAME)}, kept ${afterThePath(line.url)}; writes of the lines ${first.length}`);
  assert.deepEqual([line.url, Object.keys(line).sort().join()], [KEPT, 'at,key,url'], 'kept without the part; a link saved from the menu has no title');
  assert.equal(afterThePath(line.url), afterThePath(CAME), 'the query string and what follows "#": byte for byte what came');
  assert.equal(afterThePath(CAME), Buffer.from('?step=2&from=made-up#part-3').toString('hex'));
  assert.deepEqual(first, [[line]], 'one write, and it is the line as it is kept: the part was taken out before');
  assert.ok(!PART.test(JSON.stringify(first)), 'nothing of the part was ever stored with the lines');
  await marked('the mark', '!');

  /* A row of addresses, each a save that the core refuses when it is sent again: [what, as it came, as it is kept].
     Kept means: the part is gone and every other character is as it came, in the order it came; nothing is made
     lower case, no path is worked out, nothing written with "%" is rewritten, no "/" is added. */
  const ROW = [
    ['a name only', 'https://someone@example.com/reset?step=2#part-3', 'https://example.com/reset?step=2#part-3'],
    ['a port', 'http://someone:made-up-word@example.com:8080/reset?a=b#c', 'http://example.com:8080/reset?a=b#c'],
    ['no path', 'https://someone:made-up-word@example.com?a=b#c', 'https://example.com?a=b#c'],
    ['capitals, dots in the path, signs written with "%"', 'HTTPS://Someone:Made-Up-Word@EXAMPLE.com/Reset/../a%20b/./%7e?Q=%7E&q=a+b&&x=#Part%20Three', 'HTTPS://EXAMPLE.com/Reset/../a%20b/./%7e?Q=%7E&q=a+b&&x=#Part%20Three'],
    ['no part, an "@" in the query string and after "#"', 'https://example.com/reset?to=x@example.com#y@z', 'https://example.com/reset?to=x@example.com#y@z'],
    ['no part, an address with one inside the query string', 'https://example.com/reset?next=https://x:y@example.com/z', 'https://example.com/reset?next=https://x:y@example.com/z'],
    ['no part at all', 'https://example.com/reset?step=2&from=made-up#part-3', 'https://example.com/reset?step=2&from=made-up#part-3'],
  ];
  await goOut(ROW.map(([, came], n) => madeUp(`row-${n}`, { kind: 'link', url: came, entry: 'context-menu', ...REFUSED })));
  await goOut([madeUp('row-titled', { kind: 'link', url: 'https://someone:made-up-word@example.com/titled?step=2#part-3', title: '编造的带标题的一页', entry: 'toolbar', ...REFUSED })]);
  await keeps('all the lines', [key, ...ROW.map((_, n) => keyOf(`row-${n}`)), keyOf('row-titled')]);
  const all = await kept();
  const every = await written();
  assert.equal(every.length, 9, 'one write for each save that ended');
  assert.ok(!PART.test(JSON.stringify(every)), 'in none of the writes was anything of the part');
  const found = ROW.map(([what, came], n) => ({ what, came, kept: all[n + 1].url }));
  console.log(`# found, saves refused by the core, interface ${lang}: ${JSON.stringify(found)}`);
  for (const [n, [what, came, wanted]] of ROW.entries()) {
    assert.equal(all[n + 1].url, wanted, what);
    assert.equal(afterThePath(all[n + 1].url), afterThePath(came), `${what}: after the path, byte for byte what came`);
    assert.equal(all[n + 1].title, undefined);
  }
  /* a line with a title: its address is kept without the part too, and its title is as it came */
  assert.deepEqual([all.at(-1).title, all.at(-1).url], ['编造的带标题的一页', 'https://example.com/titled?step=2#part-3']);
  assert.ok(!PART.test(JSON.stringify(all)), 'of the part nothing is stored with any line');
  /* the options page, opened now: what it links to is what is kept, the first line is the address up to its "?",
     and nothing of the part is anywhere on the page; opening it changes nothing of what is stored */
  await forget();
  await openOptions();
  await until('the lines on the page', async () => (await card()).rows.length === all.length);
  const shown = await card();
  const html = await options.evaluate(() => document.getElementById('not-saved').outerHTML);
  assert.deepEqual(shown.rows.map((r) => r.link), all.map((l) => l.url));
  assert.deepEqual(shown.rows[0], row('https://example.com/reset', KEPT));
  assert.ok(!PART.test(html) && !PART.test(JSON.stringify(await drawn())), 'nothing of the part is on the page, and nothing of it was ever drawn');
  await sleep(300);
  assert.deepEqual([await changes(), await kept()], [[], all], 'opening the page wrote nothing');
  assert.equal((await backend.items()).length, 0, 'nothing was saved');
});

/* ---------------------------------------------------------------- 2 */

test('a line stays seven days at the most: one millisecond short of them it is still there, at the full seven days it is gone, taken out of what is stored in the same write as the change that read the lines (another save that ended; "Got it" on another line); the last line goes when the browser starts and the "!" goes with it; nothing is handed to a notification when a line goes (extension#73; a clock the case gives, no waiting)', T, async () => {
  await fromTheStart();
  /* No options page while the saves end: a page that is open looks at the lines itself whenever something stored
     changes (the queue too), and then it is the page's look that takes a line out, not the save that ended. */
  await closeOptions();
  const word = await sameWorker();
  const T0 = Date.now();
  const save = (name) => madeUp(name, { kind: 'link', url: `https://example.com/kept/${name}?step=2#part-3`, title: `编造的一页 ${name}`, entry: 'toolbar', ...REFUSED });
  const k = keyOf;
  const title = (name) => `编造的一页 ${name}`;
  const line = (name) => row(title(name), `https://example.com/kept/${name}?step=2#part-3`);

  /* a line is made by the extension itself, at T0 */
  await clockAt(T0);
  await goOut([save('a')]);
  await keeps('the first line', [k('a')]);
  assert.equal((await kept())[0].at, T0, 'a line has the time its save ended');
  await marked('the mark', '!');

  /* one millisecond short of seven days: another save ends, and the first line is still there */
  const B = T0 + SEVEN_DAYS - 1; // when the second save ends
  await forget();
  await clockAt(B);
  await goOut([save('b')]);
  await keeps('two lines', [k('a'), k('b')]);
  assert.deepEqual(await changes(), [[k('a'), k('b')]], 'one write: the new line after the first');

  /* the full seven days: another save ends, and the first line goes in the same write */
  const C = T0 + SEVEN_DAYS; // when the third save ends
  await forget();
  await clockAt(C);
  await goOut([save('c')]);
  await keeps('the first line gone', [k('b'), k('c')]);
  assert.deepEqual(await changes(), [[k('b'), k('c')]], 'one write: the line that had its seven days is out of it, the new one is in it');
  assert.deepEqual((await kept()).map((l) => l.at), [B, C]);
  await marked('the mark stays', '!');

  /* "Got it" on another line. A fourth line comes one millisecond before the second has its seven days, and the
     options page is opened: three lines. Then the clock is at the second line's seven days (the third is one
     millisecond short of its own); nothing has looked at the lines since, so the page still shows the second. */
  await clockAt(B + SEVEN_DAYS - 1);
  await goOut([save('d')]);
  await keeps('three lines', [k('b'), k('c'), k('d')]);
  await openOptions();
  await shows('three lines', lines(line('b'), line('c'), line('d')));
  await forget();
  await clockAt(B + SEVEN_DAYS);
  await sleep(300);
  assert.deepEqual([(await kept()).map((l) => l.key), (await card()).rows.length, await changes()], [[k('b'), k('c'), k('d')], 3, []], 'the clock alone changes nothing: there is no timer');
  await options.bringToFront();
  await gotIt(2);
  await keeps('the pressed line and the line that had its seven days gone', [k('c')]);
  assert.deepEqual(await changes(), [[k('c')]], 'one write takes both out');
  await shows('one line', lines(line('c')));
  await marked('the mark stays', '!');
  const notified = await wouldNotify();

  /* the browser starts: one millisecond short of the last line's seven days, it and the mark are as they were, and
     nothing is written */
  await forget();
  const written = await sets();
  await clockAt(C + SEVEN_DAYS - 1);
  await inWorker(() => void chrome.runtime.onStartup.dispatch());
  await sleep(500);
  assert.deepEqual([(await kept()).map((l) => l.key), await mark(), await changes(), (await sets()) - written], [[k('c')], '!', [], 0]);
  /* at the full seven days the last line goes, and the mark with it. (In this case the mark is looked at once more
     anyway: the saves ended a moment ago, and the mark of each sentence ends after its five seconds. That the mark
     goes because the line went, with no save near, is held by case 3, at each place.) */
  await clockAt(C + SEVEN_DAYS);
  await inWorker(() => void chrome.runtime.onStartup.dispatch());
  await keeps('no line', []);
  await marked('no mark', '');
  await shows('no card', NO_LINES);
  const found = { changes: await changes(), written: (await sets()) - written, mark: await mark(), handedToANotification: await wouldNotify(), sameWorker: await sameWorker(word) };
  console.log(`# found, seven days with a clock the case gives, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.changes, [[]], 'one write');
  assert.equal(found.written, 1);
  /* said: the four saves that ended, each once, as before. Nothing for a line that went. */
  assert.equal(notified.length, 4);
  assert.deepEqual(found.handedToANotification, notified, 'nothing is handed to a notification when a line goes');
  assert.ok(found.sameWorker, 'one worker from the first step to the last: its clock was the one the case gave');
});

/* ---------------------------------------------------------------- 3 */

test('lines kept before (a list as v1.4.1 stored it) are treated the same at each place the lines are looked at: when the worker starts, when the browser starts, when the extension is updated, when the options page is opened. Lines past their seven days go from what is stored, an address loses its `user:password@` part there, the other lines are as they were; with no line left the "!" goes; the options page never draws a line that is to go (extension#73)', T, async () => {
  await fromTheStart();
  await closeOptions(); // nothing but what each step names looks at the lines
  /** as v1.4.1 kept lines: a key, a title and an address where the save had them, and when it ended */
  const list = (now) => ({
    past: [
      { key: 'made-up-73-old-titled', title: '编造的旧的一页', url: 'https://example.com/old?step=2#part-3', at: now - SEVEN_DAYS },
      { key: 'made-up-73-old-neither', at: now - SEVEN_DAYS - 3 * DAY },
    ],
    short: [
      { key: 'made-up-73-short-with-the-part', title: '编造的还在的一页', url: 'https://someone:made-up-word@example.com/reset?step=2&from=made-up#part-3', at: now - SEVEN_DAYS + 600000 },
      { key: 'made-up-73-short-no-title', url: 'https://example.com/reset?step=2&from=made-up#part-3', at: now - DAY },
    ],
  });
  const WITHOUT = 'https://example.com/reset?step=2&from=made-up#part-3';
  const found = {};

  /** One place: `look` makes it happen, once with the whole list and once with only the lines past their seven days. */
  const at = async (place, look, { page = false } = {}) => {
    const now = Date.now();
    const { past, short } = list(now);
    /* the whole list, as it was kept. The worker is awake: it puts the mark there and leaves the lines alone. */
    await seed([past[0], short[0], past[1], short[1]]);
    await marked(`${place}: the mark of the lines as they were kept`, '!');
    await sleep(300);
    assert.deepEqual(await kept(), [past[0], short[0], past[1], short[1]], `${place}: nothing has looked at the lines yet`);
    await forget();
    await within(`${place}: the look`, 30000, look());
    await keeps(`${place}: the lines past their seven days gone`, [short[0].key, short[1].key]);
    await sleep(300);
    const left = await kept();
    const one = { left: left.map((l) => l.key.replace('made-up-73-', '')), address: left[0].url, changes: (await changes()).length, mark: await mark() };
    /* the address without the part and nothing else of that line changed; the other line exactly as it was */
    assert.deepEqual(left, [{ ...short[0], url: WITHOUT }, short[1]], place);
    assert.equal(afterThePath(left[0].url), afterThePath(short[0].url), `${place}: after the path, byte for byte what was kept`);
    assert.deepEqual(await changes(), [[short[0].key, short[1].key]], `${place}: one write`);
    assert.equal(await mark(), '!', `${place}: lines are left, the mark stays`);
    if (page) {
      await shows(`${place}: the two lines`, lines(row('编造的还在的一页', WITHOUT), row('https://example.com/reset', WITHOUT)));
      one.everDrawn = await drawn();
      assert.deepEqual(one.everDrawn.map(([text]) => text).sort(), ['https://example.com/reset', '编造的还在的一页'].sort(), `${place}: no line past its seven days was ever drawn`);
      assert.ok(one.everDrawn.every(([, href]) => href === WITHOUT), `${place}: no address was ever linked with the part`);
      await closeOptions();
    }

    /* only lines past their seven days: the last line goes, and the mark with it */
    await seed(past);
    await marked(`${place}: the mark of the lines as they were kept`, '!');
    await sleep(300);
    await forget();
    await within(`${place}: the look, with only lines past their seven days`, 30000, look());
    await keeps(`${place}: no line`, []);
    await marked(`${place}: no mark`, '');
    await sleep(300);
    assert.deepEqual(await changes(), [[]], `${place}: one write`);
    one.last = { left: (await kept()).length, changes: (await changes()).length, mark: await mark() };
    if (page) {
      await shows(`${place}: no card`, NO_LINES);
      one.last.everDrawn = await drawn();
      assert.deepEqual(one.last.everDrawn, [], `${place}: no line was ever drawn`);
      await closeOptions();
    }
    found[place] = one;
  };

  /* the worker starts: it is ended the way the browser ends it, and woken by a message that asks nothing of it.
     No options page is open. A worker that has just started has the real clock, which the lines are written by. */
  let before;
  await at('the worker starts', async () => {
    before = await stopWorker();
    assert.equal(await mark(), '!', 'with the worker stopped the mark is still what it was');
    await aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
    assert.equal(await sameWorker(before), false, 'a worker that does not know the first');
  });

  /* the browser starts; the extension is updated: the browser's own events, raised in the worker that is there */
  let word = await sameWorker();
  await at('the browser starts', () => inWorker(() => void chrome.runtime.onStartup.dispatch()));
  await at('the extension is updated', () => inWorker(() => void chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.1' })));
  /* the options page is opened, with the worker awake: the page asks the worker, which is the one that writes */
  await at('the options page is opened', () => openOptions(), { page: true });
  assert.ok(await sameWorker(word), 'one worker for the last three places: none of them was a worker starting');

  const notified = await wouldNotify();
  const alarms = await inWorker(async () => (await chrome.alarms.getAll()).map((a) => a.name));
  console.log(`# found, a list as v1.4.1 kept it, at each place the lines are looked at, interface ${lang}: ${JSON.stringify(found)}; handed to a notification ${JSON.stringify(notified)}; alarms that are set: ${JSON.stringify(alarms)}`);
  assert.deepEqual(notified, [], 'nothing is handed to a notification when a line goes');
  assert.deepEqual(alarms.filter((name) => name !== 'ke-queue'), [], 'no alarm is set for the lines: the one alarm the extension sets is for the saves that wait to be sent (extension#30)');
  await openOptions();
});

/* ---------------------------------------------------------------- 4 */

test('the options page shown again looks as it does when it is opened: with no line to go nothing changes and nothing is written; a line whose seven days ended while the page was not shown stays on it until it is shown again, then it is gone, also from what is stored, and the "!" goes with the last one (extension#73; the page is told by hand that it is hidden and shown)', T, async () => {
  await fromTheStart();
  const word = await sameWorker();
  const T1 = Date.now();
  await clockAt(T1);
  /* two lines: one a millisecond short of its seven days, one a day old */
  const first = { key: 'made-up-73-shown-first', title: '编造的先到期的一页', url: 'https://example.com/shown/first?step=2#part-3', at: T1 - SEVEN_DAYS + 1 };
  const second = { key: 'made-up-73-shown-second', url: 'https://example.com/shown/second?step=2#part-3', at: T1 - DAY };
  await seed([first, second]);
  const both = lines(row('编造的先到期的一页', first.url), row('https://example.com/shown/second', second.url));
  await options.bringToFront();
  await shows('two lines', both);
  await marked('the mark', '!');
  await sleep(300);
  /* what the page itself does from here on: every message it sends is noted, and every write of the lines it makes */
  await options.evaluate(() => {
    window.keSent = [];
    window.keWrote = 0;
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (m, ...rest) => (window.keSent.push(m?.type ?? null), send(m, ...rest));
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = (items, ...rest) => (items && 'notSaved' in items && window.keWrote++, set(items, ...rest));
    document.querySelector('#not-saved-list li').keAsItWas = true; // a line that is drawn again is another element
  });
  const page = () => options.evaluate(() => ({ asked: window.keSent.filter((m) => m === 'ke-tidy').length, wrote: window.keWrote, drawnAgain: document.querySelector('#not-saved-list li')?.keAsItWas !== true }));
  const now = async () => ({ kept: await kept(), card: await card(), mark: await mark(), changes: await changes(), ...(await page()) });
  await forget();
  const written = await sets();
  const found = {};

  /* nothing to go: hidden, shown again */
  await shownAs('hidden');
  await shownAs('visible');
  await sleep(500);
  found.nothingToGo = { ...(await now()), written: (await sets()) - written };
  assert.deepEqual(found.nothingToGo, { kept: [first, second], card: both, mark: '!', changes: [], asked: 0, wrote: 0, drawnAgain: false, written: 0 }, 'nothing changes and nothing is written');

  /* hidden; the clock moves to the first line's seven days. The page is not shown: nothing looks, the line stays. */
  await shownAs('hidden');
  await clockAt(T1 + 1);
  await sleep(500);
  found.whileHidden = { ...(await now()), written: (await sets()) - written };
  assert.deepEqual(found.whileHidden, { kept: [first, second], card: both, mark: '!', changes: [], asked: 0, wrote: 0, drawnAgain: false, written: 0 }, 'while the page is not shown the line stays: there is no timer');
  /* shown again: the line is gone from the page and from what is stored; the other line is as it was */
  await shownAs('visible');
  await shows('the line that had its seven days gone', lines(row('https://example.com/shown/second', second.url)));
  await keeps('and gone from what is stored', [second.key]);
  await sleep(300);
  found.shownAgain = { ...(await now()), written: (await sets()) - written };
  assert.deepEqual([found.shownAgain.kept, found.shownAgain.changes, found.shownAgain.mark, found.shownAgain.asked, found.shownAgain.wrote, found.shownAgain.written], [[second], [[second.key]], '!', 1, 0, 1], 'the page asked the worker once, the worker wrote once, the page wrote nothing; a line is left, so the mark stays');

  /* the last line: a millisecond short of its seven days nothing happens; at the seven days it goes, and the mark */
  await shownAs('hidden');
  await clockAt(T1 + 6 * DAY - 1);
  await shownAs('visible');
  await sleep(500);
  found.lastOneShort = { kept: (await kept()).length, mark: await mark(), changes: (await changes()).length, asked: (await page()).asked };
  assert.deepEqual(found.lastOneShort, { kept: 1, mark: '!', changes: 1, asked: 1 });
  await shownAs('hidden');
  await clockAt(T1 + 6 * DAY);
  await shownAs('visible');
  await shows('no card', NO_LINES);
  await keeps('no line', []);
  await marked('no mark', '');
  await sleep(300);
  found.last = { kept: (await kept()).length, mark: await mark(), changes: await changes(), asked: (await page()).asked, wrote: (await page()).wrote, written: (await sets()) - written, handedToANotification: await wouldNotify(), sameWorker: await sameWorker(word) };
  console.log(`# found, the options page told that it is hidden and shown again, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.last, { kept: 0, mark: '', changes: [[second.key], []], asked: 2, wrote: 0, written: 2, handedToANotification: [], sameWorker: true });
  assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
});

/* ---------------------------------------------------------------- 5 */

test('a line without a title shows its address up to the "?" (`https://example.com/reset`): nothing of the query string and nothing of what follows "#" is in the line, in its tooltip or in what its button is described by; the link goes to the whole address that is kept, and pressing it opens that; a line with a title is as it was; after "Disconnect" the lines are as they were (extension#73)', T, async () => {
  await fromTheStart();
  const WHOLE = 'https://example.com/reset?step=2&from=made-up#part-3';
  const longShown = `https://example.com/${'p'.repeat(300)}`;
  const here = `${site.url}/kept-73/opens`;
  /* [what the save has, what its line shows, where its link goes] */
  const SAVES = [
    [{ kind: 'link', url: WHOLE, entry: 'context-menu' }, 'https://example.com/reset', WHOLE],
    [{ kind: 'link', url: 'https://example.com/titled?step=2&from=made-up#part-3', title: '编造的带标题的一页', entry: 'toolbar' }, '编造的带标题的一页', 'https://example.com/titled?step=2&from=made-up#part-3'],
    [{ kind: 'link', url: 'https://example.com/reset#part-3', entry: 'context-menu' }, 'https://example.com/reset', 'https://example.com/reset#part-3'],
    [{ kind: 'link', url: 'https://example.com/plain', entry: 'context-menu' }, 'https://example.com/plain', 'https://example.com/plain'],
    [{ kind: 'link', url: `${longShown}?step=2&from=made-up#part-3`, entry: 'context-menu' }, longShown, `${longShown}?step=2&from=made-up#part-3`],
    [{ kind: 'link', url: `${here}?step=2&from=made-up#part-3`, entry: 'context-menu' }, here, `${here}?step=2&from=made-up#part-3`],
    [{ kind: 'text', text: '编造的一段字，七十三', entry: 'context-menu' }, UNTITLED[lang], null],
  ];
  await goOut(SAVES.map(([request], n) => madeUp(`shows-${n}`, { ...request, ...REFUSED })));
  const wanted = lines(...SAVES.map(([, text, link]) => row(text, link)));
  await options.bringToFront();
  await shows('the lines', wanted);
  await marked('the mark', '!');
  const all = await kept();
  /* the first line is the example of the ticket, word for word */
  assert.deepEqual((await card()).rows[0], { text: 'https://example.com/reset', link: WHOLE, button: WORDS[lang].seen });
  /* what is kept is the whole address; only what the line shows is shorter */
  assert.deepEqual(all.map((l) => l.url ?? null), SAVES.map(([, , link]) => link));
  /* every link opens in a new tab, as before, and a line without a title is still a link: the small line says so */
  const how = await options.evaluate(() => [...document.querySelectorAll('#not-saved-list li')].map((li) => [li.firstElementChild.tagName, li.firstElementChild.getAttribute('target'), li.firstElementChild.getAttribute('rel')]));
  assert.deepEqual(how, SAVES.map(([, , link]) => (link ? ['A', '_blank', 'noopener noreferrer'] : ['SPAN', null, null])));
  assert.equal(await options.locator('#not-saved-next').textContent(), NEXT_LINK[lang]);

  /* the tooltip, and what the buttons are described by: what the line shows, so nothing after the path */
  const nothingAfterThePath = (what, text) => assert.ok(text === null || !/[?#]|step=2|from=made-up|part-3/.test(text), `${what}: ${text}`);
  const before = await options.evaluate(() => [window.innerWidth, window.innerHeight]);
  const found = {};
  const NARROW = 200; // so narrow that no address fits, whatever the fonts of the machine
  for (const width of [before[0], NARROW]) {
    await options.setViewportSize({ width, height: before[1] });
    await options.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    const agree = (now) => now.every((l) => (l.tip !== null) === l.wider);
    const now = await until(`the tooltips at ${width}`, async () => { const read = await fitting(); return agree(read) ? read : null; }, 3000).catch(() => fitting());
    found[width] = now.map((l) => ({ cut: l.wider, tooltip: l.tip === null ? null : l.tip === l.text ? 'what the line shows' : l.tip }));
    for (const [n, l] of now.entries()) {
      assert.equal(l.text, SAVES[n][1], `window ${width}, line ${n}`);
      assert.equal(l.tip !== null, l.wider, `window ${width}, line ${n}: a tooltip exactly when the line is cut`);
      if (l.tip !== null) assert.equal(l.tip, l.text, `window ${width}, line ${n}: the tooltip is what the line shows`);
      nothingAfterThePath(`window ${width}, the tooltip of line ${n}`, l.tip);
    }
    assert.ok(now[4].wider && now[4].tip === longShown, `window ${width}: the long address is cut, and its tooltip ends before the "?"`);
    const told = await readOut();
    assert.deepEqual(told, SAVES.map(([, text]) => ({ role: 'button', name: WORDS[lang].seen, description: text })));
    for (const [n, b] of told.entries()) nothingAfterThePath(`window ${width}, what the button of line ${n} is described by`, b.description);
  }
  assert.ok(found[NARROW].filter((l) => l.cut).length > found[before[0]].filter((l) => l.cut).length, 'in the narrow window more lines are cut than in the wide one');
  assert.ok([0, 2, 3, 4, 5].every((n) => found[NARROW][n].cut), 'in the narrow window every line that shows an address is cut, and so has its tooltip');
  await options.setViewportSize({ width: before[0], height: before[1] });
  /* in the whole card, what follows a "?" or a "#" is nowhere but in where the links go */
  const html = await options.evaluate(() => document.getElementById('not-saved').outerHTML);
  const withoutLinks = html.replace(/ href="[^"]*"/g, '');
  assert.equal(html.match(/ href="[^"]*"/g).length, 6);
  assert.ok(!/step=2|from=made-up|part-3/.test(withoutLinks), 'the query strings and what follows "#" are only in the links');
  console.log(`# found, what the lines show, interface ${lang}: ${JSON.stringify((await card()).rows.map((r) => [r.text.length > 60 ? `${r.text.slice(0, 30)}…(${r.text.length})` : r.text, r.link && r.link.length > 90 ? `…${r.link.slice(-40)}` : r.link]))}; cut and tooltip by window width ${JSON.stringify(found)}`);

  /* pressing a line without a title goes to the whole address, in a new tab (the one line whose address is on this
     machine; no other link is pressed) */
  const link = options.locator('#not-saved-list li').nth(5).locator('a');
  assert.equal(await link.textContent(), here);
  const [opened] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await opened.waitForLoadState();
  assert.equal(opened.url(), `${here}?step=2&from=made-up#part-3`, 'the page that opens has the whole address');
  await opened.close();
  await options.bringToFront();
  assert.deepEqual(await card(), wanted, 'going there leaves the lines');

  /* "Disconnect": the lines stay, on the page and in what is stored, and the mark */
  await options.locator('#disconnect').click();
  await until('the connect view', async () => (await view()) === 'connect', 30000);
  await sleep(500);
  assert.deepEqual([await card(), await kept(), await mark()], [wanted, all, '!'], 'after "Disconnect" the lines are as they were');
  await connect();
  await sleep(300);
  assert.deepEqual([await card(), await kept(), await mark()], [wanted, all, '!'], 'and connected again');
  assert.equal((await backend.items()).length, 0, 'nothing was saved');
});

/* ---------------------------------------------------------------- 6 */

test('a hundred lines at the most, as before: with a hundred, one more save that ends takes the oldest line away; lines past their seven days go first, and the limit then takes no line that it need not (extension#73 leaves the limit of extension#31 as it was)', T, async () => {
  await fromTheStart();
  const now = Date.now();
  const hundred = (past) => Array.from({ length: 100 }, (_, n) => ({ key: `made-up-73-hundred-${n}`, title: `编造的第 ${n} 页`, url: `https://example.com/hundred/${n}?step=2`, at: n < past ? now - SEVEN_DAYS : now - DAY + n }));
  const one = (name) => madeUp(name, { kind: 'link', url: `https://example.com/hundred/${name}?step=2`, title: `编造的又一页 ${name}`, entry: 'toolbar', ...REFUSED });
  const found = {};

  /* a hundred lines, none past its seven days, and one more */
  await seed(hundred(0));
  await marked('the mark', '!');
  await until('a hundred lines on the page', async () => (await card()).rows.length === 100);
  await goOut([one('more')]);
  await until('the new line', async () => (await kept()).at(-1)?.key === keyOf('more'));
  let all = await kept();
  found.aHundredAndOneMore = { lines: all.length, first: all[0].key, last: all.at(-1).key, head: (await card()).head };
  assert.deepEqual(all.map((l) => l.key), [...hundred(0).slice(1).map((l) => l.key), keyOf('more')], 'the oldest line is gone, the others are in their order, the new one is last');
  assert.equal((await card()).head, head(100));

  /* a hundred lines of which the first two are past their seven days, and one more: the two go, and no other */
  await seed(hundred(2));
  await sleep(300);
  await goOut([one('again')]);
  await until('the new line', async () => (await kept()).at(-1)?.key === keyOf('again'));
  all = await kept();
  found.twoPastTheirSevenDays = { lines: all.length, first: all[0].key, last: all.at(-1).key };
  console.log(`# found, the limit of a hundred lines, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(all.map((l) => l.key), [...hundred(2).slice(2).map((l) => l.key), keyOf('again')], 'ninety-nine lines: the two past their seven days are gone, and the limit took none');
  await until('ninety-nine lines on the page', async () => (await card()).rows.length === 99);
  await inWorker(() => chrome.storage.local.remove('notSaved'));
  await shows('no card', NO_LINES);
  await marked('no mark', '');
});
