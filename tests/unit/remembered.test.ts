/* extension#45. A page that was saved with selected text in it, pressed again with the same text selected while it
   is still open: nothing is sent, and the sentence says that both were saved before.

   Here: the numbers a press is told by (lib/remembered.ts, `markOf`), what is remembered for a tab and when it
   counts (`known`, `savedWith`, `waiting`, `arrived`, `openOnly`), and the places in the worker that hold it
   together: where it is kept, that nothing is asked before the sentence is said, and that a save that waits is
   followed without going into a page.
   In a browser, with a page, the fake core and what is kept: tests/e2e/selection-pressed-again.test.mjs.
   Made-up pages on example.com and made-up words only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { arrived, known, markOf, openOnly, savedWith, waiting, WAITS_MAX, type Mark, type RememberedByTab } from '../../src/lib/remembered.ts';

const PRESS = { document: 'A1B2C3D4E5F60718293A4B5C6D7E8F90', server: 'https://keepessence.app', device: 'dev_made_up_1', url: 'https://example.com/a-made-up-page', text: 'A made-up passage.\nIts second line.' };
const HEX = /^[0-9a-f]{64}$/;
const TAB = 7;
const KEY = '00000000-0000-4000-8000-000000000045'; // made up: the shape of a key as the worker makes it, a UUID
const KEY_2 = '00000000-0000-4000-8000-000000000046'; // made up, another one

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
/** One function or constant of a source file, whole: from the line that begins with `starts` to the first line after
    it that closes it at the left margin. */
function whole(source: string, starts: string): string {
  const from = source.indexOf(`\n${starts}`);
  assert.ok(from >= 0, `${starts} is in the source`);
  const to = source.indexOf('\n}', from + 1);
  assert.ok(to > from, `${starts} ends`);
  return source.slice(from + 1, to + 2);
}

test('the numbers of a press: the same press makes the same two; each is 64 hex digits, and the passage is in neither (extension#45)', async () => {
  const a = await markOf(PRESS);
  assert.deepEqual(await markOf({ ...PRESS }), a, 'the same press, the same numbers');
  assert.match(a.page, HEX);
  assert.match(a.passage, HEX);
  assert.notEqual(a.page, a.passage);
  const kept = JSON.stringify(savedWith({}, TAB, a));
  for (const piece of [PRESS.text, 'made-up passage', 'second line', PRESS.url, 'example.com', PRESS.document, PRESS.device]) assert.ok(!kept.includes(piece), `not in what is kept: ${piece}`);
});

test('another passage, another address, another page loaded, another device, another KeepEssence: each makes another number for the passage (extension#45)', async () => {
  const a = await markOf(PRESS);
  const others: [string, Partial<typeof PRESS>][] = [
    ['another passage', { text: 'A made-up passage.\nIts second line!' }],
    ['the same words without the line break', { text: 'A made-up passage. Its second line.' }],
    ['another address', { url: 'https://example.com/a-made-up-page?page=2' }],
    ['the same address loaded again (another id of the page)', { document: '00B2C3D4E5F60718293A4B5C6D7E8F90' }],
    ['this browser connected anew (another device)', { device: 'dev_made_up_2' }],
    ['another KeepEssence', { server: 'https://keep.example.com' }],
  ];
  for (const [what, change] of others) {
    const b = await markOf({ ...PRESS, ...change });
    assert.notEqual(b.passage, a.passage, what);
    assert.equal(b.page === a.page, !('document' in change), `${what}: which page it is follows the page's id and nothing else`);
  }
  /* where one part ends and the next begins counts: the same letters, cut elsewhere, are another press */
  const cut = await markOf({ ...PRESS, url: 'https://example.com/a', text: 'bc' });
  assert.notEqual((await markOf({ ...PRESS, url: 'https://example.com/ab', text: 'c' })).passage, cut.passage);
});

test('a page is known to be saved with a passage only after the core said "saved" to it: that tab, that page, that passage, and no other (extension#45)', async () => {
  const mark = await markOf(PRESS);
  const other = await markOf({ ...PRESS, text: 'Another made-up passage.' });
  const reloaded = await markOf({ ...PRESS, document: '00B2C3D4E5F60718293A4B5C6D7E8F90' });
  assert.equal(known({}, TAB, mark), false, 'nothing is remembered: not known');
  const all = savedWith({}, TAB, mark);
  assert.equal(known(all, TAB, mark), true);
  assert.equal(known(all, TAB, other), false, 'another passage on that page');
  assert.equal(known(all, TAB, reloaded), false, 'the same address and passage on a page that was loaded again');
  assert.equal(known(all, TAB + 1, mark), false, 'another tab');
  assert.deepEqual(Object.keys(all), [String(TAB)], 'one record for the tab');
  assert.deepEqual(Object.keys(all[String(TAB)]!).sort(), ['page', 'saved'], 'two numbers, nothing else');
});

test('a save that waits is not "saved" yet: the passage is known only once the core answered "saved" to that save; answered "already saved", it is not (extension#45)', async () => {
  const mark = await markOf(PRESS);
  const waits = waiting({}, TAB, mark, KEY);
  assert.equal(known(waits, TAB, mark), false, 'it waits: the page is not saved with it yet');
  assert.deepEqual(waits[String(TAB)], { page: mark.page, waits: { [KEY]: mark.passage } });

  const saved = arrived(waits, KEY, true);
  assert.equal(known(saved, TAB, mark), true, 'the core said "saved" to the save that waited');
  assert.deepEqual(saved[String(TAB)], { page: mark.page, saved: mark.passage }, 'and nothing waits any more');

  const there = arrived(waits, KEY, false);
  assert.equal(known(there, TAB, mark), false, 'the page was there before: its item does not hold this passage');
  assert.deepEqual(there, {}, 'nothing is left to remember for the tab');

  /* a save nothing is remembered about: the very same record, so the caller writes nothing */
  assert.equal(arrived(waits, KEY_2, true), waits);
  assert.equal(arrived(waits, `${KEY}:selection`, true), waits, 'the selection\'s own save has another key');
  const empty: RememberedByTab = {};
  assert.equal(arrived(empty, KEY, true), empty);
});

test('what the page was saved with stays while another passage of it waits; "saved" to that one takes its place, "already saved" leaves it (extension#45)', async () => {
  const first = await markOf(PRESS);
  const second = await markOf({ ...PRESS, text: 'Another made-up passage.' });
  const all = waiting(savedWith({}, TAB, first), TAB, second, KEY);
  assert.equal(known(all, TAB, first), true, 'the first passage is still what the page was saved with');
  assert.equal(known(all, TAB, second), false);
  const there = arrived(all, KEY, false);
  assert.deepEqual(there[String(TAB)], { page: first.page, saved: first.passage });
  /* "saved" again means the page's item is a new one (the one before was taken away at the core): it holds the passage of that save */
  const anew = arrived(all, KEY, true);
  assert.equal(known(anew, TAB, second), true);
  assert.equal(known(anew, TAB, first), false);
});

test('two saves of one page wait with two passages and the later one is answered first (the earlier was passed over): the page was saved with the passage of the one the core said "saved" to (extension#45)', async () => {
  const first = await markOf(PRESS);
  const second = await markOf({ ...PRESS, text: 'Another made-up passage.' });
  const both = waiting(waiting({}, TAB, first, KEY), TAB, second, KEY_2);
  assert.deepEqual(both[String(TAB)]?.waits, { [KEY]: first.passage, [KEY_2]: second.passage });
  const saved = arrived(both, KEY_2, true);
  assert.equal(known(saved, TAB, second), true);
  assert.equal(known(saved, TAB, first), false);
  assert.equal(arrived(saved, KEY, false), saved, 'the earlier save answered "already saved" afterwards changes nothing');
  /* the same passage pressed twice while it waits: either save answered "saved" makes it known */
  const twice = waiting(waiting({}, TAB, first, KEY), TAB, first, KEY_2);
  assert.equal(known(arrived(twice, KEY_2, true), TAB, first), true);
  assert.equal(known(arrived(arrived(twice, KEY, false), KEY_2, true), TAB, first), true);
});

test('a tab that shows another page: what was remembered for the page before is gone with the first thing remembered for the new one (extension#45)', async () => {
  const before = await markOf(PRESS);
  const after = await markOf({ ...PRESS, document: '00B2C3D4E5F60718293A4B5C6D7E8F90' });
  const all = waiting(savedWith({}, TAB, before), TAB, after, KEY);
  assert.deepEqual(all[String(TAB)], { page: after.page, waits: { [KEY]: after.passage } });
  assert.equal(known(all, TAB, before), false);
  assert.deepEqual(savedWith(all, TAB, after)[String(TAB)], { page: after.page, saved: after.passage });
});

test(`no more than ${WAITS_MAX} waiting saves are remembered for a tab: the oldest is left out (extension#45)`, async () => {
  const mark = await markOf(PRESS);
  let all: RememberedByTab = {};
  for (let i = 0; i <= WAITS_MAX; i++) all = waiting(all, TAB, mark, `key-${i}`);
  const keys = Object.keys(all[String(TAB)]?.waits ?? {});
  assert.equal(keys.length, WAITS_MAX);
  assert.deepEqual([keys[0], keys.at(-1)], ['key-1', `key-${WAITS_MAX}`], 'the first one is out, the last one is in');
  assert.equal(arrived(all, 'key-0', true), all, 'the one left out is not followed');
});

test('what is remembered for a tab that was closed is taken out; with every tab open the very same record comes back (extension#45)', async () => {
  const mark = await markOf(PRESS);
  const all = waiting(savedWith({}, TAB, mark), TAB + 1, mark, KEY);
  assert.equal(openOnly(all, [TAB, TAB + 1, 99]), all, 'both open: nothing to write');
  assert.deepEqual(Object.keys(openOnly(all, [TAB + 1])), [String(TAB + 1)]);
  assert.deepEqual(openOnly(all, []), {});
  assert.deepEqual(Object.keys(all).sort(), [String(TAB), String(TAB + 1)], 'the record handed in is not changed');
});

test('what is kept and is not such a record is nothing remembered, and nothing is thrown over it (extension#45)', async () => {
  const mark = await markOf(PRESS);
  for (const odd of [{ [TAB]: 'a text' }, { [TAB]: null }, { [TAB]: 7 }, { [TAB]: [] }, { [TAB]: { page: mark.page } }, { [TAB]: { page: mark.page, saved: 7 } }, { [TAB]: { page: 7, saved: mark.passage } }]) {
    const all = odd as unknown as RememberedByTab;
    assert.equal(known(all, TAB, mark), false, JSON.stringify(odd));
    assert.equal(arrived(all, KEY, true), all, JSON.stringify(odd));
    assert.equal(known(waiting(all, TAB, mark, KEY), TAB, mark), false);
    assert.equal(known(savedWith(all, TAB, mark), TAB, mark), true, 'and it is replaced by a record that is one');
  }
  assert.deepEqual(arrived({ [TAB]: { page: mark.page, waits: { [KEY]: 7 } } } as unknown as RememberedByTab, KEY, true)[String(TAB)], { page: mark.page, waits: { [KEY]: 7 } }, 'what waits under the key is no number of a passage: left as it is');
});

/* ---------------------------------------------------------------- the worker */

test('the worker keeps it in memory only, under one name, and writes nothing more to disk: no field of a save that waits, no key of the store (extension#45)', () => {
  const worker = read('background.ts');
  assert.deepEqual([...worker.matchAll(/chrome\.storage\.session\.(get|set)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`).filter((s) => s.includes('savedWith')), ["get('savedWith')", 'set({ savedWith: out })'], 'read in one place and written in one place, in what the browser keeps in memory');
  for (const file of ['lib/store.ts', 'lib/types.ts', 'lib/queue.ts', 'options.ts', 'page.ts']) assert.ok(!/savedWith|lib\/remembered/.test(read(file)), `${file} knows nothing of it`);
  assert.ok(!/write\(\{[^}]*savedWith/.test(worker), 'never handed to what writes to disk');
  const kept = whole(read('lib/types.ts'), 'export interface PendingSave {');
  assert.ok(!/passage|mark|document/i.test(kept), 'a save that waits has nothing added to it');
  /* the library is handed numbers and hands numbers back: its code (what is left without the comments) does not name the browser */
  assert.ok(!/\bchrome\b/.test(read('lib/remembered.ts').replace(/\/\*[\s\S]*?\*\//g, '')));
});

test('the worker says that both were saved before without asking anything: the look into what is remembered stands before the rules are fetched, before the question about a password, and before the save is made (extension#45)', () => {
  const save = whole(read('background.ts'), 'async function saveRequest(');
  const said = save.indexOf("if (mark && tabId != null && (await savedWithIt(tabId, mark))) return say(tabId, 'duplicate', t('page_dup_text_dup'));");
  assert.ok(said >= 0, 'the settled sentence, with the mark a save that was there gets');
  for (const later of ['await meta(server)', 'secretLike(', 'ask(request', 'deliver(newSave(request)']) assert.ok(save.indexOf(later) > said, `${later} comes after it`);
  assert.ok(save.indexOf('await ready(tabId)') < said, 'what the extension may reach is looked at first, as before (no request is made for it)');
  assert.equal(read('background.ts').split("t('page_dup_text_dup')").length, 3, 'the sentence is said in two places: when the core answers so, and here');
  /* a press of the button or of the key hands the page's id on; the right-click menu does not */
  const worker = read('background.ts');
  assert.ok(worker.includes('  if (request) await saveRequest(request, tab.id, false, selection.document);\n'), 'the button and the key');
  assert.ok(worker.includes("  if (target.what === 'request') return saveRequest(target.request, tab?.id);\n"), 'the menu: as before');
  /* not connected: nothing is told and nothing is remembered */
  const mark = whole(worker, 'async function pageMark(');
  assert.ok(mark.includes("if (request.kind !== 'link' || !request.url || !request.text || !document) return null;"), 'only a page with selected text, read from a page the browser gave an id');
  assert.ok(mark.includes('if (!credential || !device?.id) return null;'), 'only while this browser is connected');
});

test('the worker remembers at the core\'s "saved" and at nothing else: at the press when it is answered at once, and for a save that waited when it is answered later, on the path that goes into no page (extension#45)', () => {
  const worker = read('background.ts');
  const deliver = whole(worker, 'async function deliver(');
  const left = deliver.indexOf('if (selection) return deliver(selection, tabId, server, pageWasSaved());');
  const kept = deliver.indexOf("if (mark && tabId != null && sent.result.status === 'saved') await withRemembered((all) => savedWith(all, tabId, mark));");
  assert.ok(left >= 0 && kept > left, 'after the answer "already saved" has gone its own way: only a page that is new is remembered');
  assert.equal(worker.split('savedWith(all, ').length, 2, 'one place');
  assert.ok(whole(worker, 'async function waits(').includes('if (mark && tabId != null) await withRemembered((all) => waiting(all, tabId, mark, entry.key));'), 'a save that waits is remembered by its key, once it is in the queue');
  const waited = whole(worker, 'const sendWaiting = ');
  assert.ok(waited.includes("if (sent.kind === 'answered') await withRemembered((all) => arrived(all, entry.key, sent.result.status === 'saved'));"));
  assert.ok(whole(worker, 'async function flushQueue(').includes('replay(entry, (e) => sendWaiting(conn, e))'), 'every save that waited goes out through it');
  /* as the rest of that path (tests/unit/queued-selection.test.ts): nothing that goes into a page or asks the browser about a tab, and nothing is said */
  const INTO_A_PAGE = /chrome\s*\.\s*(scripting|tabs)\b|\b(toast|showToast|readSelection|grabImage|selectionIn|imageBytes|openTabs|savedWithIt)\b/;
  for (const starts of ['const sendWaiting = ', 'function withRemembered(', 'const remembered = ']) {
    const text = whole(worker, starts);
    assert.ok(!INTO_A_PAGE.test(text), `${starts}: ${INTO_A_PAGE.exec(text)?.[0] ?? ''}`);
    assert.ok(!/\b(tell|say|fail|gaveUp|elsewhere|cannotSave)\(/.test(text), `${starts} says nothing`);
  }
  /* the tabs that are open are asked for only at a press */
  assert.equal(worker.split('openTabs()').length, 2, 'asked in one place');
  assert.ok(whole(worker, 'async function savedWithIt(').includes('const open = await openTabs();'));
});
