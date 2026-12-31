/* extension#81, its first two parts.

     1  The `user:password@` part of an address is taken out before a save is put in the queue, so what waits, what
        is sent again and what is sent at once are all without it; a save that an older version queued with the
        part loses it when the queue is read, and is otherwise the save it was.
     2  Before the part is looked for, the tabs, line feeds and carriage returns in the address are taken out.

   Here: the one function that takes the part out, at its edges; what it makes of every request the extension can
   make and of a queue as v1.4.2 stored it; and the places in the code that hold it together. That the stored queue
   and what the core is given are without the part, in a browser: tests/e2e/address-part.test.mjs.
   Its third part (a clock that was slow) is with the lines it is about: tests/unit/notsaved.test.ts.
   Made-up names and words on example.com only. */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue, bareRequest } from '../../src/lib/address.ts';
import { imageAsLink, menuTarget, nameOf, pageRequest, selectionOf } from '../../src/lib/items.ts';
import { bare, keptAt, lineOf } from '../../src/lib/notsaved.ts';
import { enqueue, flush } from '../../src/lib/queue.ts';
import type { NotSaved, PendingSave, SaveRequest } from '../../src/lib/types.ts';

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
const NOW = 1_800_000_000_000;
/** an address as it may come, and the same address as it is kept, queued and sent */
const CAME = 'https://someone:made-up-word@example.com/reset?step=2&from=made-up#part-3';
const KEPT = 'https://example.com/reset?step=2&from=made-up#part-3';
/** a key that is plainly nothing */
const key = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
/** the bytes an address is made of */
const bytes = (url: string) => Buffer.from(url, 'utf8').toString('hex');
/** what follows the path: from the first "?" or "#" on ('' when there is neither) */
const afterThePath = (url: string) => (url.search(/[?#]/) < 0 ? '' : url.slice(url.search(/[?#]/)));
/** the function as v1.4.2 had it: the part, and nothing before it */
const asBefore = (url: string) => url.replace(/^(https?:\/\/[/\\]*)[^/?#\\]*@/i, '$1');

/* ---------------------------------------------------------------- 2: tabs, line feeds, carriage returns */

/** [what, the address as it came, what is kept of it]. The first two are the two ways of writing that the ticket
    names: two slashes, then a tab or a line feed, then one more "/" or "\", then the part. */
const WITH_TABS_AND_BREAKS: [what: string, came: string, kept: string][] = [
  ['two slashes, a tab, one more slash, then the part', 'https://\t/someone:made-up-word@example.com/reset?step=2#part-3', 'https:///example.com/reset?step=2#part-3'],
  ['two slashes, a line feed, a backslash, then the part', 'https://\n\\someone:made-up-word@example.com/reset?step=2#part-3', 'https://\\example.com/reset?step=2#part-3'],
  ['two slashes, a carriage return, one more slash, then the part', 'http://\r/someone:made-up-word@example.com:8080/reset', 'http:///example.com:8080/reset'],
  ['two slashes, a carriage return and a line feed, a backslash, then the part', 'https://\r\n\\someone@example.com/reset?a=b', 'https://\\example.com/reset?a=b'],
  ['several of them, one more slash, then the part', 'HTTPS://\t\n\r\t/Someone:Made-Up-Word@EXAMPLE.com/Reset', 'HTTPS:///EXAMPLE.com/Reset'],
  ['a tab and a line feed inside the part', 'https://some\tone:made-up\n-word@example.com/reset', 'https://example.com/reset'],
  ['a tab on either side of the "@"', 'https://someone:made-up-word\t@\texample.com/reset#c', 'https://example.com/reset#c'],
  ['the part, and a tab, a line feed and a carriage return later in the address', 'https://someone:made-up-word@example.com/re\tset?a=\nb#c\rd', 'https://example.com/reset?a=b#cd'],
];

test('before the `user:password@` part is looked for, the tabs, line feeds and carriage returns in the address are taken out: the two ways of writing the ticket names, which were kept with the part before, are now without it; what is kept is the address without those characters and without the part (extension#81)', () => {
  for (const [n, [what, came, kept]] of WITH_TABS_AND_BREAKS.entries()) {
    assert.equal(bare(came), kept, what);
    /* what is kept: the address without those characters, and of that one piece taken out, which ends with the "@"
       and holds none of the signs that end that part of an address; every other character is where it was */
    const plain = came.replace(/[\t\n\r]/g, '');
    assert.ok(plain !== came && !/[\t\n\r]/.test(kept), `${what}: none of the three characters is left`);
    const first = [...plain].findIndex((c, i) => c !== kept[i]);
    const piece = plain.slice(first, first + plain.length - kept.length);
    assert.equal(plain.slice(0, first) + plain.slice(first + piece.length), kept, `${what}: the address without those characters, one piece taken out, the rest as it came`);
    assert.ok(piece.endsWith('@') && !/[/?#\\]/.test(piece), `${what}: the piece is ${JSON.stringify(piece)}`);
    /* read as a browser reads an address (not how the library does it): what is kept has no name and no word, and
       it is the address that came in without them */
    const [got, wanted] = [new URL(kept), new URL(came)];
    assert.ok(wanted.username !== '' || wanted.password !== '', `${what}: as it came, a browser reads a name or a word in it`);
    wanted.username = '';
    wanted.password = '';
    assert.deepEqual([got.username, got.password], ['', ''], `${what}: neither a name nor a word is left`);
    assert.equal(got.href, wanted.href, `${what}: it opens what the address that came in opens`);
    /* the same wherever the part is taken out: a line that is made, a line that was kept, a save that is made */
    const entry: PendingSave = { key: key(1), request: { kind: 'link', url: came, entry: 'context-menu' }, at: NOW };
    assert.equal(lineOf({ entry, reason: 'A made-up reason.' }, NOW)?.url, kept, `${what}: the line of a save that was not saved`);
    assert.deepEqual(keptAt([{ key: 'old', url: came, at: NOW }], NOW), [{ key: 'old', url: kept, at: NOW }], `${what}: a line that was kept before`);
    assert.deepEqual(bareRequest(entry.request), { kind: 'link', url: kept, entry: 'context-menu' }, `${what}: a save that is made`);
    /* read once more: nothing is left to take out */
    assert.equal(bare(kept), kept, what);
    /* the first two are the ones that kept the part before: the function as it was gave them back as they came */
    if (n < 2) assert.equal(asBefore(came), came, `${what}: before, it came back with the part`);
  }
  /* the function, whole, in the one place it is written */
  assert.ok(read('lib/notsaved.ts').includes("\nexport const bare = (url: string): string => url.replace(/[\\t\\n\\r]/g, '').replace(/^(https?:\\/\\/[/\\\\]*)[^/?#\\\\]*@/i, '$1');\n"));
});

/** addresses that have none of the three characters and no such part */
const BYTE_FOR_BYTE = [
  'https://example.com/reset?step=2&from=made-up#part-3',
  'https://example.com/a@b?to=someone@example.com#x@y',
  'http://example.com/reset?next=https://someone:made-up-word@example.com/x',
  /* written with "%": these are not the characters themselves, and stay */
  'https://example.com/a%09b%0Ac%0Dd?q=%09%0A%0D#%09',
  /* a space, and the other signs that are not one of the three */
  'https://example.com/a b?q=a b#c d',
  'https://example.com/a\u000Bb\u000Cc?q=\u00A0#\u2028',
  'https://example.com/?a=1&b=%20%E4%BD%A0+x#%E5%A5%BD',
  'https://example.com/a/../b/./c//d?x=1&x=1#',
  'https://EXAMPLE.com:443/Reset?',
  'https://example.com/你好?q=你好#你好',
  'https://example.com',
];

test('an address that has none of those characters and no such part comes back byte for byte, its query string and what follows "#" among them; one that has the part and none of the characters loses the part and nothing else, as before (extension#81)', () => {
  for (const url of BYTE_FOR_BYTE) {
    assert.equal(bytes(bare(url)), bytes(url), url);
    assert.equal(bareRequest({ kind: 'link', url }).url, url, url);
    assert.equal(keptAt([{ key: 'k', url, at: NOW }], NOW)[0]?.url, url, url);
  }
  /* with the part: what the function gave before is what it gives now, and what follows the path is the bytes that came */
  for (const came of [CAME, 'https://someone@example.com/reset?step=2#part-3', 'http://someone:made-up-word@example.com:8080/reset?a=%09b#c%0A', 'HTTPS://Someone:Made-Up-Word@EXAMPLE.com/Reset?A=b', 'https:///someone:made-up-word@example.com/reset', 'https://someone:made-up-word@example.com\\reset?a=b']) {
    assert.equal(bare(came), asBefore(came), came);
    assert.ok(bare(came) !== came && !/someone|made-up-word/i.test(bare(came).slice(0, bare(came).search(/[?#]|$/))), came);
    assert.equal(bytes(afterThePath(bare(came))), bytes(afterThePath(came)), `${came}: what follows the path`);
  }
  assert.equal(bare(CAME), KEPT);
});

/* ---------------------------------------------------------------- 1: what is queued and sent */

const TITLE = 'A made-up page';
/** words that hold an address with the part: text and titles are not looked at */
const WORDS = 'made-up words, with https://someone:made-up-word@example.com/in-the-text in them';

test('every request the extension can make, made for a page, a link or a picture whose address has the part: as a save it has its address without the part and is otherwise the request it was; the title and the text are not looked at (extension#81)', () => {
  const tab = { url: CAME, title: TITLE };
  const picture = menuTarget({ menuItemId: 'save-image', srcUrl: 'https://someone:made-up-word@example.com/picture.png', pageUrl: CAME }, tab);
  const made: [what: string, request: SaveRequest | null][] = [
    ['the page, from the button', pageRequest(tab, undefined, 'toolbar')],
    ['the page with a selection, from the key', pageRequest(tab, WORDS, 'shortcut')],
    ['the page, from the menu', ((t) => (t.what === 'request' ? t.request : null))(menuTarget({ menuItemId: 'save-page', pageUrl: CAME }, tab))],
    ['the page from the menu, when only the menu knows its address', ((t) => (t.what === 'request' ? t.request : null))(menuTarget({ menuItemId: 'save-page', pageUrl: CAME }, {}))],
    ['a selection, from the menu: the address is the page\'s', ((t) => (t.what === 'request' ? t.request : null))(menuTarget({ menuItemId: 'save-selection', pageUrl: CAME, selectionText: WORDS }, tab))],
    ['the selection of a page that was saved before', selectionOf(pageRequest(tab, WORDS, 'toolbar') ?? { kind: 'link' })],
    ['a link, from the menu: the address is the link\'s own', ((t) => (t.what === 'request' ? t.request : null))(menuTarget({ menuItemId: 'save-link', pageUrl: 'https://example.com/another-page', linkUrl: CAME }, { url: 'https://example.com/another-page', title: TITLE }))],
    ['a picture, from the menu: the address is the page\'s', picture.what === 'image' ? picture.request : null],
    ['a picture that is saved as a link: the address is the picture\'s own', imageAsLink(CAME, 'context-menu')],
  ];
  const fields = new Set<string>();
  for (const [what, request] of made) {
    assert.ok(request, what);
    assert.equal(request.url, CAME, `${what}: as the request is made, the address is as it came`);
    const before = JSON.stringify(request);
    const saved = bareRequest(request);
    assert.deepEqual(saved, { ...request, url: KEPT }, `${what}: the address without the part, everything else what it was`);
    assert.deepEqual(Object.keys(saved), Object.keys(request), `${what}: the same fields, in the same order`);
    assert.equal(JSON.stringify(request), before, `${what}: the request handed in is not changed`);
    assert.equal(bytes(afterThePath(saved.url ?? '')), bytes(afterThePath(CAME)), `${what}: the query string and what follows "#", byte for byte`);
    if (request.text) assert.equal(saved.text, WORDS, `${what}: the text is as it came, whatever stands in it`);
    /* done once more: the same record, nothing is left to take out */
    assert.equal(bareRequest(saved), saved, what);
    for (const field of Object.keys(request)) fields.add(field);
  }
  /* a title is not looked at either */
  const titled: SaveRequest = { kind: 'link', url: KEPT, title: WORDS };
  assert.equal(bareRequest(titled), titled);
  /* nothing to take out: the same record, so nothing is copied */
  for (const request of [{ kind: 'link', url: KEPT, title: TITLE }, { kind: 'text', text: WORDS, title: TITLE }, { kind: 'image', asset_id: 'as_made_up' }] as SaveRequest[]) assert.equal(bareRequest(request), request);

  /* `url` is the one field of a request that holds an address: the fields a request has are these six, and of what
     the cases above made, these five (the sixth is put in when a picture's bytes are sent) */
  assert.deepEqual([...fields].sort(), ['entry', 'kind', 'text', 'title', 'url']);
  const types = read('lib/types.ts');
  assert.ok(types.includes("export interface SaveRequest {\n  kind: 'link' | 'text' | 'image';\n  url?: string;\n  title?: string;\n  text?: string;\n  asset_id?: string;\n  entry?: string;\n}\n"), 'the fields of a request');
  const pending = types.slice(types.indexOf('export interface PendingSave {'), types.indexOf('/** extension#31. What is kept of a save'));
  assert.deepEqual([...pending.matchAll(/^  (\w+)\??:/gm)].map((m) => m[1]), ['key', 'request', 'image', 'at', 'busy', 'reached', 'notCoreSince'], 'the fields of a save that waits: its request is the one that holds an address');
});

/** a queue as v1.4.2 stored it: the addresses as they came */
const oldQueue = (): PendingSave[] => [
  { key: key(1), request: { kind: 'link', url: CAME, title: TITLE, text: WORDS, entry: 'toolbar' }, at: NOW - 600_000 },
  { key: key(2), request: { kind: 'link', url: 'https://example.com/no-part?a=b#c', entry: 'context-menu' }, at: NOW - 500_000, reached: true },
  { key: key(3), request: { kind: 'image', url: CAME, title: TITLE, entry: 'context-menu' }, image: { base64: 'AAAA', sha256: '0'.repeat(63) + '1', bytes: 3, content_type: 'image/webp' }, at: NOW - 400_000, busy: { times: 2, until: NOW + 1000 }, reached: true },
  { key: key(4), request: { kind: 'text', text: WORDS, title: TITLE }, at: NOW - 300_000 },
  { key: key(5), request: { kind: 'text', text: WORDS, url: 'http://someone@example.com:8080/a?b#c', entry: 'context-menu' }, at: NOW - 200_000 },
];

test('a queue as an older version stored it: when it is read, a save whose address has the part is without it and is otherwise the save it was (its key, its title and text, its picture, its time, what it waits for); the others are the records they were, in their order; a queue in which nothing has to change is the same list, so nothing is written (extension#81)', () => {
  const old = oldQueue();
  const before = JSON.stringify(old);
  const got = bareQueue(old);
  assert.deepEqual(got, [
    { ...old[0], request: { ...old[0]!.request, url: KEPT } },
    old[1],
    { ...old[2], request: { ...old[2]!.request, url: KEPT } },
    old[3],
    { ...old[4], request: { ...old[4]!.request, url: 'http://example.com:8080/a?b#c' } },
  ]);
  assert.ok(got[1] === old[1] && got[3] === old[3], 'a save that has no such part is the record it was');
  assert.deepEqual(got.map((e) => e.key), old.map((e) => e.key), 'every key is what it was: each is still the one save it was for the core');
  assert.deepEqual(got.map((e) => Object.keys(e).join()), old.map((e) => Object.keys(e).join()), 'no field is added to a save and none is lost');
  assert.deepEqual(got.map((e) => Object.keys(e.request).join()), old.map((e) => Object.keys(e.request).join()), 'nor to its request');
  assert.ok(got[2]?.image === old[2]?.image && got[2]?.busy === old[2]?.busy, 'the picture and what it waits for are the records they were');
  assert.equal(JSON.stringify(old), before, 'the list handed in is not changed');
  assert.ok(!/someone:|made-up-word@|someone@/.test(JSON.stringify(got.map((e) => e.request.url))), 'no address in it has the part');
  /* the text still holds what it held: only the address of a request is looked at */
  assert.equal(got[0]?.request.text, WORDS);
  /* read once more, and a queue that never had the part, and an empty one: the same list */
  assert.equal(bareQueue(got), got);
  const clean = oldQueue().filter((e) => e.key === key(2) || e.key === key(4));
  assert.equal(bareQueue(clean), clean);
  const none: PendingSave[] = [];
  assert.equal(bareQueue(none), none);
});

test('what is sent again is the queue as it is read: each save under the key it had, in its order, its address without the part; and a save that ends without being saved leaves the line it left before (extension#81)', async () => {
  const old = oldQueue().filter((e) => !e.busy);
  const sent: [key: string, url: string | undefined][] = [];
  const report = await flush(bareQueue(old), async (entry) => {
    sent.push([entry.key, entry.request.url]);
    return entry.key === key(5) ? { kind: 'rejected', reason: 'A made-up reason.' } : { kind: 'done' };
  });
  assert.deepEqual(sent, [[key(1), KEPT], [key(2), 'https://example.com/no-part?a=b#c'], [key(4), undefined], [key(5), 'http://example.com:8080/a?b#c']]);
  assert.deepEqual([report.sent, report.remaining.length, report.rejected.length], [3, 0, 1]);
  /* the line of the save that ended: what it was before this change, when the save waited with the part and the
     part was taken out as the line was made */
  const ended = report.rejected[0]!;
  const asBeforeThis = lineOf({ entry: old[3]!, reason: 'A made-up reason.' }, NOW);
  assert.deepEqual(lineOf(ended, NOW), asBeforeThis);
  assert.deepEqual(asBeforeThis, { key: key(5), url: 'http://example.com:8080/a?b#c', at: NOW } satisfies NotSaved);
  /* a save that is made now and has to wait: it is put in the queue without the part */
  const made: PendingSave = { key: key(6), request: bareRequest({ kind: 'link', url: CAME, title: TITLE, entry: 'toolbar' }), at: NOW };
  const added = enqueue([], made);
  assert.deepEqual(added.queue.map((e) => e.request.url), [KEPT]);
  assert.equal(bareQueue(added.queue), added.queue, 'and reading that queue changes nothing');
  /* what a sentence names a save by (a save that was given up) does not come from the part: the title, or the host */
  assert.equal(nameOf({ kind: 'link', url: CAME }), 'example.com');
  assert.equal(nameOf({ kind: 'link', url: KEPT }), 'example.com');
  assert.equal(nameOf({ kind: 'link', url: CAME, title: TITLE }), TITLE);
});

/* ---------------------------------------------------------------- the places in the code */

/** every source file of the extension that is written by hand: its path under src/, and its text */
const sources = (): [path: string, text: string][] =>
  (readdirSync(new URL('../../src/', import.meta.url), { recursive: true }) as string[])
    .map((path) => path.split('\\').join('/'))
    .filter((path) => path.endsWith('.ts') && !path.startsWith('generated/'))
    .sort()
    .map((path) => [path, read(path)]);

test('one function takes the part out, and it is used in three places: where a line is made, where the kept lines are read, and where a request becomes what is queued and sent; no other source file has it or another one like it (extension#81)', () => {
  const all = sources();
  assert.ok(all.length >= 14 && all.some(([path]) => path === 'background.ts') && all.some(([path]) => path === 'lib/address.ts'), all.map(([path]) => path).join(' '));
  assert.deepEqual(all.filter(([, text]) => text.includes('bare(')).map(([path, text]) => [path, text.split('bare(').length - 1]), [['lib/address.ts', 1], ['lib/notsaved.ts', 2]], 'used in those three places');
  assert.deepEqual(all.filter(([, text]) => /\bconst bare\b|function bare\b/.test(text)).map(([path]) => path), ['lib/notsaved.ts'], 'written once');
  /* nothing else in the source takes a piece that ends with "@" out of anything, or reads a name or a word of an address */
  assert.deepEqual(all.filter(([, text]) => /\]\*@|\.username|\.password\b/.test(text)).map(([path]) => path), ['lib/notsaved.ts']);
  assert.equal(read('lib/notsaved.ts').split(']*@').length - 1, 1);
  const address = read('lib/address.ts');
  assert.ok(address.includes("import { bare } from './notsaved.ts';\n"), 'the one that takes it out of the lines');
  assert.ok(address.includes("  const url = typeof request.url === 'string' ? bare(request.url) : request.url;\n  return url === request.url ? request : { ...request, url };\n"), 'the address of a request, and nothing else of it');
  /* its code, without the words about it */
  const code = address.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.ok(code.includes('export function bareQueue(') && !/\.replace\(|RegExp|new URL|Date\.now|new Date|chrome\./.test(code), 'it has no pattern of its own, does not read an address apart, and has no clock and no storage');
  /* extension#85: `isSave` and `savesOf` are here too: what a save is, and the saves in what is stored (tests/unit/not-a-save.test.ts) */
  assert.deepEqual([...address.matchAll(/^export (?:function|const) (\w+)/gm)].map((m) => m[1]), ['isSave', 'savesOf', 'bareRequest', 'bareQueue']);
});

test('the worker: a press becomes a save in one place, with its address without the part; the queue is read in one place, as it is to wait, and written when that is not what is stored; it is read when the worker starts, when the browser starts and when the extension is installed or updated, connected or not; nothing is said about it, and there is no timer and no permission for it (extension#81)', () => {
  const background = read('background.ts');
  /* a save is made here: the one place a key is made for one */
  assert.ok(background.includes('\nconst newSave = (request: SaveRequest): PendingSave => ({ key: crypto.randomUUID(), request: bareRequest(request), at: Date.now() });\n'));
  assert.equal(background.split('key: crypto.randomUUID()').length - 1, 1, 'a key for a save is made in that one place');
  assert.equal(background.split('bareRequest(').length - 1, 1, 'and the part is taken out there');
  /* the queue: one place reads it, through the library, and writes what it got when that is another list */
  const withQueue = background.slice(background.indexOf('function withQueue<T>('), background.indexOf('/** Puts one save in the queue.'));
  /* extension#93: what is read is then given its keys (lib/key.ts, `keyed`, of the queue as it is to wait), and when a
     key was given it is written at once, before `change`; after `change`, what is compared is what is stored by then
     (tests/unit/queue-entry-key.test.ts) */
  assert.ok(withQueue.includes("    const { queue = [] } = await read('queue');\n    const bared = bareQueue(queue);\n    const waiting = keyed(bared, newKey);\n    const given = waiting !== bared;\n    if (given) await write({ queue: waiting });\n    const out = await change(waiting);\n    if (out.queue !== (given ? waiting : queue)) await write({ queue: out.queue });\n"), 'read as it is to wait; written when that is not what is stored');
  assert.equal(background.split("read('queue')").length - 1, 1, 'the worker reads the queue in that one place');
  assert.equal(background.split('write({ queue').length - 1, 2, 'and writes it there: at once when a key was given, and what `change` handed back');
  assert.equal(withQueue.split('write({ queue').length - 1, 2, 'both of them in `withQueue`');
  assert.equal(background.split('bareQueue(').length - 1, 1);
  /* reading it and doing nothing else */
  assert.ok(background.includes('\nconst tidyQueue = (): Promise<void> => withQueue(async (queue) => ({ queue, value: undefined })).catch(() => {});\n'));
  const quiet = background.slice(background.indexOf('const tidyQueue = '), background.indexOf('let retry:'));
  assert.ok(quiet.length > 50 && !/\bsay\(|\btell\(|elsewhere\(|toast\(|notifications|setBadge|setTimeout|setInterval|\bsend\(|api\./.test(quiet), 'nothing is said, nothing is sent, no timer');
  /* where: the three places, and before what waits is sent when the worker starts */
  assert.ok(background.includes('  void tidy(); // extension#73: a new version reads the lines an older one kept\n  void tidyQueue();'), 'when the extension is installed or updated');
  assert.ok(background.includes('  void tidy(); // extension#73: every time the browser starts\n  void tidyQueue();'), 'when the browser starts');
  const start = background.indexOf('\nvoid tidyQueue();\n');
  assert.ok(start > 0 && start < background.indexOf('\nvoid flushQueue();\n'), 'when the worker starts, asked for before what waits is sent');
  assert.equal(background.split('void tidyQueue();').length - 1, 3, 'those three places');
  /* not behind the connection: the function that sends what waits returns when this browser is not connected,
     before it reads the queue; this one does not ask */
  assert.ok(!/credential/.test(quiet));
  /* the options page counts what waits and never writes it; it takes it away only with the address it belongs to */
  const options = read('options.ts');
  assert.ok(!/write\(\{[^}]*queue/.test(options) && !/bareQueue|bareRequest|\bbare\(/.test(options));
  /* nothing is asked for on its account. extension#30: the manifest has `alarms` since then, for the saves that wait
     to be sent (tests/unit/wake-alarm.test.ts); reading the queue here sets no alarm and takes none away */
  const manifest = JSON.parse(read('manifest.json')) as Record<string, unknown>;
  assert.deepEqual(manifest.permissions, ['activeTab', 'scripting', 'contextMenus', 'storage', 'notifications', 'alarms']);
  assert.ok(!/alarms|wake/i.test(quiet));
});
