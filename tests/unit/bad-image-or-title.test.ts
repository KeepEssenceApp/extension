/* extension#87. An entry of the stored queue that has a request and is broken somewhere else: its picture is not a
   picture, or the title of its request is not a text. It is a save (extension#85: it may be somebody's), so it is
   never dropped; and nothing is thrown over it, so it does not hold up the saves that are in order.

   Here: what the size of the queue counts of such an entry, and that a save can be added while it waits; the bytes
   of a picture that waits, or that there are none to be made; the title of a request as a text, the line of a save
   that ended without being saved and the name it is called by; that every save the core refused in one sending
   has its line; and the places in the code that hold it together. In a browser, with the press, the sending and
   the options page: tests/e2e/queue-entry-bad-image-or-title.test.mjs.
   Made-up entries on example.com only; the "pictures" are three made-up bytes. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue, isSave } from '../../src/lib/address.ts';
import { bytesOf, toBase64 } from '../../src/lib/image.ts';
import { nameOf, titleOf } from '../../src/lib/items.ts';
import { lineOf, lineShows, withLine } from '../../src/lib/notsaved.ts';
import { enqueue, flush, onReplay, QUEUE_MAX_CHARS, sizeOf, verdict, type Ended } from '../../src/lib/queue.ts';
import type { NotSaved, PendingSave, SaveRequest } from '../../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
/** a source text without the words about it */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const NOW = 1_800_000_000_000;
/** a key that is plainly nothing */
const key = (n: number) => `00000000-0000-4000-8000-0000000087${String(n).padStart(2, '0')}`;
/** a save as the extension queues one */
const save = (n: number, more: Partial<PendingSave> = {}): PendingSave => ({
  key: key(n),
  request: { kind: 'link', url: `https://example.com/made-up-${n}`, title: `A made-up page ${n}`, entry: 'toolbar' },
  at: NOW - n * 1000,
  ...more,
});
/** what is stored is handed to the functions as the save it is said to be */
const asSave = (entry: unknown): PendingSave => entry as PendingSave;
const asRequest = (request: unknown): SaveRequest => request as SaveRequest;

/** three made-up bytes, and a picture as the extension queues one, made of them */
const BYTES = new Uint8Array([1, 2, 3]);
const picture = { base64: toBase64(BYTES), sha256: 'ab'.repeat(32), bytes: 3, content_type: 'image/webp' as const };
const PAGE = { kind: 'image', url: 'https://example.com/made-up-picture', title: 'A made-up picture', entry: 'context-menu' };
/** an entry with a request and with `image` as it is given */
const withImage = (n: number, image: unknown): PendingSave => asSave({ key: key(n), request: PAGE, image, at: NOW });

/** Every kind of picture that is not a picture: [what it is, what stands as `image`, the characters of its
    `base64` when that is a text]. None of them has bytes that can be made. */
const NOT_PICTURES: [what: string, image: unknown, base64Chars: number][] = [
  ['a record with nothing in it', {}, 0],
  ['a text', 'made-up', 0],
  ['an empty text', '', 0],
  ['true', true, 0],
  ['false', false, 0],
  ['a number', 5, 0],
  ['zero', 0, 0],
  ['a list', [], 0],
  ['a list that holds a picture', [picture], 0],
  ['a picture without base64', { sha256: picture.sha256, bytes: 3, content_type: 'image/webp' }, 0],
  ['its base64 is null', { ...picture, base64: null }, 0],
  ['its base64 is a number', { ...picture, base64: 5 }, 0],
  ['its base64 is true', { ...picture, base64: true }, 0],
  ['its base64 is a record', { ...picture, base64: {} }, 0],
  ['its base64 is a list', { ...picture, base64: [picture.base64] }, 0],
  ['its base64 cannot be decoded', { ...picture, base64: '***' }, 3],
  ['its base64 is cut off', { ...picture, base64: 'AAAAA' }, 5],
];

/** Every kind of title that is not a text: [what it is, what stands as `title`]. */
const NOT_TITLES: [what: string, title: unknown][] = [
  ['a number', 2024],
  ['zero', 0],
  ['true', true],
  ['false', false],
  ['a record', { text: 'A made-up title' }],
  ['a list', []],
  ['a list of texts', ['A made-up', 'title']],
];
const ADDRESS = 'https://example.com/made-up-title?step=2#part-3';
/** `url` null: the entry has no address */
const withTitle = (n: number, title: unknown, url: string | null = ADDRESS): PendingSave =>
  asSave({ key: key(n), request: { kind: 'link', ...(url ? { url } : {}), title, entry: 'toolbar' }, at: NOW });

/* ---------------------------------------------------------------- the size of the queue, and a save that is added */

test('the size of an entry whose picture is not a picture is counted and nothing is thrown: the characters of its address and its title, of its `base64` when that is a text, and 200; the entry is a save and is read as the record it is (extension#87)', () => {
  const base = PAGE.url.length + PAGE.title.length + 200;
  for (const [what, image, base64Chars] of NOT_PICTURES) {
    const entry = withImage(1, image);
    assert.equal(sizeOf(entry), base + base64Chars, what);
    assert.equal(isSave(entry), true, `${what}: it has a request, so it is a save`);
    const stored = [entry];
    assert.equal(bareQueue(stored), stored, `${what}: read as it is stored, the same list`);
  }
  assert.equal(sizeOf(asSave({ key: key(2), request: PAGE, image: null, at: NOW })), base, 'no picture');
  assert.equal(sizeOf(asSave({ key: key(3), request: PAGE, at: NOW })), base, 'no picture');
});

test('the size of a save that is in order is what it was: the characters of its text, its address, its title and its picture, and 200', () => {
  assert.equal(sizeOf(save(1)), 'https://example.com/made-up-1'.length + 'A made-up page 1'.length + 200);
  const page = save(2, { request: { kind: 'link', url: 'https://example.com/a', title: 'Ab', text: 'Abc', entry: 'toolbar' } });
  assert.equal(sizeOf(page), 3 + 21 + 2 + 200);
  assert.equal(sizeOf(withImage(3, picture)), PAGE.url.length + PAGE.title.length + picture.base64.length + 200);
  assert.equal(picture.base64.length, 4, 'three bytes are four characters');
  assert.equal(sizeOf(asSave({ key: key(4), request: { kind: 'text', text: 'Abcde' }, at: NOW })), 5 + 200, 'a selection from a page without an address and without a title');
});

test('a part of the request that is not a text counts nothing in the size, and nothing is thrown: a number, a list, a record, null', () => {
  for (const odd of [5, ['a', 'b'], { length: 7 }, null, true]) {
    const entry = asSave({ key: key(5), request: { kind: 'link', url: odd, title: odd, text: odd }, at: NOW });
    assert.equal(sizeOf(entry), 200, JSON.stringify(odd));
  }
  assert.equal(sizeOf(asSave({ key: key(6), request: {}, at: NOW })), 200, 'a request with nothing in it');
});

test('a save that is pressed while an entry whose picture is not a picture waits is put in the queue behind it, and the entry is the record it was; every kind at once, too; and the room of the queue is still held to', () => {
  const pressed = save(9);
  for (const [what, image] of NOT_PICTURES) {
    const waits = withImage(1, image);
    const added = enqueue([waits], pressed);
    assert.equal(added.ok, true, what);
    assert.equal(added.queue.length, 2, what);
    assert.equal(added.queue[0], waits, `${what}: the entry is the record it was`);
    assert.equal(added.queue[1], pressed, what);
  }
  const all = NOT_PICTURES.map(([, image], i) => withImage(10 + i, image));
  const added = enqueue(all, pressed);
  assert.deepEqual([added.ok, added.queue.length, added.queue.at(-1)], [true, all.length + 1, pressed]);
  assert.ok(added.queue.every((entry, i) => i === all.length || entry === all[i]), 'each the record it was, in its place');
  /* the same key twice is one save, as before */
  assert.equal(enqueue(added.queue, pressed).queue, added.queue);
  /* no room: a save whose text fills what is left is not added, also while such an entry waits */
  const big = save(8, { request: { kind: 'text', text: 'x'.repeat(QUEUE_MAX_CHARS) } });
  assert.deepEqual([enqueue(all, big).ok, enqueue(all, big).queue], [false, all]);
});

/* ---------------------------------------------------------------- the bytes of a picture that waits */

test('the bytes of a picture that waits in the queue: the bytes it was made of when its `base64` is a text that can be decoded; null, and nothing thrown, for every kind that is not a picture', () => {
  assert.deepEqual([...(bytesOf(picture) ?? [])], [1, 2, 3]);
  assert.deepEqual([...(bytesOf({ base64: picture.base64 }) ?? [9])], [1, 2, 3], 'nothing but `base64` is asked for the bytes');
  assert.deepEqual([...(bytesOf({ ...picture, base64: '' }) ?? [9])], [], 'an empty text is no bytes: they are handed on, and the core says what it makes of them');
  for (const [what, image] of NOT_PICTURES) assert.equal(bytesOf(image), null, what);
  assert.equal(bytesOf(null), null);
  assert.equal(bytesOf(undefined), null);
});

test('a picture whose bytes cannot be made ends the save as the core`s own refusal ends it: said to be not saved, and gone from the queue, so the saves behind it go out', async () => {
  /* what the worker hands back for such a picture (src/background.ts, `send`; held word for word below) */
  const noBytes = { status: 200, code: 'no_bytes', at: 'asset' as const };
  assert.equal(verdict(noBytes), 'rejected');
  assert.deepEqual(onReplay(noBytes, 'the image could not be read.'), { kind: 'rejected', reason: 'the image could not be read.' });
  const [bad, a, b] = [withImage(1, { ...picture, base64: '***' }), save(2), save(3)];
  const sent: PendingSave[] = [];
  const report = await flush([bad, a, b], async (entry) => {
    sent.push(entry);
    return entry === bad ? onReplay(noBytes, 'the image could not be read.') : { kind: 'done' };
  });
  assert.deepEqual(sent, [bad, a, b], 'each once, in their order');
  assert.deepEqual([report.sent, report.remaining, report.stopped], [2, [], 'empty']);
  assert.deepEqual(report.rejected, [{ entry: bad, reason: 'the image could not be read.' }]);
});

/* ---------------------------------------------------------------- a title that is not a text */

test('the title of a request as a text: what stands there without the white space around it; nothing when there is none, and nothing when what stands there is not a text (extension#87)', () => {
  assert.equal(titleOf({ kind: 'link', title: '  A made-up title \n' }), 'A made-up title');
  assert.equal(titleOf({ kind: 'link', title: '' }), '');
  assert.equal(titleOf({ kind: 'link', title: '   ' }), '');
  assert.equal(titleOf({ kind: 'link' }), '');
  assert.equal(titleOf(asRequest({ kind: 'link', title: null })), '');
  for (const [what, title] of NOT_TITLES) assert.equal(titleOf(asRequest({ kind: 'link', title })), '', what);
});

test('the line of a save that ended without being saved and whose title is not a text is made, and nothing is thrown: its key, its address without the part, and when it ended; no title. Refused by the core or given up, the same; without a web address the line holds the key and the time, and the page writes the words for an item with no title', () => {
  for (const [what, title] of NOT_TITLES) {
    const entry = withTitle(1, title);
    for (const ended of [{ entry, reason: 'A made-up reason.' }, { entry, gaveUp: true }] as Ended[]) {
      const line = lineOf(ended, NOW);
      assert.deepEqual(line, { key: key(1), url: ADDRESS, at: NOW }, what);
      assert.ok(line && !('title' in line), `${what}: no title is kept`);
      assert.deepEqual(lineShows(line!), { text: 'https://example.com/made-up-title', href: ADDRESS }, `${what}: the line shows the address up to its "?" and goes to the whole address`);
    }
    const kept = lineOf({ entry: withTitle(2, title, 'https://someone:made-up-word@example.com/made-up-title'), reason: 'A made-up reason.' }, NOW);
    assert.deepEqual(kept, { key: key(2), url: 'https://example.com/made-up-title', at: NOW }, `${what}: the part is not kept (extension#73)`);
    const bare = lineOf({ entry: withTitle(3, title, null), reason: 'A made-up reason.' }, NOW);
    assert.deepEqual(bare, { key: key(3), at: NOW }, `${what}: no address either`);
    assert.deepEqual(lineShows(bare!), { text: '', href: null }, `${what}: the page writes its words for an item with no title (extension#69)`);
  }
  /* a title that is a text is kept as before */
  assert.deepEqual(lineOf({ entry: withTitle(4, '  A made-up title '), reason: 'A made-up reason.' }, NOW), { key: key(4), title: 'A made-up title', url: ADDRESS, at: NOW });
});

test('what a save whose title is not a text is called when it was given up: the host of its address; nothing when it has no address that can be read; and nothing is thrown', () => {
  for (const [what, title] of NOT_TITLES) {
    assert.equal(nameOf(withTitle(1, title).request), 'example.com', what);
    assert.equal(nameOf(withTitle(2, title, null).request), '', what);
    assert.equal(nameOf(asRequest({ kind: 'link', url: 5, title })), '', `${what}, and an address that is a number`);
  }
  assert.equal(nameOf({ kind: 'link', url: ADDRESS, title: ' A made-up title ' }), 'A made-up title', 'a title that is a text is the name, as before');
});

test('every save the core refused in one sending has its line, in their order: one whose title is not a text does not take the line of the one behind it', async () => {
  const [odd, plain, good] = [withTitle(1, 2024), save(2), save(3)];
  const report = await flush([odd, plain, good], async (entry) => (entry === good ? { kind: 'done' } : { kind: 'rejected', reason: 'A made-up reason.' }));
  assert.deepEqual([report.sent, report.remaining, report.rejected.map((x) => x.entry)], [1, [], [odd, plain]]);
  let lines: NotSaved[] = [];
  for (const ended of report.rejected) lines = withLine(lines, lineOf(ended, NOW)!);
  assert.deepEqual(lines, [
    { key: key(1), url: ADDRESS, at: NOW },
    { key: key(2), title: 'A made-up page 2', url: 'https://example.com/made-up-2', at: NOW },
  ]);
});

/* ---------------------------------------------------------------- the places in the code */

test('the places in the code: the size is counted of texts only; the worker makes a picture`s bytes through `bytesOf` and ends a save whose bytes cannot be made with the words for a picture that cannot be read; a request`s title is read as a text in one place, by the line and by the name; no word is added (extension#87)', () => {
  const queue = read('lib/queue.ts');
  assert.ok(queue.includes("\nconst chars = (x: unknown): number => (typeof x === 'string' ? x.length : 0);\n"), 'a part that is not a text counts nothing');
  assert.ok(
    queue.includes('\nexport function sizeOf(e: PendingSave): number {\n  const image = e.image as { base64?: unknown } | null | undefined;\n  return chars(e.request.text) + chars(e.request.url) + chars(e.request.title) + chars(image?.base64) + 200;\n}\n'),
    'the size: four texts and 200',
  );
  assert.ok(!/\.length \?\? 0|base64\.length/.test(code(queue)), 'no length is read of what may not be a text');

  const image = read('lib/image.ts');
  assert.ok(
    image.includes("\nexport function bytesOf(image: unknown): Uint8Array<ArrayBuffer> | null {\n  const base64 = (image as { base64?: unknown } | null | undefined)?.base64;\n  if (typeof base64 !== 'string') return null;\n  try {\n    return fromBase64(base64);\n  } catch {\n    return null;\n  }\n}\n"),
    'the bytes, or null',
  );
  const background = read('background.ts');
  assert.ok(background.includes("import { bytesOf, prepareImage } from './lib/image.ts';\n"));
  assert.ok(
    background.includes(
      "      const bytes = bytesOf(img);\n      if (!bytes) return { kind: 'refused', status: 200, code: 'no_bytes', at: 'asset', reason: t('why_image') };\n      const put = await api.uploadBytes(conn, ticket.data.upload_url, new Blob([bytes], { type: img.content_type }), img.content_type);\n",
    ),
    'no bytes: final, with the words for a picture that cannot be read; else the bytes are uploaded as before',
  );
  assert.equal(code(background).split('bytesOf(').length - 1, 1, 'the one place where the worker makes bytes of what is stored');
  assert.ok(!/fromBase64|atob\(/.test(code(background)), 'the worker decodes nothing by itself');

  const items = read('lib/items.ts');
  assert.ok(items.includes("\nexport function titleOf(request: SaveRequest): string {\n  const title: unknown = request.title;\n  return typeof title === 'string' ? title.trim() : '';\n}\n"), 'the title as a text, or nothing');
  assert.ok(items.includes('\nexport function nameOf(request: SaveRequest): string {\n  const title = titleOf(request);\n'), 'the name reads the title through it');
  assert.equal(code(items).split('request.title').length - 1, 1, 'the title of a request is read in `titleOf` alone');
  const notsaved = read('lib/notsaved.ts');
  assert.ok(notsaved.includes("import { titleOf } from './items.ts';\n"));
  assert.ok(notsaved.includes('  const { key, request } = ended.entry;\n  const title = titleOf(request);\n'), 'the line reads the title through it');
  assert.equal(code(notsaved).split('request.title').length - 1, 0, 'and not by itself');
  for (const path of ['background.ts', 'options.ts', 'lib/address.ts', 'lib/messages.ts']) assert.ok(!/request\.title/.test(code(read(path))), `${path} does not read the title of a request`);

  /* no word is added: the two catalogues hold the words they held, and the ones used here were there */
  for (const locale of ['en', 'zh_CN']) {
    const words = JSON.parse(read(`_locales/${locale}/messages.json`)) as Record<string, { message: string }>;
    assert.equal(Object.keys(words).length, 79, locale);
    for (const name of ['why_image', 'not_connected', 'gave_up_busy', 'gave_up_busy_unnamed', 'opt_not_saved_untitled']) assert.ok(words[name]?.message, `${locale}: ${name}`);
  }
});
