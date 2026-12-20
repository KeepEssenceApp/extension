import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { SAVE_MESSAGES } from '../../src/generated/contract.ts';
import { closed, langOf, led, sentence, sentenceInstead, toneOf, type Said } from '../../src/lib/messages.ts';
import type { Bilingual, SharedRules } from '../../src/lib/types.ts';

const contract = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8'));
const rules = contract['x-shared-rules'] as SharedRules;

test('the browser language picks zh or en', () => {
  assert.equal(langOf('zh-CN'), 'zh');
  assert.equal(langOf('zh-TW'), 'zh');
  assert.equal(langOf('en-GB'), 'en');
  assert.equal(langOf('fr'), 'en');
  assert.equal(langOf(undefined), 'en');
});

test('the generated fallback is the contract, word for word', () => {
  for (const key of ['saved', 'duplicate', 'saved_image_skipped_quota', 'saved_file_skipped_quota', 'queued_offline', 'failed', 'secret_like_question']) {
    assert.deepEqual(SAVE_MESSAGES[key], (rules.save_messages as Record<string, unknown>)[key]);
  }
});

test('what the core said is what is shown', () => {
  const o = { type: 'answered', result: { status: 'saved', message_key: 'saved', message: 'The core said this.' } } as const;
  assert.equal(sentence(o, 'en', rules, SAVE_MESSAGES), 'The core said this.');
  assert.equal(toneOf(o), 'saved');
});

test('a duplicate says so', () => {
  const o = { type: 'answered', result: { status: 'duplicate', message_key: 'duplicate', message: '' } } as const;
  assert.equal(sentence(o, 'zh', rules, SAVE_MESSAGES), '之前存过了，没有重复存。');
  assert.equal(sentence(o, 'en', rules, SAVE_MESSAGES), 'Already saved. Nothing was added.');
  assert.equal(toneOf(o), 'duplicate');
});

test('an answer without a message uses its key, then its status', () => {
  const quota = { type: 'answered', result: { status: 'saved', message_key: 'saved_image_skipped_quota', message: '' } } as const;
  assert.equal(sentence(quota, 'en', rules, SAVE_MESSAGES), 'Saved. The image was not stored: storage quota exceeded.');
  const unknown = { type: 'answered', result: { status: 'saved', message_key: 'a_key_from_the_future', message: '' } } as const;
  assert.equal(sentence(unknown, 'zh', rules, SAVE_MESSAGES), '已存入。');
});

test('queued says queued, never saved', () => {
  const s = sentence({ type: 'queued' }, 'zh', rules, SAVE_MESSAGES);
  assert.equal(s, '还没存入，排着队，联网后自动存入。');
  assert.ok(!s.startsWith('已存入'));
  assert.equal(sentence({ type: 'queued' }, 'en', undefined, SAVE_MESSAGES), 'Not saved yet. Queued, and it will be saved when you are back online.');
});

test('a failure says why', () => {
  assert.equal(sentence({ type: 'failed', reason: '这个页面不是网页' }, 'zh', rules, SAVE_MESSAGES), '没存入：这个页面不是网页');
  assert.equal(sentence({ type: 'failed', reason: 'this is not a web page' }, 'en', rules, SAVE_MESSAGES), 'Not saved: this is not a web page');
});

test('a save the core refuses because the storage has no room says "not saved" and the core\'s reason, never "saved"', () => {
  // A core of today answers such a save 400 with the reason as its message (the contract, `POST /v1/items`).
  const refused = { type: 'failed', reason: 'Your storage is full and this image will not fit.' } as const;
  assert.equal(sentence(refused, 'en', rules, SAVE_MESSAGES), 'Not saved: Your storage is full and this image will not fit.');
  assert.equal(sentence({ type: 'failed', reason: '空间满了，放不下这张图片。' }, 'zh', rules, SAVE_MESSAGES), '没存入：空间满了，放不下这张图片。');
  assert.equal(sentenceInstead(refused, 'en', rules, SAVE_MESSAGES, { added: 'Kept as one frame.' }), 'Not saved: Your storage is full and this image will not fit.');
  assert.equal(toneOf(refused), 'failed');
});

test('the question comes from the shared rules', () => {
  assert.equal(sentence({ type: 'ask' }, 'en', rules, SAVE_MESSAGES), 'This looks like a password or a credential. Save it anyway?');
  assert.equal(toneOf({ type: 'ask' }), 'ask');
});

test('rules served by a newer core win over the built-in copy', () => {
  const newer: SharedRules = { save_messages: { queued_offline: { zh: '新的说法。', en: 'New words.' } } };
  assert.equal(sentence({ type: 'queued' }, 'en', newer, SAVE_MESSAGES), 'New words.');
  assert.equal(sentence({ type: 'failed', reason: 'x' }, 'en', newer, SAVE_MESSAGES), 'Not saved: x');
});

/* QA #87: an image that was saved as its address says so, as it is: done once it happened, waiting while it waits */
const DONE = "Couldn't get this image, so its link was saved instead.";
// While it waits, only what the extension knows: the image could not be read and its link is what is queued. Whether
// the core saves it later is the core's answer then, so the sentence promises nothing (Project 7213889512).
const WAITING = "Couldn't get this image, so its link is queued instead.";
const ONE_FRAME = 'Only one frame of the animation was kept.';
const said = { done: DONE, waiting: WAITING };

test('the queued sentence in the locale files is the approved copy, and promises nothing about later', () => {
  const locale = (lang: string, key: string) => {
    const file = JSON.parse(readFileSync(new URL(`../../src/_locales/${lang}/messages.json`, import.meta.url), 'utf8')) as Record<string, { message: string }>;
    return file[key]?.message;
  };
  assert.equal(locale('zh_CN', 'queued_image_as_link'), '这张图片取不到，排队的是它的链接。');
  assert.equal(locale('en', 'queued_image_as_link'), WAITING);
  for (const text of [locale('zh_CN', 'queued_image_as_link'), locale('en', 'queued_image_as_link')]) {
    assert.ok(!/会改存|将存入|will be saved/.test(text ?? ''), 'the queue is not a promise that the core saves it');
  }
  // The sentence of a save that happened is unchanged.
  assert.equal(locale('zh_CN', 'saved_image_as_link'), '这张图片取不到，存入了它的链接。');
  assert.equal(locale('en', 'saved_image_as_link'), DONE);
});
const saved = { type: 'answered', result: { status: 'saved', message_key: 'saved', message: 'Saved.' } } as const;

test('a save that happened says what it was instead of the core\'s plain sentence', () => {
  assert.equal(sentenceInstead(saved, 'en', rules, SAVE_MESSAGES, said), DONE);
  assert.equal(sentenceInstead(saved, 'en', rules, SAVE_MESSAGES), 'Saved.');
});

test('a save that was already there keeps the core\'s sentence, which is then the true one', () => {
  const duplicate = { type: 'answered', result: { status: 'duplicate', message_key: 'duplicate', message: '' } } as const;
  assert.equal(sentenceInstead(duplicate, 'en', rules, SAVE_MESSAGES, said), 'Already saved. Nothing was added.');
});

test('a save that waits in the queue says what WILL be saved, after the queued sentence, never the words of a save that happened', () => {
  const queued = sentence({ type: 'queued' }, 'en', rules, SAVE_MESSAGES);
  const s = sentenceInstead({ type: 'queued' }, 'en', rules, SAVE_MESSAGES, said);
  assert.equal(s, `${queued} ${WAITING}`);
  assert.ok(s.startsWith('Not saved yet.'));
  assert.ok(!s.includes(DONE));
  assert.ok(!/was saved/.test(s));
  // Only the waiting part is used while it waits: a `done` without a `waiting` adds nothing to a queued save.
  assert.equal(sentenceInstead({ type: 'queued' }, 'en', rules, SAVE_MESSAGES, { done: DONE }), queued);
});

test('a save that did not happen says only why', () => {
  const failed = { type: 'failed', reason: 'the image is too large' } as const;
  assert.equal(sentenceInstead(failed, 'en', rules, SAVE_MESSAGES, said), sentence(failed, 'en', rules, SAVE_MESSAGES));
});

test('an animation that was kept as one frame says so after the core\'s sentence, only when the save happened and stored the picture', () => {
  const only = { added: ONE_FRAME };
  assert.equal(sentenceInstead(saved, 'en', rules, SAVE_MESSAGES, only), `Saved. ${ONE_FRAME}`);
  // Not to a save that waits, that was a duplicate, that failed, or whose picture was not stored (the quota answer).
  assert.equal(sentenceInstead({ type: 'queued' }, 'en', rules, SAVE_MESSAGES, only), sentence({ type: 'queued' }, 'en', rules, SAVE_MESSAGES));
  const duplicate = { type: 'answered', result: { status: 'duplicate', message_key: 'duplicate', message: '' } } as const;
  assert.equal(sentenceInstead(duplicate, 'en', rules, SAVE_MESSAGES, only), 'Already saved. Nothing was added.');
  const failed = { type: 'failed', reason: 'x' } as const;
  assert.equal(sentenceInstead(failed, 'en', rules, SAVE_MESSAGES, only), 'Not saved: x');
  const quota = { type: 'answered', result: { status: 'saved', message_key: 'saved_image_skipped_quota', message: '' } } as const;
  assert.equal(sentenceInstead(quota, 'en', rules, SAVE_MESSAGES, only), 'Saved. The image was not stored: storage quota exceeded.');
});

/* Over the storage quota a core used to save the item and name what it did not store (QA #87): a picture had
   `saved_image_skipped_quota`, any other file `saved_file_skipped_quota`. A core of today refuses that save instead (400, with
   the reason as its message), and this extension says "Not saved:" and that reason; tests/e2e holds that. The contract keeps
   the two keys and their sentences for clients released while the core still returned them, and the address of the core can
   be changed to one a person hosts, which may be older: so the table still has the two sentences and these cases still hold
   what is shown when one of the keys arrives. This extension saves pictures, never files, so it meets the second key only as
   a key it may not know; what it shows is then the core's own sentence. When a copy of the contract no longer lists the
   two keys, the first case below fails: that is the day these cases go. */
const QUOTA = {
  image: { zh: '已存入。图片没存入：超出存储配额。', en: 'Saved. The image was not stored: storage quota exceeded.' },
  file: { zh: '已存入。文件没存入：超出存储配额。', en: 'Saved. The file was not stored: storage quota exceeded.' },
};
const quotaAnswer = (key: string, message: string) => ({ type: 'answered', result: { status: 'saved', message_key: key, message, image_stored: false } }) as const;

test('over the storage quota a file says the file and an image keeps its sentence, in both languages, from the tables', () => {
  for (const key of ['saved_image_skipped_quota', 'saved_file_skipped_quota']) assert.ok((rules.save_messages as Record<string, unknown>)[key], `the contract still lists ${key}`);
  for (const lang of ['zh', 'en'] as const) {
    assert.equal(sentence(quotaAnswer('saved_file_skipped_quota', ''), lang, rules, SAVE_MESSAGES), QUOTA.file[lang]);
    assert.equal(sentence(quotaAnswer('saved_image_skipped_quota', ''), lang, rules, SAVE_MESSAGES), QUOTA.image[lang]);
    assert.equal(toneOf(quotaAnswer('saved_file_skipped_quota', '')), 'saved');
  }
});

test('a build that does not know saved_file_skipped_quota shows the core\'s own sentence, in both languages, with no frame sentence added', () => {
  // The tables of a build from before the key: neither the rules the core served nor the copy built in have it.
  const { saved_file_skipped_quota: _later, ...before } = rules.save_messages as Record<string, Bilingual | string>;
  const olderRules = { ...rules, save_messages: before } as SharedRules;
  for (const lang of ['zh', 'en'] as const) {
    const answer = quotaAnswer('saved_file_skipped_quota', QUOTA.file[lang]);
    assert.equal(sentence(answer, lang, olderRules, before), QUOTA.file[lang]);
    assert.equal(sentenceInstead(answer, lang, olderRules, before, { added: ONE_FRAME }), QUOTA.file[lang]);
    assert.equal(sentenceInstead(quotaAnswer('saved_image_skipped_quota', ''), lang, olderRules, before, { added: ONE_FRAME }), QUOTA.image[lang]);
  }
  // Even with nothing served and nothing built in, the core's sentence is what is said.
  assert.equal(sentence(quotaAnswer('saved_file_skipped_quota', QUOTA.file.zh), 'zh', undefined, {}), QUOTA.file.zh);
});

/* extension#39: the selection of a page that was saved before is sent by itself, and one sentence speaks for the page
   and the selection. The words here stand in for the locale's; tests/unit/words.test.ts holds those. */
const BOTH: Said = { done: 'PAGE THERE, TEXT SAVED.', same: 'BOTH THERE.', lead: (rest) => `PAGE THERE. ${rest}`, notSaved: (reason) => `PAGE THERE, TEXT NOT SAVED: ${reason}` };
const again = { type: 'answered', result: { status: 'duplicate', message_key: 'duplicate', message: 'Already saved. Nothing was added.' } } as const;

test('the selection of a page saved before: saved, it is said with the page in one sentence; there already, one sentence says both were (extension#39)', () => {
  assert.equal(sentenceInstead(saved, 'en', rules, SAVE_MESSAGES, BOTH), 'PAGE THERE, TEXT SAVED.');
  assert.equal(toneOf(saved), 'saved');
  assert.equal(sentenceInstead(again, 'en', rules, SAVE_MESSAGES, BOTH), 'BOTH THERE.');
  assert.equal(toneOf(again), 'duplicate');
  // neither is the core's sentence about one save, which would speak for the selection alone
  for (const o of [saved, again]) assert.notEqual(sentenceInstead(o, 'en', rules, SAVE_MESSAGES, BOTH), sentence(o, 'en', rules, SAVE_MESSAGES));
});

test('the selection of a page saved before: when it waits, the sentence that is said about any save that waits, with the lead before it; when it is not saved, a sentence of its own with the reason alone, not the core\'s "Not saved:" (extension#39)', () => {
  for (const lang of ['zh', 'en'] as const) {
    const queued = sentence({ type: 'queued' }, lang, rules, SAVE_MESSAGES);
    assert.equal(sentenceInstead({ type: 'queued' }, lang, rules, SAVE_MESSAGES, BOTH), `PAGE THERE. ${queued}`);
    const failed = { type: 'failed', reason: 'the storage has no room' } as const;
    // not saved: the sentence that is given the reason; the core's sentence for a failure ("Not saved: {reason}") is not in it
    assert.equal(sentenceInstead(failed, lang, rules, SAVE_MESSAGES, BOTH), 'PAGE THERE, TEXT NOT SAVED: the storage has no room');
    assert.ok(!sentenceInstead(failed, lang, rules, SAVE_MESSAGES, BOTH).includes(sentence(failed, lang, rules, SAVE_MESSAGES)));
    // a failure is not led: with a lead and no sentence of its own, and with neither, the core's sentence is said as for any save
    assert.equal(sentenceInstead(failed, lang, rules, SAVE_MESSAGES, { lead: (rest) => `PAGE THERE. ${rest}` }), sentence(failed, lang, rules, SAVE_MESSAGES));
    assert.equal(sentenceInstead(failed, lang, rules, SAVE_MESSAGES, { done: 'x', same: 'y' }), sentence(failed, lang, rules, SAVE_MESSAGES));
    // a save that waits is not given the sentence of one that was not saved
    assert.ok(!sentenceInstead({ type: 'queued' }, lang, rules, SAVE_MESSAGES, BOTH).includes('NOT SAVED'));
  }
  // the reason goes in as it is, whatever it holds: "$" followed by something is not a mark for anything here
  const odd = 'costs $& and $1 and $$ and $` and $\' more';
  assert.equal(sentenceInstead({ type: 'failed', reason: odd }, 'en', rules, SAVE_MESSAGES, BOTH), `PAGE THERE, TEXT NOT SAVED: ${odd}`);
  // never the words of a save that happened
  for (const o of [{ type: 'queued' }, { type: 'failed', reason: 'x' }] as const) {
    const s = sentenceInstead(o, 'en', rules, SAVE_MESSAGES, BOTH);
    assert.ok(!s.includes('TEXT SAVED') && !s.includes('BOTH THERE'), s);
  }
  // the question about what looks like a password is not led by anything
  assert.equal(sentenceInstead({ type: 'ask' }, 'en', rules, SAVE_MESSAGES, BOTH), sentence({ type: 'ask' }, 'en', rules, SAVE_MESSAGES));
});

test('a sentence is led only when something is to stand before it (extension#39)', () => {
  assert.equal(led(BOTH, 'Not saved.'), 'PAGE THERE. Not saved.');
  assert.equal(led(undefined, 'Not saved.'), 'Not saved.');
  assert.equal(led({ done: 'x', waiting: 'y', added: 'z' }, 'Not saved.'), 'Not saved.');
  // a save that carries no such part is said as before: a duplicate keeps the core's sentence, a failure says only why
  assert.equal(sentenceInstead(again, 'en', rules, SAVE_MESSAGES, { done: 'x', waiting: 'y' }), 'Already saved. Nothing was added.');
});

/* extension#44: the core's sentence, said after a colon, ends the sentence it is in: with one full stop, never two.
   The rule (the table on the ticket, comment 7880968992; the ellipsis from comment 7881262605): a full stop, a
   question mark, an exclamation mark or an ellipsis at its end is the end it has; without one it gets the full stop
   of the interface's language. */
test('a reason that has no full stop gets one, in the language of the interface (extension#44)', () => {
  assert.equal(closed('请求太多，请稍后再试', 'zh'), '请求太多，请稍后再试。');
  assert.equal(closed('Too many requests', 'en'), 'Too many requests.');
  // the mark follows the interface, as the words before the colon do
  assert.equal(closed('Too many requests', 'zh'), 'Too many requests。');
  // a bracket or a quotation mark at the end is not an end: the full stop comes after it
  assert.equal(closed('这段字存不了（编造的原因）', 'zh'), '这段字存不了（编造的原因）。');
  assert.equal(closed('It says “no”', 'en'), 'It says “no”.');
});

test('a reason that ends with an ellipsis is left as it is: "……", "…", and three dots (extension#44)', () => {
  for (const reason of ['还在处理……', '还在处理…', 'Still working…', 'Still working...', '它说「还在处理……」', 'It says “still working…”']) {
    for (const lang of ['zh', 'en'] as const) assert.equal(closed(reason, lang), reason, `${lang}: ${reason}`);
  }
  // an ellipsis in the middle is not the end
  assert.equal(closed('还在处理……请稍后再试', 'zh'), '还在处理……请稍后再试。');
  assert.equal(closed('Still working… try again later', 'en'), 'Still working… try again later.');
});

test('a reason that ends its sentence already is left as it is: never two full stops (extension#44)', () => {
  const ended = ['这段文字太长了。', '真的要存入吗？', '不行！', 'This text is too long.', 'Is it there?', 'No!', '全角的点．', 'It says “no.”', '它说「不行。」', '（编造的原因。）', 'A made-up reason (really.)', "It says 'no.'", 'It says "no."'];
  for (const reason of ended) for (const lang of ['zh', 'en'] as const) assert.equal(closed(reason, lang), reason, `${lang}: ${reason}`);
  // marks of the other language count too: nothing is piled on
  assert.equal(closed('The uploaded bytes have not arrived.', 'zh'), 'The uploaded bytes have not arrived.');
  assert.equal(closed('还没有收到上传的文件。', 'en'), '还没有收到上传的文件。');
});

test('space at the end of a reason is dropped, and no reason stays no reason (extension#44)', () => {
  assert.equal(closed('Too many requests. \n', 'en'), 'Too many requests.');
  assert.equal(closed('Too many requests \n', 'en'), 'Too many requests.');
  assert.equal(closed('  请求太多  ', 'zh'), '  请求太多。', 'only the end: what stands before it is the reason as it is');
  for (const none of ['', ' ', '\n\t']) assert.equal(closed(none, 'zh'), '', JSON.stringify(none));
  // what the reason holds is not read as anything: marks of String.replace stay as they are (extension#46)
  assert.equal(closed('A made-up reason with $& and $$ and $1 in it', 'en'), 'A made-up reason with $& and $$ and $1 in it.');
});
