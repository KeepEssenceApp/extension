/* extension#31. Saves that ended without being saved, as lines on the options page.

   A save that waits in the queue can end without being saved, minutes or hours after the press (lib/queue.ts,
   `Ended`). Nobody may be at the computer then: the mark on the button went after five seconds and the system
   notification after about twenty-five, and a person who has notifications switched off saw nothing at all. So each
   such save keeps one line on the options page until the user has pressed "Got it" on it, and the mark "!" stays on
   the button as long as a line is left (background.ts, `standing`).

   extension#73: a line stays seven days at the most and then goes by itself, without a word; and of an address
   the `user:password@` part is not kept (`keptAt`, `bare`).
   extension#81: that part is not queued and not sent either (lib/address.ts, with the same `bare`); and a line
   whose time is later than now is left as it is, so a clock that was slow for a while takes no line away early
   (`keptAt`).

   Pure: the caller keeps the list in chrome.storage.local, and says what time it is. */
import { titleOf } from './items.ts';
import type { Ended } from './queue.ts';
import type { NotSaved } from './types.ts';

/** As many lines as the queue holds saves at the most (lib/queue.ts, QUEUE_MAX_ITEMS). With more, the oldest go. */
export const NOT_SAVED_MAX = 100;

/** extension#73. How long a line stays at the most: seven days from when its save ended. A line that has been
    there the full seven days is gone; one that is a millisecond short of them is still there (`keptAt`). This is
    the one place that says how long. */
export const NOT_SAVED_MS = 7 * 24 * 60 * 60 * 1000;

/** Only a web address is kept and made a link: it is what "go back to that page" can open. */
const web = (url: string | undefined): url is string => typeof url === 'string' && /^https?:\/\//i.test(url);

/** extension#73. A web address without its `user:password@` part, which is never kept. The part is taken out of
    the text of the address, and nothing else of the address is touched: it is what stands between the slashes
    after the scheme and the last "@" before the first "/", "?" or "#" (or "\", which a browser reads as "/"
    there), and that "@". Every other character stays as it came, the query string and what follows "#" among
    them, so the address still opens exactly the page it opened. An address that has no such part comes back as it
    is.
    extension#81: before the part is looked for, the tabs, line feeds and carriage returns in the address are
    taken out, as a browser does when it reads an address. So what comes back is the address without those
    characters and without the part; an address that has none of them and no such part comes back byte for byte.
    This is the one function that takes the part out. It is used here, for the lines, and in lib/address.ts, for
    what is queued and sent. */
export const bare = (url: string): string => url.replace(/[\t\n\r]/g, '').replace(/^(https?:\/\/[/\\]*)[^/?#\\]*@/i, '$1');

/** Which endings leave a line: this is the one place that decides it. All do. Given up at the sixth 409 in a row
    (`gaveUp`), refused by the core when it was sent again, and (extension#33, `notCore`) still answered by
    something that is not the core ten minutes after the first time: each way it was not saved, it is said only
    outside the page, and the line's head says no more than "not saved". */
export const leavesLine = (_ended: Ended): boolean => true;

/** The line for a save that ended without being saved; null only for an ending that leaves no line (`leavesLine`).
    extension#69: a save that has neither a title nor a web address (a selection or a picture taken from a page
    that is not a web page and has no title) keeps a line too. There is nothing of it to keep but its key and when
    it ended, so that is all its line holds; what the page writes on such a line is the catalogue's own words
    (`lineShows`). Before, it left no line and its "!" went after five seconds.
    extension#73: the address is kept without its `user:password@` part (`bare`), and otherwise as it came.
    extension#87: a title that is not a text is no title (lib/items.ts, `titleOf`): the line is made, without one.
    Before, making the line threw, and the save had neither a line nor a sentence. */
export function lineOf(ended: Ended, now: number): NotSaved | null {
  if (!leavesLine(ended)) return null;
  const { key, request } = ended.entry;
  const title = titleOf(request);
  const url = web(request.url) ? bare(request.url) : undefined;
  return { key, ...(title ? { title } : {}), ...(url ? { url } : {}), at: now };
}

/** extension#73. The lines as they are to be kept at `now`: a line that has been there seven days is not among
    them (`NOT_SAVED_MS`), and an address that was kept with a `user:password@` part (a line from before this was
    taken out) is without it. A line whose time cannot be counted from (it is not a number) is counted from
    `now`, and has `now` as its time from then on: it is neither kept without an end nor taken away at once.
    extension#81: a line whose time is later than `now` is left as it is and is there, as a line that was left
    just now is: the clock of this computer may be slow for a while, and when it is right again the line has its
    own time, and its own seven days, as before. Only a time that is later than `now` by more than seven days
    (`NOT_SAVED_MS`; exactly seven days later is not more) is taken for one that cannot be counted from, and is
    `now` from then on. Before, every time later than `now` was: a clock that was slow at one read made the
    lines older than they were, and they went early when it was right again.
    Everything else of a line is as it was, and the lines are in the order they were in.
    The same list comes back when nothing of it had to change, so that the caller can tell and writes nothing.
    Whoever reads the lines reads them through this: the worker, which then writes what it got (background.ts,
    `withLines`), and the options page, which shows it (options.ts, `init`). */
export function keptAt(lines: NotSaved[], now: number): NotSaved[] {
  const kept = lines
    .map((line) => {
      const at = Number.isFinite(line.at) && line.at - now <= NOT_SAVED_MS ? line.at : now;
      const url = web(line.url) ? bare(line.url) : line.url;
      return at === line.at && url === line.url ? line : { ...line, at, ...(url === line.url ? {} : { url }) };
    })
    .filter((line) => now - line.at < NOT_SAVED_MS);
  return kept.length === lines.length && kept.every((line, i) => line === lines[i]) ? lines : kept;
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

/** What a line shows, and where its link goes. `text`: the title; without one, the address up to its "?" (see
    below). `href`: the web address, whole as it is kept; null when there is none, and then the text is not a link
    (there is no page to go back to).
    extension#69: a line with neither has `text` '' and `href` null. The page then writes the catalogue's words for
    such a line (`opt_not_saved_untitled`), and they are not a link.
    extension#73: a line without a title shows its address only up to the "?": the scheme, the host and the path,
    without the query string and without what follows "#". Nothing is put in their place. Where the link goes is
    not changed by that: it is the whole address that is kept. A line with a title is as it was. */
export function lineShows(line: NotSaved): { text: string; href: string | null } {
  const href = web(line.url) ? line.url : null;
  return { text: (line.title ?? '').trim() || (href ?? '').replace(/[?#][\s\S]*$/, ''), href };
}
