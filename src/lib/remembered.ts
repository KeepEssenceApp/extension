/* extension#45. The passage a page was saved with, remembered so that the same passage, pressed again on the same
   page, is not saved a second time.

   The button and the key save the page with the selected text in it. The core tells a page by its address: pressed
   again, the page is answered "already saved" and nothing of the request is added, so the selected text goes out
   by itself (extension#39), and the core, which tells a text by its words among the texts, takes it as a new item:
   a page that carries the same words does not count as that text saved. So a person who pressed a second time,
   mostly because they were not sure the first time had worked, had the passage twice.
   The core is not asked to tell (it would have to look for the passage in the page's item). The extension
   remembers it, on this machine, and only for as long as that page is open (decided on extension#39).

   What is remembered is a number, not the passage: a SHA-256 made of the id the browser gave the page that is
   loaded (`documentId`), the address of KeepEssence, the id of this browser's device, the address of the page and
   the passage (`markOf`). The passage cannot be read from it. The id of the page is not kept either, only another
   number made of it, to tell whether what is remembered for a tab is about the page that is in it now. That id is
   the browser's own, a new one for every page it loads, and it hands it out only with what a press reads from the
   page. So when the page is closed (the tab is closed, goes to another address, or is loaded again), nothing can
   make the same number again, and what is still kept is of no use to anybody: the same address opened again is
   another page.

   Pure: the caller keeps the record in chrome.storage.session, in memory only (background.ts, `withRemembered`). */

/** What is remembered for one tab. */
export interface Remembered {
  /** Which loaded page it is about: a number made of that page's id (`markOf`). */
  page: string;
  /** The passage that page was saved with: the number made of it. Not there until the core answered "saved" to a
      save of this page that carried a passage. */
  saved?: string;
  /** The saves of this page that carried a passage and wait in the queue: the key of each, and the number made
      of its passage. When the core answers "saved" to one of them, that passage is the one the page was saved with
      (`arrived`). The save that waits has nothing added to it. */
  waits?: Record<string, string>;
}

/** What is remembered, by the id of the tab (as a text: it is the name of a field). */
export type RememberedByTab = Record<string, Remembered>;

/** The two numbers of one press: which loaded page, and which passage on it. */
export interface Mark {
  page: string;
  passage: string;
}

/** No tab keeps more waiting saves than this: the oldest is left out. One page is seldom pressed more than a few
    times while its saves wait; a save that is left out here is sent as ever, and only is not remembered. */
export const WAITS_MAX = 16;

const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 of the parts, in a form in which no two lists of parts make the same text. */
const digest = async (parts: string[]): Promise<string> => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts))));

/** The numbers of a press on a page with text selected.
    `document`: the id the browser gave the page that is loaded in the tab. `server`: the address of KeepEssence.
    `device`: the id of this browser's device there. So nothing is known again after this browser was connected
    anew or to another KeepEssence. `url` and `text`: the address and the selected text as they go into the request. */
export async function markOf(o: { document: string; server: string; device: string; url: string; text: string }): Promise<Mark> {
  return { page: await digest(['page', o.document]), passage: await digest(['passage', o.document, o.server, o.device, o.url, o.text]) };
}

const isText = (x: unknown): x is string => typeof x === 'string' && x !== '';

/** What is kept for this tab, when it is about this very page; nothing otherwise, and nothing when what is kept
    there is not such a record. */
function about(all: RememberedByTab, tab: number, mark: Mark): Remembered | undefined {
  const kept = all?.[String(tab)] as Remembered | undefined;
  return kept && typeof kept === 'object' && kept.page === mark.page ? kept : undefined;
}

/** Was this page, as it is loaded in this tab now, saved with this very passage? */
export const known = (all: RememberedByTab, tab: number, mark: Mark): boolean => about(all, tab, mark)?.saved === mark.passage;

/** The core answered "saved" to a save of this page that carried this passage: the page's item is new and has this
    passage in it. That is all that is remembered for the tab from now on. */
export const savedWith = (all: RememberedByTab, tab: number, mark: Mark): RememberedByTab => ({ ...all, [String(tab)]: { page: mark.page, saved: mark.passage } });

/** A save of this page that carried this passage waits in the queue under `key`. What the page was saved with, if
    anything, stays as it is. */
export function waiting(all: RememberedByTab, tab: number, mark: Mark, key: string): RememberedByTab {
  const kept = about(all, tab, mark);
  const waits = Object.entries({ ...(kept?.waits ?? {}), [key]: mark.passage }).slice(-WAITS_MAX);
  const next: Remembered = { page: mark.page, waits: Object.fromEntries(waits) };
  if (isText(kept?.saved)) next.saved = kept.saved;
  return { ...all, [String(tab)]: next };
}

/** A save that waited in the queue under `key` was answered by the core. `saved`: the page's item is new, with
    the passage that save carried in it, so that is what the page was saved with, and nothing else is remembered
    for its tab. Otherwise ("already saved") the page was there before and that passage is not in its item: the
    save is taken out of the ones that wait, and nothing else changes.
    The same record comes back when nothing is kept under that key, so that the caller can tell and writes nothing. */
export function arrived(all: RememberedByTab, key: string, saved: boolean): RememberedByTab {
  let out = all;
  for (const [tab, kept] of Object.entries(all ?? {})) {
    const passage = kept && typeof kept === 'object' ? kept.waits?.[key] : undefined;
    if (!isText(passage)) continue;
    if (out === all) out = { ...all };
    if (saved) {
      out[tab] = { page: kept.page, saved: passage };
      continue;
    }
    const { [key]: _, ...rest } = kept.waits ?? {};
    const next: Remembered = { page: kept.page };
    if (isText(kept.saved)) next.saved = kept.saved;
    if (Object.keys(rest).length) next.waits = rest;
    if (next.saved || next.waits) out[tab] = next;
    else delete out[tab];
  }
  return out;
}

/** Only what is kept for tabs that are still open. The same record comes back when every tab it names is open. */
export function openOnly(all: RememberedByTab, open: number[]): RememberedByTab {
  const ids = new Set(open.map(String));
  const gone = Object.keys(all ?? {}).filter((tab) => !ids.has(tab));
  if (!gone.length) return all;
  const out = { ...all };
  for (const tab of gone) delete out[tab];
  return out;
}
