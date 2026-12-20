/* extension#59: an answer that comes back after the connection of this browser has changed.

   The options page presses "Disconnect" for the connection it shows and waits for the answer (a request is given 20
   seconds). In that time the connection can become another one: the core revokes this browser (its devices page),
   the browser finds out, and it is connected again with a new code. The answer that then comes back is about the
   connection the button was pressed for. It must not end the one this browser holds now, and it must not write
   "Not disconnected: …" on its page; while this browser is not connected, there is nothing to end and the sentence
   is not written either.

   How an answer is made to come late: the fake core listens on a port of its own, and at the address this build
   knows (8794) stands what hands every request on to it and every answer back. It can keep one request of this
   browser about itself (/v1/devices/me) waiting: before it reaches the core, on its way back, or answered by a page
   in the core's place. What the cases themselves ask of the core goes to the core directly.

   Each case prints what happened (lines starting "# found"). Everything here is made up. No credential and no
   short code is printed: a connection is called "the old connection" or "the new connection".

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
let fake, inner, front, context, id, options, lang, profile;

/* ---------------------------------------------------------------- what stands in front of the core */

/** the one request that is kept waiting, or null */
let held = null;

const gate = (closed) => {
  let open = () => {};
  const shut = closed ? new Promise((ok) => (open = ok)) : Promise.resolve();
  return { shut, open };
};

/** Keeps the next request `method` /v1/devices/me of this browser waiting, and only that one.
    `reach`: before it reaches the core. `back`: its answer, on the way back. `page`: the core is not asked; a page
    answers 401 in its place (when `back` is let go). */
function hold(method, { reach = false, back = false, page = false } = {}) {
  const r = gate(reach);
  const b = gate(back);
  held = {
    method,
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
      const h = req.url.split('?')[0] === ABOUT_THIS_BROWSER && held && !held.taken && req.method === held.method ? held : null;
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
  const credential = await stored('credential');
  assert.ok(credential, 'this browser holds a credential');
  assert.equal(await atTheCore(credential), 200, 'and the core knows it');
  return credential;
}

/** The browser finds out that the core no longer knows it, the way it does when nobody looks at the options page: a
    made-up save waits, and the queue is looked at. The options page is not opened again. */
async function findsOut(n) {
  const madeUp = { key: `made-up-59-${n}`, request: { kind: 'link', url: `https://example.com/made-up/59-${n}`, title: '编造的一条', entry: 'toolbar' }, at: Date.now() };
  await inWorker((entry) => chrome.storage.local.set({ queue: [entry] }), madeUp);
  await inWorker(() => void self.dispatchEvent(new Event('online')));
  await until('the connect view', async () => (await view()) === 'connect', 30000);
}

/** connected again with a new code, on the same page; the new credential */
async function connectedAgain(was) {
  assert.equal((await approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
  await nothingWaits();
  await until('the page to say so', () => options.locator('#queued-line').isHidden());
  const now = await stored('credential');
  assert.ok(now && now !== was, 'a new connection, not the one the request was made for');
  return now;
}

/** what the card of the options page shows, and which connection this browser holds */
async function shows({ was, now }) {
  const holds = await stored('credential');
  const connectedLine = options.locator('#connected-line');
  return {
    view: await view(),
    connected: (await connectedLine.isVisible()) ? await connectedLine.textContent() : null,
    line: await line().textContent(),
    lineSeen: await line().isVisible(),
    holds: !holds ? 'no connection' : holds === now ? 'the new connection' : holds === was ? 'the old connection' : 'another one',
    theCoreKnowsTheNew: now ? (await atTheCore(now)) === 200 : null,
  };
}

async function press(h) {
  await options.bringToFront();
  await options.locator('#disconnect').click();
  const at = Date.now();
  await until('the request to be on its way', () => h.taken);
  return at;
}

/** The kept request, or its answer, is let go, and the page has had it. The time since `since` (the press) must be
    inside what the extension gives a request, or the page would have given up before. */
async function letGo(h, since) {
  const ms = Date.now() - since;
  assert.ok(ms < 15000, `let go ${ms} ms after the request was made: inside the 20000 ms the extension gives a request`);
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

/* The three answers "Disconnect" can get late. `core`: what the core answered the request with (null: never asked). */
const LATE = {
  page: { what: 'a page answers 401 in the place of the core', hold: { back: true, page: true }, core: null },
  late: { what: "the request reaches the core late, and the core's own 401 says that it no longer knows the old connection", hold: { reach: true }, core: 401 },
  done: { what: 'the core revoked at once (204), and the answer comes back late', hold: { back: true }, core: 204 },
};

/** "Disconnect" is pressed for the connection the page shows, the request (or its answer) is kept, and the core no
    longer knows that connection: revoked on its devices page (here by the device itself), unless the kept request
    has done it. Returns the old credential, the kept request, and when the button was pressed. */
async function pressedAndRevoked(answer) {
  const was = await connected();
  const h = hold('DELETE', answer.hold);
  const at = await press(h);
  if (answer.core === 204) await until('the core to have revoked', () => h.core === 204);
  else assert.equal((await call('DELETE', ABOUT_THIS_BROWSER, { credential: was })).status, 204);
  assert.equal(await atTheCore(was), 401, 'the core no longer knows the old connection');
  return { was, h, at };
}

before(async () => {
  fake = createFakeCore({ publicUrl: AT });
  inner = await fake.start(0);
  await startFront();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext59-'));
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

/* ---------------------------------------------------------------- "Disconnect", connected again before the answer */

for (const [n, key] of [[1, 'page'], [2, 'late'], [3, 'done']]) {
  const answer = LATE[key];
  const says = key === 'page' ? 'nothing is written on the page of the new connection' : 'the new connection is left alone';
  test(`the options page, "Disconnect" whose answer comes back after this browser was revoked and connected again; ${answer.what}: ${says} (extension#59)`, T, async () => {
    let h;
    try {
      const pressed = await pressedAndRevoked(answer);
      h = pressed.h;
      await findsOut(`a${n}`);
      const now = await connectedAgain(pressed.was);
      const sentence = await word('opt_connected', (await stored('device'))?.name);
      const found = { kept: await shows({ was: pressed.was, now }) };
      const buttonWhileKept = await options.locator('#disconnect').isDisabled();
      const ms = await letGo(h, pressed.at);
      found.after = await shows({ was: pressed.was, now });
      const card = await options.locator('#connection').innerText(); // what the card shows, as a person reads it
      found.theCardSaysConnected = card.includes(sentence);
      found.theCardSaysNotDisconnected = card.includes(await word('opt_disconnect_unreachable'));
      console.log(`# found, "Disconnect" answered late (${answer.what}), interface ${lang}: ${JSON.stringify(found)}; the core answered the kept request with: ${h.core}; let go ${ms} ms after the press; "Disconnect" could not be pressed while the answer was kept: ${buttonWhileKept}, and afterwards: ${await options.locator('#disconnect').isDisabled()}`);

      const theNew = { view: 'connected', connected: sentence, line: '', lineSeen: false, holds: 'the new connection', theCoreKnowsTheNew: true };
      assert.ok(sentence, 'the sentence "Connected…", from the words of this build');
      assert.equal(h.core, answer.core, 'the answer that was kept is the one this case is about');
      assert.deepEqual(found, { kept: theNew, after: theNew, theCardSaysConnected: true, theCardSaysNotDisconnected: false });
      assert.deepEqual(await wouldNotify(), []);
    } finally {
      await tidy(h);
    }
  });
}

/* ---------------------------------------------------------------- "Disconnect", not connected when the answer comes */

test('the options page, "Disconnect" whose answer comes back while this browser is not connected (revoked, found out, not yet connected again): no sentence about the old connection is written, there is nothing to end, and connecting again goes as ever (extension#59)', T, async () => {
  const found = {};
  const expected = {};
  for (const [n, key] of [[1, 'page'], [2, 'late'], [3, 'done']]) {
    const answer = LATE[key];
    let h;
    try {
      const pressed = await pressedAndRevoked(answer);
      h = pressed.h;
      await findsOut(`b${n}`);
      const code = await aCode();
      const kept = await shows({ was: pressed.was, now: null });
      const ms = await letGo(h, pressed.at);
      const afterwards = await shows({ was: pressed.was, now: null });
      const sameCode = (await shortCode()) === code; // the code that was on the page is still the one to allow
      const now = await connectedAgain(pressed.was);
      const sentence = await word('opt_connected', (await stored('device'))?.name);
      found[key] = { kept, after: afterwards, sameCode, core: h.core, again: await shows({ was: pressed.was, now }) };
      console.log(`# found, "Disconnect" answered late while not connected (${answer.what}), interface ${lang}: ${JSON.stringify(found[key])}; let go ${ms} ms after the press`);
      const notConnected = { view: 'connect', connected: null, line: '', lineSeen: false, holds: 'no connection', theCoreKnowsTheNew: null };
      expected[key] = { kept: notConnected, after: notConnected, sameCode: true, core: answer.core, again: { view: 'connected', connected: sentence, line: '', lineSeen: false, holds: 'the new connection', theCoreKnowsTheNew: true } };
    } finally {
      await tidy(h);
    }
  }
  assert.deepEqual(found, expected);
  assert.deepEqual(await wouldNotify(), []);
});

/* ---------------------------------------------------------------- the line, and a connection replaced by another */

test('the options page, the line "Not disconnected": it goes when the stored connection is replaced by another one with no "not connected" in between, and the page says "Connected" with the new name (extension#59; the line is the one of extension#55)', T, async () => {
  /* The page follows what is stored. It meets a new connection without having seen "not connected" in between when
     the old one was taken away and the new one written before the page looked. This page's own steps never store one
     connection in the place of another in one go, and whether a browser ever makes a page look that late was not
     measured: the case holds what the page does when it happens. Here what is stored is replaced in one write. */
  const was = await connected();
  const h = hold('DELETE', LATE.page.hold);
  try {
    /* 1. "Disconnect" that did not do it (a page answers in the core's place, at once): the line is there */
    await press(h);
    h.letGo();
    const said = await until('the line that says so', async () => (await line().textContent()) || null);
    const found = { said: { line: said, lineSeen: await line().isVisible() } };

    /* 2. another connection of this browser, made at the core the way any is (a code asked for, allowed, taken),
       and stored in the place of the old one */
    const name = '编造的另一次接入';
    const made = await call('POST', '/v1/device-codes', { credential: null, body: { device_name: name, client: 'extension', requested_tier: 'save' } });
    assert.equal(made.status, 201);
    assert.equal((await approve(made.data.code)).status, 200);
    const { grant } = (await call('GET', `/v1/device-codes/${made.data.code}`, { credential: made.data.poll_secret })).data;
    assert.ok(grant.credential && grant.credential !== was);
    const sentence = await word('opt_connected', name);
    await inWorker((o) => chrome.storage.local.set(o), { credential: grant.credential, device: { id: grant.device.id, name: grant.device.name } });
    await until('the page to show the other connection', async () => (await options.locator('#connected-line').textContent()) === sentence);
    await sleep(1000); // whatever the page does with the change has been done
    found.replaced = await shows({ was, now: grant.credential });
    const card = await options.locator('#connection').innerText();
    found.theCardSaysConnected = card.includes(sentence);
    found.theCardSaysNotDisconnected = card.includes(said);
    console.log(`# found, the line "Not disconnected" and a connection replaced by another, interface ${lang}: ${JSON.stringify(found)}`);

    const notDisconnected = await word('opt_disconnect_unreachable');
    assert.ok(notDisconnected && sentence, 'the two sentences, from the words of this build');
    assert.deepEqual(found, {
      said: { line: notDisconnected, lineSeen: true },
      replaced: { view: 'connected', connected: sentence, line: '', lineSeen: false, holds: 'the new connection', theCoreKnowsTheNew: true },
      theCardSaysConnected: true,
      theCardSaysNotDisconnected: false,
    });
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
    await call('DELETE', ABOUT_THIS_BROWSER, { credential: was }); // the old one is not left at the core
  }
});
