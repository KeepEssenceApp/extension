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

/** extension#44. What is said after a colon ("Not saved: …", "Not disconnected: …", "No code: …") ends its sentence,
    so it ends with a full stop, and never with two. This extension's own reasons carry theirs in the locale files.
    The core's sentence is not this extension's to write: it is closed here when it comes without one. A full stop,
    a question mark or an exclamation mark at its end, of either width, or an ellipsis ("…", "……"), is the end it
    already has, and stays so with closing brackets or quotation marks after it; anything else gets the full stop
    of the interface's language (the user-experience review, on the ticket). Space at its end is dropped, so that
    what is said after it is one space away where the language has one. */
const ENDED = /[。．.！!？?…][)\]）】」』”’"']*$/;
export function closed(reason: string, lang: Lang): string {
  const text = reason.trimEnd();
  return !text || ENDED.test(text) ? text : `${text}${lang === 'zh' ? '。' : '.'}`;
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
