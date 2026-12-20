/* extension#46: the reason of a save that was not saved is shown as it is.

   The sentence is the contract's "Not saved: {reason}". The reason is the core's own words, or this extension's, and
   it was put in with a string replace, which reads "$&", "$$", "$'" and "$`" in the text it puts in as marks of its
   own: a reason holding one of them came out garbled. Nothing was lost; only the sentence read wrong.

   What is expected is written out here ("Not saved: " and the reason, one after the other), never put together by
   the code under test. Every reason here is made up. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { SAVE_MESSAGES } from '../../src/generated/contract.ts';
import { sentence, sentenceInstead } from '../../src/lib/messages.ts';
import type { Bilingual, Lang, SharedRules } from '../../src/lib/types.ts';

const contract = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8'));
const rules = contract['x-shared-rules'] as SharedRules;

const LANGS: Lang[] = ['zh', 'en'];
/* the sentence, word for word as the contract has it, with the reason after it */
const NOT_SAVED: Record<Lang, (reason: string) => string> = {
  zh: (reason) => `没存入：${reason}`,
  en: (reason) => `Not saved: ${reason}`,
};
/* what a string replace reads in the text it puts in ("$1" and "$2" only when it looks for a pattern with groups;
   they are here because a reason may hold them all the same) */
const MARKS = ['$&', '$$', "$'", '$`', '$1', '$2'];
/* where the sentence comes from: what the core served, or the copy made from the contract when the extension was built */
const FROM: [string, SharedRules | undefined][] = [
  ['the rules the core served', rules],
  ['the copy made from the contract at build time', undefined],
];

const failed = (reason: string) => ({ type: 'failed', reason }) as const;

test('the sentence is the contract\'s, unchanged: "没存入：{reason}" and "Not saved: {reason}"', () => {
  const served = (rules.save_messages as Record<string, Bilingual>).failed;
  assert.deepEqual(served, { zh: '没存入：{reason}', en: 'Not saved: {reason}' });
  assert.deepEqual(SAVE_MESSAGES.failed, served);
});

for (const mark of MARKS) {
  test(`a reason that holds ${mark} is shown as it is, in Chinese and in English (extension#46)`, () => {
    const reasons: Record<Lang, string[]> = {
      zh: [mark, `编造的原因 ${mark} 在中间`, `${mark} 在开头`, `在结尾 ${mark}`, `连着两个 ${mark}${mark}`],
      en: [mark, `a made-up reason with ${mark} in the middle`, `${mark} at the start`, `at the end ${mark}`, `twice in a row ${mark}${mark}`],
    };
    for (const lang of LANGS) {
      for (const reason of reasons[lang]) {
        for (const [where, served] of FROM) {
          assert.equal(sentence(failed(reason), lang, served, SAVE_MESSAGES), NOT_SAVED[lang](reason), `${lang}, ${where}`);
        }
      }
    }
  });
}

test('a reason that holds all of them at once is shown as it is, in Chinese and in English (extension#46)', () => {
  const reasons: Record<Lang, string> = {
    zh: '编造的原因，里面有 $&、$$、$\'、$`、$1、$2。',
    en: 'A made-up reason with $& and $$ and $\' and $` and $1 and $2 in it.',
  };
  for (const lang of LANGS) {
    for (const [where, served] of FROM) {
      const shown = sentence(failed(reasons[lang]), lang, served, SAVE_MESSAGES);
      assert.equal(shown, NOT_SAVED[lang](reasons[lang]), `${lang}, ${where}`);
      for (const mark of MARKS) assert.ok(shown.includes(mark), `${lang}, ${where}: ${mark} is still there`);
      assert.ok(!shown.includes('{reason}'), `${lang}, ${where}: nothing of the sentence's own placeholder is left`);
      /* the same sentence when the save has something more to say: a failure is said by the sentence alone */
      assert.equal(sentenceInstead(failed(reasons[lang]), lang, served, SAVE_MESSAGES, { done: 'x', waiting: 'y', added: 'z' }), shown);
    }
  }
});

test('a reason without "$" reads as it did, word for word (extension#46)', () => {
  /* the sentences as they came out before this change, written out */
  const BEFORE: [Lang, string, string][] = [
    ['zh', '这个页面不是网页', '没存入：这个页面不是网页'],
    ['en', 'this is not a web page', 'Not saved: this is not a web page'],
    ['zh', '空间满了，放不下这张图片。', '没存入：空间满了，放不下这张图片。'],
    ['en', 'Your storage is full and this image will not fit.', 'Not saved: Your storage is full and this image will not fit.'],
    ['en', '', 'Not saved: '],
    ['zh', '', '没存入：'],
    ['en', 'costs 5 dollars, {braces} and a back\\slash', 'Not saved: costs 5 dollars, {braces} and a back\\slash'],
    ['en', '  spaces before and after  ', 'Not saved:   spaces before and after  '],
    ['zh', '第一行\n第二行', '没存入：第一行\n第二行'],
  ];
  for (const [lang, reason, whole] of BEFORE) {
    for (const [where, served] of FROM) assert.equal(sentence(failed(reason), lang, served, SAVE_MESSAGES), whole, `${lang}, ${where}`);
  }
});

test('a core that serves the sentence in other words still gets the reason as it is (extension#46)', () => {
  const newer = { ...rules, save_messages: { ...rules.save_messages, failed: { zh: '这次没存进去（{reason}）', en: 'It was not saved ({reason}).' } } } as SharedRules;
  assert.equal(sentence(failed('$& $$ $\' $` $1 $2'), 'zh', newer, SAVE_MESSAGES), '这次没存进去（$& $$ $\' $` $1 $2）');
  assert.equal(sentence(failed('$& $$ $\' $` $1 $2'), 'en', newer, SAVE_MESSAGES), 'It was not saved ($& $$ $\' $` $1 $2).');
});
