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

   Cases 1 to 3 are the failing control. They were written before the script was changed and were red on the
   script as it was (main, de2d2f4), each at the one assertion that reads the four things together.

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
