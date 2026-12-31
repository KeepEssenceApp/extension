/* extension#61: on the options page, between comparing the connection and clearing it stands one read of what is
   stored. This file keeps that read back and holds what happens today.

   An answer about this browser's connection comes back to the options page: to "Disconnect", or to the question the
   page asks the core about this browser. Before the page acts on it, it reads what is stored and compares: is the
   connection this browser holds still the one the request was made for (extension#59; `still` in src/options.ts)?
   When it is, and the answer says that the core no longer knows that connection, the page takes the stored
   connection away. Comparing and taking away are two steps. What is stored can become another connection after it
   was read and before it is taken away, and `chrome.storage` has no "take it away only if it is this value", so the
   options page cannot make one step of the two.

   What happens then, as it is today: the NEW connection is taken away from this browser, the page shows "not
   connected" with a new short code, and the device of the new connection stays at the core, which was told nothing.
   The harm is on this machine only: connecting again puts it right, and the device that was left can be revoked on
   the core's devices page. The ticket ruled that the approach stays; these cases say what it does, so that a change
   of it is seen. When writing and clearing the connection moves into the background, they change with it.

   How the read is kept back. In the options page the case puts a layer round `chrome.storage.local.get` (the way
   tests/e2e/disconnecting.test.mjs notes what the page asks of what is stored). The real read is made at once and
   has its answer at once; the layer only keeps that answer from the page until the case lets it go. One read is
   kept, and only after the case has said so: the next read of `credential` alone. Every other read, and every
   writing and taking away, passes as it is. Nothing is added to the build for it.

   That the read kept back is the compare's: the request of this browser about itself (/v1/devices/me) is kept in
   front of the fake core first (as tests/e2e/answer-after-the-connection-changed.test.mjs does it), only then is the
   layer told to keep the next read, and then the request is let go. After its answer, the next read of `credential`
   alone that the page makes is the compare's. ("Disconnect" makes one such read of its own before it sends its
   request: that one has passed by then.)

   While the answer of the read is kept back, the connection is changed the real way: the core has revoked the old
   one, the browser finds out, the page shows a new short code, the code is allowed, the new connection is stored
   and shown, and the page has asked the core about it. Then the answer is handed to the page. It is not kept for a
   fixed time: how long it was is printed, and a case in which that is over 30 seconds is red. No request waits in
   that time, so the 20 seconds a request is given play no part.

   Each case prints what happened (a line starting "# found"). Everything here is made up. No credential and no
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
const KEPT_AT_MOST_MS = 30000;
let fake, inner, front, context, id, options, lang, profile;

/* ---------------------------------------------------------------- what stands in front of the core */

/** the one request that is kept waiting, or null */
let held = null;
/** how many requests of this browser about itself passed without being kept, by method */
const passed = { GET: 0, DELETE: 0 };

const gate = (closed) => {
  let open = () => {};
  const shut = closed ? new Promise((ok) => (open = ok)) : Promise.resolve();
  return { shut, open };
};

/** Keeps the next request `method` /v1/devices/me of this browser waiting, and only that one.
    `reach`: before it reaches the core. `back`: its answer, on the way back. */
function hold(method, { reach = false, back = false } = {}) {
  const r = gate(reach);
  const b = gate(back);
  held = {
    method,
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
      const about = req.url.split('?')[0] === ABOUT_THIS_BROWSER;
      const h = about && held && !held.taken && req.method === held.method ? held : null;
      if (h) h.taken = true;
      let answer;
      try {
        if (h) await h.reach;
        answer = await handOn(req, Buffer.concat(chunks));
        if (h) h.core = answer.status;
        if (h) await h.back;
      } catch {
        answer = { status: 502, headers: {}, body: Buffer.alloc(0) };
      }
      res.on('error', () => {});
      res.writeHead(answer.status, answer.headers);
      res.end(answer.body, () => {
        if (h) h.answered = true;
        else if (about && req.method in passed) passed[req.method]++;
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
  /* The page asks the core about a connection it has not asked about, and compares when the answer is back: that
     question and that read are over before a case keeps anything, so what a case keeps is what it means to keep. */
  await sleep(1000);
  return credential;
}

/** The browser finds out that the core no longer knows it, the way it does when nobody looks at the options page: a
    made-up save waits, and the queue is looked at. The options page is not opened again. */
async function findsOut(n) {
  const madeUp = { key: `made-up-61-${n}`, request: { kind: 'link', url: `https://example.com/made-up/61-${n}`, title: '编造的一条', entry: 'toolbar' }, at: Date.now() };
  await inWorker((entry) => chrome.storage.local.set({ queue: [entry] }), madeUp);
  await inWorker(() => void self.dispatchEvent(new Event('online')));
  await until('the connect view', async () => (await view()) === 'connect', 30000);
}

/** connected again with a new code, on the same page; the new credential, and the code that was allowed for it */
async function connectedAgain(was) {
  const code = await aCode();
  assert.equal((await approve(code)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected', 30000);
  await nothingWaits();
  await until('the page to say so', () => options.locator('#queued-line').isHidden());
  const now = await stored('credential');
  assert.ok(now && now !== was, 'a new connection, not the one the request was made for');
  return { now, code };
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

/** The kept request, or its answer, is let go, and its answer is back at the browser. */
async function letGo(h) {
  h.letGo();
  await until('the answer to be back at the browser', () => h.answered);
}

/** whatever happened in a case: no request is left waiting, and no read is left kept back */
async function tidy(h) {
  if (h && !h.answered) h.letGo();
  held = null;
  await options.evaluate(() => globalThis.keRead?.kept?.letGo()).catch(() => {});
  await sleep(1000);
}

/* ---------------------------------------------------------------- the read that is kept back */

/** The layer round what the options page reads of what is stored. A page has it once; a page that was loaded again
    has none and gets it again. `keepNext`: the next read of `credential` alone is the one to keep. `kept`: that read
    (`read`: what is stored has been read; `handed`: its answer has been handed to the page). `noted`: what the page
    asked of what is stored after the answer was handed to it, by the names it is about and nothing of what is stored
    under them. */
const LAYER = () => {
  if (globalThis.keRead) return;
  const state = { keepNext: false, kept: null, noted: [] };
  globalThis.keRead = state;
  const about = (first) => (first && typeof first === 'object' && !Array.isArray(first) ? Object.keys(first) : [first].flat()).join(',');
  for (const what of ['set', 'remove']) {
    const real = chrome.storage.local[what].bind(chrome.storage.local);
    chrome.storage.local[what] = (...args) => {
      if (state.kept?.handed) state.noted.push(`${what} ${about(args[0])}`);
      return real(...args);
    };
  }
  const read = chrome.storage.local.get.bind(chrome.storage.local);
  chrome.storage.local.get = (...args) => {
    if (state.kept?.handed) state.noted.push(`get ${about(args[0])}`);
    const answer = read(...args); // the real read, made at once
    const names = args[0];
    if (!state.keepNext || !Array.isArray(names) || names.length !== 1 || names[0] !== 'credential') return answer;
    state.keepNext = false; // this one read, and no other
    const kept = { answer: undefined, read: false, handed: false, letGo: () => {} };
    state.kept = kept;
    const shut = new Promise((ok) => (kept.letGo = () => ok()));
    return answer.then(async (got) => {
      kept.answer = got;
      kept.read = true; // what is stored has been read, and the page has not been told
      await shut; // kept back until the case lets it go
      kept.handed = true;
      return got;
    });
  };
};

/** From now on the next read of `credential` alone that the page makes is kept back. */
async function keepTheNextRead() {
  await options.evaluate(LAYER);
  await options.evaluate(() => {
    const state = globalThis.keRead;
    state.kept = null;
    state.noted = [];
    state.keepNext = true;
  });
}
const keptRead = () =>
  options.evaluate(() => {
    const kept = globalThis.keRead?.kept;
    return kept ? { read: kept.read, handed: kept.handed } : null;
  });
/** which connection the answer that is kept back says this browser holds */
const theReadSays = (was) =>
  options.evaluate((old) => {
    const credential = globalThis.keRead.kept.answer?.credential;
    return !credential ? 'no connection' : credential === old ? 'the old connection' : 'another one';
  }, was);
/** the answer that was kept back is handed to the page */
async function handOver() {
  await options.evaluate(() => globalThis.keRead.kept.letGo());
  await until('the page to have been handed what was read', async () => (await keptRead())?.handed);
}
const notedSince = () => options.evaluate(() => [...globalThis.keRead.noted]);

/** The compare's read has been made and its answer is kept back. In that time the browser finds out that the core
    no longer knows the old connection, and it is connected again with a new code; the page shows the new connection
    and has asked the core about it. Then the answer is handed to the page. What was found, and how long the answer
    was kept. */
async function changedWhileKept(n, was) {
  const since = Date.now();
  const found = { read: await theReadSays(was) };
  await findsOut(n);
  const asked = passed.GET;
  const { now, code } = await connectedAgain(was);
  await until('the page to have asked about the new connection, and to have its answer', () => passed.GET > asked);
  await sleep(1000); // whatever the page does with that answer has been done
  const sentence = await word('opt_connected', (await stored('device'))?.name);
  found.kept = await shows({ was, now });
  const ms = Date.now() - since;
  await handOver();
  await until('the page to show that it is not connected', async () => (await view()) === 'connect', 5000).catch(() => {});
  await sleep(1000); // whatever the page does with what it was handed has been done
  found.after = await shows({ was, now });
  found.first = (await notedSince())[0] ?? null; // the first thing the page asked of what is stored afterwards
  found.record = (await stored('device')) === undefined ? 'none' : 'a record of a device';
  found.anotherCode = found.after.view === 'connect' ? (await aCode()) !== code : null;
  /* the device that was left at the core is revoked there, as on its devices page (not while this browser holds it) */
  found.leftAtTheCore = (await stored('credential')) === now ? 'this browser holds it' : (await call('DELETE', ABOUT_THIS_BROWSER, { credential: now })).status;
  const expected = {
    read: 'the old connection',
    kept: { view: 'connected', connected: sentence, line: '', lineSeen: false, holds: 'the new connection', theCoreKnowsTheNew: true },
    after: { view: 'connect', connected: null, line: '', lineSeen: false, holds: 'no connection', theCoreKnowsTheNew: true },
    first: 'remove credential,device',
    record: 'none',
    anotherCode: true,
    leftAtTheCore: 204,
  };
  assert.ok(sentence, 'the sentence "Connected…", from the words of this build');
  return { found, expected, ms };
}

before(async () => {
  fake = createFakeCore({ publicUrl: AT });
  inner = await fake.start(0);
  await startFront();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext61-'));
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

/* ---------------------------------------------------------------- "Disconnect" */

test('the options page, "Disconnect": the read of what is stored that stands between comparing and clearing is kept back, and this browser is revoked, finds out and is connected again in that time. As it is today: the new connection is taken away from this browser, the page shows "not connected" with another code, and the device of the new connection stays at the core (extension#61)', T, async () => {
  let h;
  try {
    const was = await connected();
    /* "Disconnect" is pressed; the core revokes at once (204), and the answer is kept on its way back */
    h = hold('DELETE', { back: true });
    await options.bringToFront();
    await options.locator('#disconnect').click();
    await until('the request to be on its way', () => h.taken);
    await until('the core to have revoked', () => h.core === 204);
    assert.equal(await atTheCore(was), 401, 'the core no longer knows the old connection');
    /* the next read of `credential` alone is the compare's: it is the one to keep; then the answer goes back */
    await keepTheNextRead();
    await letGo(h);
    await until("the compare's read to have been made, and its answer kept back", async () => (await keptRead())?.read);

    const { found, expected, ms } = await changedWhileKept('a', was);
    console.log(`# found, "Disconnect", the read between comparing and clearing kept back for ${ms} ms, interface ${lang}: ${JSON.stringify(found)}; the core answered "Disconnect" with: ${h.core}`);
    assert.ok(ms < KEPT_AT_MOST_MS, `the answer of the read was kept back for ${ms} ms: under ${KEPT_AT_MOST_MS} ms`);
    assert.deepEqual(found, expected);
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});

/* ---------------------------------------------------------------- the question the page asks about this browser */

test('the options page asks the core about this browser, the core answers with its own 401, and the read of what is stored that stands between comparing and clearing is kept back while this browser finds out and is connected again. As it is today: the new connection is taken away from this browser, the page shows "not connected" with another code, and the device of the new connection stays at the core (extension#61)', T, async () => {
  let h;
  try {
    const was = await connected();
    /* the page is opened anew, so that it asks the core about this browser (`init`); the question is kept before it
       reaches the core, and the connection is revoked on the devices page (here by the device itself) */
    h = hold('GET', { reach: true });
    await options.reload();
    await options.waitForLoadState();
    await until('the page to ask about this browser', () => h.taken);
    assert.equal((await call('DELETE', ABOUT_THIS_BROWSER, { credential: was })).status, 204);
    /* the next read of `credential` alone is the compare's: it is the one to keep; then the question goes on, and
       the core answers it with its own 401 */
    await keepTheNextRead();
    await letGo(h);
    assert.equal(h.core, 401, "the core's own 401 for the old connection");
    await until("the compare's read to have been made, and its answer kept back", async () => (await keptRead())?.read);

    const { found, expected, ms } = await changedWhileKept('b', was);
    console.log(`# found, the question about this browser, the read between comparing and clearing kept back for ${ms} ms, interface ${lang}: ${JSON.stringify(found)}; the core answered the question with: ${h.core}`);
    assert.ok(ms < KEPT_AT_MOST_MS, `the answer of the read was kept back for ${ms} ms: under ${KEPT_AT_MOST_MS} ms`);
    assert.deepEqual(found, expected);
    assert.deepEqual(await wouldNotify(), []);
  } finally {
    await tidy(h);
  }
});
