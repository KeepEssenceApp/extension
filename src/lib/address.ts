/* extension#81. The address a save is queued and sent with has no `user:password@` part: it is taken out before
   the save is put in the queue, so what waits, what is sent again and what the core is given are all without it,
   and so is a save that is sent at once. The part is taken out by the one function that takes it out of the lines
   of saves that were not saved (lib/notsaved.ts, `bare`: extension#73); there is no second one.

   extension#85. What is stored as the queue is read through here, by the worker (`bareQueue`) and by the options
   page (`savesOf`), and an entry of it that is not a save is not read as one (`isSave`): it does not wait, it is
   not sent, it is not counted, and nothing is thrown over it.

   Pure: the caller makes the save and keeps the queue in chrome.storage.local (background.ts: `newSave`,
   `withQueue`). */
import { bare } from './notsaved.ts';
import type { PendingSave, SaveRequest } from './types.ts';

/** A record with fields of its own, as a save and its request are: not null and not a list. */
const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** extension#85. What a save is, of what is found in the stored queue: a record that has a `request` that is a
    record. This is the one place that decides it. So these are not saves: an entry that is null, a number, a
    text, true or false, or a list; an entry without a `request`; an entry whose `request` is null, a number, a
    text, true or false, or a list. The extension never writes one; it could not be sent as a save, and before
    this the worker failed on the first kinds whenever it read the queue, so the saves behind one were never sent.
    Nothing else of an entry is looked at: one that has a request is taken for a save whatever its key, its time,
    its picture and the fields of the request are, because it may be somebody's save. What the core makes of it is
    the core's to say, and a save the core refuses is said to be not saved, as before. */
export const isSave = (entry: unknown): entry is PendingSave => isRecord(entry) && isRecord(entry.request);

/** extension#85. The saves in what is stored as the queue, in the order they are in. An entry that is not a save
    (`isSave`) is not among them, and what is stored there and is not a list holds none. The same list comes back
    when it is a list and every entry of it is a save, so that the caller can tell and writes nothing. */
export function savesOf(stored: unknown): PendingSave[] {
  if (!Array.isArray(stored)) return [];
  return stored.every(isSave) ? stored : stored.filter(isSave);
}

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
    can tell and writes nothing.
    extension#85: only the saves in it wait (`savesOf`). An entry that is not a save is not in what comes back, so
    it is not sent, nothing is said about it and no line is kept for it (it is not a save that was not saved); and
    the list that comes back is then another one than the stored one, so the caller writes it and the entry is
    gone from what is stored at that same read. What is stored and is not a list at all comes back as the empty
    list. */
export function bareQueue(queue: PendingSave[]): PendingSave[] {
  const saves = savesOf(queue);
  const out = saves.map((entry) => {
    const request = bareRequest(entry.request);
    return request === entry.request ? entry : { ...entry, request };
  });
  return out.every((entry, i) => entry === saves[i]) ? saves : out;
}
