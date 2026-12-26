/* extension#80. The options page shown again (its tab, or its window, was not in front) looks at the lines of the
   saves that were not saved, and at nothing else.

   Since extension#73 (v1.4.2) the page did, when it was shown again, all that it does when it is opened. That also
   starts connecting again when no code is waited for, and puts the stored address back into its field. Measured
   with real tab switches after extension PR #78 was merged (its comment 8098785085; v1.4.1 did none of it):

     - a short code was refused: within 120 ms of coming back the sentence "Refused…" was replaced by a new code,
       and one more code was asked of the core with nothing pressed
     - an address typed into the address field and not saved, the keyboard in another field: put back to the
       stored address

   In a real Chromium with the unpacked test build, against the fake core on this machine:

     1  a short code is refused, once while the page is not shown and once while it is in front: shown again, the
        page still says "Refused…" beside the button "Get another code", nothing in its document was written, and
        the core heard nothing: no further `POST /v1/device-codes`
     2  the same after a code that ran out, and after a code that could not be fetched
     3  an address typed into the address field and not saved, the keyboard in another field: shown again, the
        typed address is still in the field
     4  what the page asks of what is stored when it is shown again: the lines, they alone, and it writes nothing;
        the worker is asked to take lines out only when one is to go, and it is the worker that writes; the page
        follows that writing with the lines alone, and reads nothing more
     5  becoming hidden does nothing, also when a line has had its seven days in the meantime
     6  "Refused…" is said, and a line has had its seven days while the page was not shown: shown again, the line
        is gone from the page and from what is stored and the "!" with it, the page still says "Refused…" beside
        the button "Get another code", and the core was asked for no further code
     7  "Refused…" is said and "Got it" is pressed on a line, or a line comes: the line goes, or is there, and the
        page still says "Refused…" beside the button; an address typed and not saved stays; no further code
     8  after a change of the lines alone, the card of the lines is, to the letter, the card of an options page
        opened at that moment; a line that has had its seven days and comes with such a change is not drawn, and
        the worker is asked to take it out, as when the page is opened

   Case 6 is what the ticket added after the first commit of this change was read (its comment 8099649216). It
   was written before the script was changed for it, and it was red on the script as that commit left it
   (1c9e2ba): the page shown again asked the worker to take the line out, the worker wrote the lines, and the page
   followed that change of what is stored with all that it does when it is opened. No code was waited for, so it
   started connecting again: a new code where "Refused…" had been said, one more code asked of the core, nothing
   pressed. In case 6, as in all the others, the page is told by hand that it is hidden and shown (below): it is
   not a real tab switch, and it does not stand for one.

   What was changed for it: the page follows a change of the lines alone with the lines alone (they are drawn from
   what they are now), and no longer with all that it does when it is opened. That holds for every such change,
   whoever made it, so it also holds for "Got it" pressed on a line while "Refused…" is said, which ended in a new
   code before this ticket as well (case 7). The card of the lines is the one thing on the page that comes from
   the lines; case 8 holds that the shorter way draws all of it.

   That a line whose seven days ended while the page was not shown is gone when it is shown again, also from what
   is stored, and the "!" with the last one, is case 4 of tests/e2e/not-saved-kept.test.mjs, as it was.

   The page shown again. A page that Playwright drives never changes its visibility by itself: with another tab in
   front `document.visibilityState` stays "visible" and no `visibilitychange` is raised (measured, docs/pitfalls.md).
   So the page is told by hand, as in tests/e2e/not-saved-kept.test.mjs: the two properties the page's script reads
   are given the value, and the event is raised on the document. What a real browser does when a tab comes to the
   front is not run here.

   How long is waited after the page is shown again: 1500 ms, more than twelve times the 120 ms within which the
   sentence was seen to be replaced.

   The clock. No case waits for time to pass. In 4 and 5 the worker and the options page are told what time it is
   (`Date.now` is replaced in both), and the case moves that time. In 2 the code runs out because the core is told
   that its time is over; the page hears it the next time it asks, which it does every two seconds.

   No save is made here, so nothing can raise a system notification; what the extension would hand to the browser's
   notifications is noted all the same and must be nothing. Made-up titles and addresses only (example.com);
   nothing but 127.0.0.1 is talked to. */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, until } from './helpers.mjs';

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
  },
  en: {
    refused: 'Refused. This browser is not connected.',
    expired: 'The code expired. This browser is not connected.',
    unreachable: 'No code: KeepEssence can’t be reached right now. Try again in a moment.',
    again: 'Get another code',
    waiting: /^Waiting for you to press Allow\. The code is valid for \d+ minutes and works once\.$/,
    head: '$1 not saved:',
    seen: 'Got it',
  },
};
const CODE = /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/;
const DAY = 24 * 60 * 60 * 1000;
/** how long a line stays: this file's own number, not read from the source */
const SEVEN_DAYS = 7 * DAY;
/** waited after the page is shown again, before it is looked at: well past the 120 ms of the measurement */
const WELL_PAST = 1500;

let backend, context, id, options, aside, lang, profile;
/** the time the worker and the options page are told it is; null: the real one */
let clock = null;
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});

/* ---------------------------------------------------------------- the worker and the clock */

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
/** What time it is, where this is run: `t`, or the real time again with null. */
const CLOCK = (t) => {
  globalThis.keRealNow ??= Date.now;
  Date.now = t == null ? globalThis.keRealNow : () => t;
};
const inWorker = (fn, arg) =>
  within('a step in the worker', 40000, (async () => {
    const worker = await sw();
    await worker.evaluate(QUIET);
    await worker.evaluate(CLOCK, clock);
    return worker.evaluate(fn, arg);
  })());
/** the clock of the worker and of the options page */
async function clockAt(t) {
  clock = t;
  await inWorker(() => {});
  await options.evaluate(CLOCK, clock);
}
const wouldNotify = () => inWorker(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);

/* A page of the extension that is not the options page (its manifest, shown as text). From it what is stored and
   the mark are read, the lines are put into what is stored, and the worker is woken: nothing of that goes through
   the options page, whose own readings and messages are what these cases note. It also notes every change of what
   is stored that the browser tells of: the names that changed. */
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
const kept = async () => (await stored('notSaved')) ?? [];
/** the mark on the button, for the whole button */
const mark = () => aside.evaluate(() => chrome.action.getBadgeText({}));
/** every change of what is stored since the last `forget`: the names that changed, one entry for each change */
const changes = () => aside.evaluate(() => [...window.keChanges]);
const forget = () => aside.evaluate(() => void (window.keChanges = []));
/** The lines are put into what is stored as they are given, by this page and not by the worker. */
const seed = (lines) => aside.evaluate((l) => chrome.storage.local.set({ notSaved: l }), lines);

/* ---------------------------------------------------------------- the core */

/** how often the core was asked for a short code, since it started */
const codesAsked = () => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/device-codes').length;
/** how many requests the core has heard, of any kind */
const heardSoFar = () => backend.fake.state.requests.length;
/** every request the core heard after its first `n`: the method and the path, a short code in it left out */
const heardSince = (n) => backend.fake.state.requests.slice(n).map((r) => `${r.method} ${r.path.replace(/^(\/v1\/device-codes\/)[^/]+/, '$1{code}')}`);

/* ---------------------------------------------------------------- the options page */

const OPTIONS = () => `chrome-extension://${id}/options.html`;
/** the side of the page that connects, as it is on the page */
const side = () =>
  options.evaluate(() => {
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
/** the side that connects after a code ended (`says`: which sentence): the code crossed out, the sentence in the
    colour of a refusal, the button to get another one, and nothing to open */
const ended = (code, says) => ({ view: 'connect', code, crossedOut: true, says: WORDS[lang][says], as: 'danger', again: WORDS[lang].again, canBeOpened: false });
const saying = (which) => until(`the page to say that the code ${which}`, async () => (await side()).says === WORDS[lang][which], 20000);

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
      if (CODE.test(now.code) && !now.crossedOut && now.again === null && WORDS[lang].waiting.test(now.says)) return now.code;
      if (!pressed && now.again !== null) {
        pressed = true;
        await options.locator('#again').click();
      }
      return null;
    },
    30000,
  );
}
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

/** From now on, what the page itself asks of what is stored is noted, and every message it sends: each reading,
    writing and taking away with the names it is about (nothing of what is stored under them), each message with its
    kind. The form is that of tests/e2e/disconnecting.test.mjs (extension#68), with the messages added. `noted`
    gives what was noted since, in the order it happened. */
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
/** the page shown again did the one thing: it read the lines, and nothing else happened anywhere */
const ONLY_THE_LINES_READ = { codesAsked: 0, theCoreHeard: [], written: [], askedOfWhatIsStored: ['get notSaved'], changed: [] };

/** the card of the lines, whole, as a page's document has it: every element, every text and every attribute */
const cardWhole = (page) => page.evaluate(() => document.getElementById('not-saved').outerHTML);
/** The same card on an options page opened at this moment, which is closed again. Only asked for while connected:
    an options page that is opened while not connected asks for a short code of its own. */
async function cardOfAPageOpenedNow() {
  const fresh = await context.newPage();
  try {
    await fresh.goto(OPTIONS());
    await until('the page opened now to show the connection', async () => (await fresh.evaluate(() => document.getElementById('connection').dataset.view)) === 'connected', 15000);
    await sleep(400); // the lines are drawn before the connection is; the browser has laid them out
    return await cardWhole(fresh);
  } finally {
    await quietly(() => fresh.close());
    await options.bringToFront();
  }
}

before(async () => {
  backend = await startBackend();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext80-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* the page the browser opens by itself when the extension is installed: not connected, it asks for a short code */
  options = await until('the options page of the first start', () => context.pages().find((p) => p.url().startsWith(OPTIONS())));
  await options.waitForLoadState();
  await standAside();
  await options.bringToFront();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

/* Everything this file started is ended here, each thing by itself and whatever the cases did: the browser, the
   core, the profile. */
after(async () => {
  if (backend?.fake) backend.fake.state.inFront = null;
  await quietly(() => context?.close());
  await quietly(() => backend?.close());
  await quietly(() => profile && rmSync(profile, { recursive: true, force: true }));
});

/* ---------------------------------------------------------------- 1 */

test('a short code was refused, while the options page was not shown or while it was in front: shown again, the page still says "Refused…" beside the button to get another code, nothing was written into its document, and the core was asked for no further code and heard nothing (extension#80; before, the sentence was replaced by a new code and one more code was asked of the core; the page is told by hand that it is hidden and shown)', T, async () => {
  const found = {};
  try {
    /* a code waits; the page is not shown; the code is refused elsewhere; the page is shown again */
    const first = await aWaitingCode();
    await shownAs('hidden');
    assert.equal((await backend.deny(first)).status, 204, 'the core took the refusal');
    await saying('refused');
    const whileNotShown = await side();
    assert.deepEqual(whileNotShown, ended(first, 'refused'), 'the page says that the code was refused');
    let from = await fromNow();
    await shownAs('visible');
    await sleep(WELL_PAST);
    found.refusedWhileNotShown = { before: whileNotShown, after: await side(), ...(await since(from)) };
    assert.deepEqual(found.refusedWhileNotShown.after, whileNotShown, 'shown again: the sentence and the button are as they were');
    assert.equal(found.refusedWhileNotShown.codesAsked, 0, 'no further POST /v1/device-codes');
    assert.deepEqual({ ...found.refusedWhileNotShown, before: 0, after: 0 }, { before: 0, after: 0, ...ONLY_THE_LINES_READ }, 'the lines were read, and nothing else happened');

    /* the button is pressed: one more code, asked for by the press. It is refused while the page is in front; then
       the page is not shown, and shown again */
    const asked = codesAsked();
    const second = await aWaitingCode();
    assert.ok(second !== first && codesAsked() === asked + 1, 'the press asked for one code');
    assert.equal((await backend.deny(second)).status, 204, 'the core took the refusal');
    await saying('refused');
    const inFront = await side();
    assert.deepEqual(inFront, ended(second, 'refused'), 'the page says that the code was refused');
    from = await fromNow();
    await shownAs('hidden');
    await sleep(300);
    await shownAs('visible');
    await sleep(WELL_PAST);
    found.refusedInFront = { before: inFront, after: await side(), ...(await since(from)) };
    assert.deepEqual(found.refusedInFront.after, inFront, 'shown again: the sentence and the button are as they were');
    assert.equal(found.refusedInFront.codesAsked, 0, 'no further POST /v1/device-codes');
    assert.deepEqual({ ...found.refusedInFront, before: 0, after: 0 }, { before: 0, after: 0, ...ONLY_THE_LINES_READ }, 'the lines were read, and nothing else happened');
    assert.equal(codesAsked(), asked + 1, 'in all: the one code the press asked for');
  } finally {
    console.log(`# found, a short code refused and the options page told that it is hidden and shown again, interface ${lang}: ${JSON.stringify(found)}`);
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 2 */

test('a short code ran out, or none could be fetched: shown again, the page still says so beside the button to get another code, and the core was asked for no further code and heard nothing (extension#80; the two other ways a page comes to wait for no code)', T, async () => {
  const found = {};
  try {
    /* ran out. The core is told that the code's time is over, and says so the next time the page asks about the
       code; the page then ends as it does when its own clock says that the time is over. No time is waited out. */
    const code = await aWaitingCode();
    backend.fake.state.codes.get(code).expires_at = new Date(Date.now() - 1000).toISOString();
    await saying('expired');
    const ranOut = await side();
    assert.deepEqual(ranOut, ended(code, 'expired'), 'the page says that the code expired');
    let from = await fromNow();
    await shownAs('hidden');
    await sleep(300);
    await shownAs('visible');
    await sleep(WELL_PAST);
    found.ranOut = { before: ranOut, after: await side(), ...(await since(from)) };
    assert.deepEqual(found.ranOut.after, ranOut, 'shown again: the sentence and the button are as they were');
    assert.equal(found.ranOut.codesAsked, 0, 'no further POST /v1/device-codes');
    assert.deepEqual({ ...found.ranOut, before: 0, after: 0 }, { before: 0, after: 0, ...ONLY_THE_LINES_READ }, 'the lines were read, and nothing else happened');

    /* not fetched. What stands in front of the core answers the request for a code with a page of its own; the
       button is pressed, and the page says that no code was got */
    backend.fake.state.inFront = { status: 503, body: '<!doctype html><title>A made-up page</title><p>Made up: not the core.</p>', where: (method, path) => method === 'POST' && path === '/v1/device-codes' };
    const asked = codesAsked();
    await options.locator('#again').click();
    await saying('unreachable');
    assert.equal(codesAsked(), asked + 1, 'the press asked for one code, and got none');
    const notFetched = await side();
    assert.deepEqual(notFetched, { view: 'connect', code: '', crossedOut: false, says: WORDS[lang].unreachable, as: 'danger', again: WORDS[lang].again, canBeOpened: false }, 'the page says that no code was got');
    from = await fromNow();
    await shownAs('hidden');
    await sleep(300);
    await shownAs('visible');
    await sleep(WELL_PAST);
    found.notFetched = { before: notFetched, after: await side(), ...(await since(from)) };
    assert.deepEqual(found.notFetched.after, notFetched, 'shown again: the sentence and the button are as they were');
    assert.equal(found.notFetched.codesAsked, 0, 'no further POST /v1/device-codes');
    assert.deepEqual({ ...found.notFetched, before: 0, after: 0 }, { before: 0, after: 0, ...ONLY_THE_LINES_READ }, 'the lines were read, and nothing else happened');
  } finally {
    backend.fake.state.inFront = null;
    console.log(`# found, a short code that ran out and one that was not fetched, the options page told that it is hidden and shown again, interface ${lang}: ${JSON.stringify(found)}`);
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 3 */

test('an address typed into the address field and not saved, with the keyboard in another field: shown again, the typed address is still in the field, the keyboard is where it was, and nothing was saved (extension#80; before, the field was put back to the stored address)', T, async () => {
  const TYPED = 'https://example.com/typed-and-not-saved-80';
  const address = options.locator('#server');
  const code = await aWaitingCode();
  const was = await address.inputValue();
  const where = () => options.evaluate(() => document.activeElement?.id ?? null);
  let found;
  try {
    assert.equal(was, backend.url, 'the field holds the stored address: the core of this file');
    /* the card of the address is opened, the address typed over the one that is there, and the keyboard is put
       into the field of the name; "Change address" is not pressed */
    await options.locator('#advanced > summary').click();
    await address.fill('');
    await address.pressSequentially(TYPED);
    await options.locator('#name').focus();
    assert.deepEqual([await address.inputValue(), await where()], [TYPED, 'name'], 'typed, and the keyboard is in another field');
    const before = await side();
    const from = await fromNow();
    await shownAs('hidden');
    await sleep(300);
    await shownAs('visible');
    await sleep(WELL_PAST);
    const happened = await since(from);
    found = { stored: was, typed: TYPED, inTheFieldAfter: await address.inputValue(), keyboardIn: await where(), storedAddress: (await stored('server')) ?? null, before, after: await side(), ...happened };
    assert.equal(found.inTheFieldAfter, TYPED, 'shown again: the typed address is still in the field');
    assert.equal(found.keyboardIn, 'name', 'and the keyboard is where it was');
    assert.equal(found.storedAddress, null, 'nothing was saved: no address is stored, the core is the one the build was given');
    /* the code still waits: the page went on asking the core about it, and asked for no other */
    assert.deepEqual([found.after, found.before.code], [found.before, code], 'the side that connects is as it was');
    assert.equal(happened.codesAsked, 0, 'no further POST /v1/device-codes');
    assert.ok(happened.theCoreHeard.every((r) => r === 'GET /v1/device-codes/{code}'), `the core heard nothing but the page asking about its code: ${JSON.stringify(happened.theCoreHeard)}`);
    assert.deepEqual({ ...happened, theCoreHeard: [] }, ONLY_THE_LINES_READ, 'the lines were read, and nothing else happened');
  } finally {
    console.log(`# found, an address typed and not saved, the options page told that it is hidden and shown again, interface ${lang}: ${JSON.stringify(found)}`);
    /* the field as it was, the card closed again */
    await address.fill(was);
    await options.locator('#advanced > summary').click();
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 4 */

test('the options page shown again reads the lines from what is stored, them alone, and writes nothing; with no line to go it sends nothing and draws nothing again; with a line that has had its seven days it asks the worker once to take it out, the worker writes, and the page follows that change of the lines with the lines alone: it reads nothing more (extension#80; a clock the case gives, no waiting)', T, async () => {
  await connected();
  const T1 = Date.now();
  const first = { key: 'made-up-80-read-first', title: '编造的先到期的一页', url: 'https://example.com/shown-again/first?step=2#part-3', at: T1 - SEVEN_DAYS + 1 };
  const second = { key: 'made-up-80-read-second', url: 'https://example.com/shown-again/second?step=2#part-3', at: T1 - DAY };
  const both = lines(row('编造的先到期的一页', first.url), row('https://example.com/shown-again/second', second.url));
  const found = {};
  try {
    await clockAt(T1);
    await seed([first, second]);
    await shows('two lines', both);
    await marked('the mark', '!');
    await sleep(400); // the page has followed the lines that were put there

    /* nothing to go: hidden, shown again */
    let from = await fromNow();
    await shownAs('hidden');
    await sleep(300);
    await shownAs('visible');
    await sleep(WELL_PAST);
    found.nothingToGo = { ...(await since(from)), kept: (await kept()).map((l) => l.key), card: await card(), mark: await mark() };
    assert.deepEqual(found.nothingToGo, { ...ONLY_THE_LINES_READ, kept: [first.key, second.key], card: both, mark: '!' }, 'the lines were read, by themselves; nothing was sent, written, drawn again or changed');

    /* the clock moves to the first line's seven days while the page is not shown; shown again */
    await shownAs('hidden');
    await clockAt(T1 + 1);
    await sleep(300);
    from = await fromNow();
    await shownAs('visible');
    await shows('the line that had its seven days gone', lines(row('https://example.com/shown-again/second', second.url)));
    await keeps('and gone from what is stored', [second.key]);
    await sleep(WELL_PAST);
    found.aLineToGo = { ...(await since(from)), kept: (await kept()).map((l) => l.key), mark: await mark() };
    /* in this order: the lines read by themselves; the worker asked, once. The worker's writing is a change of the
       lines alone, which the page follows with the lines alone: they are handed to it with the change, and it reads
       nothing more. (Before the second commit of this ticket it went on with all that it does when it is opened,
       and two more readings stood here: 'get server', 'get credential,device,deviceName,queue,notSaved'.) */
    assert.deepEqual(found.aLineToGo.askedOfWhatIsStored, ['get notSaved', 'message ke-tidy'], 'what the page read and sent, in its order');
    assert.ok(!found.aLineToGo.askedOfWhatIsStored.some((x) => /^(set|remove|clear) /.test(x)), 'the page wrote nothing: it is the worker that takes the line out');
    assert.deepEqual(found.aLineToGo.changed, ['notSaved'], 'one change of what is stored: the lines');
    assert.deepEqual([found.aLineToGo.kept, found.aLineToGo.mark, found.aLineToGo.codesAsked, found.aLineToGo.theCoreHeard], [[second.key], '!', 0, []], 'a line is left, so the mark stays; the core heard nothing');
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, what the options page asks of what is stored when it is told that it is shown again, interface ${lang}: ${JSON.stringify(found)}`);
    await clockAt(null);
    await inWorker(() => chrome.storage.local.remove('notSaved'));
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 5 */

test('becoming hidden does nothing: the page reads nothing, sends nothing and writes nothing, also when a line has had its seven days in the meantime; the line stays until the page is shown again (extension#80)', T, async () => {
  await connected();
  const T1 = Date.now();
  const first = { key: 'made-up-80-hidden-first', title: '编造的先到期的一页', url: 'https://example.com/hidden/first?step=2#part-3', at: T1 - SEVEN_DAYS + 1 };
  const second = { key: 'made-up-80-hidden-second', url: 'https://example.com/hidden/second?step=2#part-3', at: T1 - DAY };
  const both = lines(row('编造的先到期的一页', first.url), row('https://example.com/hidden/second', second.url));
  const NOTHING = { codesAsked: 0, theCoreHeard: [], written: [], askedOfWhatIsStored: [], changed: [] };
  const found = {};
  try {
    await clockAt(T1);
    await seed([first, second]);
    await shows('two lines', both);
    await marked('the mark', '!');
    await sleep(400); // the page has followed the lines that were put there
    /* the clock moves to the first line's seven days while the page is in front: nothing looks (there is no timer),
       so the line is still there when the page becomes hidden */
    await clockAt(T1 + 1);
    const from = await fromNow();
    await shownAs('hidden');
    await sleep(WELL_PAST);
    found.becameHidden = { ...(await since(from)), kept: (await kept()).map((l) => l.key), card: await card(), mark: await mark() };
    assert.deepEqual(found.becameHidden, { ...NOTHING, kept: [first.key, second.key], card: both, mark: '!' }, 'nothing was read, sent, written or changed, and the line is still there');
    /* hidden once more, without having been shown in between: nothing again */
    await shownAs('hidden');
    await sleep(300);
    assert.deepEqual(await since(from), NOTHING, 'told twice: nothing');
    /* shown again: now the line goes */
    await shownAs('visible');
    await shows('the line that had its seven days gone', lines(row('https://example.com/hidden/second', second.url)));
    await keeps('and gone from what is stored', [second.key]);
    found.shownAgain = { kept: (await kept()).map((l) => l.key), mark: await mark() };
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, the options page told that it is hidden, interface ${lang}: ${JSON.stringify(found)}`);
    await clockAt(null);
    await inWorker(() => chrome.storage.local.remove('notSaved'));
    await shows('no card', NO_LINES);
    await marked('no mark', '');
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 6 */

test('"Refused…" is said, and a line has had its seven days while the page was not shown: shown again, the line is gone from the page and from what is stored and the "!" with it, the page still says "Refused…" beside the button to get another code, and the core was asked for no further code and heard nothing (extension#80, its comment 8099649216; before, taking the line out ended in a new code; the page is told by hand that it is hidden and shown, which is not a real tab switch; a clock the case gives, no waiting)', T, async () => {
  const T1 = Date.now();
  const line = { key: 'made-up-80-refused-and-a-line-to-go', title: '编造的到期的一页', url: 'https://example.com/refused/a-line-to-go?step=2#part-3', at: T1 - SEVEN_DAYS + 1 };
  const found = {};
  try {
    /* a code waits, and one line is there, one millisecond short of its seven days */
    const code = await aWaitingCode();
    await clockAt(T1);
    await seed([line]);
    await shows('the line', lines(row('编造的到期的一页', line.url)));
    await marked('the mark', '!');
    await sleep(400); // the page has followed the line that was put there
    assert.equal((await side()).code, code, 'the code still waits');
    /* the page is not shown; the code is refused elsewhere; the line has its seven days; the page is shown again */
    await shownAs('hidden');
    assert.equal((await backend.deny(code)).status, 204, 'the core took the refusal');
    await saying('refused');
    const before = await side();
    assert.deepEqual(before, ended(code, 'refused'), 'the page says that the code was refused');
    assert.deepEqual([(await kept()).map((l) => l.key), await mark()], [[line.key], '!'], 'the line is still there, and the mark');
    await clockAt(T1 + 1);
    const from = await fromNow();
    await shownAs('visible');
    await shows('the line that had its seven days gone, and the card with it', NO_LINES);
    await keeps('and gone from what is stored', []);
    await marked('and the "!" with the last line', '');
    await sleep(WELL_PAST);
    Object.assign(found, { before, after: await side(), card: await card(), kept: (await kept()).map((l) => l.key), mark: await mark(), ...(await since(from)) });
    /* the three things, read together */
    assert.deepEqual(
      { card: found.card, kept: found.kept, mark: found.mark, after: found.after, codesAsked: found.codesAsked },
      { card: NO_LINES, kept: [], mark: '', after: before, codesAsked: 0 },
      'the line and the "!" are gone; "Refused…" and the button to get another code are as they were; no further POST /v1/device-codes',
    );
    assert.deepEqual(found.theCoreHeard, [], 'the core heard nothing');
    /* it is the worker that took the line out: one change of what is stored, the lines, and nothing written by the page */
    assert.deepEqual(found.changed, ['notSaved'], 'one change of what is stored: the lines');
    assert.ok(!found.askedOfWhatIsStored.some((x) => /^(set|remove|clear) /.test(x)), `the page wrote nothing into what is stored: ${JSON.stringify(found.askedOfWhatIsStored)}`);
    /* what was written into the document is the card of the lines going, and nothing of the side that connects */
    assert.ok(found.written.length > 0 && found.written.every((w) => / in #not-saved(-line|-next|-list)?$/.test(w)), `written into the document: the card of the lines, and nothing else: ${JSON.stringify(found.written)}`);
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, "Refused…" said and a line with its seven days over, the options page told that it is hidden and shown again, interface ${lang}: ${JSON.stringify(found)}`);
    await clockAt(null);
    await inWorker(() => chrome.storage.local.remove('notSaved'));
    assert.deepEqual(await shownAsItIs(), ['visible', false], 'the browser\'s own two properties again');
  }
});

/* ---------------------------------------------------------------- 7 */

test('"Refused…" is said and the lines change, they alone: "Got it" is pressed on a line and the line goes, a line comes and is there; the page still says "Refused…" beside the button to get another code, an address typed and not saved is still in its field, and the core was asked for no further code and heard nothing (extension#80; before, and in v1.4.1 too, "Got it" ended in a new code)', T, async () => {
  const TYPED = 'https://example.com/typed-and-not-saved-80-got-it';
  const address = options.locator('#server');
  const T1 = Date.now();
  const first = { key: 'made-up-80-got-it-first', title: '编造的要点掉的一页', url: 'https://example.com/got-it/first?step=2#part-3', at: T1 - DAY };
  const second = { key: 'made-up-80-got-it-second', url: 'https://example.com/got-it/second?step=2#part-3', at: T1 - DAY };
  const third = { key: 'made-up-80-got-it-third', title: '编造的后来的一页', url: 'https://example.com/got-it/third', at: T1 };
  const was = await address.inputValue();
  const found = {};
  let opened = false;
  try {
    /* a code waits and two lines are there; the code is refused */
    const code = await aWaitingCode();
    await seed([first, second]);
    await shows('two lines', lines(row('编造的要点掉的一页', first.url), row('https://example.com/got-it/second', second.url)));
    await marked('the mark', '!');
    assert.equal((await backend.deny(code)).status, 204, 'the core took the refusal');
    await saying('refused');
    /* an address is typed over the one that is there and not saved, as in case 3 */
    await options.locator('#advanced > summary').click();
    opened = true;
    await address.fill('');
    await address.pressSequentially(TYPED);
    await options.locator('#name').focus();
    const before = await side();
    assert.deepEqual(before, ended(code, 'refused'), 'the page says that the code was refused');

    /* "Got it" on the first line */
    let from = await fromNow();
    await options.locator('#not-saved-list li button').first().click();
    await shows('the line that was pressed gone', lines(row('https://example.com/got-it/second', second.url)));
    await keeps('and gone from what is stored', [second.key]);
    await sleep(WELL_PAST);
    found.gotIt = { before, after: await side(), inTheFieldAfter: await address.inputValue(), storedAddress: (await stored('server')) ?? null, mark: await mark(), ...(await since(from)) };
    assert.deepEqual(
      { after: found.gotIt.after, codesAsked: found.gotIt.codesAsked, inTheFieldAfter: found.gotIt.inTheFieldAfter },
      { after: before, codesAsked: 0, inTheFieldAfter: TYPED },
      '"Refused…" and the button to get another code are as they were; no further POST /v1/device-codes; the typed address is still in the field',
    );
    assert.deepEqual([found.gotIt.theCoreHeard, found.gotIt.storedAddress, found.gotIt.mark], [[], null, '!'], 'the core heard nothing, no address was saved, and a line is left, so the mark stays');
    /* the page asked the worker, and read nothing from what is stored: the lines came with the change */
    assert.deepEqual([found.gotIt.askedOfWhatIsStored, found.gotIt.changed], [['message ke-seen'], ['notSaved']], 'the worker was asked once and wrote the lines; the page read nothing and wrote nothing');
    assert.ok(found.gotIt.written.length > 0 && found.gotIt.written.every((w) => / in #not-saved(-line|-next|-list)?$/.test(w)), `written into the document: the card of the lines, and nothing else: ${JSON.stringify(found.gotIt.written)}`);

    /* a line comes: the lines are written with one more, as the worker writes them when a save ends without being
       saved (here by the page that stands aside) */
    from = await fromNow();
    await seed([second, third]);
    await shows('the line that came', lines(row('https://example.com/got-it/second', second.url), row('编造的后来的一页', third.url)));
    await sleep(WELL_PAST);
    found.aLineCame = { before, after: await side(), inTheFieldAfter: await address.inputValue(), ...(await since(from)) };
    assert.deepEqual(
      { after: found.aLineCame.after, codesAsked: found.aLineCame.codesAsked, inTheFieldAfter: found.aLineCame.inTheFieldAfter },
      { after: before, codesAsked: 0, inTheFieldAfter: TYPED },
      '"Refused…" and the button to get another code are as they were; no further POST /v1/device-codes; the typed address is still in the field',
    );
    assert.deepEqual([found.aLineCame.theCoreHeard, found.aLineCame.askedOfWhatIsStored, found.aLineCame.changed], [[], [], ['notSaved']], 'the core heard nothing; the page read nothing, sent nothing and wrote nothing');
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, "Refused…" said and the lines changed, they alone ("Got it" pressed; a line came), interface ${lang}: ${JSON.stringify(found)}`);
    /* the field as it was, the card closed again, no lines */
    await address.fill(was);
    if (opened) await options.locator('#advanced > summary').click();
    await inWorker(() => chrome.storage.local.remove('notSaved'));
    await shows('no card', NO_LINES);
    await marked('no mark', '');
  }
});

/* ---------------------------------------------------------------- 8 */

test('after a change of the lines alone, everything on the page that comes from the lines is as on an options page opened at that moment: the card, whole (shown or not, its heading, the small line under it, each line with its text, its link or none, its note when it is cut, and its button), to the letter; the page read nothing from what is stored for it; a line that has had its seven days and comes with such a change is not drawn, and the worker is asked to take it out (extension#80; the shorter way draws all that the long way drew, and looks at the lines the same way)', T, async () => {
  await connected();
  const at = Date.now() - DAY;
  const titled = { key: 'made-up-80-whole-titled', title: '编造的有标题的一页', url: 'https://example.com/whole/titled?step=2#part-3', at };
  const long = { key: 'made-up-80-whole-long', title: `编造的标题很长的一页 ${'a made-up word '.repeat(30)}end`, url: 'https://example.com/whole/long', at };
  const address = { key: 'made-up-80-whole-address', url: 'https://example.com/whole/address-only?step=2#part-3', at };
  const neither = { key: 'made-up-80-whole-neither', at };
  /* a line that has had its seven days, by the real clock: these lines are written by another page, not by the worker,
     which never writes such a line */
  const over = { key: 'made-up-80-whole-over', title: '编造的满了七天的一页', url: 'https://example.com/whole/over', at: Date.now() - SEVEN_DAYS - 60000 };
  const found = [];
  /** what the last change wrote into the document */
  let wrote = [];
  /* one change of the lines alone, made by `step`; then the card here and on a page opened now */
  const compared = async (what, step, wantedKeys, asked, changes = ['notSaved']) => {
    const from = await fromNow();
    await step();
    await keeps(`${what}: what is stored`, wantedKeys);
    await sleep(WELL_PAST);
    const happened = await since(from);
    const here = await cardWhole(options);
    const opened = await cardOfAPageOpenedNow();
    found.push({ what, same: here === opened, letters: here.length, askedOfWhatIsStored: happened.askedOfWhatIsStored, changed: happened.changed, written: happened.written.length, theCoreHeard: happened.theCoreHeard });
    assert.deepEqual([happened.changed, happened.askedOfWhatIsStored, happened.theCoreHeard, happened.codesAsked], [changes, asked, [], 0], `${what}: the lines alone changed in what is stored; the page read nothing from it; the core heard nothing`);
    assert.equal(here, opened, `${what}: the card is, to the letter, the card of an options page opened now`);
    wrote = happened.written;
    return here;
  };
  try {
    /* four lines come: a title, a title too long for its line, an address alone, neither */
    let card = await compared('four lines came', () => seed([titled, long, address, neither]), [titled.key, long.key, address.key, neither.key], []);
    assert.ok(!/<section[^>]* hidden/.test(card) && card.split('<li>').length - 1 === 4 && card.split(' href="').length - 1 === 3, 'the card is shown, with four lines, three of them links');
    assert.equal(card.split(' title="').length - 1, 1, 'the line that is cut has its note, and no other line has one');
    /* "Got it" on the first */
    card = await compared('"Got it" was pressed on the first line', () => options.locator('#not-saved-list li button').first().click(), [long.key, address.key, neither.key], ['message ke-seen']);
    assert.equal(card.split('<li>').length - 1, 3);
    /* only the line that is no link is left: the small line under the heading is the shorter sentence */
    const withLinks = /<p id="not-saved-next"[^>]*>([^<]*)</.exec(card)?.[1] ?? '';
    card = await compared('the lines with a link went', () => seed([neither]), [neither.key], []);
    const without = /<p id="not-saved-next"[^>]*>([^<]*)</.exec(card)?.[1] ?? '';
    assert.ok(withLinks.length > 0 && without.length > 0 && without !== withLinks && card.split(' href="').length - 1 === 0, 'the other small line, and no link');
    /* a line that has had its seven days comes with the line that is there. The page looks at the lines as it does
       when it is opened: the line is not drawn (nothing is written into the document: the card is what it was), and
       the worker is asked, once, to take it out of what is stored; the worker's writing is the second change */
    const was = card;
    card = await compared('a line that has had its seven days came with the others', () => seed([neither, over]), [neither.key], ['message ke-tidy'], ['notSaved', 'notSaved']);
    assert.deepEqual([card === was, wrote], [true, []], 'the line that has had its seven days was not drawn: the card is what it was, and nothing was written into the document');
    /* the lines are taken away altogether, as they go with the queue: the change has no lines */
    card = await compared('the lines were taken away', () => aside.evaluate(() => chrome.storage.local.remove('notSaved')), [], []);
    assert.ok(/<section[^>]* hidden/.test(card) && card.split('<li>').length - 1 === 0, 'no card');
    assert.deepEqual(await wouldNotify(), [], 'nothing is handed to a notification');
  } finally {
    console.log(`# found, the card of the lines after a change of the lines alone, beside the card of an options page opened at that moment, interface ${lang}: ${JSON.stringify(found)}`);
    await inWorker(() => chrome.storage.local.remove('notSaved'));
    await shows('no card', NO_LINES);
    await marked('no mark', '');
  }
});
