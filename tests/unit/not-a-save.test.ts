/* extension#85. An entry of the stored queue that is not a save is skipped and dropped, and nothing is thrown over
   it: the saves behind it are sent as usual.

   Here: the one place that decides what a save is (lib/address.ts, `isSave`), with every kind that is not one and
   with the entries that are still saves whatever else is odd about them; what the worker reads the queue through
   (`bareQueue`) with each kind in front of the saves, between them, behind them and as the only entry; what is
   stored as the queue and is not a list; that what is read is what is sent and what a new save is added to; and
   the places in the code that hold it together. In a browser, with the worker's start and the sending:
   tests/e2e/queue-entry-not-a-save.test.mjs.
   Made-up entries on example.com only. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue, isSave, savesOf } from '../../src/lib/address.ts';
import { enqueue, flush, waitsForCore } from '../../src/lib/queue.ts';
import type { PendingSave } from '../../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
/** a key that is plainly nothing */
const key = (n: number) => `00000000-0000-4000-8000-0000000008${String(n).padStart(2, '0')}`;
/** a save as the extension queues one */
const save = (n: number, more: Partial<PendingSave> = {}): PendingSave => ({
  key: key(n),
  request: { kind: 'link', url: `https://example.com/made-up-${n}`, title: `A made-up page ${n}`, entry: 'toolbar' },
  at: NOW - n * 1000,
  ...more,
});
const request = save(50).request;
/** what is stored is handed to the functions as the list of saves it is said to be */
const asStored = (queue: unknown): PendingSave[] => queue as PendingSave[];

/** Every kind of entry that is not a save: [what it is, the entry]. */
const NOT_SAVES: [what: string, entry: unknown][] = [
  ['null', null],
  ['a number', 5],
  ['a text', 'made-up'],
  ['true', true],
  ['false', false],
  ['a list', []],
  ['a list that holds a save', [save(60)]],
  ['a key and a time, no request', { key: key(70), at: NOW }],
  ['a record with nothing in it', {}],
  ['its request is null', { key: key(71), request: null, at: NOW }],
  ['its request is a number', { key: key(72), request: 5, at: NOW }],
  ['its request is a text', { key: key(73), request: 'made-up', at: NOW }],
  ['its request is true', { key: key(74), request: true, at: NOW }],
  ['its request is false', { key: key(75), request: false, at: NOW }],
  ['its request is a list', { key: key(76), request: [], at: NOW }],
  ['its request is a list that holds a request', { key: key(77), request: [request], at: NOW }],
];

/** Entries that have a request, and something else about them is not as the extension writes it. Each is taken for
    a save and left as it is: it may be somebody's, and what is sent is the core's to judge. */
const STILL_SAVES: [what: string, entry: unknown][] = [
  ['a request with nothing in it', { key: key(80), request: {}, at: NOW }],
  ['a request without a kind', { key: key(81), request: { url: 'https://example.com/made-up-81' }, at: NOW }],
  ['no key', { request, at: NOW }],
  ['a key that is a number', { key: 5, request, at: NOW }],
  ['an empty key', { key: '', request, at: NOW }],
  ['no time', { key: key(82), request }],
  ['a time that is a text', { key: key(83), request, at: 'made-up' }],
  ['a picture that is a record with nothing in it', { key: key(84), request, image: {}, at: NOW }],
  ['a picture that is a text', { key: key(85), request, image: 'made-up', at: NOW }],
  ['what it waits for is true', { key: key(86), request, busy: true, at: NOW }],
  ['`reached` is a text', { key: key(87), request, reached: 'made-up', at: NOW }],
  ['an address that is a number', { key: key(88), request: { kind: 'link', url: 5 }, at: NOW }],
  ['a title that is a number', { key: key(89), request: { kind: 'link', url: 'https://example.com/made-up-89', title: 5 }, at: NOW }],
  ['a field the extension does not write', { key: key(90), request, more: 1, at: NOW }],
];

/* ---------------------------------------------------------------- the one place that decides */

test('what a save is: a record that has a request that is a record. An entry that is null, a number, a text, true or false, or a list is not one; nor is one without a request, or one whose request is any of those (extension#85)', () => {
  for (const [what, entry] of NOT_SAVES) assert.equal(isSave(entry), false, what);
  assert.equal(isSave(undefined), false, 'nothing at all');
  assert.equal(isSave(save(1)), true);
  assert.equal(isSave(save(2, { image: { base64: 'AAAA', sha256: '0'.repeat(64), bytes: 3, content_type: 'image/webp' }, busy: { times: 2, until: NOW }, reached: true })), true, 'with its picture and what it waits for');
});

test('an entry that has a request is taken for a save whatever else of it is odd (its key, its time, its picture, what it waits for, the fields of the request): it is not dropped, and reading the queue leaves it the record it was', () => {
  for (const [what, entry] of STILL_SAVES) {
    assert.equal(isSave(entry), true, what);
    const queue = asStored([save(1), entry, save(2)]);
    assert.equal(savesOf(queue), queue, `${what}: the same list`);
    assert.equal(bareQueue(queue), queue, `${what}: read as it is to wait, the same list`);
  }
  const all = asStored(STILL_SAVES.map(([, entry]) => entry));
  assert.equal(bareQueue(all), all);
});

/* ---------------------------------------------------------------- reading the queue */

test('each kind that is not a save, in front of two saves, between them, behind them, and as the only entry: what waits is the saves, in their order, each the record it was; the entry is not among them; the list that was stored is not changed; read again, nothing more changes', () => {
  const [a, b] = [save(1), save(2, { reached: true })];
  for (const [what, entry] of NOT_SAVES) {
    for (const [where, stored] of [
      ['in front', [entry, a, b]],
      ['between', [a, entry, b]],
      ['behind', [a, b, entry]],
    ] as [string, unknown[]][]) {
      const before = JSON.stringify(stored);
      const got = bareQueue(asStored(stored));
      assert.deepEqual(got, [a, b], `${what}, ${where}`);
      assert.ok(got[0] === a && got[1] === b, `${what}, ${where}: each save is the record it was`);
      assert.notEqual(got, stored, `${what}, ${where}: another list than the stored one, so the caller writes it`);
      assert.deepEqual(savesOf(stored), [a, b], `${what}, ${where}: the saves in it`);
      assert.equal(JSON.stringify(stored), before, `${what}, ${where}: the list handed in is as it was`);
      assert.equal(bareQueue(got), got, `${what}, ${where}: read again, the same list`);
    }
    const only = [entry];
    const got = bareQueue(asStored(only));
    assert.deepEqual(got, [], `${what}, the only entry: nothing waits`);
    assert.notEqual(got, only, `${what}, the only entry: another list than the stored one`);
    assert.equal(bareQueue(got), got, `${what}, the only entry: read again, the same list`);
  }
});

test('every kind in one queue, among three saves, one of them queued with the part in its address by an older version: the three saves wait, in their order; the one with the part is without it, behind an entry that is not a save too (extension#81 holds)', () => {
  const [a, c] = [save(1), save(3)];
  const b = save(2, { request: { kind: 'link', url: 'https://someone:made-up-word@example.com/reset?step=2#part-3', title: 'A made-up page 2' } });
  const not = NOT_SAVES.map(([, entry]) => entry);
  const stored = [...not.slice(0, 5), a, ...not.slice(5, 10), b, ...not.slice(10), c, null];
  const got = bareQueue(asStored(stored));
  assert.deepEqual(got, [a, { ...b, request: { ...b.request, url: 'https://example.com/reset?step=2#part-3' } }, c]);
  assert.ok(got[0] === a && got[2] === c, 'a save that has no such part is the record it was');
  assert.deepEqual(got.map((e) => e.key), [key(1), key(2), key(3)], 'each under the key it had');
  assert.equal(bareQueue(got), got);
});

test('a queue in which every entry is a save is the same list when it is read, and so is an empty one: nothing is written', () => {
  const queue = [save(1), save(2, { busy: { times: 1, until: NOW + 1000 }, reached: true }), save(3)];
  assert.equal(savesOf(queue), queue);
  assert.equal(bareQueue(queue), queue);
  const none: PendingSave[] = [];
  assert.equal(savesOf(none), none);
  assert.equal(bareQueue(none), none);
});

test('what is stored as the queue is not a list (null, a text, a number, true, a record): nothing waits, nothing is thrown, and what comes back is a list; nothing stored at all is the same', () => {
  for (const [what, stored] of [['null', null], ['a text', 'made-up'], ['a number', 5], ['true', true], ['a record', { 0: save(1) }], ['a save by itself', save(1)], ['nothing', undefined]] as [string, unknown][]) {
    assert.deepEqual(savesOf(stored), [], what);
    assert.deepEqual(bareQueue(asStored(stored)), [], `${what}: read as it is to wait`);
    assert.ok(Array.isArray(bareQueue(asStored(stored))), `${what}: a list`);
    const added = enqueue(bareQueue(asStored(stored)), save(1));
    assert.deepEqual([added.ok, added.queue], [true, [save(1)]], `${what}: a save that is pressed now is put in the queue`);
  }
});

/* ---------------------------------------------------------------- what is read is what is sent, and what is added to */

test('what is sent is the queue as it is read: the saves, each once under its key, in their order; an entry that is not a save is not handed to the sending, and is not among the saves that ended without being saved, so there is no line and no word for it', async () => {
  const [a, b, c] = [save(1), save(2), save(3)];
  const stored = [null, a, { key: key(70), at: NOW }, b, { key: key(73), request: 'made-up', at: NOW }, c, 5];
  const sent: unknown[] = [];
  const report = await flush(bareQueue(asStored(stored)), async (entry) => {
    sent.push(entry);
    return entry === b ? { kind: 'rejected', reason: 'A made-up reason.' } : { kind: 'done' };
  });
  assert.deepEqual(sent, [a, b, c]);
  assert.ok(sent.every((entry) => isSave(entry)), 'nothing but saves was handed to the sending');
  assert.deepEqual([report.sent, report.remaining, report.stopped], [2, [], 'empty']);
  assert.deepEqual(report.rejected, [{ entry: b, reason: 'A made-up reason.' }], 'the one the core refused, and nothing else');
  /* nothing comes back: the saves stay, and the entries that are not saves are not among what stays */
  const later = await flush(bareQueue(asStored(stored)), async () => ({ kind: 'later' }));
  assert.deepEqual([later.sent, later.remaining, later.rejected], [0, [a, b, c], []]);
});

test('a save that is pressed while an entry that is not a save is stored is added to the saves, and the options page counts the saves and asks what they wait for, without the entry', () => {
  const a = save(1, { reached: true });
  const stored = [null, { key: key(70), at: NOW }, a, 'made-up'];
  const added = enqueue(bareQueue(asStored(stored)), save(2));
  assert.deepEqual([added.ok, added.queue], [true, [a, save(2)]]);
  assert.equal(savesOf(stored).length, 1, 'one save waits');
  assert.equal(waitsForCore(savesOf(stored)), true, 'and it waits for KeepEssence');
  assert.equal(waitsForCore(savesOf([null, save(3)])), false);
});

/* ---------------------------------------------------------------- the places in the code */

/** every source file of the extension that is written by hand: its path under src/, and its text */
const sources = (): [path: string, text: string][] =>
  (readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[])
    .map((path) => path.split('\\').join('/'))
    .filter((path) => path.endsWith('.ts') && !path.startsWith('generated/'))
    .sort()
    .map((path) => [path, read(path)]);
/** a source text without the words about it */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

test('one place decides what a save is, and whoever reads the stored queue reads it through that: the worker through `bareQueue`, the options page through `savesOf`; no other source file has either, and neither the worker nor lib/queue.ts has a rule of its own (extension#85)', () => {
  const all = sources();
  assert.ok(all.length >= 14 && all.some(([path]) => path === 'background.ts') && all.some(([path]) => path === 'options.ts'), all.map(([path]) => path).join(' '));
  /** how often a name stands in the code of each source file (as a whole word; the words about the code left out) */
  const uses = (name: string) => all.map(([path, text]) => [path, code(text).match(new RegExp(`\\b${name}\\b`, 'g'))?.length ?? 0] as [string, number]).filter(([, n]) => n > 0);
  /* written once, and used by the one function that picks the saves out */
  assert.deepEqual(uses('isSave'), [['lib/address.ts', 3]], 'where it is written, and twice in `savesOf`');
  assert.deepEqual(uses('isRecord'), [['lib/address.ts', 3]], 'where it is written, and for the entry and its request');
  assert.deepEqual(uses('savesOf'), [['lib/address.ts', 2], ['options.ts', 2]], 'where it is written and in `bareQueue`; in the options page, where it is brought in and where it is used');
  const address = read('lib/address.ts');
  assert.ok(address.includes("\nconst isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);\n"), 'a record: not null and not a list');
  assert.ok(address.includes('\nexport const isSave = (entry: unknown): entry is PendingSave => isRecord(entry) && isRecord(entry.request);\n'), 'a save: a record with a request that is a record, and nothing else is asked of it');
  assert.ok(address.includes('\nexport function savesOf(stored: unknown): PendingSave[] {\n  if (!Array.isArray(stored)) return [];\n  return stored.every(isSave) ? stored : stored.filter(isSave);\n}\n'), 'the saves in what is stored; the same list when nothing is dropped');
  assert.ok(
    address.includes(
      '\nexport function bareQueue(queue: PendingSave[]): PendingSave[] {\n  const saves = savesOf(queue);\n  const out = saves.map((entry) => {\n    const request = bareRequest(entry.request);\n    return request === entry.request ? entry : { ...entry, request };\n  });\n  return out.every((entry, i) => entry === saves[i]) ? saves : out;\n}\n',
    ),
    'the queue as it is to wait: the saves in it, their addresses without the part',
  );
  /* the worker: the one read of the queue goes through `bareQueue` and writes what came back when that is another
     list (held word for word by tests/unit/address.test.ts); it has no rule of its own about what a save is, and
     nothing in it speaks of an entry that was dropped */
  const background = code(read('background.ts'));
  assert.equal(background.split("read('queue')").length - 1, 1);
  assert.equal(background.split('bareQueue(').length - 1, 1);
  assert.ok(!/isSave|savesOf|isRecord|Array\.isArray|typeof \w+(\.\w+)* === 'object'/.test(background), 'no rule of its own');
  const queue = code(read('lib/queue.ts'));
  assert.ok(!/isSave|savesOf|isRecord|Array\.isArray/.test(queue), 'lib/queue.ts is handed the saves and has no rule of its own about what a save is');
  /* extension#87: the one thing it asks is whether a part of a save is a text, where the size is counted */
  assert.deepEqual(queue.match(/typeof [^;]*;/g), ["typeof x === 'string' ? x.length : 0);"], 'and asks nothing else');
  /* the options page: what is stored as the queue is read in one place, through `savesOf` */
  const options = read('options.ts');
  assert.ok(options.includes("import { savesOf } from './lib/address.ts';\n"));
  assert.ok(options.includes('  const waits = savesOf(stored.queue); // extension#85: an entry that is not a save does not wait and is not counted\n  const waiting = waits.length;\n'));
  assert.ok(options.includes("t(waitsForCore(waits) ? 'opt_queued_busy' : 'opt_queued', String(waiting))"));
  assert.equal(code(options).split('stored.queue').length - 1, 1, 'what is stored as the queue is used in that one place');
  assert.equal(code(options).split('waitsForCore(').length - 1, 1);
  /* that place is the one function that says what waits, which the page calls when it is opened and when the queue
     changed (tests/unit/notsaved.test.ts holds that function and its two callers) */
  const says = options.slice(options.indexOf('function queueSays('), options.indexOf('/* ---------------------------------------------------------------- start */'));
  assert.ok(says.length > 200 && says.includes('savesOf(stored.queue)') && says.includes('waitsForCore(waits)'));
});
