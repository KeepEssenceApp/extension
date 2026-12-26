/* extension#31. Saves that ended without being saved, as lines on the options page.

   A save that waits in the queue can end without being saved, minutes or hours after the press (lib/queue.ts,
   `Ended`). Nobody may be at the computer then: the mark on the button went after five seconds and the system
   notification after about twenty-five, and a person who has notifications switched off saw nothing at all. So each
   such save keeps one line on the options page until the user has pressed "Got it" on it, and the mark "!" stays on
   the button as long as a line is left (background.ts, `standing`).

   Pure: the caller keeps the list in chrome.storage.local. */
import type { Ended } from './queue.ts';
import type { NotSaved } from './types.ts';

/** As many lines as the queue holds saves at the most (lib/queue.ts, QUEUE_MAX_ITEMS). With more, the oldest go. */
export const NOT_SAVED_MAX = 100;

/** Only a web address is kept and made a link: it is what "go back to that page" can open. */
const web = (url: string | undefined): url is string => typeof url === 'string' && /^https?:\/\//i.test(url);

/** Which endings leave a line: this is the one place that decides it. Both do. Given up at the sixth 409 in a row
    (`gaveUp`), and refused by the core when it was sent again: either way it was not saved, it is said only outside
    the page, and the line's head says no more than "not saved". */
export const leavesLine = (_ended: Ended): boolean => true;

/** The line for a save that ended without being saved; null only for an ending that leaves no line (`leavesLine`).
    extension#69: a save that has neither a title nor a web address (a selection or a picture taken from a page
    that is not a web page and has no title) keeps a line too. There is nothing of it to keep but its key and when
    it ended, so that is all its line holds; what the page writes on such a line is the catalogue's own words
    (`lineShows`). Before, it left no line and its "!" went after five seconds. */
export function lineOf(ended: Ended, now: number): NotSaved | null {
  if (!leavesLine(ended)) return null;
  const { key, request } = ended.entry;
  const title = (request.title ?? '').trim();
  const url = web(request.url) ? request.url : undefined;
  return { key, ...(title ? { title } : {}), ...(url ? { url } : {}), at: now };
}

/** Adds one line, at the end: the lines stay in the order the saves ended, so a line never moves when another one
    comes. The same key twice is one line. */
export function withLine(lines: NotSaved[], line: NotSaved): NotSaved[] {
  if (lines.some((l) => l.key === line.key)) return lines;
  return [...lines, line].slice(-NOT_SAVED_MAX);
}

/** Takes the line of this key away ("Got it" was pressed on it). The same list when there is none. */
export function withoutLine(lines: NotSaved[], key: string): NotSaved[] {
  return lines.some((l) => l.key === key) ? lines.filter((l) => l.key !== key) : lines;
}

/** What a line shows, and where its link goes. `text`: the title; without one, the address itself. `href`: the web
    address; null when there is none, and then the text is not a link (there is no page to go back to).
    extension#69: a line with neither has `text` '' and `href` null. The page then writes the catalogue's words for
    such a line (`opt_not_saved_untitled`), and they are not a link. */
export function lineShows(line: NotSaved): { text: string; href: string | null } {
  const href = web(line.url) ? line.url : null;
  return { text: (line.title ?? '').trim() || href || '', href };
}
