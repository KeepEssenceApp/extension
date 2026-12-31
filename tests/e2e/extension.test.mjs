/* End to end, in a real Chromium with the unpacked extension loaded: acceptance E1–E4
   (spec/product/acceptance.md §5).

   The browser's own toolbar button, key and right-click menu cannot be pressed by an automated
   browser, so the test build exposes the three handlers behind them (see the end of
   src/background.ts); everything after the press is the real code in a real page. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { NO_ROOM, webpSize } from '../../dev/fake-core.mjs';
import { animatedWebp, apng, brokenApng, contract, launch, PARAGRAPH, riff, root, SECRET, sleep, startBackend, startSite, until, vp8x, webpPicture } from './helpers.mjs';

const T = { timeout: 90000 };
let backend, site, context, id, options, lang, profile;
const say = (key) => contract['x-shared-rules'].save_messages[key][lang];

/** the service worker, woken if the browser put it to sleep */
async function sw() {
  await options.evaluate(() => chrome.runtime.sendMessage({ type: 'ke-ping' }).catch(() => {}));
  return until('the service worker', () => context.serviceWorkers().find((w) => w.url().includes(id)));
}
const inWorker = async (fn, arg) => (await sw()).evaluate(fn, arg);
const stored = (key) => inWorker(async (k) => (await chrome.storage.local.get(k))[k], key);
const word = (key, sub) => inWorker(([k, s]) => chrome.i18n.getMessage(k, s), [key, sub]);

async function tabIdOf(page) {
  await page.bringToFront();
  return until('the active tab', () => inWorker(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id));
}
async function open(url) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const press = async (page, how = 'toolbar', as) => {
  const tabId = await tabIdOf(page);
  await inWorker(([h, t, a]) => void globalThis.keTest[h](t, a), [how, tabId, as]);
};
const menu = async (page, info, as) => {
  const tabId = await tabIdOf(page);
  await inWorker(([i, t, a]) => void globalThis.keTest.menu(i, t, a), [info, tabId, as]);
};
const toastText = (page) => page.locator('#keepessence-toast .text');
const expectToast = async (page, text) => {
  /* the sentence before it may still be leaving: wait for this one, then compare exactly */
  await until(`the sentence ${JSON.stringify(text)}`, async () => (await toastText(page).textContent({ timeout: 500 })) === text, 20000).catch(() => {});
  assert.equal(await toastText(page).textContent({ timeout: 2000 }), text);
};
const select = (page, selector) =>
  page.evaluate((s) => {
    const range = document.createRange();
    range.selectNodeContents(document.querySelector(s));
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return String(sel);
  }, selector);
const code = async () => (await options.locator('#code').textContent()).trim();
const view = () => options.locator('#connection').getAttribute('data-view');
const itemsWith = async (pred) => (await backend.items()).filter(pred);

before(async () => {
  backend = await startBackend();
  site = await startSite();
  profile = mkdtempSync(join(tmpdir(), 'ke-ext-'));
  ({ context, id } = await launch(join(root, 'dist-test'), profile));
  /* first use: installing opens the options page by itself */
  options = await until('the options page', () => context.pages().find((p) => p.url().startsWith(`chrome-extension://${id}/options.html`)));
  await options.waitForLoadState();
  lang = await inWorker(() => chrome.i18n.getMessage('lang'));
  console.log(`# backend: ${backend.name}; browser ${context.browser()?.version() ?? ''}; language ${lang}`);
}, T);

after(async () => {
  await context?.close();
  await site?.close();
  await backend?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

test('E1 connecting: a short code is shown large, asked for the save tier, and approved on a manage device', T, async () => {
  await until('a short code', async () => /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()));
  assert.equal(await view(), 'connect');
  const size = await options.locator('#code').evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(size >= 32, `the code is large (${size}px)`);
  assert.match(await options.locator('#name').inputValue(), /^(Chrome|Chromium|Edge|Brave) on \w+$/);
  assert.equal(await options.locator('#code-say').textContent(), await word('opt_code_say'));
  /* what happens to a picture is said here, once, and not in a window or with each save (QA #87) */
  assert.equal(await options.locator('#images').textContent(), await word('opt_images'));

  /* the name can be edited; that asks for a new code */
  const first = await code();
  await options.locator('#name').fill('E2E Chromium');
  await options.locator('#name').blur();
  const second = await until('a new code for the new name', async () => ((await code()) !== first && (await code())) || null);

  /* what the manage device sees: who asks, and for which tier */
  const asked = await backend.request(second);
  assert.equal(asked.status, 200);
  assert.deepEqual([asked.data.device_name, asked.data.client, asked.data.requested_tier], ['E2E Chromium', 'extension', 'save']);

  /* the button opens approve_url, in a tab, because the user pressed it */
  const [approvePage] = await Promise.all([context.waitForEvent('page'), options.locator('#approve').click()]);
  await approvePage.waitForLoadState();
  assert.ok(approvePage.url().startsWith(backend.url), approvePage.url());
  await approvePage.close();

  assert.equal((await backend.approve(second)).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  assert.equal(await options.locator('#connected-line').textContent(), await word('opt_connected', 'E2E Chromium'));
  assert.equal(await options.locator('#server-line').textContent(), await word('opt_server_at', backend.url));
  assert.ok(await options.locator('#disconnect').isVisible());

  /* the credential is stored and never shown */
  const credential = await stored('credential');
  assert.ok(typeof credential === 'string' && credential.length >= 16);
  assert.ok(!(await options.content()).includes(credential), 'the credential is nowhere in the page');
  const me = await backend.call('GET', '/v1/devices/me', { credential });
  assert.equal(me.status, 200);
  assert.deepEqual([me.data.device.name, me.data.device.tier], ['E2E Chromium', 'save']);
});

/* W8 (spec e139a47, internal-qa #107): one scale of rounding. The real options page, with "advanced" opened, and what the
   browser computes for the three controls QA measured: sharing only the colour table left all three at 14px (card, field,
   button), because the components still named --ke-radius. Everything is read from the browser, not from the CSS text. */
const corners = (locator) =>
  locator.evaluate((el) => {
    const s = getComputedStyle(el);
    return [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
  });
const all = (px) => [px, px, px, px];

test('W8 the options page: the card is 20px, the address field 14px, the save button a pill (999px)', T, async () => {
  const page = await context.newPage();
  await page.goto(`chrome-extension://${id}/options.html`);
  await page.waitForLoadState();
  assert.equal(await page.locator('#advanced').evaluate((el) => el.open), false, 'advanced starts closed');
  await page.locator('#advanced > summary').click();
  assert.equal(await page.locator('#advanced').evaluate((el) => el.open), true, 'advanced is open');
  await page.locator('#server').waitFor({ state: 'visible' });
  await page.locator('#server-save').waitFor({ state: 'visible' });

  assert.deepEqual(await corners(page.locator('#advanced')), all('20px'), 'the card: --ke-radius-card');
  assert.deepEqual(await corners(page.locator('#server')), all('14px'), 'the address field: --ke-radius');
  assert.deepEqual(await corners(page.locator('#server-save')), all('999px'), 'the save button: --ke-radius-control');

  /* the same scale everywhere on the page, so a control added later cannot slip back to 6px: every rounded corner is on the scale */
  const off = await page.evaluate(() => {
    const scale = new Set(['0px', '8px', '14px', '20px', '28px', '999px']);
    const bad = [];
    for (const el of document.querySelectorAll('body, body *')) {
      const s = getComputedStyle(el);
      for (const c of [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius]) {
        if (!scale.has(c)) bad.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''} ${c}`);
      }
    }
    return bad;
  });
  assert.deepEqual(off, [], 'no corner off the scale 0, 8, 14, 20, 28, 999');
  /* the other cards and buttons of the page too (they are in views that are not shown now, but they are in the page) */
  const every = (selector) => page.locator(selector).evaluateAll((els) => [...new Set(els.map((el) => getComputedStyle(el).borderTopLeftRadius))]);
  assert.deepEqual(await every('.card'), ['20px']);
  assert.deepEqual(await every('button'), ['999px']);
  assert.deepEqual(await every('input'), ['14px']);
  await page.close();
});

test('the options page and the keyboard shortcut: with one the sentence names it; without one it is not mentioned, and a small line below says where to set one (extension#24)', T, async () => {
  /* what the browser answers about the shortcut is put in place of its answer, so that both states are seen in any
     browser; `given` undefined leaves the browser's own answer */
  const page = async (given) => {
    const p = await context.newPage();
    if (given) await p.addInitScript((list) => (chrome.commands.getAll = async () => list), given);
    await p.goto(`chrome-extension://${id}/options.html`);
    await p.waitForLoadState();
    await until('the sentence about saving', async () => ((await p.locator('#how').textContent()) ?? '').length > 0);
    return p;
  };
  const small = (p) => p.locator('#how-nokey');
  const sizeOf = (locator) => locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

  const withKey = await page([{ name: 'save-page', shortcut: 'Alt+Shift+S', description: '' }]);
  assert.equal(await withKey.locator('#how').textContent(), await word('opt_how', 'Alt+Shift+S'));
  assert.ok((await withKey.locator('#how').textContent()).includes('Alt+Shift+S'));
  assert.equal(await small(withKey).isHidden(), true, 'with a shortcut there is no small line');
  assert.equal(await small(withKey).textContent(), '');
  await withKey.close();

  for (const none of [[{ name: 'save-page', shortcut: '', description: '' }], [{ name: 'another', shortcut: 'Alt+Shift+S' }]]) {
    const without = await page(none);
    const lead = await without.locator('#how').textContent();
    assert.equal(lead, await word('opt_how_nokey'));
    assert.ok(!/Alt\+Shift\+S|\$1|或按|or press/.test(lead), `the sentence does not mention a shortcut: ${lead}`);
    assert.ok(!lead.includes(await word('opt_how_nokey_hint')));
    assert.equal(await small(without).isVisible(), true, 'the small line is shown');
    assert.equal(await small(without).textContent(), await word('opt_how_nokey_hint'));
    /* a small line of its own, under the sentence */
    assert.ok((await sizeOf(small(without))) < (await sizeOf(without.locator('#how'))), 'smaller than the sentence');
    const [above, below] = [await without.locator('#how').boundingBox(), await small(without).boundingBox()];
    assert.ok(below.y >= above.y + above.height, 'under the sentence, not beside it');
    await without.close();
  }

  /* and with the browser's own answer, whichever it is here */
  const own = await page();
  const key = await own.evaluate(async () => (await chrome.commands.getAll()).find((c) => c.name === 'save-page')?.shortcut ?? '');
  console.log(`# the shortcut this browser gave: ${key ? JSON.stringify(key) : 'none'}`);
  assert.equal(await own.locator('#how').textContent(), key ? await word('opt_how', key) : await word('opt_how_nokey'));
  assert.equal(await small(own).isHidden(), !!key);
  if (!key) assert.equal(await small(own).textContent(), await word('opt_how_nokey_hint'));
  await own.close();
});

test('E2 E3 toolbar button: one press saves the page and says one sentence, with no window to dismiss', T, async () => {
  const page = await open(`${site.url}/toolbar`);
  const pagesBefore = context.pages().length;
  await press(page);
  await expectToast(page, say('saved'));
  assert.equal(context.pages().length, pagesBefore, 'nothing was opened');
  const box = await page.locator('#keepessence-toast .toast').boundingBox();
  const viewport = page.viewportSize();
  assert.ok(box.x + box.width > viewport.width - 40 && box.y + box.height > viewport.height - 40, 'bottom right');
  const [item] = await itemsWith((i) => i.url === `${site.url}/toolbar`);
  assert.equal(item.kind, 'link');
  assert.equal(item.title, '把定时任务做成幂等的七种写法 toolbar');
  await until('the sentence to leave by itself', async () => (await page.locator('#keepessence-toast').count()) === 0, 8000);

  if (backend.fake) {
    const sent = backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items').at(-1);
    assert.deepEqual(sent.body, { kind: 'link', url: `${site.url}/toolbar`, title: '把定时任务做成幂等的七种写法 toolbar', entry: 'toolbar' }); // no tags, no triage (B7)
    assert.match(sent.headers['idempotency-key'], /^[0-9a-f-]{36}$/);
    assert.equal(sent.headers['accept-language'], lang);
    assert.equal(sent.headers.cookie, undefined);
  }
  await page.close();
});

test('E3 a duplicate says so and adds nothing', T, async () => {
  const page = await open(`${site.url}/toolbar`);
  await press(page);
  await expectToast(page, say('duplicate'));
  assert.equal((await itemsWith((i) => i.url === `${site.url}/toolbar`)).length, 1);
  await page.close();
});

test('E2 keyboard command: saves the page, with the selected text when there is one', T, async () => {
  const command = (await inWorker(() => chrome.commands.getAll())).find((c) => c.name === 'save-page');
  assert.ok(command, 'the command exists');
  console.log(`# save-page shortcut as the browser assigned it: ${JSON.stringify(command.shortcut)}`);
  const page = await open(`${site.url}/shortcut`);
  const selection = await select(page, '#para');
  await press(page, 'shortcut');
  await expectToast(page, say('saved'));
  const [item] = await itemsWith((i) => i.url === `${site.url}/shortcut`);
  assert.equal(item.kind, 'link');
  assert.equal(item.body, selection.trim());
  assert.ok(item.body.includes('\n'), 'line breaks are kept');
  await page.close();
});

test('E2 context menu: the page, the selection, a link, an image', T, async () => {
  /* the four entries exist in the browser's menu (updating one that does not exist is an error) */
  for (const entry of ['save-page', 'save-selection', 'save-link', 'save-image']) await inWorker((e) => chrome.contextMenus.update(e, {}), entry);

  const page = await open(`${site.url}/menu`);
  const pageUrl = `${site.url}/menu`;

  await menu(page, { menuItemId: 'save-page', pageUrl });
  await expectToast(page, say('saved'));
  assert.equal((await itemsWith((i) => i.kind === 'link' && i.url === pageUrl)).length, 1);

  await select(page, '#para');
  await menu(page, { menuItemId: 'save-selection', pageUrl, selectionText: PARAGRAPH.replace('\n', ' ') });
  await until('the selection to be saved', async () => (await itemsWith((i) => i.kind === 'text')).length === 1);
  await expectToast(page, say('saved'));
  const [text] = await itemsWith((i) => i.kind === 'text');
  assert.equal(text.body, PARAGRAPH);
  assert.equal(text.url, pageUrl);

  await menu(page, { menuItemId: 'save-link', pageUrl, linkUrl: `${site.url}/outbox` });
  await until('the link to be saved', async () => (await itemsWith((i) => i.url === `${site.url}/outbox`)).length === 1);
  await expectToast(page, say('saved'));

  /* an image: fetched, converted to WebP with the long edge at 1600, hashed, uploaded, saved with the page as origin */
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: `${site.url}/big.png` });
  const image = await until('the image to be saved', async () => (await itemsWith((i) => i.kind === 'image'))[0], 30000);
  await expectToast(page, say('saved'));
  assert.equal(image.url, pageUrl);
  /* read back as the contract says: the core answers where to download, and the bytes come from that address */
  const asset = await backend.asset(image.asset_id);
  assert.equal(asset.status, 200);
  for (const key of ['download_url', 'expires_at', 'content_type', 'bytes']) assert.ok(key in asset.info, `GET /v1/assets/{id} answers ${key}`);
  assert.equal(asset.download, 200);
  assert.equal(asset.info.content_type, 'image/webp');
  assert.equal(asset.info.bytes, asset.data.length);
  assert.deepEqual(webpSize(asset.data), { width: 1600, height: 800 });
  assert.ok(asset.data.length <= contract['x-limits'].asset_max_bytes);
  /* the bytes that come back are the bytes that were stored. The core is asked whether it holds a file with the hash of
     what was just fetched: it answers "stored" under this item's own asset id. (It took the upload only after hashing
     the bytes it received itself; a core that gave back other bytes would answer "upload", a new file.) */
  const sha256 = createHash('sha256').update(asset.data).digest('hex');
  const held = await backend.call('POST', '/v1/assets', { body: { sha256, bytes: asset.data.length, content_type: 'image/webp' } });
  assert.equal(held.status, 200);
  assert.deepEqual({ status: held.data.status, asset_id: held.data.asset_id }, { status: 'stored', asset_id: image.asset_id }, 'the bytes fetched back are the ones stored');
  if (backend.fake) {
    const a = backend.fake.state.assets.get(image.asset_id);
    assert.ok(a.data.equals(asset.data), 'byte for byte what the fake holds');
    assert.equal(a.sha256, sha256);
    assert.equal(a.content_type, 'image/webp');
    const put = backend.fake.state.requests.find((r) => r.method === 'PUT');
    assert.equal(put.headers.authorization, undefined, 'the credential is not sent to the upload address');
  }

  /* another site's image, which the browser may not read: its address is saved as a link, and the sentence is still the core's */
  const foreign = `${site.closedUrl}/big.png`;
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: foreign });
  const asLink = await until('the image saved by its address', async () => (await itemsWith((i) => i.url === foreign))[0], 30000);
  assert.equal(asLink.kind, 'link');
  /* what was saved is not what was pressed, and the sentence says so (QA #87): not the plain "saved" */
  await expectToast(page, await word('saved_image_as_link'));
  assert.notEqual(await word('saved_image_as_link'), say('saved'));
  /* the same foreign image again: the address was saved already, and that is what the sentence says (the core's, the true one) */
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: foreign });
  await expectToast(page, say('duplicate'));

  /* an animated GIF is kept as one picture, and the sentence says so after the core's own; a still GIF says nothing more (QA #87) */
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: `${site.url}/motion.gif` });
  await expectToast(page, `${say('saved')} ${await word('gif_one_frame')}`);
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: `${site.url}/still.gif` });
  await expectToast(page, say('saved'));

  /* the same image again: the same bytes are not uploaded twice */
  const uploads = backend.fake?.state.requests.filter((r) => r.method === 'PUT').length;
  await menu(page, { menuItemId: 'save-image', pageUrl, srcUrl: `${site.url}/big.png` });
  await until('the second image item', async () => (await itemsWith((i) => i.kind === 'image')).length === 4, 30000);
  if (backend.fake) assert.equal(backend.fake.state.requests.filter((r) => r.method === 'PUT').length, uploads);
  await page.close();
});

/* QA #87 (ruling 2026-11-28): the count is the file's own, so an APNG and an animated WebP are told like a GIF. Each save is
   read on a page of its own, so that no sentence of an earlier save is still on it. */
const savedSentence = async (srcUrl) => {
  const here = `${site.url}/frames`;
  const page = await open(here);
  await menu(page, { menuItemId: 'save-image', pageUrl: here, srcUrl });
  await until(`a sentence for ${srcUrl}`, async () => (await toastText(page).count()) > 0, 30000);
  const text = await toastText(page).textContent();
  await page.close();
  return text;
};
const pictures = async () => {
  const seed = await open(`${site.url}/frames`);
  const pics = { red: await webpPicture(seed), blue: await webpPicture(seed, '#1e90c8') };
  await seed.close();
  return pics;
};

test('E2 E3 an APNG and an animated WebP kept as one picture say so after the core\'s sentence, as a GIF does; a still one does not (QA #87)', T, async () => {
  const one = await word('gif_one_frame');
  const { red } = await pictures();
  const cases = [
    ['an APNG of two frames', '/two.png', 'image/png', apng(2), true],
    ['an APNG of five frames', '/five.png', 'image/png', apng(5), true],
    ['an animated WebP of two frames', '/two.webp', 'image/webp', animatedWebp(red, 2), true],
    ['an animated WebP served under the wrong type', '/wrong-type.png', 'image/png', animatedWebp(red, 2), true],
    ['a PNG that has an acTL chunk with one frame', '/one.png', 'image/png', apng(1), false],
    ['a still WebP', '/still.webp', 'image/webp', riff(red), false],
    ['a still WebP under a VP8X header without the animation flag', '/vp8x.webp', 'image/webp', riff(vp8x(0x10), red), false],
    ['a WebP with the animation flag and one frame', '/flag-one.webp', 'image/webp', animatedWebp(red, 1), false],
  ];
  for (const [name, path, type, bytes, says] of cases) {
    site.put(path, type, bytes);
    assert.equal(await savedSentence(`${site.url}${path}`), says ? `${say('saved')} ${one}` : say('saved'), name);
  }
  assert.ok(!one.includes('第一') && !/first/i.test(one), 'it says "one frame", not which');
});

test('E3 an animation whose picture was not stored does not say that a frame was kept: not over the storage quota, not when the picture cannot be read (QA #87)', T, async (t) => {
  const { blue } = await pictures();
  const one = await word('gif_one_frame');
  /* the picture cannot be drawn: its address is saved instead, and the sentence says that, not that a frame was kept */
  site.put('/broken.png', 'image/png', brokenApng());
  const unreadable = await savedSentence(`${site.url}/broken.png`);
  assert.equal(unreadable, await word('saved_image_as_link'));
  assert.ok(!unreadable.includes(one));
  if (!backend.fake) return t.skip('a real core cannot be filled from here; the quota is covered against the fake core');
  /* the storage quota has no room: the core answers the request to upload `over_quota` and the save 400, and nothing is
     saved. The sentence is "not saved" with the core's reason, and nothing about a frame (new colours: the same bytes
     would be an asset it has already) */
  site.put('/quota.png', 'image/png', apng(2, [11, 99, 177]));
  site.put('/quota.webp', 'image/webp', animatedWebp(blue, 2));
  const itemsBefore = (await backend.items()).length;
  const uploadsBefore = backend.fake.state.requests.filter((r) => r.method === 'PUT').length;
  backend.fake.state.quotaFull = true;
  try {
    for (const path of ['/quota.png', '/quota.webp']) {
      const said = await savedSentence(`${site.url}${path}`);
      assert.equal(said, say('failed').replace('{reason}', NO_ROOM.image[lang]), path);
      assert.ok(!said.includes(one) && !said.includes(say('saved')), path);
    }
  } finally {
    backend.fake.state.quotaFull = false;
  }
  /* the refusal is the end of that save: no item, no bytes sent, and nothing left waiting to be sent again */
  assert.equal((await backend.items()).length, itemsBefore);
  assert.equal(backend.fake.state.requests.filter((r) => r.method === 'PUT').length, uploadsBefore);
  assert.equal(((await stored('queue')) ?? []).filter((q) => q.request.kind === 'image').length, 0);
});

test('E3 offline: an animation is queued and the sentence says queued, not that a frame was kept; the queue sends it later (QA #87)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be switched off from here; covered against the fake core');
  const { blue } = await pictures();
  site.put('/queued.png', 'image/png', apng(2, [77, 11, 150]));
  site.put('/queued.webp', 'image/webp', animatedWebp(blue, 2));
  const before = (await itemsWith((i) => i.kind === 'image')).length;
  await backend.stop();
  try {
    for (const path of ['/queued.png', '/queued.webp']) assert.equal(await savedSentence(`${site.url}${path}`), say('queued_offline'), path);
  } finally {
    await backend.restart();
  }
  assert.equal(((await stored('queue')) ?? []).filter((q) => q.request.kind === 'image').length, 2, 'both wait in the queue');
  await inWorker(() => void self.dispatchEvent(new Event('online')));
  await until('the queue to empty', async () => ((await stored('queue')) ?? []).length === 0, 30000);
  await until('the queued images to arrive', async () => (await itemsWith((i) => i.kind === 'image')).length === before + 2, 30000);
});

test('E4 text that looks like a password is asked about first: never uploaded silently, never dropped silently', T, async () => {
  const page = await open(`${site.url}/secret`);
  const pageUrl = `${site.url}/secret`;
  const count = async () => (await backend.items()).length;
  const before = await count();

  await select(page, '#secret');
  await menu(page, { menuItemId: 'save-selection', pageUrl, selectionText: SECRET });
  await expectToast(page, say('secret_like_question'));
  const buttons = page.locator('#keepessence-toast button');
  assert.equal(await buttons.count(), 2);
  assert.deepEqual(await buttons.allTextContents(), [await word('ask_no'), await word('ask_yes')]);
  /* W8: the notice in the page is a small block (14px) and its two buttons are pills (999px); literals in a shadow root (#107) */
  assert.deepEqual(await corners(page.locator('#keepessence-toast .toast')), all('14px'), 'the notice: --ke-radius');
  assert.deepEqual(await buttons.evaluateAll((els) => els.map((el) => getComputedStyle(el).borderTopLeftRadius)), ['999px', '999px'], 'its buttons: --ke-radius-control');
  await sleep(1500);
  assert.equal(await count(), before, 'nothing was sent while the question is open');

  await page.locator('#keepessence-toast button[data-answer="no"]').click();
  await expectToast(page, await word('not_saved'));
  await sleep(1000);
  assert.equal(await count(), before, '"no" saves nothing, and says so');

  /* the toolbar button with a selected password asks too; "yes" saves it */
  await press(page);
  await expectToast(page, say('secret_like_question'));
  assert.equal(await count(), before);
  await page.locator('#keepessence-toast button[data-answer="yes"]').click();
  await until('the confirmed save', async () => (await count()) === before + 1);
  await expectToast(page, say('saved'));
  const [item] = await itemsWith((i) => i.url === pageUrl);
  assert.equal(item.body, SECRET);
  await page.close();
});

test('E3 offline: the sentence says queued, not saved; it is sent when the browser is back, silently', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be switched off from here; covered against the fake core');
  const page = await open(`${site.url}/offline`);
  const pageUrl = `${site.url}/offline`;
  await backend.stop();
  await press(page);
  await expectToast(page, say('queued_offline'));
  const queue = await stored('queue');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].request.url, pageUrl);
  await until('the options page to say one is queued', async () => (await options.locator('#queued-line').textContent()) === (await word('opt_queued', '1')));
  await until('the queued sentence to leave', async () => (await page.locator('#keepessence-toast').count()) === 0, 10000);

  await backend.restart();
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 0);
  await inWorker(() => void self.dispatchEvent(new Event('online')));
  await until('the queued save to arrive', async () => (await itemsWith((i) => i.url === pageUrl)).length === 1);
  await until('the queue to empty', async () => ((await stored('queue')) ?? []).length === 0);
  const sent = backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl);
  assert.equal(sent.at(-1).headers['idempotency-key'], queue[0].key, 'the same Idempotency-Key as when it was pressed');
  await sleep(800);
  assert.equal(await page.locator('#keepessence-toast').count(), 0, 'sent silently');
  await page.close();
});

/* extension#13, extension#14. KeepEssence was reached and could not take the save just now: the press says the
   sentence for that (`queued_busy`: not the one about being back online, the browser is online), and the options page
   says that what waits is saved by itself (`opt_queued_busy`: not "once you are online and connected"). The words
   themselves are held word for word in tests/unit/words.test.ts. */
const WAITING = () => word('queued_busy');
const waitingLine = () => options.locator('#queued-line');
const waitsByItself = (n) => until(`the options page to say ${n} queued, saved by itself`, async () => (await waitingLine().textContent()) === (await word('opt_queued_busy', String(n))));
const nothingWaits = () => until('the options page to say nothing about a queue', () => waitingLine().isHidden());
const clearNotifications = () => inWorker(() => new Promise((ok) => chrome.notifications.getAll((all) => Promise.all(Object.keys(all).map((n) => chrome.notifications.clear(n))).then(ok))));
/* What a page says is one element, which a later sentence replaces, and the sentence of a queued save stays for six
   seconds. So "nothing else was said" cannot be told by counting that element while the press's own sentence is
   still there: every sentence is collected until the page says nothing more. */
async function saidUntilSilent(page) {
  const seen = new Set();
  await until(
    'the page to say nothing more',
    async () => {
      const now = await page.locator('#keepessence-toast .text').allTextContents();
      for (const text of now) seen.add(text);
      return now.length === 0;
    },
    10000,
  );
  return [...seen];
}
/* where a queued save that ended is spoken about: not in a page */
const saidOutsideThePage = async () => ({
  notifications: Object.keys(await inWorker(() => new Promise((ok) => chrome.notifications.getAll(ok)))).length,
  badge: await inWorker(() => chrome.action.getBadgeText({})),
});
const savesOf = (pageUrl) => backend.fake.state.requests.filter((r) => r.method === 'POST' && r.path === '/v1/items' && r.body?.url === pageUrl);
const wake = () => inWorker(() => void self.dispatchEvent(new Event('online'))); // the queue is looked at again

test('E3 the core cannot answer just now (a gateway\'s 502 page): the press is queued, not a failure; a page that is not the core\'s does not remove the queued save; it arrives later, once, silently (extension#13)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be put behind a failing gateway from here; covered against the fake core');
  const pageUrl = `${site.url}/behind-a-gateway`;
  const page = await open(pageUrl);
  let key;
  try {
    /* what a core upgrade looks like from outside: for a few seconds the gateway answers 502 with its own page */
    backend.fake.state.inFront = { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>' };
    await press(page);
    await expectToast(page, await WAITING());
    assert.notEqual(await WAITING(), say('queued_offline'), 'not the sentence about being back online');
    const queue = await stored('queue');
    assert.equal(queue.length, 1, 'it waits in the queue');
    assert.equal(queue[0].request.url, pageUrl);
    key = queue[0].key;
    await waitsByItself(1);
    await until('the sentence to leave', async () => (await page.locator('#keepessence-toast').count()) === 0, 10000);

    /* the queue is sent again while the gateway answers something else of its own: a 404 page, with no error.code */
    backend.fake.state.inFront = { status: 404, body: '<html><body>404 page not found</body></html>' };
    const sentBefore = savesOf(pageUrl).length;
    await wake();
    await until('the queued save to be sent again', () => savesOf(pageUrl).length > sentBefore);
    await sleep(500);
    assert.deepEqual(((await stored('queue')) ?? []).map((q) => q.key), [key], 'a 404 that is not the core\'s does not remove it');
    assert.equal(await page.locator('#keepessence-toast').count(), 0, 'and nothing is said about it');
    await waitsByItself(1);
  } finally {
    backend.fake.state.inFront = null;
  }
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 0, 'nothing was saved while the gateway answered');

  /* the core is back */
  await wake();
  await until('the queued save to arrive', async () => (await itemsWith((i) => i.url === pageUrl)).length === 1);
  await until('the queue to empty', async () => ((await stored('queue')) ?? []).length === 0);
  const sent = savesOf(pageUrl);
  assert.ok(sent.length >= 3, 'pressed, sent again behind the 404, sent again when the core was back');
  assert.deepEqual([...new Set(sent.map((r) => r.headers['idempotency-key']))], [key], 'always with the Idempotency-Key of the press');
  await sleep(800);
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 1, 'saved once');
  assert.equal(await page.locator('#keepessence-toast').count(), 0, 'sent silently');
  await nothingWaits();
  await page.close();
});

test('E3 the core is still working on the same key (409): the save is kept and not reported as failed, it is not sent again before its two minutes, and then it is saved once (extension#14)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to hold a key from here; covered against the fake core');
  const pageUrl = `${site.url}/still-working-on-it`;
  const page = await open(pageUrl);
  const waiting = await WAITING();
  let kept;
  try {
    backend.fake.state.stillWorking = true;
    await clearNotifications();
    await press(page);
    await expectToast(page, waiting); // the same sentence as for a 5xx or a 429
    const queue = await stored('queue');
    assert.equal(queue.length, 1, 'it waits in the queue');
    kept = queue[0];
    await waitsByItself(1);
    assert.equal(kept.request.url, pageUrl);
    assert.equal(kept.busy.times, 1);
    const wait = kept.busy.until - Date.now();
    assert.ok(wait > 100_000 && wait <= 120_000, `it may go again two minutes after the 409: ${wait} ms from now`);

    /* looked at again before that time (here: at once): nothing is sent, the save stays */
    assert.equal(savesOf(pageUrl).length, 1);
    await wake();
    await sleep(1500);
    assert.equal(savesOf(pageUrl).length, 1, 'not sent again before its time');
    assert.deepEqual(((await stored('queue')) ?? []).map((q) => [q.key, q.busy.times, q.busy.until]), [[kept.key, 1, kept.busy.until]]);
  } finally {
    backend.fake.state.stillWorking = false;
  }

  /* the two minutes are not waited out here: the stored time is moved to now, which is what their passing does */
  await until(
    'the kept save to arrive',
    async () => {
      await inWorker(async () => {
        const { queue = [] } = await chrome.storage.local.get('queue');
        if (!queue[0]?.busy || queue[0].busy.until <= Date.now()) return;
        queue[0].busy.until = Date.now();
        await chrome.storage.local.set({ queue });
      });
      await wake();
      return (await itemsWith((i) => i.url === pageUrl)).length === 1;
    },
    30000,
  );
  await until('the queue to empty', async () => ((await stored('queue')) ?? []).length === 0);
  const sent = savesOf(pageUrl);
  assert.ok(sent.length >= 2, 'the 409, then the one that was saved');
  assert.deepEqual([...new Set(sent.map((r) => r.headers['idempotency-key']))], [kept.key], 'the same Idempotency-Key');
  assert.deepEqual(sent.at(-1).body, sent[0].body, 'and the same body');
  await sleep(800);
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 1, 'saved once');
  /* never reported as failed, neither in the page nor outside it. The press's own sentence is still on the page at
     this point (it stays six seconds and the save arrived sooner): until it has left, it is the only one there. */
  assert.deepEqual((await saidUntilSilent(page)).filter((text) => text !== waiting), [], 'the page said nothing but that the save waits');
  assert.deepEqual(await saidOutsideThePage(), { notifications: 0, badge: '' }, 'no notification and no mark on the button');
  assert.equal(await page.locator('#keepessence-toast').count(), 0, 'sent silently, and never reported as failed');
  await nothingWaits();
  await page.close();
});

/* extension#39: what is said of a save that was given up. The words are the user-experience review's (the ticket),
   with the place of the page's title as written there. */
const GAVE_UP = {
  zh: '「{标题}」没存入。KeepEssence 那边一直没处理完。回到那一页，再存一次。',
  en: '“{title}” wasn’t saved. KeepEssence didn’t finish in time. Go back to that page and save it again.',
};

/* extension#39: what is said on a page that cannot be saved (the browser's own pages, a file on this computer). The
   words are the user-experience review's (the ticket), as they must be handed to the notification. */
const CANNOT_BE_SAVED = {
  zh: '这一页存不了。浏览器自己的页面（比如新标签页、设置、电脑上的文件）不能存入。',
  en: 'This page can’t be saved. The browser’s own pages, such as a new tab, settings or a file on this computer, can’t be saved.',
};

/** The browser does not give back what a notification says, so what is handed to it is noted on the way
    (`globalThis.keNoted` in the worker; emptied when it is there already). The notification is still raised. */
const NOTE = () => {
  if (globalThis.keNoted) return void (globalThis.keNoted.length = 0);
  const noted = (globalThis.keNoted = []);
  const create = chrome.notifications.create.bind(chrome.notifications);
  chrome.notifications.create = (...args) => {
    noted.push(args.find((a) => a && typeof a === 'object')?.message);
    return create(...args);
  };
};

test('E3 the core still works on the same key at the sixth 409 in a row: the save is given up, not dropped quietly; a badge on the button and a system notification say that it was not saved (extension#14)', T, async (t) => {
  if (!backend.fake) return t.skip('a real core cannot be made to hold a key from here; covered against the fake core');
  const pageUrl = `${site.url}/held-too-long`;
  const page = await open(pageUrl);
  await clearNotifications();
  await inWorker(NOTE);
  let kept;
  try {
    backend.fake.state.stillWorking = true;
    await press(page);
    await expectToast(page, await WAITING());
    kept = (await stored('queue'))[0];
    assert.equal(kept.request.url, pageUrl);
    assert.equal(kept.busy.times, 1);
    await until('the sentence to leave', async () => (await page.locator('#keepessence-toast').count()) === 0, 10000);
    assert.equal(Object.keys(await inWorker(() => new Promise((ok) => chrome.notifications.getAll(ok)))).length, 0, 'nothing was said outside the page so far');

    /* the ten minutes are not waited out here: the stored save is put where four more 409s, two minutes apart, leave
       it (the fifth 409, its two minutes over), which is what their passing does; the counting itself is in
       tests/unit/queue.test.ts. The next answer is the sixth 409. */
    await until(
      'the save to be given up',
      async () => {
        await inWorker(async (key) => {
          const { queue = [] } = await chrome.storage.local.get('queue');
          const e = queue.find((q) => q.key === key);
          if (!e || (e.busy?.times === 5 && e.busy.until <= Date.now())) return;
          e.busy = { times: 5, until: Date.now() };
          await chrome.storage.local.set({ queue });
        }, kept.key);
        await wake();
        return ((await stored('queue')) ?? []).every((q) => q.key !== kept.key);
      },
      30000,
    );
    /* said where a page cannot show it: the mark on the button and one notification. extension#31: the mark no
       longer leaves after five seconds; it stays while the save has its line on the options page (the line and the
       mark are in tests/e2e/not-saved-lines.test.mjs, which raises no notification) */
    await until('the badge', async () => (await inWorker(() => chrome.action.getBadgeText({}))) === '!', 4000);
    const notes = await until('the notification', async () => {
      const all = await inWorker(() => new Promise((ok) => chrome.notifications.getAll(ok)));
      return Object.keys(all).length ? all : null;
    });
    assert.equal(Object.keys(notes).length, 1, 'one notification');
    /* it says this extension's own sentence for it, not what came with the 409 (that names the request's key) */
    const said = await inWorker(() => globalThis.keNoted);
    /* extension#39: it names the save, by the title of its page (this one's is shorter than 30 characters, so it is
       whole; the cut and the save without a title are in tests/unit/) */
    assert.ok(kept.request.title && [...kept.request.title].length <= 30, kept.request.title);
    assert.deepEqual(said, [GAVE_UP[lang].replace(lang === 'zh' ? '{标题}' : '{title}', kept.request.title)]);
    assert.deepEqual(said, [await word('gave_up_busy', kept.request.title)]);
    assert.ok(backend.fake.state.requests.length > 0 && !/idempotency/i.test(said.join(' ')), 'the header\'s name is not shown to the user');
  } finally {
    backend.fake.state.stillWorking = false;
  }
  const sent = savesOf(pageUrl);
  assert.ok(sent.length >= 2, 'the press, and the one that was the sixth 409');
  assert.deepEqual([...new Set(sent.map((r) => r.headers['idempotency-key']))], [kept.key], 'always the same Idempotency-Key');
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 0, 'nothing was saved');
  assert.equal(await page.locator('#keepessence-toast').count(), 0, 'not said in the page: nobody may be looking at it by then');
  await nothingWaits();
  /* extension#31: beside the real notification the save has its line on the options page; "Got it" takes the line
     and the mark away, so the cases after this one start with neither */
  const row = options.locator('#not-saved-list li');
  await until('the line of the save that was given up', async () => (await row.count()) === 1);
  assert.equal(await row.locator('a').getAttribute('href'), pageUrl);
  await row.locator('button').click();
  await until('the line and the mark to be gone', async () => (await row.count()) === 0 && (await inWorker(() => chrome.action.getBadgeText({}))) === '');
  await clearNotifications();
  await page.close();
});

test('E3 where a page cannot be scripted: a badge on the button and a system notification', T, async () => {
  /* a host the build may not touch, as the web store is for a packaged build */
  const page = await open(`${site.closedUrl}/closed`);
  const pageUrl = `${site.closedUrl}/closed`;
  const tabId = await tabIdOf(page);
  await inWorker(() => new Promise((ok) => chrome.notifications.getAll((all) => Promise.all(Object.keys(all).map((n) => chrome.notifications.clear(n))).then(ok))));
  await press(page, 'toolbar', { url: pageUrl, title: 'Closed page' });
  await until('the item', async () => (await itemsWith((i) => i.url === pageUrl)).length === 1);
  await until('the badge', async () => (await inWorker((t) => chrome.action.getBadgeText({ tabId: t }), tabId)) === '✓');
  assert.equal(await page.locator('#keepessence-toast').count(), 0);
  const notes = await until('the notification', async () => {
    const all = await inWorker(() => new Promise((ok) => chrome.notifications.getAll(ok)));
    return Object.keys(all).length ? all : null;
  });
  assert.equal(Object.keys(notes).length, 1);
  await page.close();

  /* the browser's own page: not saved, and it says why */
  const own = await context.newPage();
  await own.goto('chrome://version/');
  const ownTab = await tabIdOf(own);
  const before = (await backend.items()).length;
  await clearNotifications();
  await inWorker(NOTE);
  await press(own, 'toolbar', { url: 'chrome://version/' });
  await until('the badge', async () => (await inWorker((t) => chrome.action.getBadgeText({ tabId: t }), ownTab)) === '!');
  assert.equal((await backend.items()).length, before);
  /* extension#39: what the notification says is this extension's sentence for a page that cannot be saved, whole
     (the user-experience review's words), not "Not saved:" with a reason after it */
  const said = await until('what was handed to the notification', async () => {
    const noted = await inWorker(() => globalThis.keNoted ?? []);
    return noted.length ? noted : null;
  });
  assert.deepEqual(said, [CANNOT_BE_SAVED[lang]]);
  assert.equal(await word('not_web'), CANNOT_BE_SAVED[lang]);
  await clearNotifications();
  await own.close();
});

test('E4 no reading interface: a save-only device, no popup, and no code that reads', T, async () => {
  /* the device this browser is cannot read anything */
  const credential = await stored('credential');
  for (const path of ['/v1/items?state=today', '/v1/notes', '/v1/digests']) {
    const r = await backend.call('GET', path, { credential });
    assert.ok([403, 404].includes(r.status), `${path} → ${r.status}`);
    assert.equal(r.status === 200, false);
  }
  /* the packaged build: no popup, no page besides the options page, only the stated permissions */
  const manifest = JSON.parse(readFileSync(join(root, 'dist/manifest.json'), 'utf8'));
  assert.equal(manifest.action.default_popup, undefined);
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'alarms', 'contextMenus', 'notifications', 'scripting', 'storage']); // `alarms`: extension#30
  assert.deepEqual(manifest.host_permissions, ['https://keepessence.app/*']);
  assert.equal(manifest.content_scripts, undefined);
  /* the only paths in the code are the ones a saving client may use */
  const allowed = ['/v1/meta', '/v1/device-codes', '/v1/device-codes/', '/v1/devices/me', '/v1/items', '/v1/assets', '/v1/assets/'];
  for (const file of ['background.js', 'options.js']) {
    const js = readFileSync(join(root, 'dist', file), 'utf8');
    const paths = [...js.matchAll(/["'`](\/v1\/[a-z\/-]+)/g)].map((m) => m[1]);
    assert.ok(paths.length > 0);
    assert.deepEqual(paths.filter((p) => !allowed.includes(p)), [], file);
    assert.ok(!js.includes('keTest'), 'the test hooks are not in the packaged build');
  }
  /* the options page shows nothing that was saved. The one thing on it that comes from outside is the address of the
     core it is connected to, in the lines that state it; a link saved without a title is listed by the core under its
     host name, which on one machine is that same address. So those lines are taken out first, and nothing that was
     saved may be in what is left: not a title, not a text, not one line of a text. A page lays text out with its own
     line breaks and spaces, so both sides are compared with every run of white space as one space. */
  const plain = (s) => s.replace(/\s+/g, ' ').trim();
  const shown = await options.evaluate(() => {
    const address = [...document.querySelectorAll('#server-line, #connect-server-line, #grant-line')].map((el) => el.innerText.trim()).filter(Boolean);
    return { address, rest: address.reduce((text, line) => text.split(line).join('\n'), document.body.innerText) };
  });
  assert.ok(shown.address.length > 0 && shown.address.every((line) => line.includes(new URL(backend.url).host)), 'the lines taken out are the ones that state the address');
  const rest = plain(shown.rest);
  const saved = await backend.items();
  const TEXTS = ['body', 'clip_text']; // where a core keeps the text a client sent
  assert.ok(saved.some((item) => item.title) && saved.some((item) => TEXTS.some((f) => item[f])), 'something with a title and something with text was saved');
  for (const item of saved) {
    if (item.title) assert.ok(!rest.includes(plain(item.title)), 'a saved title is not on the options page');
    for (const f of TEXTS) {
      if (!item[f]) continue;
      assert.ok(!rest.includes(plain(item[f])), 'saved text is not on the options page');
      for (const line of item[f].split('\n').map(plain)) if (line.length >= 8) assert.ok(!rest.includes(line), 'no line of a saved text is on the options page');
    }
  }
});

test('E1 refused: it says so, and another code can be asked for', T, async () => {
  /* revoked from the devices page of a manage device, here by the device itself */
  const credential = await stored('credential');
  await options.locator('#disconnect').click();
  await until('the connect view', async () => (await view()) === 'connect' && /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code()));
  assert.equal(await stored('credential'), undefined);
  assert.equal((await backend.call('GET', '/v1/devices/me', { credential })).status, 401, 'disconnect revoked the device');

  const refused = await code();
  assert.ok([204, 200].includes((await backend.deny(refused)).status));
  await until('the refusal', async () => (await options.locator('#code-state').textContent()) === (await word('opt_code_denied')));
  assert.equal(await stored('credential'), undefined);
  await options.locator('#again').click();
  await until('another code', async () => ((await code()) !== refused && /^[A-Z0-9]{3,4}-[A-Z0-9]{3,4}$/.test(await code())) || null);
});

/* extension#39: what the options page says when this browser is not connected and a save waits. The words are the
   user-experience review's (the ticket), as they must come out on the page with one save waiting. */
const WAITS_TO_CONNECT = {
  zh: '有 $1 条还没存入，排着队。接入后自动存入，不用再点。'.replace('$1', '1'),
  en: '$1 queued, not saved yet. Once you connect, they’ll be saved automatically. No need to press again.'.replace('$1', '1'),
};

test('E3 not connected: the save waits, the sentence says so, the options page says it first thing, and it is saved once the browser is allowed', T, async () => {
  const page = await open(`${site.url}/unconnected`);
  const pageUrl = `${site.url}/unconnected`;
  /* before the press nothing waits, and the options page says nothing about waiting */
  assert.equal(await options.locator('#waiting-line').isVisible(), false);
  await press(page);
  await expectToast(page, await word('not_connected'));
  assert.equal((await stored('queue')).length, 1);
  assert.equal((await itemsWith((i) => i.url === pageUrl)).length, 0);

  await options.bringToFront();
  /* extension#39: the press opened this page, and the first thing in the card is that the save waits: under the
     card's title, above everything else in it, in the size and colour of the body, without scrolling */
  const waiting = options.locator('#waiting-line');
  await until('the sentence about the save that waits', async () => (await waiting.textContent()) === WAITS_TO_CONNECT[lang]);
  assert.equal(await word('opt_queued_connect', '1'), WAITS_TO_CONNECT[lang]);
  assert.ok(await waiting.isVisible());
  const box = (selector) => options.locator(selector).boundingBox();
  const [title, line, name] = [await box('#connection h2'), await box('#waiting-line'), await box('#view-connect label')];
  assert.ok(title.y + title.height <= line.y && line.y + line.height <= name.y, 'under the title of the card, above the rest of it');
  const [innerHeight, scrollY] = await options.evaluate(() => [window.innerHeight, window.scrollY]);
  assert.ok(scrollY === 0 && line.y + line.height <= innerHeight, `it is on the screen without scrolling (${Math.round(line.y + line.height)} of ${innerHeight})`);
  const look = (selector) => options.locator(selector).evaluate((el) => [getComputedStyle(el).fontSize, getComputedStyle(el).color]);
  assert.deepEqual(await look('#waiting-line'), await look('body'), 'the size and the colour of the body, not of a small grey line');
  assert.notDeepEqual(await look('#waiting-line'), await look('#connect-server-line'));
  /* the small grey line at the bottom of this view is gone; the one of a connected browser is not shown here */
  assert.equal(await options.locator('#connect-queued-line').count(), 0);
  assert.equal(await options.locator('#queued-line').isVisible(), false);

  assert.equal((await backend.approve(await code())).status, 200);
  await until('the connected view', async () => (await view()) === 'connected');
  await until('the waiting save to arrive', async () => (await itemsWith((i) => i.url === pageUrl)).length === 1);
  await until('the queue to empty', async () => ((await stored('queue')) ?? []).length === 0);
  /* connected, and nothing waits: the sentence is gone */
  await until('the sentence to go', async () => !(await waiting.isVisible()));
  assert.equal(await waiting.textContent(), '');
  await page.close();
});
