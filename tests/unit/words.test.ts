import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { SAVE_MESSAGES } from '../../src/generated/contract.ts';
import { closed, led, sentence, sentenceInstead, withReason, type Said } from '../../src/lib/messages.ts';

// A6 (Cheney, 2026-11-26): the user is not told that tags exist. Nothing the extension shows
// (its name, its menus, its options page, its notifications, the sentences of saving) says 标签 or "tag".
// The browser's own "标签页" (a tab) is not a tag.
const mentionsTags = (text: string) => /标签(?!页)|\btags?\b/i.test(text);
const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');

test('no entry of the locale files mentions tags (A6)', () => {
  for (const lang of ['en', 'zh_CN']) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string; description?: string }>;
    assert.ok(Object.keys(messages).length > 0);
    for (const [key, entry] of Object.entries(messages)) {
      assert.ok(!mentionsTags(entry.message ?? ''), `${lang} ${key}: ${entry.message}`);
      assert.ok(!mentionsTags(entry.description ?? ''), `${lang} ${key} (description): ${entry.description}`);
    }
  }
});

test('the manifest and the options page do not mention tags (A6)', () => {
  const manifest = JSON.parse(read('manifest.json')) as Record<string, unknown>;
  for (const key of ['name', 'short_name', 'description', 'action', 'commands']) {
    assert.ok(!mentionsTags(JSON.stringify(manifest[key] ?? '')), `manifest ${key}`);
  }
  const html = read('options.html').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
  const text = html.replace(/<[^>]*>/g, ' ');
  assert.ok(!mentionsTags(text), 'options.html text');
  for (const match of html.matchAll(/\b(?:title|placeholder|aria-label|alt)="([^"]*)"/g)) assert.ok(!mentionsTags(match[1] ?? ''), `options.html attribute: ${match[1]}`);
});

test('no string the code shows mentions tags (A6)', () => {
  for (const file of ['background.ts', 'options.ts', 'page.ts', 'lib/messages.ts']) {
    const code = read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    for (const [literal] of code.matchAll(/(['"`])(?:(?!\1)[^\\\n]|\\.)*\1/g)) assert.ok(!mentionsTags(literal), `${file}: ${literal}`);
  }
});

test('the sentences of saving do not mention tags (A6)', () => {
  assert.ok(Object.keys(SAVE_MESSAGES).length > 0);
  assert.ok(!mentionsTags(JSON.stringify(SAVE_MESSAGES)));
});

// extension#17: the sentences the user-experience review settled, word for word. Punctuation, quotation marks and
// "$1" count: one character changed here is a change of wording, and that needs a new ruling, not an edit.
// The Chinese `opt_code_say` names the permission as the web app's Devices page does: 「管理」 (web src/i18n/zh.ts,
// "tier.manage"); if the web app renames it, this sentence follows.
// `opt_disconnect` was looked at in the same review and stays as it is.
// extension#44 (the user-experience review, comment 7881016136): `why_status` no longer shows the status and says what
// to do next; `opt_disconnect_failed` says after the core's reason that this browser is still connected.
const SETTLED: Record<string, { zh_CN: string; en: string }> = {
  opt_connected_hint: {
    zh_CN: '在 KeepEssence 的「设置 › 设备」里可以改名和撤掉。',
    en: 'Rename or revoke it in KeepEssence under Settings › Devices.',
  },
  not_connected: {
    zh_CN: '还没存入，排着队。这个浏览器还没接入，接入后自动存入。',
    en: 'Not saved yet, queued. This browser isn’t connected; it’ll be saved once you connect.',
  },
  opt_disconnect_hint: {
    zh_CN: '断开会撤掉这个浏览器，马上生效。',
    en: 'Disconnecting revokes this browser. It takes effect at once.',
  },
  why_status: {
    zh_CN: 'KeepEssence 那边出了点问题，过一会儿再试。',
    en: 'something went wrong at KeepEssence. Try again in a moment.',
  },
  opt_code_say: {
    zh_CN: '在一台有「管理」权限的设备上打开 KeepEssence，核对这个短码，点「允许」。',
    en: 'Open KeepEssence on a device with the Manage permission, check this code, and press Allow.',
  },
  opt_connected: {
    zh_CN: '已接入，这个浏览器叫「$1」。权限是只存入：它看不到你存入的任何内容。',
    en: 'Connected. This browser is called “$1”. Its permission is Save only: it cannot see anything you saved.',
  },
  opt_disconnect: { zh_CN: '断开', en: 'Disconnect' },
  opt_disconnect_failed: { zh_CN: '没断开：$1这个浏览器还接入着。', en: 'Not disconnected: $1 This browser is still connected.' },
};

test('the settled sentences are in both locale files word for word (extension#17)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, settled] of Object.entries(SETTLED)) assert.equal(messages[key]?.message, settled[lang], `${lang} ${key}`);
  }
});

// The web app calls it a permission. The contract's field is still named `tier`; that name is code, never shown.
const saysTier = (text: string) => /\btiers?\b/i.test(text);

test('nothing the English interface shows says "tier" (extension#17)', () => {
  const messages = JSON.parse(read('_locales/en/messages.json')) as Record<string, { message?: string }>;
  assert.ok(Object.keys(messages).length > 0);
  for (const [key, entry] of Object.entries(messages)) assert.ok(!saysTier(entry.message ?? ''), `en ${key}: ${entry.message}`);
  const html = read('options.html').replace(/<(script|style)[\s\S]*?<\/\1>/g, '');
  assert.ok(!saysTier(html.replace(/<[^>]*>/g, ' ')), 'options.html text');
  for (const match of html.matchAll(/\b(?:title|placeholder|aria-label|alt)="([^"]*)"/g)) assert.ok(!saysTier(match[1] ?? ''), `options.html attribute: ${match[1]}`);
});

// extension#13, extension#14: what is said when a save waits because KeepEssence was reached and could not take it just
// now (5xx, 429, or 409 while it still works on the same key): one sentence in the page for all three, and the options
// page's line for a queue that does not wait for the network or the connection; and what is said when such a save is
// given up at the sixth 409 in a row. The words are the user-experience review's, on extension#13: `queued_busy` and
// `gave_up_busy_unnamed` from comment 7865129796, `opt_queued_busy` from comment 7864967568 (its "N" is "$1" here, where
// the number goes; extension#31: its English wording is now that of extension#13's comment 7865428585, "they" for one
// item was wrong, the Chinese is as it was). extension#39: a save that is given up is now named in the sentence (`gave_up_busy`, held further
// down). A save that has nothing to be named by gets `gave_up_busy_unnamed`, whose words are now those of
// extension#39's comment 7877956771: such a save was not pressed on a web page, so the sentence of extension#13,
// which sent the reader back to "that page", was not true of it.
const BUSY_WORDS: Record<string, { zh_CN: string; en: string }> = {
  queued_busy: {
    zh_CN: '还没存入，排着队。KeepEssence 那边这会儿有点忙，好了就自动存入，不用再点。',
    en: 'Not saved yet, queued. KeepEssence is busy right now; it’ll be saved automatically as soon as it can. No need to press again.',
  },
  gave_up_busy_unnamed: {
    zh_CN: '有一条没存入。KeepEssence 那边一直没处理完，请再存一次。',
    en: 'One item wasn’t saved. KeepEssence didn’t finish in time. Please save it again.',
  },
  opt_queued_busy: { zh_CN: '有 $1 条排着队，会自动存入。', en: '$1 queued, to be saved automatically.' },
};

test('the sentences for a save that waits because KeepEssence is busy are in both locale files word for word (extension#13, extension#14)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, words] of Object.entries(BUSY_WORDS)) assert.equal(messages[key]?.message, words[lang], `${lang} ${key}`);
    // the line for a queue that waits for the network or the connection stays as it was
    assert.equal(messages.opt_queued?.message, lang === 'zh_CN' ? '有 $1 条排着队，联网并接入后自动存入。' : '$1 queued. They will be saved when you are online and connected.');
    // none of this extension's own words names the header a save is sent with: that is the core's and the code's word
    for (const [key, m] of Object.entries(messages)) assert.ok(!/idempotency/i.test(m.message ?? ''), `${lang} ${key}`);
  }
});

// extension#29: what is said when a save that was just pressed got a 2xx that is not KeepEssence's answer (something
// else answered in its place), and so waits in the queue. One sentence, whatever came back. The words are the
// user-experience review's, on extension#29, comment 7865800621. The options page's line for it is the one above
// (`opt_queued_busy`), and a queued save that is sent again says nothing.
const NOT_CORE_WORDS = {
  zh_CN: '还没存入，排着队。现在连不上 KeepEssence，连上后自动存入，不用再点。',
  en: 'Not saved yet, queued. KeepEssence can’t be reached right now; it’ll be saved automatically once it can. No need to press again.',
};

test('the sentence for a save that waits because the answer was not KeepEssence\'s is in both locale files word for word (extension#29)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    assert.equal(messages.queued_not_core?.message, NOT_CORE_WORDS[lang], lang);
    // it is a sentence of its own: neither of the two that were there says it
    assert.notEqual(messages.queued_not_core?.message, messages.queued_busy?.message);
    assert.ok(!/应答|服务器|\bserver\b|\bresponse\b/i.test(messages.queued_not_core?.message ?? ''), lang);
    // the sentence that was first settled ended with a hint about signing in to the network; that hint was withdrawn
    // (same comment), and none of this extension's words carries it
    for (const [key, m] of Object.entries(messages)) assert.ok(!/先登录|登录后就好|sign in first/i.test(m.message ?? ''), `${lang} ${key}`);
  }
});

// extension#39: what the options page says the extension asks the browser for. Loaded unpacked, the browser lists
// nothing when the extension is installed, so the page says what the extension asks for, not what the browser lists.
// One sentence of `opt_privacy` changed, its last; what stands before it is as it was. The words are the
// user-experience review's, taken from the ticket by program.
const ASKS_FOR = {
  zh_CN: '它向浏览器要了两样：读写 keepessence.app 上的数据（那是你的 KeepEssence）、显示通知。只有改成自己架设的地址时，浏览器才会问你一次。',
  en: 'It asks the browser for two things: reading and changing your data on keepessence.app (that is your KeepEssence), and showing notifications. The browser asks you only once, if you change the address to one you host yourself.',
};

test('the options page says what the extension asks the browser for, in both locale files word for word (extension#39)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    const privacy = messages.opt_privacy?.message ?? '';
    assert.ok(privacy.endsWith(ASKS_FOR[lang]), lang);
    // what stands before it is as it was
    assert.ok(privacy.startsWith(lang === 'zh_CN' ? '这个扩展只在你点它的时候工作。' : 'This extension works only when you press it. '), lang);
    assert.ok(privacy.slice(0, -ASKS_FOR[lang].length).endsWith(lang === 'zh_CN' ? '它也看不到你存入过的东西。' : 'It cannot see what you saved before. '), lang);
    // nothing the extension shows says that the browser lists something at install, or that it does not ask again
    for (const [key, m] of Object.entries(messages)) assert.ok(!/安装时浏览器|之后不再问|When you install it|does not ask again/i.test(m.message ?? ''), `${lang} ${key}`);
  }
});

// extension#39: on a page that was saved before, a press with text selected saves the selection by itself and says
// one sentence about both. The words are the user-experience review's, taken from the ticket by program. The third
// (the ticket's comment 7877956771) stands before the sentence of a selection that waits, and says that what follows
// is about the selected text: the page was saved, the text was not ("$1" is where that sentence goes). The fourth
// (comment 7878056851) is the sentence of a selection that was not saved ("$1" is where the reason goes).
const SELECTION_WORDS = {
  page_dup_text_saved: { zh_CN: '这一页之前存过了。选中的文字另存了一条。', en: 'This page was already saved. The selected text was saved as a new item.' },
  page_dup_text_dup: { zh_CN: '这一页和选中的文字之前都存过了，没有重复存。', en: 'This page and the selected text were already saved. Nothing was added.' },
};
const PAGE_THEN = { zh_CN: '这一页之前存过了。选中的文字：$1', en: 'This page was already saved. Your selected text: $1' };
const TEXT_NOT_SAVED = { zh_CN: '这一页之前存过了。选中的文字没存入：$1', en: 'This page was already saved. Your selected text wasn’t saved: $1' };

test('the sentences for a selection on a page that was saved before are in both locale files word for word (extension#39)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, words] of Object.entries(SELECTION_WORDS)) assert.equal(messages[key]?.message, words[lang], `${lang} ${key}`);
    assert.equal(messages.page_dup_then?.message, PAGE_THEN[lang], lang);
    assert.equal(messages.page_dup_text_failed?.message, TEXT_NOT_SAVED[lang], lang);
    for (const key of ['page_dup_then', 'page_dup_text_failed']) assert.ok((messages[key]?.message ?? '').endsWith('$1') && (messages[key]?.message ?? '').split('$1').length === 2, `${lang} ${key}: the rest goes in once, at the end`);
    // both whole sentences begin with the page, as the half sentence does in Chinese; none of them says "tag"
    for (const key of ['page_dup_text_saved', 'page_dup_text_dup', 'page_dup_then', 'page_dup_text_failed']) assert.ok(!mentionsTags(messages[key]?.message ?? ''), `${lang} ${key}`);
    // the sentence for the other way of doing it (say that the selection was not saved, and to right-click it) is not
    // among the words: the selection is saved
    for (const [key, m] of Object.entries(messages)) assert.ok(!/选中的文字没有另存|The selected text was not saved/.test(m.message ?? ''), `${lang} ${key}`);
  }
});

/* extension#39 (comment 7877956771): every sentence that comes out when the selection of a page that was saved before
   did not go in now, whole, as a person reads it. They are put together here as the extension does it (background.ts,
   `pageWasSaved`; lib/messages.ts for which sentence is used when). Seven come out:
     the selection waits (four): the locale's `page_dup_then`, with the sentence that is said of any save that waits
       where "$1" is: offline, the core busy, an answer that is not the core's, this browser not connected;
     the selection was not saved (three): the locale's `page_dup_text_failed`, with the reason alone where "$1" is:
       the core gave no reason, the queue is full, the core gave a reason. The core's sentence for a failure,
       "Not saved: {reason}", is not used there (comment 7878056851); the contract and the core are as they were.
   The reasons are the ones the extension has; the last one stands for a reason the core gave, and is made up.
   A save that was given up is not among them: nothing is put before its sentence (the case after this one). */
const JOINED = {
  zh_CN: {
    offline: '这一页之前存过了。选中的文字：还没存入，排着队，联网后自动存入。',
    busy: '这一页之前存过了。选中的文字：还没存入，排着队。KeepEssence 那边这会儿有点忙，好了就自动存入，不用再点。',
    notCore: '这一页之前存过了。选中的文字：还没存入，排着队。现在连不上 KeepEssence，连上后自动存入，不用再点。',
    notConnected: '这一页之前存过了。选中的文字：还没存入，排着队。这个浏览器还没接入，接入后自动存入。',
    queueFull: '这一页之前存过了。选中的文字没存入：排着队的太多了，先联网让它们存入。',
    status: '这一页之前存过了。选中的文字没存入：KeepEssence 那边出了点问题，过一会儿再试。',
    coreReason: '这一页之前存过了。选中的文字没存入：这段文字太长了。',
  },
  en: {
    offline: 'This page was already saved. Your selected text: Not saved yet. Queued, and it will be saved when you are back online.',
    busy: 'This page was already saved. Your selected text: Not saved yet, queued. KeepEssence is busy right now; it’ll be saved automatically as soon as it can. No need to press again.',
    notCore: 'This page was already saved. Your selected text: Not saved yet, queued. KeepEssence can’t be reached right now; it’ll be saved automatically once it can. No need to press again.',
    notConnected: 'This page was already saved. Your selected text: Not saved yet, queued. This browser isn’t connected; it’ll be saved once you connect.',
    queueFull: 'This page was already saved. Your selected text wasn’t saved: too many are queued; go online so they can be saved.',
    status: 'This page was already saved. Your selected text wasn’t saved: something went wrong at KeepEssence. Try again in a moment.',
    coreReason: 'This page was already saved. Your selected text wasn’t saved: This text is too long.',
  },
};

test('a selection on a page that was saved before, when it waits or is not saved: each whole sentence, in Chinese and in English (extension#39)', () => {
  for (const [locale, lang] of [['zh_CN', 'zh'], ['en', 'en']] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    /* as the browser's own getMessage does for these entries: "$1" is where the one substitution goes */
    const t = (key: string, sub = '') => (messages[key]?.message ?? key).split('$1').join(sub);
    const said: Said = { done: t('page_dup_text_saved'), same: t('page_dup_text_dup'), lead: (rest) => t('page_dup_then', rest), notSaved: (reason) => t('page_dup_text_failed', reason) };
    const notSaved = (reason: string) => sentenceInstead({ type: 'failed', reason }, lang, undefined, SAVE_MESSAGES, said);
    const whole = {
      offline: sentenceInstead({ type: 'queued' }, lang, undefined, SAVE_MESSAGES, said),
      busy: led(said, t('queued_busy')),
      notCore: led(said, t('queued_not_core')),
      notConnected: led(said, t('not_connected')),
      queueFull: notSaved(t('why_queue_full')),
      status: notSaved(t('why_status')),
      coreReason: notSaved(locale === 'zh_CN' ? '这段文字太长了。' : 'This text is too long.'),
    };
    assert.deepEqual(whole, JOINED[locale]);
    // no two colons in a row: the core's "Not saved:" is not said after "Your selected text:"
    for (const s of Object.values(whole)) assert.ok(!/：没存入：|: Not saved:/.test(s), s);
    // a selection that was not saved says so in words; one that waits says that it is not saved yet
    for (const s of [whole.queueFull, whole.status, whole.coreReason]) assert.ok(s.includes(locale === 'zh_CN' ? '选中的文字没存入：' : 'Your selected text wasn’t saved: '), s);
    for (const s of [whole.offline, whole.busy, whole.notCore, whole.notConnected]) assert.ok(s.includes(locale === 'zh_CN' ? '选中的文字：还没存入，排着队' : 'Your selected text: Not saved yet'), s);
    // the same refusal of a save that stands by itself is said as ever, with the core's "Not saved:"
    const alone = { type: 'failed', reason: t('why_status') } as const;
    assert.equal(sentenceInstead(alone, lang, undefined, SAVE_MESSAGES), locale === 'zh_CN' ? '没存入：KeepEssence 那边出了点问题，过一会儿再试。' : 'Not saved: something went wrong at KeepEssence. Try again in a moment.');
    assert.equal(sentenceInstead(alone, lang, undefined, SAVE_MESSAGES, { done: 'x', waiting: 'y' }), sentence(alone, lang, undefined, SAVE_MESSAGES));
  }
});

/* extension#39 (comment 7878093079): a save that was given up is said by itself, whatever save it was. It is a
   notification, minutes after the press; "this page was already saved" before it would only confuse. So the sentence
   is `gave_up_busy` with the name, or `gave_up_busy_unnamed`, whole, and nothing of the two sentences about a page
   that was saved before stands in front of it. */
test('a save that was given up is said by itself: nothing about the page having been saved before is put in front of it, in Chinese and in English (extension#39)', async () => {
  const { nameOf } = await import('../../src/lib/items.ts');
  const background = read('background.ts');
  const gaveUp = background.slice(background.indexOf('const gaveUp = '), background.indexOf('};', background.indexOf('const gaveUp = ')));
  assert.match(gaveUp, /^const gaveUp = \(tabId: number \| undefined, entry: PendingSave\) => \{/, 'it is not handed anything to say besides');
  assert.ok(gaveUp.includes("say(tabId, 'failed', name ? t('gave_up_busy', name) : t('gave_up_busy_unnamed'))") && !gaveUp.includes('led(') && !gaveUp.includes('said'), gaveUp);
  assert.ok(background.includes("case 'gave_up':\n      return gaveUp(tabId, entry);\n"), 'the press that ends so says it the same way');
  // the selection of a page, as it is sent by itself: what is said when it is given up, whole
  const selection = { kind: 'text', text: 'made-up words', url: 'https://example.com/a', title: '把定时任务做成幂等的七种写法' } as const;
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    const t = (key: string, sub = '') => (messages[key]?.message ?? key).split('$1').join(sub);
    const name = nameOf(selection);
    const whole = name ? t('gave_up_busy', name) : t('gave_up_busy_unnamed');
    assert.equal(whole, locale === 'zh_CN' ? '「把定时任务做成幂等的七种写法」没存入。KeepEssence 那边一直没处理完。回到那一页，再存一次。' : '“把定时任务做成幂等的七种写法” wasn’t saved. KeepEssence didn’t finish in time. Go back to that page and save it again.');
    for (const s of [whole, t('gave_up_busy_unnamed')]) for (const key of ['page_dup_then', 'page_dup_text_failed']) assert.ok(!s.startsWith(t(key).slice(0, 8)), `${locale}: ${s}`);
  }
});

/* extension#39 (comment 7877956771, its fourth point): the English sentences this ticket added or changed have the
   curly apostrophes and quotation marks of every other English sentence of the extension. Two of them were written
   on the ticket with straight ones, typed by hand; the review asked for the curly ones. Only this ticket's
   sentences are looked at here. */
const OF_THIS_TICKET = ['page_dup_text_saved', 'page_dup_text_dup', 'page_dup_then', 'page_dup_text_failed', 'gave_up_busy', 'gave_up_busy_unnamed', 'not_web', 'opt_how_nokey_hint', 'opt_queued_connect', 'opt_privacy'];

test('the sentences of this ticket have no straight apostrophe and no straight quotation mark; the English ones have the curly ones (extension#39)', () => {
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    for (const key of OF_THIS_TICKET) {
      const message = messages[key]?.message ?? '';
      assert.ok(message, `${locale} ${key}`);
      assert.ok(!/['"]/.test(message), `${locale} ${key}: ${message}`);
    }
  }
  const en = JSON.parse(read('_locales/en/messages.json')) as Record<string, { message?: string }>;
  assert.equal(en.gave_up_busy?.message, '“$1” wasn’t saved. KeepEssence didn’t finish in time. Go back to that page and save it again.');
  assert.equal(en.gave_up_busy_unnamed?.message, 'One item wasn’t saved. KeepEssence didn’t finish in time. Please save it again.');
  assert.equal((en.not_web?.message ?? '').split('’').length - 1, 3, 'can’t, browser’s, can’t');
});

// extension#39: a press before this browser is connected puts the save in the queue and opens the options page. The
// page says so at the top of the card that connects, under its title, as a sentence of the body's size; the small
// grey line at the bottom of that card is no longer what says it. The words are the user-experience review's, taken
// from the ticket by program ("$1" is the number that wait).
const WAITS_TO_CONNECT = {
  zh_CN: '有 $1 条还没存入，排着队。接入后自动存入，不用再点。',
  en: '$1 queued, not saved yet. Once you connect, they’ll be saved automatically. No need to press again.',
};

test('the sentence for saves that wait for this browser to be connected is in both locale files word for word, and the options page has it at the top of the card (extension#39)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    assert.equal(messages.opt_queued_connect?.message, WAITS_TO_CONNECT[lang], lang);
    assert.equal((messages.opt_queued_connect?.message ?? '').split('$1').length, 2, `${lang}: the number goes in once`);
    // the two lines of a browser that is connected are as they were
    assert.equal(messages.opt_queued_busy?.message, lang === 'zh_CN' ? '有 $1 条排着队，会自动存入。' : '$1 queued, to be saved automatically.');
    assert.equal(messages.opt_queued?.message, lang === 'zh_CN' ? '有 $1 条排着队，联网并接入后自动存入。' : '$1 queued. They will be saved when you are online and connected.');
  }
  const html = read('options.html');
  // right under the card's title, before any of its three views, and not in the small grey size
  assert.match(html, /<section class="card" id="connection"[^>]*>\s*<h2 data-i18n="opt_connect"><\/h2>\s*<p id="waiting-line" role="status" hidden><\/p>\s*<div id="view-connected"/);
  // the small line at the bottom of the view that connects is gone: in that state the sentence above says it
  assert.ok(!html.includes('connect-queued-line') && !read('options.ts').includes('connect-queued-line'));
  // the small line of a browser that is connected stays where it was
  assert.match(html, /<p id="queued-line" class="hint" hidden><\/p>/);
});

// extension#39: what is said when what was pressed on cannot be saved because its address is not a web address. It
// was "Not saved: this is not a web page"; it is now a sentence of its own that says which pages those are. It is
// said on a file on this computer too (tests/unit/items.test.ts), so it is the wording that names the file. The words
// are the user-experience review's, taken from the ticket's comment by program; the apostrophes are the curly ones
// of every other English sentence here (the review, comment 7877956771: the straight ones were typed by hand).
const CANNOT_BE_SAVED = {
  zh_CN: '这一页存不了。浏览器自己的页面（比如新标签页、设置、电脑上的文件）不能存入。',
  en: 'This page can’t be saved. The browser’s own pages, such as a new tab, settings or a file on this computer, can’t be saved.',
};

test('the sentence for a page that cannot be saved is in both locale files word for word (extension#39)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    assert.equal(messages.not_web?.message, CANNOT_BE_SAVED[lang], lang);
    assert.ok(!mentionsTags(messages.not_web?.message ?? ''), lang);
    // the reason it used to be given as is gone, and nothing else says it
    assert.equal(messages.why_not_web, undefined, lang);
    for (const [key, m] of Object.entries(messages)) assert.ok(!/这个页面不是网页|this is not a web page/i.test(m.message ?? ''), `${lang} ${key}`);
  }
  // it is this extension's own whole sentence: it is not put after the core's "Not saved:"
  assert.ok(!read('background.ts').includes("'why_not_web'"));
});

// extension#39: a save that is given up says which one it was. It is said ten minutes or more after the press, as a
// notification, and "Not saved." alone did not say what. The words are the user-experience review's, taken from the
// ticket's comment by program ("$1" is where the name goes: the title of the page, cut at 30 characters; without a
// title, the host of the address; tests/unit/items.test.ts holds how the name is made). The quotation marks and the
// apostrophes are the curly ones of every other English sentence here (comment 7877956771).
const GAVE_UP = {
  zh_CN: '「{标题}」没存入。KeepEssence 那边一直没处理完。回到那一页，再存一次。',
  en: '“{title}” wasn’t saved. KeepEssence didn’t finish in time. Go back to that page and save it again.',
};

test('the sentence for a save that was given up names it, in both locale files word for word: a long title is cut, and without a title it is the host (extension#39)', async () => {
  const { nameOf } = await import('../../src/lib/items.ts');
  const long = { kind: 'link', url: 'https://example.com/a', title: '把定时任务做成幂等的七种写法，以及它们各自在什么时候会出错呢，附一张对照表' } as const;
  const bare = { kind: 'link', url: 'https://example.com/a/made-up/path' } as const;
  for (const [lang, name] of [['zh_CN', '{标题}'], ['en', '{title}']] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    assert.equal(messages.gave_up_busy?.message, GAVE_UP[lang].replace(name, '$1'), lang);
    /* as the browser's own getMessage does for this entry: "$1" is where the one substitution goes */
    const said = (request: Parameters<typeof nameOf>[0]) => (messages.gave_up_busy?.message ?? '').split('$1').join(nameOf(request));
    assert.equal(said(long), GAVE_UP[lang].replace(name, '把定时任务做成幂等的七种写法，以及它们各自在什么时候会出错呢…'), `${lang}: a title of more than 30 characters is cut`);
    assert.equal(said(bare), GAVE_UP[lang].replace(name, 'example.com'), `${lang}: without a title, the host of the address`);
    assert.ok(!/idempotency/i.test(messages.gave_up_busy?.message ?? '') && !mentionsTags(messages.gave_up_busy?.message ?? ''), lang);
  }
});

/* extension#44: what cannot be saved says its own reason, not the sentence about the browser's own pages: a web page
   whose address is too long, a link that is not a web address, a link whose web address is too long. The words are
   the ticket's (the first two) and the user-experience review's (the third, comment 7881016136), taken by program. */
const OWN_REASON = {
  page_too_long: { zh_CN: '这一页存不了：它的地址太长了。', en: 'This page can’t be saved: its address is too long.' },
  link_not_web: { zh_CN: '这个链接存不了：它不是网页的地址。', en: 'This link can’t be saved: it isn’t a web address.' },
  link_too_long: { zh_CN: '这个链接存不了：它的地址太长了。', en: 'This link can’t be saved: its address is too long.' },
};

test('a page whose address is too long, a link that is not a web address and a link whose address is too long have their own sentences, in both locale files word for word (extension#44)', () => {
  for (const lang of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, words] of Object.entries(OWN_REASON)) {
      assert.equal(messages[key]?.message, words[lang], `${lang} ${key}`);
      assert.ok(!mentionsTags(messages[key]?.message ?? ''), `${lang} ${key}`);
      assert.ok(!/['"]/.test(messages[key]?.message ?? ''), `${lang} ${key}: no straight apostrophe or quotation mark`);
      assert.notEqual(messages[key]?.message, messages.not_web?.message, `${lang} ${key}: not the sentence about the browser's own pages`);
    }
    // the sentence about the browser's own pages is as it was
    assert.equal(messages.not_web?.message, CANNOT_BE_SAVED[lang], lang);
  }
  /* which sentence the background says: the one named as the reason is (lib/items.ts, `NoSave`), whole, and not after
     the core's "Not saved:" */
  const background = read('background.ts');
  assert.ok(background.includes("const cannotSave = (tabId: number | undefined, why: NoSave) => say(tabId, 'failed', t(why));"));
  assert.ok(read('lib/items.ts').includes("export type NoSave = 'not_web' | 'page_too_long' | 'link_not_web' | 'link_too_long';"));
});

test('taking a device away is said with 撤掉 in the Chinese interface, nowhere with 撤销 (extension#44)', () => {
  const messages = JSON.parse(read('_locales/zh_CN/messages.json')) as Record<string, { message?: string }>;
  for (const [key, m] of Object.entries(messages)) assert.ok(!(m.message ?? '').includes('撤销'), `zh_CN ${key}: ${m.message}`);
  assert.ok((messages.opt_connected_hint?.message ?? '').includes('撤掉') && (messages.opt_disconnect_hint?.message ?? '').includes('撤掉'));
});

test('the README speaks of taking a device away with 撤掉 too, nowhere with 撤销 (extension#44)', () => {
  const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
  assert.ok(!readme.includes('撤销'));
  /* its paragraph about connecting: "Disconnect", the devices page, and what happens after */
  for (const said of ['「断开」会撤掉这个浏览器', '也可以改名和撤掉', '被撤掉后']) assert.ok(readme.includes(said), said);
});

/* extension#44 (comment 7878318765; the table in comment 7880968992, rows 1 to 7; row 7's words from comment
   7881016136): every sentence that says a save was not saved for a reason of this extension's own, whole, as a person
   reads it. Each ends with one full stop. The last one is said when the answer gave no reason; it used to show the
   status in brackets, and now says what to do. */
const NOT_SAVED_BECAUSE: Record<string, { zh_CN: string; en: string }> = {
  why_permission: {
    zh_CN: '没存入：浏览器还没允许扩展访问你填的地址。',
    en: 'Not saved: the browser has not allowed the extension to reach the address you set.',
  },
  why_unreachable: {
    zh_CN: '没存入：连不上 KeepEssence，没法先检查这段文字。',
    en: 'Not saved: KeepEssence could not be reached to check this text first.',
  },
  why_cannot_ask: {
    zh_CN: '没存入：这段内容看起来像密码或凭据，这个页面上没法问你。',
    en: 'Not saved: this looks like a password or a credential, and this page cannot show the question.',
  },
  why_image: { zh_CN: '没存入：读不到这张图片。', en: 'Not saved: the image could not be read.' },
  why_image_large: { zh_CN: '没存入：图片太大。', en: 'Not saved: the image is too large.' },
  why_queue_full: {
    zh_CN: '没存入：排着队的太多了，先联网让它们存入。',
    en: 'Not saved: too many are queued; go online so they can be saved.',
  },
  why_status: {
    zh_CN: '没存入：KeepEssence 那边出了点问题，过一会儿再试。',
    en: 'Not saved: something went wrong at KeepEssence. Try again in a moment.',
  },
};
const endsOnce = (s: string) => /[^。.！!？?][。.]$/.test(s);

test('every reason of this extension\'s own makes a whole sentence after "Not saved:" that ends with one full stop, and none shows a status (extension#44)', () => {
  for (const [locale, lang] of [['zh_CN', 'zh'], ['en', 'en']] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    // every reason the locale file has is one of these: a new one cannot come in without its full stop
    assert.deepEqual(Object.keys(messages).filter((key) => key.startsWith('why_')).sort(), Object.keys(NOT_SAVED_BECAUSE).sort(), locale);
    for (const [key, whole] of Object.entries(NOT_SAVED_BECAUSE)) {
      const reason = messages[key]?.message ?? '';
      /* as the extension says it (background.ts, `fail`): the contract's sentence with the reason where it goes */
      assert.equal(sentence({ type: 'failed', reason }, lang, undefined, SAVE_MESSAGES), whole[locale], `${locale} ${key}`);
      assert.ok(endsOnce(whole[locale]) && endsOnce(reason), `${locale} ${key}: one full stop at the end`);
      assert.ok(!/\$\d|[（(]\d|\d{3}/.test(reason), `${locale} ${key}: no place for a number, and none in it`);
    }
  }
  /* the status is not handed to the sentence any more, in neither of the two places that say it */
  const background = read('background.ts');
  assert.ok(background.includes("reason: closed(r.message) || t('why_status'),"));
  assert.ok(background.includes("code: 'no_upload_url', at: 'asset', reason: t('why_status') };"));
  assert.ok(!/t\('why_status',/.test(background) && !background.includes('String(r.status)'));
});

/* extension#44 (comments 7879263780 and 7881016136; the table's rows 16 to 21): the options page's lines for
   "Disconnect" and for asking for a code, when the request did not do it. Without a reason of the core's, each is one
   whole sentence that says KeepEssence cannot be reached right now and what to do; a status is never shown. With the
   core's reason, the reason is said, closed as a sentence is, and for "Disconnect" also that this browser is still
   connected. `opt_unreachable`, the half sentence both lines used to share, is gone. */
const OPTIONS_LINES: Record<string, { zh_CN: string; en: string }> = {
  opt_disconnect_unreachable: {
    zh_CN: '没断开：现在连不上 KeepEssence。这个浏览器还接入着，过一会儿再点一次「断开」。',
    en: 'Not disconnected: KeepEssence can’t be reached right now. This browser is still connected. Try “Disconnect” again in a moment.',
  },
  opt_disconnect_failed: { zh_CN: '没断开：$1这个浏览器还接入着。', en: 'Not disconnected: $1 This browser is still connected.' },
  opt_code_unreachable: {
    zh_CN: '没取到短码：现在连不上 KeepEssence，过一会儿再试。',
    en: 'No code: KeepEssence can’t be reached right now. Try again in a moment.',
  },
  opt_code_failed: { zh_CN: '没取到短码：$1', en: 'No code: $1' },
};
/* made-up reasons, as a core might give them: with its full stop, and without one */
const CORE_SAID = {
  zh_CN: [
    ['请求太多，请稍后再试。', '没断开：请求太多，请稍后再试。这个浏览器还接入着。', '没取到短码：请求太多，请稍后再试。'],
    ['请求太多，请稍后再试', '没断开：请求太多，请稍后再试。这个浏览器还接入着。', '没取到短码：请求太多，请稍后再试。'],
  ],
  en: [
    ['Too many requests. Try again later.', 'Not disconnected: Too many requests. Try again later. This browser is still connected.', 'No code: Too many requests. Try again later.'],
    ['Too many requests', 'Not disconnected: Too many requests. This browser is still connected.', 'No code: Too many requests.'],
  ],
} as const;

test('the options page: "not disconnected" and "no code" are whole sentences that show no status, and the core\'s reason is closed before what follows it (extension#44)', () => {
  for (const [locale, lang] of [['zh_CN', 'zh'], ['en', 'en']] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    for (const [key, words] of Object.entries(OPTIONS_LINES)) assert.equal(messages[key]?.message, words[locale], `${locale} ${key}`);
    assert.equal(messages.opt_unreachable, undefined, `${locale}: the half sentence is gone`);
    for (const key of ['opt_disconnect_unreachable', 'opt_code_unreachable']) assert.ok(endsOnce(messages[key]?.message ?? '') && !/\$\d|\d/.test(messages[key]?.message ?? ''), `${locale} ${key}`);
    /* as the browser's own getMessage does for these entries: "$1" is where the one substitution goes */
    const t = (key: string, sub: string) => (messages[key]?.message ?? key).split('$1').join(sub);
    for (const [reason, disconnect, code] of CORE_SAID[locale]) {
      assert.equal(t('opt_disconnect_failed', closed(reason)), disconnect, `${locale}: ${reason}`);
      assert.equal(t('opt_code_failed', closed(reason)), code, `${locale}: ${reason}`);
      for (const s of [disconnect, code]) assert.ok(endsOnce(s) && !/。。|\.\.|。\.|\.。/.test(s), s);
    }
  }
  /* the page says them so: the core's reason closed, else the whole sentence; the status of the answer is not read */
  const options = read('options.ts');
  assert.ok(options.includes('const coreSaid = (r: { message: string }): string => closed(r.message);'));
  assert.ok(options.includes("codeState(reason ? t('opt_code_failed', reason) : t('opt_code_unreachable'), { again: true, danger: true });"));
  assert.ok(options.includes("show($('disconnect-error'), reason ? withReason((said) => t('opt_disconnect_failed', said), reason) : t('opt_disconnect_unreachable'));"));
  assert.ok(!options.includes('String(r.status)') && !options.includes('opt_unreachable'), 'no status is turned into words');
});

/* extension#56: the core's reason and the interface are not always in one language (the reason follows the account,
   the words follow the browser). The full stop and the space after the reason are then told by the reason itself.
   The whole sentences of the first six cases are the user-experience review's, word for word: the table in
   extension#44 comment 7883862738 (its four rows), and the four sentences about an ellipsis in extension#56 comment
   7883907829. The cases after them hold what the review settled in extension#56 comment 7884364468 ("。" when the
   reason holds a Chinese character anywhere; a closing quotation mark as an ellipsis is), in sentences made here by
   that rule. Each is made the way the extension makes it: the locale's own words, the reason closed
   (lib/messages.ts, `closed`), and for "Not disconnected" put in with `withReason`, as src/options.ts does. The
   reasons are made up. */
const wordsOf = (locale: 'zh_CN' | 'en') => {
  const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
  /* as the browser's own getMessage does for these entries: "$1" is where the one substitution goes */
  const t = (key: string, sub: string) => (messages[key]?.message ?? key).split('$1').join(sub);
  return {
    notDisconnected: (reason: string) => withReason((said) => t('opt_disconnect_failed', said), closed(reason)),
    noCode: (reason: string) => t('opt_code_failed', closed(reason)),
    notSaved: (reason: string) => sentence({ type: 'failed', reason: closed(reason) }, locale === 'en' ? 'en' : 'zh', undefined, SAVE_MESSAGES),
  };
};

test('the table, row 1: a Chinese reason without a full stop, in the English interface, gets "。" and no space after it (extension#56)', () => {
  assert.equal(wordsOf('en').notDisconnected('请求太多，请稍后再试'), 'Not disconnected: 请求太多，请稍后再试。This browser is still connected.');
});

test('the table, row 2: a Chinese reason that has its full stop, in the English interface, gets no space after it (extension#56)', () => {
  assert.equal(wordsOf('en').notDisconnected('请求太多，请稍后再试。'), 'Not disconnected: 请求太多，请稍后再试。This browser is still connected.');
});

test('the table, row 3: an English reason, in the Chinese interface, gets "." and one space after it (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notDisconnected('Too many requests.'), '没断开：Too many requests. 这个浏览器还接入着。');
  assert.equal(wordsOf('zh_CN').notDisconnected('Too many requests'), '没断开：Too many requests. 这个浏览器还接入着。');
});

test('the table, row 4: a reason that ends with a colon loses it and gets its full stop, in both interfaces (extension#56)', () => {
  assert.equal(wordsOf('en').noCode('The core says:'), 'No code: The core says.');
  assert.equal(wordsOf('zh_CN').noCode('The core says:'), '没取到短码：The core says.');
});

test('a reason that ends with an ellipsis after a Chinese character, "…" or "……": no full stop, and no space after it, in both interfaces (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notDisconnected('还在处理…'), '没断开：还在处理…这个浏览器还接入着。');
  assert.equal(wordsOf('en').notDisconnected('还在处理……'), 'Not disconnected: 还在处理……This browser is still connected.');
});

test('a reason that ends with an ellipsis after an English word, "…" or "...": no full stop, and one space after it, in both interfaces (extension#56)', () => {
  assert.equal(wordsOf('en').notDisconnected('Still working…'), 'Not disconnected: Still working… This browser is still connected.');
  assert.equal(wordsOf('zh_CN').notDisconnected('Still working...'), '没断开：Still working... 这个浏览器还接入着。');
});

test('"Not saved:" and "No code:" end with the reason: its own full stop, no space to think of, and none added after an ellipsis (extension#56)', () => {
  assert.equal(wordsOf('en').notSaved('请求太多，请稍后再试'), 'Not saved: 请求太多，请稍后再试。');
  assert.equal(wordsOf('zh_CN').notSaved('Too many requests'), '没存入：Too many requests.');
  assert.equal(wordsOf('en').noCode('请求太多，请稍后再试'), 'No code: 请求太多，请稍后再试。');
  assert.equal(wordsOf('zh_CN').noCode('Too many requests'), '没取到短码：Too many requests.');
  assert.equal(wordsOf('en').notSaved('还在处理…'), 'Not saved: 还在处理…');
  assert.equal(wordsOf('zh_CN').noCode('Still working...'), '没取到短码：Still working...');
});

test('a Chinese reason that ends with an English word, a number or a bracket of half width is a Chinese sentence: "。", and no space after it; in the Chinese interface it is what it was (extension#56)', () => {
  /* the review's own example, 7884364468: 文件不能超过 20 MB gets 。, as before this ticket in the Chinese interface */
  assert.equal(wordsOf('zh_CN').notSaved('文件不能超过 20 MB'), '没存入：文件不能超过 20 MB。');
  assert.equal(wordsOf('zh_CN').notDisconnected('文件不能超过 20 MB'), '没断开：文件不能超过 20 MB。这个浏览器还接入着。');
  assert.equal(wordsOf('zh_CN').noCode('请求太多 (429)'), '没取到短码：请求太多 (429)。');
  assert.equal(wordsOf('zh_CN').notDisconnected('请求太多，上限是 100'), '没断开：请求太多，上限是 100。这个浏览器还接入着。');
  /* and the same reason under the English interface */
  assert.equal(wordsOf('en').notSaved('文件不能超过 20 MB'), 'Not saved: 文件不能超过 20 MB。');
  assert.equal(wordsOf('en').notDisconnected('文件不能超过 20 MB'), 'Not disconnected: 文件不能超过 20 MB。This browser is still connected.');
});

test('an English reason that holds a Chinese character gets "。" too, and no space after it, in both interfaces (extension#56)', () => {
  assert.equal(wordsOf('en').notSaved('The title “编造的标题” is too long'), 'Not saved: The title “编造的标题” is too long。');
  assert.equal(wordsOf('en').notDisconnected('The title “编造的标题” is too long'), 'Not disconnected: The title “编造的标题” is too long。This browser is still connected.');
  assert.equal(wordsOf('zh_CN').noCode('The title “编造的标题” is too long'), '没取到短码：The title “编造的标题” is too long。');
});

test('a reason that ends with a closing quotation mark after what ends its sentence: nothing is added, and the space after it is told by what stands before the mark (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notSaved('他说“不行。”'), '没存入：他说“不行。”');
  assert.equal(wordsOf('zh_CN').notDisconnected('他说“不行。”'), '没断开：他说“不行。”这个浏览器还接入着。');
  assert.equal(wordsOf('en').notDisconnected('他说“不行。”'), 'Not disconnected: 他说“不行。”This browser is still connected.');
  assert.equal(wordsOf('en').notDisconnected('It says “no.”'), 'Not disconnected: It says “no.” This browser is still connected.');
  assert.equal(wordsOf('zh_CN').notDisconnected('It says “no.”'), '没断开：It says “no.” 这个浏览器还接入着。');
});

test('a reason that ends with a closing quotation mark after what does not end its sentence: the full stop comes after the mark (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notSaved('他说“不行”'), '没存入：他说“不行”。');
  assert.equal(wordsOf('zh_CN').notDisconnected('他说“不行”'), '没断开：他说“不行”。这个浏览器还接入着。');
  assert.equal(wordsOf('en').notDisconnected('他说“不行”'), 'Not disconnected: 他说“不行”。This browser is still connected.');
  assert.equal(wordsOf('en').notSaved('It says “no”'), 'Not saved: It says “no”.');
  assert.equal(wordsOf('en').notDisconnected('It says “no”'), 'Not disconnected: It says “no”. This browser is still connected.');
  assert.equal(wordsOf('zh_CN').notDisconnected('It says “no”'), '没断开：It says “no”. 这个浏览器还接入着。');
});

test('a reason in the language of the interface: every sentence is what it was before extension#56, also as the options page now puts the reason in (extension#56)', () => {
  /* the whole sentences of extension#44, as they stood before this ticket (CORE_SAID above; tests/e2e/says-its-own-reason.test.mjs) */
  for (const locale of ['zh_CN', 'en'] as const) {
    for (const [reason, disconnect, code] of CORE_SAID[locale]) {
      assert.equal(wordsOf(locale).notDisconnected(reason), disconnect, `${locale}: ${reason}`);
      assert.equal(wordsOf(locale).noCode(reason), code, `${locale}: ${reason}`);
    }
  }
  assert.equal(wordsOf('zh_CN').notSaved('请求太多，请稍后再试'), '没存入：请求太多，请稍后再试。');
  assert.equal(wordsOf('en').notSaved('Too many requests'), 'Not saved: Too many requests.');
  assert.equal(wordsOf('zh_CN').notSaved('这一条真的要存入吗？'), '没存入：这一条真的要存入吗？');
  assert.equal(wordsOf('en').notSaved('Is this one really meant to be saved?'), 'Not saved: Is this one really meant to be saved?');
  /* the three places are handed the reason by one function, and nothing of the interface's language with it */
  assert.ok(read('background.ts').includes("reason: closed(r.message) || t('why_status'),"));
  assert.ok(read('options.ts').includes('const coreSaid = (r: { message: string }): string => closed(r.message);'));
  assert.ok(!/closed\([^)]*lang/.test(read('background.ts') + read('options.ts')), 'the rule is not handed the language of the interface');
});

/* extension#56, the review's answer in comment 7884600861: a reason in the language of the interface that ends in the
   other width goes by the rule of the space, by its letter, and no exception is made for the same language. A Chinese
   reason that ends with a full stop of half width, or with an English word and an ellipsis, gets one space after it
   in the Chinese interface ("多一个空格算对"): before this ticket it had none. The other way round, an English reason
   that ends with a full stop of full width gets no space in the English interface: before, it had one. One case
   each, so that a failure says which sentence it is. The reasons are made up. */
test('a Chinese reason that ends with a full stop of half width, in the Chinese interface: one space after it, by the rule of the space (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notDisconnected('文件不能超过 20 MB.'), '没断开：文件不能超过 20 MB. 这个浏览器还接入着。');
});

test('a Chinese reason that ends with an English word and an ellipsis, in the Chinese interface: one space after it, by the rule of the space (extension#56)', () => {
  assert.equal(wordsOf('zh_CN').notDisconnected('文件不能超过 20 MB…'), '没断开：文件不能超过 20 MB… 这个浏览器还接入着。');
});

test('an English reason that ends with a full stop of full width, in the English interface: no space after it, by the letter of the rule (extension#56)', () => {
  assert.equal(wordsOf('en').notDisconnected('Too many requests。'), 'Not disconnected: Too many requests。This browser is still connected.');
});

/* extension#62 (the user-experience review: extension#59 comment 8011672428, taken over word for word by the body of
   the ticket). From the press on "Disconnect" until the answer is back, the button says this in the place of its own
   word. Each ends with the ellipsis, which is one character ("…") and not three full stops. The button's own word is
   what it was (`SETTLED` above), and the page puts the new word on that button and nowhere else. */
const DISCONNECTING = { zh_CN: '正在断开…', en: 'Disconnecting…' };

test('the word the button "Disconnect" has while its answer is out is in both locale files word for word, and the options page puts it on that button and nowhere else (extension#62)', () => {
  for (const locale of ['zh_CN', 'en'] as const) {
    const messages = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message?: string }>;
    const word = messages.opt_disconnecting?.message ?? '';
    assert.equal(word, DISCONNECTING[locale], `${locale} opt_disconnecting`);
    assert.ok(word.endsWith('\u2026') && !/[.。]/.test(word), `${locale}: it ends with the one-character ellipsis and holds no full stop: ${word}`);
    assert.equal(messages.opt_disconnect?.message, SETTLED.opt_disconnect?.[locale], `${locale}: the button's own word is what it was`);
    assert.notEqual(word, messages.opt_disconnect?.message, `${locale}: the two words differ`);
  }
  /* the page: one function puts the word on the button, with the button's own word as the other choice; the page's
     script names the new entry there and nowhere else, and its document does not name it at all, so the button
     starts with its own word */
  const options = read('options.ts');
  assert.ok(options.includes("$('disconnect').textContent = t(waiting ? 'opt_disconnecting' : 'opt_disconnect');"));
  assert.equal(options.split('opt_disconnecting').length - 1, 1, 'the script names the entry once');
  const html = read('options.html');
  assert.ok(!html.includes('opt_disconnecting'), 'the document does not name the entry');
  assert.ok(html.includes('<button id="disconnect" class="ghost" data-i18n="opt_disconnect"></button>'), 'the button starts with its own word');
  assert.ok(!read('background.ts').includes('opt_disconnecting'), 'nothing but the options page says it');
});
