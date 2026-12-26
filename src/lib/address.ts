/* extension#81. The address a save is queued and sent with has no `user:password@` part: it is taken out before
   the save is put in the queue, so what waits, what is sent again and what the core is given are all without it,
   and so is a save that is sent at once. The part is taken out by the one function that takes it out of the lines
   of saves that were not saved (lib/notsaved.ts, `bare`: extension#73); there is no second one.

   Pure: the caller makes the save and keeps the queue in chrome.storage.local (background.ts: `newSave`,
   `withQueue`). */
import { bare } from './notsaved.ts';
import type { PendingSave, SaveRequest } from './types.ts';

/** A request as it is queued and sent: its address without the `user:password@` part, and otherwise as it came
    (`bare`: the query string and what follows "#" are byte for byte what they were). `url` is the one field of a
    request that holds an address (lib/types.ts, `SaveRequest`): the address of the page for a page, a selection
    and a picture; the link's own for a link; the picture's own for a picture that is saved as a link. The title
    and the text are not looked at. The same request comes back when there is nothing to take out. */
export function bareRequest(request: SaveRequest): SaveRequest {
  const url = typeof request.url === 'string' ? bare(request.url) : request.url;
  return url === request.url ? request : { ...request, url };
}

/** The saves that wait, as they are to wait: a save that was queued with the part in its address (by a version
    before this was taken out) is without it, and everything else of it is what it was: its key, so it is still
    the one save it was for the core, its title and text, its picture, its time, and what it waits for. The saves
    are in the order they were in. The same list comes back when nothing of it had to change, so that the caller
    can tell and writes nothing. */
export function bareQueue(queue: PendingSave[]): PendingSave[] {
  const out = queue.map((entry) => {
    const request = bareRequest(entry.request);
    return request === entry.request ? entry : { ...entry, request };
  });
  return out.every((entry, i) => entry === queue[i]) ? queue : out;
}
