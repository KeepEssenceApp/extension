/* extension#83. The options page says "Refused…" (or that the code expired, or that none was got), and the queue
   changes in what is stored: the sentence stays, with its button "Get another code", and the core is asked for no
   further code. The page draws again what it says about the saves that wait, and nothing else.

   How the queue comes to change then: this browser is not connected, and a save is pressed in another tab. The
   worker puts the save into the queue (and brings the options page to the front). Until now the options page
   followed every change of the queue with all that it does when it is opened, and that starts connecting again
   when no code is waited for: a new code stood where "Refused…" had been said, with one more code asked of the core
   and nothing pressed on the page (read from the script in extension#80, its comment 8099901849, first row of the
   table; not run then).

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  "Refused…" is said, and a save is pressed in another tab: the page still says "Refused…" beside the button
        "Get another code", with the code that was refused; the core was asked for no further code and heard
        nothing; the page says that one save waits, as an options page opened at that moment says it, to the
        letter. Then the button is pressed: one code, asked for by the press
     2  the same after a code that ran out
     3  the same after a code that could not be fetched
     4  connected, and the queue changes, it alone: the page reads the connection and the queue from what is
        stored, them alone, writes nothing and sends nothing; the small line that says what waits is, to the
        letter, that of an options page opened at that moment; an address typed and not saved stays
     5  "Refused…" is said, and the lines of the saves that were not saved and the queue change in one writing:
        both are drawn, "Refused…" stays, no further code. Then the two changes another options tab makes when
        the address is changed there, one after the other: after them the page is what an options page opened at
        that moment is
     6  the lines change together with the connection, or with the address: the page does all that it does when
        it is opened, as before. So does a change of the address alone, and the connection going away

   Cases 1 to 3 are the failing control. They were written before the script was changed and were red on the
   script as it was (main, de2d2f4), each at the one assertion that reads the four things together. They are here
   as they were written then, to the letter; what cases 4 to 6 need beyond them stands after case 3.

   What was changed: the page follows a change of the queue with what it says about the saves that wait, drawn
   from what is stored now, and no longer with all that it does when it is opened. That holds for every such
   change, whoever made it and whatever the page says at the moment, so it is the same for the three sentences of
   cases 1 to 3. A change of the connection or of the address is followed as before, whatever else changed with
   it (case 6).

   Cases 5 and 6 are what the look at extension PR #82 asked for (its comment 8102113707: a change of the lines
   together with another name was held by the text of the script alone). Which writings are whose: the worker
   writes the queue and the lines in two writings, never in one. The one writing of this extension that changes
   both is the options page's own, when the address is changed (it takes away the connection, the rules, the queue
   and the lines together, and writes the new address after that, by itself). In cases 5 and 6 such writings are
   made from another page of the extension: the same names in one writing, as that tab would write them. The one
   writing of case 6 that has the lines and the address together is made up by the case: the extension never
   writes those two together.

   In case 4 the saves that wait are put into what is stored by the case, each held back by a time that no case
   reaches, so that the worker sends nothing while the case reads.

   A save pressed in another tab. An automated browser cannot press the toolbar button, so the test build has an
   entry for it by the tab's id (src/background.ts, `keTest`), as in tests/e2e/extension.test.mjs. The tab is a tab
   of this same browser, with a page of the made-up site in front; no second person and no second window.

   How long is waited after the queue changed, before the page is looked at: 1500 ms, as in
   tests/e2e/options-shown-again.test.mjs (the sentence was seen to be replaced within 120 ms there).

   The clock. No case waits for time to pass. In 2 the code runs out because the core is told that its time is
   over; the page hears it the next time it asks, which it does every two seconds.

   An options page opened at that moment. While this browser is not connected such a page asks for a short code of
   its own. That one request is the opened page's; it is made after everything a case counted, and it is counted
   by itself.

   The saves pressed here are said in the page they were pressed on, so nothing raises a system notification; what
   the extension would hand to the browser's notifications is noted all the same and must be nothing. Made-up
   titles and addresses only (example.com, and the made-up site of this suite); nothing but 127.0.0.1 is talked
   to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
/* The words of the page, by the language of the build ("$1" is where the number goes). */
const WORDS = {
  zh: {
    refused: '被拒绝了，这个浏览器没有接入。',
    expired: '短码过期了，这个浏览器没有接入。',
    unreachable: '没取到短码：现在连不上 KeepEssence，过一会儿再试。',
    again: '再取一个短码',
    waiting: /^等你点允许。短码 \d+ 分钟内有效，只能用一次。$/,
    head: '有 $1 条没存进去：',
    seen: '知道了',
    toConnect: '有 $1 条还没存入，排着队。接入后自动存入，不用再点。',
    queued: '有 $1 条排着队，联网并接入后自动存入。',
    queuedBusy: '有 $1 条排着队，会自动存入。',
  },
  en: {
    refused: 'Refused. This browser is not connected.',
    expired: 'The code expired. This browser is not connected.',
    unreachable: 'No code: KeepEssence can’t be reached right now. Try again in a moment.',
    again: 'Get another code',
    waiting: /^Waiting for you to press Allow\. The code is valid for \d+ minutes and works once\.$/,
    head: '$1 not saved:',
    seen: 'Got it',
    toConnect: '$1 queued, not saved yet. Once you connect, they’ll be saved automatically. No need to press again.',
    queued: '$1 queued. They will be saved when you are online and connected.',
    queuedBusy: '$1 queued, to be saved automatically.',
  },
};
const CODE = /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/;
/** waited after the queue changed, before the page is looked at: well past the 120 ms within which a sentence was
    seen to be replaced */
const WELL_PAST = 1500;

let backend, site, context, id, options, aside, web, lang, profile;
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});
/** a sentence of the page with its number in it */
const says = (which, n) => WORDS[lang][which].replace('$1', String(n));

/* ---------------------------------------------------------------- the worker */

/** `step`, or an error that says what was not done in time */
const within = (what, ms, step) => Promise.race([step, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done after ${ms} ms`)), ms).unref())]);
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** The service worker that answers, woken if the browser put it to sleep. It is woken from the page that stands
    aside (below), not from the options page: what the options page sends is noted in these cases. */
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
const inWorker = (fn, arg) =>
  within('a step in the worker', 40000, (async () => {
    const worker = await sw();
    await worker.evaluate(QUIET);
    return worker.evaluate(fn, arg);
  })());
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored is
   read and changed, and the worker is woken: nothing of that goes through the options page, whose own readings and
   messages are what these cases note. It also notes every change of what is stored that the browser tells of: the
   names that changed. */
async function standAside() {
  aside = await context.newPage();
  await aside.goto(`chrome-extension://${id}/manifest.json`);
  await aside.evaluate(() => {
    window.keChanges = [];
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local') window.keChanges.push(Object.keys(changes).sort().join(','));
    });
  });
}
const stored = (key) => aside.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const waitingKeys = async () => ((await stored('queue')) ?? []).map((e) => e.key);
/** every change of what is stored since the last `forget`: the names that changed, one entry for each change */
const changes = () => aside.evaluate(() => [...window.keChanges]);
const forget = () => aside.evaluate(() => void (window.keChanges = []));
/** What is stored is changed by this page, and not by the worker: these entries are taken away in one writing. */
const takeAway = (...names) => aside.evaluate((n) => chrome.storage.local.remove(n), names);

/* ---------------------------------------------------------------- the core */

/** how often the core was asked for a short code, since it started */
const codesAsked = () => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/device-codes').length;
/** how many requests the core has heard, of any kind */
const heardSoFar = () => backend.fake.state.requests.length;
/** every request the core heard after its first `n`: the method and the path, a short code in it left out */
const heardSince = (n) => backend.fake.state.requests.slice(n).map((r) => `${r.method} ${r.path.replace(/^(\/v1\/device-codes\/)[^/]+/, '$1{code}')}`);

/* ---------------------------------------------------------------- the options page */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
/** the side of a page that connects, as it is on the page */
const sideOf = (page) =>
  page.evaluate(() => {
    const el = (name) => document.getElementById(name);
    return {
      view: el('connection').dataset.view,
      code: el('code').textContent,
      crossedOut: el('code').classList.contains('off'),
      says: el('code-state').textContent,
      as: el('code-state').className,
      again: el('again').checkVisibility() ? el('again').textContent : null,
      canBeOpened: !el('approve').disabled,
    };
  });
const side = () => sideOf(options);
/** the side that connects after a code ended (`says`: which sentence): the code crossed out, the sentence in the
    colour of a refusal, the button to get another one, and nothing to open */
const ended = (code, which) => ({ view: 'connect', code, crossedOut: true, says: WORDS[lang][which], as: 'danger', again: WORDS[lang].again, canBeOpened: false });
/** the side that connects when no code could be fetched: no code, the sentence, the button to get another one */
const NOT_FETCHED = () => ({ view: 'connect', code: '', crossedOut: false, says: WORDS[lang].unreachable, as: 'danger', again: WORDS[lang].again, canBeOpened: false });
const saying = (which) => until(`the page to say that the code ${which}`, async () => (await side()).says === WORDS[lang][which], 20000);
/** whether a side that connects shows a short code that waits to be allowed */
const waitsToBeAllowed = (now) => now.view === 'connect' && CODE.test(now.code) && !now.crossedOut && now.again === null && WORDS[lang].waiting.test(now.says);

/** Not connected, and a short code waits to be allowed: the code. A page that shows the button to get another code
    has it pressed, once. */
async function aWaitingCode() {
  backend.fake.state.inFront = null;
  if ((await side()).view === 'connected') await options.locator('#disconnect').click();
  await until('the connect view', async () => (await side()).view === 'connect', 30000);
  let pressed = false;
  return until(
    'a short code that waits',
    async () => {
      const now = await side();
      if (waitsToBeAllowed(now)) return now.code;
      if (!pressed && now.again !== null) {
        pressed = true;
        await options.locator('#again').click();
      }
      return null;
    },
    30000,
  );
}
/** A short code waited, and was refused: the code. The page says "Refused…". */
async function aRefusedCode() {
  const code = await aWaitingCode();
  assert.equal((await backend.deny(code)).status, 204, 'the core took the refusal');
  await saying('refused');
  return code;
}
/** What a page says about the saves that wait, as a person sees it: the sentence at the top of the card that
    connects (said while this browser is not connected) and the small line of a browser that is connected; null for
    one that is not shown. */
const waitsAsSeen = (page) =>
  page.evaluate(() => {
    const seen = (name) => (document.getElementById(name).checkVisibility() ? document.getElementById(name).textContent : null);
    return { atTheTop: seen('waiting-line'), small: seen('queued-line') };
  });
/** The same two, whole, as a page's document has them: each element with its attributes and its text. They are all
    that the page draws from the queue. */
const waitsWhole = (page) => page.evaluate(() => ['waiting-line', 'queued-line'].map((name) => document.getElementById(name).outerHTML).join('\n'));
/** An options page opened at this moment: read with `read` once it shows `view` (the side of the card that
    connects), and closed again. A page that is opened while this browser is not connected ('connect') asks for a
    short code of its own: it is read when that code waits and the rules fetched with it are kept, so that nothing
    of this page happens after it is closed. */
async function openedNow(read, view) {
  const rulesAt = async () => (await stored('meta'))?.at ?? 0;
  const was = await rulesAt();
  const fresh = await context.newPage();
  try {
    await fresh.goto(OPTIONS());
    await until(`the page opened now to show its side "${view}"`, async () => {
      const now = await sideOf(fresh);
      return view === 'connect' ? waitsToBeAllowed(now) : now.view === view;
    });
    if (view === 'connect') await until('the page opened now to keep the rules it fetched', async () => (await rulesAt()) !== was, 5000).catch(() => {});
    await sleep(400); // the browser has laid the page out
    return await read(fresh);
  } finally {
    await quietly(() => fresh.close());
    await options.bringToFront();
  }
}

/** From now on, what the page itself asks of what is stored is noted, and every message it sends: each reading,
    writing and taking away with the names it is about (nothing of what is stored under them), each message with its
    kind. The form is that of tests/e2e/options-shown-again.test.mjs. `noted` gives what was noted since, in the
    order it happened. */
const noting = () =>
  options.evaluate(() => {
    if (!globalThis.keNoted) {
      globalThis.keNoted = [];
      for (const what of ['get', 'set', 'remove', 'clear']) {
        const real = chrome.storage.local[what].bind(chrome.storage.local);
        chrome.storage.local[what] = (...args) => {
          const about = args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) ? Object.keys(args[0]) : [args[0]].flat();
          globalThis.keNoted.push(`${what} ${about.join(',')}`);
          return real(...args);
        };
      }
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, ...rest) => {
        globalThis.keNoted.push(`message ${message?.type ?? ''}`);
        return send(message, ...rest);
      };
    }
    globalThis.keNoted.length = 0;
  });
const noted = () => options.evaluate(() => [...(globalThis.keNoted ?? ['nothing was noted'])]);

/** From now on, everything that is written into the page's document is noted: a text, an element put in or taken
    out, an attribute, each with the element it happened in. Writing the same text again is a writing too. `written`
    gives what was noted since, each kind once. (What stands in a field is not in the document: it is read by itself.) */
const watching = () =>
  options.evaluate(() => {
    globalThis.keWatch?.disconnect();
    globalThis.keWritten = [];
    globalThis.keNote = (records) => {
      for (const r of records) {
        const el = r.target.nodeType === 1 ? r.target : r.target.parentElement;
        globalThis.keWritten.push(`${r.type}${r.attributeName ? ` ${r.attributeName}` : ''} in ${el?.id ? `#${el.id}` : (el?.tagName.toLowerCase() ?? 'a text')}`);
      }
    };
    globalThis.keWatch = new MutationObserver(globalThis.keNote);
    globalThis.keWatch.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  });
const written = () =>
  options.evaluate(() => {
    globalThis.keNote(globalThis.keWatch.takeRecords());
    return [...new Set(globalThis.keWritten)];
  });
/** written into the document where the page says what waits, and nowhere else */
const ONLY_WHAT_WAITS = (w) => / in #(waiting|queued)-line$/.test(w);

/** What is there to be read at this moment, and from now on everything is noted: what the core hears, what the page
    writes into its document, what it asks of what is stored and sends, what changes in what is stored. */
async function fromNow() {
  await forget();
  await watching();
  await noting();
  return { codes: codesAsked(), heard: heardSoFar() };
}
/** what happened since `from`: see `fromNow` */
const since = async (from) => ({ codesAsked: codesAsked() - from.codes, theCoreHeard: heardSince(from.heard), written: await written(), askedOfWhatIsStored: await noted(), changed: await changes() });

/* ---------------------------------------------------------------- a save pressed in another tab */

/** The other tab shows the page of the made-up site at `path` and is in front: its id, for the press. */
async function theOtherTabAt(path) {
  const address = `${site.url}${path}`;
  await web.goto(address);
  await web.bringToFront();
  return until('the tab of the page that is saved', () =>
    inWorker(async (a) => {
      const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      return tab?.url === a ? tab.id : null;
    }, address),
  );
}

/** The options page says that no code is waited for (`before`: its side that connects, as it is then), and this
    browser is not connected. A save is pressed in another tab, on the page of the made-up site at `path`: the worker
    puts it into the queue. Then, after a wait long enough to have seen a sentence replaced: the side that connects
    is as it was, the core was asked for no further code, the page says that one save waits, and it says it as an
    options page opened at that moment does, to the letter. What was read is put into `found`. */
async function aSaveIsPressedInAnotherTab(found, before, path) {
  const tab = await theOtherTabAt(path);
  const from = await fromNow();
  await inWorker((t) => void globalThis.keTest.toolbar(t), tab);
  await until('the save to wait in the queue', async () => (await waitingKeys()).length === 1);
  await until('the page to say that one save waits', async () => (await waitsAsSeen(options)).atTheTop === says('toConnect', 1), 10000).catch(() => {});
  await sleep(WELL_PAST);
  Object.assign(found, { before, after: await side(), waits: await waitsAsSeen(options), ...(await since(from)) });
  found.optionsPages = context.pages().filter((p) => p.url().startsWith(OPTIONS())).length;
  /* an options page opened now: it asks for a code of its own, after everything that was counted above */
  const here = await waitsWhole(options);
  found.asOnAPageOpenedNow = here === (await openedNow(waitsWhole, 'connect'));
  Object.assign(found, { afterThePageOpenedNow: await side(), codesAskedWithThePageOpenedNow: codesAsked() - from.codes });
  /* the four things, read together */
  assert.deepEqual(
    { after: found.after, codesAsked: found.codesAsked, waits: found.waits, asOnAPageOpenedNow: found.asOnAPageOpenedNow },
    { after: before, codesAsked: 0, waits: { atTheTop: says('toConnect', 1), small: null }, asOnAPageOpenedNow: true },
    'the sentence and the button to get another code are as they were, with the code that was there; no further POST /v1/device-codes; the page says that one save waits, as an options page opened now says it',
  );
  assert.deepEqual(found.theCoreHeard, [], 'the core heard nothing');
  assert.deepEqual(found.changed, ['queue'], 'one change of what is stored: the queue');
  assert.ok(!found.askedOfWhatIsStored.some((x) => /^(set|remove|clear) /.test(x)), `the page wrote nothing into what is stored: ${JSON.stringify(found.askedOfWhatIsStored)}`);
  assert.ok(found.written.length > 0 && found.written.every(ONLY_WHAT_WAITS), `written into the document: what the page says about the saves that wait, and nothing of the side that connects: ${JSON.stringify(found.written)}`);
  assert.equal(found.optionsPages, 1, 'the press brought the options page that was open to the front: no other was opened');
  assert.deepEqual([found.afterThePageOpenedNow, found.codesAskedWithThePageOpenedNow], [before, 1], 'the page opened now asked for the one code of its own; the page that was open is still as it was');
  assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
}
/** what a case leaves behind: nothing waits, and the page says so */
async function nothingWaits() {
  await takeAway('queue');
  await until('the page to say nothing about waiting', async () => JSON.stringify(await waitsAsSeen(options)) === JSON.stringify({ atTheTop: null, small: null }), 10000);
}

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext83-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* the page the browser opens by itself when the extension is installed: not connected, it asks for a short code */
  options = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await options.waitForLoadState();
  await standAside();
  /* the other tab: a page of the made-up site */
  web = await context.newPage();
  await web.goto(`${site.url}/another-tab`);
  await options.bringToFront();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   core, the site, the profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.inFront = null;
  await quietly(() => context?.close());
  await quietly(() => backend?.close());
  await quietly(() => site?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('"Refused…" is said, and a save is pressed in another tab while this browser is not connected: the save waits in the queue, the options page still says "Refused…" beside the button to get another code, the core was asked for no further code and heard nothing, and the page says that one save waits, as an options page opened at that moment says it; then the button is pressed and asks for one code (extension#83; before, the sentence was replaced by a new code and one more code was asked of the core, with nothing pressed on the page)', T, async () => {
  const found = {};
  try {
    const code = await aRefusedCode();
    const before = await side();
    assert.deepEqual(before, ended(code, 'refused'), 'the page says that the code was refused');
    await aSaveIsPressedInAnotherTab(found, before, '/pressed-while-refused');
    /* what a person does next is as it was: the button is pressed, and the press asks for one code; the save still waits */
    const asked = codesAsked();
    await options.locator('#again').click();
    const next = await until('the code the press asked for', async () => {
      const now = await side();
      return waitsToBeAllowed(now) ? now.code : null;
    });
    found.pressed = { code: next !== code, codesAsked: codesAsked() - asked, waits: await waitsAsSeen(options) };
    assert.deepEqual(found.pressed, { code: true, codesAsked: 1, waits: { atTheTop: says('toConnect', 1), small: null } }, 'the press asked for one code, another one; the page still says that one save waits');
  } finally {
    console.log(`# found, "Refused…" said and a save pressed in another tab, interface ${lang}: ${JSON.stringify(found)}`);
    await nothingWaits();
  }
});

/* ---------------------------------------------------------------- 2 */

test('the page says that the code expired, and a save is pressed in another tab: the page still says so beside the button to get another code, the core was asked for no further code and heard nothing, and the page says that one save waits, as an options page opened at that moment says it (extension#83; the same for the second way a page comes to wait for no code)', T, async () => {
  const found = {};
  try {
    /* The core is told that the code's time is over, and says so the next time the page asks about the code; the
       page then ends as it does when its own clock says that the time is over. No time is waited out. */
    const code = await aWaitingCode();
    backend.fake.state.codes.get(code).expires_at = new Date(Date.now() - 1000).toISOString();
    await saying('expired');
    const before = await side();
    assert.deepEqual(before, ended(code, 'expired'), 'the page says that the code expired');
    await aSaveIsPressedInAnotherTab(found, before, '/pressed-after-the-code-ran-out');
  } finally {
    console.log(`# found, a code that ran out and a save pressed in another tab, interface ${lang}: ${JSON.stringify(found)}`);
    await nothingWaits();
  }
});

/* ---------------------------------------------------------------- 3 */

test('the page says that no code was got, and a save is pressed in another tab: the page still says so beside the button to get another code, the core was asked for no further code and heard nothing, and the page says that one save waits, as an options page opened at that moment says it (extension#83; the same for the third way a page comes to wait for no code)', T, async () => {
  const found = {};
  try {
    /* What stands in front of the core answers the request for a code with a page of its own; the button is
       pressed, and the page says that no code was got. After that the core can be reached again: a page that
       asked now would get a code. */
    await aRefusedCode();
    backend.fake.state.inFront = { status: 503, body: '<!doctype html><title>A made-up page</title><p>Made up: not the core.</p>', where: (method, path) => method === 'POST' && path === '/v1/device-codes' };
    const asked = codesAsked();
    await options.locator('#again').click();
    await saying('unreachable');
    assert.equal(codesAsked(), asked + 1, 'the press asked for one code, and got none');
    backend.fake.state.inFront = null;
    const before = await side();
    assert.deepEqual(before, NOT_FETCHED(), 'the page says that no code was got');
    await aSaveIsPressedInAnotherTab(found, before, '/pressed-after-no-code-was-got');
  } finally {
    backend.fake.state.inFront = null;
    console.log(`# found, a code that was not fetched and a save pressed in another tab, interface ${lang}: ${JSON.stringify(found)}`);
    await nothingWaits();
  }
});

/* ================================================================ what cases 4 to 6 need beyond the control */

const DAY = 24 * 60 * 60 * 1000;
/** waited where a case only lets the page finish what it was told */
const SETTLED = 600;
const keptKeys = async () => ((await stored('notSaved')) ?? []).map((l) => l.key);
/** these entries are put into what is stored in one writing, by the page that stands aside */
const put = (entries) => aside.evaluate((o) => chrome.storage.local.set(o), entries);
/** Connected, and the core is not asked anything any more. */
async function connected() {
  backend.fake.state.inFront = null;
  if ((await side()).view !== 'connected') {
    assert.equal((await backend.approve(await aWaitingCode())).status, 200);
    await until('the connected view', async () => (await side()).view === 'connected', 30000);
  }
  let heard = -1;
  await until('the core to be asked nothing more', async () => {
    const before = heard;
    heard = heardSoFar();
    await sleep(400);
    return before === heard && heardSoFar() === heard;
  });
}
/** the card of the lines of the saves that were not saved, whole, as a page's document has it */
const cardWhole = (page) => page.evaluate(() => document.getElementById('not-saved').outerHTML);
/** the card of the lines as a person sees it */
const card = () =>
  options.evaluate(() => {
    const rows = [...document.querySelectorAll('#not-saved-list li')].map((li) => ({ text: li.firstElementChild.textContent, link: li.firstElementChild.getAttribute('href'), button: li.querySelector('button')?.textContent ?? null }));
    return { seen: document.getElementById('not-saved').checkVisibility(), head: document.getElementById('not-saved-line').textContent, rows };
  });
const row = (text, link) => ({ text, link, button: WORDS[lang].seen });
const lines = (...rows) => ({ seen: true, head: says('head', rows.length), rows });
const NO_LINES = { seen: false, head: '', rows: [] };
const NOTHING_WAITS = { atTheTop: null, small: null };
/** What a person sees of a page: which side of the card that connects is shown, every text that is shown (as the
    browser lays it out: nothing that is hidden is in it), and what stands in the address field. */
const seenOf = (page) => page.evaluate(() => ({ view: document.getElementById('connection').dataset.view, text: document.body.innerText, address: document.getElementById('server').value }));
/** written into the document where the page says what waits and in the card of the lines, and nowhere else */
const WHAT_WAITS_AND_THE_LINES = (w) => / in #((waiting|queued)-line|not-saved(-line|-next|-list|-name-\d+)?)$/.test(w) || / in (li|a|span|button)$/.test(w);
/** the two readings with which the page begins all that it does when it is opened: the address, then all the rest */
const AS_WHEN_OPENED = ['get server', 'get credential,device,deviceName,queue,notSaved'];
/** the code of a side that connects when one waits to be allowed; null otherwise */
const codeThatWaits = async () => {
  const now = await side();
  return waitsToBeAllowed(now) ? now.code : null;
};

/** A save that waits in the queue, made up: a link to a made-up page. */
const aSaveThatWaits = (name, more = {}) => ({ key: `made-up-83-waits-${name}`, request: { kind: 'link', url: `https://example.com/waits/${name}`, title: `编造的排着队的一页 ${name}`, entry: 'toolbar' }, at: Date.now() - 60000, ...more });
/** The same, held back: it is not to be sent before a time that no case reaches (as a save is that waits out the
    core's two minutes), so the worker sends nothing while this browser is connected. Which of its two sentences the
    page says follows `reached` alone. */
const heldBack = (name, more = {}) => aSaveThatWaits(name, { busy: { times: 1, until: Date.now() + 10 * 60 * 1000 }, ...more });
/** A line of a save that was not saved, made up. */
const aLine = (name) => ({ key: `made-up-83-line-${name}`, title: `编造的没存进去的一页 ${name}`, url: `https://example.com/not-saved/${name}?step=2#part-3`, at: Date.now() - DAY });

/* ---------------------------------------------------------------- 4 */

test('connected, and the queue changes in what is stored, it alone: the page reads the connection and the queue, them alone, writes nothing and sends nothing; the small line that says what waits is, to the letter, that of an options page opened at that moment; nothing else is written into the document, an address typed and not saved is still in its field, and the core heard nothing (extension#83; the shorter way draws all that the long way drew from the queue)', T, async () => {
  await connected();
  const TYPED = 'https://example.com/typed-and-not-saved-83';
  const address = options.locator('#server');
  const was = await address.inputValue();
  const [first, second] = [heldBack('first'), heldBack('second')];
  const found = [];
  let opened = false;
  /* one change of the queue alone, made by `change`; then what the page says, here and on a page opened now */
  const step = async (what, change, wantedKeys, wantedLine) => {
    const from = await fromNow();
    await change();
    await until(`${what}: what is stored`, async () => JSON.stringify(await waitingKeys()) === JSON.stringify(wantedKeys), 10000);
    await until(`${what}: the page`, async () => (await waitsAsSeen(options)).small === wantedLine, 10000).catch(() => {});
    await sleep(SETTLED);
    const happened = await since(from);
    const [seen, here, inTheField] = [await waitsAsSeen(options), await waitsWhole(options), await address.inputValue()];
    const now = await openedNow(waitsWhole, 'connected');
    found.push({ what, seen, same: here === now, inTheField, ...happened });
    assert.deepEqual(seen, { atTheTop: null, small: wantedLine }, `${what}: what the page says about the saves that wait`);
    assert.equal(here, now, `${what}: to the letter what an options page opened now has`);
    assert.deepEqual([happened.changed, happened.askedOfWhatIsStored, happened.theCoreHeard, happened.codesAsked], [['queue'], ['get credential,queue'], [], 0], `${what}: the queue alone changed in what is stored; the page read the connection and the queue, them alone, wrote nothing and sent nothing; the core heard nothing`);
    assert.ok(happened.written.length > 0 && happened.written.every(ONLY_WHAT_WAITS), `${what}: written into the document: what the page says about the saves that wait, and nothing else: ${JSON.stringify(happened.written)}`);
    assert.equal(inTheField, TYPED, `${what}: the typed address is still in the field`);
  };
  try {
    assert.equal(was, backend.url, 'the field holds the stored address: the core of this file');
    /* an address is typed over the one that is there and not saved; the keyboard is nowhere on the page */
    await options.locator('#advanced > summary').click();
    opened = true;
    await address.fill('');
    await address.pressSequentially(TYPED);
    await address.evaluate((el) => el.blur());
    assert.deepEqual([await address.inputValue(), await options.evaluate(() => document.activeElement === document.body)], [TYPED, true], 'typed, and the keyboard is not in the field');
    await step('a save came to wait', () => put({ queue: [first] }), [first.key], says('queued', 1));
    await step('a second came', () => put({ queue: [first, second] }), [first.key, second.key], says('queued', 2));
    /* the first was sent and something answered that could not take it: what waits no longer waits for the network */
    await step('one of them had reached something that could not take it', () => put({ queue: [{ ...first, reached: true }, second] }), [first.key, second.key], says('queuedBusy', 2));
    await step('nothing waits any more', () => takeAway('queue'), [], null);
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, connected and the queue alone changed, beside an options page opened at that moment, interface ${lang}: ${JSON.stringify(found)}`);
    /* the field as it was, the card closed again, nothing waits */
    await address.fill(was);
    if (opened) await options.locator('#advanced > summary').click();
    await takeAway('queue');
  }
});

/* ---------------------------------------------------------------- 5 */

test('"Refused…" is said, and the lines of the saves that were not saved and the queue change in one writing: both are drawn, each to the letter as an options page opened at that moment has it, the page still says "Refused…" beside the button to get another code, and the core was asked for no further code; then the two changes another options tab makes when the address is changed there, one after the other: the lines and what waits go with the first, the second is followed with all that the page does when it is opened, and the page is what an options page opened at that moment is (extension#83, for extension PR #82 comment 8102113707; the writings are made from another page of the extension: the worker never writes the lines and the queue in one writing)', T, async () => {
  /* an address this browser was not given leave to reach: the page asks for the leave, and asks the core nothing */
  const OTHER = 'http://localhost:8794';
  const [save, line] = [aSaveThatWaits('came-with-a-line'), aLine('came-with-a-save-that-waits')];
  const found = {};
  try {
    const code = await aRefusedCode();
    const before = await side();
    assert.deepEqual(before, ended(code, 'refused'), 'the page says that the code was refused');

    /* one writing with both names */
    let from = await fromNow();
    await put({ queue: [save], notSaved: [line] });
    await until('both to be stored', async () => (await waitingKeys()).length === 1 && (await keptKeys()).length === 1);
    await until('the page to show both', async () => (await waitsAsSeen(options)).atTheTop === says('toConnect', 1) && (await card()).rows.length === 1, 10000).catch(() => {});
    await sleep(WELL_PAST);
    found.both = { before, after: await side(), waits: await waitsAsSeen(options), card: await card(), ...(await since(from)) };
    const both = async (page) => [await waitsWhole(page), await cardWhole(page)];
    const here = await both(options);
    found.both.asOnAPageOpenedNow = JSON.stringify(here) === JSON.stringify(await openedNow(both, 'connect'));
    Object.assign(found.both, { afterThePageOpenedNow: await side(), codesAskedWithThePageOpenedNow: codesAsked() - from.codes });
    assert.deepEqual(
      { after: found.both.after, codesAsked: found.both.codesAsked, waits: found.both.waits, card: found.both.card, asOnAPageOpenedNow: found.both.asOnAPageOpenedNow },
      { after: before, codesAsked: 0, waits: { atTheTop: says('toConnect', 1), small: null }, card: lines(row(line.title, line.url)), asOnAPageOpenedNow: true },
      '"Refused…" and the button to get another code are as they were; no further POST /v1/device-codes; the page says that one save waits and shows the line, both as an options page opened now has them',
    );
    assert.deepEqual([found.both.changed, found.both.askedOfWhatIsStored, found.both.theCoreHeard], [['notSaved,queue'], ['get credential,queue'], []], 'one change of what is stored, with both names; the page read the connection and the queue, them alone (the lines came with the change), wrote nothing and sent nothing; the core heard nothing');
    assert.ok(found.both.written.length > 0 && found.both.written.every(WHAT_WAITS_AND_THE_LINES), `written into the document: what waits and the card of the lines, and nothing of the side that connects: ${JSON.stringify(found.both.written)}`);
    assert.deepEqual([found.both.afterThePageOpenedNow, found.both.codesAskedWithThePageOpenedNow], [before, 1], 'the page opened now asked for the one code of its own; the page that was open is still as it was');

    /* The address is changed in another options tab, which is not connected either. That tab takes away what
       belongs to the old address in one writing (here: the rules, the queue and the lines are there to go), and
       then writes the new address, by itself (src/options.ts, where "Change address" is followed). */
    assert.ok(await stored('meta'), 'the rules that were fetched with a code are stored');
    from = await fromNow();
    await aside.evaluate(async (next) => {
      await chrome.storage.local.remove(['credential', 'device', 'meta', 'queue', 'notSaved']);
      await chrome.storage.local.set({ server: next });
    }, OTHER);
    await until('the page to ask for the leave to reach the other address', async () => (await side()).view === 'grant', 10000).catch(() => {});
    await sleep(WELL_PAST);
    const happened = await since(from);
    const seen = await seenOf(options);
    const now = await openedNow(seenOf, 'grant');
    found.addressChangedInAnotherTab = { seen, same: JSON.stringify(seen) === JSON.stringify(now), waits: await waitsAsSeen(options), card: await card(), ...happened };
    assert.deepEqual(happened.changed, ['meta,notSaved,queue', 'server'], 'two changes of what is stored, one after the other: what belongs to the old address, then the address');
    assert.deepEqual(happened.askedOfWhatIsStored, ['get credential,queue', ...AS_WHEN_OPENED], 'the first is followed with what waits (the lines came with the change); the second with all that the page does when it is opened');
    assert.deepEqual(seen, now, 'after the two, what a person sees of the page is what an options page opened now shows: the same side, the same texts, the same address in the field');
    assert.deepEqual([seen.view, seen.address, seen.text.includes(OTHER), found.addressChangedInAnotherTab.waits, found.addressChangedInAnotherTab.card], ['grant', OTHER, true, NOTHING_WAITS, NO_LINES], 'it asks for the leave to reach the other address; nothing waits and no line is there');
    assert.deepEqual([happened.codesAsked, happened.theCoreHeard], [0, []], 'no code was asked for on the way, and the core heard nothing');
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, "Refused…" said and the lines and the queue changed in one writing; then the address changed in another tab, interface ${lang}: ${JSON.stringify(found)}`);
    /* the address the build was given again, nothing waits, no lines */
    await takeAway('server', 'queue', 'notSaved');
    await until('the side that connects again', async () => (await side()).view === 'connect', 15000);
  }
});

/* ---------------------------------------------------------------- 6 */

test('the lines of the saves that were not saved change together with the connection, or together with the address: the page does all that it does when it is opened, as before (not connected any more: it asks for one code; "Refused…" said: it asks for another code); so does a change of the address alone, and the connection going away by itself (extension#83, for extension PR #82 comment 8102113707: held until now by the text of the script alone; the writing that has the lines and the address together is made up by this case)', T, async () => {
  const found = {};
  /* what is read of one step: the side that connects, what waits, the lines, and what happened since `from` */
  const read = async (from) => {
    const [now, happened] = [await side(), await since(from)];
    return { side: now, aCodeWaits: waitsToBeAllowed(now), waits: await waitsAsSeen(options), card: await card(), ...happened };
  };
  /* the page began all that it does when it is opened, and did not read the queue by itself */
  const asWhenOpened = (r) => ({ began: r.askedOfWhatIsStored.slice(0, 2), theQueueByItself: r.askedOfWhatIsStored.includes('get credential,queue'), firstChange: r.changed[0] });
  try {
    /* connected; a save waits and a line is there. Everything that belongs to the address is taken away in one
       writing, as the options page does in another tab when the address is changed there */
    await connected();
    const gone = aLine('goes-with-the-connection');
    await put({ queue: [heldBack('goes-with-the-connection')], notSaved: [gone] });
    await until('the page to show both', async () => (await waitsAsSeen(options)).small === says('queued', 1) && (await card()).rows.length === 1, 10000);
    await sleep(SETTLED);
    let from = await fromNow();
    await takeAway('credential', 'device', 'meta', 'queue', 'notSaved');
    const code = await until('the page to ask for a code', codeThatWaits, 15000).catch(() => null);
    await sleep(SETTLED);
    found.withTheConnection = await read(from);
    assert.deepEqual(
      { view: found.withTheConnection.side.view, aCodeWaits: found.withTheConnection.aCodeWaits, codesAsked: found.withTheConnection.codesAsked, waits: found.withTheConnection.waits, card: found.withTheConnection.card, ...asWhenOpened(found.withTheConnection) },
      { view: 'connect', aCodeWaits: true, codesAsked: 1, waits: NOTHING_WAITS, card: NO_LINES, began: AS_WHEN_OPENED, theQueueByItself: false, firstChange: 'credential,device,meta,notSaved,queue' },
      'the lines went together with the connection: the page did all that it does when it is opened; it is not connected, asked for one code, and nothing waits and no line is there',
    );

    /* that code is refused. A line and the address are written in one writing (made up: the extension never writes
       these two together; the address is the one the build was given, now written out) */
    assert.equal((await backend.deny(code)).status, 204, 'the core took the refusal');
    await saying('refused');
    let refused = await side();
    const came = aLine('came-with-the-address');
    from = await fromNow();
    await put({ notSaved: [came], server: backend.url });
    await until('the page to ask for another code', async () => ((await codeThatWaits()) ?? refused.code) !== refused.code, 15000).catch(() => {});
    await sleep(SETTLED);
    found.withTheAddress = { refused: refused.code, ...(await read(from)) };
    assert.deepEqual(
      { aCodeWaits: found.withTheAddress.aCodeWaits, another: found.withTheAddress.side.code !== refused.code, codesAsked: found.withTheAddress.codesAsked, card: found.withTheAddress.card, ...asWhenOpened(found.withTheAddress) },
      { aCodeWaits: true, another: true, codesAsked: 1, card: lines(row(came.title, came.url)), began: AS_WHEN_OPENED, theQueueByItself: false, firstChange: 'notSaved,server' },
      'the lines changed together with the address: the page did all that it does when it is opened; it asked for another code, and the line is there',
    );

    /* refused again; the address changes by itself (the stored one is taken away: the build's own again) */
    assert.equal((await backend.deny(found.withTheAddress.side.code)).status, 204, 'the core took the refusal');
    await saying('refused');
    refused = await side();
    from = await fromNow();
    await takeAway('server');
    await until('the page to ask for another code', async () => ((await codeThatWaits()) ?? refused.code) !== refused.code, 15000).catch(() => {});
    await sleep(SETTLED);
    found.theAddressAlone = { refused: refused.code, ...(await read(from)) };
    assert.deepEqual(
      { aCodeWaits: found.theAddressAlone.aCodeWaits, another: found.theAddressAlone.side.code !== refused.code, codesAsked: found.theAddressAlone.codesAsked, ...asWhenOpened(found.theAddressAlone) },
      { aCodeWaits: true, another: true, codesAsked: 1, began: AS_WHEN_OPENED, theQueueByItself: false, firstChange: 'server' },
      'the address alone changed: the page did all that it does when it is opened, and asked for another code',
    );

    /* connected again; the connection is taken away by itself, as the worker does when the core no longer knows
       this browser */
    await connected();
    from = await fromNow();
    await takeAway('credential', 'device');
    await until('the page to ask for a code', codeThatWaits, 15000).catch(() => {});
    await sleep(SETTLED);
    found.theConnectionAlone = await read(from);
    assert.deepEqual(
      { view: found.theConnectionAlone.side.view, aCodeWaits: found.theConnectionAlone.aCodeWaits, codesAsked: found.theConnectionAlone.codesAsked, ...asWhenOpened(found.theConnectionAlone) },
      { view: 'connect', aCodeWaits: true, codesAsked: 1, began: AS_WHEN_OPENED, theQueueByItself: false, firstChange: 'credential,device' },
      'the connection went: the page did all that it does when it is opened, and asked for one code',
    );
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, the lines changed together with the connection or with the address; the address alone; the connection alone, interface ${lang}: ${JSON.stringify(found)}`);
    await takeAway('server', 'queue', 'notSaved');
  }
});
