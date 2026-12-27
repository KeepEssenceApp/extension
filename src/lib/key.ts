/* extension#93. The key of a save that waits, and of the line that is kept of a save that was not saved.

   A save has its key from the moment it is pressed (background.ts, `newSave`), and the line of a save that ended
   without being saved is kept under that key (lib/notsaved.ts, `lineOf`). The extension itself never stores a
   save or a line without one. This is for what is stored all the same without a key that is one: left by
   something else, or by a version that stored what it found.

   extension#98. And for a save that is stored under a key no request can be made with (`carried`).

   extension#100. And what a key goes out as (`asCarried`), for the key of a selection's own save.

   extension#103. And for a save that is stored under a key of which nothing goes out (`goesOut`). */

/** What a key is: a text that is not empty. No key at all, an empty text, null, a number, true or false, a record
    and a list are none. What the text is does not matter here (how long it is, what is in it): what the core
    makes of a key that is a text is the core's to say. Whether a request can be made with it is another question,
    asked only of a save, which goes out under it (`carried`). */
export const isKey = (key: unknown): key is string => typeof key === 'string' && key !== '';

/** The head a save's key goes out as (lib/api.ts, `saveItem`). */
const HEAD = 'Idempotency-Key';
/** A text every runtime makes that head with. */
const IN_ORDER = 'a-key-in-order';
/** Whether this runtime makes that head with `value`. Nothing is thrown, whatever it does. */
const makesHead = (value: string): boolean => {
  try {
    new Headers([[HEAD, value]]);
    return true;
  } catch {
    return false;
  }
};

/** extension#98. Whether a request can be made with this text as the key of a save.
    The key goes out as a head of the request, and the browser does not make a request with every text there. It
    takes the tabs, blanks, line feeds and carriage returns off both ends; what is left may hold no NUL, no line
    feed and no carriage return, and no character above U+00FF (the Fetch standard's "header value", and a head is
    bytes: one for each character). With any other text `fetch` ends before anything is sent, which the extension
    takes for no answer, to be tried again later: the save stayed at the head of the queue, was tried again at
    every look, and the saves behind it were never sent. Nothing was said.
    The rule is not written out here. The runtime is asked, with the question `fetch` asks itself when it makes
    the request: is a head made with it (`new Headers`), or is that thrown. So this draws the line where the
    browser draws it, and goes on doing so when the browser's line moves. tests/unit/queue-entry-key.test.ts holds
    the line text by text as Node draws it, tests/e2e/queue-entry-bad-image-or-title.test.mjs as the browser does
    with a `fetch` that is sent.
    When the runtime makes no head with a text that is in order either, it cannot be asked (there is no `Headers`,
    or it throws whatever it is given): then every key is said to be one a request can be made with, and is left
    as it is. Only a "no" that is about this text takes a key away from a save.
    A key the browser makes a request with is not looked at any further here: one the core does not take (too
    short, too long) is refused by the core, the save is said to be not saved and has its line, and the queue goes
    on. extension#103: one such key is looked at once more where the keys are given (`keyed`): the one of which
    nothing goes out (`goesOut`). This says yes to it as before: a request is made with it. */
export const carried = (key: string): boolean => makesHead(key) || !makesHead(IN_ORDER);

/** The same records, each with a key (`isKey`) and, when the record is a save, with one a request can be made
    with (`carried`) and of which something goes out (`goesOut`). One that has none gets a new one from `newKey`,
    each its own, and everything else of it is what it was. One that has one is the record it was. They are in the
    order they were in. The same list comes back when no record got a key, so that the caller can tell and writes
    nothing.
    Used for the saves that wait (background.ts, `withQueue`) and for the lines that are kept (`withLines`).
    extension#98: which of the two a record is, is told here by the record, not by who calls: one that has a
    `request` is one that is sent, and its key goes out with that request. Every record `withQueue` hands over has
    one: it reads the queue through `bareQueue`, which leaves out what is not a save (lib/address.ts, `isSave`: a
    record with a request, the one place that says what a save is; nothing is decided about that here). A line
    has no `request` (lib/types.ts, `NotSaved`: a key, a title, an address, a time), and its key never goes into
    a request: it only tells the line from the other lines, on the options page and when "Got it" is pressed, and
    any text does that. So a line is left under the text it has, whatever a head would make of it.
    A save under a key no request can be made with gets a new key because that key has never reached the core:
    no request went out under it, so the core keeps nothing under it and the new key cannot make a second item
    of one save.
    extension#103: and so does a save under a key that is nothing but tabs, blanks, line feeds and carriage
    returns. A request is made with such a key, and the head carries nothing of it (`goesOut`): the save went out
    as one without a key, which the core refuses (400, `idempotency_key_required`), so the save ended as not
    saved; and when it was a page with selected text that the core has already, the text was never sent, because
    the page's own request was refused before the core looked at the page. No key ever reached the core with such
    a save either, so the new key cannot make a second item of it. It is asked of a save only, as `carried` is: a
    line under such a key is left as it is. And of the whole key only: one that has such characters at its ends
    and something else between them goes out as that something, may have reached the core so, and is left.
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
  const has = (one: T): boolean => isKey(one.key) && (!('request' in one) || (carried(one.key) && goesOut(one.key)));
  const out = all.map((one) => (has(one) ? one : { ...one, key: newKey() }));
  return out.every((one, i) => one === all[i]) ? all : out;
}

/** extension#100. A key as it goes out: the text the head carries once the browser has made the head of this
    key. That is the key without the tabs, blanks, line feeds and carriage returns at its two ends, and with
    everything else of it as it was (the Fetch standard "normalizes" a header value so; a no-break space, a
    vertical tab or a form feed at an end stays where it is, which `trim` would take off).
    It is not written out here either. The runtime is asked for the head it makes of the key, with the same
    question as in `carried`, so this takes off what the browser takes off, and goes on doing so when that
    moves. tests/unit/queued-selection.test.ts holds it for every code unit as Node does it,
    tests/e2e/queue-entry-bad-image-or-title.test.mjs as the browser does it, against the key the core hears.
    When no head is made with the text (`carried` says no to it), when the runtime cannot be asked, or when what
    it hands back is no text, the key comes back as it is: nothing can be said about what it would go out as.
    Nothing is thrown, whatever the runtime does.
    Used where the key of a selection's own save is made (lib/queue.ts, `selectionLeft`). */
export const asCarried = (key: string): string => {
  try {
    const head = new Headers([[HEAD, key]]).get(HEAD);
    return typeof head === 'string' ? head : key;
  } catch {
    return key;
  }
};

/** extension#103. Whether anything of this key goes out with a request that is made with it: whether the head
    carries a key at all (`isKey` of `asCarried`). Of a key that is nothing but tabs, blanks, line feeds and
    carriage returns the browser leaves nothing when it makes the head, and the request goes out under a head
    that is empty: to the core that is a save without a key.
    The rule is not written out here either, and `trim` is not used. The runtime is asked what the head carries
    (`asCarried`), so this says no to the keys the browser empties and to no other, and goes on doing so when
    that moves: a key of no-break spaces, of a vertical tab or of a form feed looks as empty, `trim` leaves
    nothing of it, and the head carries all of it; it goes out, and what the core makes of it is the core's to
    say. tests/unit/queue-entry-key.test.ts holds it for every code unit as Node does it,
    tests/e2e/queue-entry-bad-image-or-title.test.mjs as the browser does it, against the key the core hears.
    When the runtime hands back an empty head also for a text that is in order, it cannot be asked: then every
    key is said to go out, and is left as it is, as in `carried`. So is a key when there is no `Headers`, when
    it throws, or when what it hands back is no text (`asCarried` gives the key back as it is). Only an empty
    head that is about this key takes a key away from a save. Nothing is thrown, whatever the runtime does.
    Used where the keys are given (`keyed`), for a save and after `carried`. */
const goesOut = (key: string): boolean => isKey(asCarried(key)) || !isKey(asCarried(IN_ORDER));
