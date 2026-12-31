/* extension#33. A queued save that something else answers in the core's place, while the core itself can be
   reached, no longer holds up the saves behind it, and does not wait for ever: it stays first in the queue, the
   ones behind it are sent at the same look, and when it is answered so again ten minutes after the first such
   answer it is ended as a save that was not saved, with its line on the options page and the "!" on the button
   (extension#31, extension#69).
   Whether the core can be reached is asked with GET /v1/meta, without a credential, once a look at the most, right
   after the first answer that is not the core's. Only the core's own answer to it makes the save one that is held
   up alone. When that is not the core's either, the whole way is closed (a network that wants a sign-in first, a
   gateway's page for everything): the whole queue stops there, as it does without a network, no time is kept and
   nothing is ended.

   Before, such a save stopped every look at the queue: while the same answer came for it, nothing behind it was
   ever sent, and nothing was ever said.

   In a real Chromium with the unpacked test build, against the fake core on this machine. In cases 2 to 6 only the
   save of one address is answered by what stands in front (`onlyFor`), or every save (`forEverySave`); every other
   request reaches the core, GET /v1/meta too. In case 7, and in the second half of case 8, everything under /v1/
   is answered by what stands in front.

     1  control: the core itself answers, a press says saved
     2  three saves wait and the first is answered by something that is not the core (a 4xx page, a 2xx page, a 400
        without a body): the two behind it are sent right after it, each under its own key, and are saved; it stays
        first, with the time of that answer; nothing is said; at the next look it goes again under its key and the
        time is what it was; once the core answers, it is saved
     3  ten minutes: with that time put back nine and a half minutes, the save is sent again and waits on; put back
        ten minutes, it is sent once more and ended: one line, the "!", and the sentence with the words that were
        there before (`why_status`); nothing of it is at the core; "Got it" takes line and mark away
     4  a 5xx still stops the whole queue, and so does no answer at all: the save behind is never sent, nothing is
        ended however long ago that time is, and once the core answers both are saved
     5  the core's 409 to the first: it keeps its two minutes and is not sent again; the one behind it is saved
     6  the save that is held up alone meets, inside its ten minutes, a stretch in which the whole queue stops (a 5xx
        to every save, then no answer at all): the stretch ends nothing and moves no time; answered as before when
        it is over, the save waits on; with the ten minutes over during another such stretch, it is still not ended
        by the 5xx, and is ended by the next answer that is not the core's
     7  the whole way is closed: every save and GET /v1/meta are answered by something that is not the core (a 4xx
        page, a 2xx page). At every look the first save and one GET /v1/meta go out and nothing else, with three
        saves waiting and with five; no time is kept; a save whose ten minutes are long over is not ended; nothing
        is said, no line, no "!"; once the core answers, all five are saved in the order they were pressed, each
        whole, the text that was selected on one of the pages too
     8  a press that is answered by a 2xx that is not the core's: with the core answering GET /v1/meta the save
        waits with the time of the press; ten minutes after it, it waits on while no save has got the core's own
        answer since (extension#110), and is ended once one has; with GET /v1/meta answered by the same page it
        waits without a time, a look keeps none, and once the core answers it is saved

   extension#110. GET /v1/meta answered by the core shows that a GET gets through, not that a save does. A save
   whose ten minutes are over is ended only when a save has got the core's own answer since it was first held up.

     9  the core answers GET /v1/meta and every save is answered by somebody else's page, for longer than ten
        minutes: no save is ended, nothing is said, no line, no "!"; every save is still sent at every look, in
        its order; once the saves get through again, all are saved in the order they were pressed, each whole,
        the selected text too

   extension#109. In cases 2 to 9 every look at the queue is started by the case (`wake`: an `online` event in the
   worker). None of them would notice a worker that no longer looks again by itself after a look that passed a save
   over: with the end of `flush` (src/lib/queue.ts) saying 'empty' in place of 'later' for such a look, all of them
   pass.

    10  after a look that passed the first save over and saved the one behind it, the case wakes nothing: no
        `online`, no press. The timer the worker asked for when that look was over starts the next look, and that
        one's timer the one after it; the first save goes out once at each, under its key, with the time it had,
        and nothing is said; once the core answers, a look the worker started itself saves it, and no timer is
        asked for after that

   No case waits ten minutes: the time kept with the save is put back in what is stored, as the cases of the 409
   give-up put the count of 409s where five of them leave it (tests/e2e/not-saved-lines.test.mjs). The moment a
   save last got the core's own answer is kept too, and is put back with it when it has to be (`putBack`).

   No case waits twenty seconds either. In case 10 only, the worker's `setTimeout` is wrapped (`OWN_TIMERS`): a
   timer asked for with exactly the twenty seconds the worker leaves between two looks (src/background.ts,
   RETRY_MS) is started with 300 ms in their place, and no other timer is touched. It is still the worker that asks
   for it, and the browser that starts it and calls the worker's own function when it comes due; the case counts
   both. A press that queues asks for those twenty seconds too (`waits`), and by asking takes away the timer that
   was under way, whichever case left it. The timers the presses of case 10 ask for are counted and not started:
   after the presses no timer of the worker's is under way, and a look after the one the case wakes can only be
   owed to a timer that a look asked for.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). Made-up titles and
   addresses only; nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 90000 };
const TEN_MINUTES = 10 * 60 * 1000;
const TWO_MINUTES = 2 * 60 * 1000;
/** how long a mark that says one sentence stays (src/background.ts, MARK_MS); the "!" of a line stays past it */
const MARK_MS = 5000;
/** how long the worker leaves between two looks at the queue while something waits (src/background.ts, RETRY_MS) */
const RETRY_MS = 20000;
/** case 10: what a timer asked for with that wait is started with in its place */
const SHORT_MS = 300;
/* The words that were there before this ticket, by the language of the build: the reason this extension gives
   when an answer brought none (extension#44), the head of the lines and their button (extension#31), and the
   options page's line while a save waits for the core (extension#13) or for the network. */
const WHY = { zh: 'KeepEssence 那边出了点问题，过一会儿再试。', en: 'something went wrong at KeepEssence. Try again in a moment.' };
const HEAD = { zh: '有 1 条没存进去：', en: '1 not saved:' };
const SEEN = { zh: '知道了', en: 'Got it' };
let backend, site, context, id, options, lang, profile;
let coreStopped = false;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];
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
const queue = async () => (await stored('queue')) ?? [];
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const atTheCore = async (pageUrl) => (await backend.items()).filter((i) => i.url === pageUrl);
/** the saves that reached this machine's port for one address, in the order they came: the key each came under */
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => r.headers['idempotency-key']);
/** every save that came since request number `from`: [address, key] */
const savesSince = (from) => backend.fake.state.requests.slice(from).filter((r) => r.method === 'POST' && r.path === '/v1/items').map((r) => [r.body?.url, r.headers['idempotency-key']]);
/** What this browser asked since request number `from`, in the order it came: its saves and its GET /v1/meta, each
    as [method, path, the address of the save, its key, whether a credential came with it]. (What the cases ask the
    core themselves, to see what is there, is another path.) */
const askedSince = (from) =>
  backend.fake.state.requests
    .slice(from)
    .filter((r) => (r.method === 'POST' && r.path === '/v1/items') || r.path === '/v1/meta')
    .map((r) => [r.method, r.path, r.body?.url ?? null, r.headers['idempotency-key'] ?? null, 'authorization' in r.headers]);
/** GET /v1/meta as it is asked to find out whether the core can be reached: no credential, no key */
const META_ASKED = ['GET', '/v1/meta', null, null, false];
const saveOf = (p) => ['POST', '/v1/items', p.url, p.key, true];
const metasSince = (from) => askedSince(from).filter(([, path]) => path === '/v1/meta').length;
/** what was saved of these pages, as the core keeps it: the request of each, in the order they arrived (read from
    the fake core itself, so that it can be read while what stands in front answers everything) */
const keptAtTheCore = (pages) => backend.fake.state.items.filter((i) => pages.some((p) => p.url === i.request.url)).map((i) => i.request);

async function stopTheCore() {
  await backend.stop();
  coreStopped = true;
}
async function startTheCore() {
  if (!coreStopped) return;
  await backend.restart();
  coreStopped = false;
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
/** every sentence the page shows during `ms`, in the order they came */
async function sentences(page, ms) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    for (const text of await page.locator('#keepessence-toast .text').allTextContents()) if (!seen.includes(text)) seen.push(text);
  }
  return seen;
}

/** The mark on the button, for the whole button. Read from the options page (an extension's page may ask too), so
    that reading it never wakes the worker. */
const mark = () => options.evaluate(() => chrome.action.getBadgeText({}));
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
const NO_LINES = { seen: false, head: '', rows: [] };
const queuedLine = async () => (await options.locator('#queued-line').textContent()) ?? '';
/** the line of the options page about what waits says this (the page follows what is stored, a moment later) */
const lineSays = (wanted, what) => until(what, async () => (await queuedLine()) === wanted, 8000).catch(async () => assert.equal(await queuedLine(), wanted, what));

/* ---------------------------------------------------------------- what answers in the core's place */

/* not the core's: no `error.code`, and no success of the core's */
const A_403_PAGE = { status: 403, body: '<html><body><h1>403 Forbidden</h1><p>A page that is nobody\'s answer to the request.</p></body></html>' }; // text/html
const A_200_PAGE = { status: 200, body: '<html><body><h1>One moment</h1><p>A page that is nobody\'s answer to the request.</p></body></html>' }; // text/html
const A_BARE_400 = { status: 400, body: '', type: 'text/plain' };
const NOT_THE_CORE = [
  ["a 4xx that is somebody else's page (403)", A_403_PAGE, 'a-403-page'],
  ["a 2xx that is not the core's success (200, a page)", A_200_PAGE, 'a-200-page'],
  ['a 400 without a body', A_BARE_400, 'a-bare-400'],
];
/* the core's own, as the contract writes an error: with `error.code` */
const CORE_503 = { status: 503, body: JSON.stringify({ error: { code: 'unavailable', message: 'A made-up sentence of the core.' } }), type: 'application/json; charset=utf-8' };
const CORE_409 = { status: 409, body: JSON.stringify({ error: { code: 'conflict', message: 'A made-up sentence of the core.' } }), type: 'application/json; charset=utf-8' };
const isSave = (method, path) => method === 'POST' && path === '/v1/items';
/** `answer` comes back for the save of this address, and for nothing else: every other request reaches the core.
    The fake core has noted the request by the time it asks (dev/fake-core.mjs), so the last one noted is the one
    asked about. */
const onlyFor = (answer, pageUrl) => ({ ...answer, where: (method, path) => isSave(method, path) && backend.fake.state.requests.at(-1)?.body?.url === pageUrl });
/** `answer` comes back for every save, and for nothing else */
const forEverySave = (answer) => ({ ...answer, where: isSave });

/** the paragraph of the page is selected, so that a press saves the page with these words; returns them */
const selectTheParagraph = async (page) =>
  (
    await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('#para'));
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      return String(sel);
    })
  ).trim();

/** These pages are pressed while nothing comes back, so each waits in the queue, in the order they were pressed (the
    ordinary way into it). `inFront` is in place before the core answers again, so that no look at the queue finds
    the core without it. Returns each page with its address, its title and the key its save was given.
    `select`: the names of the pages whose paragraph is selected before the press (such a page has `text`).
    `behind`: the pages that wait already, which these join.
    `heard` of what is returned: how many requests the core had heard when it began to answer again. */
async function waiting(names, inFront, { select = [], behind = [] } = {}) {
  const pages = [];
  await stopTheCore();
  try {
    for (const name of names) {
      const url = `${site.url}/${name}`;
      const page = await context.newPage();
      await page.goto(url);
      const text = select.includes(name) ? await selectTheParagraph(page) : null;
      await press(page);
      const kept = await until(`${name} to be queued`, async () => (await queue()).find((q) => q.request.url === url));
      pages.push({ url, page, title: await page.title(), key: kept.key, ...(text === null ? {} : { text }) });
    }
    backend.fake.state.inFront = inFront;
    pages.heard = backend.fake.state.requests.length;
  } finally {
    await startTheCore();
  }
  assert.deepEqual((await queue()).map((q) => q.request.url), [...behind, ...pages].map((p) => p.url), 'they wait in the order they were pressed');
  return pages;
}
const closeAll = async (pages) => {
  for (const p of pages) await p.page.close().catch(() => {});
};

/** In the worker: the time kept with the save of each of these addresses is put `back` back in what is stored.
    Returns the time now kept with them, or null when one of them has left the queue.
    extension#110: the moment a save last got the core's own answer is kept too (`lastCoreSaveAt`, in memory for as
    long as the browser runs), and whether a save is ended depends on which of the two is the earlier. Putting the one back must not turn them around: when
    no save has reached the core since these were first held up, the moment is put back as well, to just before the
    time now kept. When one has, the moment stays where it is: it is later than that time before and after. */
const putBack = async ([urls, back]) => {
  const { queue = [] } = await chrome.storage.local.get('queue');
  const { lastCoreSaveAt: moment } = await chrome.storage.session.get('lastCoreSaveAt');
  const these = queue.filter((q) => urls.includes(q.request.url));
  if (these.length < urls.length) return null;
  const to = Date.now() - back;
  const reachedSince = Number.isFinite(moment) && these.every((e) => Number.isFinite(e.notCoreSince) && moment >= e.notCoreSince);
  for (const e of these) e.notCoreSince = to;
  if (Number.isFinite(moment) && !reachedSince && moment >= to) await chrome.storage.session.set({ lastCoreSaveAt: to - 1 });
  await chrome.storage.local.set({ queue });
  return to;
};

/** The ten minutes are not waited out: the time kept with the save of this address is put `ago` back in what is
    stored (`putBack`), and the queue is looked at until the save was sent once more. A look that was under way when
    the time was put back may write the time it had read over it: then it is put back again. Returns the save as it
    then waits, or null when it has left the queue. */
async function lookedAtWithItsTimePutBack(pageUrl, ago) {
  for (let round = 0; round < 5; round++) {
    const wanted = await inWorker(putBack, [[pageUrl], ago]);
    if (wanted === null) return null;
    const sent = savesOf(pageUrl).length;
    await wake();
    await until('the save to be sent once more', () => savesOf(pageUrl).length > sent);
    await sleep(500); // the look that sent it writes what is left
    const now = (await queue()).find((q) => q.request.url === pageUrl);
    if (!now) return null;
    if (now.notCoreSince === wanted) return now;
  }
  throw new Error('the time that was put back was written over five times');
}

/** The same for saves that are held up together: the time of each is put `ago` back, and the queue is looked at
    until each of them was sent once more. Returns the queue as it then is. */
async function lookedAtWithTheirTimesPutBack(pages, ago) {
  for (let round = 0; round < 5; round++) {
    const wanted = await inWorker(putBack, [pages.map((p) => p.url), ago]);
    if (wanted === null) return queue();
    const sent = pages.map((p) => savesOf(p.url).length);
    await wake();
    await until('each of them to be sent once more', () => pages.every((p, i) => savesOf(p.url).length > sent[i]));
    await sleep(500); // the look that sent them writes what is left
    const now = await queue();
    const theirs = now.filter((q) => pages.some((p) => p.url === q.request.url));
    if (theirs.length < pages.length || theirs.every((q) => q.notCoreSince === wanted)) return now;
  }
  throw new Error('the times that were put back were written over five times');
}

/** every case starts from the same place: the core answers, connected, nothing waiting, no line, no mark */
async function fromTheStart() {
  backend.fake.state.inFront = null;
  await startTheCore();
  await until(
    'nothing to wait and no line',
    async () => {
      await inWorker(() => chrome.storage.local.remove(['queue', 'notSaved']));
      await sleep(400); // a look at the queue that was under way may have written it back
      return (await queue()).length === 0 && ((await stored('notSaved')) ?? []).length === 0;
    },
    20000,
  );
  assert.equal(await view(), 'connected');
  await until('no mark', async () => (await mark()) === '', 8000);
  await until('no card', async () => JSON.stringify(await card()) === JSON.stringify(NO_LINES), 8000);
  await inWorker(() => chrome.storage.session.remove('keWouldNotify'));
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext33-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  /* connected, as a user's browser is */
  const code = await until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));
  assert.equal((await backend.approve(code)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   site, the core, the profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.inFront = null;
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('control: with the core itself answering, a press says saved and the item is at the core', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  assert.equal(await word('why_status'), WHY[lang], 'the words of this build for a reason are the ones that were there');
  const pageUrl = `${site.url}/control-33`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  await press(page);
  const seen = await sentences(page, 2500);
  await page.close();
  assert.deepEqual(seen, [say('saved')]);
  assert.equal((await atTheCore(pageUrl)).length, 1);
});

/* ---------------------------------------------------------------- 2 */

for (const [what, answer, slug] of NOT_THE_CORE) {
  test(`three saves wait and the first is answered by ${what}: the two behind it are sent right after it, each under its own key, and are saved; it stays first in the queue with the time of that answer, and nothing is said; at the next look it goes again under its key; once the core answers, it is saved (extension#33)`, T, async () => {
    await fromTheStart();
    const names = [`first-behind-${slug}`, `second-behind-${slug}`, `third-behind-${slug}`];
    const pages = await waiting(names, onlyFor(answer, `${site.url}/${names[0]}`));
    const [first, second, third] = pages;
    try {
      const from = backend.fake.state.requests.length;
      const asked = Date.now();
      await wake();
      await until('the two behind it to arrive', async () => (await atTheCore(second.url)).length === 1 && (await atTheCore(third.url)).length === 1);
      await sleep(500); // the look that sent them writes what is left
      const sent = savesSince(from);
      const left = await queue();
      const line = await queuedLine();
      const said = [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
      console.log(`# found, ${what}, interface ${lang}: sent ${JSON.stringify(sent.map(([u]) => u.split('/').pop()))}; left in the queue ${JSON.stringify(left.map((q) => [q.request.url.split('/').pop(), q.reached, typeof q.notCoreSince]))}; at the core: first ${(await atTheCore(first.url)).length}, second ${(await atTheCore(second.url)).length}, third ${(await atTheCore(third.url)).length}; options page ${JSON.stringify(line)}`);
      assert.deepEqual(sent.slice(0, 3), [[first.url, first.key], [second.url, second.key], [third.url, third.key]], 'the three go out one after the other, oldest first, each under the key it was given at the press');
      assert.ok(sent.slice(3).every(([u, k]) => u === first.url && k === first.key), `nothing else was sent but the first once more: ${JSON.stringify(sent.slice(3))}`);
      assert.deepEqual(askedSince(from).slice(0, 4), [saveOf(first), META_ASKED, saveOf(second), saveOf(third)], 'right after the first was answered so, the core is asked GET /v1/meta, once, without a credential and without a key; it answers, and the look goes on with the two behind');
      assert.equal((await atTheCore(first.url)).length, 0, 'the core never got the first');
      assert.deepEqual(left.map((q) => [q.key, q.request.url, q.reached]), [[first.key, first.url, true]], 'the first is left, alone, marked as answered');
      assert.ok(Number.isFinite(left[0].notCoreSince) && left[0].notCoreSince >= asked - 1000 && left[0].notCoreSince <= Date.now() + 1000, `the time of that answer is kept with it: ${left[0].notCoreSince}`);
      await lineSays(await word('opt_queued_busy', '1'), 'the options page: one waits, and not for the network');
      assert.deepEqual(said, [[], [], '', NO_LINES], 'nothing is said: no notification, no line, no mark');

      /* the next look: the first goes again, as it was; the time of the first answer is not moved */
      const before = savesOf(first.url).length;
      await wake();
      await until('the first to be sent again', () => savesOf(first.url).length > before);
      await sleep(500);
      assert.ok(savesOf(first.url).every((k) => k === first.key), 'always under its key');
      assert.deepEqual([savesOf(second.url), savesOf(third.url)], [[second.key], [third.key]], 'the two behind it went out once');
      assert.deepEqual(await queue(), left, 'it waits as it did: the same key, the same request, the same time');
      /* since the core began to answer again: every look sent the first once, and asked the core once */
      await until('the core to have been asked GET /v1/meta once for every look that sent the first', () => metasSince(pages.heard) === savesOf(first.url).length, 5000).catch(() => assert.equal(metasSince(pages.heard), savesOf(first.url).length, 'GET /v1/meta once a look'));

      /* the core answers: it is saved, and nothing is said */
      backend.fake.state.inFront = null;
      await wake();
      await until('the first to arrive', async () => (await atTheCore(first.url)).length === 1);
      await until('the queue to be empty', async () => (await queue()).length === 0);
      assert.deepEqual([await wouldNotify(), (await stored('notSaved')) ?? [], await mark()], [[], [], '']);
      assert.deepEqual(backend.fake.state.items.map((i) => i.request.url).filter((u) => pages.some((p) => p.url === u)), [second.url, third.url, first.url], 'at the core: the two that were behind it first, then it');
    } finally {
      backend.fake.state.inFront = null;
      await closeAll(pages);
    }
  });
}

/* ---------------------------------------------------------------- 3 */

test('ten minutes after the first answer that was not the core\'s: nine and a half minutes after it the save is sent again and waits on; at ten minutes it is sent once more and ended, with one line on the options page, the "!" on the button and the sentence with the words that were there before; nothing of it is at the core; "Got it" takes the line and the mark away (extension#33)', T, async () => {
  await fromTheStart();
  const pages = await waiting(['ten-minutes-first', 'ten-minutes-behind'], onlyFor(A_403_PAGE, `${site.url}/ten-minutes-first`));
  const [first, behind] = pages;
  try {
    await wake();
    await until('the one behind it to arrive', async () => (await atTheCore(behind.url)).length === 1);
    await until('the first to be left alone, with its time', async () => {
      const q = await queue();
      return q.length === 1 && Number.isFinite(q[0].notCoreSince);
    });

    /* nine and a half minutes: sent again, and it waits on */
    const early = await lookedAtWithItsTimePutBack(first.url, TEN_MINUTES - 30000);
    const beforeTheEnd = [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
    assert.ok(early, 'half a minute before the ten minutes are over it still waits');
    assert.deepEqual([early.key, early.reached], [first.key, true]);
    assert.deepEqual(beforeTheEnd, [[], [], '', NO_LINES], 'and nothing is said');

    /* ten minutes: sent once more, and ended */
    const sentBefore = savesOf(first.url).length;
    const askedBefore = metasSince(0);
    const ended = await lookedAtWithItsTimePutBack(first.url, TEN_MINUTES + 1000);
    const came = Date.now();
    assert.equal(ended, null, 'it has left the queue');
    assert.equal(metasSince(0) - askedBefore, 1, 'the look that ended it asked the core GET /v1/meta, once, and the core answered: only so does that answer end the save');
    await until('the line', async () => (await card()).rows.length === 1, 10000);
    const [shown, kept, notified, left] = [await card(), await stored('notSaved'), await wouldNotify(), await queue()];
    console.log(`# found, ten minutes, interface ${lang}: sent ${savesOf(first.url).length - sentBefore} time(s) more; the page ${JSON.stringify(shown)}; kept ${JSON.stringify(kept.map((l) => Object.keys(l).sort()))}; handed to a notification ${JSON.stringify(notified)}; the mark ${JSON.stringify(await mark())}; in the queue ${left.length}`);
    assert.equal(savesOf(first.url).length, sentBefore + 1, 'it was sent once more, and that answer ended it');
    assert.ok(savesOf(first.url).every((k) => k === first.key), 'every time under its key');
    assert.deepEqual(left, [], 'nothing waits');
    assert.deepEqual(shown, { seen: true, head: HEAD[lang], rows: [{ text: first.title, link: first.url, button: SEEN[lang] }] }, 'one line, as for every save that was not saved: its title, a link to its page, the button');
    assert.equal(shown.head, await word('opt_not_saved', '1'));
    assert.deepEqual(kept.map((l) => [l.key, l.title, l.url, Object.keys(l).sort().join()]), [[first.key, first.title, first.url, 'at,key,title,url']], 'what is kept of it: what it is called and where it was pressed');
    assert.deepEqual(notified, [say('failed').replace('{reason}', WHY[lang])], 'said once, outside the page, with the words that were there before for a reason');
    assert.equal(await mark(), '!');
    assert.equal((await atTheCore(first.url)).length, 0, 'nothing of it was saved');
    assert.equal((await atTheCore(behind.url)).length, 1, 'the one behind it was, long before');

    /* another look: no second line and no second sentence; and the mark is the one that stays (extension#31) */
    await wake();
    await sleep(Math.max(0, MARK_MS + 1000 - (Date.now() - came)));
    assert.deepEqual([(await card()).rows.length, (await wouldNotify()).length, await mark()], [1, 1, '!'], `one line, said once, and the mark is there ${Date.now() - came} ms after it came`);

    await options.locator('#not-saved-list li').nth(0).locator('button').click();
    await until('the line and the mark to go', async () => JSON.stringify(await card()) === JSON.stringify(NO_LINES) && (await mark()) === '', 10000);
  } finally {
    backend.fake.state.inFront = null;
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 4 */

test('a 5xx to the first save still stops the whole queue, and so does no answer at all: the save behind it is never sent, and nothing is ended, however long ago something else answered the first; once the core answers, both are saved (extension#33)', T, async () => {
  await fromTheStart();
  const pages = await waiting(['stops-first', 'stops-behind'], forEverySave(CORE_503));
  const [first, behind] = pages;
  const asIs = async () => [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
  try {
    /* 503, at two looks */
    for (let look = 1; look <= 2; look++) {
      const before = savesOf(first.url).length;
      await wake();
      await until(`the first to be sent, look ${look}`, () => savesOf(first.url).length > before);
      await sleep(500);
    }
    let left = await queue();
    console.log(`# found, 503 to every save, interface ${lang}: the first was sent ${savesOf(first.url).length} time(s), the one behind it ${savesOf(behind.url).length}; in the queue ${JSON.stringify(left.map((q) => [q.request.url.split('/').pop(), q.reached, 'notCoreSince' in q]))}`);
    assert.deepEqual(savesOf(behind.url), [], 'the one behind it was not sent');
    assert.deepEqual(left.map((q) => [q.key, q.reached, 'notCoreSince' in q]), [[first.key, true, false], [behind.key, undefined, false]], 'both wait, in their order; a 5xx sets no time');

    /* as if something else had answered the first eleven minutes ago: a 503 now does not end it */
    assert.ok(await lookedAtWithItsTimePutBack(first.url, TEN_MINUTES + 60000), 'answered 503 eleven minutes after that time: it waits on');
    assert.deepEqual(savesOf(behind.url), [], 'and the one behind it is still not sent');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said');

    /* no answer at all: both wait on, for the network now, and nothing is ended */
    backend.fake.state.inFront = null;
    await stopTheCore();
    await until('the queue to wait for the network', async () => {
      await wake();
      await sleep(300);
      return (await queue()).every((q) => q.reached === undefined);
    });
    left = await queue();
    assert.deepEqual(left.map((q) => [q.key, q.reached]), [[first.key, undefined], [behind.key, undefined]], 'both wait, in their order');
    assert.ok(Date.now() - left[0].notCoreSince >= TEN_MINUTES, 'the time kept with the first is still more than ten minutes back');
    await lineSays(await word('opt_queued', '2'), 'the options page: two wait, for the network');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said');

    /* the core answers: both are saved, the first too, however late */
    await startTheCore();
    await wake();
    await until('both to arrive', async () => (await atTheCore(first.url)).length === 1 && (await atTheCore(behind.url)).length === 1);
    await until('the queue to be empty', async () => (await queue()).length === 0);
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'saved is saved: nothing is said');
    assert.deepEqual(backend.fake.state.items.map((i) => i.request.url).filter((u) => pages.some((p) => p.url === u)), [first.url, behind.url], 'in the order they were pressed');
  } finally {
    backend.fake.state.inFront = null;
    await startTheCore();
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 5 */

test('the core answers 409 to the first save: it keeps its own two minutes and is not sent again before them; the one behind it does not wait with it and is saved (extension#33)', T, async () => {
  await fromTheStart();
  const pages = await waiting(['busy-first', 'busy-behind'], onlyFor(CORE_409, `${site.url}/busy-first`));
  const [first, behind] = pages;
  try {
    const asked = Date.now();
    await wake();
    await until('the one behind it to arrive', async () => (await atTheCore(behind.url)).length === 1);
    await sleep(500);
    /* looked at twice more: before its two minutes are over it is not sent */
    for (let look = 0; look < 2; look++) {
      await wake();
      await sleep(400);
    }
    const left = await queue();
    console.log(`# found, 409 to the first, interface ${lang}: the first was sent ${savesOf(first.url).length} time(s), the one behind it ${savesOf(behind.url).length}; in the queue ${JSON.stringify(left.map((q) => [q.request.url.split('/').pop(), q.busy?.times, q.reached, 'notCoreSince' in q]))}`);
    assert.deepEqual([savesOf(first.url), savesOf(behind.url)], [[first.key], [behind.key]], 'each was sent once: the first is not sent again before its two minutes');
    assert.deepEqual(left.map((q) => [q.key, q.busy?.times, q.reached, 'notCoreSince' in q]), [[first.key, 1, true, false]], 'the first waits, alone, answered 409 once; a 409 sets no time of the other kind');
    assert.ok(left[0].busy.until >= asked + TWO_MINUTES - 1000 && left[0].busy.until <= Date.now() + TWO_MINUTES, `not before two minutes after the 409: ${left[0].busy.until - asked} ms after the look was asked for`);
    assert.equal((await atTheCore(first.url)).length, 0);
    assert.deepEqual([await wouldNotify(), (await stored('notSaved')) ?? [], await mark()], [[], [], ''], 'nothing is said');
  } finally {
    backend.fake.state.inFront = null;
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 6 */

test('the first save is answered by a page, and inside its ten minutes the whole queue stops for a while (a 5xx to every save, then no answer at all): the stretch ends nothing and leaves the time of the first answer as it was; answered by the page again when it is over, the save waits on; with the ten minutes over during another such stretch the 5xx still does not end it, and the next answer that is not the core\'s does, with one line (extension#33)', T, async () => {
  await fromTheStart();
  const pages = await waiting(['stretch-first', 'stretch-behind'], onlyFor(A_403_PAGE, `${site.url}/stretch-first`));
  const [first, behind] = pages;
  const asIs = async () => [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
  const waits = async () => (await queue()).map((q) => [q.key, q.reached, q.notCoreSince]);
  /** the queue is looked at, and the first save was sent once more */
  const lookedAt = async (what) => {
    const before = savesOf(first.url).length;
    await wake();
    await until(what, () => savesOf(first.url).length > before);
    await sleep(500); // the look that sent it writes what is left
  };
  try {
    await wake();
    await until('the one behind it to arrive', async () => (await atTheCore(behind.url)).length === 1);
    const since = await until('the first to be left alone, with its time', async () => {
      const q = await queue();
      return q.length === 1 && Number.isFinite(q[0].notCoreSince) ? q[0].notCoreSince : null;
    });

    /* the stretch. First a 503 to every save: the first waits on, for the core now, and its time is not moved */
    backend.fake.state.inFront = forEverySave(CORE_503);
    await lookedAt('the first to be sent into the 503');
    assert.deepEqual(await waits(), [[first.key, true, since]], 'a 503: it waits on, with the time of the first answer');
    /* then nothing comes back at all: it waits for the network, and its time is not moved */
    await stopTheCore();
    backend.fake.state.inFront = onlyFor(A_403_PAGE, first.url); // in place before the core answers again
    await until('the queue to wait for the network', async () => {
      await wake();
      await sleep(300);
      return (await queue()).every((q) => q.reached === undefined);
    });
    assert.deepEqual(await waits(), [[first.key, undefined, since]], 'no answer: it waits on, with the time of the first answer');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'the stretch ended nothing and nothing was said');

    /* over, and the page answers the first again. Its ten minutes are not over: it waits on, and the time is the first one */
    await startTheCore();
    await lookedAt('the first to be sent again once the core is back');
    assert.deepEqual(await waits(), [[first.key, true, since]], 'answered as before inside its ten minutes: it waits on, and the time is not started again');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said');

    /* another stretch, and the ten minutes are over while it lasts: the 503 does not end the save */
    backend.fake.state.inFront = forEverySave(CORE_503);
    const stillThere = await lookedAtWithItsTimePutBack(first.url, TEN_MINUTES + 1000);
    assert.ok(stillThere, 'answered 503 after its ten minutes: it waits on');
    assert.deepEqual([stillThere.key, stillThere.reached], [first.key, true]);
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'and nothing is said');

    /* over: the next answer that is not the core's ends it */
    const sentBefore = savesOf(first.url).length;
    backend.fake.state.inFront = onlyFor(A_403_PAGE, first.url);
    await wake();
    await until('the line', async () => (await card()).rows.length === 1, 10000);
    const [shown, kept, notified, left] = [await card(), await stored('notSaved'), await wouldNotify(), await queue()];
    console.log(`# found, a stretch in which the whole queue stops, interface ${lang}: the first was sent ${savesOf(first.url).length} time(s) in all, ${savesOf(first.url).length - sentBefore} of them after the second stretch; the page ${JSON.stringify(shown)}; handed to a notification ${JSON.stringify(notified)}; the mark ${JSON.stringify(await mark())}; in the queue ${left.length}`);
    assert.equal(savesOf(first.url).length, sentBefore + 1, 'it was sent once more, and that answer ended it');
    assert.ok(savesOf(first.url).every((k) => k === first.key), 'every time under its key');
    assert.deepEqual(left, [], 'nothing waits');
    assert.deepEqual(shown, { seen: true, head: HEAD[lang], rows: [{ text: first.title, link: first.url, button: SEEN[lang] }] }, 'one line');
    assert.deepEqual(kept.map((l) => [l.key, l.title, l.url]), [[first.key, first.title, first.url]]);
    assert.deepEqual(notified, [say('failed').replace('{reason}', WHY[lang])], 'said once, with the words that were there before for a reason');
    assert.equal(await mark(), '!');
    assert.equal((await atTheCore(first.url)).length, 0, 'nothing of it was saved');
    assert.deepEqual(savesOf(behind.url), [behind.key], 'the one behind it went out once, at the first look, and was saved then');
  } finally {
    backend.fake.state.inFront = null;
    await startTheCore();
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 7 */

for (const [what, answer, slug] of NOT_THE_CORE.slice(0, 2)) {
  test(`the whole way to the core is closed: every save and GET /v1/meta are answered by ${what}. The whole queue stops at its first save, as it does without a network: at every look the first save and one GET /v1/meta go out and nothing else, with three saves waiting and with five; no time is kept, and a save whose ten minutes are long over is not ended; nothing is said, no line, no "!"; once the core answers, all five are saved in the order they were pressed, each whole, the selected text too (extension#33)`, T, async () => {
    await fromTheStart();
    await until('the rules the core served to be kept (a press with selected text is held to them)', async () => Boolean((await stored('meta'))?.meta?.shared_rules?.secret_like));
    const closed = { ...answer }; // no `where`: everything under /v1/ is answered with it, GET /v1/meta too
    const asIs = async () => [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
    /** what this browser asked since `from`, read when no look is half way: every look is a pair (when it is not,
        the list is taken as it is, and the case says what is wrong with it) */
    const askedAtWholeLooks = async (from) => {
      await until('the look that is under way to be over', () => askedSince(from).length % 2 === 0, 5000).catch(() => {});
      return askedSince(from);
    };
    const names = [`closed-first-${slug}`, `closed-selected-${slug}`, `closed-third-${slug}`];
    const three = await waiting(names, closed, { select: [names[1]] });
    let pages = three;
    try {
      const [first, selected, third] = three;
      /** the queue is looked at: the first save was sent once more, and the core was asked after it */
      const lookedAt = async (from, what) => {
        const before = askedSince(from).length;
        await wake();
        await until(what, () => askedSince(from).length >= before + 2);
        await sleep(500); // the look writes what is left
      };
      /** nothing but this, look after look: the first save under its key, then GET /v1/meta */
      const onlyTheFirstAndTheQuestion = (list) => list.map((_, i) => (i % 2 ? META_ASKED : saveOf(first)));

      /* three wait */
      await lookedAt(three.heard, 'the first look with three waiting');
      await lookedAt(three.heard, 'the second look with three waiting');
      const withThree = await askedAtWholeLooks(three.heard);
      let left = await queue();
      assert.ok(withThree.length >= 4, `two looks at the least: ${withThree.length} requests`);
      assert.deepEqual(withThree, onlyTheFirstAndTheQuestion(withThree), 'with three waiting, two requests a look: the first save under its key, then GET /v1/meta without a credential and without a key; the two behind it are not sent');
      assert.deepEqual(left.map((q) => [q.key, q.reached, 'notCoreSince' in q]), [[first.key, true, false], [selected.key, undefined, false], [third.key, undefined, false]], 'the three wait, in their order, and no time is kept with any of them');
      await lineSays(await word('opt_queued_busy', '3'), 'the options page says what it said before this ticket: three wait');
      assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said: no notification, no line, no mark');

      /* two more join: a look is still those two requests */
      const two = await waiting([`closed-fourth-${slug}`, `closed-fifth-${slug}`], closed, { behind: three });
      pages = [...three, ...two];
      const asPressed = new Map((await queue()).map((q) => [q.key, q.request]));
      assert.equal(asPressed.get(selected.key).text, selected.text, 'the page that was pressed with words selected waits with those words');
      assert.ok(selected.text.length > 20, 'and they are a paragraph');
      await lookedAt(two.heard, 'the first look with five waiting');
      await lookedAt(two.heard, 'the second look with five waiting');
      const withFive = await askedAtWholeLooks(two.heard);
      left = await queue();
      assert.ok(withFive.length >= 4, `two looks at the least: ${withFive.length} requests`);
      assert.deepEqual(withFive, onlyTheFirstAndTheQuestion(withFive), 'with five waiting, the same two requests a look, and not one more');
      assert.deepEqual(left.map((q) => [q.key, q.reached, 'notCoreSince' in q]), [[first.key, true, false], ...pages.slice(1).map((p) => [p.key, undefined, false])], 'the five wait, in their order, and no time is kept with any of them');

      /* longer than ten minutes. As if the first had been held up alone eleven minutes ago, before the way closed:
         answered by that page again now, with nothing of the core's for GET /v1/meta, it is not ended, and the
         saves behind it are not sent */
      const kept = await lookedAtWithItsTimePutBack(first.url, TEN_MINUTES + 60000);
      assert.ok(kept, 'eleven minutes after its time, with the way closed: it waits on');
      assert.deepEqual([kept.key, kept.reached], [first.key, true]);
      const afterTheTime = await askedAtWholeLooks(two.heard);
      assert.deepEqual(afterTheTime, onlyTheFirstAndTheQuestion(afterTheTime), 'still the first save and the question, and nothing else');
      assert.deepEqual((await queue()).map((q) => q.key), pages.map((p) => p.key), 'all five wait, in their order');
      assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is ended and nothing is said: no notification, no line, no "!"');
      assert.deepEqual(keptAtTheCore(pages), [], 'and nothing of them is at the core');
      console.log(`# found, the whole way closed by ${what}, interface ${lang}: with three waiting ${withThree.length / 2} look(s) asked ${JSON.stringify(withThree.slice(0, 2).map(([m, path]) => `${m} ${path}`))} each; with five waiting ${afterTheTime.length / 2} look(s), the same two each; in the queue ${JSON.stringify(left.map((q) => [q.request.url.split('/').pop(), q.reached, 'notCoreSince' in q]))}; options page ${JSON.stringify(await queuedLine())}; said ${JSON.stringify((await asIs()).slice(0, 3))}`);

      /* the way is open again: all five are saved at the next look, in the order they were pressed, each whole */
      backend.fake.state.inFront = null;
      await wake();
      await until('all five to arrive', () => keptAtTheCore(pages).length === 5);
      await until('the queue to be empty', async () => (await queue()).length === 0);
      const arrived = keptAtTheCore(pages);
      assert.deepEqual(arrived, pages.map((p) => asPressed.get(p.key)), 'at the core: the five, in the order they were pressed, each request as it was when it was pressed');
      assert.deepEqual(arrived.map((r) => [r.url, r.title, r.text]), pages.map((p) => [p.url, p.title, p.text]), 'the address and the title of each, and the selected text of the one that had it');
      assert.deepEqual(pages.map((p) => [...new Set(savesOf(p.url))]), pages.map((p) => [p.key]), 'each under the one key it was given at the press');
      assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'saved is saved: nothing is said');
      console.log(`# found, the way open again, interface ${lang}: at the core ${JSON.stringify(arrived.map((r) => [r.url.split('/').pop(), typeof r.text === 'string' ? `${r.text.length} characters selected` : 'no text']))}; in the queue ${(await queue()).length}`);
    } finally {
      backend.fake.state.inFront = null;
      await startTheCore();
      await closeAll(pages);
    }
  });
}

/* ---------------------------------------------------------------- 8 */

test('a press that is answered by a 2xx that is not the core\'s: with the core itself answering GET /v1/meta, the save waits with the time of the press; ten minutes after it, it waits on while no save has got the core\'s own answer since, and is ended once one has; with GET /v1/meta answered by the same page, it waits without a time, a look keeps none either, and once the core answers it is saved (extension#33, extension#110)', T, async () => {
  await fromTheStart();
  const pages = [];
  const open = async (name) => {
    const page = await context.newPage();
    pages.push({ page });
    await page.goto(`${site.url}/${name}`);
    return { url: `${site.url}/${name}`, page, title: await page.title() };
  };
  /** only this, press and looks alike: the save under its key, then GET /v1/meta */
  const pairsOf = (p, list) => list.map((_, i) => (i % 2 ? META_ASKED : saveOf(p)));
  try {
    /* the core can be reached: only the saves are answered by the page */
    backend.fake.state.inFront = forEverySave(A_200_PAGE);
    const alone = await open('pressed-held-up-alone');
    let from = backend.fake.state.requests.length;
    const pressed = Date.now();
    await press(alone.page);
    const saidAlone = await sentences(alone.page, 2500);
    alone.key = (await until('the save to be queued', async () => (await queue()).find((q) => q.request.url === alone.url))).key;
    let kept = (await queue()).find((q) => q.key === alone.key);
    await until('the press to be over', () => askedSince(from).length % 2 === 0, 5000).catch(() => {}); // not over: what follows says what is missing
    console.log(`# found, a press answered by a 200 page while the core answers GET /v1/meta, interface ${lang}: the page said ${JSON.stringify(saidAlone)}; asked ${JSON.stringify(askedSince(from).map(([m, path]) => `${m} ${path}`))}; in the queue ${JSON.stringify([kept.reached, typeof kept.notCoreSince])}`);
    assert.deepEqual(saidAlone, [await word('queued_not_core')], 'the page says what it said before');
    assert.deepEqual(askedSince(from).slice(0, 2), [saveOf(alone), META_ASKED], 'the press: the save, and then GET /v1/meta without a credential and without a key');
    assert.deepEqual(askedSince(from), pairsOf(alone, askedSince(from)), 'and nothing else');
    assert.equal(kept.reached, true);
    assert.ok(Number.isFinite(kept.notCoreSince) && kept.notCoreSince >= pressed - 1000 && kept.notCoreSince <= Date.now() + 1000, `the time of the press is kept with it: ${kept.notCoreSince}`);
    assert.deepEqual([await wouldNotify(), (await stored('notSaved')) ?? [], await mark()], [[], [], '']);
    /* extension#110: ten minutes after the press, answered so again, and no save has got the core's own answer
       since the press: it waits on, and nothing is said */
    const waitsOn = await lookedAtWithItsTimePutBack(alone.url, TEN_MINUTES + 1000);
    assert.ok(waitsOn, 'ten minutes after the press, with no save answered by the core since: it waits on');
    assert.deepEqual([waitsOn.key, waitsOn.reached], [alone.key, true]);
    assert.deepEqual([await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()], [[], [], '', NO_LINES], 'nothing is said: no notification, no line, no "!"');
    /* another page is pressed, and the core saves it: now a save has reached the core since this one was held up */
    backend.fake.state.inFront = onlyFor(A_200_PAGE, alone.url);
    const other = await open('pressed-and-saved-meanwhile');
    await press(other.page);
    assert.deepEqual(await sentences(other.page, 2500), [say('saved')], 'the other page is saved by the core');
    /* ten minutes after the press, answered so again: ended */
    assert.equal(await lookedAtWithItsTimePutBack(alone.url, TEN_MINUTES + 1000), null, 'it has left the queue');
    await until('the line', async () => (await card()).rows.length === 1, 10000);
    assert.deepEqual([(await card()).rows.map((r) => [r.text, r.link]), await wouldNotify(), await mark()], [[[alone.title, alone.url]], [say('failed').replace('{reason}', WHY[lang])], '!'], 'one line, said once with the words that were there before, and the "!"');
    await options.locator('#not-saved-list li').nth(0).locator('button').click();
    await until('the line and the mark to go', async () => JSON.stringify(await card()) === JSON.stringify(NO_LINES) && (await mark()) === '', 10000);

    /* the whole way is closed: GET /v1/meta is answered by the page as well */
    backend.fake.state.inFront = { ...A_200_PAGE };
    const closed = await open('pressed-way-closed');
    from = backend.fake.state.requests.length;
    await press(closed.page);
    const saidClosed = await sentences(closed.page, 2500);
    closed.key = (await until('the save to be queued', async () => (await queue()).find((q) => q.request.url === closed.url))).key;
    await until('the press to be over', () => askedSince(from).length % 2 === 0, 5000).catch(() => {}); // not over: what follows says what is missing
    kept = (await queue()).find((q) => q.key === closed.key);
    assert.deepEqual(saidClosed, [await word('queued_not_core')], 'the page says the same sentence');
    assert.deepEqual(askedSince(from).slice(0, 2), [saveOf(closed), META_ASKED], 'the press: the save, and then GET /v1/meta');
    assert.deepEqual([kept.reached, 'notCoreSince' in kept], [true, false], 'it waits, and no time is kept: nothing showed that the core can be reached');
    /* a look: the same two requests, and still no time */
    const before = savesOf(closed.url).length;
    await wake();
    await until('the save to be sent again', () => savesOf(closed.url).length > before);
    await sleep(500);
    await until('the look to be over', () => askedSince(from).length % 2 === 0, 5000).catch(() => {});
    kept = await queue();
    console.log(`# found, a press answered by a 200 page while GET /v1/meta is answered by it too, interface ${lang}: the page said ${JSON.stringify(saidClosed)}; asked ${JSON.stringify(askedSince(from).map(([m, path]) => `${m} ${path}`))}; in the queue ${JSON.stringify(kept.map((q) => [q.reached, 'notCoreSince' in q]))}`);
    assert.deepEqual(askedSince(from), pairsOf(closed, askedSince(from)), 'the save and the question, at the press and at every look, and nothing else');
    assert.deepEqual(kept.map((q) => [q.key, q.reached, 'notCoreSince' in q]), [[closed.key, true, false]], 'it waits on without a time');
    assert.deepEqual([(await wouldNotify()).length, (await stored('notSaved')) ?? [], await mark()], [1, [], ''], 'nothing more is said');
    /* the core answers: saved */
    backend.fake.state.inFront = null;
    await wake();
    await until('the save to arrive', () => keptAtTheCore([closed]).length === 1);
    await until('the queue to be empty', async () => (await queue()).length === 0);
    assert.deepEqual(keptAtTheCore([alone, closed]).map((r) => r.url), [closed.url], 'at the core: the one that waited for the way to open; the one that was ended is not');
    assert.deepEqual([(await wouldNotify()).length, (await stored('notSaved')) ?? [], await mark()], [1, [], '']);
  } finally {
    backend.fake.state.inFront = null;
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 9 */

test('the core answers GET /v1/meta and every save is answered by somebody else\'s page, for longer than ten minutes: no save is ended, nothing is said, no line, no "!"; every save is still sent at every look, in its order; once the saves get through again, all of them are saved in the order they were pressed, each whole, the selected text too (extension#110)', T, async () => {
  await fromTheStart();
  await until('the rules the core served to be kept (a press with selected text is held to them)', async () => Boolean((await stored('meta'))?.meta?.shared_rules?.secret_like));
  const asIs = async () => [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
  const names = ['blocked-first', 'blocked-selected', 'blocked-third'];
  const pages = await waiting(names, forEverySave(A_403_PAGE), { select: [names[1]] });
  try {
    const [first, selected, third] = pages;
    const asPressed = new Map((await queue()).map((q) => [q.key, q.request]));
    assert.equal(asPressed.get(selected.key).text, selected.text, 'the page that was pressed with words selected waits with those words');
    assert.ok(selected.text.length > 20, 'and they are a paragraph');
    /** a look, whole: the three saves in their order, each under its key, and GET /v1/meta once, after the first */
    const aLook = [saveOf(first), META_ASKED, saveOf(selected), saveOf(third)];
    const askedAtWholeLooks = async () => {
      await until('the look that is under way to be over', () => askedSince(pages.heard).length % aLook.length === 0, 5000).catch(() => {});
      return askedSince(pages.heard);
    };

    /* the first look: each save is answered by the page, the core answers GET /v1/meta, each is given its time */
    await wake();
    await until('each of the three to be kept with a time', async () => {
      const q = await queue();
      return q.length === 3 && q.every((e) => Number.isFinite(e.notCoreSince));
    });
    await lineSays(await word('opt_queued_busy', '3'), 'the options page: three wait, and not for the network');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said');

    /* longer than ten minutes: eleven minutes after their times each is sent once more, and none is ended */
    const kept = await lookedAtWithTheirTimesPutBack(pages, TEN_MINUTES + 60000);
    assert.deepEqual(kept.map((q) => [q.key, q.reached]), pages.map((p) => [p.key, true]), 'eleven minutes after their times, with no save answered by the core since: the three wait on, in their order');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is ended and nothing is said: no notification, no line, no "!"');
    /* and at the look after that one */
    const sent = pages.map((p) => savesOf(p.url).length);
    await wake();
    await until('each of the three to be sent again', () => pages.every((p, i) => savesOf(p.url).length > sent[i]));
    await sleep(1500); // the look writes what is left; what it would say would be there by now
    const asked = await askedAtWholeLooks();
    const left = await queue();
    console.log(`# found, every save answered by a 403 page while the core answers GET /v1/meta, interface ${lang}: ${asked.length / aLook.length} look(s) asked ${JSON.stringify(asked.slice(0, aLook.length).map(([m, path]) => `${m} ${path}`))} each; in the queue ${JSON.stringify(left.map((q) => [q.request.url.split('/').pop(), q.reached, Math.round((Date.now() - q.notCoreSince) / 60000)]))} (minutes since its time); options page ${JSON.stringify(await queuedLine())}; said ${JSON.stringify((await asIs()).slice(0, 3))}; at the core ${keptAtTheCore(pages).length}`);
    assert.ok(asked.length >= 3 * aLook.length, `three looks at the least: ${asked.length} requests`);
    assert.deepEqual(asked, asked.map((_, i) => aLook[i % aLook.length]), 'every look: the three saves in their order, each under its key, and GET /v1/meta once, after the first, without a credential and without a key');
    assert.deepEqual(left.map((q) => [q.key, q.reached, q.notCoreSince]), kept.map((q) => [q.key, true, q.notCoreSince]), 'the three wait as they did, each with the time it had');
    assert.ok(left.every((q) => Date.now() - q.notCoreSince > TEN_MINUTES), 'and that time is more than ten minutes ago');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'still nothing is ended and nothing is said');
    assert.deepEqual(keptAtTheCore(pages), [], 'and nothing of them is at the core');

    /* the saves get through again: all three are saved at the next look, in the order they were pressed, each whole */
    backend.fake.state.inFront = null;
    await wake();
    await until('all three to arrive', () => keptAtTheCore(pages).length === 3);
    await until('the queue to be empty', async () => (await queue()).length === 0);
    const arrived = keptAtTheCore(pages);
    assert.deepEqual(arrived, pages.map((p) => asPressed.get(p.key)), 'at the core: the three, in the order they were pressed, each request as it was when it was pressed');
    assert.deepEqual(arrived.map((r) => [r.url, r.title, r.text]), pages.map((p) => [p.url, p.title, p.text]), 'the address and the title of each, and the selected text of the one that had it');
    assert.deepEqual(pages.map((p) => [...new Set(savesOf(p.url))]), pages.map((p) => [p.key]), 'each under the one key it was given at the press');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'saved is saved: nothing is said');
    console.log(`# found, the saves get through again, interface ${lang}: at the core ${JSON.stringify(arrived.map((r) => [r.url.split('/').pop(), typeof r.text === 'string' ? `${r.text.length} characters selected` : 'no text']))}; in the queue ${(await queue()).length}`);
  } finally {
    backend.fake.state.inFront = null;
    await startTheCore();
    await closeAll(pages);
  }
});

/* ---------------------------------------------------------------- 10 */

/** extension#109. In the worker, for case 10 only: `setTimeout` is wrapped, so that the twenty seconds between two
    looks are not waited out. Only a timer asked for with exactly `wait` ms is touched; every other goes to the
    browser as it was asked for (its wait is noted, `others`).
    - While `held` (the pages are being pressed) it is counted and not started. The worker has taken away the timer
      that was under way before it asks (`retryLater`), so from the first press that queues on, none is.
    - After that, the moment it is asked for is noted (`asked`) and the browser starts it with `short` ms in place
      of `wait`; when it comes due, the moment is noted (`fired`) and the worker's own function is called.
    What comes back is the browser's own id, so the worker's `clearTimeout` does what it did. The `online` events
    the worker hears are counted too. All of it is kept on the worker's global: a worker that starts again has none
    of it (`ownTimers` then gives null), and it looks at the queue because it started. */
const OWN_TIMERS = ([wait, short]) => {
  const original = globalThis.setTimeout;
  const native = original.bind(globalThis);
  const noted = { original, held: true, heldBack: 0, asked: [], fired: [], others: [], online: 0, hears: () => void noted.online++ };
  globalThis.keTimers = noted;
  self.addEventListener('online', noted.hears);
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms !== wait) {
      noted.others.push(ms);
      return native(fn, ms, ...rest);
    }
    if (noted.held) {
      noted.heldBack++;
      return native(() => {}, 0);
    }
    noted.asked.push(performance.now());
    return native(() => {
      noted.fired.push(performance.now());
      fn(...rest);
    }, short);
  };
};
/** the worker's `setTimeout` is the browser's again, and nothing of the above is left */
const OWN_TIMERS_OFF = () => {
  const noted = globalThis.keTimers;
  if (!noted) return;
  globalThis.setTimeout = noted.original;
  self.removeEventListener('online', noted.hears);
  delete globalThis.keTimers;
};
/** what was noted in the worker; null in a worker whose `setTimeout` was not wrapped */
const ownTimers = () =>
  inWorker(() => {
    const noted = globalThis.keTimers;
    return noted ? { heldBack: noted.heldBack, asked: [...noted.asked], fired: [...noted.fired], others: [...noted.others], online: noted.online } : null;
  });

test("after a look that passed the first save over and saved the one behind it, the case wakes nothing, no `online` and no press: the timer the worker asked for when that look was over starts the next look, and that one's timer the one after it; the first save goes out once at each, under its key, with the time it had, and nothing is said; once the core answers, a look the worker started itself saves it, and no timer is asked for after that (extension#109)", T, async () => {
  await fromTheStart();
  const asIs = async () => [await wouldNotify(), (await stored('notSaved')) ?? [], await mark(), await card()];
  /** what was noted, in the worker the case began with */
  const noted = async () => {
    const timers = await ownTimers();
    assert.ok(timers, 'the worker is the one the case began with (one that started again would have looked at the queue because it started)');
    return timers;
  };
  let pages = [];
  await inWorker(OWN_TIMERS, [RETRY_MS, SHORT_MS]);
  try {
    pages = await waiting(['own-timer-first', 'own-timer-behind'], onlyFor(A_403_PAGE, `${site.url}/own-timer-first`));
    const [first, behind] = pages;
    /* The presses are over. A press that queued asked for the twenty seconds, which were not started, and took away
       the timer that was under way before it, whichever case left that one: no timer of the worker's is under way
       now, and none came due. */
    const pressed = await noted();
    assert.ok(pressed.heldBack >= 1, `a press that queued asked for the worker's ${RETRY_MS} ms (and so took away the timer before it): ${pressed.heldBack}`);
    assert.deepEqual([pressed.asked.length, pressed.fired.length, pressed.online], [0, 0, 0], 'no such timer was started, and nothing woke the worker, while the pages were pressed');
    await inWorker(() => void (globalThis.keTimers.held = false));

    /* the one look the case wakes: the first is passed over, and the look goes on with the one behind it */
    const from = backend.fake.state.requests.length;
    await wake();
    await until('the one behind it to arrive', async () => (await atTheCore(behind.url)).length === 1);
    const left = await until('the first to be left alone, with its time', async () => {
      const q = await queue();
      return q.length === 1 && Number.isFinite(q[0].notCoreSince) ? q : null;
    });
    assert.deepEqual(askedSince(from).slice(0, 3), [saveOf(first), META_ASKED, saveOf(behind)], 'the look that was woken: the first, answered by the page; the core, asked whether it can be reached; the one behind it, which is saved. The first was passed over and the queue did not stop');
    assert.deepEqual(left.map((q) => [q.key, q.request.url, q.reached]), [[first.key, first.url, true]], 'the first is left, alone, marked as answered');

    /* From here on the case wakes nothing. When that look was over the worker asked for a timer of its own, and
       that timer starts the next look; so does the timer that look asks for. */
    await until('the worker to ask for a timer of its own when the look that passed the first over had ended', async () => (await noted()).asked.length >= 1, 5000);
    await until('the first to go out twice more, at looks the case did not wake', () => savesOf(first.url).length >= 3);
    assert.deepEqual(await queue(), left, 'it waits as it did: the same key, the same request, the time of the first answer');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'nothing is said: no notification, no line, no mark');
    assert.equal((await atTheCore(first.url)).length, 0, 'and the core never got it');

    /* the core answers the first too. Nothing is woken now either: the look that saves it is one the worker starts */
    backend.fake.state.inFront = null;
    await until('the first to arrive', async () => (await atTheCore(first.url)).length === 1);
    await until('the queue to be empty', async () => (await queue()).length === 0);
    await sleep(4 * SHORT_MS); // a timer asked for after that look would have come due by now, and its look would be seen
    const end = await noted();
    const sent = savesOf(first.url);
    console.log(`# found, the worker's own timer, interface ${lang}: the presses asked for ${pressed.heldBack} timer(s) of ${RETRY_MS} ms, none started; after the look that was woken the worker asked for ${end.asked.length} of ${RETRY_MS} ms, each started with ${SHORT_MS} ms, and ${end.fired.length} came due, ${JSON.stringify(end.fired.map((at, i) => Math.round(at - end.asked[i])))} ms after they were asked for; the first save went out ${sent.length} time(s), the one behind it ${savesOf(behind.url).length}; the worker heard \`online\` ${end.online} time(s); other timers asked for meanwhile ${JSON.stringify(end.others)} ms; in the queue ${(await queue()).length}`);
    assert.equal(end.online, 1, 'the worker heard `online` once in the whole case: for the look that passed the first over');
    assert.ok(end.fired.length >= 2, `two of the worker's own timers came due at the least: ${end.fired.length}`);
    assert.equal(end.asked.length, end.fired.length, 'every timer the worker asked for came due, and the look that saved the first asked for none: nothing waits');
    assert.ok(end.asked.every((at, i) => i === 0 || at >= end.fired[i - 1]), 'each timer after the first was asked for after the one before it had come due: by the look that one started');
    assert.equal(sent.length, 1 + end.fired.length, "the first went out once at the look that was woken and once for every timer of the worker's own that came due, and not once more: every look after the first was started by such a timer");
    assert.ok(sent.every((k) => k === first.key), 'every time under its key');
    assert.deepEqual(savesOf(behind.url), [behind.key], 'the one behind it went out once, at the look that was woken');
    assert.deepEqual(backend.fake.state.items.map((i) => i.request.url).filter((u) => pages.some((p) => p.url === u)), [behind.url, first.url], 'at the core: the one that was behind it first, then it');
    assert.deepEqual(await asIs(), [[], [], '', NO_LINES], 'saved is saved: nothing is said');
  } finally {
    backend.fake.state.inFront = null;
    await inWorker(OWN_TIMERS_OFF).catch(() => {});
    await closeAll(pages);
  }
});
