import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressProblem, deviceName, imageAsLink, isWeb, menuTarget, nameOf, pageProblem, pageRequest, selectionOf, serverOrigin } from '../../src/lib/items.ts';
import { scaled } from '../../src/lib/image.ts';

/* SaveRequest in the contract, additionalProperties: false */
const ALLOWED = ['kind', 'url', 'title', 'text', 'asset_id', 'entry'];
const onlyAllowed = (r: object) => assert.deepEqual(Object.keys(r).filter((k) => !ALLOWED.includes(k)), []);
const tab = { url: 'https://blog.example.dev/idempotent-cron', title: '  把定时任务做成幂等的七种写法 ' };

test('the toolbar saves the page: address, title, and the selection when there is one', () => {
  assert.deepEqual(pageRequest(tab, '', 'toolbar'), { kind: 'link', url: tab.url, title: '把定时任务做成幂等的七种写法', entry: 'toolbar' });
  assert.deepEqual(pageRequest(tab, ' 第二种是租约 \n', 'shortcut'), { kind: 'link', url: tab.url, title: '把定时任务做成幂等的七种写法', text: '第二种是租约', entry: 'shortcut' });
});

test("the browser's own pages are not web pages", () => {
  assert.equal(pageRequest({ url: 'chrome://extensions/', title: 'Extensions' }, '', 'toolbar'), null);
  assert.equal(pageRequest({}, '', 'toolbar'), null);
  assert.deepEqual(menuTarget({ menuItemId: 'save-page', pageUrl: 'chrome://settings/' }, { url: 'chrome://settings/' }), { what: 'none', why: 'not_web' });
});

test('the menu saves the thing that was pointed at', () => {
  const page = menuTarget({ menuItemId: 'save-page', pageUrl: tab.url }, tab);
  assert.deepEqual(page, { what: 'request', request: { kind: 'link', url: tab.url, title: '把定时任务做成幂等的七种写法', entry: 'context-menu' } });

  const selection = menuTarget({ menuItemId: 'save-selection', selectionText: 'flattened by the menu' }, tab, 'with\nline breaks');
  assert.deepEqual(selection, { what: 'request', request: { kind: 'text', text: 'with\nline breaks', url: tab.url, title: '把定时任务做成幂等的七种写法', entry: 'context-menu' } });
  const fallback = menuTarget({ menuItemId: 'save-selection', selectionText: 'flattened by the menu' }, tab, '');
  assert.equal(fallback.what === 'request' && fallback.request.text, 'flattened by the menu');
  assert.deepEqual(menuTarget({ menuItemId: 'save-selection' }, tab, ' '), { what: 'none', why: 'nothing' });

  const link = menuTarget({ menuItemId: 'save-link', linkUrl: 'https://example.com/outbox' }, tab);
  assert.deepEqual(link, { what: 'request', request: { kind: 'link', url: 'https://example.com/outbox', entry: 'context-menu' } });
  assert.deepEqual(menuTarget({ menuItemId: 'save-link', linkUrl: 'javascript:void(0)' }, tab), { what: 'none', why: 'link_not_web' });

  const image = menuTarget({ menuItemId: 'save-image', srcUrl: 'https://cdn.example.com/a.png' }, tab);
  assert.deepEqual(image, { what: 'image', srcUrl: 'https://cdn.example.com/a.png', request: { kind: 'image', url: tab.url, title: '把定时任务做成幂等的七种写法', entry: 'context-menu' } });
});

test('no request carries tags or triage information (rule B7)', () => {
  onlyAllowed(pageRequest(tab, 'x', 'toolbar')!);
  for (const id of ['save-page', 'save-selection', 'save-link', 'save-image']) {
    const target = menuTarget({ menuItemId: id, pageUrl: tab.url, linkUrl: 'https://example.com/', srcUrl: 'https://example.com/a.png', selectionText: 'x' }, tab, 'x');
    assert.notEqual(target.what, 'none');
    if (target.what !== 'none') onlyAllowed(target.request);
  }
  onlyAllowed(imageAsLink('https://cdn.example.com/a.png', 'context-menu')!);
});

test('an image that cannot be read is saved by its address, when it has one', () => {
  assert.deepEqual(imageAsLink('https://cdn.example.com/a.png', 'context-menu'), { kind: 'link', url: 'https://cdn.example.com/a.png', entry: 'context-menu' });
  assert.equal(imageAsLink('blob:https://example.com/1234', 'context-menu'), null);
});

test('titles and addresses stay within the contract', () => {
  assert.equal(pageRequest({ url: tab.url, title: 'x'.repeat(400) }, '', 'toolbar')!.title!.length, 300);
  assert.equal(pageRequest({ url: 'https://example.com/' + 'a'.repeat(2000) }, '', 'toolbar'), null);
});

test('the device names itself', () => {
  assert.equal(deviceName([{ brand: 'Chromium' }, { brand: 'Google Chrome' }], false, 'mac'), 'Chrome on Mac');
  assert.equal(deviceName([{ brand: 'Chromium' }, { brand: 'Microsoft Edge' }], false, 'win'), 'Edge on Windows');
  assert.equal(deviceName([{ brand: 'Chromium' }], true, 'linux'), 'Brave on Linux');
  assert.equal(deviceName(undefined, false, 'cros'), 'Chromium on ChromeOS');
});

test('the address a self-hoster types', () => {
  assert.equal(serverOrigin('https://keep.example.org/some/path'), 'https://keep.example.org');
  assert.equal(serverOrigin('keep.example.org'), 'https://keep.example.org');
  assert.equal(serverOrigin(' http://127.0.0.1:8794/ '), 'http://127.0.0.1:8794');
  assert.equal(serverOrigin('ftp://example.org'), null);
  assert.equal(serverOrigin(''), null);
});

test('the long edge is brought down to the limit, never up', () => {
  assert.deepEqual(scaled(2000, 1000, 1600), { width: 1600, height: 800 });
  assert.deepEqual(scaled(900, 3600, 1600), { width: 400, height: 1600 });
  assert.deepEqual(scaled(800, 600, 1600), { width: 800, height: 600 });
});

/* extension#39: on a page that was saved before, the selection that came with the press is saved by itself. */
test('the selection of a page is saved by itself as the right-click menu saves it, with what was pressed as its entry (extension#39)', () => {
  const page = pageRequest(tab, ' 第二种是租约 \n', 'toolbar');
  assert.ok(page);
  const selection = selectionOf(page);
  assert.deepEqual(selection, { kind: 'text', text: '第二种是租约', url: tab.url, title: '把定时任务做成幂等的七种写法', entry: 'toolbar' });
  onlyAllowed(selection ?? {});
  // the request of the menu's "save the selected text" on the same page, apart from what was pressed
  const menu = menuTarget({ menuItemId: 'save-selection' }, tab, ' 第二种是租约 \n');
  assert.deepEqual(menu, { what: 'request', request: { ...selection, entry: 'context-menu' } });
  assert.equal(selectionOf(pageRequest(tab, ' 第二种是租约 \n', 'shortcut') ?? { kind: 'link' })?.entry, 'shortcut');
});

test('there is nothing to save by itself without a selection, or when what was sent is not a page (extension#39)', () => {
  const page = pageRequest(tab, '  ', 'toolbar');
  assert.ok(page);
  assert.equal(selectionOf(page), null);
  assert.equal(selectionOf({ kind: 'link', url: 'https://blog.example.dev/outbox', entry: 'context-menu' }), null);
  // a selection that was saved by itself is not saved once more
  assert.equal(selectionOf({ kind: 'text', text: '第二种是租约', url: tab.url }), null);
  assert.equal(selectionOf({ kind: 'image', url: tab.url, asset_id: 'asset_made_up' }), null);
});

/* extension#39: which addresses get "this page can't be saved". Only http and https are saved, so it is said on the
   browser's own pages, on an extension's page, and on a file on this computer too: that is why the sentence names
   the file. The web store is an https page: it is not refused here (it is saved as a link, and what is said goes to
   the mark on the button and a notification, because that page cannot be scripted). */
test('what cannot be saved: every address that is not http or https, a file on this computer among them (extension#39)', () => {
  for (const url of ['chrome://newtab/', 'chrome://settings/', 'chrome://extensions/', 'edge://settings/', 'brave://settings/', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html', 'file:///Users/someone/notes.html', 'about:blank', 'view-source:https://blog.example.dev/', 'data:text/html,made-up', undefined, '']) {
    assert.equal(isWeb(url), false, String(url));
    assert.equal(pageRequest({ url, title: 'A made-up title' }, '', 'toolbar'), null, String(url));
  }
  for (const url of ['https://blog.example.dev/idempotent-cron', 'http://blog.example.dev/', 'HTTPS://BLOG.EXAMPLE.DEV/', 'https://chromewebstore.google.com/detail/made-up']) assert.equal(isWeb(url), true, url);
  // the same answer for a web address longer than the contract takes (2000 characters): it is not saved either
  assert.equal(isWeb(`https://blog.example.dev/${'a'.repeat(2000)}`), false);
  assert.equal(isWeb(`https://blog.example.dev/${'a'.repeat(1900)}`), true);
});

/* extension#39: a save that was given up is named in the sentence that says so. */
test('a save is named by the title of its page, cut at 30 characters with "…"; a selection and a picture by the title of their page too (extension#39)', () => {
  assert.equal(nameOf({ kind: 'link', url: tab.url, title: '把定时任务做成幂等的七种写法' }), '把定时任务做成幂等的七种写法');
  const thirty = '把定时任务做成幂等的七种写法，以及它们各自在什么时候会出错呢';
  assert.equal([...thirty].length, 30);
  assert.equal(nameOf({ kind: 'link', url: tab.url, title: thirty }), thirty, 'exactly 30: not cut');
  assert.equal(nameOf({ kind: 'link', url: tab.url, title: `${thirty}。` }), `${thirty}…`, '31: the first 30 and the sign that it goes on');
  const long = 'Seven ways to make a scheduled job idempotent, and when each of them fails';
  assert.equal(nameOf({ kind: 'link', url: tab.url, title: long }), 'Seven ways to make a scheduled…');
  assert.equal([...nameOf({ kind: 'link', url: tab.url, title: long })].length <= 31, true);
  // whole characters: a sign made of two code units is counted once and not cut in half
  const signs = '🙂'.repeat(31);
  assert.equal(nameOf({ kind: 'link', url: tab.url, title: signs }), `${'🙂'.repeat(30)}…`);
  // what the menu sends for a selection and for a picture carries the title of the page they are on
  const selection = menuTarget({ menuItemId: 'save-selection' }, tab, '第二种是租约');
  const picture = menuTarget({ menuItemId: 'save-image', srcUrl: 'https://img.example.dev/a.png' }, tab);
  assert.equal(selection.what === 'request' && nameOf(selection.request), '把定时任务做成幂等的七种写法');
  assert.equal(picture.what === 'image' && nameOf(picture.request), '把定时任务做成幂等的七种写法');
});

test('a save without a title is named by the host of its address; with neither, by nothing (extension#39)', () => {
  assert.equal(nameOf({ kind: 'link', url: 'https://example.com/a/made-up/path?x=1' }), 'example.com');
  assert.equal(nameOf({ kind: 'link', url: 'https://blog.example.dev:8443/outbox', title: '   ' }), 'blog.example.dev');
  // "save link" sends the link's address and no title: it is named by the link's host
  const link = menuTarget({ menuItemId: 'save-link', linkUrl: 'https://docs.example.org/outbox' }, tab);
  assert.equal(link.what === 'request' && nameOf(link.request), 'docs.example.org');
  assert.equal(nameOf({ kind: 'text', text: 'made-up words' }), '');
  assert.equal(nameOf({ kind: 'text', text: 'made-up words', url: 'not an address' }), '');
});

/* extension#50: where a long title is cut may fall right after a space. */
test('a title that is cut right after a space is named without that space in front of "…" (extension#50)', () => {
  const title = 'Seven ways to make a schedule idempotent, and when each of them fails';
  assert.equal([...title].slice(0, 30).join(''), 'Seven ways to make a schedule ', 'the first 30 characters end with a space');
  assert.equal(nameOf({ kind: 'link', url: tab.url, title }), 'Seven ways to make a schedule…');
});

/* extension#44: what cannot be saved says its own reason. An address is not a web address, or it is one and is longer
   than the contract takes (2000 characters); a page and a link each have their sentence for it. */
test('why an address cannot be saved: not a web address, or a web address that is too long (extension#44)', () => {
  const long = `https://blog.example.dev/${'a'.repeat(2000)}`;
  const atTheLimit = `https://blog.example.dev/${'a'.repeat(2000 - 'https://blog.example.dev/'.length)}`;
  assert.equal(atTheLimit.length, 2000);
  assert.equal(addressProblem(atTheLimit), null, '2000 characters: it can be saved');
  assert.equal(addressProblem(`${atTheLimit}a`), 'too_long', '2001: too long');
  assert.equal(addressProblem(long), 'too_long');
  for (const url of [undefined, '', 'chrome://settings/', 'file:///Users/someone/made-up.html', 'mailto:hello@example.com', 'javascript:void(0)', `chrome://settings/${'a'.repeat(2000)}`]) {
    assert.equal(addressProblem(url), 'not_web', String(url).slice(0, 40));
  }
  // a page: its own two answers
  assert.equal(pageProblem('https://example.com/'), null);
  assert.equal(pageProblem('chrome://newtab/'), 'not_web');
  assert.equal(pageProblem(undefined), 'not_web');
  assert.equal(pageProblem(long), 'page_too_long');
  assert.equal(isWeb(long), false, 'and it is not sent');
});

test('the menu on what cannot be saved says which of the four it is (extension#44)', () => {
  const long = `https://blog.example.dev/${'a'.repeat(2000)}`;
  // the page: its web address is too long (known from the tab, or only from the menu when the tab's is hidden)
  assert.deepEqual(menuTarget({ menuItemId: 'save-page', pageUrl: long }, { url: long }), { what: 'none', why: 'page_too_long' });
  assert.deepEqual(menuTarget({ menuItemId: 'save-page', pageUrl: long }, {}), { what: 'none', why: 'page_too_long' });
  assert.deepEqual(menuTarget({ menuItemId: 'save-page', pageUrl: 'file:///Users/someone/made-up.html' }, { url: 'file:///Users/someone/made-up.html' }), { what: 'none', why: 'not_web' });
  // a link: not a web address, or a web address that is too long
  for (const linkUrl of ['mailto:hello@example.com', 'javascript:void(0)', 'tel:+10000000000', 'file:///Users/someone/made-up.html']) {
    assert.deepEqual(menuTarget({ menuItemId: 'save-link', linkUrl }, tab), { what: 'none', why: 'link_not_web' }, linkUrl);
  }
  assert.deepEqual(menuTarget({ menuItemId: 'save-link' }, tab), { what: 'none', why: 'link_not_web' });
  assert.deepEqual(menuTarget({ menuItemId: 'save-link', linkUrl: long }, tab), { what: 'none', why: 'link_too_long' });
  // a link on a page that cannot be saved itself is saved as ever: the link is what was pointed at
  assert.deepEqual(menuTarget({ menuItemId: 'save-link', linkUrl: 'https://example.com/outbox' }, { url: long }), { what: 'request', request: { kind: 'link', url: 'https://example.com/outbox', entry: 'context-menu' } });
});
