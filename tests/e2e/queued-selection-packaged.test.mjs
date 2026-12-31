/* extension#41, in the packaged build (dist/, exactly what the zip holds), with nothing added for tests: no extra
   host permission, no hooks. The cases of tests/e2e/queued-selection.test.mjs run in the test build, which may
   touch the test site from the start; what the extension does to a page with the permissions a person's browser
   really gives can only be seen here.

   The real toolbar action is triggered through the browser's own debugging protocol (Extensions.triggerAction), as
   in tests/e2e/packaged.test.mjs, so the press gives the extension the tab as a click does (activeTab) and nothing
   else does. The packaged build only talks to https://keepessence.app: the browser is told that this name lives on
   this machine, where the fake core answers over HTTPS with a certificate made for the test.

   What is held here: text selected, pressed, no answer, so the page waits in the queue; it is sent again and
   answered "already saved"; the selected text is saved once, as an item of its own. Nothing is said anywhere, and
   the extension goes into no page while it sends what waited: nobody pressed anything then.

     1  with the person still on the page (its tab in front, at the address that was saved);
     2  with the person gone (another tab in front). The same in every point.

   How a case can tell that no page was gone into, two ways that do not depend on each other:

     - in the worker: every call it makes of chrome.scripting (a function put into a page) and of chrome.tabs (the
       browser asked about a tab, a message sent to one) is noted by name (`WATCH`). The calls go through as they
       are;
     - in the tab: the browser's own debugger reports every script that is compiled in the tab, in any world
       (Debugger.scriptParsed, over the debugging protocol). The ones compiled in this extension's own world in
       the page are counted: a function the extension put there is one.

   Both see the press, which does go into the page (it reads the selection and shows its sentence there); that is
   read first in each case, so that "nothing was seen" afterwards means that nothing was done. This extension has
   no content script, so nothing of its own is ever in a page but what a press puts there.

   No system notification can be raised by this file: what the extension would hand to the browser's notifications
   is noted instead of shown (`QUIET`). Made-up pages and text only; nothing leaves the machine. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { createFakeCore, MANAGE_CREDENTIAL } from '../../dev/fake-core.mjs';
import { contract, root, sleep, startSite, until } from './helpers.mjs';

const T = { timeout: 120000 };
let core, http, site, context, id, options, session, tmp, lang, skip = '';
const watched = []; // the debugger sessions this file opened, each ended in the tidy-up
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];
const quietly = (step) => Promise.race([Promise.resolve().then(step), new Promise((ok) => setTimeout(ok, 8000).unref())]).catch(() => {});
const manage = (method, path) => fetch(http + path, { method, headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, 'Content-Type': 'application/json' }, body: method === 'POST' ? '{}' : undefined });
/** what is kept of a save that waits, as it was before this change: nothing about the tab or the page */
const KEPT = ['at', 'key', 'request'];

/* ---------------------------------------------------------------- the worker */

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
/** What the worker itself does with pages is noted: every call it makes of chrome.scripting and of chrome.tabs, by
    name, one after the other, kept where a worker that starts again still finds it. The calls go through as they
    are. */
const WATCH = () => {
  if (globalThis.keWatch) return;
  globalThis.keWatch = true;
  let noted = Promise.resolve();
  globalThis.keNoted = () => noted; // every note asked for so far is written when this is
  const note = (what) => {
    noted = noted.then(async () => {
      const { keTouched = [] } = await chrome.storage.session.get('keTouched');
      await chrome.storage.session.set({ keTouched: [...keTouched, what] });
    });
  };
  for (const [space, api] of [['scripting', chrome.scripting], ['tabs', chrome.tabs]]) {
    for (const name of Object.keys(api)) {
      const real = api[name];
      if (typeof real !== 'function') continue;
      api[name] = (...args) => {
        note(`${space}.${name}`);
        return real.apply(api, args);
      };
    }
  }
};
const answers = (w) => Promise.race([w.evaluate(() => true).catch(() => false), sleep(1500).then(() => false)]);
/** the service worker that answers, woken from the options page if the browser put it to sleep */
async function sw() {
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {})).catch(() => {});
  return until('the service worker', async () => {
    for (const w of context.serviceWorkers().filter((x) => x.url().includes(id))) if (await answers(w)) return w;
    return null;
  });
}
const inWorker = async (fn, arg) => {
  const worker = await sw();
  await worker.evaluate(QUIET);
  await worker.evaluate(WATCH);
  return worker.evaluate(fn, arg);
};
/** Whether the worker that answers now is one that is watched. Asked without putting the watch in place, as is
    everything below: a worker that started in between, unwatched, must not be taken for one that did nothing. */
const watching = async () => (await sw()).evaluate(() => globalThis.keWatch === true);
const settled = async () => (await sw()).evaluate(() => globalThis.keNoted?.());
/** what the worker did with pages since it was last forgotten */
const touched = async () => {
  await settled();
  return options.evaluate(async () => (await chrome.storage.session.get('keTouched')).keTouched ?? []);
};
const forgetTouched = async () => {
  await settled();
  await options.evaluate(() => chrome.storage.session.remove('keTouched'));
};
const stored = (key) => options.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const wouldNotify = () => options.evaluate(async () => (await chrome.storage.session.get('keWouldNotify')).keWouldNotify ?? []);
const queued = async (pageUrl) => ((await stored('queue')) ?? []).filter((e) => e.request.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again

/* ---------------------------------------------------------------- the tab, as the browser's debugger sees it */

/** From now on the browser reports every script that is compiled in this tab, in any world. `count()`: how many of
    them were compiled in this extension's own world in the page since `forget()`. `worlds()`: every world the
    browser named for the tab, for the message of a case that fails. */
async function compiledIn(page) {
  const cdp = await context.newCDPSession(page);
  watched.push(cdp);
  const worlds = new Map();
  const scripts = [];
  cdp.on('Runtime.executionContextCreated', ({ context: c }) => worlds.set(c.id, c));
  cdp.on('Debugger.scriptParsed', (e) => scripts.push(e));
  await cdp.send('Runtime.enable');
  await cdp.send('Debugger.enable');
  const ours = (e) => (worlds.get(e.executionContextId)?.origin ?? '') === `chrome-extension://${id}`;
  return {
    count: () => scripts.filter(ours).length,
    forget: () => void (scripts.length = 0),
    worlds: () => [...worlds.values()].map((c) => `${c.auxData?.type ?? '?'} ${JSON.stringify(c.name)} ${c.origin}`),
  };
}

/* ---------------------------------------------------------------- pages, presses and what a page says */

/** presses the extension's toolbar button on this page, as the browser does for a click */
async function clickToolbarButton(page) {
  await page.bringToFront();
  const { targetInfos } = await session.send('Target.getTargets', { filter: [{ type: 'tab' }] });
  const tab = targetInfos.find((t) => t.url === page.url());
  assert.ok(tab, 'the tab of this page');
  await inWorker(() => {}); // a worker that will not hand anything to a notification, and is watched
  await session.send('Extensions.triggerAction', { id, targetId: tab.targetId });
}
const toast = (page) => page.locator('#keepessence-toast .text');
const shows = (page, text) => until(`the sentence ${JSON.stringify(text)}`, async () => (await toast(page).allTextContents())[0] === text, 20000);
/** the sentence the page shows is taken away now (it would leave by itself after its seconds; no case waits for
    that), so that anything that comes next is seen as new */
const silent = (page) => page.evaluate(() => void document.getElementById('keepessence-toast')?.remove());
/** What each of these pages says from now on, while `step` is done and for two seconds after it: every sentence,
    in the order they came. The listening starts before the step. */
async function during(pages, step) {
  let on = true;
  const seen = pages.map(() => []);
  const listening = (async () => {
    while (on) {
      for (const [i, p] of pages.entries()) for (const text of await toast(p).allTextContents().catch(() => [])) if (!seen[i].includes(text)) seen[i].push(text);
      await sleep(80);
    }
  })();
  try {
    await step();
    await sleep(2000);
  } finally {
    on = false;
    await listening;
  }
  return seen;
}
/** the paragraph of the page, with one more line that only this page has, selected: the text as it is sent */
const selectOwnWords = (page, only) =>
  page.evaluate((line) => {
    const para = document.querySelector('#para');
    para.textContent += `\n${line}`;
    const range = document.createRange();
    range.selectNodeContents(para);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return String(sel).trim();
  }, `A line only this page has: ${only}`);
/** nothing answers a save: the browser hands the extension nothing, as when it is offline */
const noAnswer = () => {
  core.state.inFront = { status: 302, body: '', headers: { Location: `${site.closedUrl}/a-page-elsewhere` }, where: (method, path) => method === 'POST' && path === '/v1/items' };
};
const savesOf = (pageUrl) => core.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl).map((r) => [r.body.kind, r.headers['idempotency-key']]);
const textsOf = (pageUrl) => core.state.items.filter((i) => i.request.kind === 'text' && i.request.url === pageUrl).map((i) => i.request.text);

/** A page of the test site that this browser saved before, by a real press; then text of its own selected and
    pressed again while nothing answers: it waits in the queue. Nothing answers a save when this returns. Both ways
    of telling have seen the press by then, and that is read here. */
async function waitingWithSelection(path, only) {
  core.state.inFront = null; // whatever the case before left: the core answers
  const pageUrl = `${site.url}${path}`;
  const page = await context.newPage();
  await page.goto(pageUrl);
  const compiled = await compiledIn(page); // the tab stays on this page from here on
  await clickToolbarButton(page);
  await shows(page, say('saved'));
  await silent(page);
  const words = await selectOwnWords(page, only);
  noAnswer();
  await forgetTouched();
  compiled.forget();
  await clickToolbarButton(page);
  await shows(page, say('queued_offline'));
  const waiting = await queued(pageUrl);
  assert.deepEqual(waiting.map((e) => [e.request.kind, e.request.text]), [['link', words]], 'the page waits, with the selected text in it');
  assert.deepEqual(waiting.map((e) => Object.keys(e).sort()), [KEPT], 'what is kept of it is what was kept before this change: nothing about the tab or the page it was pressed on');
  await silent(page);
  /* the press went into the page, and both ways of telling saw it */
  const atThePress = await touched();
  assert.ok(atThePress.includes('scripting.executeScript'), `the worker's own calls at the press are noted: ${JSON.stringify(atThePress)}`);
  assert.ok(compiled.count() >= 1, `the browser reports what the press put into the page; the worlds it named for the tab: ${JSON.stringify(compiled.worlds())}`);
  console.log(`# found (${path}) at the press: the worker's calls ${JSON.stringify(atThePress)}; compiled in this extension's world in the tab: ${compiled.count()}; the worlds of the tab: ${JSON.stringify(compiled.worlds().map((w) => w.replace(id, '<id>')))}`);
  return { page, pageUrl, words, key: waiting[0].key, compiled };
}

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'ke-pkg41-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=keepessence.app', '-addext', 'subjectAltName=DNS:keepessence.app', '-keyout', join(tmp, 'key.pem'), '-out', join(tmp, 'cert.pem')], { stdio: 'ignore' });
  } catch {
    skip = 'openssl is needed to make the test certificate';
    return;
  }
  core = createFakeCore({ publicUrl: 'https://keepessence.app' });
  http = await core.start(0);
  const tlsPort = await core.startTls({ key: readFileSync(join(tmp, 'key.pem')), cert: readFileSync(join(tmp, 'cert.pem')) });
  site = await startSite();
  const dir = join(root, 'dist');
  context = await chromium.launchPersistentContext(join(tmp, 'profile'), {
    channel: 'chromium',
    headless: !process.env.HEADED,
    args: [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`, `--host-resolver-rules=MAP keepessence.app:443 127.0.0.1:${tlsPort}`, '--ignore-certificate-errors'],
  });
  const w = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  id = new URL(w.url()).host;
  session = await context.browser().newBrowserCDPSession();
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  /* connected, as a user's browser is */
  const code = await until('a short code', async () => {
    const c = (await options.locator('#code').textContent()).trim();
    return /^[A-Z0-9]{3}-[A-Z0-9]{3}$/.test(c) ? c : null;
  });
  assert.equal((await manage('POST', `/v1/device-codes/${code}/approve`)).status, 200);
  await until('the connected view', async () => (await options.locator('#connection').getAttribute('data-view')) === 'connected');
}, T);

after(async () => {
  /* whatever happened: nothing stands in front of the fake core, the debugger sessions are ended, the browser is
     closed, the site and the fake core are stopped, what was made for the test is removed, each by itself */
  if (core) core.state.inFront = null;
  for (const cdp of watched) await quietly(() => cdp.detach());
  await quietly(() => context?.close());
  await quietly(() => site?.close());
  await quietly(() => core?.stop());
  if (tmp) await quietly(() => rmSync(tmp, { recursive: true, force: true }));
});

test('packaged build: text selected, a real press that gets no answer, then sent again and answered "already saved": the selected text is saved once; nothing is said, with the person still on the page; the extension goes into no page; the permissions are the ones the build had before (extension#41)', T, async (t) => {
  if (skip) return t.skip(skip);
  const granted = await inWorker(() => chrome.permissions.getAll());
  assert.deepEqual(granted.origins, ['https://keepessence.app/*'], 'no page of the test site may be touched without a press');
  assert.deepEqual(granted.permissions.sort(), ['activeTab', 'alarms', 'contextMenus', 'notifications', 'scripting', 'storage']); // `alarms`: extension#30

  const { page, pageUrl, words, key, compiled } = await waitingWithSelection('/q41-packaged', 'packaged');
  const sentBefore = savesOf(pageUrl).length;
  assert.deepEqual(textsOf(pageUrl), [], 'the text is not at the core');
  /* the person is still on the page: its tab is in front, at the address that was saved, and the extension could
     still go into it (the press let it in, and the tab has not left the site) */
  await page.bringToFront();
  assert.equal(page.url(), pageUrl);
  await forgetTouched();
  compiled.forget();

  core.state.inFront = null;
  const [seen] = await during([page], async () => {
    await wake();
    await until('the queue to empty', async () => (await queued(pageUrl)).length === 0, 30000);
  });
  assert.deepEqual(seen, [], 'nothing is said in the page');
  /* both ways of telling are read before either is held, so that a run that fails shows what each of them saw */
  const gone = { the_worker_called: await touched(), compiled_in_the_tab: compiled.count() };
  assert.deepEqual(gone, { the_worker_called: [], compiled_in_the_tab: 0 }, 'while it sent what waited, the worker put nothing into any page, asked the browser about no tab and sent none a message; and the browser compiled nothing of this extension\'s in the tab');
  assert.equal(await watching(), true, 'and the worker that did it is the one that was watched');
  console.log(`# found (/q41-packaged) while what waited was sent: the worker's calls ${JSON.stringify(await touched())}; compiled in this extension's world in the tab: ${compiled.count()}; the page said ${JSON.stringify(seen)}`);
  assert.deepEqual(textsOf(pageUrl), [words], 'the selected text is at the core, once');
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore), [['link', key], ['text', `${key}:selection`]]);
  assert.deepEqual(await wouldNotify(), [], 'nothing was handed to a system notification');
  assert.equal(await options.evaluate(() => chrome.action.getBadgeText({})), '', 'no mark on the button');
  assert.deepEqual((await inWorker(() => chrome.permissions.getAll())).origins, ['https://keepessence.app/*'], 'and nothing more was asked for');
  await page.close();
});

test('packaged build: the same with the person gone (another tab is in front when the save is sent again): the selected text is saved once; nothing is said on either page; the extension goes into neither (extension#41)', T, async (t) => {
  if (skip) return t.skip(skip);
  const { page, pageUrl, words, key, compiled } = await waitingWithSelection('/q41-packaged-gone', 'packaged-gone');
  const sentBefore = savesOf(pageUrl).length;
  const other = await context.newPage();
  await other.goto(`${site.url}/q41-packaged-elsewhere`);
  const compiledOther = await compiledIn(other);
  await other.bringToFront();
  await forgetTouched();
  compiled.forget();
  compiledOther.forget();

  core.state.inFront = null;
  const [seen, seenOther] = await during([page, other], async () => {
    await wake();
    await until('the queue to empty', async () => (await queued(pageUrl)).length === 0, 30000);
  });
  assert.deepEqual([seen, seenOther], [[], []], 'nothing is said: not on the page of the press, not on the page in front');
  const gone = { the_worker_called: await touched(), compiled_in_the_tab_of_the_press: compiled.count(), compiled_in_the_tab_in_front: compiledOther.count() };
  assert.deepEqual(gone, { the_worker_called: [], compiled_in_the_tab_of_the_press: 0, compiled_in_the_tab_in_front: 0 }, 'the worker put nothing into any page, asked the browser about no tab and sent none a message; and the browser compiled nothing of this extension\'s in either tab');
  assert.equal(await watching(), true);
  console.log(`# found (/q41-packaged-gone) while what waited was sent: the worker's calls ${JSON.stringify(await touched())}; compiled in this extension's world: ${compiled.count()} in the tab of the press, ${compiledOther.count()} in the tab in front; the pages said ${JSON.stringify([seen, seenOther])}`);
  assert.deepEqual(textsOf(pageUrl), [words], 'the selected text is at the core, once');
  assert.deepEqual(savesOf(pageUrl).slice(sentBefore), [['link', key], ['text', `${key}:selection`]]);
  assert.deepEqual(await wouldNotify(), [], 'no system notification');
  assert.equal(await options.evaluate(() => chrome.action.getBadgeText({})), '', 'no mark on the button');
  await other.close();
  await page.close();
});
