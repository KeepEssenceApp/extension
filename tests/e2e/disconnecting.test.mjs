/* extension#62: the word on the button "Disconnect" while its answer is out.

   The options page presses "Disconnect" and waits for the answer (a request is given 20 seconds, src/lib/api.ts).
   For that time the button was only disabled and faded, and its word stayed: a person could not tell a press that
   was taken and waits from one that was not taken. Now the button says "Disconnecting…" from the press until the
   answer is back, or until the 20 seconds are over, and then its own word again. Only the word on the button
   changes: it is disabled and faded as before, no sentence is added anywhere on the page, and the line
   "Not disconnected: …" is what it was.

   The word is about the connection the button was pressed for. When the page shows another connection while that
   answer is still out (this browser was revoked, found out, and was connected again with a new code), the button
   has its own word again at once. Whether it can be pressed then is NOT changed by extension#62: it stays disabled
   until the old answer is back, as before. That is an open point on the ticket; the case below holds what the
   page does today, so that a change of it shows.

   The words are the settled ones (extension#59 comment 8011672428, taken over by the ticket's body). They are held
   here as they were settled, for the language the build has, and the button is compared with them and with the
   build's own entry. The last character is the ellipsis, one character, not three full stops.

   How an answer is kept out: as in answer-after-the-connection-changed.test.mjs (extension#59). The fake core
   listens on a port of its own, and at the address this build knows (8794) stands what hands every request on to
   it and every answer back. It can keep one "Disconnect" of this browser (DELETE /v1/devices/me) waiting: before
   it reaches the core, on its way back, or answered by a page in the core's place. What the cases themselves ask
   of the core goes to the core directly. That file is not touched: what stands in front of the core is here in a
   copy of its own.

   Each case prints what happened (lines starting "# found"). Everything here is made up. No credential and no
   short code is printed.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { createFakeCore, MANAGE_CREDENTIAL } from '../../dev/fake-core.mjs';
import { launch, root, sleep, until } from './helpers.mjs';

const T = { timeout: 120000 };
const AT = 'http://127.0.0.1:8794'; // the address the test build knows
const ABOUT_THIS_BROWSER = '/v1/devices/me';
const A_PAGE = { status: 401, headers: { 'content-type': 'text/html; charset=utf-8' }, body: Buffer.from('<html><body><h1>401 Authorization Required</h1></body></html>') };
const GIVEN_MS = 20000; // what the extension gives a request (src/lib/api.ts, TIMEOUT_MS)

/* The settled words, by the language of the build: what the button says while its answer is out, and its own word. */
const WORDS = {
  zh: { waiting: '正在断开…', own: '断开' },
  en: { waiting: 'Disconnecting…', own: 'Disconnect' },
};
let fake, inner, front, context, id, options, lang, profile;

/* ---------------------------------------------------------------- what stands in front of the core */

/** the one "Disconnect" that is kept waiting, or null */
let held = null;

const gate = (closed) => {
  let open = () => {};
  const shut = closed ? new Promise((ok) => (open = ok)) : Promise.resolve();
  return { shut, open };
};

/** Keeps the next DELETE /v1/devices/me of this browser waiting, and only that one.
    `reach`: before it reaches the core. `back`: its answer, on the way back. `page`: the core is not asked; a page
    answers 401 in its place (when `back` is let go). */
function hold({ reach = false, back = false, page = false } = {}) {
  const r = gate(reach);
  const b = gate(back);
  held = {
    page,
    reach: r.shut,
    back: b.shut,
    letGo: () => (r.open(), b.open()),
    taken: false, //   the request has come
    core: null, //     the status the core answered it with, once it has
    answered: false, // the answer has gone back to the browser
  };
  return held;
}

async function handOn(req, body) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!['host', 'connection', 'content-length', 'accept-encoding'].includes(k)) headers[k] = v;
  const r = await fetch(inner + req.url, { method: req.method, headers, body: body.length ? body : undefined });
  return { status: r.status, headers: { 'content-type': r.headers.get('content-type') ?? 'application/json; charset=utf-8', 'cache-control': 'no-store' }, body: Buffer.from(await r.arrayBuffer()) };
}

function startFront() {
  front = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const h = req.url.split('?')[0] === ABOUT_THIS_BROWSER && req.method === 'DELETE' && held && !held.taken ? held : null;
      if (h) h.taken = true;
      let answer;
      try {
        if (h) await h.reach;
        if (h?.page) answer = A_PAGE;
        else {
          answer = await handOn(req, Buffer.concat(chunks));
          if (h) h.core = answer.status;
        }
        if (h) await h.back;
      } catch {
        answer = { status: 502, headers: {}, body: Buffer.alloc(0) };
      }
      res.on('error', () => {});
      res.writeHead(answer.status, answer.headers);
      res.end(answer.body, () => {
        if (h) h.answered = true;
      });
    });
  });
  return new Promise((ok, no) => {
    front.once('error', no);
    front.listen(8794, '127.0.0.1', ok);
  });
}

/* ---------------------------------------------------------------- the browser and the core */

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
const view = () => options.locator('#connection').getAttribute('data-view');
const line = () => options.locator('#disconnect-error');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));
const nothingWaits = () => until('nothing to wait any more', async () => ((await stored('queue')) ?? []).length === 0, 30000);

/** asked of the core itself, not through what stands in front of it; as a manage device unless a credential is given */
const call = async (method, path, { credential = MANAGE_CREDENTIAL, body } = {}) => {
  const r = await fetch(inner + path, { method, headers: { ...(credential ? { Authorization: `Bearer ${credential}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: (r.headers.get('content-type') ?? '').includes('json') ? await r.json().catch(() => null) : null };
};
const approve = (code) => call('POST', `/v1/device-codes/${code}/approve`, { body: {} });
/** what the core itself says about this credential, asked as the device would */
const atTheCore = async (credential) => (await call('GET', ABOUT_THIS_BROWSER, { credential })).status;

/** connected, as a user's browser is, and nothing kept waiting; the credential it holds */
async function connected() {
  held = null;
  if ((await view()) !== 'connected') {
    await until('the connect view', async () => (await view()) === 'connect');
    assert.equal((await approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected', 30000);
  }
  await nothingWaits();
  await until('the page to say so', () => options.locator('#queued-line').isHidden());
  const credential = await stored('credential');
  assert.ok(credential, 'this browser holds a credential');
  assert.equal(await atTheCore(credential), 200, 'and the core knows it');
  return credential;
}

/** The browser finds out that the core no longer knows it, the way it does when nobody looks at the options page: a
    made-up save waits, and the queue is looked at. The options page is not opened again. */
async function findsOut(n) {
  const madeUp = { key: `made-up-62-${n}`, request: { kind: 'link', url: `https://made-up.invalid/62-${n}`, title: '编造的一条', entry: 'toolbar' }, at: Date.now() };
  await inWorker((entry) => chrome.storage.local.set({ queue: [entry] }), madeUp);
  await inWorker(() => void self.dispatchEvent(new Event('online')));
  await until('the connect view', async () => (await view()) === 'connect', 30000);
}

/* ---------------------------------------------------------------- the button, and the rest of the page */

/** the button "Disconnect" as it is on the page: its word, whether it is disabled, how faded it is drawn (the page's
    style draws a disabled button at half strength), and whether it can be seen at all */
const theButton = () =>
  options.evaluate(() => {
    const b = document.getElementById('disconnect');
    return { word: b.textContent, disabled: b.disabled, opacity: getComputedStyle(b).opacity, seen: b.checkVisibility() };
  });
const says = (which, more = {}) => ({ word: WORDS[lang][which], disabled: which === 'waiting', opacity: which === 'waiting' ? '0.5' : '1', seen: true, ...more });

/** Every piece of text the page shows, in the order of the page, but for the word on the button "Disconnect". */
const theRest = () =>
  options.evaluate(() => {
    const pieces = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const el = node.parentElement;
      const text = node.textContent.trim();
      if (text && !el.closest('#disconnect, script, style') && el.checkVisibility()) pieces.push(text);
    }
    return pieces;
  });

/** "Disconnect" is pressed, and the request is on its way (kept as `h` says); when it was pressed */
async function press(h) {
  await options.bringToFront();
  await options.locator('#disconnect').click();
  const at = Date.now();
  await until('the request to be on its way', () => h.taken);
  return at;
}

/** The kept request, or its answer, is let go, and the page has had it. The time since the press must be inside what
    the extension gives a request, or the page would have given up before. */
async function letGo(h, since) {
  const ms = Date.now() - since;
  assert.ok(ms < 15000, `let go ${ms} ms after the press: inside the ${GIVEN_MS} ms the extension gives a request`);
  h.letGo();
  await until('the answer to be back at the browser', () => h.answered);
  await sleep(1000); // whatever the page does with the answer has been done
  return ms;
}

/** whatever happened in a case: nothing is left waiting, and the page has had what was kept */
async function tidy(h) {
  if (h && !h.answered) {
    h.letGo();
    await sleep(1000);
  }
  held = null;
}

before(async () => {
  fake = createFakeCore({ publicUrl: AT });
  inner = await fake.start(0);
  await startFront();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext62-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: fake core behind what hands requests on at ${AT}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

after(async () => {
  /* whatever happened: nothing is kept waiting, the browser is closed, both servers are stopped, the profile is removed */
  held?.letGo();
  await context?.close().catch(() => {});
  await new Promise((ok) => {
    front?.closeAllConnections?.();
    front ? front.close(() => ok()) : ok();
  });
  await fake?.stop().catch(() => {});
  if (profile) rmSync(profile, { recursive: true, force: true });
});

/* ---------------------------------------------------------------- while the answer is out, and when it is back */

test('the options page, "Disconnect" while its answer is out: the button says "Disconnecting…", disabled and faded as before, and nothing else on the page changes; a change that leaves the connection as it is leaves the word; when the answer is back the button has its own word again and the line "Not disconnected" is what it was (extension#62)', T, async () => {
  let h;
  try {
    const was = await connected();
    const device = await stored('device');
    assert.ok(WORDS[lang], `the settled words for the language of this build (${lang})`);
    const build = { waiting: await word('opt_disconnecting'), own: await word('opt_disconnect') };
    const found = { before: { button: await theButton(), line: await line().textContent() } };
    const restBefore = await theRest();

    /* pressed, and the answer is kept: a page will answer 401 in the core's place, so the core is never asked */
    h = hold({ back: true, page: true });
    const at = await press(h);
    found.kept = { button: await theButton(), line: await line().textContent(), lineSeen: await line().isVisible(), view: await view() };
    const restKept = await theRest();

    /* something else that is stored changes, the connection does not (the name this browser has, as when it was
       renamed on the devices page): the page follows it, and the word stays */
    const another = '编造的另一个名字';
    await inWorker((o) => chrome.storage.local.set(o), { device: { id: device.id, name: another } });
    await until('the page to show the other name', async () => (await options.locator('#connected-line').textContent()) === (await word('opt_connected', another)));
    await sleep(500); // whatever the page does with the change has been done
    found.renamed = { button: await theButton() };
    await inWorker((o) => chrome.storage.local.set(o), { device });
    await until('the page to show the name it had', async () => (await options.locator('#connected-line').textContent()) === (await word('opt_connected', device.name)));
    await sleep(500);
    found.nameBack = { button: await theButton() };
    const restNameBack = await theRest();

    /* the answer is back: it did not do it, so the page says so, in the line it had for that */
    const ms = await letGo(h, at);
    found.back = { button: await theButton(), line: await line().textContent(), lineSeen: await line().isVisible(), view: await view(), holds: (await stored('credential')) === was ? 'the same connection' : 'not the same', atTheCore: await atTheCore(was) };
    const restBack = await theRest();
    const notDisconnected = await word('opt_disconnect_unreachable');
    console.log(`# found, "Disconnect" while its answer is out, interface ${lang}: ${JSON.stringify(found)}; the words of this build: ${JSON.stringify(build)}; let go ${ms} ms after the press; pieces of text on the page besides the button's word: ${restBefore.length} before, ${restKept.length} while the answer was kept, ${restBack.length} after it`);

    assert.deepEqual(build, WORDS[lang], 'the words of this build are the settled ones');
    assert.ok(notDisconnected, 'the sentence "Not disconnected…", from the words of this build');
    assert.deepEqual(found, {
      before: { button: says('own'), line: '' },
      kept: { button: says('waiting'), line: '', lineSeen: false, view: 'connected' },
      renamed: { button: says('waiting') },
      nameBack: { button: says('waiting') },
      back: { button: says('own'), line: notDisconnected, lineSeen: true, view: 'connected', holds: 'the same connection', atTheCore: 200 },
    });
    /* only the word on the button changed: every other piece of text on the page is what it was, in the same order;
       after the answer the one line "Not disconnected…" has come, and nothing else */
    assert.ok(restBefore.length > 5, 'the page has its text');
    assert.deepEqual(restKept, restBefore);
    assert.deepEqual(restNameBack, restBefore);
    assert.deepEqual(restBack.filter((piece) => piece !== notDisconnected), restBefore);
    assert.equal(restBack.length, restBefore.length + 1);
    for (const rest of [restBefore, restKept, restBack]) assert.ok(!rest.some((piece) => piece.includes(WORDS[lang].waiting)), 'the new word is nowhere else on the page');
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});

test('the options page, "Disconnect" pressed again after an answer that did not do it: the button says "Disconnecting…" again; the core\'s own answer is back, this browser is not connected any more, and connected again the button has its own word and can be pressed (extension#62)', T, async () => {
  let h;
  try {
    const was = await connected();
    const found = {};

    /* 1. an answer that did not do it (a page answers in the core's place, at once): the button has its own word */
    h = hold({ page: true });
    await press(h);
    const notDisconnected = await word('opt_disconnect_unreachable');
    await until('the line that says so', async () => (await line().textContent()) === notDisconnected);
    found.notDone = { button: await theButton(), line: await line().textContent() };
    await tidy(h);

    /* 2. pressed again; the core revokes at once (204) and its answer is kept on the way back */
    h = hold({ back: true });
    const at = await press(h);
    await until('the core to have revoked', () => h.core === 204);
    found.kept = { button: await theButton(), line: await line().textContent(), lineSeen: await line().isVisible(), view: await view() };
    const ms = await letGo(h, at);
    await until('the connect view', async () => (await view()) === 'connect');
    found.back = { button: await theButton(), view: await view(), holds: (await stored('credential')) ? 'a connection' : 'no connection', atTheCore: await atTheCore(was) };

    /* 3. connected again with a new code, on the same page */
    const now = await connected();
    found.again = { button: await theButton(), line: await line().textContent(), view: await view(), holds: now !== was ? 'a new connection' : 'the old one' };
    console.log(`# found, "Disconnect" pressed again and answered by the core, interface ${lang}: ${JSON.stringify(found)}; let go ${ms} ms after the press`);

    assert.deepEqual(found, {
      notDone: { button: says('own'), line: notDisconnected },
      kept: { button: says('waiting'), line: '', lineSeen: false, view: 'connected' },
      back: { button: says('own', { seen: false }), view: 'connect', holds: 'no connection', atTheCore: 401 },
      again: { button: says('own'), line: '', view: 'connected', holds: 'a new connection' },
    });
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});

/* ---------------------------------------------------------------- no answer at all */

test('the options page, "Disconnect" that gets no answer: the button says "Disconnecting…" for the 20 seconds a request is given, then it has its own word again, can be pressed, and the page says "Not disconnected" as before (extension#62)', T, async () => {
  let h;
  try {
    const was = await connected();
    h = hold({ back: true, page: true }); // never let go before the page has given up: the core is not asked
    const at = await press(h);
    /* the button is looked at again and again until it can be pressed: each state it was seen in, in order */
    const seen = [];
    await until(
      'the page to give the request up',
      async () => {
        const button = await theButton();
        if (JSON.stringify(seen.at(-1)?.button) !== JSON.stringify(button)) seen.push({ button, ms: Date.now() - at });
        return !button.disabled;
      },
      GIVEN_MS + 10000,
    );
    const gaveUp = seen.at(-1).ms;
    await sleep(1000); // whatever the page does when it gives a request up has been done
    const found = {
      states: seen.map((s) => s.button),
      nothingCameBack: h.answered === false && h.core === null,
      line: await line().textContent(),
      lineSeen: await line().isVisible(),
      view: await view(),
      holds: (await stored('credential')) === was ? 'the same connection' : 'not the same',
      atTheCore: await atTheCore(was),
    };
    console.log(`# found, "Disconnect" that gets no answer, interface ${lang}: ${JSON.stringify(found)}; the button could be pressed again ${gaveUp} ms after the press`);

    assert.deepEqual(found, {
      states: [says('waiting'), says('own')],
      nothingCameBack: true,
      line: await word('opt_disconnect_unreachable'),
      lineSeen: true,
      view: 'connected',
      holds: 'the same connection',
      atTheCore: 200,
    });
    assert.ok(gaveUp >= GIVEN_MS - 1000 && gaveUp < GIVEN_MS + 8000, `the word went back when the ${GIVEN_MS} ms were over, not before: ${gaveUp} ms after the press`);
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});

/* ---------------------------------------------------------------- another connection while the answer is out */

test('the options page, "Disconnect" whose answer is still out when this browser was revoked and connected again: on the page of the new connection the button has its own word, not "Disconnecting…"; it stays disabled until the old answer is back, as before, and then it can be pressed (extension#62)', T, async () => {
  let h;
  try {
    const was = await connected();
    h = hold({ back: true, page: true });
    const at = await press(h);
    const found = { kept: { button: await theButton(), view: await view() } };

    /* revoked on the devices page (here by the device itself); the browser finds out, and is not connected */
    assert.equal((await call('DELETE', ABOUT_THIS_BROWSER, { credential: was })).status, 204);
    assert.equal(await atTheCore(was), 401, 'the core no longer knows the old connection');
    await findsOut('again');
    found.notConnected = { button: await theButton(), view: await view() };

    /* connected again with a new code, on the same page; the old answer is still out */
    assert.equal((await approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected', 30000);
    await nothingWaits();
    await until('the page to say so', () => options.locator('#queued-line').isHidden());
    const now = await stored('credential');
    assert.ok(now && now !== was, 'a new connection, not the one the button was pressed for');
    const sentence = await word('opt_connected', (await stored('device'))?.name);
    const card = await options.locator('#connection').innerText(); // what the card shows, as a person reads it
    found.again = { button: await theButton(), view: await view(), connected: await options.locator('#connected-line').textContent(), theCardSaysDisconnecting: card.includes(WORDS[lang].waiting), theAnswerIsStillOut: h.answered === false };

    /* the old answer is back */
    const ms = await letGo(h, at);
    found.back = { button: await theButton(), view: await view(), line: await line().textContent(), holds: (await stored('credential')) === now ? 'the new connection' : 'not the new one', theCoreKnowsTheNew: (await atTheCore(now)) === 200 };
    console.log(`# found, "Disconnect" whose answer is still out when this browser is connected again, interface ${lang}: ${JSON.stringify(found)}; let go ${ms} ms after the press`);

    assert.ok(sentence, 'the sentence "Connected…", from the words of this build');
    assert.deepEqual(found, {
      kept: { button: says('waiting'), view: 'connected' },
      notConnected: { button: says('own', { disabled: true, opacity: '0.5', seen: false }), view: 'connect' },
      /* its own word. Disabled and faded: the page as it was before extension#62, which does not change when the
         button can be pressed (the open point on the ticket) */
      again: { button: says('own', { disabled: true, opacity: '0.5' }), view: 'connected', connected: sentence, theCardSaysDisconnecting: false, theAnswerIsStillOut: true },
      back: { button: says('own'), view: 'connected', line: '', holds: 'the new connection', theCoreKnowsTheNew: true },
    });
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});

/* ---------------------------------------------------------------- the page opened anew while the answer is out */

test('the options page opened anew while the answer to "Disconnect" is out: the button has its own word, and "Disconnecting…" is not left on it (extension#62)', T, async () => {
  let h;
  try {
    const was = await connected();
    h = hold({ back: true, page: true });
    await press(h);
    const found = { kept: { button: await theButton() } };
    await options.reload();
    await options.waitForLoadState();
    await until('the connected view', async () => (await view()) === 'connected');
    await sleep(1000); // whatever the page does when it is opened has been done
    found.anew = { button: await theButton(), line: await line().textContent(), view: await view(), holds: (await stored('credential')) === was ? 'the same connection' : 'not the same' };
    console.log(`# found, the options page opened anew while the answer to "Disconnect" is out, interface ${lang}: ${JSON.stringify(found)}`);

    assert.deepEqual(found, {
      kept: { button: says('waiting') },
      anew: { button: says('own'), line: '', view: 'connected', holds: 'the same connection' },
    });
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});
