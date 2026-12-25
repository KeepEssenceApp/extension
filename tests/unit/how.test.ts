import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { howLines } from '../../src/lib/how.ts';

// extension#24: what the options page says about how to save, with a keyboard shortcut and without one, in both
// languages, word for word. The words without a shortcut are the user-experience review's; punctuation and
// quotation marks count: one character changed here is a change of wording, and that needs a new ruling, not an edit.
// extension#39: the small line names the way as the browser's menu has it. The menu has "Extensions › Manage
// extensions", and "Keyboard shortcuts" is on the left of that page, not in the menu. In Chinese the two browsers
// name both places differently, so the one sentence gives Chrome's names, each with Edge's in brackets. The whole
// Chinese sentence is the user-experience review's (the ticket's comment 7877956771).
// extension#63: with text selected, a press saves that text as a page item, with the page's title and address. It
// does not save the page and the text, which is how the first sentence used to read. What a press does is as it
// was; the first sentence now says it. Chinese with a shortcut is the ticket's own sentence. English with a
// shortcut, both languages without one, and README.md's cell are the user-experience review's (the ticket's comment
// 8059113588): English says "in the toolbar", as this sentence did before, and has the curly apostrophe, not the
// "on the toolbar" and the straight one of the ticket's first text; without a shortcut it has no comma before
// "to save", so the clause that goes is ", or press $1," with the comma that closes it.
type Lang = 'en' | 'zh_CN';
const catalogue = (lang: Lang) =>
  JSON.parse(readFileSync(new URL(`../../src/_locales/${lang}/messages.json`, import.meta.url), 'utf8')) as Record<string, { message: string }>;
/** as the browser's own getMessage does for these entries: "$1" is where the one substitution goes */
const t = (lang: Lang) => {
  const messages = catalogue(lang);
  return (name: string, sub?: string) => (messages[name]?.message ?? name).split('$1').join(sub ?? '');
};

const WITH_A_KEY: Record<Lang, string> = {
  zh_CN: '点工具栏上的 KeepEssence 按钮，或按 Alt+Shift+S：存入当前网页。先选中一段文字再点，存的就是这一段，带着这一页的标题和地址。在网页、选中的文字、链接或图片上点右键：存入它。存入了、之前存过，或者没存入，页面右下角都会说一句。',
  en: 'Click the KeepEssence button in the toolbar, or press Alt+Shift+S, to save the page you are on. Select some text first and it saves just that text, with the page’s title and address. Right-click a page, selected text, a link or an image: it is saved. Saved, already saved, or not saved: one sentence at the bottom right of the page tells you.',
};
const WITHOUT_A_KEY: Record<Lang, { lead: string; hint: string }> = {
  zh_CN: {
    lead: '点工具栏上的 KeepEssence 按钮：存入当前网页。先选中一段文字再点，存的就是这一段，带着这一页的标题和地址。在网页、选中的文字、链接或图片上点右键：存入它。存入了、之前存过，或者没存入，页面右下角都会说一句。',
    hint: '快捷键还没设上。打开浏览器的「管理扩展程序」（Edge 是「管理扩展」），点左边的「键盘快捷键」（Edge 是「键盘快捷方式」），给它设一个。',
  },
  en: {
    lead: 'Click the KeepEssence button in the toolbar to save the page you are on. Select some text first and it saves just that text, with the page’s title and address. Right-click a page, selected text, a link or an image: it is saved. Saved, already saved, or not saved: one sentence at the bottom right of the page tells you.',
    hint: 'No keyboard shortcut is set. Open Extensions › Manage extensions in the browser menu, then choose Keyboard shortcuts on the left to set one.',
  },
};

test('with a shortcut, in Chinese: the sentence names the key as before, and there is no small line (extension#24)', () => {
  assert.deepEqual(howLines('Alt+Shift+S', t('zh_CN')), { lead: WITH_A_KEY.zh_CN, hint: null });
});

test('with a shortcut, in English: the sentence names the key as before, and there is no small line (extension#24)', () => {
  assert.deepEqual(howLines('Alt+Shift+S', t('en')), { lead: WITH_A_KEY.en, hint: null });
});

test('without a shortcut, in Chinese: the sentence does not mention one, and a small line says where to set one (extension#24)', () => {
  for (const none of [undefined, '']) assert.deepEqual(howLines(none, t('zh_CN')), WITHOUT_A_KEY.zh_CN);
  assert.ok(!WITHOUT_A_KEY.zh_CN.lead.includes('或按') && !WITHOUT_A_KEY.zh_CN.lead.includes('快捷键'));
});

test('without a shortcut, in English: the sentence does not mention one, and a small line says where to set one (extension#24)', () => {
  for (const none of [undefined, '']) assert.deepEqual(howLines(none, t('en')), WITHOUT_A_KEY.en);
  assert.ok(!/press|shortcut/i.test(WITHOUT_A_KEY.en.lead));
});

test('without a shortcut the sentence is the one with a shortcut less its clause: what follows is the same (extension#24)', () => {
  for (const [lang, clause] of [['zh_CN', '，或按 $1'], ['en', ', or press $1,']] as const) {
    const messages = catalogue(lang);
    const how = messages.opt_how?.message ?? '';
    assert.equal(how.split(clause).length, 2, `${lang}: the clause of the shortcut is in the sentence once`);
    assert.equal(messages.opt_how_nokey?.message, how.replace(clause, ''), lang);
  }
});

test('the small line no longer says the shortcuts are in the browser\'s menu (extension#39)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const hint = catalogue(lang).opt_how_nokey_hint?.message ?? '';
    assert.equal(hint, WITHOUT_A_KEY[lang].hint);
    assert.ok(!hint.includes('「扩展程序 › 键盘快捷键」') && !hint.includes('Extensions › Keyboard shortcuts'), lang);
  }
});

test('in Chinese the small line names both places as Chrome has them and, in brackets, as Edge has them, in one sentence for both browsers; the English one is as it was (extension#39)', () => {
  const zh = catalogue('zh_CN').opt_how_nokey_hint?.message ?? '';
  assert.equal(zh, '快捷键还没设上。打开浏览器的「管理扩展程序」（Edge 是「管理扩展」），点左边的「键盘快捷键」（Edge 是「键盘快捷方式」），给它设一个。');
  // each place by Chrome's name, then by Edge's, once
  for (const place of ['「管理扩展程序」（Edge 是「管理扩展」）', '「键盘快捷键」（Edge 是「键盘快捷方式」）']) assert.equal(zh.split(place).length, 2, place);
  // nothing is left of the sentence that named Chrome only, nor of the one that had one "里" inside another
  for (const old of ['扩展程序 ›', '再点左边的', '里，左边的', '里可以给它设一个']) assert.ok(!zh.includes(old), old);
  assert.equal(catalogue('en').opt_how_nokey_hint?.message, 'No keyboard shortcut is set. Open Extensions › Manage extensions in the browser menu, then choose Keyboard shortcuts on the left to set one.');
  assert.ok(!/Edge/.test(catalogue('en').opt_how_nokey_hint?.message ?? ''), 'the English sentence does not tell the browsers apart');
});

test('nothing is left of "or press: no shortcut set": no entry is put where the key goes (extension#24)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = catalogue(lang);
    for (const key of ['opt_how_nokey', 'opt_how_nokey_hint']) assert.ok(!(messages[key]?.message ?? '$1').includes('$1'), `${lang} ${key} takes no substitution`);
    assert.ok(!Object.values(messages).some((m) => m.message === '还没设快捷键' || m.message === 'no shortcut set'), `${lang}: the old fragment is gone`);
  }
});

test('nothing is left of "the page is saved, with the selected text": not in either catalogue, not in README.md (extension#63)', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  for (const old of ['一起存入', 'with the selected text when there is one', 'the current page is saved']) {
    for (const lang of ['zh_CN', 'en'] as const) assert.ok(!Object.values(catalogue(lang)).some((m) => m.message.includes(old)), `${lang}: ${old}`);
    assert.ok(!readme.includes(old), `README.md: ${old}`);
  }
});

test('in English both sentences say "in the toolbar" and have the curly apostrophe, as the user-experience review settled it (extension#63)', () => {
  for (const key of ['opt_how', 'opt_how_nokey']) {
    const said = catalogue('en')[key]?.message ?? '';
    assert.equal(said.split('in the toolbar').length, 2, `${key}: "in the toolbar", once`);
    assert.equal(said.split('’').length, 2, `${key}: the curly apostrophe, once`);
    assert.ok(!said.includes('on the toolbar') && !said.includes("'"), `${key}: not "on the toolbar", no straight apostrophe`);
  }
});

test('README.md, the row of the toolbar button: with text selected it is that text that is saved, in the settled words (extension#63)', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  const row = '| 点工具栏上的 KeepEssence 按钮，或按 `Alt+Shift+S`（Mac 上是 ⌥⇧S） | 当前网页：地址、标题。先选中一段文字再点，存的是这一段，带着这一页的标题和地址 |';
  assert.equal(readme.split(`\n${row}\n`).length, 2, 'the row is in README.md once, whole');
});
