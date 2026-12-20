/* The one sentence shown when a save is done (rules B1, B2). The words are the core's: its
   `message` first, then the shared rules it served, then the copy generated from the contract
   at build time (for a browser that has never reached a core). */
import type { Bilingual, Lang, SaveResult, SharedRules } from './types.ts';

export type SaveMessages = Record<string, Bilingual | string>;

export type Outcome =
  | { type: 'answered'; result: SaveResult }
  | { type: 'queued' }
  | { type: 'failed'; reason: string }
  | { type: 'ask' };

export type Tone = 'saved' | 'duplicate' | 'queued' | 'failed' | 'ask';

export function langOf(uiLanguage: string | undefined): Lang {
  return (uiLanguage ?? '').toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

function pick(key: string, lang: Lang, rules: SharedRules | undefined, fallback: SaveMessages): string {
  for (const table of [rules?.save_messages, fallback]) {
    const m = table?.[key];
    if (typeof m === 'string') return m;
    if (m && typeof m[lang] === 'string') return m[lang];
  }
  return '';
}

export function sentence(o: Outcome, lang: Lang, rules: SharedRules | undefined, fallback: SaveMessages): string {
  switch (o.type) {
    case 'answered':
      return (
        o.result.message ||
        pick(o.result.message_key, lang, rules, fallback) ||
        pick(o.result.status === 'duplicate' ? 'duplicate' : 'saved', lang, rules, fallback)
      );
    case 'queued':
      return pick('queued_offline', lang, rules, fallback);
    case 'failed':
      /* The reason goes in as it is. Given as a string, `replace` would read "$&", "$$", "$'" and "$`" in it as marks
         of its own; given as a function, it reads nothing (extension#46). */
      return pick('failed', lang, rules, fallback).replace('{reason}', () => o.reason);
    case 'ask':
      return pick('secret_like_question', lang, rules, fallback);
  }
}

/** extension#44, extension#56. What is said after a colon ("Not saved: …", "Not disconnected: …", "No code: …") ends
    its sentence, so it ends with a full stop, and never with two. This extension's own reasons carry theirs in the
    locale files. The core's sentence is not this extension's to write, and it comes in the language of the account,
    which need not be the browser's: so what closes it is told by the reason itself, and never by the language of
    the interface (the user-experience review: extension#44 comment 7883862738, extension#56 comments 7883907829
    and 7884364468):
      1. a full stop, a question mark or an exclamation mark at its end, of either width, or an ellipsis ("…", "……",
         "..."), is the end it already has, and stays so with closing brackets or quotation marks after it;
      2. a colon, a comma, a semicolon or "、" at its end, of either width, is taken away first: it ends nothing;
      3. anything else gets a full stop, after its closing brackets or quotation marks when it has some: "。" when
         the reason holds a Chinese character anywhere (it is a Chinese sentence then, also when it ends with an
         English word, a number or a bracket of half width), "." when it holds none.
    Space at its end is dropped. No reason stays no reason. */
const ENDED = /[。．.！!？?…][)\]）】」』”’"']*$/;
const ENDS_NOTHING = /[\s:：,，;；、]+$/;
const CHINESE = /\p{Script=Han}/u;

export function closed(reason: string): string {
  const text = reason.trimEnd().replace(ENDS_NOTHING, '');
  return !text || ENDED.test(text) ? text : `${text}${CHINESE.test(text) ? '。' : '.'}`;
}

/** a Chinese character, or a mark of full width */
const WIDE = /[\p{Script=Han}\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]/u;
/** At the end of a reason these say nothing about its width: an ellipsis and a curved quotation mark are the same
    characters in both languages. The character before them is the one that tells. */
const TELLS_NOTHING = /(?:…|\.{3,}|[‘’“”])+$/;

/** extension#56. What stands between a reason, closed, and a sentence that follows it: nothing after a mark of full
    width, one space after a mark of half width. After an ellipsis it is the character before the ellipsis that
    tells: a Chinese character or a mark of full width, nothing; a letter, a digit or a mark of half width, one
    space. */
export const gapAfter = (reason: string): '' | ' ' => (WIDE.test([...reason.replace(TELLS_NOTHING, '')].pop() ?? '') ? '' : ' ');

const HOLE = '\uE000'; // stands where the reason goes while a sentence is taken apart: no sentence holds this character

/** extension#56. A sentence that says the reason and then goes on ("Not disconnected: {reason} This browser is
    still connected."). `say` makes the sentence around what it is given: the locale's words, with the reason where
    "$1" is. Whether a space stands between the reason and what follows is told by the reason (`gapAfter`), and not
    by the locale's words: the English ones have a space there and the Chinese ones have none, which is right only
    while the reason is in the language of the interface. A sentence that ends with the reason is `say(reason)`. */
export function withReason(say: (reason: string) => string, reason: string): string {
  const [before, after] = say(HOLE).split(HOLE);
  const rest = (after ?? '').trimStart();
  return before === undefined || after === undefined || !rest ? say(reason) : `${before}${reason}${gapAfter(reason)}${rest}`;
}

export function toneOf(o: Outcome): Tone {
  if (o.type === 'answered') return o.result.status === 'duplicate' ? 'duplicate' : 'saved';
  return o.type;
}

/**
 * What a save says besides the core's sentence (QA #87). Each part is said only where it is true:
 *   done     what was saved when it is not what the user pressed (an image whose bytes could not be read is saved as its
 *            address): it replaces the core's sentence once the save has happened, and never for one that was already there;
 *   waiting  the same, as it is while it waits in the queue: said after the core's own "queued" sentence, worded as what
 *            will be saved, never as done;
 *   added    something more about a save that happened and stored the picture (an animation that was kept as one frame):
 *            added after the core's sentence, and not to a queued save, a duplicate, a failure or a save answered with
 *            another key than `saved` (an older core said so when the picture had no room in the storage quota; a
 *            core of today refuses that save, and it arrives here as a failure).
 * extension#39, for a save that is the second of one press (the selection of a page that was saved before), where one
 * sentence speaks for both:
 *   same     what is said when this save was already there too: it replaces the core's sentence for a duplicate;
 *   lead      what stands before the sentence of a save that waits (in the queue, or for this browser to be
 *             connected), and says what that sentence is about ("This page was already saved. Your selected text: "):
 *             it is given that sentence and returns the two as one;
 *   notSaved  the whole sentence when this save was not saved ("This page was already saved. Your selected text
 *             wasn't saved: "): it is given the reason alone and returns the sentence. The core's "Not saved:
 *             {reason}" is not used there: after a lead it would put two colons in a row, and without "not saved"
 *             nobody could tell that the text did not go in (the user-experience review, on extension#39).
 * A save that carries neither is said as ever. A save that was given up is never led: that is said minutes later, as
 * a notification, where "this page was already saved" would only confuse.
 */
export interface Said {
  done?: string;
  waiting?: string;
  added?: string;
  same?: string;
  lead?: (rest: string) => string;
  notSaved?: (reason: string) => string;
}

/** `text` with what `said` puts before it, when it puts something there. */
export const led = (said: Said | undefined, text: string): string => (said?.lead ? said.lead(text) : text);

export function sentenceInstead(o: Outcome, lang: Lang, rules: SharedRules | undefined, fallback: SaveMessages, said?: Said): string {
  const plain = sentence(o, lang, rules, fallback);
  if (!said) return plain;
  if (o.type === 'answered') {
    if (o.result.status === 'duplicate') return said.same ?? plain;
    if (o.result.status !== 'saved') return plain;
    if (said.done) return said.done;
    return said.added && o.result.message_key === 'saved' ? `${plain} ${said.added}` : plain;
  }
  if (o.type === 'queued') return led(said, said.waiting ? `${plain} ${said.waiting}` : plain);
  if (o.type === 'failed') return said.notSaved ? said.notSaved(o.reason) : plain;
  return plain;
}
