/* extension#31. A queued save that ended without being saved keeps a line on the options page until "Got it" is
   pressed on it, and the button keeps the mark "!" as long as a line is left. Here: what is kept of such a save,
   which saves leave a line, what a line shows, the words (the user-experience review's, word for word), and the
   places in the code that hold the rule together. The page and the mark themselves are in
   tests/e2e/not-saved-lines.test.mjs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { keptAt, leavesLine, lineOf, lineShows, NOT_SAVED_MAX, NOT_SAVED_MS, withLine, withoutLine } from '../../src/lib/notsaved.ts';
import { QUEUE_MAX_ITEMS, type Ended } from '../../src/lib/queue.ts';
import type { NotSaved, PendingSave, SaveRequest } from '../../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
const save = (key: string, request: SaveRequest): PendingSave => ({ key, request, at: NOW - 600_000 });
/* the two ways a queued save ends without being saved (lib/queue.ts, `Ended`) */
const givenUp = (entry: PendingSave): Ended => ({ entry, gaveUp: true });
const refused = (entry: PendingSave): Ended => ({ entry, reason: 'A made-up reason.' });

test('a queued save that ended without being saved leaves a line, whichever way it ended: the title and the address of its page, its key and when; nothing of what was to be saved (extension#31)', () => {
  const page: SaveRequest = { kind: 'link', url: 'https://made-up.invalid/a-page', title: '  A made-up page  ', text: 'the selected words, which are not kept', entry: 'toolbar' };
  const entry: PendingSave = { ...save('key-1', page), image: { base64: 'AAAA', sha256: 'x', bytes: 3, content_type: 'image/webp' }, busy: { times: 5, until: 0 }, reached: true };
  for (const [what, ended] of [['given up at the sixth 409', givenUp(entry)], ['refused by the core when it was sent again', refused(entry)]] as const) {
    assert.equal(leavesLine(ended), true, what);
    assert.deepEqual(lineOf(ended, NOW), { key: 'key-1', title: 'A made-up page', url: 'https://made-up.invalid/a-page', at: NOW }, what);
    assert.deepEqual(Object.keys(lineOf(ended, NOW) ?? {}).sort(), ['at', 'key', 'title', 'url'], `${what}: no text, no picture, nothing else`);
  }
});

test('a line without a title has the address; without a web address only the title; a save with neither keeps a line too, of its key and when it ended and nothing else (extension#31; the save with neither: extension#69, before it left no line)', () => {
  /* a link saved from the right-click menu never has a title */
  assert.deepEqual(lineOf(givenUp(save('link', { kind: 'link', url: 'https://made-up.invalid/linked', entry: 'context-menu' })), NOW), { key: 'link', url: 'https://made-up.invalid/linked', at: NOW });
  assert.deepEqual(lineOf(refused(save('blank', { kind: 'link', url: 'http://made-up.invalid/untitled', title: '   ' })), NOW), { key: 'blank', url: 'http://made-up.invalid/untitled', at: NOW });
  /* a selection taken from a page that is not a web page: the request has the page's title and no address */
  assert.deepEqual(lineOf(givenUp(save('file', { kind: 'text', text: 'made-up words', title: 'A made-up file' })), NOW), { key: 'file', title: 'A made-up file', at: NOW });
  /* an address that is not a web address is not kept: only what "go back to that page" can open */
  for (const url of ['file:///made-up/notes.txt', 'javascript:alert(1)', 'chrome://version/', 'data:text/html,x', 'made-up.invalid/no-scheme']) {
    assert.deepEqual(lineOf(givenUp(save('odd', { kind: 'text', text: 'made-up words', title: 'A made-up title', url })), NOW), { key: 'odd', title: 'A made-up title', at: NOW }, url);
  }
  /* neither (extension#69): a line all the same. There is nothing of the save to keep but its key and when it
     ended, and nothing else is kept: no `title` and no `url`, not even as keys that hold nothing. Before, each of
     these three was null: no line. */
  for (const [what, ended] of [
    ['a selection without a title or an address, given up', givenUp(save('none', { kind: 'text', text: 'made-up words' }))],
    ['a picture without a title or an address, refused', refused(save('none', { kind: 'image', asset_id: 'as_made_up' }))],
    ['a title of blanks and an address that is not a web address, refused', refused(save('none', { kind: 'text', text: 'made-up words', url: 'file:///made-up/notes.txt', title: ' ' }))],
  ] as const) {
    const kept = lineOf(ended, NOW);
    assert.deepEqual(kept, { key: 'none', at: NOW }, what);
    assert.deepEqual(Object.keys(kept ?? {}).sort(), ['at', 'key'], `${what}: its key and when it ended, nothing else`);
    assert.ok(kept !== null && !('title' in kept) && !('url' in kept), `${what}: no title and no address, not even as keys`);
  }
});

const line = (key: string, more: Partial<NotSaved> = {}): NotSaved => ({ key, title: `Made-up ${key}`, url: `https://made-up.invalid/${key}`, at: NOW, ...more });

test('the lines stay in the order the saves ended, one for each save, and a hundred at the most: then the oldest go (extension#31)', () => {
  let lines: NotSaved[] = [];
  for (const key of ['a', 'b', 'c']) lines = withLine(lines, line(key));
  assert.deepEqual(lines.map((l) => l.key), ['a', 'b', 'c'], 'a new one comes last: none of the others moves');
  const again = withLine(lines, line('b', { title: 'Another title', at: NOW + 1 }));
  assert.equal(again, lines, 'the same key twice is one line, and the list is the same list');
  assert.equal(NOT_SAVED_MAX, 100);
  assert.equal(NOT_SAVED_MAX, QUEUE_MAX_ITEMS, 'as many as the queue holds');
  let many: NotSaved[] = [];
  for (let i = 0; i < NOT_SAVED_MAX + 2; i++) many = withLine(many, line(`k${i}`));
  assert.equal(many.length, NOT_SAVED_MAX);
  assert.deepEqual([many[0]?.key, many.at(-1)?.key], ['k2', `k${NOT_SAVED_MAX + 1}`], 'the two oldest went, the newest is last');
});

/* Asked for on extension#73 (its comment 8094467643; from the look at extension PR #77 after it was merged, comment
   8094438393 there). A line with neither a title nor an address counts toward the hundred as every other line
   does. No case held that: with `withLine` leaving such lines out of the count, nothing was red. */
test('a line with neither a title nor an address counts toward the hundred lines as every other line does: of 102 such lines 100 are left, and the two oldest are gone (the limit: extension#31; such a line: extension#69)', () => {
  let many: NotSaved[] = [];
  for (let i = 0; i < NOT_SAVED_MAX + 2; i++) many = withLine(many, { key: `n${i}`, at: NOW + i });
  assert.equal(many.length, NOT_SAVED_MAX);
  assert.deepEqual(many.map((l) => l.key), Array.from({ length: NOT_SAVED_MAX }, (_, i) => `n${i + 2}`), 'the two oldest went, the others are in their order, the newest is last');
  assert.ok(many.every((l) => !('title' in l) && !('url' in l)), 'each of them a line with neither');
});

test('"Got it" takes one line away, the one of its key, and leaves the others where they were (extension#31)', () => {
  const lines = [line('a'), line('b'), line('c')];
  assert.deepEqual(withoutLine(lines, 'b').map((l) => l.key), ['a', 'c']);
  assert.equal(withoutLine(lines, 'not-there'), lines, 'a key that has no line changes nothing: the list is the same list');
  assert.deepEqual(withoutLine(withoutLine(withoutLine(lines, 'a'), 'c'), 'b'), []);
  assert.deepEqual(lines.map((l) => l.key), ['a', 'b', 'c'], 'the list handed in is not changed');
});

test('what a line shows: the title, as a link to the page; when there is no title the address, since extension#73 up to its "?" (before: the whole address); a title without an address is not a link (extension#31)', () => {
  assert.deepEqual(lineShows(line('a')), { text: 'Made-up a', href: 'https://made-up.invalid/a' });
  /* extension#73: a line without a title shows its address up to the "?"; its link goes to the whole address, as
     before. Before, the line showed the whole address. */
  assert.deepEqual(lineShows({ key: 'b', url: 'https://made-up.invalid/b?x=1#y', at: NOW }), { text: 'https://made-up.invalid/b', href: 'https://made-up.invalid/b?x=1#y' }, 'the address up to its "?", not only its host; the link goes to the whole address');
  assert.deepEqual(lineShows({ key: 'c', title: 'A made-up file', at: NOW }), { text: 'A made-up file', href: null });
  /* whatever is stored: only a web address is ever made a link */
  for (const url of ['javascript:alert(1)', 'file:///made-up', 'chrome://settings/', 'data:text/html,x']) assert.deepEqual(lineShows({ key: 'd', title: 'A made-up title', url, at: NOW }), { text: 'A made-up title', href: null }, url);
  /* a long title is shown whole here (the page cuts it where it does not fit); it is not the 30 characters of a notification */
  const long = '编'.repeat(120);
  assert.equal(lineShows({ key: 'e', title: long, url: 'https://made-up.invalid/e', at: NOW }).text, long);
});

/* The words. The user-experience review's, as settled on extension#31 in comment 7877061454: the head line in
   Chinese and in English ("{n}" there is "$1" here, where the number goes) and the word on the button. The English
   line for a queue that is sent by itself: extension#13 comment 7865428585 (quoted on extension#31 in comment
   7865431940). They were put here by program from those comments, not typed. */
const NOT_SAVED_WORDS: Record<string, { zh_CN: string; en: string }> = {
  opt_not_saved: { zh_CN: '有 $1 条没存进去：', en: '$1 not saved:' },
  opt_not_saved_seen: { zh_CN: '知道了', en: 'Got it' },
};
const QUEUED_BY_ITSELF = { zh_CN: '有 $1 条排着队，会自动存入。', en: '$1 queued, to be saved automatically.' };

test('the head of the lines and the word on their button are in both locale files word for word; the English line for a queue that is sent by itself has its new wording, the Chinese one is what it was (extension#31)', () => {
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, words] of Object.entries(NOT_SAVED_WORDS)) assert.equal(messages[key]?.message, words[locale], `${locale} ${key}`);
    assert.equal((messages.opt_not_saved?.message ?? '').split('$1').length, 2, `${locale}: the number goes in once`);
    assert.ok(!(messages.opt_not_saved_seen?.message ?? '').includes('$'), `${locale}: the button's word takes nothing`);
    assert.equal(messages.opt_queued_busy?.message, QUEUED_BY_ITSELF[locale], `${locale} opt_queued_busy`);
  }
  const zh = JSON.parse(read('_locales/zh_CN/messages.json')) as Record<string, { message?: string }>;
  const en = JSON.parse(read('_locales/en/messages.json')) as Record<string, { message?: string }>;
  /* the head ends with a colon, the full-width one in Chinese; the lines follow it */
  assert.ok(zh.opt_not_saved?.message?.endsWith('\uFF1A') && en.opt_not_saved?.message?.endsWith(':') && !en.opt_not_saved.message.endsWith('\uFF1A'));
  /* the English line: one queued item is not "they" any more, and the sentence reads the same with 1 and with several */
  assert.ok(!/\bthey\b/i.test(en.opt_queued_busy?.message ?? '') && !(en.opt_queued_busy?.message ?? '').includes(';'), en.opt_queued_busy?.message ?? '');
  assert.equal((en.opt_queued_busy?.message ?? '').split('$1').join('1'), '1 queued, to be saved automatically.');
  assert.equal((en.opt_queued_busy?.message ?? '').split('$1').join('3'), '3 queued, to be saved automatically.');
});

test('the options page: the lines stand in a card of their own above the connection, the head counts them, each line has the button with its word, and a link opens in a new tab (extension#31)', () => {
  const html = read('options.html');
  /* extension#71: the sentence that counts the lines is the card's heading (it was a paragraph), and a small line
     stands between it and the list; the list is named by the heading as it was by the paragraph */
  const block = '  <section class="card" id="not-saved" hidden>\n    <h2 id="not-saved-line"></h2>\n    <p id="not-saved-next" class="hint"></p>\n    <ul id="not-saved-list" aria-labelledby="not-saved-line"></ul>\n  </section>\n';
  assert.ok(html.includes(block), 'the card, hidden until there is a line, with nothing written in the document');
  assert.ok(html.indexOf(block) < html.indexOf('<section class="card" id="connection"'), 'above the connection: it is there whatever the connection is');
  assert.ok(html.indexOf(block) > html.indexOf('id="images"'), 'under what the page says first');
  assert.ok(!html.includes('opt_not_saved'), 'the document names neither entry: the script writes them');
  const options = read('options.ts');
  assert.ok(options.includes("$('not-saved').hidden = lines.length === 0;"), 'no line, no card');
  assert.ok(options.includes("$('not-saved-line').textContent = lines.length ? t('opt_not_saved', String(lines.length)) : '';"), 'the head says how many lines there are');
  assert.ok(options.includes("seen.textContent = t('opt_not_saved_seen');"));
  assert.equal(options.split("'opt_not_saved'").length - 1, 1, 'the head is written in one place');
  assert.equal(options.split("'opt_not_saved_seen'").length - 1, 1, 'the word on the button too');
  assert.ok(options.includes("link.target = '_blank';") && options.includes("link.rel = 'noopener noreferrer';"), 'a new tab, which knows nothing of this page');
  /* the page asks the worker to take a line away, and follows what is stored */
  assert.ok(options.includes("chrome.runtime.sendMessage({ type: 'ke-seen', key: line.key })"));
  assert.ok(!/write\(\{[^}]*notSaved/.test(options), 'the page never writes the lines itself');
  /* extension#80: when the lines alone changed, the page follows them with the lines alone (`look`). Before, with all
     that it does when it is opened: the names were one condition, `|| 'notSaved' in changes)) void init();`
     extension#83: the queue is no longer among the names that call `init` (before: `|| 'queue' in changes ||`), and
     the lines are asked about in a block beside the queue (before: `else if ('notSaved' in changes) look(`) */
  assert.ok(options.includes("\n  if ('credential' in changes || 'device' in changes || 'server' in changes) void init();\n  else {\n    if ('notSaved' in changes) look((changes.notSaved.newValue as NotSaved[] | undefined) ?? []);\n"), 'the page follows the stored lines: when the connection and the address did not change, with the lines alone (extension#80, extension#83)');
  assert.ok(options.includes("const stored = await read('credential', 'device', 'deviceName', 'queue', 'notSaved');"));
  /* no words of the page's own about a line and no label; a button is described by its own line's text, and the
     list is named by its head. extension#71: there is now one thing to hover, the browser's own tooltip of a line
     that is cut, and it says that line's own text (held in the cases of extension#71 below); before, there was
     nothing to hover. The small line under the head is about what to do with the lines, in the catalogue's words. */
  const shown = options.slice(options.indexOf('function notSaved('), options.indexOf('/* ---------------------------------------------------------------- the address */'));
  assert.ok(shown.length > 200 && !/\.title\s*=|aria-label\b(?!ledby)|placeholder/.test(shown) && !/\bt\('(?!opt_not_saved'|opt_not_saved_seen'|opt_not_saved_untitled'|opt_not_saved_next'|opt_not_saved_next_nolink')/.test(shown), 'nothing is said about a line but its own text, the head, the word on the button, the words of a line that has no text of its own (extension#69), and the small line under the head, in one of its two wordings (extension#71)');
  assert.ok(shown.includes("seen.setAttribute('aria-describedby', name.id);"), 'a button is described by its own line');
  assert.ok(!/aria-label=|\btitle=/.test(html.slice(html.indexOf(block), html.indexOf(block) + block.length)), 'the card has no label of its own in the document');
});

test('the lines outlive a disconnect and a new connection, as the queue does, and go with the queue when the address is changed (extension#31)', () => {
  const options = read('options.ts');
  const background = read('background.ts');
  /* the one place that drops them: where the queue is dropped */
  assert.ok(options.includes("await remove('credential', 'device', 'meta', 'queue', 'notSaved');"), 'with the queue, when the address is changed');
  /* extension#80: four places, before it three. The page shown again reads the lines by themselves (before, it read
     them with all the rest, in the one read of `init`). */
  assert.equal(options.split("'notSaved'").length - 1, 4, 'read when the page is opened (with the rest), read by itself when the page is shown again (extension#80), dropped with the queue, followed: named nowhere else in the page');
  /* every place that ends a connection leaves them, as it leaves the queue */
  const ends = [...options.matchAll(/remove\(([^)]*)\)/g), ...background.matchAll(/remove\(([^)]*)\)/g)].map((m) => m[1] ?? '');
  assert.deepEqual(ends.filter((keys) => keys.includes('credential')).sort(), ["'credential', 'device'", "'credential', 'device'", "'credential', 'device'", "'credential', 'device'", "'credential', 'device', 'meta', 'queue', 'notSaved'"]);
  assert.ok(!ends.some((keys) => keys.includes('notSaved') && !keys.includes("'queue'")), 'never dropped without the queue');
});

test('the mark: "!" for the whole button while a line is left, put back when the lines change and when the worker wakes; a tab\'s own mark is taken away after its time, not set to empty; a save\'s line is written before it is said (extension#31)', () => {
  const background = read('background.ts');
  assert.ok(background.includes("await chrome.action.setBadgeText({ text: notSaved.length ? BADGE.failed : '' });"), 'the mark that stays');
  assert.ok(background.includes("const BADGE: Record<Tone, string> = { saved: '✓', duplicate: '✓', queued: '…', failed: '!', ask: '?' };"), 'and it is the "!" of a save that was not saved');
  assert.ok(background.includes("chrome.storage.onChanged.addListener((changes, area) => {\n  if (area === 'local' && 'notSaved' in changes) void standing();\n});\nvoid standing();\n"), 'it follows the stored lines, and is put back when the worker starts');
  /* a mark that says one sentence: five seconds, as before; then a tab's own is taken away and the whole button's is the one that stays */
  assert.ok(background.includes('const MARK_MS = 5000;'));
  assert.ok(background.includes('setTimeout(() => void (tabId != null ? chrome.action.setBadgeText({ tabId }).catch(() => {}) : standing()), MARK_MS);'));
  assert.ok(!background.includes("setBadgeText({ text: '', ...on })"), 'a tab is not given an empty mark of its own any more: that would hide the "!" of the whole button on it');
  /* a queued save that ended: the line first, then what is said */
  const ended = background.slice(background.indexOf('const ended = async'), background.indexOf('/** Sends what is waiting, silently.'));
  assert.ok(ended.indexOf('if (line) await withLines((kept) => withLine(kept, line)).catch(() => {});') > 0 && ended.indexOf('await withLines(') < ended.indexOf('return x.gaveUp ? gaveUp(undefined, x.entry)'), ended);
  /* the worker is the only one that writes the lines, one change at a time */
  assert.equal(background.split('write({ notSaved').length - 1, 1);
  assert.ok(background.includes("else if (m?.type === 'ke-seen' && typeof m.key === 'string') {"));
});

test('no new permission for the lines: the manifest asks for what it asked for before, and for `alarms` since extension#30, which is for the saves that wait to be sent (extension#31)', () => {
  const manifest = JSON.parse(read('manifest.json')) as Record<string, unknown>;
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'contextMenus', 'storage', 'notifications', 'alarms']);
  assert.deepEqual(manifest.host_permissions, ['https://keepessence.app/*']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://*/*']);
  assert.equal(manifest.optional_permissions, undefined);
});

test('README.md says what a "!" that stays on the button means and where to look, in the settled words, right after the line about the mark that leaves (extension#31)', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  /* the user-experience review's sentence (extension#31 comment 8086175669), put here by program from that comment */
  const stays = '按钮上一直留着「!」：有内容没存进去。打开扩展的选项页，最上面列着是哪几条。';
  assert.ok(text.includes(`几秒后消失；系统允许通知的话，还会发一条通知说原因。\n- ${stays}\n- 中文和英文，跟随浏览器的语言。\n`), 'as a line of its own, after the line about the mark on pages that cannot be scripted');
  assert.equal(text.split(stays).length - 1, 1, 'said once');
  /* the English sentence of that answer is for a page that has an English sentence about the mark; this README has none */
  assert.ok(!/stays on the button/.test(text));
});

test('README.md says what the extension keeps in the browser: the `storage` row of the table, whole, now with the title and the address of the saves that were not saved (extension#31); the half-sentence in brackets says that they are kept seven days at the most (extension#73)', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  /* the user-experience review's words for the row (extension#31 comment 8086481102), put here by program from that
     comment: what the row said before, and a clause at its end.
     extension#73: the half-sentence in brackets is the one in the body of extension#73 (the same bytes in its comment
     8088568224), put here by program from that body. Before, it ended with the Chinese for "deleted when you press
     Got it" and said nothing of the seven days. */
  const keeps = '存 KeepEssence 地址、这个浏览器的名称和凭据、从核心取来的共用规则、排着队的条目，以及没存进去的那几条的标题和地址（你点了「知道了」就删，最多留 7 天）';
  assert.ok(text.includes(`\n| \`storage\` | ${keeps} |\n`), 'the row, whole');
  assert.equal(text.split('| `storage` |').length - 1, 1, 'one row for it');
  /* and it is what is kept: the list this row names is the one thing this ticket added to what is stored */
  const store = read('lib/store.ts');
  assert.deepEqual([...store.slice(store.indexOf('export interface Stored {'), store.indexOf('export const read')).matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]), ['server', 'credential', 'device', 'deviceName', 'meta', 'queue', 'notSaved']);
});

/* ---------------------------------------------------------------- extension#69 */

/* The words of the line of a save that has neither a title nor an address. The user-experience review's (extension#31
   comment 8086175669; the same, byte for byte, between the back quotes of the body of extension#69). Put here by
   program from that comment, not typed. */
const UNTITLED = { zh_CN: '一条没有标题的内容', en: 'An item with no title' };

test('what the line of a save with neither a title nor an address shows: no text of its own and no link, whatever is stored for it; it is a line like the others (extension#69)', () => {
  assert.deepEqual(lineShows({ key: 'f', at: NOW }), { text: '', href: null });
  assert.deepEqual(lineShows({ key: 'g', title: '   ', at: NOW }), { text: '', href: null }, 'a title of blanks is no title');
  for (const url of ['file:///made-up/notes.txt', 'javascript:alert(1)', 'chrome://version/', 'data:text/html,x']) assert.deepEqual(lineShows({ key: 'h', url, at: NOW }), { text: '', href: null }, `${url}: not a web address, so it is not shown and is not a link`);
  /* one line for its key, in the place where its save ended, taken away by its key */
  const lines = withLine(withLine([line('a')], { key: 'bare', at: NOW }), line('c'));
  assert.deepEqual(lines.map((l) => l.key), ['a', 'bare', 'c']);
  assert.equal(withLine(lines, { key: 'bare', at: NOW + 1 }), lines, 'the same key twice is one line');
  assert.deepEqual(withoutLine(lines, 'bare').map((l) => l.key), ['a', 'c']);
});

test('the words of such a line are in both locale files word for word, one entry that takes nothing, right after the word on the button; the entries beside it are what they were (extension#69)', () => {
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    assert.equal(messages.opt_not_saved_untitled?.message, UNTITLED[locale], `${locale}: word for word`);
    assert.deepEqual(Object.keys(messages.opt_not_saved_untitled ?? {}), ['message'], `${locale}: the message and nothing else`);
    assert.ok(!/[$<>&]/.test(messages.opt_not_saved_untitled?.message ?? '$'), `${locale}: it takes nothing and is plain text`);
    const keys = Object.keys(messages);
    assert.deepEqual(keys.filter((key) => key.startsWith('opt_not_saved')), ['opt_not_saved', 'opt_not_saved_seen', 'opt_not_saved_untitled', 'opt_not_saved_next', 'opt_not_saved_next_nolink'], `${locale}: the three entries of the lines, in this order, and after them the two of the small line under the head (extension#71)`);
    assert.equal(keys[keys.indexOf('opt_not_saved_seen') + 1], 'opt_not_saved_untitled', `${locale}: right after the word on the button`);
    for (const [key, words] of Object.entries(NOT_SAVED_WORDS)) assert.equal(messages[key]?.message, words[locale], `${locale} ${key}: as it was`);
  }
  /* it stands where a title stands: no full stop and no colon at its end, in either language */
  assert.ok(!/[.:。：]$/.test(UNTITLED.zh_CN) && !/[.:。：]$/.test(UNTITLED.en));
  assert.ok(UNTITLED.zh_CN !== UNTITLED.en && UNTITLED.zh_CN.length > 0 && UNTITLED.en.length > 0);
});

test('the options page writes those words only on a line that has no text of its own, as plain text: a link is made of a web address only, and the button is described by its line as on every line (extension#69)', () => {
  const options = read('options.ts');
  const shown = options.slice(options.indexOf('function notSaved('), options.indexOf('/* ---------------------------------------------------------------- the address */'));
  assert.equal(options.split("'opt_not_saved_untitled'").length - 1, 1, 'named in one place');
  assert.ok(shown.includes("name.textContent = text || t('opt_not_saved_untitled');"), 'only where a line has no text of its own');
  /* exactly five entries of the catalogue are named where the lines are written: the head, the word on the button,
     this one, and the two wordings of the small line under the head (extension#71; before it, three); each once */
  assert.deepEqual([...shown.matchAll(/\bt\('([A-Za-z0-9_]+)'/g)].map((m) => m[1]).sort(), ['opt_not_saved', 'opt_not_saved_next', 'opt_not_saved_next_nolink', 'opt_not_saved_seen', 'opt_not_saved_untitled']);
  /* a link is made in one place, and only when the line has a web address; every other line is plain text */
  assert.equal(shown.split("document.createElement('a')").length - 1, 1);
  assert.ok(shown.includes("      if (href) {\n        const link = document.createElement('a');\n        link.href = href;\n"), 'a link has the address of its line, and is made only when there is one');
  assert.ok(shown.includes("      } else name = document.createElement('span');\n"), 'without an address: a span');
  assert.ok(!/href\s*=\s*['"`]|role|tabindex|tabIndex|onclick|window\.open|tabs\.create/.test(shown), 'nothing else on a line can be pressed to go somewhere');
  /* described as every line is: by the element that holds the line's text, whatever that text is */
  assert.equal(shown.split("seen.setAttribute('aria-describedby', name.id);").length - 1, 1);
  assert.ok(!read('options.html').includes('opt_not_saved_untitled'), 'the document does not name the entry: the script writes it');
});

test('such a save is not sorted out anywhere: the library keeps its line, and the mark counts the stored lines without looking into them (extension#69)', () => {
  const lib = read('lib/notsaved.ts');
  const lineOfBody = lib.slice(lib.indexOf('export function lineOf('), lib.indexOf('/** Adds one line'));
  assert.equal(lineOfBody.split('return null').length - 1, 1, 'null for one thing only');
  assert.ok(lineOfBody.includes('if (!leavesLine(ended)) return null;'), 'an ending that leaves no line');
  assert.ok(lineOfBody.includes("return { key, ...(title ? { title } : {}), ...(url ? { url } : {}), at: now };"), 'a title and an address are kept only when there is one');
  const background = read('background.ts');
  const standing = background.slice(background.indexOf('async function standing()'), background.indexOf('async function toast('));
  assert.ok(standing.includes("await chrome.action.setBadgeText({ text: notSaved.length ? BADGE.failed : '' });"), 'as many lines as are stored');
  assert.ok(!/\.(filter|some|find|every)\(|\.title|\.url/.test(standing), standing);
  /* what is stored: no key of the store was added for it (README's `storage` row, held above, still says it all) */
  const store = read('lib/store.ts');
  assert.deepEqual([...store.slice(store.indexOf('export interface Stored {'), store.indexOf('export const read')).matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]), ['server', 'credential', 'device', 'deviceName', 'meta', 'queue', 'notSaved']);
  const types = read('lib/types.ts');
  assert.ok(types.includes('export interface NotSaved {\n  key: string;\n  title?: string;\n  url?: string;\n  at: number;\n}'), 'the record has the fields it had');
});

/* ---------------------------------------------------------------- extension#71 */

/* extension#71 (the user-experience review after extension PR #70: extension#31 comment 8088205041; the shorter
   sentence: its comment 8092098991 on extension PR #76; both the same, byte for byte, in the body of extension#71).
   On the card of the saves that were not saved: the sentence that counts the lines is the card's heading; under it
   one small line says what to do next; a line that is cut has the browser's own tooltip. Here: the words, the
   document, the stylesheet and the places in the script. That the heading and the small line look as the page's
   other headings and small lines do, which of the two sentences is shown, and that the tooltip is there exactly
   when a line is cut, at every width of the window, is measured in the browser
   (tests/e2e/not-saved-lines.test.mjs).
   The four sentences, put here by program from those comments: */
const NEXT = {
  opt_not_saved_next: { zh_CN: '点开标题回到那一页，再存一次。存好了，或者不要了，点「知道了」。', en: 'Open a title to go back to that page and save it again. Once it’s saved, or you no longer want it, press Got it.' },
  opt_not_saved_next_nolink: { zh_CN: '重新存过了，或者不要了，点「知道了」。', en: 'Once you’ve saved it again, or you no longer want it, press Got it.' },
};
const theLinesCode = (options: string) => options.slice(options.indexOf('function notSaved('), options.indexOf('/* ---------------------------------------------------------------- the address */'));

test('the small line under the head is in both locale files word for word, in its two wordings (with a line that is a link, and with none): two entries that take nothing, right after the words of a line that has neither; the English ones have the typographic apostrophe (extension#71)', () => {
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    const keys = Object.keys(messages);
    const seen = messages.opt_not_saved_seen?.message ?? '';
    for (const [key, words] of Object.entries(NEXT)) {
      const message = messages[key]?.message ?? '';
      assert.equal(message, words[locale], `${locale} ${key}: word for word`);
      assert.deepEqual(Object.keys(messages[key] ?? {}), ['message'], `${locale} ${key}: the message and nothing else`);
      assert.ok(message.length > 0 && !/[$<>&'"\\]/.test(message), `${locale} ${key}: it takes nothing, is plain text, and has no straight apostrophe or quotation mark`);
      /* it names the button by the word that is on it: between corner brackets in Chinese, as its last words in English */
      assert.ok(locale === 'zh_CN' ? message.endsWith(`\u300C${seen}\u300D\u3002`) : message.endsWith(` ${seen}.`), `${locale} ${key}: ${message}`);
      assert.equal((message.match(/\u2019/g) ?? []).length, locale === 'en' ? 1 : 0, `${locale} ${key}: one typographic apostrophe in the English one`);
    }
    const at = keys.indexOf('opt_not_saved_untitled');
    assert.deepEqual(keys.slice(at, at + 3), ['opt_not_saved_untitled', 'opt_not_saved_next', 'opt_not_saved_next_nolink'], `${locale}: right after the words of a line that has neither, in this order`);
    /* the entries beside them are what they were */
    for (const [key, words] of Object.entries(NOT_SAVED_WORDS)) assert.equal(messages[key]?.message, words[locale], `${locale} ${key}: as it was`);
    assert.equal(messages.opt_not_saved_untitled?.message, UNTITLED[locale], `${locale} opt_not_saved_untitled: as it was`);
    /* the wording for a card without a link is the shorter one, and the two end with the same words: it is the
       other one without the part about opening a title */
    const [whole, short] = [NEXT.opt_not_saved_next[locale], NEXT.opt_not_saved_next_nolink[locale]];
    let same = 0;
    while (same < short.length && whole.at(-1 - same) === short.at(-1 - same)) same++;
    assert.ok(short.length < whole.length && same >= (locale === 'zh_CN' ? 10 : 30) && same < short.length, `${locale}: the last ${same} characters are the same`);
  }
});

test('the options page: the head of the lines is a heading of the kind the card that connects has, the small line stands between it and the list with the class of the page\'s other small lines, and the stylesheet has no rule of its own for either (extension#71)', () => {
  const html = read('options.html');
  assert.ok(html.includes('  <section class="card" id="not-saved" hidden>\n    <h2 id="not-saved-line"></h2>\n    <p id="not-saved-next" class="hint"></p>\n    <ul id="not-saved-list" aria-labelledby="not-saved-line"></ul>\n  </section>\n'), 'the heading, the small line, the list named by the heading; nothing written in the document');
  /* the same element as the heading of the card that connects, which is written by its entry; this one by the script */
  assert.ok(html.includes('  <section class="card" id="connection" data-view="loading">\n    <h2 data-i18n="opt_connect"></h2>\n'));
  assert.equal(html.split('<h2').length - 1, 3, 'this heading, the one of the card that connects, and the one over what the extension can see');
  assert.ok(!html.includes('opt_not_saved'), 'the document names none of the entries: the script writes them');
  /* the stylesheet: the rule every such heading has and the look of a small line are what they were, and no rule
     names the new heading or the small line. So neither size nor weight nor colour is written a second time. */
  const rules = read('options.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(rules.includes('\nh2, summary { margin: 0 0 8px; font-size: var(--ke-size-item); font-weight: 600; }\n'), 'the rule of the headings, as it was');
  assert.ok(rules.includes('\n.hint { font-size: var(--ke-size-secondary); color: var(--ke-text-3); }\n'), 'the look of a small line, as it was');
  assert.ok(!/not-saved-line|not-saved-next/.test(rules), 'no rule of its own for the heading or for the small line');
  assert.deepEqual([...rules.matchAll(/#not-saved[-\w]*/g)].map((m) => m[0]).filter((name) => name !== '#not-saved-list'), [], 'the only rules of the card are those of its list');
  assert.ok(!/\[title\b|attr\(/.test(rules), 'nothing about a tooltip in the stylesheet: a stylesheet cannot write one');
});

test('the options page writes the small line in one place, every time the lines are written, and takes the wording by whether a line is a link: a line is one exactly when it has an address to go to (extension#71)', () => {
  const options = read('options.ts');
  const shown = theLinesCode(options);
  assert.ok(shown.includes("  const linked = lines.some((line) => lineShows(line).href !== null);\n  $('not-saved-next').textContent = !lines.length ? '' : linked ? t('opt_not_saved_next') : t('opt_not_saved_next_nolink');\n"), 'no line: nothing; a line that is a link: the whole sentence; none: the shorter one');
  assert.equal(options.split("'opt_not_saved_next'").length - 1, 1, 'named in one place');
  assert.equal(options.split("'opt_not_saved_next_nolink'").length - 1, 1, 'named in one place');
  assert.equal(options.split("'not-saved-next'").length - 1, 1, 'the small line is written in one place');
  /* the same value the list makes its links of */
  assert.ok(shown.includes("      const { text, href } = lineShows(line);\n      let name: HTMLElement;\n      if (href) {\n"));
  assert.ok(read('lib/notsaved.ts').includes('  const href = web(line.url) ? line.url : null;\n'), 'an address to go to: a web address, or none');
  /* in the same pass as the head and the list: after the lines are found to have changed, before the list is built */
  const [changed, head, small, list] = [shown.indexOf('  if (now === listed) return;\n'), shown.indexOf("  $('not-saved-line').textContent = "), shown.indexOf("  $('not-saved-next').textContent = "), shown.indexOf('  list.replaceChildren(\n')] as const;
  assert.ok(changed > 0 && changed < head && head < small && small < list, `${changed} ${head} ${small} ${list}`);
});

test('a line that is cut gets the browser\'s own tooltip, and it says the line\'s own text: set in one place from the text of the line itself, taken away from a line that is not cut, and looked at again whenever the lines are written and whenever the list changes its size (extension#71)', () => {
  const options = read('options.ts');
  const shown = theLinesCode(options);
  const tips = /\nfunction tips\(\): void \{\n[\s\S]*?\n\}\n/.exec(options)?.[0] ?? '';
  assert.ok(tips.length > 100 && shown.includes(tips), 'with the code of the lines');
  /* what it says: the text of the element it is set on. Nothing else that is kept of the save is named there */
  assert.ok(tips.includes("    if (cutOnes.has(name)) name.setAttribute('title', name.textContent ?? '');\n    else name.removeAttribute('title');\n"), 'the whole of what the line shows, or no tooltip at all');
  assert.ok(!/\bline\b|lineShows|\burl\b|href|request|stored|read\(/.test(tips), 'not the address that is kept, nor anything else of the save');
  assert.equal(options.split("'title'").length - 1, 2, 'the attribute is named in those two places and nowhere else in the page\'s script');
  assert.equal(options.split('setAttribute(').length - 1, 2, 'the page sets two attributes: this one, and what a button is described by');
  assert.ok(!/\.title\s*=/.test(options), 'and it is set in no other way');
  /* every line is asked before any is written to */
  assert.ok(tips.indexOf('const cutOnes = new Set(names.filter((name) => cut(name)));') > 0 && tips.indexOf('const cutOnes') < tips.indexOf('for (const name of names) {'));
  /* when: after the list is built, and whenever the list is given another size (a window made wider or narrower, a
     card that comes into view) */
  const built = shown.slice(0, shown.indexOf('\n}\n'));
  assert.ok(built.indexOf('  list.replaceChildren(\n') > 0 && built.indexOf('  list.replaceChildren(\n') < built.indexOf('\n  tips();\n'), 'after the lines are built');
  assert.equal(options.split('tips()').length - 1, 2, 'declared once, called once by name');
  assert.ok(options.includes("\nnew ResizeObserver(tips).observe($('not-saved-list'));\n"), 'and by the observer of the list\'s size');
  assert.equal(options.split('ResizeObserver').length - 1, 1, 'one observer, of one element');
  assert.ok(!/addEventListener\('(resize|mouse|pointer)/.test(options), 'not by listening to the window or to the pointer');
  /* nothing about it in the document */
  assert.ok(!/\btitle=/.test(read('options.html').replace(/<title[^>]*>/, '')), 'no tooltip is written in the document');
});

/* ---------------------------------------------------------------- extension#73 */

/* extension#73. Of the lines of saves that were not saved: the `user:password@` part of an address is not kept; a
   line stays seven days at the most and then goes by itself; a line without a title shows its address up to the
   "?", and its link still goes to the whole address. Here: the library, exactly at its edges, and the places in the
   worker and in the page that hold the rule together. That the stored lines are cleaned at each of those places,
   that the "!" goes with the last line, and what the page shows, is in tests/e2e/not-saved-kept.test.mjs.
   Made-up names and words on example.com only. */
const DAY = 24 * 60 * 60 * 1000;
/** the address a save came with, and the address its line keeps */
const WITHOUT_THE_PART: [what: string, came: string, kept: string][] = [
  ['a name and a word', 'https://someone:made-up-word@example.com/reset?step=2&from=made-up#part-3', 'https://example.com/reset?step=2&from=made-up#part-3'],
  ['a name only', 'https://someone@example.com/reset?step=2#part-3', 'https://example.com/reset?step=2#part-3'],
  ['a word only', 'https://:made-up-word@example.com/reset', 'https://example.com/reset'],
  ['nothing before the "@"', 'https://@example.com/reset', 'https://example.com/reset'],
  ['an "@" inside the part', 'https://some@one:made@up@example.com/reset?a=b', 'https://example.com/reset?a=b'],
  ['signs written with "%" in the part', 'https://some%40one:made%3Aup@example.com/reset', 'https://example.com/reset'],
  ['a port', 'http://someone:made-up-word@example.com:8080/reset?a=b#c', 'http://example.com:8080/reset?a=b#c'],
  ['a host in brackets', 'https://someone:made-up-word@[2001:db8::1]:8443/reset?a=b', 'https://[2001:db8::1]:8443/reset?a=b'],
  ['no path', 'https://someone:made-up-word@example.com', 'https://example.com'],
  ['no path, a query string', 'https://someone:made-up-word@example.com?a=b', 'https://example.com?a=b'],
  ['no path, something after "#"', 'https://someone:made-up-word@example.com#c', 'https://example.com#c'],
  ['capital letters', 'HTTPS://Someone:Made-Up-Word@EXAMPLE.com/Reset?A=b', 'HTTPS://EXAMPLE.com/Reset?A=b'],
  ['an "@" later in the address too', 'https://someone:made-up-word@example.com/a@b?to=someone@example.com#x@y', 'https://example.com/a@b?to=someone@example.com#x@y'],
  ['more slashes than two', 'https:///someone:made-up-word@example.com/reset', 'https:///example.com/reset'],
  ['a backslash where the path begins', 'https://someone:made-up-word@example.com\\reset?a=b', 'https://example.com\\reset?a=b'],
];
/** addresses that have no such part: they are kept exactly as they came */
const AS_IT_CAME = [
  'https://example.com/reset?step=2&from=made-up#part-3',
  'https://example.com/a@b',
  'https://example.com/reset?to=someone@example.com',
  'https://example.com/reset#someone:made-up-word@part',
  'http://example.com/reset?next=https://someone:made-up-word@example.com/x',
  'https://example.com/?a=1&b=%20%E4%BD%A0+x#%E5%A5%BD',
  'https://example.com/a/../b/./c//d?x=1&x=1#',
  'https://EXAMPLE.com:443/Reset?',
  'https://example.com/你好?q=你好#你好',
  'https://example.com',
];
const keptOf = (url: string) => lineOf(refused(save('k', { kind: 'link', url, entry: 'context-menu' })), NOW)?.url;
/** what follows the path: from the first "?" or "#" on ('' when there is neither) */
const afterThePath = (url: string) => (url.search(/[?#]/) < 0 ? '' : url.slice(url.search(/[?#]/)));

test('before a line is kept, the `user:password@` part of its address is taken out, and nothing else of the address is touched: the query string and what follows "#" are byte for byte what came in; an address without such a part is kept as it came (extension#73)', () => {
  for (const [what, came, kept] of WITHOUT_THE_PART) {
    const got = keptOf(came);
    assert.equal(got, kept, what);
    if (got === undefined) continue;
    /* the query string and what follows "#": the bytes that came in */
    assert.equal(Buffer.from(afterThePath(got)).toString('hex'), Buffer.from(afterThePath(came)).toString('hex'), `${what}: what follows the path`);
    /* one piece is taken out, it ends with the "@", and it holds none of the signs that end that part of an address;
       every other character is where it was */
    const first = [...came].findIndex((c, i) => c !== got[i]);
    const piece = came.slice(first, first + came.length - got.length);
    assert.equal(came.slice(0, first) + came.slice(first + piece.length), got, `${what}: one piece taken out, the rest as it came`);
    assert.ok(piece.endsWith('@') && !/[/?#\\]/.test(piece), `${what}: the piece is ${JSON.stringify(piece)}`);
    /* read as a browser reads an address (not how the library does it): what is kept has no name and no word, and
       it is the address that came in without them */
    const [read, wanted] = [new URL(got), new URL(came)];
    wanted.username = '';
    wanted.password = '';
    assert.deepEqual([read.username, read.password], ['', ''], `${what}: neither a name nor a word is left`);
    assert.equal(read.href, wanted.href, `${what}: it opens what the address that came in opens`);
    /* with a title the same address is kept */
    assert.deepEqual(lineOf(givenUp(save('t', { kind: 'link', url: came, title: 'A made-up page', entry: 'toolbar' })), NOW), { key: 't', title: 'A made-up page', url: kept, at: NOW }, what);
  }
  for (const url of AS_IT_CAME) {
    assert.equal(keptOf(url), url, `as it came: ${url}`);
    assert.deepEqual([new URL(url).username, new URL(url).password], ['', '']);
  }
  /* what is not a web address is not kept at all, as before, with such a part or without */
  for (const url of ['ftp://someone:made-up-word@example.com/reset', 'file:///made-up/notes.txt', 'someone:made-up-word@example.com/reset']) assert.equal(keptOf(url), undefined, url);
  /* the one place: the library takes the part out where a line is made and where the kept lines are read */
  const lib = read('lib/notsaved.ts');
  assert.ok(lib.includes('  const url = web(request.url) ? bare(request.url) : undefined;\n'), 'where a line is made');
  assert.ok(lib.includes('      const url = web(line.url) ? bare(line.url) : line.url;\n'), 'where the kept lines are read');
  assert.equal(lib.split('bare(').length - 1, 2, 'in those two places');
  assert.ok(!/new URL|Date\.now|new Date/.test(lib), 'the address is not read apart and put together again, and the library has no clock of its own');
});

test('a line stays seven days at the most: one that has been there the full seven days is gone, one that is a millisecond short of them is still there; the others are the same records in the same order, and a list in which nothing has to change is the same list (extension#73)', () => {
  assert.equal(NOT_SAVED_MS, 7 * DAY);
  assert.equal(NOT_SAVED_MS, 604_800_000);
  const lines: NotSaved[] = [line('long-ago', { at: NOW - 30 * DAY }), line('full', { at: NOW - NOT_SAVED_MS }), line('short', { at: NOW - NOT_SAVED_MS + 1 }), { key: 'bare', at: NOW - 3 * DAY }, line('new', { at: NOW })];
  const before = JSON.stringify(lines);
  const kept = keptAt(lines, NOW);
  assert.deepEqual(kept.map((l) => l.key), ['short', 'bare', 'new'], 'the full seven days: gone; a millisecond short: still there');
  assert.ok(kept[0] === lines[2] && kept[1] === lines[3] && kept[2] === lines[4], 'the lines that stay are the records they were');
  assert.equal(JSON.stringify(lines), before, 'the list handed in is not changed');
  /* a millisecond later the one that was short is gone too; the others go each at its own time */
  assert.deepEqual(keptAt(lines, NOW + 1).map((l) => l.key), ['bare', 'new']);
  assert.deepEqual(keptAt(lines, NOW + 4 * DAY - 1).map((l) => l.key), ['bare', 'new']);
  assert.deepEqual(keptAt(lines, NOW + 4 * DAY).map((l) => l.key), ['new']);
  assert.deepEqual(keptAt(lines, NOW + NOT_SAVED_MS - 1).map((l) => l.key), ['new']);
  assert.deepEqual(keptAt(lines, NOW + NOT_SAVED_MS), [], 'the last one gone: no line is left');
  /* nothing to change: the same list, so that the caller writes nothing */
  const fine = [line('a', { at: NOW - NOT_SAVED_MS + 1 }), { key: 'b', at: NOW - DAY }, line('c', { at: NOW })];
  assert.equal(keptAt(fine, NOW), fine);
  const none: NotSaved[] = [];
  assert.equal(keptAt(none, NOW), none);
  /* the hundred: a full list of lines that are not seven days old is the same list, and one more line still makes
     the oldest go (as before) */
  let many: NotSaved[] = [];
  for (let i = 0; i < NOT_SAVED_MAX; i++) many = withLine(many, line(`k${i}`, { at: NOW - i }));
  assert.equal(keptAt(many, NOW), many);
  const more = withLine(keptAt(many, NOW), line('one-more'));
  assert.deepEqual([more.length, more[0]?.key, more.at(-1)?.key], [NOT_SAVED_MAX, 'k1', 'one-more']);
  /* how long is said in one place */
  const lib = read('lib/notsaved.ts');
  assert.ok(lib.includes('export const NOT_SAVED_MS = 7 * 24 * 60 * 60 * 1000;\n'));
  assert.ok(lib.includes('    .filter((line) => now - line.at < NOT_SAVED_MS);\n'), 'the full seven days are the edge: gone at them, there before them');
  const elsewhere = ['background.ts', 'options.ts', 'lib/store.ts', 'lib/types.ts', 'lib/queue.ts'].map((path) => read(path)).join('\n');
  assert.ok(!/NOT_SAVED_MS|7 \* 24|\b168\b|604[_]?800[_]?000/.test(elsewhere), 'no other place counts the days');
});

test('a line that was kept with a `user:password@` part (a line from before the part was taken out) is without it when the lines are read; its query string, what follows "#", its title, its key and its time are what they were (extension#73)', () => {
  for (const [what, came, kept] of WITHOUT_THE_PART) {
    const old: NotSaved[] = [line('a', { at: NOW - DAY }), { key: 'old', title: 'A made-up page', url: came, at: NOW - 2 * DAY }, { key: 'old-untitled', url: came, at: NOW - 3 * DAY }];
    const before = JSON.stringify(old);
    const got = keptAt(old, NOW);
    assert.deepEqual(got, [old[0], { key: 'old', title: 'A made-up page', url: kept, at: NOW - 2 * DAY }, { key: 'old-untitled', url: kept, at: NOW - 3 * DAY }], what);
    assert.equal(got[0], old[0], 'a line that has no such part is the record it was');
    assert.deepEqual(got.map((l) => Object.keys(l).join()), ['key,title,url,at', 'key,title,url,at', 'key,url,at'], 'no key is added to a record and none is lost');
    assert.equal(JSON.stringify(old), before, 'the list handed in is not changed');
    /* read once more: nothing is left to change */
    assert.equal(keptAt(got, NOW), got);
  }
  /* what is not a web address was never made a link and is left as it is; a line without an address stays without */
  const odd: NotSaved[] = [{ key: 'file', title: 'A made-up file', url: 'file:///made-up/notes.txt', at: NOW }, { key: 'none', at: NOW }];
  assert.equal(keptAt(odd, NOW), odd);
});

/* extension#81: this case held a time later than now too (two rows of its table: later by a millisecond, later by
   a year), counted from the read as a time that is not a number is. Such a time is no longer rewritten unless it
   is later by more than seven days; the two rows are in the cases of extension#81 at the end of this file, the
   first with its new expectation. What is held here for a time that is not a number is what it was. */
test('a kept line whose time cannot be counted from (it is not a number) is counted from the moment it is read and has that moment as its time: it is not taken away at once and not kept without an end; the other lines keep their own time (extension#73, its comment 8094122555; a time later than now: extension#81, below)', () => {
  const good = line('good', { at: NOW - 3 * DAY });
  const cases: [what: string, at: unknown][] = [
    ['not a number: nothing', undefined],
    ['not a number: null', null],
    ['not a number: NaN', Number.NaN],
    ['not a number: a date written out', '2026-12-01T00:00:00Z'],
    ['not a number: digits in a string', String(NOW - DAY)],
    ['not a number: Infinity', Number.POSITIVE_INFINITY],
  ];
  for (const [what, at] of cases) {
    const odd = { key: 'odd', title: 'A made-up page', url: 'https://example.com/reset?a=b', at } as NotSaved;
    const got = keptAt([odd, good], NOW);
    /* not taken away at once: it is there, with the moment of the read as its time, and otherwise as it was */
    assert.deepEqual(got[0], { key: 'odd', title: 'A made-up page', url: 'https://example.com/reset?a=b', at: NOW }, what);
    /* the other line keeps its own time: it is the record it was */
    assert.equal(got[1], good, `${what}: the other line`);
    assert.equal(got.length, 2);
    /* read again later: nothing more is changed about its time */
    assert.equal(keptAt(got, NOW + DAY), got, `${what}: counted from the read, once`);
    /* a millisecond short of seven days after the read it is still there; at the full seven days it is gone */
    assert.deepEqual(keptAt(got, NOW + NOT_SAVED_MS - 1).map((l) => l.key), ['odd'], `${what}: still there just short of seven days after the read`);
    assert.deepEqual(keptAt(got, NOW + NOT_SAVED_MS), [], `${what}: gone at the full seven days after the read`);
    /* and the other line went at its own time, four days after the read, while this one stayed */
    assert.deepEqual(keptAt(got, NOW + 4 * DAY - 1).map((l) => l.key), ['odd', 'good']);
    assert.deepEqual(keptAt(got, NOW + 4 * DAY).map((l) => l.key), ['odd']);
  }
  /* a time that can be counted from is left alone, however long ago it is: now itself, and the first moment there is */
  const fine = [line('now', { at: NOW })];
  assert.equal(keptAt(fine, NOW), fine);
  assert.deepEqual(keptAt([line('first', { at: 0 }), line('before', { at: -1 })], NOW), [], 'a time long ago is a time: such a line has been there seven days');
  /* extension#81: was `line.at <= now`, so every time later than now was counted from the read */
  assert.ok(read('lib/notsaved.ts').includes('      const at = Number.isFinite(line.at) && line.at - now <= NOT_SAVED_MS ? line.at : now;\n'));
});

test('a line without a title shows its address up to the "?": the scheme, the host and the path, without the query string and without what follows "#", and nothing in their place; its link goes to the whole address that is kept; a line with a title is as it was (extension#73)', () => {
  const shownOf: [url: string, text: string][] = [
    ['https://example.com/reset?step=2&from=made-up#part-3', 'https://example.com/reset'],
    ['https://example.com/reset?step=2', 'https://example.com/reset'],
    ['https://example.com/reset#part-3', 'https://example.com/reset'],
    ['https://example.com/reset#part-3?not-a-query', 'https://example.com/reset'],
    ['https://example.com/reset?a=b?c=d#e#f', 'https://example.com/reset'],
    ['https://example.com/reset?', 'https://example.com/reset'],
    ['https://example.com/reset#', 'https://example.com/reset'],
    ['https://example.com/?a=b', 'https://example.com/'],
    ['https://example.com?a=b', 'https://example.com'],
    ['http://example.com:8080/a%20b/c;d=e/你好?f=g', 'http://example.com:8080/a%20b/c;d=e/你好'],
    ['https://example.com/reset?a=b\nc#d\ne', 'https://example.com/reset'],
    /* nothing follows the path: the whole address, as before */
    ['https://example.com/reset', 'https://example.com/reset'],
    ['https://example.com/a/b/c.html', 'https://example.com/a/b/c.html'],
    ['https://example.com', 'https://example.com'],
  ];
  for (const [url, text] of shownOf) {
    const shows = lineShows({ key: 'k', url, at: NOW });
    assert.deepEqual(shows, { text, href: url }, url);
    assert.ok(!/[?#…]/.test(shows.text) && url.startsWith(shows.text), `${url}: the beginning of the address, and no sign in place of the rest`);
    assert.equal(Buffer.from(shows.href ?? '').toString('hex'), Buffer.from(url).toString('hex'), `${url}: the link goes to the whole address`);
    /* a title of blanks is no title */
    assert.deepEqual(lineShows({ key: 'k', title: '  ', url, at: NOW }), { text, href: url });
    /* with a title: the title, and the whole address to go to, as before */
    assert.deepEqual(lineShows({ key: 'k', title: 'A made-up page', url, at: NOW }), { text: 'A made-up page', href: url }, `${url}: with a title`);
  }
  /* the ticket's example */
  assert.equal(lineShows({ key: 'k', url: 'https://example.com/reset?step=2&from=made-up#part-3', at: NOW }).text, 'https://example.com/reset');
  /* a title that has a "?" or a "#" in it is shown whole: only an address is cut */
  assert.equal(lineShows({ key: 'k', title: 'A made-up page? #3', url: 'https://example.com/reset?a=b', at: NOW }).text, 'A made-up page? #3');
  /* a line as it is kept from a save: without the part, and shown up to the "?" */
  const kept = lineOf(refused(save('k', { kind: 'link', url: 'https://someone:made-up-word@example.com/reset?step=2#part-3', entry: 'context-menu' })), NOW);
  assert.deepEqual(kept && lineShows(kept), { text: 'https://example.com/reset', href: 'https://example.com/reset?step=2#part-3' });
  assert.ok(read('lib/notsaved.ts').includes("  return { text: (line.title ?? '').trim() || (href ?? '').replace(/[?#][\\s\\S]*$/, ''), href };\n"));
});

test('the worker: whenever it reads the lines it reads them as they are to be kept now and writes that; the lines that have been there seven days are taken out when the worker starts, when the browser starts, when the extension is installed or updated, and when the options page asks; nothing is said about it and there is no timer for it (extension#73, its comment 8088636606)', () => {
  const background = read('background.ts');
  /* one place reads the lines for a change, and it reads them through the library with the worker's clock */
  const withLines = background.slice(background.indexOf('function withLines('), background.indexOf('const tidy = '));
  /* extension#93: and each with a key (lib/key.ts, `keyed`, of the lines as they are to be kept now; tests/unit/queue-entry-key.test.ts) */
  assert.ok(withLines.includes("    const { notSaved = [] } = await read('notSaved');\n    const out = change(keyed(keptAt(notSaved, Date.now()), newKey));\n    if (out !== notSaved) await write({ notSaved: out });\n"), 'read as they are to be kept now; written when that is not what is stored');
  assert.equal(background.split('keptAt(').length - 1, 1, 'in that one place');
  /* taking them out changes nothing else, and is all that is done */
  assert.ok(background.includes('\nconst tidy = (): Promise<void> => withLines((kept) => kept).catch(() => {});\n'));
  const quiet = background.slice(background.indexOf('function withLines('), background.indexOf('/** A queued save ended without being saved: never quietly.'));
  assert.ok(quiet.includes('const tidy = ') && !/\bsay\(|\btell\(|elsewhere\(|toast\(|notifications|setBadge|setTimeout|setInterval/.test(quiet), 'nothing is said, no mark of its own, no notification, no timer');
  /* where: the worker's start, before the mark is looked at for the first time */
  const start = background.indexOf('\nvoid tidy();\n');
  assert.ok(start > 0 && start < background.indexOf("chrome.storage.onChanged.addListener((changes, area) => {\n  if (area === 'local' && 'notSaved' in changes) void standing();\n});\nvoid standing();\n"), 'when the worker starts');
  /* the mark waits for a change of the lines that is under way, and counts what is stored after it */
  const standing = background.slice(background.indexOf('async function standing()'), background.indexOf('async function toast('));
  assert.ok(standing.includes("async function standing(): Promise<void> {\n  await lines;\n  const { notSaved = [] } = await read('notSaved');\n"), 'the mark is looked at after the lines were taken out');
  /* the browser's start, and an installation or an update */
  assert.ok(background.includes('chrome.runtime.onStartup.addListener(() => {\n  void menus();\n  void tidy();'), 'when the browser starts');
  assert.ok(background.includes('chrome.runtime.onInstalled.addListener((details) => {\n  void menus();\n  void tidy();'), 'when the extension is installed or updated');
  /* the options page read a line that is to go */
  assert.ok(background.includes("  } else if (m?.type === 'ke-tidy') void tidy();"), 'when the options page asks');
  assert.equal(background.split('void tidy();').length - 1, 4, 'those four places');
  /* every other change of the lines goes through the same reading: a line added, a line taken away */
  assert.equal(background.split('withLines(').length - 1, 4, 'declared, and called for a line added, a line taken away, and the lines taken out');
  /* nothing waits seven days, and no alarm is set for the lines. extension#30: the extension has one alarm since
     then, for the saves that wait to be sent (tests/unit/wake-alarm.test.ts); taking the lines out sets none */
  assert.ok(!/chrome\.alarms|wakeLater|wakeNoMore|wakeAgain/.test(quiet));
});

test('the options page: it shows the lines as they are to be kept now, asks the worker to take out what is not to be kept (it never writes the lines itself), and looks again, the same way, when it is shown again (extension#73)', () => {
  const options = read('options.ts');
  /* extension#80: the same three steps, now a function of their own (`look`), which `init` hands the stored lines
     (before, they stood in `init` itself, after `const kept = stored.notSaved ?? [];`) */
  assert.ok(options.includes("\nfunction look(kept: NotSaved[]): void {\n  const lines = keptAt(kept, Date.now());\n  if (lines !== kept) void chrome.runtime.sendMessage({ type: 'ke-tidy' }).catch(() => {});\n  notSaved(lines);\n}\n"), 'read through the library with the page\'s clock; the worker is asked only when what is stored is not that');
  assert.equal(options.split('keptAt(').length - 1, 1, 'in one place');
  assert.equal(options.split('notSaved(').length - 1, 2, 'the lines are written in one function, called from that one place');
  assert.equal(options.split("'ke-tidy'").length - 1, 1);
  assert.ok(!/write\(\{[^}]*notSaved/.test(options), 'the page never writes the lines itself');
  /* shown again: the lines are looked at by the same function; no second copy of the rule. extension#80: that
     function and nothing else (before, the whole of `init`: `if (document.visibilityState === 'visible') void init();`) */
  assert.ok(options.includes("\ndocument.addEventListener('visibilitychange', () => {\n  if (document.visibilityState === 'visible') void read('notSaved').then((stored) => look(stored.notSaved ?? []));\n});\n"));
  assert.equal(options.split('visibilitychange').length - 1, 2, 'one listener for it, beside the one that was there (it asks the core at once about a short code, and does nothing to the lines)');
  assert.ok(options.includes("document.addEventListener('visibilitychange', () => !document.hidden && nudge?.());\n"), 'which is as it was');
  assert.ok(!/setInterval|alarms|NOT_SAVED_MS/.test(options), 'no timer, and the page does not count the days itself');
  /* what a line shows is still asked of the library, in the one place it was */
  assert.equal(options.split('lineShows(').length - 1, 2, 'for the small line and for the list, as before');
});

/* ---------------------------------------------------------------- extension#80 */

/* extension#80 (from the look at extension PR #78 after it was merged, its comment 8098785085). The options page
   shown again looks at the lines of the saves that were not saved, and at nothing else. Since extension#73 it did
   all that it does when it is opened (`init`), which also starts connecting again when no code is waited for and
   puts the stored address back into its field. Here: the places in the script that hold it. What a person sees
   (the sentence "Refused…" and its button stay, no further code is asked of the core, an address typed and not
   saved stays, only the lines are read from what is stored) is in tests/e2e/options-shown-again.test.mjs. */
test('the options page shown again looks at the lines and at nothing else: its listener does not call `init`, it reads the stored lines by themselves and hands them to the one function `init` hands them to as well; the library is asked what is to be kept in that one function; becoming hidden does nothing (extension#80)', () => {
  const options = read('options.ts');
  /* the listener, whole: from its first line to the line that closes it */
  const listener = /\ndocument\.addEventListener\('visibilitychange', \(\) => \{\n[\s\S]*?\n\}\);\n/.exec(options)?.[0] ?? '';
  assert.equal(listener, "\ndocument.addEventListener('visibilitychange', () => {\n  if (document.visibilityState === 'visible') void read('notSaved').then((stored) => look(stored.notSaved ?? []));\n});\n");
  assert.ok(!/\binit\b/.test(listener), 'it does not do what the page does when it is opened');
  /* nothing of the side that connects, nothing of the address, nothing sent to the core or to the worker, nothing
     written: the names of all that are not in it */
  assert.ok(!/startConnecting|serverAddress|mayReach|codeState|\bview\(|\bcurrent\b|\battempt\b|\bapi\.|\$\(|\bwrite\(|\bremove\(|sendMessage|\bshow\(/.test(listener), listener);
  /* one thing is read from what is stored, and it is the lines */
  assert.deepEqual([...listener.matchAll(/\bread\(([^)]*)\)/g)].map((m) => m[1]), ["'notSaved'"], 'the lines by themselves');
  /* only when the page becomes visible: the one condition, and nothing after it or beside it */
  assert.equal(listener.split('\n').filter((l) => l.trim()).length, 3, 'the listener is one condition and what it does');
  assert.equal(listener.split("document.visibilityState === 'visible'").length - 1, 1);
  assert.ok(!/hidden|else|\|\||!==/.test(listener), 'nothing is done when the page becomes hidden');

  /* the one function: declared once, and called by `init`, by this listener, and by the listener for what is stored
     when the lines alone changed (the next case) */
  assert.equal(options.split('function look(').length - 1, 1, 'declared once');
  assert.equal(options.split('look(').length - 1, 4, 'declared, called by `init`, and called by the two listeners: for the page shown again, and for a change of the lines alone (the next case)');
  const init = options.slice(options.indexOf('async function init(): Promise<void> {'), options.indexOf('/* the stored state is the truth'));
  assert.ok(init.length > 500 && init.includes('\n  look(stored.notSaved ?? []); // whatever the connection is: connected or not, the address allowed or not\n'), '`init` hands it the lines it read with the rest');
  assert.equal(init.split('look(').length - 1, 1);
  /* it is where the library is asked, where the worker is asked, and where the lines are drawn from: none of the
     three is anywhere else in the script, so there is one copy of the rule */
  const look = /\nfunction look\(kept: NotSaved\[\]\): void \{\n[\s\S]*?\n\}\n/.exec(options)?.[0] ?? '';
  assert.equal(look, "\nfunction look(kept: NotSaved[]): void {\n  const lines = keptAt(kept, Date.now());\n  if (lines !== kept) void chrome.runtime.sendMessage({ type: 'ke-tidy' }).catch(() => {});\n  notSaved(lines);\n}\n");
  assert.equal(options.split('keptAt(').length - 1, 1, 'the library is asked in one place');
  assert.equal(look.split('keptAt(').length - 1, 1, 'and that place is this function');
  assert.equal(options.split("'ke-tidy'").length - 1, 1);
  assert.equal(look.split("'ke-tidy'").length - 1, 1, 'the worker is asked there, and only there');
  assert.equal(options.split('notSaved(').length - 1, 2, 'the lines are drawn by one function, declared once and called once');
  assert.equal(look.split('notSaved(').length - 1, 1, 'and it is called there');
  assert.ok(!/\bread\(|\bwrite\(|\bremove\(|storage/.test(look), 'the function is handed the lines: it reads nothing from what is stored and writes nothing');

  /* `init` is still what the page does when it is opened and when the connection or the address changes in what is
     stored (extension#83: not any more when the queue does); it is called by name in these places and no other: the
     leave for the address was given, the address was saved (twice: the same one, a new one), one of those changed
     in what is stored, the page is opened */
  assert.deepEqual([...options.matchAll(/^.*\binit\(\);.*$/gm)].map((m) => m[0].trim().replace(/^.*\b(void|return|await) init\(\);.*$/, '$1 init();')), ['void init();', 'return init();', 'return init();', 'void init();', 'await init();']);
  assert.equal(options.split('visibilitychange').length - 1, 2, 'one listener for it, beside the one that asks about a short code at once, which is as it was');
  assert.ok(options.includes("document.addEventListener('visibilitychange', () => !document.hidden && nudge?.());\n"));
  assert.ok(!/setInterval|alarms/.test(options), 'no timer');
});

/* extension#80, what the ticket added (its comment 8099649216). The page follows what is stored by what changed.
   The lines alone: they are drawn again, and nothing else is done. Before, every change was followed with `init`,
   which starts connecting again when no code is waited for; the page shown again asks the worker by itself to
   take out a line that has had its seven days, the worker writes the lines, and so a new code stood where
   "Refused" had been said. What a person sees is in tests/e2e/options-shown-again.test.mjs (cases 6 to 8). */
test('a change of the lines alone is followed with the lines alone: the listener for what is stored calls `init` when the connection or the address changed, and otherwise hands the lines as they are now to the one function; which it is, is read from the names that changed (extension#80; since extension#83 the queue is not among the names that call `init`)', () => {
  const options = read('options.ts');
  /* the listener, whole: from its first line to the line that closes it */
  const listener = /\nchrome\.storage\.onChanged\.addListener\(\(changes, area\) => \{\n[\s\S]*?\n\}\);\n/.exec(options)?.[0] ?? '';
  assert.equal(listener, "\nchrome.storage.onChanged.addListener((changes, area) => {\n  if (area !== 'local') return;\n  if ('credential' in changes || 'device' in changes || 'server' in changes) void init();\n  else {\n    if ('notSaved' in changes) look((changes.notSaved.newValue as NotSaved[] | undefined) ?? []);\n    if ('queue' in changes) void read('credential', 'queue').then(queueSays);\n  }\n});\n");
  assert.equal(options.split('storage.onChanged').length - 1, 1, 'the one listener for what is stored');
  /* extension#83: the line of the lines stands in the block of `else` (its fifth line; before, the fourth) */
  const [, , whole = '', , alone = ''] = listener.split('\n').filter((l) => l.trim());
  /* all that the page does when it is opened: for these three names (extension#83: the queue is not among them any
     more), and the lines are not among them */
  assert.deepEqual([...whole.matchAll(/'(\w+)' in changes/g)].map((m) => m[1]), ['credential', 'device', 'server']);
  assert.ok(whole.endsWith(') void init();') && !whole.includes('notSaved'), whole);
  /* the lines: only when none of those changed. They are handed on as the change gives them: nothing is read from
     what is stored, nothing is written, nothing is sent, and `init` is not called */
  assert.ok(alone.startsWith("    if ('notSaved' in changes) look("), alone);
  assert.ok(!/\binit\b|\bread\(|\bwrite\(|\bremove\(|sendMessage|startConnecting|serverAddress|\bcurrent\b|\battempt\b|\$\(/.test(alone), alone);
  assert.deepEqual([...listener.matchAll(/'(\w+)' in changes/g)].map((m) => m[1]), ['credential', 'device', 'server', 'notSaved', 'queue'], 'each name is asked about once');
  /* a change that took the lines away (they go with the queue when the address is changed) has no new value: no lines */
  assert.ok(alone.includes('changes.notSaved.newValue as NotSaved[] | undefined) ?? []'), 'no lines when what is stored has none any more');
  /* which of the two a change is, is read from the names that changed and from nothing else. The listener, whole, is
     the text above: it asks nothing but the names. And where the worker is asked to take lines out (`look`, whole in
     the case above: three lines) nothing is noted, so there is nothing a listener could ask about who wrote. */
  assert.equal(options.split("'ke-tidy'").length - 1, 1);
  assert.equal(options.split("'ke-seen'").length - 1, 1, 'the two things the page asks of the worker about the lines: each in its one place, as before');
});

/* ---------------------------------------------------------------- extension#83 */

/* extension#83 (extension#80, its comment 8100073635, point 2). A change of the queue is followed with what the page
   says about the saves that wait, and with nothing else. Before, it was followed with `init`, which starts
   connecting again when no code is waited for: a save pressed in another tab while this browser is not connected
   puts a save into the queue, and so a new code stood where "Refused" had been said (or that the code expired, or
   that none was got), with one more code asked of the core and nothing pressed on the page. Here: the places in
   the script that hold it. What a person sees is in tests/e2e/options-queue-change.test.mjs. */
test('a change of the queue is followed with what the page says about the saves that wait, and with nothing else: the listener for what is stored does not call `init` for it, it reads the connection and the queue, them alone, and hands them to the one function `init` hands them to as well; that function is the one place that draws what waits; the lines and the queue in one change are each drawn (extension#83)', () => {
  const options = read('options.ts');
  const listener = /\nchrome\.storage\.onChanged\.addListener\(\(changes, area\) => \{\n[\s\S]*?\n\}\);\n/.exec(options)?.[0] ?? '';
  const [, , whole = '', otherwise = '', alone = '', queue = '', closes = '', end = ''] = listener.split('\n').filter((l) => l.trim());
  /* `init`: for the connection and the address. The queue is not among the names */
  assert.equal(whole, "  if ('credential' in changes || 'device' in changes || 'server' in changes) void init();");
  assert.ok(!whole.includes('queue'), whole);
  assert.equal(listener.split('init').length - 1, 1, '`init` is named once in the listener: on that line');
  /* everything else: one block, in which the lines and the queue are each asked about by themselves. Neither shuts
     the other out, so a change that has both draws both, and `init` is not called for it */
  assert.deepEqual([otherwise, closes, end], ['  else {', '  }', '});']);
  assert.equal(alone, "    if ('notSaved' in changes) look((changes.notSaved.newValue as NotSaved[] | undefined) ?? []);");
  assert.equal(queue, "    if ('queue' in changes) void read('credential', 'queue').then(queueSays);");
  assert.ok(!/\belse\b/.test(alone + queue), 'two conditions side by side');
  /* the queue's line: one reading of what is stored, of the connection and the queue and of nothing else (which of
     the two places says what waits depends on whether this browser is connected); nothing is written, nothing is
     sent, and nothing of the side that connects or of the address is named */
  assert.deepEqual([...queue.matchAll(/\bread\(([^)]*)\)/g)].map((m) => m[1]), ["'credential', 'queue'"]);
  assert.ok(!/\binit\b|\bwrite\(|\bremove\(|sendMessage|startConnecting|serverAddress|mayReach|codeState|\bview\(|\bcurrent\b|\battempt\b|\bapi\.|\$\(|\bshow\(/.test(queue), queue);

  /* the one function: what it is handed, and its four lines (the comments between them left out).
     extension#85: it counts the saves in what is stored (lib/address.ts, `savesOf`), and asks of those what they
     wait for; before, it counted every entry of what is stored and asked of that */
  const says = /\nfunction queueSays\(stored: Pick<Stored, 'credential' \| 'queue'>\): void \{\n[\s\S]*?\n\}\n/.exec(options)?.[0] ?? '';
  assert.deepEqual(says.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => l.trim()), [
    "function queueSays(stored: Pick<Stored, 'credential' | 'queue'>): void {",
    '  const waits = savesOf(stored.queue); // extension#85: an entry that is not a save does not wait and is not counted',
    '  const waiting = waits.length;',
    "  show($('waiting-line'), !stored.credential && waiting ? t('opt_queued_connect', String(waiting)) : null);",
    "  show($('queued-line'), stored.credential && waiting ? t(waitsForCore(waits) ? 'opt_queued_busy' : 'opt_queued', String(waiting)) : null);",
    '}',
  ]);
  assert.ok(!/\bread\(|\bwrite\(|\bremove\(|storage|sendMessage|\binit\b|startConnecting/.test(says), 'the function is handed what is stored: it reads nothing, writes nothing, sends nothing and starts nothing');
  /* declared once; called by `init`, and handed to the listener's reading */
  assert.equal(options.split('function queueSays(').length - 1, 1, 'declared once');
  assert.equal(options.split('queueSays(').length - 1, 2, 'declared, and called by `init`');
  assert.equal(options.split('.then(queueSays)').length - 1, 1, 'and handed what the listener read');
  const init = options.slice(options.indexOf('async function init(): Promise<void> {'), options.indexOf('/* the stored state is the truth'));
  assert.ok(init.length > 500 && init.includes('\n  queueSays(stored); // the same: what waits is said whatever the connection is\n'), '`init` hands it what it read with the rest');
  assert.equal(init.split('queueSays(').length - 1, 1);
  /* it is where what waits is drawn, and nothing of that is anywhere else in the script: the two places, the three
     sentences, and the question what the queue waits for are each named once, in that function */
  for (const name of ["'waiting-line'", "'queued-line'", "'opt_queued_connect'", "'opt_queued_busy'", "'opt_queued'", 'waitsForCore(']) {
    assert.equal(options.split(name).length - 1, 1, `${name} in the script`);
    assert.equal(says.split(name).length - 1, 1, `${name} in the function`);
  }
  /* nothing else on the page comes from the queue: what is stored of it is looked into in that function alone */
  assert.equal(options.split('stored.queue').length - 1, 1, 'handed to the one function that picks the saves out of it (extension#85)');
  assert.equal(says.split('stored.queue').length - 1, 1, 'in the function');
  assert.ok(!/stored\.queue|\bwaiting\b/.test(init), '`init` itself takes nothing from the queue any more');
  /* the name of the stored queue in the script: read when the page is opened (with the rest), dropped with the
     lines when the address is changed, asked about and read in the listener, and in what the function is handed */
  assert.equal(options.split("'queue'").length - 1, 5);
  /* the page still never writes the queue, and the lines are still followed as they were */
  assert.ok(!/write\(\{[^}]*queue/.test(options));
  assert.equal(options.split('look(').length - 1, 4, 'declared, called by `init` and by the two listeners, as before');
});

/* ---------------------------------------------------------------- extension#81 */

/* extension#81, its third part (which cases: its comment 8099045909). A line whose time is later than now is not
   rewritten and is there, as a line that was left just now is; only a time later than now by more than seven days
   is rewritten to now. So a clock that was slow at one read takes no line away early when it is right again.
   Before (extension#73, its comment 8094122555) every time later than now was rewritten to the moment of the read.
   Here: the library at its edges. With a clock the case gives the worker and the page:
   tests/e2e/address-part.test.mjs. */
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;

test('a line whose time is later than now is left as it is and is there: later by a millisecond, by days, by exactly seven days; the list is the same list, so nothing is written. Later by more than seven days (a millisecond more is more): counted from the read, as a time that is not a number is (extension#81)', () => {
  const good = line('good', { at: NOW - 3 * DAY });
  const left: [what: string, at: number][] = [
    ['later by a millisecond', NOW + 1],
    ['later by an hour', NOW + HOUR],
    ['later by two days', NOW + 2 * DAY],
    ['later by a millisecond less than seven days', NOW + NOT_SAVED_MS - 1],
    ['later by exactly seven days: that is not more than seven days', NOW + NOT_SAVED_MS],
  ];
  for (const [what, at] of left) {
    const later = line('later', { at });
    const lines = [later, good];
    const before = JSON.stringify(lines);
    const got = keptAt(lines, NOW);
    assert.equal(got, lines, `${what}: the same list, so the caller writes nothing`);
    assert.ok(got[0] === later && got[0].at === at, `${what}: the record it was, with the time it had`);
    assert.equal(JSON.stringify(lines), before, what);
    /* it has its own time, and its own seven days from it: there a millisecond short of them, gone at them */
    assert.deepEqual(keptAt(lines, at + NOT_SAVED_MS - 1).map((l) => l.key), ['later'], `${what}: still there a millisecond short of seven days after its own time`);
    assert.deepEqual(keptAt(lines, at + NOT_SAVED_MS), [], `${what}: gone seven days after its own time`);
    /* read at its own time, and at any time between: the record it was */
    assert.equal(keptAt(lines, at)[0], later, what);
    assert.equal(keptAt(lines, NOW + 1)[0], later, what);
  }
  /* so a time that is wrong by less than seven days keeps its line up to seven days longer than a line may stay:
     accepted on extension#81 (comment 8099045909). At the edge: a millisecond short of fourteen days from now it
     is there, at fourteen days it is gone */
  const edge = [line('edge', { at: NOW + NOT_SAVED_MS })];
  assert.equal(keptAt(edge, NOW + 2 * NOT_SAVED_MS - 1), edge);
  assert.deepEqual(keptAt(edge, NOW + 2 * NOT_SAVED_MS), []);

  const rewritten: [what: string, at: number][] = [
    ['later by seven days and a millisecond', NOW + NOT_SAVED_MS + 1],
    ['later by eight days', NOW + 8 * DAY],
    ['later by a year', NOW + 365 * DAY],
  ];
  for (const [what, at] of rewritten) {
    const odd: NotSaved = { key: 'odd', title: 'A made-up page', url: 'https://example.com/reset?a=b', at };
    const got = keptAt([odd, good], NOW);
    /* not taken away at once: it is there, with the moment of the read as its time, and otherwise as it was */
    assert.deepEqual(got[0], { key: 'odd', title: 'A made-up page', url: 'https://example.com/reset?a=b', at: NOW }, what);
    assert.equal(got[1], good, `${what}: the other line keeps its own time`);
    assert.equal(got.length, 2);
    /* counted from the read, once: seven days from it */
    assert.equal(keptAt(got, NOW + DAY), got, `${what}: counted from the read, once`);
    assert.deepEqual(keptAt(got, NOW + NOT_SAVED_MS - 1).map((l) => l.key), ['odd'], `${what}: still there just short of seven days after the read`);
    assert.deepEqual(keptAt(got, NOW + NOT_SAVED_MS), [], `${what}: gone at the full seven days after the read`);
  }
  /* the edge is said by the one number that says seven days, in the one place that reads the lines */
  const lib = read('lib/notsaved.ts');
  assert.ok(lib.includes('      const at = Number.isFinite(line.at) && line.at - now <= NOT_SAVED_MS ? line.at : now;\n'));
  assert.ok(lib.includes('    .filter((line) => now - line.at < NOT_SAVED_MS);\n'), 'the seven days of a line, by its own time, are what they were');
  assert.ok(!/new URL|Date\.now|new Date/.test(lib), 'the library still has no clock of its own');
});

test('the clock of the computer is slow at one read and right at the next. Slow by two days, and slow by a millisecond less than seven days: both lines are still there, with the times they had, and the slow read had nothing to write. Slow by eight days: both lines are gone when the clock is right again, which is the accepted cost (extension#81, its comment 8099045909)', () => {
  /* two lines, left an hour and a minute before the true time, which is NOW */
  const lines = [line('an-hour-ago', { at: NOW - HOUR }), line('a-minute-ago', { at: NOW - MINUTE })];
  const before = JSON.stringify(lines);
  for (const [what, slowBy] of [['slow by two days', 2 * DAY], ['slow by a millisecond less than seven days', NOT_SAVED_MS - 1]] as const) {
    const atTheSlowRead = keptAt(lines, NOW - slowBy);
    assert.equal(atTheSlowRead, lines, `${what}: the same list at the slow read, so nothing is written`);
    const whenRight = keptAt(atTheSlowRead, NOW);
    assert.equal(whenRight, lines, `${what}: and the same list when the clock is right again`);
    assert.deepEqual(whenRight.map((l) => [l.key, l.at]), [['an-hour-ago', NOW - HOUR], ['a-minute-ago', NOW - MINUTE]], `${what}: both still there, with their own times`);
    /* each still goes seven days after it was left, by the right clock: not sooner, not later */
    assert.deepEqual(keptAt(whenRight, NOW - HOUR + NOT_SAVED_MS - 1).map((l) => l.key), ['an-hour-ago', 'a-minute-ago'], what);
    assert.deepEqual(keptAt(whenRight, NOW - HOUR + NOT_SAVED_MS).map((l) => l.key), ['a-minute-ago'], what);
    assert.deepEqual(keptAt(whenRight, NOW - MINUTE + NOT_SAVED_MS), [], what);
  }
  /* the edge, with a line left at the very moment of the read: a clock slow by exactly seven days leaves it as it
     is; slow by a millisecond more, it is counted from the slow read, and is gone when the clock is right again */
  const justNow = [line('just-now', { at: NOW })];
  assert.equal(keptAt(justNow, NOW - NOT_SAVED_MS), justNow, 'slow by exactly seven days: left as it is');
  assert.deepEqual(keptAt(justNow, NOW - NOT_SAVED_MS - 1).map((l) => [l.key, l.at]), [['just-now', NOW - NOT_SAVED_MS - 1]], 'slow by seven days and a millisecond: counted from the slow read');
  assert.deepEqual(keptAt(keptAt(justNow, NOW - NOT_SAVED_MS - 1), NOW), [], 'and gone when the clock is right again');

  /* slow by eight days: the accepted cost, pinned. Both lines are later than the slow now by more than seven days,
     so both are counted from the slow read; with the clock right again both have had their seven days */
  const slow = NOW - 8 * DAY;
  const atTheSlowRead = keptAt(lines, slow);
  assert.deepEqual(atTheSlowRead, [{ ...lines[0], at: slow }, { ...lines[1], at: slow }], 'slow by eight days: both have the slow now as their time, and are otherwise what they were');
  assert.deepEqual(atTheSlowRead.map((l) => Object.keys(l).join()), ['key,title,url,at', 'key,title,url,at']);
  assert.equal(keptAt(atTheSlowRead, slow + NOT_SAVED_MS - 1), atTheSlowRead, 'while the clock stays slow they stay');
  assert.deepEqual(keptAt(atTheSlowRead, NOW), [], 'slow by eight days: both lines are gone when the clock is right again');
  assert.equal(JSON.stringify(lines), before, 'the list handed in is not changed');
});
