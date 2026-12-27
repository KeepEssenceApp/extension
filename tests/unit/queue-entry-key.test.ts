/* extension#93. A save in the stored queue that has no key (none, an empty text, or what is not a text) is given a
   new one when the queue is read, and the queue is written with it before any save is sent. A line that was kept
   of a save that was not saved, under no key, is given one when the worker reads the lines.

   Here: what a key is and the one function that gives one (lib/key.ts, `isKey` and `keyed`), with every kind of
   key that is none and with keys that are texts; that each save gets its own; that what was written is read as it
   is; what the worker reads the queue through, `bareQueue` and then `keyed`, on a queue that also holds an entry
   that is not a save, an address with a `user:password@` part and a picture that is not a picture; the key of a
   selection's own save; the lines of saves the core refused; the lines that were kept before, as the worker reads
   them (`keptAt`, then `keyed`); and the places in the code that hold it together.
   In a browser, with the worker, what is stored, and the order of writing and sending:
   tests/e2e/queue-entry-bad-image-or-title.test.mjs, cases 9 to 14.

   extension#98. A save in the stored queue whose key is a text no request can be made with (lib/key.ts, `carried`)
   is given a new one in the same way, at the same read; a line under such a key is left as it is. Here: where
   the line is, text by text and code unit by code unit, as this runtime draws it; what `keyed` does with a save
   and with a line under such a key; what it does when the runtime cannot be asked. In a browser, with a `fetch`
   that is sent: the same file, cases 15 to 18.
   Made-up entries on example.com only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue } from '../../src/lib/address.ts';
import { isKey, keyed } from '../../src/lib/key.ts';
import { carried } from '../../src/lib/key.ts';
import { asCarried } from '../../src/lib/key.ts';
import { readdirSync } from 'node:fs';
import { keptAt, lineOf, NOT_SAVED_MS, withLine, withoutLine } from '../../src/lib/notsaved.ts';
import { flush, replay, selectionLeft, type Answer } from '../../src/lib/queue.ts';
import type { NotSaved, PendingSave, SaveRequest, SaveResult } from '../../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
/** a key that is plainly nothing, in the shape of one the worker makes */
const key = (n: number) => `00000000-0000-4000-8000-0000000093${String(n).padStart(2, '0')}`;
const request: SaveRequest = { kind: 'link', url: 'https://example.com/made-up-93', title: 'A made-up page 93', entry: 'toolbar' };
/** a save as the extension queues one */
const save = (n: number, more: Partial<PendingSave> = {}): PendingSave => ({
  key: key(n),
  request: { kind: 'link', url: `https://example.com/made-up-93-${n}`, title: `A made-up page ${n}`, entry: 'toolbar' },
  at: NOW - n * 1000,
  ...more,
});
/** what is stored is handed to the functions as the list of saves it is said to be */
const asStored = (queue: unknown): PendingSave[] => queue as PendingSave[];
/** and as the list of lines it is said to be */
const asKept = (lines: unknown): NotSaved[] => lines as NotSaved[];
/** keys are handed out in order, and each one that was handed out is noted */
const maker = (from = 50) => {
  const made: string[] = [];
  return { made, next: () => (made.push(key(from + made.length)), made[made.length - 1]!) };
};
/** stands where no key is to be made */
const never = (): string => assert.fail('a key was made where none was to be');

/** Everything that can stand as a key and is none: [what it is, what stands there]. */
const NONE: [what: string, key: unknown][] = [
  ['undefined', undefined],
  ['an empty text', ''],
  ['null', null],
  ['zero', 0],
  ['a number', 5],
  ['what is not a number', Number.NaN],
  ['true', true],
  ['false', false],
  ['a record with nothing in it', {}],
  ['a record that holds a key', { key: key(1) }],
  ['a list with nothing in it', []],
  ['a list that holds a key', [key(2)]],
];

/** Saves without a key: one that has no `key` at all, one for each of `NONE`, and one with everything else a save
    can have. Each has a request, so each is a save. */
const NOT_KEYS: [what: string, entry: Record<string, unknown>][] = [
  ['no key', { request, at: NOW }],
  ...NONE.map(([what, k]): [string, Record<string, unknown>] => [`a key that is ${what}`, { key: k, request, at: NOW }]),
  ['no key, with a picture, what it waits for and a field the extension does not write', { request, image: { base64: 'AAAA', sha256: '0'.repeat(64), bytes: 3, content_type: 'image/webp' }, busy: { times: 2, until: NOW }, reached: true, more: 1, at: NOW }],
];

/** Keys that are texts and not empty, of every sort: [what it is, the key]. */
const TEXTS: [what: string, key: string][] = [
  ['a UUID', key(3)],
  ['a blank', ' '],
  ['one letter', 'a'],
  ['the word "undefined"', 'undefined'],
  ['the word "null"', 'null'],
  ['a figure', '5'],
  ['the word "true"', 'true'],
  ['what a record is called as a text', '[object Object]'],
  ['longer than the contract takes', 'k'.repeat(200)],
  ['with a line break in it', 'made-up\nkey'],
  ['not in Latin letters', '编造的'],
];
/** extension#98. Of those, the two no request can be made with as the key of a save. extension#103: the one a
    request is made with while the head carries nothing of it, the blank. And the eight a request is made with
    that goes out under a key. */
const NOT_CARRIED = TEXTS.filter(([what]) => what === 'with a line break in it' || what === 'not in Latin letters');
const EMPTIED = TEXTS.filter(([what]) => what === 'a blank');
const CARRIED = TEXTS.filter((one) => !NOT_CARRIED.includes(one) && !EMPTIED.includes(one));

/* ---------------------------------------------------------------- what a key is, and the one function that gives one */

test('what a key is: a text that is not empty. Nothing at all, an empty text, null, a number, true or false, a record and a list are none; a text that is not empty is one, whatever it is (extension#93)', () => {
  for (const [what, k] of NONE) assert.equal(isKey(k), false, what);
  for (const [what, text] of TEXTS) assert.equal(isKey(text), true, what);
});

test('a save that has no key (none at all, an empty text, undefined, null, a number, true or false, a record, a list) gets a new key; everything else of it is what it was; the saves around it are the records they were, in their order; the list that was stored is not changed', () => {
  const [a, b] = [save(1), save(2, { reached: true })];
  assert.equal(NOT_KEYS.length, NONE.length + 2);
  for (const [what, entry] of NOT_KEYS) {
    const stored = asStored([a, entry, b]);
    const before = JSON.stringify(stored);
    const keys = maker();
    const got = keyed(stored, keys.next);
    assert.notEqual(got, stored, `${what}: another list than the stored one, so the caller writes it`);
    assert.deepEqual(keys.made, [key(50)], `${what}: one key is made`);
    assert.deepEqual(got, [a, { ...entry, key: key(50) }, b], `${what}: the key it got, and everything else of it as it was`);
    assert.ok(got[0] === a && got[2] === b, `${what}: the saves around it are the records they were`);
    assert.equal(isKey(got[1]!.key), true, what);
    assert.equal(JSON.stringify(stored), before, `${what}: the list handed in is as it was`);
    assert.deepEqual(keyed(asStored([entry]), maker(60).next), [{ ...entry, key: key(60) }], `${what}: as the only entry`);
  }
});

test('a save whose key is a text a request can be made with, and of which something goes out, is the record it was, whatever else the text is (one the contract does not take): the same list comes back and no key is made (extension#98: until then this was so for every text that is not empty, also for the two a header cannot carry; what they get now is in the case behind this one. extension#103: and until then for the blank, a key the head carries nothing of; it gets a new key now, here and in the cases of extension#103 further down)', () => {
  assert.deepEqual([CARRIED.length, NOT_CARRIED.length, EMPTIED.length], [8, 2, 1], 'eight of the eleven texts, the two, and the blank');
  for (const [what, text] of CARRIED) {
    const queue = [save(1), save(2, { key: text }), save(3)];
    assert.equal(keyed(queue, never), queue, `${what}: the same list`);
    assert.equal(queue[1]!.key, text, what);
  }
  const all = CARRIED.map(([, text], i) => save(10 + i, { key: text }));
  assert.equal(keyed(all, never), all, 'all of them in one queue');
  const none: PendingSave[] = [];
  assert.equal(keyed(none, never), none, 'nothing waits: the same list');
  /* next to one that gets a key, each is still the record it was */
  const mixed = asStored([...all, { request, at: NOW }]);
  const got = keyed(mixed, maker().next);
  assert.ok(all.every((entry, i) => got[i] === entry), 'the records they were');
  assert.equal(got[all.length]!.key, key(50));
  /* extension#103: the blank is a key and a request is made with it, as before; the head carries nothing of it, so
     the save under it gets a new key, and the saves around it are the records they were */
  for (const [what, text] of EMPTIED) {
    assert.ok(isKey(text) && carried(text), `${what}: a key, and a request is made with it`);
    assert.equal(asCarried(text), '', `${what}: the head carries nothing of it`);
    const queue = [save(1), save(2, { key: text }), save(3)];
    const keys = maker();
    const now = keyed(queue, keys.next);
    assert.deepEqual(now.map((e) => e.key), [key(1), key(50), key(3)], `${what}: a new key`);
    assert.deepEqual(keys.made, [key(50)], `${what}: one key is made`);
    assert.ok(now[0] === queue[0] && now[2] === queue[2], `${what}: the saves around it are the records they were`);
    assert.deepEqual(now[1], { ...queue[1]!, key: key(50) }, `${what}: everything else of it as it was`);
  }
});

test('a save whose key is a text no request can be made with (a line break in it; letters that are not Latin) gets a new key, as a save without a key does: everything else of it is what it was, the saves around it are the records they were, the list that was stored is not changed; two saves under the same such text get a key each; a key is made only for a save that needs one, in the order of the queue; what was written is read as it is, so the save has the key it got however often it is read (extension#98)', () => {
  const [a, b] = [save(1), save(2, { reached: true })];
  for (const [what, text] of NOT_CARRIED) {
    assert.equal(isKey(text), true, `${what}: a key, as a text that is not empty is`);
    const entry = save(3, { key: text, reached: true, busy: { times: 2, until: NOW } });
    const stored = [a, entry, b];
    const before = JSON.stringify(stored);
    const keys = maker();
    const got = keyed(stored, keys.next);
    assert.notEqual(got, stored, `${what}: another list than the stored one, so the caller writes it`);
    assert.deepEqual(keys.made, [key(50)], `${what}: one key is made`);
    assert.deepEqual(got, [a, { ...entry, key: key(50) }, b], `${what}: the key it got, and everything else of it as it was`);
    assert.ok(got[0] === a && got[2] === b, `${what}: the saves around it are the records they were`);
    assert.equal(JSON.stringify(stored), before, `${what}: the list handed in is as it was`);
    assert.deepEqual(keyed([entry], maker(60).next), [{ ...entry, key: key(60) }], `${what}: as the only entry`);
    /* read again, also from what is stored: the same list, no key made */
    assert.equal(keyed(got, never), got, `${what}: read again`);
    const kept = JSON.parse(JSON.stringify(got)) as PendingSave[];
    assert.equal(keyed(kept, never), kept, `${what}: read from what is stored`);
  }
  /* two under the same text, next to saves in order, to one without a key and to one a request is made with */
  const [text] = NOT_CARRIED.map(([, t]) => t);
  const stored = asStored([save(4, { key: text }), save(5), { request, at: NOW }, save(6, { key: text }), save(7, { key: 'k'.repeat(200) }), save(8, { key: NOT_CARRIED[1]![1] })]);
  const keys = maker();
  const got = keyed(stored, keys.next);
  assert.deepEqual(got.map((e) => e.key), [key(50), key(5), key(51), key(52), 'k'.repeat(200), key(53)]);
  assert.deepEqual(keys.made, [key(50), key(51), key(52), key(53)], 'four keys for the four that need one');
  assert.ok(got[1] === stored[1] && got[4] === stored[4], 'the two that have a key a request is made with are the records they were');
});

test('each save gets a key of its own: two that have no key get two keys, and so do two whose key is an empty text; a key is made only for a save that needs one, in the order of the queue; as the worker makes them they are UUIDs, no two the same, within what the contract takes and a header can carry', () => {
  const stored = asStored([{ request, at: NOW }, save(1), { request, at: NOW }, { key: '', request, at: NOW }, save(2), { key: '', request, at: NOW }, { key: 5, request, at: NOW }]);
  const keys = maker();
  const got = keyed(stored, keys.next);
  assert.deepEqual(got.map((e) => e.key), [key(50), key(1), key(51), key(52), key(2), key(53), key(54)]);
  assert.deepEqual(keys.made, [key(50), key(51), key(52), key(53), key(54)], 'five keys for the five that need one, and none for the two that have one');
  /* with the worker's own way of making a key (background.ts, `newKey`) */
  const many = asStored(Array.from({ length: 100 }, () => ({ request, at: NOW })));
  const real = keyed(many, () => crypto.randomUUID()).map((e) => e.key);
  assert.equal(new Set(real).size, 100, 'no two the same');
  for (const k of real) {
    assert.match(k, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, 'a UUID');
    assert.ok(k.length >= 8 && k.length <= 128, 'the contract: 8 to 128 characters');
    assert.match(k, /^[\x21-\x7e]+$/, 'what a header can carry');
  }
});

test('what was written is read as it is: the queue with its keys, read again, is the same list and no key is made, also after it went through what is stored; so a save has the key it was given however often it is read', () => {
  const stored = asStored([{ request, at: NOW }, save(1), { key: true, request, at: NOW }, { key: '', request, at: NOW }]);
  const got = keyed(stored, maker().next);
  assert.equal(keyed(got, never), got, 'read again: the same list');
  /* what is stored is kept as JSON: a key that is undefined is no key there */
  const kept = JSON.parse(JSON.stringify(got)) as PendingSave[];
  assert.equal(keyed(kept, never), kept, 'read from what is stored: the same list');
  assert.deepEqual(kept.map((e) => e.key), [key(50), key(1), key(51), key(52)], 'the keys they were given');
  assert.deepEqual(JSON.parse(JSON.stringify(asStored([{ key: undefined, request, at: NOW }]))), [{ request, at: NOW }], 'a key that is undefined is stored as no key');
});

/* ---------------------------------------------------------------- with the rest of what a read of the queue does */

/* Made-up words: nobody's name and nobody's password. */
const CAME = 'https://someone:made-up-word@example.com/a-made-up-page?step=2#part-3';
const WITHOUT = 'https://example.com/a-made-up-page?step=2#part-3';

test('as the worker reads the queue (`bareQueue`, then `keyed`): an entry that is not a save is left out, an address loses its `user:password@` part, a save without a key gets one, in one list; a save that needs none of it is the record it was; read again, nothing more changes; `bareQueue` by itself gives no key (extension#85: it leaves such a save the record it was)', () => {
  const noKeyWithPart = { request: { kind: 'link', url: CAME, title: 'A made-up page', entry: 'toolbar' }, at: NOW };
  const keyWithPart = save(1, { request: { kind: 'link', url: CAME, title: 'A made-up page', entry: 'toolbar' } });
  const noKeyBadPicture = { key: null, request: { kind: 'image', url: 'https://example.com/made-up-picture', entry: 'context-menu' }, image: {}, at: NOW };
  const inOrder = save(2);
  const stored = asStored([5, noKeyWithPart, null, keyWithPart, noKeyBadPicture, { key: key(9), at: NOW }, inOrder]);
  const before = JSON.stringify(stored);

  const bared = bareQueue(stored);
  assert.deepEqual(bared.map((e) => e.key), [undefined, key(1), null, key(2)], '`bareQueue` gives no key: what has none still has none');
  assert.equal(bared[2], noKeyBadPicture, 'and such a save is the record it was');

  const keys = maker();
  const waiting = keyed(bared, keys.next);
  assert.deepEqual(waiting, [
    { ...noKeyWithPart, key: key(50), request: { ...noKeyWithPart.request, url: WITHOUT } },
    { ...keyWithPart, request: { ...keyWithPart.request, url: WITHOUT } },
    { ...noKeyBadPicture, key: key(51) },
    inOrder,
  ], 'the entries that are not saves are left out, the part is out of both addresses, the two saves without a key have one, the picture is what it was');
  assert.equal(waiting[3], inOrder, 'the save in order is the record it was');
  assert.notEqual(waiting, stored, 'another list than the stored one: written, once, with all of it');
  assert.equal(JSON.stringify(stored), before, 'the list that was stored is as it was');
  assert.ok(!/someone|made-up-word/.test(JSON.stringify(waiting)), 'the part is nowhere in what waits');

  /* the next read: neither function has anything to do, so nothing is written */
  const again = bareQueue(waiting);
  assert.equal(again, waiting);
  assert.equal(keyed(again, never), waiting);

  /* when nothing needs a key, what `keyed` hands back is the very list `bareQueue` made: the worker tells by that
     whether a key was given */
  const noneNeeded = bareQueue(asStored([5, keyWithPart, inOrder]));
  assert.equal(keyed(noneNeeded, never), noneNeeded);
  const untouched = [save(3), save(4)];
  assert.equal(keyed(bareQueue(untouched), never), untouched, 'a queue in order: the stored list itself, so nothing is written');
});

/* ---------------------------------------------------------------- the selection's own save */

const WORDS = 'A lease is a credential that runs out.';
const SAVED: SaveResult = { status: 'saved', message_key: 'saved', message: 'Saved.', item_id: 'item_new' };
const THERE: SaveResult = { status: 'duplicate', message_key: 'duplicate', message: 'Already saved.', item_id: 'item_old' };
const refused = (status: number, code = '', reason = ''): Answer => ({ kind: 'refused', status, code, at: 'save', reason });

test('a page that waits without a key, with selected text, answered "already saved": its selection goes out under the key the page was given and ":selection", the second time too; made from the entry as it was stored it would have gone out under "undefined:selection"', async () => {
  const old = { request: { kind: 'link', url: CAME, title: 'A made-up page', text: WORDS, entry: 'toolbar' }, at: 1000 };
  const asRead = keyed(bareQueue(asStored([old])), maker().next);
  assert.deepEqual(asRead, [{ ...old, key: key(50), request: { ...old.request, url: WITHOUT } }]);
  assert.deepEqual(selectionLeft(asRead[0]!, THERE), { key: `${key(50)}:selection`, request: { kind: 'text', text: WORDS, url: WITHOUT, title: 'A made-up page', entry: 'toolbar' }, at: 1000 });
  assert.equal(selectionLeft(asStored([old])[0]!, THERE)!.key, 'undefined:selection', 'from the entry as it was stored: the same key for every such page');

  /* through the queue: the page is there already; the selection is answered 503 the first time, and saved the second */
  const sent: [key: string, kind: string][] = [];
  let n = 0;
  const send = async (e: PendingSave): Promise<Answer> => {
    sent.push([e.key, e.request.kind]);
    n += 1;
    return e.request.kind === 'link' ? { kind: 'answered', result: THERE } : n === 2 ? refused(503) : { kind: 'answered', result: SAVED };
  };
  const first = await flush(asRead, (entry) => replay(entry, send), () => 0);
  assert.deepEqual(first.remaining, [{ ...asRead[0]!, reached: true }], 'the page waits on under the key it was given');
  /* what waits was written with its key, and is read again as it is */
  const second = await flush(keyed(bareQueue(first.remaining), never), (entry) => replay(entry, send), () => 0);
  assert.deepEqual({ sent: second.sent, remaining: second.remaining, rejected: second.rejected, stopped: second.stopped }, { sent: 1, remaining: [], rejected: [], stopped: 'empty' });
  assert.deepEqual(sent, [
    [key(50), 'link'],
    [`${key(50)}:selection`, 'text'],
    [key(50), 'link'],
    [`${key(50)}:selection`, 'text'],
  ], 'every request under the same two keys');
});

/* ---------------------------------------------------------------- the lines of saves the core refused */

test('two saves without a key, two whose key is an empty text and one whose key is a number, each refused by the core: as they are read, each ends under its own key and leaves a line of its own, and "Got it" on one takes that line away and no other; as they were stored, the two without a key left one line between them, and so did the two with an empty key', async () => {
  const titled = (title: string, more: Record<string, unknown> = {}) => ({ ...more, request: { kind: 'link', title, entry: 'toolbar' }, at: NOW });
  const stored = asStored([titled('first'), titled('second'), titled('third', { key: '' }), titled('fourth', { key: '' }), titled('fifth', { key: 5 })]);
  const no = async (): Promise<Answer> => refused(400, 'malformed', 'The request is malformed.');
  const linesOf = async (queue: PendingSave[]) => {
    const report = await flush(queue, (entry) => replay(entry, no), () => NOW);
    assert.deepEqual({ sent: report.sent, remaining: report.remaining, stopped: report.stopped }, { sent: 0, remaining: [], stopped: 'empty' });
    assert.equal(report.rejected.length, 5, 'each is refused');
    return report.rejected.reduce<NotSaved[]>((lines, ended) => withLine(lines, lineOf(ended, NOW)!), []);
  };

  const lines = await linesOf(keyed(bareQueue(stored), maker().next));
  assert.deepEqual(lines, ['first', 'second', 'third', 'fourth', 'fifth'].map((title, i) => ({ key: key(50 + i), title, at: NOW })), 'a line each, under the key it was given');
  assert.deepEqual(withoutLine(lines, key(51)), [lines[0], lines[2], lines[3], lines[4]], '"Got it" on the second: that line is gone and the others are there');
  assert.deepEqual(withoutLine(lines, key(53)), [lines[0], lines[1], lines[2], lines[4]], 'on the fourth: that line is gone, and the third is there');
  assert.deepEqual(lines.reduce<NotSaved[]>((left, line) => withoutLine(left, line.key), lines), [], 'and on every one: no line is left');

  /* before: the lines of the entries as they were stored */
  const were = await linesOf(bareQueue(stored));
  assert.deepEqual(were.map((line) => [line.key, line.title]), [[undefined, 'first'], ['', 'third'], [5, 'fifth']], 'the second save without a key had no line, nor had the second with an empty key: the first one\'s stood for both');
});

/* ---------------------------------------------------------------- the lines that were kept before */

test('lines that were kept under no key, an empty key or a key that is not a text, as the worker reads them (`keptAt`, then `keyed`): each gets a key of its own and everything else of it is what it was; a line under a key is the record it was; "Got it" on one takes that line away and no other; read again, nothing more changes. Together with what else a read of the lines does: a line that has had its seven days is not there and gets no key, an address is without its `user:password@` part', () => {
  const line = (n: number, more: Record<string, unknown> = {}) => ({ title: `A made-up page ${n}`, url: `https://example.com/made-up-93-line-${n}`, at: NOW - n * 1000, ...more });
  const inOrder: NotSaved = { key: key(7), title: 'A made-up page in order', url: 'https://example.com/made-up-93-in-order', at: NOW - 500 };
  const stored = asKept([line(0), line(1), ...NONE.map(([, k], i) => line(2 + i, { key: k })), inOrder]);
  const before = JSON.stringify(stored);
  const keys = maker();
  const got: NotSaved[] = keyed(keptAt(stored, NOW), keys.next);
  assert.equal(keys.made.length, NONE.length + 2, 'a key for each line that had none');
  assert.equal(new Set(got.map((l) => l.key)).size, stored.length, 'no two lines under the same key');
  assert.deepEqual(got, [...stored.slice(0, -1).map((l, i) => ({ ...l, key: key(50 + i) })), inOrder], 'the key it got, and everything else of the line as it was');
  assert.equal(got[got.length - 1], inOrder, 'the line under a key is the record it was');
  assert.equal(JSON.stringify(stored), before, 'the list that was stored is as it was');
  /* "Got it": the page sends the key of the line it shows, which is the one that is stored */
  assert.deepEqual(withoutLine(got, key(51)), got.filter((_, i) => i !== 1), 'the second of the two without a key: that line and no other');
  assert.deepEqual(got.reduce<NotSaved[]>((left, l) => withoutLine(left, l.key), got), [], 'every one: no line is left');
  /* before: by the key as it was stored, no line without a key could be taken away, and an empty key took every line that had one */
  const were = keptAt(asKept([line(0), line(1, { key: '' }), line(2, { key: '' }), inOrder]), NOW);
  assert.deepEqual(withoutLine(were, '').map((l) => l.title), ['A made-up page 0', 'A made-up page in order']);
  /* read again, also from what is stored: the same list, no key made */
  assert.equal(keyed(keptAt(got, NOW), never), got);
  const kept = JSON.parse(JSON.stringify(got)) as NotSaved[];
  assert.equal(keyed(keptAt(kept, NOW), never), kept);
  /* lines in order: the stored list itself, so the worker writes nothing */
  const fine = [inOrder, { ...inOrder, key: key(8) }];
  assert.equal(keyed(keptAt(fine, NOW), never), fine);

  /* with the rest of what a read of the lines does */
  const old = line(0, { at: NOW - NOT_SAVED_MS });
  const withPart = { title: 'A made-up page', url: 'https://someone:made-up-word@example.com/a-made-up-page?step=2#part-3', at: NOW - 1000 };
  const both = maker();
  assert.deepEqual(keyed(keptAt(asKept([old, withPart, inOrder]), NOW), both.next), [{ ...withPart, key: key(50), url: 'https://example.com/a-made-up-page?step=2#part-3' }, inOrder], 'the line that has had its seven days is gone, the part is out of the address, the line has a key: one list, written once');
  assert.deepEqual(both.made, [key(50)], 'no key is made for a line that is not kept');
});

/* ---------------------------------------------------------------- extension#98: a key no request can be made with */

/** Where the line is: [what it is, the text, whether a request can be made with it as the key of a save].
    Each of these was read in a real Chromium (159.0.8154.6), with `new Headers`, with `new Request` and with a
    `fetch` that was sent to the fake core, and in Node (24.14.1) with the first two: all said the same of every
    text. The five with a control character in it that is no tab, line feed, carriage return or NUL are here for
    what a runtime does with them, which is to make the head; what becomes of such a request on its way is not
    said here. */
const LINE: [what: string, text: string, made: boolean][] = [
  ['in order', 'made-up-98-in-order', true],
  ['one letter', 'a', true],
  ['200 letters', 'k'.repeat(200), true],
  ['a tab in it', 'made-up\t98-tab', true],
  ['a blank in it', 'made-up 98-blank', true],
  ['one blank', ' ', true],
  ['three blanks', '   ', true],
  ['a blank before it and after it', ' made-up-98-blanks ', true],
  ['a tab before it and after it', '\tmade-up-98-tabs\t', true],
  ['a line feed before it', '\nmade-up-98-lf-before', true],
  ['a line feed after it', 'made-up-98-lf-after\n', true],
  ['a carriage return and a line feed before it and after it', '\r\nmade-up-98-crlf-around\r\n', true],
  ['a line feed in it', 'made-up\n98-lf', false],
  ['a carriage return in it', 'made-up\r98-cr', false],
  ['a carriage return and a line feed in it', 'made-up\r\n98-crlf', false],
  ['NUL in it', 'made-up\u000098-nul', false],
  ['NUL before it', '\u0000made-up-98-nul-before', false],
  ['NUL after it', 'made-up-98-nul-after\u0000', false],
  ['U+0001 in it', 'made-up\u000198-soh', true],
  ['U+000B in it (a vertical tab)', 'made-up\u000b98-vt', true],
  ['U+000C in it (a form feed)', 'made-up\u000c98-ff', true],
  ['U+001F in it', 'made-up\u001f98-us', true],
  ['U+007F in it (delete)', 'made-up\u007f98-del', true],
  ['U+0080 in it', 'made-up\u008098-c1', true],
  ['U+00A0 in it (a no-break space)', 'made-up\u00a098-nbsp', true],
  ['U+00A0 before it and after it', '\u00a0made-up-98-nbsp-around\u00a0', true],
  ['U+00E9 in it', 'made-up-\u00e9-98', true],
  ['U+00FF in it', 'made-up-\u00ff-98', true],
  ['U+0100 in it', 'made-up-\u0100-98', false],
  ['U+2028 in it (a line separator)', 'made-up\u202898-ls', false],
  ['Chinese', '\u7f16\u9020\u7684-98', false],
  ['an emoji (a pair of surrogates)', 'made-up-\ud83d\ude42-98', false],
  ['half a pair (a lone surrogate)', 'made-up-\ud83d-98', false],
];
/** whether a step is done without anything being thrown */
const makes = (step: () => unknown): boolean => {
  try {
    step();
    return true;
  } catch {
    return false;
  }
};
/** The line as the Fetch standard draws it (https://fetch.spec.whatwg.org/#header-value), written out: the tabs,
    blanks, line feeds and carriage returns at both ends are taken off; what is left holds no NUL, no line feed and
    no carriage return; and every code unit is at most U+00FF, one byte. It is written out here only, to hold the
    runtime's answer against: lib/key.ts does not have it. */
const byTheStandard = (text: string): boolean => {
  const inner = text.replace(/^[\t\n\r ]+/, '').replace(/[\t\n\r ]+$/, '');
  return !/[\u0000\n\r]/.test(inner) && Array.from({ length: text.length }, (_, i) => text.charCodeAt(i)).every((unit) => unit <= 0xff);
};
/** a code unit as it is written: U+000A */
const named = (unit: number) => `U+${unit.toString(16).toUpperCase().padStart(4, '0')}`;

test('where the line is: a request can be made with a text as the key of a save when, with the tabs, blanks, line feeds and carriage returns at its ends taken off, it holds no NUL, no line feed and no carriage return, and no character above U+00FF. `carried` says of each text what this runtime does with it as a head and as a request, and that is what the standard says; and so it does of every code unit there is, in the middle of a key, in front of it and behind it (extension#98)', () => {
  assert.equal(LINE.length, 33);
  for (const [what, text, made] of LINE) {
    assert.equal(carried(text), made, what);
    assert.equal(makes(() => new Headers([['Idempotency-Key', text]])), made, `${what}: a head`);
    assert.equal(makes(() => new Headers({ 'Idempotency-Key': text })), made, `${what}: a head, from a record`);
    assert.equal(makes(() => new Request('https://example.com/made-up-98', { method: 'POST', headers: { 'Idempotency-Key': text } })), made, `${what}: a request`);
    assert.equal(byTheStandard(text), made, `${what}: by the standard`);
  }
  /* every code unit, in the middle of a key, in front of it, behind it: the runtime and the standard say the same */
  const not: Record<'inside' | 'before' | 'after', string[]> = { inside: [], before: [], after: [] };
  let above = 0;
  for (let unit = 0; unit <= 0xffff; unit++) {
    const c = String.fromCharCode(unit);
    for (const [where, text] of [['inside', `made-up${c}98`], ['before', `${c}made-up-98`], ['after', `made-up-98${c}`]] as const) {
      const made = carried(text);
      if (made !== byTheStandard(text)) assert.fail(`${named(unit)} ${where}: ${made ? 'a request is made with it' : 'no request is made with it'}, and the standard says the other`);
      if (!made && unit <= 0xff) not[where].push(named(unit));
      if (made && unit > 0xff) above += 1;
    }
  }
  assert.deepEqual(not, { inside: ['U+0000', 'U+000A', 'U+000D'], before: ['U+0000'], after: ['U+0000'] }, 'up to U+00FF: no request is made with NUL anywhere, nor with a line feed or a carriage return in the middle');
  assert.equal(above, 0, 'above U+00FF: with none, wherever it stands');
  /* the keys the worker makes are on the side a request is made with, and so is the key of a selection`s own save */
  for (let i = 0; i < 100; i++) {
    const made = crypto.randomUUID();
    assert.ok(carried(made) && carried(`${made}:selection`), made);
  }
});

test('a line under a key no request can be made with is the record it was: read as the worker reads the lines (`keptAt`, then `keyed`), the stored list itself comes back and no key is made, so nothing is written; "Got it" on such a line takes that line away and no other. A save under the same text gets a new key: `keyed` tells the two apart by the `request` a save has and a line has not (extension#98)', () => {
  const texts = LINE.filter(([, , made]) => !made).map(([, text]) => text);
  assert.equal(texts.length, 11);
  const lines: NotSaved[] = texts.map((text, i) => ({ key: text, title: `A made-up page ${i}`, url: `https://example.com/made-up-98-line-${i}`, at: NOW - i * 1000 }));
  const before = JSON.stringify(lines);
  assert.ok(lines.every((line) => !('request' in line)), 'a line has no request');
  assert.equal(keyed(lines, never), lines, 'the same list, and no key is made');
  assert.equal(keyed(keptAt(lines, NOW), never), lines, 'as the worker reads them: the stored list itself, so it writes nothing');
  assert.equal(JSON.stringify(lines), before);
  assert.deepEqual(withoutLine(lines, texts[3]!), lines.filter((_, i) => i !== 3), '"Got it" on the fourth: that line and no other');
  assert.deepEqual(lines.reduce<NotSaved[]>((left, line) => withoutLine(left, line.key), lines), [], 'on every one: no line is left');
  /* next to a line without a key: that one gets its key (extension#93), and these are the records they were */
  const mixed = asKept([lines[0], { title: 'A made-up page without a key', at: NOW - 100 }, lines[1]]);
  const keys = maker();
  const got = keyed(keptAt(mixed, NOW), keys.next);
  assert.deepEqual(keys.made, [key(50)], 'one key, for the line that had none');
  assert.ok(got[0] === lines[0] && got[2] === lines[1], 'the two lines under such a key are the records they were');
  assert.equal(got[1]!.key, key(50));
  /* the same texts as the keys of saves: each save gets a new key */
  const saves = texts.map((text, i) => save(20 + i, { key: text }));
  assert.deepEqual(keyed(saves, maker().next).map((e) => e.key), texts.map((_, i) => key(50 + i)), 'a key each, in the order of the queue');
  /* by the `request` and by nothing else: the same record without one is left as it is, and with one it gets a key */
  const record = { key: 'made-up\nkey', title: 'A made-up page', at: NOW };
  assert.equal(keyed([record], never)[0], record, 'no request: it is not sent, and is the record it was');
  assert.deepEqual(keyed([{ ...record, request }], maker().next), [{ ...record, request, key: key(50) }], 'a request: it is sent, so it gets a key a request can be made with');
});

test('as the worker reads the queue (`bareQueue`, then `keyed`), with keys no request can be made with: a record under such a key that has no request is no save and is left out by `bareQueue`, so every record of the queue `keyed` is handed has a request; a page under such a key, with selected text and with a `user:password@` part in its address, gets a new key and is without the part, in the one list that is written; a save in order is the record it was; read again, nothing more changes; answered "already saved", the page sends its selection under the key it got and ":selection", which a request can be made with (extension#98)', () => {
  const noRequest = { key: 'made-up\nkey', at: NOW };
  const page = { key: '编造的', request: { kind: 'link', url: CAME, title: 'A made-up page', text: WORDS, entry: 'toolbar' }, at: 1000 };
  const inOrder = save(2);
  const stored = asStored([noRequest, page, 5, inOrder]);
  const before = JSON.stringify(stored);
  const bared = bareQueue(stored);
  assert.ok(bared.every((entry) => 'request' in entry), 'what `bareQueue` hands on has a request, every record of it');
  assert.deepEqual(bared.map((entry) => entry.key), ['编造的', key(2)], '`bareQueue` gives no key and takes none away');
  const keys = maker();
  const waiting = keyed(bared, keys.next);
  assert.deepEqual(waiting, [{ ...page, key: key(50), request: { ...page.request, url: WITHOUT } }, inOrder], 'the record without a request is left out, the page has a new key and no part, the save in order is as it was');
  assert.equal(waiting[1], inOrder, 'the save in order is the record it was');
  assert.deepEqual(keys.made, [key(50)], 'one key');
  assert.notEqual(waiting, stored, 'another list than the stored one: written, once, with all of it');
  assert.equal(JSON.stringify(stored), before, 'the list that was stored is as it was');
  /* the next read: neither function has anything to do, so nothing is written */
  assert.equal(bareQueue(waiting), waiting);
  assert.equal(keyed(bareQueue(waiting), never), waiting);
  /* its selection's own save */
  const own = selectionLeft(waiting[0]!, THERE);
  assert.equal(own!.key, `${key(50)}:selection`);
  assert.equal(carried(own!.key), true);
  assert.equal(carried(`${page.key}:selection`), false, 'from the entry as it was stored no request could be made with that one either');
});

test('when this runtime cannot be asked (it has no `Headers`; or one that throws whatever it is handed, an error or what is no error), nothing is thrown, no key is taken away from a save and none is made: every text is said to be one a request can be made with, and the queue that is read is the list it was. When the runtime answers again, the save under a key no request can be made with gets its new key (extension#98)', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'Headers')!;
  const queue = [save(1), save(2, { key: 'made-up\nkey' }), save(3, { key: '编造的' })];
  const stands: [what: string, value: unknown][] = [
    ['no `Headers`', undefined],
    ['a `Headers` that throws an error whatever it is handed', class { constructor() { throw new TypeError('made up: no head is made here'); } }],
    ['a `Headers` that throws what is no error', function Headers() { throw 'made up'; }],
  ];
  try {
    for (const [what, value] of stands) {
      Object.defineProperty(globalThis, 'Headers', { value, configurable: true, writable: true, enumerable: false });
      assert.equal(carried('made-up-98-in-order'), true, `${what}: a key in order`);
      assert.equal(carried('made-up\nkey'), true, `${what}: nothing is said against a key when nothing can be said for one`);
      assert.equal(keyed(queue, never), queue, `${what}: the list it was, and no key is made`);
    }
  } finally {
    Object.defineProperty(globalThis, 'Headers', real);
  }
  assert.equal(carried('made-up-98-in-order'), true);
  assert.equal(carried('made-up\nkey'), false);
  const keys = maker();
  assert.deepEqual(keyed(queue, keys.next).map((entry) => entry.key), [key(1), key(50), key(51)], 'asked again: the two get their keys');
});

/* ---------------------------------------------------------------- extension#100: a key as it goes out */

/** a text without the tabs, blanks, line feeds and carriage returns at its two ends: what the Fetch standard says
    a head carries of it (https://fetch.spec.whatwg.org/#concept-header-value-normalize), written out here only */
const withoutEnds = (text: string): string => text.replace(/^[\t\n\r ]+/, '').replace(/[\t\n\r ]+$/, '');

test('what a key goes out as: `asCarried` gives what this runtime`s head carries of it, which is the key without the tabs, blanks, line feeds and carriage returns at its two ends and with everything else of it as it was; a key no head is made with comes back as it is; so it does with every code unit there is, in the middle of a key, in front of it and behind it; asked twice it says the same, and nothing is thrown (extension#100)', () => {
  for (const [what, text, made] of LINE) {
    assert.equal(asCarried(text), made ? new Headers([['Idempotency-Key', text]]).get('Idempotency-Key') : text, what);
    assert.equal(asCarried(text), made ? withoutEnds(text) : text, `${what}: by the standard`);
    assert.equal(asCarried(asCarried(text)), asCarried(text), `${what}: asked of what it gave`);
  }
  assert.equal(asCarried('\r\nmade-up-98-crlf-around\r\n'), 'made-up-98-crlf-around');
  assert.equal(asCarried(' \t\r\nmade-up 100\tkey\n\r\t '), 'made-up 100\tkey', 'what stands in the middle stays');
  assert.equal(asCarried('\u00a0made-up-98-nbsp-around\u00a0'), '\u00a0made-up-98-nbsp-around\u00a0', 'a no-break space stays: `trim` would take it off');
  assert.equal(asCarried('\u000bmade-up-100\u000c\n'), '\u000bmade-up-100\u000c', 'a vertical tab and a form feed stay');
  assert.equal(asCarried('made-up\n100'), 'made-up\n100', 'no head is made with it: as it is');
  assert.equal(asCarried(' \n '), '', 'nothing but what is taken off: nothing is left');
  const off: Record<'inside' | 'before' | 'after', string[]> = { inside: [], before: [], after: [] };
  for (let unit = 0; unit <= 0xffff; unit++) {
    const c = String.fromCharCode(unit);
    for (const [where, text] of [['inside', `made-up${c}100`], ['before', `${c}made-up-100`], ['after', `made-up-100${c}`]] as const) {
      const out = asCarried(text);
      const want = byTheStandard(text) ? withoutEnds(text) : text;
      if (out !== want) assert.fail(`${named(unit)} ${where}: ${JSON.stringify(out)}, and the standard says ${JSON.stringify(want)}`);
      if (out !== text) off[where].push(named(unit));
    }
  }
  assert.deepEqual(off, { inside: [], before: ['U+0009', 'U+000A', 'U+000D', 'U+0020'], after: ['U+0009', 'U+000A', 'U+000D', 'U+0020'] }, 'a tab, a line feed, a carriage return and a blank, at either end, and nothing else anywhere');
});

test('when this runtime cannot be asked (it has no `Headers`; one that throws whatever it is handed; one whose head hands back what is no text), `asCarried` gives the key back as it is and throws nothing, as `carried` says yes to every text then; and the key of a selection`s own save is the page`s key and ":selection", as it was before extension#100, whatever the page`s key ends in. When the runtime answers again, the page`s key that ends in a line feed goes out without it, and so does its selection`s (extension#100)', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'Headers')!;
  const page = (k: string): PendingSave => ({ key: k, request: { kind: 'link', url: 'https://example.com/made-up-100', title: 'A made-up page 100', text: WORDS, entry: 'toolbar' }, at: 1000 });
  const stands: [what: string, value: unknown][] = [
    ['no `Headers`', undefined],
    ['a `Headers` that throws an error whatever it is handed', class { constructor() { throw new TypeError('made up: no head is made here'); } }],
    ['a `Headers` that throws what is no error', function Headers() { throw 'made up'; }],
    ['a `Headers` whose head hands back nothing', class { get() { return null; } }],
    ['a `Headers` whose head hands back what is no text', class { get() { return 5; } }],
    ['a `Headers` that makes a head and throws when it is asked for it', class { get() { throw new TypeError('made up: the head is not handed over'); } }],
  ];
  try {
    for (const [what, value] of stands) {
      Object.defineProperty(globalThis, 'Headers', { value, configurable: true, writable: true, enumerable: false });
      for (const text of ['made-up-100-in-order', 'made-up-100-lf-after\n', ' made-up-100-blanks ', 'made-up\n100', '\u7f16\u9020\u7684-100']) {
        assert.equal(asCarried(text), text, `${what}: ${JSON.stringify(text)} comes back as it is`);
        assert.equal(carried(text), true, `${what}: and nothing is said against it`);
        assert.equal(selectionLeft(page(text), THERE)!.key, `${text}:selection`, `${what}: the selection's key is the page's key and ":selection"`);
      }
    }
  } finally {
    Object.defineProperty(globalThis, 'Headers', real);
  }
  assert.equal(asCarried('made-up-100-lf-after\n'), 'made-up-100-lf-after');
  assert.equal(selectionLeft(page('made-up-100-lf-after\n'), THERE)!.key, 'made-up-100-lf-after:selection');
});

test('as the worker reads the queue (`bareQueue`, then `keyed`), pages with selected text under keys of every kind: a page under a key no request can be made with gets a new key, a page under any other is the record it was, also one whose key ends in a line break; so each page that is sent, and may be answered "already saved", has a key a request is made with, and of each the selection`s key is one a request is made with too: taking the ends off never leaves one that is not (extension#100)', () => {
  const selected = (k: string, n: number): PendingSave => ({ key: k, request: { kind: 'link', url: `https://example.com/made-up-100-${n}`, title: `A made-up page 100-${n}`, text: WORDS, entry: 'toolbar' }, at: 1000 + n });
  /** [the page's key as it is stored, what it waits under (null: a new key), its selection's key from the key it waits under] */
  const kinds: [stored: string, waits: string | null, selection: (waits: string) => string][] = [
    ['made-up-100-a', 'made-up-100-a', (k) => `${k}:selection`],
    ['made-up-100-b ', 'made-up-100-b ', (k) => `${k}:selection`],
    ['\nmade-up-100-c', '\nmade-up-100-c', (k) => `${k}:selection`],
    ['made-up-100-d\n', 'made-up-100-d\n', () => 'made-up-100-d:selection'],
    ['made-up-100-e\r\n\t', 'made-up-100-e\r\n\t', () => 'made-up-100-e:selection'],
    ['made-up-100-f\u00a0\n', 'made-up-100-f\u00a0\n', () => 'made-up-100-f\u00a0:selection'],
    ['made-up\n100-g', null, (k) => `${k}:selection`],
    ['made-up-100-h\n\u00a0', null, (k) => `${k}:selection`],
    ['made-up-100-i\u0000\n', null, (k) => `${k}:selection`],
    ['\u7f16\u9020\u7684-100-j\n', null, (k) => `${k}:selection`],
  ];
  const stored = kinds.map(([k], n) => selected(k, n));
  const keys = maker();
  const waiting = keyed(bareQueue(stored), keys.next);
  assert.deepEqual(keys.made, [key(50), key(51), key(52), key(53)], 'a new key for each of the four no request can be made with, and for no other');
  let given = 0;
  kinds.forEach(([was, waits, selection], n) => {
    const entry = waiting[n]!;
    if (waits === null) assert.deepEqual(entry, { ...stored[n]!, key: key(50 + given++) }, `${JSON.stringify(was)}: a new key, and everything else of it as it was`);
    else assert.equal(entry, stored[n], `${JSON.stringify(was)}: the record it was`);
    assert.equal(carried(entry.key), true, `${JSON.stringify(was)}: what is sent has a key a request is made with`);
    const own = selectionLeft(entry, THERE)!;
    assert.equal(own.key, selection(entry.key), `${JSON.stringify(was)}: its selection's key`);
    assert.equal(carried(own.key), true, `${JSON.stringify(was)}: a request is made with its selection's key`);
  });
  /* and so for every text there is in front of a key, behind it and on both sides of it: tests/unit/queued-selection.test.ts */
});

/* ---------------------------------------------------------------- extension#103: a key that goes out as no key at all */

/* A save's key goes out as a head of the request, and the browser takes the tabs, blanks, line feeds and carriage
   returns off both ends of it (extension#100, `asCarried`). Of a key that is made of nothing else, nothing is left:
   a request is made with it, under a head that carries no key. The core refuses a save without a key (400,
   `idempotency_key_required`), so such a save ended as not saved; and when it was a page with selected text that
   the core has already, the text was never sent. v1.4.11 did that.
   Such a save is given a new key when the queue is read, as a save without a key and one under an empty key are
   (extension#93): no key ever reached the core with it, so the core keeps nothing under it. The runtime is asked
   what the head carries of the key; the rule is not written out in the source, and `trim` is not used (it takes
   off more than the browser does). A line is left under the key it has, as before (extension#98). A key that
   has something else in it is left as it is, also when that is a no-break space: a request goes out under it, and
   what the core makes of it is the core's to say.
   In a browser: tests/e2e/queue-entry-bad-image-or-title.test.mjs, cases 22 to 25; through the queue, with the
   selected text: tests/unit/queued-selection.test.ts. */

/** Keys that are nothing but tabs, blanks, line feeds and carriage returns: [what it is, the key]. The first five
    are the ones that were measured in a browser on the ticket. */
const NOTHING_LEFT: [what: string, key: string][] = [
  ['a blank', ' '],
  ['a line feed', '\n'],
  ['a blank, a line feed and a blank', ' \n '],
  ['a tab', '\t'],
  ['a carriage return and a line feed', '\r\n'],
  ['three blanks', '   '],
  ['all four, there and back', '\t \r\n\n\r \t'],
];
/** Keys that look as empty and are not: a request is made with each, and the head carries something of it.
    [what it is, the key, what the head carries of it]. Of the first six `trim` leaves nothing. */
const SOMETHING_LEFT: [what: string, key: string, carries: string][] = [
  ['a no-break space (U+00A0)', '\u00a0', '\u00a0'],
  ['eight no-break spaces', '\u00a0'.repeat(8), '\u00a0'.repeat(8)],
  ['a no-break space between two blanks', ' \u00a0 ', '\u00a0'],
  ['a vertical tab (U+000B)', '\u000b', '\u000b'],
  ['a form feed (U+000C)', '\u000c', '\u000c'],
  ['a vertical tab between two line feeds', '\n\u000b\n', '\u000b'],
  ['a next line (U+0085)', '\u0085', '\u0085'],
  ['one letter between two blanks', ' a ', 'a'],
  ['a key in order between all four', ' \t\r\nmade-up-103-key\n\r\t ', 'made-up-103-key'],
  ['a key in order with a line feed after it', 'made-up-103-key\n', 'made-up-103-key'],
  ['a blank in the middle of it', 'made-up 103', 'made-up 103'],
];

test('a save whose key is nothing but tabs, blanks, line feeds and carriage returns gets a new key, as a save without a key does: a request is made with such a key and the head carries nothing of it. Everything else of the save is what it was, the saves around it are the records they were, the list that was stored is not changed; two saves under the same such key get a key each; what was written is read as it is, so the save has the key it got however often it is read; the same record without a request is a line and is left as it is. And for every code unit there is, as a key of that one unit, of that unit three times and of that unit between two blanks: the save gets a new key when no request can be made with the key (extension#98) or the head carries nothing of it, and is the record it was otherwise; the head carries nothing of a tab, a line feed, a carriage return and a blank, and of no other (extension#103)', () => {
  const [a, b] = [save(1), save(2, { reached: true })];
  for (const [what, text] of NOTHING_LEFT) {
    assert.equal(isKey(text), true, `${what}: a key, as a text that is not empty is`);
    assert.equal(carried(text), true, `${what}: a request is made with it`);
    assert.equal(asCarried(text), '', `${what}: and the head carries nothing of it`);
    assert.equal(withoutEnds(text), '', `${what}: by the standard`);
    const entry = save(3, { key: text, reached: true, busy: { times: 2, until: NOW } });
    const stored = [a, entry, b];
    const before = JSON.stringify(stored);
    const keys = maker();
    const got = keyed(stored, keys.next);
    assert.notEqual(got, stored, `${what}: another list than the stored one, so the caller writes it`);
    assert.deepEqual(keys.made, [key(50)], `${what}: one key is made`);
    assert.deepEqual(got, [a, { ...entry, key: key(50) }, b], `${what}: the key it got, and everything else of it as it was`);
    assert.ok(got[0] === a && got[2] === b, `${what}: the saves around it are the records they were`);
    assert.equal(JSON.stringify(stored), before, `${what}: the list handed in is as it was`);
    assert.deepEqual(keyed([entry], maker(60).next), [{ ...entry, key: key(60) }], `${what}: as the only entry`);
    /* read again, also from what is stored: the same list, no key made */
    assert.equal(keyed(got, never), got, `${what}: read again`);
    const kept = JSON.parse(JSON.stringify(got)) as PendingSave[];
    assert.equal(keyed(kept, never), kept, `${what}: read from what is stored`);
    /* by the `request` and by nothing else: the same record without one is a line, and is left as it is */
    const record = { key: text, title: 'A made-up page', at: NOW };
    assert.equal(keyed([record], never)[0], record, `${what}: no request: it is not sent, and is the record it was`);
    assert.deepEqual(keyed([{ ...record, request }], maker().next), [{ ...record, request, key: key(50) }], `${what}: a request: it is sent, so it gets a key that goes out as one`);
  }
  /* two under the same key, next to saves in order, to one without a key, to one no request can be made with and to
     one that only looks as empty */
  const stored = asStored([save(4, { key: ' ' }), save(5), { request, at: NOW }, save(6, { key: ' ' }), save(7, { key: '\u00a0' }), save(8, { key: 'made-up\nkey' }), save(9, { key: '\r\n' })]);
  const keys = maker();
  const got = keyed(stored, keys.next);
  assert.deepEqual(got.map((e) => e.key), [key(50), key(5), key(51), key(52), '\u00a0', key(53), key(54)]);
  assert.deepEqual(keys.made, [key(50), key(51), key(52), key(53), key(54)], 'five keys for the five that need one');
  assert.ok(got[1] === stored[1] && got[4] === stored[4], 'the save in order and the one under a no-break space are the records they were');
  /* every code unit there is */
  const gone: string[] = [];
  for (let unit = 0; unit <= 0xffff; unit++) {
    const c = String.fromCharCode(unit);
    for (const [where, text] of [['alone', c], ['three times', c + c + c], ['between two blanks', ` ${c} `]] as const) {
      const one = save(1, { key: text });
      const given = keyed([one], () => key(50))[0] !== one;
      const want = !byTheStandard(text) || withoutEnds(text) === '';
      if (given !== want) assert.fail(`${named(unit)} ${where}: ${given ? 'the save got a new key' : 'the save is the record it was'}, and the standard says the other`);
      if (where === 'alone' && given && carried(text)) gone.push(named(unit));
    }
  }
  assert.deepEqual(gone, ['U+0009', 'U+000A', 'U+000D', 'U+0020'], 'a request is made with it and the head carries nothing of it: a tab, a line feed, a carriage return and a blank, and no other');
});

test('a save whose key only looks as empty is the record it was: a no-break space, a vertical tab, a form feed or a next line, alone or between blanks and line feeds; and a key that has tabs, blanks, line feeds or carriage returns at its ends and something else in it. A request is made with each and the head carries something of it, so it is left under the key it may have gone out under: the same list comes back and no key is made. Of six of them `trim` leaves nothing: asked that way, each would get another key (extension#103)', () => {
  assert.equal(SOMETHING_LEFT.length, 11);
  for (const [what, text, carries] of SOMETHING_LEFT) {
    assert.equal(carried(text), true, `${what}: a request is made with it`);
    assert.equal(asCarried(text), carries, `${what}: what the head carries of it`);
    assert.equal(new Headers([['Idempotency-Key', text]]).get('Idempotency-Key'), carries, `${what}: as this runtime makes the head`);
    const queue = [save(1), save(2, { key: text, reached: true }), save(3)];
    assert.equal(keyed(queue, never), queue, `${what}: the same list, and no key is made`);
    assert.equal(queue[1]!.key, text, what);
  }
  const all = SOMETHING_LEFT.map(([, text], i) => save(10 + i, { key: text }));
  assert.equal(keyed(all, never), all, 'all of them in one queue');
  assert.deepEqual(
    SOMETHING_LEFT.filter(([, text]) => text.trim() === '').map(([what]) => what),
    ['a no-break space (U+00A0)', 'eight no-break spaces', 'a no-break space between two blanks', 'a vertical tab (U+000B)', 'a form feed (U+000C)', 'a vertical tab between two line feeds'],
    'of these six `trim` leaves nothing, and the head carries something: `trim` is not what the browser does',
  );
  /* next to one that gets a key, each is still the record it was */
  const mixed = [...all, save(40, { key: 'made-up\nkey' })];
  const got = keyed(mixed, maker().next);
  assert.ok(all.every((entry, i) => got[i] === entry), 'the records they were');
  assert.equal(got[all.length]!.key, key(50));
});

test('a line under a key that is nothing but tabs, blanks, line feeds and carriage returns is the record it was: read as the worker reads the lines (`keptAt`, then `keyed`), the stored list itself comes back and no key is made, so nothing is written; "Got it" on such a line takes that line away and no other; next to a line without a key, that one gets its key and these are the records they were (extension#103: a line is left as it was before, extension#98)', () => {
  const lines: NotSaved[] = NOTHING_LEFT.map(([, text], i) => ({ key: text, title: `A made-up page ${i}`, url: `https://example.com/made-up-103-line-${i}`, at: NOW - i * 1000 }));
  const before = JSON.stringify(lines);
  assert.ok(lines.every((line) => !('request' in line)), 'a line has no request');
  assert.equal(keyed(lines, never), lines, 'the same list, and no key is made');
  assert.equal(keyed(keptAt(lines, NOW), never), lines, 'as the worker reads them: the stored list itself, so it writes nothing');
  assert.equal(JSON.stringify(lines), before);
  assert.deepEqual(withoutLine(lines, '\t'), lines.filter((_, i) => i !== 3), '"Got it" on the fourth: that line and no other');
  assert.deepEqual(lines.reduce<NotSaved[]>((left, line) => withoutLine(left, line.key), lines), [], 'on every one: no line is left');
  const mixed = asKept([lines[0], { title: 'A made-up page without a key', at: NOW - 100 }, lines[1]]);
  const keys = maker();
  const got = keyed(keptAt(mixed, NOW), keys.next);
  assert.deepEqual(keys.made, [key(50)], 'one key, for the line that had none');
  assert.ok(got[0] === lines[0] && got[2] === lines[1], 'the two lines under such a key are the records they were');
  assert.equal(got[1]!.key, key(50));
});

test('when this runtime cannot be asked what a head carries (it has no `Headers`; one that throws whatever it is handed; one whose head hands back nothing, or what is no text, or throws when it is asked; one whose head hands back an empty text whatever it was made of), no key is taken away from a save and none is made: a save under a key that is nothing but tabs, blanks, line feeds and carriage returns is the record it was, and the queue that is read is the list it was. Only an empty head that is about this key takes the key away (extension#103)', () => {
  const real = Object.getOwnPropertyDescriptor(globalThis, 'Headers')!;
  const queue = [save(1), ...NOTHING_LEFT.map(([, text], i) => save(2 + i, { key: text })), save(20, { key: ' made-up-103 ' })];
  const stands: [what: string, value: unknown][] = [
    ['no `Headers`', undefined],
    ['a `Headers` that throws an error whatever it is handed', class { constructor() { throw new TypeError('made up: no head is made here'); } }],
    ['a `Headers` that throws what is no error', function Headers() { throw 'made up'; }],
    ['a `Headers` whose head hands back nothing', class { get() { return null; } }],
    ['a `Headers` whose head hands back what is no text', class { get() { return 5; } }],
    ['a `Headers` that makes a head and throws when it is asked for it', class { get() { throw new TypeError('made up: the head is not handed over'); } }],
    ['a `Headers` whose head hands back an empty text whatever it was made of', class { get() { return ''; } }],
  ];
  try {
    for (const [what, value] of stands) {
      Object.defineProperty(globalThis, 'Headers', { value, configurable: true, writable: true, enumerable: false });
      assert.equal(keyed(queue, never), queue, `${what}: the list it was, and no key is made`);
      assert.equal(keyed([queue[1]!], never)[0], queue[1], `${what}: the save under a blank is the record it was`);
    }
  } finally {
    Object.defineProperty(globalThis, 'Headers', real);
  }
  assert.equal(asCarried(' '), '', 'asked again: the head carries nothing of a blank');
  assert.equal(asCarried(' made-up-103 '), 'made-up-103');
});

/* ---------------------------------------------------------------- the places in the code that hold it together */

/** every source file of the extension that is written by hand: its path under src/ */
const sourceFiles = (): string[] =>
  (readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[])
    .map((path) => path.split('\\').join('/'))
    .filter((path) => path.endsWith('.ts') && !path.startsWith('generated/'))
    .sort();

test('the worker gives the keys in the one place that reads the queue, to the queue as it is to wait; writes it at once when a key was given, before what is to be done with the queue is done, so before any save is sent; and hands on that queue and no other. It gives the lines their keys in the one place that reads the lines for a change, and writes them with that change. "Got it" is listened to for a key that is a text, and the page sends the key of the line as it is stored. The function that gives the keys makes none itself', () => {
  const background = read('background.ts');
  const withQueue = background.slice(background.indexOf('function withQueue<T>('), background.indexOf('/** Puts one save in the queue.'));
  const steps = [
    "const { queue = [] } = await read('queue');",
    'const bared = bareQueue(queue);',
    'const waiting = keyed(bared, newKey);',
    'const given = waiting !== bared;',
    'if (given) await write({ queue: waiting });',
    'const out = await change(waiting);',
    'if (out.queue !== (given ? waiting : queue)) await write({ queue: out.queue });',
    'return out.value;',
  ];
  const at = steps.map((step) => withQueue.indexOf(`    ${step}\n`));
  assert.ok(at.every((place) => place > 0), `each step is there: ${at.join(' ')}`);
  assert.deepEqual(at, [...at].sort((x, y) => x - y), 'in this order: read, without the part, with its keys, written when a key was given, then what is to be done with it, then what that handed back');
  assert.equal(withQueue.split('change(').length - 1, 1, 'what is to be done with the queue is handed the queue once: with its keys');
  /* the sending is inside what `withQueue` is handed, so it comes after the write */
  assert.match(background, /const report = await withQueue\(async \(queue\) => \{\n +if \(!queue\.length\) return \{ queue, value: null \};\n +const r = await flush\(queue, /);
  /* the lines: read as they are to be kept now, each with a key, and written when that is not what is stored */
  const withLines = background.slice(background.indexOf('function withLines('), background.indexOf('const tidy = '));
  assert.ok(withLines.includes("    const { notSaved = [] } = await read('notSaved');\n    const out = change(keyed(keptAt(notSaved, Date.now()), newKey));\n    if (out !== notSaved) await write({ notSaved: out });\n"));
  assert.equal(background.split('write({ notSaved').length - 1, 1, 'the lines are written in that one place, once for a change');
  /* keys are given in those two places and nowhere else, and made in one */
  assert.equal(background.split('keyed(').length - 1, 2, 'for the queue and for the lines');
  assert.ok(background.includes('\nconst newKey = (): string => crypto.randomUUID();\n'));
  assert.equal(background.split('newKey').length - 1, 3, 'made in one place, used in those two');
  assert.equal(background.split('key: crypto.randomUUID()').length - 1, 1, 'and the key of a save that is pressed where it always was (`newSave`)');
  /* "Got it": the page sends the key of the line, and the worker listens when it is a text; the page writes no line and gives no key */
  assert.ok(background.includes("  else if (m?.type === 'ke-seen' && typeof m.key === 'string') {\n    const key = m.key;"));
  const options = read('options.ts');
  assert.ok(options.includes("chrome.runtime.sendMessage({ type: 'ke-seen', key: line.key })"));
  assert.ok(!/keyed\(|isKey\(|randomUUID|lib\/key/.test(options), 'the options page gives no key: it shows the lines as they are stored');
  /* the selection's key is made from the page that is handed over, and a line's key is its save's */
  assert.ok(read('lib/queue.ts').includes('  return request ? { key: keyOfSelection(page.key), request, at: page.at } : null;\n'));
  /* extension#100: and of nothing but the page's key: as it is stored where a request can be made with it and ":selection", as it goes out where not */
  assert.ok(read('lib/queue.ts').includes('\nconst keyOfSelection = (page: string): string => {\n  const whole = `${page}${SELECTION_KEY}`;\n  return carried(whole) ? whole : `${asCarried(page)}${SELECTION_KEY}`;\n};\n'));
  assert.ok(read('lib/notsaved.ts').includes('  const { key, request } = ended.entry;\n'));
  /* lib/key.ts: the keys are handed in; nothing there makes one, reads a clock or touches what is stored */
  const code = read('lib/key.ts').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(
    code.replace(/\n{2,}/g, '\n').trim(),
    [
      "export const isKey = (key: unknown): key is string => typeof key === 'string' && key !== '';",
      "const HEAD = 'Idempotency-Key';",
      "const IN_ORDER = 'a-key-in-order';",
      'const makesHead = (value: string): boolean => {',
      '  try {',
      '    new Headers([[HEAD, value]]);',
      '    return true;',
      '  } catch {',
      '    return false;',
      '  }',
      '};',
      'export const carried = (key: string): boolean => makesHead(key) || !makesHead(IN_ORDER);',
      'export function keyed<T extends { key: string }>(all: T[], newKey: () => string): T[] {',
      "  const has = (one: T): boolean => isKey(one.key) && (!('request' in one) || (carried(one.key) && goesOut(one.key)));",
      '  const out = all.map((one) => (has(one) ? one : { ...one, key: newKey() }));',
      '  return out.every((one, i) => one === all[i]) ? all : out;',
      '}',
      'export const asCarried = (key: string): string => {',
      '  try {',
      '    const head = new Headers([[HEAD, key]]).get(HEAD);',
      "    return typeof head === 'string' ? head : key;",
      '  } catch {',
      '    return key;',
      '  }',
      '};',
      'const goesOut = (key: string): boolean => isKey(asCarried(key)) || !isKey(asCarried(IN_ORDER));',
    ].join('\n'),
    'all there is in it',
  );
  /* extension#103: whether anything of a key goes out is asked in that one line of `keyed`, of a save and after
     `carried`; it is not handed out of the file, and nothing else in the source names it or asks it its own way */
  assert.equal(code.split('goesOut').length - 1, 2, 'said once and asked once');
  assert.deepEqual(sourceFiles().filter((path) => /\bgoesOut\b/.test(read(path).replace(/\/\*[\s\S]*?\*\//g, ''))), ['lib/key.ts'], 'named in the code of that file only');
  assert.ok(!/\.trim\(|\\s/.test(code), 'no `trim` and no rule written out: the runtime is asked');
  /* extension#98: the head the runtime is asked about is the head the key goes out as, and it goes out in one place */
  assert.ok(read('lib/api.ts').includes("  call(c, 'POST', '/v1/items', isSaveResult, { bearer: c.credential, json: request, headers: { 'Idempotency-Key': idempotencyKey } });\n"));
  assert.equal(code.split("'Idempotency-Key'").length - 1, 1, 'named once there');
  assert.equal(sourceFiles().reduce((n, path) => n + read(path).split("'Idempotency-Key'").length - 1, 0), 2, 'and in the whole source in those two places: where it is sent and where it is asked about');
  assert.ok(!/crypto|randomUUID|Math\.random|Date\.now|new Date|chrome\./.test(code), 'no key is made there, and there is no clock and no storage');
  /* nothing else in the source gives a key or says what one is */
  for (const path of ['lib/address.ts', 'lib/notsaved.ts', 'lib/store.ts', 'page.ts']) assert.ok(!/keyed\(|isKey\(|lib\/key|\.\/key\.ts/.test(read(path)), path);
  /* extension#100: lib/queue.ts asks two things about a key (can a request be made with it, what does it go out as) and
     takes nothing else from there: this line, letter for letter, is the one place it names that file in its code. It
     gives no key, makes none, and says nothing about what one is */
  const queue = read('lib/queue.ts');
  assert.ok(queue.includes("\nimport { asCarried, carried } from './key.ts';\n"), 'the two questions, and nothing else');
  assert.equal(queue.replace(/\/\*[\s\S]*?\*\//g, '').split('key.ts').length - 1, 1, 'named once in its code: in that line');
  assert.ok(!/keyed\(|isKey\(|randomUUID|crypto/.test(queue), 'lib/queue.ts gives no key and makes none');
  /* extension#102: and it asks them in one place, where the key of a selection is made. Without its comments the two
     names stand four times in the file: twice in that line and twice in `keyOfSelection`, which is held letter for
     letter above. Asked anywhere else (which entries are one, which is taken in, under which key one is sent again,
     which is refused, which is counted as sent), a name stands a fifth time. The comments taken out are the ones
     between a slash with a star and a star with a slash, as in the count above; none of the others in the file names
     them, and one that did would be counted */
  assert.equal(queue.replace(/\/\*[\s\S]*?\*\//g, '').match(/\b(?:asCarried|carried)\b/g)?.length, 4, 'the two names stand four times in its code: in that line and in `keyOfSelection`, two each');
  /* extension#106: nor does it ask them through `keyOfSelection` anywhere else. Without its comments that name stands
     twice in the file: where it is made and in `selectionLeft`, both held letter for letter above. Asked through it
     in another place (which entries are one, which is taken in, under which key one is sent again, which is refused,
     which is counted as sent), neither of the two names is written again and the count above stays four, but this
     name stands a third time. The comments are taken out as in the two counts above, and one of the others that
     named it would be counted */
  assert.equal(queue.replace(/\/\*[\s\S]*?\*\//g, '').match(/\bkeyOfSelection\b/g)?.length, 2, '`keyOfSelection` stands twice in its code: where it is made and in `selectionLeft`');
});
