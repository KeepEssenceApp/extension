/* extension#31. A queued save that ended without being saved keeps a line on the options page until "Got it" is
   pressed on it, and the button keeps the mark "!" as long as a line is left. Here: what is kept of such a save,
   which saves leave a line, what a line shows, the words (the user-experience review's, word for word), and the
   places in the code that hold the rule together. The page and the mark themselves are in
   tests/e2e/not-saved-lines.test.mjs. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { leavesLine, lineOf, lineShows, NOT_SAVED_MAX, withLine, withoutLine } from '../../src/lib/notsaved.ts';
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

test('"Got it" takes one line away, the one of its key, and leaves the others where they were (extension#31)', () => {
  const lines = [line('a'), line('b'), line('c')];
  assert.deepEqual(withoutLine(lines, 'b').map((l) => l.key), ['a', 'c']);
  assert.equal(withoutLine(lines, 'not-there'), lines, 'a key that has no line changes nothing: the list is the same list');
  assert.deepEqual(withoutLine(withoutLine(withoutLine(lines, 'a'), 'c'), 'b'), []);
  assert.deepEqual(lines.map((l) => l.key), ['a', 'b', 'c'], 'the list handed in is not changed');
});

test('what a line shows: the title, as a link to the page; the address itself when there is no title; a title without an address is not a link (extension#31)', () => {
  assert.deepEqual(lineShows(line('a')), { text: 'Made-up a', href: 'https://made-up.invalid/a' });
  assert.deepEqual(lineShows({ key: 'b', url: 'https://made-up.invalid/b?x=1#y', at: NOW }), { text: 'https://made-up.invalid/b?x=1#y', href: 'https://made-up.invalid/b?x=1#y' }, 'the whole address, not its host');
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
  assert.ok(options.includes("|| 'notSaved' in changes)) void init();"), 'the page follows the stored lines');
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
  assert.equal(options.split("'notSaved'").length - 1, 3, 'read, dropped with the queue, followed: named nowhere else in the page');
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

test('no new permission: the manifest asks for what it asked for before (extension#31)', () => {
  const manifest = JSON.parse(read('manifest.json')) as Record<string, unknown>;
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'contextMenus', 'storage', 'notifications']);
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

test('README.md says what the extension keeps in the browser: the `storage` row of the table, whole, now with the title and the address of the saves that were not saved (extension#31)', () => {
  const text = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  /* the user-experience review's words for the row (extension#31 comment 8086481102), put here by program from that
     comment: what the row said before, and a clause at its end */
  const keeps = '存 KeepEssence 地址、这个浏览器的名称和凭据、从核心取来的共用规则、排着队的条目，以及没存进去的那几条的标题和地址（你点了「知道了」就删）';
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
