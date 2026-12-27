/* extension#93. The key of a save that waits, and of the line that is kept of a save that was not saved.

   A save has its key from the moment it is pressed (background.ts, `newSave`), and the line of a save that ended
   without being saved is kept under that key (lib/notsaved.ts, `lineOf`). The extension itself never stores a
   save or a line without one. This is for what is stored all the same without a key that is one: left by
   something else, or by a version that stored what it found. */

/** What a key is: a text that is not empty. No key at all, an empty text, null, a number, true or false, a record
    and a list are none. What the text is does not matter here (how long it is, whether a header can carry it):
    what the core makes of a key that is a text is the core's to say. */
export const isKey = (key: unknown): key is string => typeof key === 'string' && key !== '';

/** The same records, each with a key (`isKey`). One that has none gets a new one from `newKey`, each its own, and
    everything else of it is what it was. One that has a key is the record it was. They are in the order they were
    in. The same list comes back when every record has a key, so that the caller can tell and writes nothing.
    Used for the saves that wait (background.ts, `withQueue`) and for the lines that are kept (`withLines`).
    Before, a save without a key went out with its key as it was: under the head `Idempotency-Key: undefined`,
    or under an empty one. The core took the first save under "undefined" for a save with that key and answered
    every one after it as that same save again, so of those it kept nothing, and here there was no line and no
    sentence: they were gone quietly; an empty head it refused. And a line that was kept under a key that is not a
    text could not be taken away with "Got it" (only a key that is a text is listened to), while two saves without
    a key left one line between them (a line is told from another by its key), and "Got it" on a line with an
    empty key took away every line that had one.
    The caller makes the keys as it makes the key of a save that is pressed. For the saves that wait it writes the
    list before it sends any of it: a key that was given is in what is stored before a save goes out under it, so
    that save has this one key however often it is read and sent again. */
export function keyed<T extends { key: string }>(all: T[], newKey: () => string): T[] {
  const out = all.map((one) => (isKey(one.key) ? one : { ...one, key: newKey() }));
  return out.every((one, i) => one === all[i]) ? all : out;
}
