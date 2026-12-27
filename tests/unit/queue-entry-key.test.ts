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
   Made-up entries on example.com only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue } from '../../src/lib/address.ts';
import { isKey, keyed } from '../../src/lib/key.ts';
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

test('a save whose key is a text that is not empty is the record it was, whatever the text is (one the contract does not take, one a header cannot carry): the same list comes back and no key is made', () => {
  for (const [what, text] of TEXTS) {
    const queue = [save(1), save(2, { key: text }), save(3)];
    assert.equal(keyed(queue, never), queue, `${what}: the same list`);
    assert.equal(queue[1]!.key, text, what);
  }
  const all = TEXTS.map(([, text], i) => save(10 + i, { key: text }));
  assert.equal(keyed(all, never), all, 'all of them in one queue');
  const none: PendingSave[] = [];
  assert.equal(keyed(none, never), none, 'nothing waits: the same list');
  /* next to one that gets a key, each is still the record it was */
  const mixed = asStored([...all, { request, at: NOW }]);
  const got = keyed(mixed, maker().next);
  assert.ok(all.every((entry, i) => got[i] === entry), 'the records they were');
  assert.equal(got[all.length]!.key, key(50));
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

/* ---------------------------------------------------------------- the places in the code that hold it together */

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
  assert.ok(read('lib/queue.ts').includes('  return request ? { key: `${page.key}${SELECTION_KEY}`, request, at: page.at } : null;\n'));
  assert.ok(read('lib/notsaved.ts').includes('  const { key, request } = ended.entry;\n'));
  /* lib/key.ts: the keys are handed in; nothing there makes one, reads a clock or touches what is stored */
  const code = read('lib/key.ts').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(code.replace(/\n{2,}/g, '\n').trim(), "export const isKey = (key: unknown): key is string => typeof key === 'string' && key !== '';\nexport function keyed<T extends { key: string }>(all: T[], newKey: () => string): T[] {\n  const out = all.map((one) => (isKey(one.key) ? one : { ...one, key: newKey() }));\n  return out.every((one, i) => one === all[i]) ? all : out;\n}", 'all there is in it');
  assert.ok(!/crypto|randomUUID|Math\.random|Date\.now|new Date|chrome\./.test(code), 'no key is made there, and there is no clock and no storage');
  /* nothing else in the source gives a key or says what one is */
  for (const path of ['lib/address.ts', 'lib/queue.ts', 'lib/notsaved.ts', 'lib/store.ts', 'page.ts']) assert.ok(!/keyed\(|isKey\(|lib\/key|\.\/key\.ts/.test(read(path)), path);
});
