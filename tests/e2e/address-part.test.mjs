/* extension#81.

     - the `user:password@` part of an address is taken out before a save is put in the queue: what waits, what is
       sent again and what the core is given are without it, and so is a save that is sent at once; everything
       else of the address is as it came
     - a save that an older version queued with the part loses it in what is stored when the queue is read, and is
       otherwise the save it was; it is sent under the key it had
     - a line whose time is later than now is left as it is, so a clock that was slow for a while takes no line
       away early (slow by more than seven days: it does, as before)

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  the core cannot be reached and the button is pressed on a page whose address has the part: the save waits
        in the queue without the part, and nothing of the part is in any write of the queue; the core is back: it
        is sent again under the key it had, and the core is given the address without the part, its query string
        and what follows "#" byte for byte as they came
     2  connected, and the save is sent at once: the core is given the address without the part, and nothing is
        queued; the same page pressed again with another name and word before the "@", and without any, is
        answered "already saved"; a link saved from the menu is sent without the part too, also one whose address
        is written with a tab before the part (the first of the two ways of writing the ticket names)
     3  the core cannot be reached: a link saved from the menu, a picture of a page whose address has the part, and
        a picture whose own address has the part (its bytes cannot be read, so it is saved as a link) each wait
        without the part, and are sent without it
     4  a queue as v1.4.2 stored it (a page with a title and text, a link, a picture; two of them with the part):
        when the worker starts, when the browser starts and when the extension is updated, each time while this
        browser is not connected, the part is gone from what is stored in one write and everything else of each
        save is what it was; a queue without the part is left as it is; connected again, the queue as v1.4.2
        stored it goes out, each save under the key it had, and the core is given no part
     5  a save of a page whose address has the part ends without being saved (given up at the sixth 409): its line
        is what it was before this change, without the part; what is handed to a notification names the save by
        its host
     6  two lines, left an hour and a minute before the true time; the clock is slow by two days, then by a
        millisecond less than seven days: read by the worker and by the options page, both lines are there with
        the times they had and nothing is written; with the clock right again the same. Slow by eight days: both
        lines get the slow time, and with the clock right again both are gone, and the "!" with them

   The address of the page. An automated browser cannot press the button, so the test build takes the press by the
   tab's number and may be handed the tab's address and title (the end of src/background.ts). That is how the
   page of these cases gets an address with the part, and how the menu's link and picture get theirs: the pages
   that are really open are this machine's own.

   The clock. No case waits for time to pass. In 6 the worker and the options page are told what time it is
   (`Date.now` is replaced in both), and the case moves that time. A worker that starts has the real clock, so the
   worker's start is not one of the reads of 6.

   The events of 4 and 6 are raised in the worker with the browser's own `dispatch` of `chrome.runtime.onStartup`
   and `chrome.runtime.onInstalled`, which calls the listeners the worker registered. The browser itself is not
   started again for them, and no extension is installed over another. In 4 the worker is ended the way the
   browser ends it, and the next thing that happens starts a new one.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`). Made-up titles and addresses only (example.com and this machine's own
   site); nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { contract, launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
const WORDS = {
  zh: { head: '有 $1 条没存进去：', seen: '知道了' },
  en: { head: '$1 not saved:', seen: 'Got it' },
};
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DAY = 24 * HOUR;
/** how long a line stays: this file's own number, not read from the source */
const SEVEN_DAYS = 7 * DAY;
/** the part that is never queued, sent or kept, in the made-up addresses of this file */
const PART = /someone|another|made-up-word/i;
/** a made-up address with the part, and the same address without it; `n` keeps the cases apart */
const came = (n, who = 'someone') => `https://${who}:made-up-word@example.com/reset-${n}?step=2&from=made-up#part-3`;
const bare = (n) => `https://example.com/reset-${n}?step=2&from=made-up#part-3`;
/** what follows the path of an address (from its first "?" or "#"), as the bytes it is made of */
const afterThePath = (url) => Buffer.from(url.slice(url.search(/[?#]/) < 0 ? url.length : url.search(/[?#]/)), 'utf8').toString('hex');
const AFTER = Buffer.from('?step=2&from=made-up#part-3').toString('hex');

let backend, site, context, id, options, aside, lang, profile;
/** the time the worker and the options page are told it is; null: the real one */
let clock = null;
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/* ---------------------------------------------------------------- the browser, the worker and the clock */

/** `step`, or an error that says what was not done in time */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
/** whether this worker answers; one that is being ended may never do */
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if the browser put it to sleep, from the page that stands aside. */
async function sw() {
  await within('waking the worker', 8000, aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})));
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
}
/** Nothing reaches the desktop: what would be shown as a system notification is noted instead. */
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
/** Every write of the worker to what is stored is counted where it is made, by the names it writes: so also one
    that would write what is there already. Gone with the worker, so a count is only compared within one worker. */
const COUNT = () => {
  if (globalThis.keSets) return;
  globalThis.keSets = [];
  const set = chrome.storage.local.set.bind(chrome.storage.local);
  chrome.storage.local.set = (items, ...rest) => {
    if (items && typeof items === 'object') globalThis.keSets.push(...Object.keys(items));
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
/** how often this worker wrote `name` since it started */
const sets = (name) => inWorker((n) => globalThis.keSets.filter((k) => k === n).length, name);
/** a word only this worker knows: another worker (one that started since) does not have it */
const sameWorker = async (word) => (word === undefined ? inWorker(() => (globalThis.keWord ??= crypto.randomUUID())) : (await inWorker(() => globalThis.keWord ?? null)) === word);
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored and
   the mark are read, and the worker is woken, without the options page being there and without the worker being
   asked. It also notes every change of the stored queue and of the stored lines the browser tells of, whole. */
async function standAside() {
  aside = await context.newPage();
  /* extension#95, A FAILING CONTROL, red on purpose, in this commit only. The order is the one this file had: the page
     that stands aside is opened before the options page of the first start is there. The page waits, blank and in
     front, until it is told that the options page is on its way into it and has been answered, and goes to the
     manifest at that moment: what happened by itself once in CI (run 52058463241), made to happen every time. Told
     of nothing within ten seconds, the control could not be made here, and says so in words of its own */
  const told = await Promise.race([new Promise((ok) => aside.once('response', (r) => ok(r.url()))), sleep(10000).then(() => null)]);
  if (!told) throw new Error('extension#95, the failing control could not be made: the new page was told of no page on its way into it within 10 s');
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  await aside.evaluate(() => {
    window.keChanges = { queue: [], notSaved: [] };
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'local') return;
      for (const name of ['queue', 'notSaved']) if (name in changes) window.keChanges[name].push(changes[name].newValue ?? []);
    });
  });
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const queued = async () => (await stored('queue')) ?? [];
const kept = async () => (await stored('notSaved')) ?? [];
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** every change of what is stored under `name` since the last `forget`: what was stored after each */
const written = (name) => aside.evaluate((n) => window.keChanges[n], name);
const forget = () => aside.evaluate(() => void (window.keChanges = { queue: [], notSaved: [] }));
/** Something is put into what is stored as it is given, by this page and not by the worker: as if an earlier
    version had stored it. */
const seed = (items) => aside.evaluate((i) => chrome.storage.local.set(i), items);

/** the worker ended the way the browser ends it; the next thing that happens starts a new one */
async function stopWorker() {
  const before = await sameWorker();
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
  return before;
}

/* ---------------------------------------------------------------- the options page */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
/** An options page is opened, with the case's clock from its first script on; what it asks of the worker is noted. */
async function openOptions() {
  options = await context.newPage();
  await options.addInitScript(() => {
    window.keSent = [];
    const send = globalThis.chrome?.runtime?.sendMessage?.bind(chrome.runtime);
    if (send) chrome.runtime.sendMessage = (m, ...rest) => (window.keSent.push(m?.type ?? null), send(m, ...rest));
  });
  if (clock != null) await options.addInitScript(CLOCK, clock);
  await options.goto(OPTIONS());
  await options.waitForLoadState();
  await until('a view', async () => (await view()) !== 'loading');
}
async function closeOptions() {
  for (const p of context.pages().filter((p) => p.url().startsWith(OPTIONS()))) await p.close();
  options = null;
}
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
const row = (text, link) => ({ text, link, button: WORDS[lang].seen });
const lines = (...rows) => ({ seen: true, head: WORDS[lang].head.replace('$1', String(rows.length)), rows });
const NO_LINES = { seen: false, head: '', rows: [] };
const shows = (what, wanted) => until(what, async () => JSON.stringify(await card()) === JSON.stringify(wanted), 10000).catch(async () => assert.deepEqual(await card(), wanted, what));
const keeps = (what, wanted) => until(what, async () => JSON.stringify((await kept()).map((l) => l.key)) === JSON.stringify(wanted), 10000).catch(async () => assert.deepEqual((await kept()).map((l) => l.key), wanted, what));
const marked = (what, wanted) => until(what, async () => (await mark()) === wanted, 8000).catch(async () => assert.equal(await mark(), wanted, what));
/** how often this options page asked the worker to take lines out */
const asked = () => options.evaluate(() => window.keSent.filter((type) => type === 'ke-tidy').length);

/* ---------------------------------------------------------------- pressing, and what the core is given */

async function tabIdOf(page) {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
}
/** the button or the key, on this page; `as`: the address and the title the tab is said to have */
const press = async (page, how, as) => {
  const tabId = await tabIdOf(page);
  await inWorker(([h, t, a]) => void globalThis.keTest[h](t, a), [how, tabId, as]);
};
/** an entry of the right-click menu, on this page */
const menu = async (page, info, as) => {
  const tabId = await tabIdOf(page);
  await inWorker(([i, t, a]) => void globalThis.keTest.menu(i, t, a), [info, tabId, as]);
};
const toastText = (page) => page.locator('#keepessence-toast .text');
const expectToast = async (page, text) => {
  await until(`the sentence ${JSON.stringify(text)}`, async () => (await toastText(page).textContent({ timeout: 500 })) === text, 20000).catch(() => {});
  assert.equal(await toastText(page).textContent({ timeout: 2000 }), text);
};
/** everything the core was sent from the request numbered `from` on: [method, path, key, body] */
const heard = (from) => backend.fake.state.requests.slice(from).map((r) => [r.method, r.path, r.headers['idempotency-key'] ?? null, Buffer.isBuffer(r.body) ? `${r.body.length} bytes` : (r.body ?? null)]);
/** of that, the saves: [key, body] */
const saves = (from) => heard(from).filter(([method, path]) => method === 'POST' && path === '/v1/items').map(([, , key, body]) => [key, body]);
const emptied = () => until('the queue to be empty', async () => (await wake(), (await queued()).length === 0), 30000);

/** every case starts from the same place: the real clock, connected, the core there, nothing waiting, no line, no
    mark, an options page and the page that stands aside */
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
      return (await queued()).length === 0 && (await kept()).length === 0;
    },
    20000,
  );
  await options.bringToFront();
  await connect();
  await marked('no mark', '');
  await inWorker(() => chrome.storage.session.remove('keWouldNotify'));
  await forget();
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext81-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  await standAside();
  /* the page the browser opens by itself when the extension is installed is not used: this file opens its own */
  await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())), 4000).catch(() => null);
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

test('the core cannot be reached and the button is pressed on a page whose address has a `user:password@` part: the save waits in the queue without that part, and no write of the queue ever had it; when the core is back it is sent again under the key it had, and the core is given the address without the part, the query string and what follows "#" byte for byte as they came (extension#81)', T, async () => {
  await fromTheStart();
  await closeOptions(); // nothing but the press and the look at the queue touches what is stored
  const title = '编造的一页，地址里带着那一段';
  const page = await context.newPage();
  await page.goto(`${site.url}/address-81-1`);
  const from = backend.fake.state.requests.length;
  let waiting;
  await backend.stop();
  try {
    await press(page, 'toolbar', { url: came(1), title });
    await expectToast(page, say('queued_offline'));
    waiting = await queued();
  } finally {
    await backend.restart();
  }
  const writes = await written('queue');
  assert.deepEqual(waiting.map((e) => e.request), [{ kind: 'link', url: bare(1), title, entry: 'toolbar' }], 'what waits: the address without the part, everything else as it was pressed');
  assert.deepEqual(writes, [waiting], 'one write of the queue, and it is the save as it waits');
  assert.ok(!PART.test(JSON.stringify(writes)) && !PART.test(JSON.stringify(waiting)), 'nothing of the part was ever stored with the queue');
  assert.equal(afterThePath(waiting[0].request.url), AFTER, 'the query string and what follows "#": byte for byte what came');
  assert.deepEqual(saves(from), [], 'nothing reached the core while it could not be reached');

  /* the core is back: what waits goes out, silently */
  await emptied();
  const sent = saves(from);
  const items = (await backend.items()).filter((i) => i.url === bare(1));
  console.log(`# found, a page pressed while the core could not be reached, interface ${lang}: came ${JSON.stringify(came(1))}; waited as ${JSON.stringify(waiting[0].request)}; writes of the queue while it waited ${writes.length}; the core was sent ${JSON.stringify(sent.map(([key, body]) => [key === waiting[0].key ? 'the key it had' : 'another key', body]))}; after the path, as bytes: came ${afterThePath(came(1))}, sent ${afterThePath(sent[0]?.[1]?.url ?? '')}`);
  assert.deepEqual(sent, [[waiting[0].key, { kind: 'link', url: bare(1), title, entry: 'toolbar' }]], 'sent once, under the key it had when it was pressed, without the part');
  assert.equal(afterThePath(sent[0][1].url), afterThePath(came(1)), 'what the core is given after the path: byte for byte what came');
  assert.ok(!PART.test(JSON.stringify(heard(from))), 'nothing of the part in anything the core was sent');
  assert.equal(items.length, 1, 'the page is saved, under the address without the part');
  assert.equal((await kept()).length, 0, 'it was saved: no line');
  await page.close();
});

/* ---------------------------------------------------------------- 2 */

test('connected, and the save is sent at once: the core is given the address without the part and nothing is queued; the same page pressed again with another name and word before the "@", and without any, is answered "already saved"; a link saved from the menu is sent without the part too, also one written with a tab before the part (extension#81)', T, async () => {
  await fromTheStart();
  await closeOptions();
  const title = '编造的一页，当场送出去';
  const page = await context.newPage();
  await page.goto(`${site.url}/address-81-2`);
  const from = backend.fake.state.requests.length;

  /** the press that was just made has reached the core, and the page says what the core answered */
  const answered = async (n, sentence) => {
    await until(`save ${n} to reach the core`, () => saves(from).length === n);
    await expectToast(page, sentence);
  };
  await press(page, 'toolbar', { url: came(2), title });
  await answered(1, say('saved'));
  /* the same page, said to have another name and word in its address: one page for the core */
  await press(page, 'shortcut', { url: came(2, 'another'), title });
  await answered(2, say('duplicate'));
  /* and with none */
  await press(page, 'toolbar', { url: bare(2), title });
  await answered(3, say('duplicate'));
  /* a link, from the menu */
  await menu(page, { menuItemId: 'save-link', pageUrl: `${site.url}/address-81-2`, linkUrl: came('2-link') });
  await answered(4, say('saved'));
  /* a link written the first of the two ways the ticket names: two slashes, a tab, one more slash, then the part */
  await menu(page, { menuItemId: 'save-link', pageUrl: `${site.url}/address-81-2`, linkUrl: 'https://\t/someone:made-up-word@example.com/reset-2-tab?step=2&from=made-up#part-3' });
  await answered(5, say('saved'));

  const sent = saves(from);
  const found = { sent: sent.map(([, body]) => body), keys: new Set(sent.map(([key]) => key)).size, queueWrites: (await written('queue')).length, queued: (await queued()).length };
  console.log(`# found, saves sent at once, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(found.sent, [
    { kind: 'link', url: bare(2), title, entry: 'toolbar' },
    { kind: 'link', url: bare(2), title, entry: 'shortcut' },
    { kind: 'link', url: bare(2), title, entry: 'toolbar' },
    { kind: 'link', url: bare('2-link'), entry: 'context-menu' },
    { kind: 'link', url: 'https:///example.com/reset-2-tab?step=2&from=made-up#part-3', entry: 'context-menu' },
  ]);
  assert.ok(!/[\t\n\r]/.test(found.sent[4].url), 'the tab is not in what is sent');
  assert.equal(found.keys, 5, 'each press has a key of its own, as before');
  assert.ok(!PART.test(JSON.stringify(heard(from))), 'nothing of the part in anything the core was sent');
  assert.deepEqual([found.queueWrites, found.queued], [0, 0], 'sent at once: nothing was put in the queue');
  for (const [, body] of sent) assert.equal(afterThePath(body.url), AFTER, 'after the path: byte for byte what came');
  assert.deepEqual((await backend.items()).filter((i) => /\/reset-2[-?]/.test(i.url)).map((i) => i.url).sort(), [bare(2), bare('2-link'), 'https:///example.com/reset-2-tab?step=2&from=made-up#part-3'].sort(), 'one item for the page, one for each link');
  await page.close();
});

/* ---------------------------------------------------------------- 3 */

test('the core cannot be reached: a link saved from the menu, a picture of a page whose address has the part, and a picture whose own address has the part (it is saved as a link) each wait in the queue without the part; when the core is back each is sent under the key it had, without the part (extension#81)', T, async () => {
  await fromTheStart();
  await closeOptions();
  const title = '编造的一页，上面有一张图';
  const pageUrl = `${site.url}/address-81-3`;
  /* a picture of this machine's own site, said to stand at an address with the part: its bytes cannot be read
     there, so its address is saved as a link */
  const pictureCame = `${site.url.replace('://', '://someone:made-up-word@')}/big.png?step=2#part-3`;
  const pictureBare = `${site.url}/big.png?step=2#part-3`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  const from = backend.fake.state.requests.length;
  let waiting;
  await backend.stop();
  try {
    await menu(page, { menuItemId: 'save-link', pageUrl, linkUrl: came('3-link') });
    await until('the link to wait', async () => (await queued()).length === 1);
    await menu(page, { menuItemId: 'save-image', pageUrl: came(3), srcUrl: `${site.url}/big.png` }, { url: came(3), title });
    await until('the picture to wait', async () => (await queued()).length === 2, 30000);
    await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: pictureCame });
    await until('the picture that is saved as a link to wait', async () => (await queued()).length === 3, 30000);
    waiting = await queued();
  } finally {
    await backend.restart();
  }
  const writes = await written('queue');
  const asItWaits = waiting.map((e) => ({ request: e.request, picture: e.image ? e.image.content_type : null }));
  assert.deepEqual(asItWaits, [
    { request: { kind: 'link', url: bare('3-link'), entry: 'context-menu' }, picture: null },
    { request: { kind: 'image', url: bare(3), title, entry: 'context-menu' }, picture: 'image/webp' },
    { request: { kind: 'link', url: pictureBare, entry: 'context-menu' }, picture: null },
  ]);
  assert.equal(writes.length, 3, 'one write of the queue for each save');
  assert.ok(!PART.test(JSON.stringify(writes.map((queue) => queue.map((e) => e.request)))), 'nothing of the part was ever stored with the queue');
  assert.deepEqual(saves(from), []);

  await emptied();
  const sent = saves(from);
  const assetOf = sent[1]?.[1]?.asset_id;
  console.log(`# found, a link and two pictures saved from the menu while the core could not be reached, interface ${lang}: waited as ${JSON.stringify(asItWaits)}; the core was sent ${JSON.stringify(sent.map(([key, body], n) => [key === waiting[n]?.key ? 'the key it had' : 'another key', { ...body, ...(body.asset_id ? { asset_id: 'the picture that was sent before it' } : {}) }]))}`);
  assert.deepEqual(sent.map(([key]) => key), waiting.map((e) => e.key), 'each under the key it had, in the order they were pressed');
  assert.deepEqual(sent.map(([, body]) => body), [
    { kind: 'link', url: bare('3-link'), entry: 'context-menu' },
    { kind: 'image', url: bare(3), title, entry: 'context-menu', asset_id: assetOf },
    { kind: 'link', url: pictureBare, entry: 'context-menu' },
  ]);
  assert.ok(typeof assetOf === 'string' && assetOf.length > 0, 'the picture was sent with the save');
  assert.ok(!PART.test(JSON.stringify(heard(from))), 'nothing of the part in anything the core was sent');
  await page.close();
});

/* ---------------------------------------------------------------- 4 */

test('a queue as v1.4.2 stored it, two of its saves with the part: when the worker starts, when the browser starts and when the extension is updated, while this browser is not connected, the part is gone from what is stored in one write and everything else of each save is what it was; a queue without the part is left as it is; connected again, each save goes out under the key it had and the core is given no part (extension#81)', T, async () => {
  await fromTheStart();
  await closeOptions(); // nothing but what each step names looks at the queue
  const title = '编造的旧的一页';
  /* a picture as the extension prepares one: a WebP this browser made, with the number of its bytes and their sum */
  const base64 = await aside.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 8;
    canvas.height = 8;
    const g = canvas.getContext('2d');
    g.fillStyle = '#1e6ac8';
    g.fillRect(0, 0, 8, 8);
    const blob = await new Promise((ok) => canvas.toBlob(ok, 'image/webp', 1));
    return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
  });
  const data = Buffer.from(base64, 'base64');
  const image = { base64, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, content_type: 'image/webp' };
  /** as v1.4.2 queued saves: the address as it came; what a save waits for, and how often the core said it still
      works on it, kept with it */
  const old = (now) => [
    { key: 'made-up-81-old-page', request: { kind: 'link', url: came(4), title, text: '编造的选中的字', entry: 'toolbar' }, at: now - 3 * HOUR, busy: { times: 2, until: now - HOUR }, reached: true },
    { key: 'made-up-81-old-link', request: { kind: 'link', url: bare('4-link'), entry: 'context-menu' }, at: now - 2 * HOUR },
    { key: 'made-up-81-old-picture', request: { kind: 'image', url: came('4-picture'), title, entry: 'context-menu' }, image, at: now - HOUR, reached: true },
  ];
  const without = (queue) => queue.map((e) => ({ ...e, request: { ...e.request, url: e.request.url.replace('someone:made-up-word@', '') } }));
  const from = backend.fake.state.requests.length;
  const found = {};

  /* not connected: what waits is not sent, so the only thing that touches the queue is the read of it */
  const connection = await aside.evaluate(() => chrome.storage.local.get(['credential', 'device']));
  assert.ok(connection.credential && connection.device, 'connected before this step');
  await aside.evaluate(() => chrome.storage.local.remove(['credential', 'device']));

  /** One place: `look` makes it happen, once with the queue as v1.4.2 stored it and once with one that has no part. */
  const at = async (place, look, counted) => {
    const queue = old(Date.now());
    await seed({ queue });
    await sleep(300);
    assert.deepEqual(await queued(), queue, `${place}: nothing has read the queue yet`);
    await forget();
    const before = counted ? await sets('queue') : null;
    await within(`${place}: the look`, 30000, look());
    await until(`${place}: the part gone from what is stored`, async () => !PART.test(JSON.stringify((await queued()).map((e) => e.request))), 10000).catch(() => {});
    await sleep(300);
    const left = await queued();
    const one = { changes: (await written('queue')).length, urls: left.map((e) => e.request.url), ...(counted ? { writes: (await sets('queue')) - before } : {}) };
    assert.deepEqual(left, without(queue), `${place}: the part is gone, and everything else of each save is what it was`);
    /* (what is read back from what is stored has its fields in the browser's order, so the names are put in one) */
    assert.deepEqual(left.map((e) => [Object.keys(e).sort().join(), Object.keys(e.request).sort().join()]), queue.map((e) => [Object.keys(e).sort().join(), Object.keys(e.request).sort().join()]), `${place}: no field added, none lost`);
    assert.deepEqual(left.map((e) => [e.key, e.at, e.reached ?? null, e.busy ?? null, e.image?.sha256 ?? null]), queue.map((e) => [e.key, e.at, e.reached ?? null, e.busy ?? null, e.image?.sha256 ?? null]), `${place}: the key, the time, what it waits for and the picture are what they were`);
    assert.deepEqual(await written('queue'), [without(queue)], `${place}: one write, and it is the queue without the part`);
    if (counted) assert.equal(one.writes, 1, `${place}: the worker wrote the queue once`);
    assert.equal(afterThePath(left[0].request.url), AFTER, `${place}: after the path, byte for byte what was stored`);

    /* a queue that has no part: left as it is */
    const clean = without(old(Date.now()));
    await seed({ queue: clean });
    await sleep(300);
    await forget();
    const written0 = counted ? await sets('queue') : null;
    await within(`${place}: the look, with a queue that has no part`, 30000, look());
    await sleep(600);
    one.clean = { changes: (await written('queue')).length, ...(counted ? { writes: (await sets('queue')) - written0 } : {}) };
    assert.deepEqual([await queued(), await written('queue')], [clean, []], `${place}: a queue without the part is as it was, and nothing of it changed`);
    if (counted) assert.equal(one.clean.writes, 0, `${place}: the worker did not write the queue`);
    found[place] = one;
  };

  try {
    /* the worker starts: it is ended the way the browser ends it, and woken by a message that asks nothing of it.
       (A worker that has just started cannot have its writes counted from its first line on: here the changes the
       browser tells of are what is read.) */
    await at('the worker starts', async () => {
      const before = await stopWorker();
      await aside.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
      assert.equal(await sameWorker(before), false, 'a worker that does not know the first');
    }, false);
    /* the browser starts; the extension is updated: the browser's own events, raised in the worker that is there */
    const one = await sameWorker();
    await at('the browser starts', () => inWorker(() => void chrome.runtime.onStartup.dispatch()), true);
    await at('the extension is updated', () => inWorker(() => void chrome.runtime.onInstalled.dispatch({ reason: 'update', previousVersion: '1.4.2' })), true);
    assert.ok(await sameWorker(one), 'one worker for the last two places: neither was a worker starting');
    assert.deepEqual(saves(from), [], 'not connected: nothing was sent at any of the three places');
  } finally {
    await seed({ queue: [] });
    await seed(connection);
  }

  /* connected again: the queue as v1.4.2 stored it goes out. The part is taken out as the queue is read for
     sending, so what is sent has none */
  const queue = old(Date.now());
  await seed({ queue });
  await forget();
  await emptied();
  const sent = saves(from);
  const writes = await written('queue');
  const assetOf = sent[2]?.[1]?.asset_id;
  found['sent again'] = { sent: sent.map(([key, body]) => [key, { ...body, ...(body.asset_id ? { asset_id: 'the picture that was sent before it' } : {}) }]), writesAfterTheSeed: writes.length };
  console.log(`# found, a queue as v1.4.2 stored it, interface ${lang}: ${JSON.stringify(found)}`);
  assert.deepEqual(sent.map(([key]) => key), queue.map((e) => e.key), 'each under the key it had, in its order');
  assert.deepEqual(sent.map(([, body]) => body), [
    { kind: 'link', url: bare(4), title, text: '编造的选中的字', entry: 'toolbar' },
    { kind: 'link', url: bare('4-link'), entry: 'context-menu' },
    { kind: 'image', url: bare('4-picture'), title, entry: 'context-menu', asset_id: assetOf },
  ]);
  assert.ok(!PART.test(JSON.stringify(heard(from))), 'nothing of the part in anything the core was sent');
  assert.ok(!PART.test(JSON.stringify(writes.map((q) => q.map((e) => e.request)))), 'and after the queue was read, nothing of the part in any write of it');
  assert.deepEqual([(await kept()).length, await mark()], [0, ''], 'all three were saved: no line, no mark');
  assert.deepEqual(await wouldNotify(), [], 'nothing was handed to a notification');
  await openOptions();
  await until('connected, as before', async () => (await view()) === 'connected', 30000);
});

/* ---------------------------------------------------------------- 5 */

test('a save of a page whose address has the part ends without being saved (given up at the sixth 409): its line is what it was before this change, the address without the part and the rest as it came; what is handed to a notification names the save by its host; the options page links to the address without the part (extension#81)', T, async () => {
  await fromTheStart();
  await closeOptions(); // nothing but the save that ends writes the lines
  const page = await context.newPage();
  await page.goto(`${site.url}/address-81-5`);
  let key;
  try {
    /* the core still works on it, so it waits; the page is said to have no title, so it is named by its address */
    backend.fake.state.stillWorking = true;
    await press(page, 'toolbar', { url: came(5), title: '' });
    const waiting = await until('the save to wait', async () => (await queued())[0]);
    key = waiting.key;
    assert.deepEqual(waiting.request, { kind: 'link', url: bare(5), entry: 'toolbar' }, 'it waits without the part');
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
        return (await queued()).every((q) => q.key !== key);
      },
      30000,
    );
  } finally {
    backend.fake.state.stillWorking = false;
    await page.close();
  }
  await keeps('one line', [key]);
  const [line] = await kept();
  const writes = await written('notSaved');
  const notified = await until('the notification that would be shown', async () => ((await wouldNotify()).length ? wouldNotify() : null));
  const wanted = await word('gave_up_busy', 'example.com');
  console.log(`# found, a page pressed and given up, interface ${lang}: came ${JSON.stringify(came(5))}; kept ${JSON.stringify({ ...line, key: 'its key', at: 'when it ended' })}; writes of the lines ${writes.length}; handed to a notification ${JSON.stringify(notified)}`);
  assert.deepEqual([line.url, Object.keys(line).sort().join()], [bare(5), 'at,key,url'], 'the line: the address without the part, the key and when it ended');
  assert.equal(afterThePath(line.url), AFTER);
  assert.deepEqual(writes, [[line]], 'one write of the lines, and it is the line as it is kept');
  assert.ok(!PART.test(JSON.stringify(writes)) && !PART.test(JSON.stringify(await written('queue'))), 'nothing of the part was ever stored, with the lines or with the queue');
  assert.deepEqual(notified, [wanted], 'what is said names the save by the host of its address');
  assert.ok(wanted.includes('example.com') && !PART.test(wanted));
  await marked('the mark', '!');
  await openOptions();
  await shows('the line', lines(row('https://example.com/reset-5', bare(5))));
  assert.ok(!PART.test(await options.evaluate(() => document.getElementById('not-saved').outerHTML)), 'nothing of the part is on the page');
});

/* ---------------------------------------------------------------- 6 */

test('the clock of the computer is slow for a while. Two lines, left an hour and a minute before the true time: with the clock slow by two days, and slow by a millisecond less than seven days, the worker and the options page read them and both are there with the times they had, nothing is written and the worker is asked nothing; with the clock right again the same. Slow by eight days: both get the slow time in one write, and with the clock right again both are gone and the "!" with them (extension#81, its comment 8099045909; a clock the case gives, no waiting)', T, async () => {
  await fromTheStart();
  await closeOptions();
  const one = await sameWorker();
  const T0 = Date.now(); // the true time
  const REFUSED = { asset_id: 'as_made_up_81' }; // an asset the core has never heard of: it refuses a save that names it
  const save = (name) => ({ key: `made-up-81-${name}`, request: { kind: 'link', url: `https://example.com/clock/${name}?step=2#part-3`, title: `编造的一页 ${name}`, entry: 'toolbar', ...REFUSED }, at: T0 - 2 * HOUR });
  const ends = async (name) => {
    await inWorker((queue) => chrome.storage.local.set({ queue }), [save(name)]);
    await emptied();
  };
  const shown = lines(row('编造的一页 an-hour-ago', 'https://example.com/clock/an-hour-ago?step=2#part-3'), row('编造的一页 a-minute-ago', 'https://example.com/clock/a-minute-ago?step=2#part-3'));

  /* the two lines are made by the extension itself, an hour and a minute before the true time */
  await clockAt(T0 - HOUR);
  await ends('an-hour-ago');
  await clockAt(T0 - MINUTE);
  await ends('a-minute-ago');
  await keeps('two lines', ['made-up-81-an-hour-ago', 'made-up-81-a-minute-ago']);
  const left = await kept();
  assert.deepEqual(left.map((l) => l.at), [T0 - HOUR, T0 - MINUTE], 'each line has the time its save ended');
  await marked('the mark', '!');
  const notified = await wouldNotify();
  assert.equal(notified.length, 2, 'the two saves that ended were said, each once');

  /** The lines are read at this time: by the worker (the browser's start, raised in it) and by an options page that
      is opened then. What is stored after it, what was written, what the page shows and asked. `wanted`: how many
      writes of the lines the worker's read is to make; they are waited for, and then, as when none is wanted, half
      a second more, in which one that is not wanted would come. */
  const readAt = async (now, wanted = 0) => {
    await forget();
    const before = await sets('notSaved');
    await clockAt(now);
    await inWorker(() => void chrome.runtime.onStartup.dispatch());
    if (wanted) await until('the write of the lines', async () => (await written('notSaved')).length >= wanted, 8000).catch(() => {});
    await sleep(500);
    const byTheWorker = { kept: await kept(), changes: (await written('notSaved')).length, writes: (await sets('notSaved')) - before };
    await openOptions();
    await until('the card', async () => (await card()).seen || (await kept()).length === 0, 5000).catch(() => {});
    await sleep(400);
    const read = { byTheWorker, kept: await kept(), changes: (await written('notSaved')).length, writes: (await sets('notSaved')) - before, card: await card(), asked: await asked(), mark: await mark() };
    await closeOptions();
    return read;
  };
  const untouched = (what, read) => {
    assert.deepEqual(read.byTheWorker, { kept: left, changes: 0, writes: 0 }, `${what}, read by the worker: both lines as they were, nothing written`);
    assert.deepEqual([read.kept, read.changes, read.writes, read.asked], [left, 0, 0, 0], `${what}, read by the options page: both lines as they were, nothing written, the worker asked nothing`);
    assert.deepEqual([read.card, read.mark], [shown, '!'], `${what}: the page shows both lines, and the mark stays`);
  };
  const found = {};
  const brief = (read) => ({ at: read.kept.map((l) => l.at - T0), changesOfTheLines: read.changes, writesOfTheLines: read.writes, askedTheWorker: read.asked, lines: read.card.rows.length, mark: read.mark });

  for (const [what, slowBy] of [['slow by two days', 2 * DAY], ['slow by a millisecond less than seven days', SEVEN_DAYS - 1]]) {
    const slow = await readAt(T0 - slowBy);
    untouched(`the clock ${what}`, slow);
    const right = await readAt(T0);
    untouched(`the clock right again, after it was ${what}`, right);
    found[what] = { slow: brief(slow), right: brief(right) };
  }

  /* slow by eight days: the accepted cost, pinned. Both lines are later than the slow time by more than seven days */
  const slowTime = T0 - 8 * DAY;
  const slow = await readAt(slowTime, 1);
  assert.deepEqual(slow.byTheWorker, { kept: left.map((l) => ({ ...l, at: slowTime })), changes: 1, writes: 1 }, 'slow by eight days, read by the worker: one write, both lines have the slow time and are otherwise what they were');
  assert.deepEqual([slow.kept, slow.changes, slow.writes, slow.asked], [left.map((l) => ({ ...l, at: slowTime })), 1, 1, 0], 'read by the options page then: nothing more is written');
  assert.deepEqual([slow.card, slow.mark], [shown, '!'], 'while the clock is slow both lines are shown');
  const right = await readAt(T0, 1);
  assert.deepEqual(right.byTheWorker, { kept: [], changes: 1, writes: 1 }, 'the clock right again, read by the worker: one write, and no line is left');
  assert.deepEqual([right.kept, right.changes, right.writes, right.asked, right.card, right.mark], [[], 1, 1, 0, NO_LINES, ''], 'both lines are gone, the card and the "!" with them');
  found['slow by eight days'] = { slow: brief(slow), right: brief(right) };

  const end = { handedToANotification: (await wouldNotify()).length - notified.length, sameWorker: await sameWorker(one) };
  console.log(`# found, a clock that was slow at one read (the times are given from the true time, in milliseconds), interface ${lang}: ${JSON.stringify(found)}; ${JSON.stringify(end)}`);
  assert.equal(end.handedToANotification, 0, 'nothing is handed to a notification when the lines are read, or when they go');
  assert.ok(end.sameWorker, 'one worker from the first step to the last: its clock was the one the case gave');
  await clockAt(null);
  await openOptions();
});
