/* extension#37: the options page tells a 401 the way a save tells it.

   Two places of the options page act on a 401: "Disconnect", and the question the page asks the core about this
   browser when it is opened. Both use the judgement a save uses (src/lib/queue.ts, `verdict`): a 401 says that the
   core no longer knows this browser when it is the core's own answer, and says nothing when it is not.

   Each case walks both: an answer 401 that is not the core's (a page, and a JSON of somebody else), and then the
   core's own 401, in a real Chromium with the unpacked test build.

   Each case prints what happened (lines starting "# found"). Everything here is made up; the backend is the fake
   core on this machine.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`quiet`, put in place again before every step in the worker). */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { launch, root, sleep, startBackend, until } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, context, id, options, lang, profile;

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
const asked = (method) => backend.fake.state.requests.filter((r) => r.method === method && r.path === '/v1/devices/me').length;
const view = () => options.locator('#connection').getAttribute('data-view');
const shortCode = async () => ((await options.locator('#code').textContent()) ?? '').trim();
const aCode = () => until('a short code', async () => (/^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await shortCode()) ? shortCode() : null));
/** what the core itself says about this credential, asked as the device would */
const atTheCore = async (credential) => (await backend.call('GET', '/v1/devices/me', { credential })).status;

/** connected, as a user's browser is; the credential it holds */
async function connected() {
  if ((await view()) !== 'connected') {
    assert.equal((await backend.approve(await aCode())).status, 200);
    await until('the connected view', async () => (await view()) === 'connected');
  }
  const credential = await stored('credential');
  assert.ok(credential, 'this browser holds a credential');
  assert.equal(await atTheCore(credential), 200, 'and the core knows it');
  return credential;
}

/* a 401 that is not the core's: what stands in its place answers, only where this browser asks about itself */
const ABOUT_THIS_BROWSER = (method, path) => path === '/v1/devices/me';
const NOT_THE_CORES = [
  ['a page', { status: 401, body: '<html><body><h1>401 Authorization Required</h1></body></html>', where: ABOUT_THIS_BROWSER }], // text/html
  ["somebody else's JSON", { status: 401, body: JSON.stringify({ message: 'Unauthorized', portal: 'made-up' }), type: 'application/json', where: ABOUT_THIS_BROWSER }],
];

before(async () => {
  backend = await startBackend();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext37-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

after(async () => {
  /* whatever happened: the browser is closed, the fake core is stopped, the profile is removed */
  if (backend?.fake) backend.fake.state.inFront = null;
  await context?.close().catch(() => {});
  await backend?.close().catch(() => {});
  if (profile) rmSync(profile, { recursive: true, force: true });
});

test('the options page, "Disconnect": a 401 is told the way a save tells it, and only the core\'s own ends the connection (extension#37)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  const credential = await connected();
  await options.bringToFront();

  for (const [what, inFront] of NOT_THE_CORES) {
    const before = asked('DELETE');
    let line;
    try {
      backend.fake.state.inFront = inFront;
      await options.locator('#disconnect').click();
      await until('the request to be answered', () => asked('DELETE') === before + 1);
      line = await until('the line that says so', async () => (await options.locator('#disconnect-error').textContent()) || null);
    } finally {
      backend.fake.state.inFront = null;
    }
    await sleep(500); // whatever the page does with the answer has been done
    const found = { line, view: await view(), credential: (await stored('credential')) === credential ? 'kept' : 'gone', atTheCore: await atTheCore(credential) };
    console.log(`# found, Disconnect answered 401 by ${what}: ${JSON.stringify(found)}`);
    assert.equal(found.line, await word('opt_disconnect_unreachable'), 'the line this page has for a request that did not do it (extension#44: one whole sentence, without the status)');
    assert.equal(found.view, 'connected');
    assert.equal(found.credential, 'kept');
    assert.equal(found.atTheCore, 200, 'the core was never asked, and still knows this browser');
  }

  /* the core's own 401: the core no longer knows this browser (here the device revoked itself, as a devices page
     would have done), and "Disconnect" finds that out */
  assert.equal((await backend.call('DELETE', '/v1/devices/me', { credential })).status, 204);
  assert.equal(await atTheCore(credential), 401);
  const before = asked('DELETE');
  await options.locator('#disconnect').click();
  await until('the connect view', async () => (await view()) === 'connect');
  const after = { view: await view(), credential: (await stored('credential')) ?? null, line: await options.locator('#disconnect-error').isHidden(), words: await options.locator('#disconnect-error').textContent() };
  console.log(`# found, Disconnect answered 401 by the core itself: view ${after.view}; the credential is ${after.credential === null ? 'gone' : 'kept'}; no line about a failure: ${after.line}; what is written in that line: ${JSON.stringify(after.words)}`);
  assert.equal(asked('DELETE'), before + 1);
  assert.equal(after.credential, null, 'the browser no longer holds what the core no longer knows');
  assert.equal(after.line, true);
  /* extension#55: once not connected the whole block of that line is hidden, so "it cannot be seen" is true whatever
     is written in it. What is asked is what is written. */
  assert.equal(after.words, '', 'nothing is written in the line about a failure');
  assert.deepEqual(await wouldNotify(), []);
});

test('the options page, the line "Not disconnected": it goes when the connection is no longer the one it was said about; connected again, the page says "Connected" and not that line (extension#55)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  const credential = await connected();
  await options.bringToFront();
  const line = options.locator('#disconnect-error');
  const found = {};

  /* 1. "Disconnect" that did not do it (a page answers in the core's place): the line is there */
  const before = asked('DELETE');
  try {
    backend.fake.state.inFront = NOT_THE_CORES[0][1];
    await options.locator('#disconnect').click();
    await until('the request to be answered', () => asked('DELETE') === before + 1);
    await until('the line that says so', async () => (await line.textContent()) || null);
  } finally {
    backend.fake.state.inFront = null;
  }
  const said = await line.textContent();
  found.said = { line: said, seen: await line.isVisible() };

  /* 2. something else that is stored changes, the connection does not (a made-up save waits; nothing looks at the
     queue yet): the line stays, it is still true */
  const madeUp = { key: 'made-up-55', request: { kind: 'link', url: 'https://example.com/made-up/55', title: '编造的一条', entry: 'toolbar' }, at: Date.now() };
  await inWorker((entry) => chrome.storage.local.set({ queue: [entry] }), madeUp);
  await until('the page to say that one waits', async () => !(await options.locator('#queued-line').isHidden()));
  await sleep(500); // whatever the page does with the change has been done
  found.sameConnection = { line: await line.textContent(), seen: await line.isVisible() };

  /* 3. revoked at the core (here the device revoked itself, as a devices page would have done). The browser finds
     out when it next sends something: the save that waits. The options page is not opened again. */
  assert.equal((await backend.call('DELETE', '/v1/devices/me', { credential })).status, 204);
  assert.equal(await atTheCore(credential), 401);
  await inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at
  await until('the connect view', async () => (await view()) === 'connect');
  found.revoked = { view: await view(), credential: (await stored('credential')) ?? null, line: await line.textContent() };

  /* 4. connected again, with a new code, on the same page */
  assert.equal((await backend.approve(await aCode())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  await until('nothing to wait any more', async () => ((await stored('queue')) ?? []).length === 0);
  await until('the page to say so', () => options.locator('#queued-line').isHidden());
  await sleep(500); // whatever the page does with the new connection has been done
  const again = await stored('credential');
  const card = await options.locator('#connection').innerText(); // what the card shows, as a person reads it
  found.again = {
    view: await view(),
    connected: await options.locator('#connected-line').textContent(),
    line: await line.textContent(),
    seen: await line.isVisible(),
    theCardSaysConnected: card.includes(await options.locator('#connected-line').textContent()),
    theCardSaysNotDisconnected: card.includes(said),
  };
  console.log(`# found, the line "Not disconnected" and a connection that changed: ${JSON.stringify(found)}`);

  const notDisconnected = await word('opt_disconnect_unreachable');
  const expected = {
    said: { line: notDisconnected, seen: true },
    sameConnection: { line: notDisconnected, seen: true },
    revoked: { view: 'connect', credential: null, line: '' },
    again: { view: 'connected', connected: await word('opt_connected', (await stored('device'))?.name), line: '', seen: false, theCardSaysConnected: true, theCardSaysNotDisconnected: false },
  };
  assert.ok(notDisconnected && expected.again.connected, 'the two sentences, from the words of this build');
  assert.deepEqual(found, expected);
  assert.ok(again && again !== credential, 'a new connection, not the one the line was said about');
  assert.equal(await atTheCore(again), 200, 'and the core knows it');
  assert.deepEqual(await wouldNotify(), []);
});

test('the options page when it is opened: a 401 is told the way a save tells it, and only the core\'s own ends the connection (extension#37)', T, async () => {
  assert.ok(backend.fake, 'the fake core');
  const credential = await connected();

  for (const [what, inFront] of NOT_THE_CORES) {
    const before = asked('GET');
    try {
      backend.fake.state.inFront = inFront;
      await options.reload(); // the page is opened anew: it asks the core about this browser
      await options.waitForLoadState();
      await until('the page to ask about this browser', () => asked('GET') > before);
      await sleep(1000); // whatever the page does with the answer has been done
    } finally {
      backend.fake.state.inFront = null;
    }
    const found = { view: await view(), credential: (await stored('credential')) === credential ? 'kept' : 'gone', atTheCore: await atTheCore(credential) };
    console.log(`# found, the options page opened while ${what} answers 401: ${JSON.stringify(found)}`);
    assert.equal(found.view, 'connected');
    assert.equal(found.credential, 'kept');
    assert.equal(found.atTheCore, 200, 'the core still knows this browser');
  }

  /* the core's own 401: revoked at the core, and the page finds that out when it is opened */
  assert.equal((await backend.call('DELETE', '/v1/devices/me', { credential })).status, 204);
  const before = asked('GET');
  await options.reload();
  await options.waitForLoadState();
  await until('the connect view', async () => (await view()) === 'connect');
  const after = { view: await view(), credential: (await stored('credential')) ?? null };
  console.log(`# found, the options page opened after the core revoked this browser: view ${after.view}; the credential is ${after.credential === null ? 'gone' : 'kept'}`);
  assert.ok(asked('GET') > before);
  assert.equal(after.credential, null, 'the browser no longer holds what the core no longer knows');
  assert.deepEqual(await wouldNotify(), []);
});
