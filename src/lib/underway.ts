/* extension#114. A save that is under way, and the same thing pressed again before its answer is back.

   A press is answered by one sentence, and until the core has answered nothing is shown. A person who sees nothing
   presses again. Each press was a save of its own, under a key of its own: the core got the page twice, answered the
   second one "already saved", and the selected text of that one then went out by itself and was taken as a new item
   (extension#39). One item too many, by nothing but a quick second press. The passage a page was saved with is
   remembered only once the core has answered "saved" (extension#45; lib/remembered.ts), so it did not help here.

   Now the same save, pressed again while the first one is under way, joins it: nothing is sent for it and nothing
   is said for it, and the one sentence that comes when the first is answered is the answer to both. Once the first
   has ended, however it ended (saved, there already, refused, put in the queue, not connected), nothing is held:
   the next press is a press as ever, and a save that was not saved is really sent again.

   "The same save" is told by the tab it was pressed in and by what is sent of it: its kind, its address and its
   text (`sameSave`). By the tab, because the sentence that answers both presses is put into the page of the first.
   The text is the text itself, not a number made of it: a press has to be taken in before anything is waited for,
   or two presses pass each other while each waits, and the browser makes such a number only after a wait. Nothing
   of it is kept: it is in the worker's memory while the first press is under way, where the request that is being
   sent holds the same text, and it is dropped when that press ends. A worker the browser stops takes the press and
   this with it, so nothing is left held.

   Pure: the worker (background.ts, `saveRequest`) has one of these for as long as it lives. */
import type { SaveRequest } from './types.ts';

/** What a save is told by while it is under way; null when there is no tab to tell it by, and then nothing is
    held. The title and where it was pressed (the button, the key, the menu) play no part: the button and the
    right-click menu's "save this page" send the same thing and are the same save. The page with selected text in
    it (`link`) and the menu's "save selection" (`text`) are not: the second is an item of its own, as before. */
export function sameSave(request: SaveRequest, tab: number | undefined): string | null {
  return tab == null ? null : JSON.stringify([tab, request.kind, request.url ?? '', request.text ?? '']);
}

/** Runs `save`, unless the same save (`same`, from `sameSave`) is under way: then `save` is not run, and what comes
    back ends when the one that is under way has ended. */
export type Once = (same: string | null, save: () => Promise<void>) => Promise<void>;

/** The saves that are under way. A save is in it from the moment it is handed over, before any of it has run, until
    it has ended, whether it ended well or threw. What a press that joined is handed never fails: it only says that
    the first one is over. */
export function underWay(): Once {
  const going = new Map<string, Promise<void>>();
  return (same, save) => {
    if (same === null) return save();
    const first = going.get(same);
    if (first) return first;
    let over = (): void => {};
    going.set(same, new Promise<void>((ok) => (over = ok)));
    return (async () => {
      try {
        await save();
      } finally {
        going.delete(same);
        over();
      }
    })();
  };
}
