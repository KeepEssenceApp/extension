/* extension#41. A page that was pressed with text selected and went into the queue; when it is sent again, the core
   answers "already saved" for the page. The selected text is then saved as an item of its own, through the one place
   that also does it for a press that is answered at once (lib/queue.ts, `selectionLeft`), and safe against being
   sent twice: its key is made from the page's key, which never changes.

   Nothing is said when that worked, and nothing on the way of a save that waited goes into a page: the last case
   reads the source for that.

   The core in these cases is a few lines that keep what the contract says a core keeps: one answer for a key, a page
   told apart by its address, a text by its words. Made-up content only. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { bareQueue } from '../../src/lib/address.ts';
import { selectionOf } from '../../src/lib/items.ts';
import { carried } from '../../src/lib/key.ts';
import { lineOf } from '../../src/lib/notsaved.ts';
import { BUSY_GIVE_UP_AT, BUSY_WAIT_MS, flush, replay, SELECTION_KEY, selectionLeft, type Answer } from '../../src/lib/queue.ts';
import type { PendingSave, SaveRequest, SaveResult } from '../../src/lib/types.ts';

const PAGE = 'https://example.com/a-made-up-page';
const TITLE = 'A made-up page about leases';
const WORDS = 'A lease is a credential that runs out.';
const KEY = '00000000-0000-4000-8000-000000000041'; // made up: the shape of a key as the worker makes it, a UUID

const page = (key = KEY, extra: Partial<PendingSave> = {}): PendingSave => ({ key, request: { kind: 'link', url: PAGE, title: TITLE, text: WORDS, entry: 'toolbar' }, at: 1000, ...extra });
const plainPage = (key = KEY): PendingSave => ({ key, request: { kind: 'link', url: PAGE, title: TITLE, entry: 'toolbar' }, at: 1000 });
const SAVED: SaveResult = { status: 'saved', message_key: 'saved', message: 'Saved.', item_id: 'item_new' };
const THERE: SaveResult = { status: 'duplicate', message_key: 'duplicate', message: 'Already saved.', item_id: 'item_old' };
const answered = (result: SaveResult): Answer => ({ kind: 'answered', result });
const refused = (status: number, code = '', reason = ''): Answer => ({ kind: 'refused', status, code, at: 'save', reason });

/* ---------------------------------------------------------------- which save is left, and its key */

test('a page with a selection that is answered "already saved" leaves the selection to be saved by itself: the text, with the page it stands on, under the page\'s key and ":selection"', () => {
  const left = selectionLeft(page(), THERE);
  assert.deepEqual(left, { key: `${KEY}:selection`, request: { kind: 'text', text: WORDS, url: PAGE, title: TITLE, entry: 'toolbar' }, at: 1000 });
  assert.deepEqual(left?.request, selectionOf(page().request), 'the request extension#39 makes, from the same function');
  assert.equal(SELECTION_KEY, ':selection');
  assert.deepEqual(Object.keys(left!).sort(), ['at', 'key', 'request'], 'an ordinary save: what any save that waits is made of');
});

test('nothing is left when the page was saved just now (the selection is in it), when the press carried no selection, or when the save is not a page', () => {
  assert.equal(selectionLeft(page(), SAVED), null, 'saved now: the selected text went in with the page');
  assert.equal(selectionLeft(plainPage(), THERE), null, 'no selection');
  const others: SaveRequest[] = [
    { kind: 'text', text: WORDS, url: PAGE, title: TITLE },
    { kind: 'image', url: PAGE, asset_id: 'asset_made_up' },
    { kind: 'link', url: 'https://example.com/a-link', entry: 'context-menu' },
  ];
  for (const request of others) assert.equal(selectionLeft({ key: KEY, request, at: 0 }, THERE), null, request.kind);
  const left = selectionLeft(page(), THERE)!;
  assert.equal(selectionLeft(left, THERE), null, 'the selection\'s own save leaves nothing more');
});

test('the key of the selection\'s save: the same however often the same press is sent, another for another press, and within what the contract takes', () => {
  const first = selectionLeft(page(), THERE)!.key;
  /* the page as it is after it waited: marked as having reached a busy core, with its count of 409s */
  const later = page(KEY, { reached: true, busy: { times: 3, until: 99 }, at: 5000 });
  assert.equal(selectionLeft(later, THERE)!.key, first, 'nothing but the page\'s key goes into it');
  assert.equal(selectionLeft(page(), { ...THERE, item_id: 'another' })!.key, first);
  const other = selectionLeft(page('00000000-0000-4000-8000-000000000042'), THERE)!.key;
  assert.notEqual(other, first, 'a press made again has a key of its own, and so has its selection');
  assert.notEqual(first, KEY, 'not the page\'s key: the core would answer the page\'s answer again');
  assert.equal(KEY.length, 36);
  assert.equal(first.length, 46);
  assert.ok(first.length >= 8 && first.length <= 128, 'the contract: 8 to 128 characters');
  assert.match(first, /^[\x21-\x7e]+$/, 'what a header can carry');
});

/* ---------------------------------------------------------------- one queued save sent again */

/** what `send` was given, and what it answers in turn */
const sender = (answers: Answer[]) => {
  const sent: PendingSave[] = [];
  return { sent, send: async (e: PendingSave) => (sent.push(e), answers.shift()!) };
};

test('sent again and answered "already saved", with a selection: the selection goes out after it, under its own key; the queued save is done when that was answered too', async () => {
  const s = sender([answered(THERE), answered(SAVED)]);
  const out = await replay(page(), s.send);
  assert.deepEqual(s.sent.map((e) => [e.key, e.request.kind]), [[KEY, 'link'], [`${KEY}:selection`, 'text']]);
  assert.deepEqual(s.sent[0], page(), 'the page goes out as it was queued, with the same key');
  assert.deepEqual(s.sent[1]?.request, { kind: 'text', text: WORDS, url: PAGE, title: TITLE, entry: 'toolbar' });
  assert.deepEqual(out, { kind: 'done' }, 'done, and nothing more: there is nothing for the caller to say');
});

test('the selection was there already: done in the same way; nothing tells the two apart for the caller, and nothing is said in either', async () => {
  const s = sender([answered(THERE), answered(THERE)]);
  const out = await replay(page(), s.send);
  assert.equal(s.sent.length, 2);
  assert.deepEqual(out, { kind: 'done' });
});

test('nothing more is sent when the page is saved now, when it carried no selection, or when the page itself was not answered', async () => {
  const fresh = sender([answered(SAVED)]);
  assert.deepEqual(await replay(page(), fresh.send), { kind: 'done' });
  assert.equal(fresh.sent.length, 1, 'saved now, with the selection in it');

  const bare = sender([answered(THERE)]);
  assert.deepEqual(await replay(plainPage(), bare.send), { kind: 'done' });
  assert.equal(bare.sent.length, 1, 'already saved, no selection: nothing extra');

  for (const [answer, outcome] of [
    [refused(0), { kind: 'later' }],
    [refused(502), { kind: 'later', reached: true }],
    [refused(409, 'conflict'), { kind: 'busy' }],
    [refused(401, 'unauthorized'), { kind: 'unauthorized' }],
    [refused(400, 'bad_request', 'The request is malformed.'), { kind: 'rejected', reason: 'The request is malformed.' }],
  ] as const) {
    const s = sender([answer]);
    assert.deepEqual(await replay(page(), s.send), outcome, `the page: ${answer.kind === 'refused' ? answer.status : ''}`);
    assert.equal(s.sent.length, 1, 'the selection is not sent before the page was answered');
  }
});

test('the selection\'s own save could not go out, or was refused: the queued save follows the queue\'s rules for that answer', async () => {
  for (const [answer, outcome] of [
    [refused(0), { kind: 'later' }],
    [refused(503), { kind: 'later', reached: true }],
    [refused(429, 'rate_limited'), { kind: 'later', reached: true }],
    [refused(200), { kind: 'later', reached: true }], // a 2xx that is not the core's
    [refused(409, 'conflict'), { kind: 'busy' }],
    [refused(401, 'unauthorized'), { kind: 'unauthorized' }],
    [refused(400, 'bad_request', 'The text is too long.'), { kind: 'rejected', reason: 'The text is too long.' }],
  ] as const) {
    const s = sender([answered(THERE), answer]);
    const out = await replay(page(), s.send);
    assert.deepEqual(out, outcome, `the selection: ${answer.kind === 'refused' ? answer.status : ''}`);
    assert.deepEqual(s.sent.map((e) => e.key), [KEY, `${KEY}:selection`]);
  }
});

/* ---------------------------------------------------------------- through the queue, against a core that keeps one answer for a key */

/** A core as far as these cases need one: the first answer for a key is the answer for that key from then on; a
    page is the same page by its address, a text the same text by its words. `trouble(entry, n)`, when it returns an
    answer for the n-th request, is what comes back instead; with `after: true` the core has taken the save first
    (the answer was lost on the way back). `answers` is what it keeps: one answer for each key it has seen.
    With `byWords: false` a text is told apart by nothing but its key: no core is like that, and it is here so that
    what a case holds is held by the key alone and not by the words (a real core, and the fake one, take a text that
    is saved again as a duplicate by its words, which would hide a key that changed). */
function core(trouble: (e: PendingSave, n: number) => (Answer & { after?: true }) | null = () => null, { byWords = true } = {}) {
  const answers = new Map<string, SaveResult>();
  const items: SaveRequest[] = [];
  const requests: { key: string; kind: string }[] = [];
  /** the answers that reached the client, in order: the key, and what the core said */
  const heard: [string, SaveResult['status']][] = [];
  const take = (e: PendingSave): SaveResult => {
    const first = answers.get(e.key);
    if (first) return first;
    const twin = items.find((i) => i.kind === e.request.kind && (e.request.kind === 'link' ? i.url === e.request.url : byWords && (i.text ?? '').trim() === (e.request.text ?? '').trim()));
    const result: SaveResult = twin ? THERE : { ...SAVED, item_id: `item_${items.length + 1}` };
    if (!twin) items.push(e.request);
    answers.set(e.key, result);
    return result;
  };
  return {
    items,
    requests,
    heard,
    answers,
    send: async (e: PendingSave): Promise<Answer> => {
      requests.push({ key: e.key, kind: e.request.kind });
      const t = trouble(e, requests.length);
      if (t?.after) take(e);
      if (t) return t.kind === 'answered' ? t : { kind: 'refused', status: t.status, code: t.code, at: t.at, reason: t.reason };
      const result = take(e);
      heard.push([e.key, result.status]);
      return answered(result);
    },
  };
}
/** one look at the queue, as the worker does it */
const look = (queue: PendingSave[], c: ReturnType<typeof core>, now = () => 0) => flush(queue, (entry) => replay(entry, c.send), now);
const texts = (c: ReturnType<typeof core>) => c.items.filter((i) => i.kind === 'text');

test('offline, text selected, pressed, back online, and the page was saved before: the selection arrives, once', async () => {
  const c = core();
  c.items.push({ kind: 'link', url: PAGE, title: TITLE }); // the page was saved before, from somewhere else
  const r = await look([page()], c);
  assert.deepEqual([r.sent, r.remaining.length, r.rejected.length, r.stopped], [1, 0, 0, 'empty']);
  assert.deepEqual(texts(c), [{ kind: 'text', text: WORDS, url: PAGE, title: TITLE, entry: 'toolbar' }]);
  assert.deepEqual(c.requests, [{ key: KEY, kind: 'link' }, { key: `${KEY}:selection`, kind: 'text' }]);
  assert.deepEqual(c.heard, [[KEY, 'duplicate'], [`${KEY}:selection`, 'saved']]);
  assert.deepEqual(r, { sent: 1, remaining: [], rejected: [], stopped: 'empty' }, 'what the worker gets back is what it gets for any save that went out: nothing to say');
});

test('the same queue with a page that is new, or without a selection: one request each, as before', async () => {
  const fresh = core();
  let r = await look([page()], fresh);
  assert.deepEqual([r.sent, fresh.requests.length, texts(fresh).length], [1, 1, 0], 'saved now, with the selection in the page\'s item');
  assert.deepEqual(fresh.items, [page().request]);

  const known = core();
  known.items.push({ kind: 'link', url: PAGE });
  r = await look([plainPage()], known);
  assert.deepEqual([r.sent, known.requests.length, known.items.length], [1, 1, 1], 'already saved, nothing selected: nothing extra is sent');
});

test('the selection\'s save got no answer: the page stays in the queue as it was, and the next look sends both again under the same two keys; one item', async () => {
  const c = core((e, n) => (n === 2 ? refused(0) : null)); // the second request, the selection's, is lost on the way
  c.items.push({ kind: 'link', url: PAGE });
  let r = await look([page(), plainPage('behind-it-0001')], c);
  assert.deepEqual(r.remaining, [page(), plainPage('behind-it-0001')], 'kept as it was queued; the one behind it waits with it');
  assert.deepEqual([r.sent, r.stopped, texts(c).length], [0, 'later', 0]);
  r = await look(r.remaining, c);
  assert.deepEqual([r.sent, r.remaining.length, texts(c).length], [2, 0, 1]);
  assert.deepEqual(c.requests.map((x) => x.key), [KEY, `${KEY}:selection`, KEY, `${KEY}:selection`, 'behind-it-0001']);
});

test('the core took the selection and its answer never came back (a worker stopped in between): sent again, it is answered the first answer; one item, not two', async () => {
  const c = core((e, n) => (n === 2 ? { ...refused(0), after: true } : null));
  c.items.push({ kind: 'link', url: PAGE });
  let r = await look([page()], c);
  assert.deepEqual([r.remaining.length, texts(c).length], [1, 1], 'the core has it; this browser does not know');
  /* a new worker reads the queue as it was stored: the page is still in it */
  r = await look(JSON.parse(JSON.stringify(r.remaining)) as PendingSave[], c);
  assert.deepEqual([r.remaining.length, r.sent, texts(c).length], [0, 1, 1], 'one item');
  assert.deepEqual(c.heard.at(-1), [`${KEY}:selection`, 'saved'], 'and the answer is the first one: saved, not "it was there already"');
  assert.deepEqual(c.requests.map((x) => x.key), [KEY, `${KEY}:selection`, KEY, `${KEY}:selection`]);
});

test('two looks at the same queue, as two replays that race would be: every request under the same two keys, one item', async () => {
  const c = core();
  c.items.push({ kind: 'link', url: PAGE });
  const [a, b] = await Promise.all([look([page()], c), look([page()], c)]);
  assert.deepEqual([a.sent, b.sent, texts(c).length], [1, 1, 1]);
  assert.deepEqual([...new Set(c.requests.map((x) => x.key))].sort(), [KEY, `${KEY}:selection`].sort());
});

test('the selection\'s save is answered 409 again and again: two minutes each time, and at the sixth the queued save is given up; it leaves the line any save that ended leaves', async () => {
  const c = core((e) => (e.request.kind === 'text' ? refused(409, 'conflict') : null));
  c.items.push({ kind: 'link', url: PAGE });
  let clock = 0;
  let r = await look([page()], c, () => clock);
  for (let times = 1; times < BUSY_GIVE_UP_AT; times++) {
    assert.deepEqual(r.remaining, [{ ...page(), reached: true, busy: { times, until: clock + BUSY_WAIT_MS } }], `409 number ${times}`);
    assert.deepEqual([r.stopped, r.rejected.length], ['later', 0]);
    const before = c.requests.length;
    r = await look(r.remaining, c, () => clock + BUSY_WAIT_MS - 1);
    assert.equal(c.requests.length, before, 'not sent again before the two minutes are over');
    clock += BUSY_WAIT_MS;
    r = await look(r.remaining, c, () => clock);
  }
  assert.equal(r.remaining.length, 0);
  assert.equal(r.rejected.length, 1);
  const ended = r.rejected[0]!;
  assert.equal(ended.gaveUp, true);
  assert.equal(ended.entry.key, KEY);
  assert.equal(texts(c).length, 0);
  assert.deepEqual(lineOf(ended, 123), { key: KEY, title: TITLE, url: PAGE, at: 123 }, 'the title and the address of the page; nothing of the text');
});

test('the core refuses the selection\'s save: the queued save ended with the core\'s reason, and leaves its line', async () => {
  const c = core((e) => (e.request.kind === 'text' ? refused(400, 'bad_request', 'The text is too long.') : null));
  c.items.push({ kind: 'link', url: PAGE });
  const r = await look([page(), plainPage('behind-it-0002')], c);
  assert.deepEqual(r.rejected, [{ entry: page(), reason: 'The text is too long.' }]);
  assert.deepEqual([r.remaining.length, r.sent], [0, 1], 'the one behind it goes on');
  assert.deepEqual(lineOf(r.rejected[0]!, 456), { key: KEY, title: TITLE, url: PAGE, at: 456 });
  assert.ok(!JSON.stringify(lineOf(r.rejected[0]!, 456)).includes(WORDS), 'the selected text is not kept in the line');
});

/* ---------------------------------------------------------------- the two points cto asked to be pinned (the ticket, comment 8098057332) */

/* (a) The same page with the same selected text, sent again several times: the key does not change, and one item is
   saved. Against a core that would take the same words twice, so that "one item" is held by the key: with a key
   that changed, this core has an item for every time the text arrived. */
test('(a) the same press sent again and again (the answer lost, a new worker, a 503, two looks at once): the selection goes out under one key every time, and one item is saved, at a core that would take the same words twice (extension#41)', async () => {
  const c = core((e, n) => (n === 2 ? { ...refused(0), after: true } : n === 4 ? refused(503) : null), { byWords: false });
  c.items.push({ kind: 'link', url: PAGE });
  /* 1: the core takes the text; its answer is lost */
  let r = await look([page()], c);
  assert.deepEqual([r.remaining.length, texts(c).length], [1, 1]);
  /* 2: a new worker reads the queue as it was stored; this time the text's save is answered 503 */
  r = await look(JSON.parse(JSON.stringify(r.remaining)) as PendingSave[], c);
  assert.deepEqual([r.remaining.length, texts(c).length], [1, 1]);
  /* 3 and 4: two looks at the same queue at once */
  const [x, y] = await Promise.all([look(r.remaining, c), look(r.remaining, c)]);
  assert.deepEqual([x.sent, y.sent, x.remaining.length, y.remaining.length], [1, 1, 0, 0]);

  const keysOf = (kind: string) => [...new Set(c.requests.filter((q) => q.kind === kind).map((q) => q.key))];
  assert.equal(c.requests.filter((q) => q.kind === 'text').length, 4, 'the text went out four times');
  /* read together, so that what is wrong is seen whole: a key that changed shows here as several keys and as
     several items */
  assert.deepEqual(
    { the_keys_of_the_text: keysOf('text'), the_keys_of_the_page: keysOf('link'), texts_at_the_core: texts(c).length },
    { the_keys_of_the_text: [`${KEY}:selection`], the_keys_of_the_page: [KEY], texts_at_the_core: 1 },
    'the text under one key every time, the page under its own every time, and one item',
  );
  assert.deepEqual(c.heard.filter(([key]) => key !== KEY), [[`${KEY}:selection`, 'saved'], [`${KEY}:selection`, 'saved']], 'whenever it is answered, it is the first answer');
});

/* (b) The selection's save and the page's save are each told apart on their own: two keys, two records, two
   answers. Neither is answered from the other's record, and neither keeps the other from being sent. */
test('(b) two keys, two records, two answers: the page answered "already saved" does not keep the selection from being taken; sent again, each is answered from its own record, never from the other\'s (extension#41)', async () => {
  const c = core((e, n) => (n === 2 ? { ...refused(0), after: true } : null));
  c.items.push({ kind: 'link', url: PAGE });
  let r = await look([page()], c); // the page: "already saved"; the text: taken, its answer lost
  assert.equal(r.remaining.length, 1);
  r = await look(r.remaining, c); // both again
  assert.equal(r.remaining.length, 0);
  await look([page()], c); // and once more, as a second replay of the same press would be
  assert.deepEqual(
    c.heard,
    [
      [KEY, 'duplicate'],
      [KEY, 'duplicate'],
      [`${KEY}:selection`, 'saved'],
      [KEY, 'duplicate'],
      [`${KEY}:selection`, 'saved'],
    ],
    'the page hears the page\'s answer and the text the text\'s, every time',
  );
  assert.deepEqual([...c.answers.keys()].sort(), [KEY, `${KEY}:selection`].sort(), 'two keys, two records');
  const [ofThePage, ofTheText] = [c.answers.get(KEY)!, c.answers.get(`${KEY}:selection`)!];
  assert.deepEqual([ofThePage.status, ofTheText.status], ['duplicate', 'saved'], 'two answers');
  assert.notEqual(ofTheText.item_id, ofThePage.item_id, 'the text\'s record names the text\'s item, not the page\'s');
  assert.equal(texts(c).length, 1);
});

test('(b) neither stands in the other\'s way: a selection that was there already ends the queued save as done, not as one that failed; a page that could not be answered leaves the selection unsent and not done, and both go out the next time (extension#41)', async () => {
  /* the text is at the core already, and so is the page */
  const known = core();
  known.items.push({ kind: 'link', url: PAGE }, { kind: 'text', text: WORDS });
  let r = await look([page(), plainPage('behind-it-0003')], known);
  assert.deepEqual(r, { sent: 2, remaining: [], rejected: [], stopped: 'empty' }, 'done: nothing waits, nothing ended unsaved, and the one behind it went out');
  assert.deepEqual(known.heard.slice(0, 2), [[KEY, 'duplicate'], [`${KEY}:selection`, 'duplicate']], 'each of the two was there, and each is told so on its own');
  assert.equal(texts(known).length, 1, 'nothing is added');

  /* the page gets no answer of the core's the first time (503) */
  const c = core((e, n) => (n === 1 ? refused(503) : null));
  c.items.push({ kind: 'link', url: PAGE });
  r = await look([page()], c);
  assert.deepEqual(c.requests, [{ key: KEY, kind: 'link' }], 'the selection is not sent before the page was answered');
  assert.deepEqual(r.remaining, [{ ...page(), reached: true }], 'the page waits as it was, with the selected text in it: nothing of it counts as done');
  assert.deepEqual([r.sent, r.rejected.length, texts(c).length], [0, 0, 0]);
  r = await look(r.remaining, c);
  assert.deepEqual([r.sent, r.remaining.length, r.rejected.length, texts(c).length], [1, 0, 0, 1], 'the next time both go out, and the text is saved');
  assert.deepEqual(c.requests.map((q) => q.key), [KEY, KEY, `${KEY}:selection`]);
});

/* ---------------------------------------------------------------- nobody pressed anything: no page is gone into */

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

test('what sends a save that waited names nothing that goes into a page or asks the browser about a tab: no chrome.scripting, no chrome.tabs, and whatever it says, it says with no tab (extension#41)', () => {
  const INTO_A_PAGE = /chrome\s*\.\s*(scripting|tabs)\b|\b(toast|showToast|readSelection|grabImage|selectionIn|imageBytes)\b/;
  /* the library: all of it */
  const library = read('lib/queue.ts');
  assert.ok(!INTO_A_PAGE.test(library), 'lib/queue.ts, where `replay`, `selectionLeft` and `flush` are');

  /* the worker: every function on the way of a save that waited, from the look at the queue to what is said about
     a save that ended */
  const worker = read('background.ts');
  const onTheWay = ['async function flushQueue(', 'async function send(', 'const refused = ', 'function withQueue<', 'function retryLater(', 'const ended = ', 'const gaveUp = ', 'function withLines('];
  for (const starts of onTheWay) {
    const text = whole(worker, starts);
    assert.ok(!INTO_A_PAGE.test(text), `${starts}…) names nothing that goes into a page: ${INTO_A_PAGE.exec(text)?.[0] ?? ''}`);
  }
  assert.match(whole(worker, 'async function flushQueue('), /\breplay\(entry, /, 'the look at the queue sends each save through `replay`');

  /* what a save that ended says, it says with no tab: the words go to the mark and the notification, never into a
     page. Read: the first thing given to each of the functions that can speak, in the look at the queue and in
     what follows a save that ended. */
  const spoken = [...`${whole(worker, 'async function flushQueue(')}\n${whole(worker, 'const ended = ')}`.matchAll(/\b(tell|say|fail|gaveUp|elsewhere|cannotSave)\(\s*([^,)]*)/g)].map((m) => `${m[1]}(${m[2]!.trim()}`);
  assert.deepEqual(spoken, ['gaveUp(undefined', 'tell(undefined'], 'two places speak, both without a tab');
  /* and without a tab nothing is put into a page: the function that shows a sentence in a page leaves before it
     names the browser */
  const toast = whole(worker, 'async function toast(');
  const leaves = toast.indexOf('if (tabId == null) return false;');
  assert.ok(leaves >= 0 && leaves < toast.indexOf('chrome.scripting'), 'no tab: nothing is put anywhere');
  /* what a save that waits is made of has nothing about a tab in it */
  const kept = whole(read('lib/types.ts'), 'export interface PendingSave {');
  assert.ok(!/\btab/i.test(kept), 'PendingSave keeps nothing about a tab');
});

/* ---------------------------------------------------------------- an address that came with a `user:password@` part */

/* What waits, what is sent again and what the core is given have no `user:password@` part in the address: the
   worker reads the queue without it (lib/address.ts, `bareQueue`, in `withQueue`) and makes a press into a save
   without it (`newSave`). The selection's own save does not go through `newSave`: it is made in `selectionLeft`,
   from the page that is handed to it. So it has the address that page has and no other, and what it is handed, in
   a look at the queue, is the queue as it was read. Made-up words: nobody's name and nobody's password. */
const CAME = 'https://someone:made-up-word@example.com/a-made-up-page?step=2&from=made-up#part-3';
const WITHOUT = 'https://example.com/a-made-up-page?step=2&from=made-up#part-3';

test('a page that an older version queued with a `user:password@` part in its address, and with selected text: read as the queue is read and sent again, answered "already saved", its selection goes out with the address without the part, under the key the page waited with and ":selection", the second time too; what waits in between is without the part; one text at the core (extension#41)', async () => {
  /** as an older version stored it: the address as it came */
  const old: PendingSave = { key: KEY, request: { kind: 'link', url: CAME, title: TITLE, text: WORDS, entry: 'toolbar' }, at: 1000 };
  const asRead = bareQueue([old]);
  assert.deepEqual(asRead, [{ ...old, request: { ...old.request, url: WITHOUT } }], 'read without the part; its key, its title and text and its time are what they were');

  /* the one place that makes the selection's save: the address of the page it is given, and nothing of an address in the key */
  const left = selectionLeft(asRead[0]!, THERE)!;
  assert.deepEqual(left, { key: `${KEY}:selection`, request: { kind: 'text', text: WORDS, url: WITHOUT, title: TITLE, entry: 'toolbar' }, at: 1000 });
  assert.equal(left.key, selectionLeft(old, THERE)!.key, 'the key is the same with the part and without it');
  assert.equal(left.key, selectionLeft(page(), THERE)!.key, 'and the same as for any other address: the page\'s key and ":selection"');

  /* through the queue. The page was saved before, from somewhere else; the selection is answered 503 the first time */
  const c = core((_e, n) => (n === 2 ? refused(503) : null));
  c.items.push({ kind: 'link', url: WITHOUT, title: TITLE });
  const sent: [key: string, kind: string, url: string | undefined][] = [];
  const lookAt = (queue: PendingSave[]) => flush(bareQueue(queue), (entry) => replay(entry, async (e) => (sent.push([e.key, e.request.kind, e.request.url]), c.send(e))), () => 0);
  const first = await lookAt([old]);
  assert.deepEqual(first.remaining, [{ ...old, request: { ...old.request, url: WITHOUT }, reached: true }], 'what waits on is the page without the part, under its key, with the text');
  const second = await lookAt(first.remaining);
  assert.deepEqual({ sent: second.sent, remaining: second.remaining, rejected: second.rejected, stopped: second.stopped }, { sent: 1, remaining: [], rejected: [], stopped: 'empty' });
  assert.deepEqual(sent, [
    [KEY, 'link', WITHOUT],
    [`${KEY}:selection`, 'text', WITHOUT],
    [KEY, 'link', WITHOUT],
    [`${KEY}:selection`, 'text', WITHOUT],
  ], 'every request without the part, under the same two keys');
  assert.ok(!/someone|made-up-word/.test(JSON.stringify([sent, c.items, first.remaining])), 'the part is nowhere: not in what was sent, not at the core, not in what waited');
  assert.deepEqual(texts(c), [{ kind: 'text', text: WORDS, url: WITHOUT, title: TITLE, entry: 'toolbar' }], 'one text at the core, from the address without the part');

  /* the worker: what a look at the queue hands to `replay` is the queue it was given, and that is the queue as it is read */
  const worker = read('background.ts');
  assert.match(whole(worker, 'async function flushQueue('), /withQueue\(async \(queue\) => \{[^]*?\bflush\(queue, \(entry\) => replay\(entry, /, 'the saves `replay` is given are the ones `withQueue` handed over');
  /* extension#93: with its keys, which are given to the queue that is already without the part */
  assert.match(whole(worker, 'function withQueue<'), /\bconst bared = bareQueue\(queue\);\n +const waiting = keyed\(bared, newKey\);\n[^]*?\bchange\(waiting\)/, '`withQueue` hands the queue over as it is to wait: without the part');
});

/* ---------------------------------------------------------------- extension#100: a page's key that ends in a line break */

/* A save's key goes out as a head of the request, and the browser takes the tabs, blanks, line feeds and carriage
   returns off both ends of it. A page whose key ends in a line feed or a carriage return therefore goes out, under
   its key without that end. With ":selection" after such a key the line break stands in the middle, and with that
   text no request can be made (extension#98; lib/key.ts, `carried`): the page was answered "already saved", its
   selection was never sent, the page stayed at the head of the queue and the saves behind it with it.
   The page's key is not given up for another: the page went out under it. Only the selection's key is made
   differently, and only where no request can be made with the page's key and ":selection": there it is the page's
   key as the page went out under it, and ":selection". A selection's key a request is made with is the key it
   was: it may have reached the core. The extension never writes such a key; this is for what is stored all the
   same. */

/** the head a save's key goes out as (lib/api.ts, `saveItem`) */
const HEAD = 'Idempotency-Key';
/** A key as the head carries it: what this runtime makes of it. tests/e2e/queue-entry-bad-image-or-title.test.mjs
    asks the browser the same and holds it against what the core hears. */
const asTheHeadCarries = (key: string): string => new Headers([[HEAD, key]]).get(HEAD)!;
/** The same as the Fetch standard says it (https://fetch.spec.whatwg.org/#concept-header-value-normalize), written
    out: the tabs, blanks, line feeds and carriage returns at both ends are taken off, and nothing else. It is
    written out here only, to hold the runtime's answer against: the source does not have it. */
const withoutItsEnds = (key: string): string => key.replace(/^[\t\n\r ]+/, '').replace(/[\t\n\r ]+$/, '');
/** a code unit as it is written: U+000A */
const named = (unit: number) => `U+${unit.toString(16).toUpperCase().padStart(4, '0')}`;
/** what is left of that page to be saved by itself, under `key` */
const itsSelection = (key: string): PendingSave => ({ key, request: { kind: 'text', text: WORDS, url: PAGE, title: TITLE, entry: 'toolbar' }, at: 1000 });

const K100 = '00000000-0000-4000-8000-000000000100'; // made up: a UUID, as the worker makes a key
/** Keys of a page with which a request is made also when ":selection" stands after them: [what it is, the page's
    key, what the head carries of it, what the head carries of the selection's key] */
const AS_BEFORE: [what: string, key: string, ofThePage: string, ofTheSelection: string][] = [
  ['a UUID', K100, K100, `${K100}:selection`],
  ['a line feed before it', `\n${K100}`, K100, `${K100}:selection`],
  ['a carriage return and a line feed before it', `\r\n${K100}`, K100, `${K100}:selection`],
  ['a blank before it', ` ${K100}`, K100, `${K100}:selection`],
  ['a tab before it', `\t${K100}`, K100, `${K100}:selection`],
  ['a blank after it', `${K100} `, K100, `${K100} :selection`],
  ['a tab after it', `${K100}\t`, K100, `${K100}\t:selection`],
  ['a blank and a tab after it', `${K100} \t`, K100, `${K100} \t:selection`],
  ['a line feed before it and a blank after it', `\n${K100} `, K100, `${K100} :selection`],
  ['U+00A0 after it (a no-break space)', `${K100}\u00a0`, `${K100}\u00a0`, `${K100}\u00a0:selection`],
  ['U+00A0 before it', `\u00a0${K100}`, `\u00a0${K100}`, `\u00a0${K100}:selection`],
];
/** Keys of a page with which no request can be made once ":selection" stands after them: [what it is, the page's
    key, what the head carries of it]. The selection goes out under that and ":selection". */
const IN_A_LINE_BREAK: [what: string, key: string, ofThePage: string][] = [
  ['a line feed after it', `${K100}\n`, K100],
  ['a carriage return after it', `${K100}\r`, K100],
  ['a carriage return and a line feed after it', `${K100}\r\n`, K100],
  ['a blank and a line feed after it', `${K100} \n`, K100],
  ['a line feed and a blank after it', `${K100}\n `, K100],
  ['a tab and a carriage return after it', `${K100}\t\r`, K100],
  ['a line feed before it and after it', `\n${K100}\n`, K100],
  ['a carriage return, a line feed and a tab after it', `${K100}\r\n\t`, K100],
  ['all four before it and after it', ` \t\r\n${K100}\n\r\t `, K100],
  ['U+00A0 and a line feed after it', `${K100}\u00a0\n`, `${K100}\u00a0`],
  ['U+00A0 before it and a line feed after it', `\u00a0${K100}\n`, `\u00a0${K100}`],
  ['U+000B before it (a vertical tab) and a line feed after it', `\u000b${K100}\n`, `\u000b${K100}`],
];
/** The worker's `send` as far as the key goes, in front of a core of these cases: with a key no request can be
    made with, nothing goes out and nothing comes back (the browser's `fetch` ends before anything is sent, which
    the worker takes for no answer); any other save reaches the core under its key as the head carries it. */
const throughAHead = (c: ReturnType<typeof core>) => async (e: PendingSave): Promise<Answer> => (carried(e.key) ? c.send({ ...e, key: asTheHeadCarries(e.key) }) : refused(0));
/** one look at the queue through that */
const lookThroughAHead = (queue: PendingSave[], c: ReturnType<typeof core>) => flush(queue, (entry) => replay(entry, throughAHead(c)), () => 0);

test('a page whose key makes a request also with ":selection" after it (a UUID as the worker makes one; line feeds, carriage returns, blanks and tabs before it; a blank, a tab or a no-break space after it): the selection\'s key is the page\'s key as it is stored and ":selection", letter for letter, as it always was; through the queue the core hears it as the head carries it, with the blank or the tab the page\'s key ends in standing in the middle of it (extension#100)', async () => {
  assert.equal(AS_BEFORE.length, 11);
  for (const [what, key, ofThePage, ofTheSelection] of AS_BEFORE) {
    assert.equal(carried(`${key}:selection`), true, `${what}: a request is made with the page's key and ":selection"`);
    assert.equal(asTheHeadCarries(key), ofThePage, `${what}: what the page goes out under`);
    assert.deepEqual(selectionLeft(page(key), THERE), itsSelection(`${key}:selection`), what);
    assert.equal(asTheHeadCarries(`${key}:selection`), ofTheSelection, `${what}: what the selection goes out under`);
  }
  /* the keys the worker makes */
  for (let i = 0; i < 100; i++) {
    const made = crypto.randomUUID();
    assert.equal(selectionLeft(page(made), THERE)!.key, `${made}:selection`);
  }
  /* through the queue: the page, its selection, and the save behind them */
  for (const [what, key, ofThePage, ofTheSelection] of AS_BEFORE) {
    const c = core(() => null, { byWords: false });
    c.items.push({ kind: 'link', url: PAGE });
    const r = await lookThroughAHead([page(key), plainPage('behind-it-0100')], c);
    assert.deepEqual(r, { sent: 2, remaining: [], rejected: [], stopped: 'empty' }, what);
    assert.deepEqual(c.requests, [{ key: ofThePage, kind: 'link' }, { key: ofTheSelection, kind: 'text' }, { key: 'behind-it-0100', kind: 'link' }], what);
  }
  /* the two that show it: the blank and the tab are in the middle of the selection's key, and stay there */
  assert.equal(selectionLeft(page(`${K100} `), THERE)!.key, '00000000-0000-4000-8000-000000000100 :selection');
  assert.equal(selectionLeft(page(`${K100}\t`), THERE)!.key, '00000000-0000-4000-8000-000000000100\t:selection');
});

test('a page whose key ends in a line feed or a carriage return (alone, or with blanks and tabs around it): the page\'s own request is made, and none can be made with that key and ":selection"; the selection\'s key is the page\'s key as the page went out under it, without the tabs, blanks, line feeds and carriage returns at its ends, and ":selection"; a request is made with it; nothing but the page\'s key goes into it; a no-break space or a vertical tab at an end stays, which `trim` would take off (extension#100)', () => {
  assert.equal(IN_A_LINE_BREAK.length, 12);
  for (const [what, key, ofThePage] of IN_A_LINE_BREAK) {
    assert.equal(carried(key), true, `${what}: the page's own request is made`);
    assert.equal(carried(`${key}:selection`), false, `${what}: no request can be made with the page's key and ":selection"`);
    assert.equal(asTheHeadCarries(key), ofThePage, `${what}: what the page went out under`);
    assert.equal(withoutItsEnds(key), ofThePage, `${what}: the same, written out`);
    const left = selectionLeft(page(key), THERE);
    assert.deepEqual(left, itsSelection(`${ofThePage}:selection`), what);
    assert.equal(carried(left!.key), true, `${what}: a request is made with the selection's key`);
    assert.equal(asTheHeadCarries(left!.key), left!.key, `${what}: and the head carries it as it is`);
    assert.equal(selectionLeft(page(key, { reached: true, busy: { times: 3, until: 99 }, at: 5000 }), THERE)!.key, left!.key, `${what}: nothing but the page's key goes into it`);
  }
  assert.deepEqual(
    IN_A_LINE_BREAK.filter(([, key, ofThePage]) => key.trim() !== ofThePage).map(([what]) => what),
    ['U+00A0 and a line feed after it', 'U+00A0 before it and a line feed after it', 'U+000B before it (a vertical tab) and a line feed after it'],
    'with these three `trim` would take off more than the browser does, and the selection would go out under another key than its page did',
  );
});

test('this runtime takes off the two ends of a key what the standard says and nothing else: for every code unit there is, in front of a key, behind it and on both sides of it, whenever a head is made with the text, the head carries it without the tabs, blanks, line feeds and carriage returns at its ends; those four are the only ones it takes off (extension#100)', () => {
  const off: Record<'before' | 'after', string[]> = { before: [], after: [] };
  for (let unit = 0; unit <= 0xffff; unit++) {
    const c = String.fromCharCode(unit);
    for (const [where, text] of [['before', `${c}made-up-100`], ['after', `made-up-100${c}`], ['around', `${c}made-up-100${c}`]] as const) {
      if (!carried(text)) continue;
      const head = asTheHeadCarries(text);
      if (head !== withoutItsEnds(text)) assert.fail(`${named(unit)} ${where}: the head carries ${JSON.stringify(head)}, and the standard says ${JSON.stringify(withoutItsEnds(text))}`);
      if (where !== 'around' && head !== text) off[where].push(named(unit));
    }
  }
  assert.deepEqual(off, { before: ['U+0009', 'U+000A', 'U+000D', 'U+0020'], after: ['U+0009', 'U+000A', 'U+000D', 'U+0020'] }, 'a tab, a line feed, a carriage return and a blank, at either end');
});

test('for every code unit there is, in front of a page\'s key, behind it and on both sides of it: whenever a request is made with the page\'s key, one is made with its selection\'s key; that key is the page\'s key and ":selection" wherever a request is made with that, and another only where the page\'s key ends in a line feed or a carriage return: there it is the page\'s key without its ends and ":selection" (extension#100)', () => {
  const another: Record<'before' | 'after' | 'around', string[]> = { before: [], after: [], around: [] };
  let pages = 0;
  for (let unit = 0; unit <= 0xffff; unit++) {
    const c = String.fromCharCode(unit);
    for (const [where, text] of [['before', `${c}${K100}`], ['after', `${K100}${c}`], ['around', `${c}${K100}${c}`]] as const) {
      if (!carried(text)) continue; // no request is made with the page's key: the read of the queue gives such a save a new one (extension#98)
      pages += 1;
      const whole = `${text}:selection`;
      const want = carried(whole) ? whole : `${withoutItsEnds(text)}:selection`;
      const key = selectionLeft(page(text), THERE)!.key;
      if (key !== want) assert.fail(`${named(unit)} ${where}: the selection's key is ${JSON.stringify(key)}, not ${JSON.stringify(want)}`);
      if (!carried(key)) assert.fail(`${named(unit)} ${where}: no request can be made with the selection's key ${JSON.stringify(key)}`);
      if (key !== whole) another[where].push(named(unit));
    }
  }
  assert.deepEqual(another, { before: [], after: ['U+000A', 'U+000D'], around: ['U+000A', 'U+000D'] }, 'another key only where the page\'s key ends in a line feed or a carriage return');
  assert.equal(pages, 3 * 256 - 3, 'every code unit up to U+00FF but NUL, at each of the three places: with those a request is made with the page\'s key');
});

test('through the queue: a page the core has already, with selected text, under a key that ends in a line break, in front of a save: the page goes out under its key as the head carries it, its selection under that key and ":selection", and the save behind them goes out; the queue is empty. Sent again, as a press whose answer was lost is: every request under the same two keys, and the core keeps one text (extension#100)', async () => {
  for (const [what, key, ofThePage] of IN_A_LINE_BREAK) {
    const c = core(() => null, { byWords: false }); // a text is told apart by its key alone: a key that changed would be a second text
    c.items.push({ kind: 'link', url: PAGE });
    const r = await lookThroughAHead([page(key), plainPage('behind-it-0100')], c);
    assert.deepEqual(r, { sent: 2, remaining: [], rejected: [], stopped: 'empty' }, `${what}: the page with its selection and the save behind it are done, and nothing waits`);
    assert.deepEqual(c.requests, [{ key: ofThePage, kind: 'link' }, { key: `${ofThePage}:selection`, kind: 'text' }, { key: 'behind-it-0100', kind: 'link' }], what);
    assert.deepEqual(c.heard, [[ofThePage, 'duplicate'], [`${ofThePage}:selection`, 'saved'], ['behind-it-0100', 'duplicate']], what);
    /* the same press, read from what is stored and sent again, three times */
    for (let again = 0; again < 3; again++) {
      const once = await lookThroughAHead(JSON.parse(JSON.stringify([page(key)])) as PendingSave[], c);
      assert.deepEqual(once, { sent: 1, remaining: [], rejected: [], stopped: 'empty' }, what);
    }
    assert.deepEqual([...new Set(c.requests.map((x) => x.key))].sort(), [ofThePage, `${ofThePage}:selection`, 'behind-it-0100'].sort(), `${what}: every request under the same keys`);
    assert.equal(texts(c).length, 1, `${what}: one text`);
    assert.deepEqual(c.heard.filter(([k]) => k === `${ofThePage}:selection`).map(([, said]) => said), ['saved', 'saved', 'saved', 'saved'], `${what}: answered the first answer each time`);
  }
});

test('a page under a key no request can be made with never comes here: the read of the queue gives it a new key (extension#98), and its selection is asked for only after the page\'s own request was answered. Asked all the same, the selection\'s key is that key and ":selection" as it always was, taking the ends off does not help it, and nothing is thrown (extension#100)', () => {
  const NOT_CARRIED: [what: string, key: string][] = [
    ['a line feed in it', 'made-up\n100-key'],
    ['a line feed and a no-break space after it', `${K100}\n\u00a0`],
    ['NUL after it', `${K100}\u0000`],
    ['NUL and a line feed after it', `${K100}\u0000\n`],
    ['Chinese', '\u7f16\u9020\u7684-100'],
    ['Chinese and a line feed after it', '\u7f16\u9020\u7684-100\n'],
  ];
  for (const [what, key] of NOT_CARRIED) {
    assert.equal(carried(key), false, `${what}: no request is made with the page's key`);
    assert.deepEqual(selectionLeft(page(key), THERE), itsSelection(`${key}:selection`), what);
    assert.equal(carried(`${withoutItsEnds(key)}:selection`), false, `${what}: nor with the key without its ends and ":selection"`);
  }
});

/* ---------------------------------------------------------------- extension#103: a page's key that goes out as no key at all */

/* Of a key that is nothing but tabs, blanks, line feeds and carriage returns the head carries nothing: the page's
   request is made, under a head without a key, and the core refuses it (400, `idempotency_key_required`). The
   page ended as not saved, and its selected text was never sent: it is sent only after the page was answered
   "already saved". Read as the worker reads the queue, such a page has a new key before it is sent (lib/key.ts,
   `keyed`), and its selection goes out under that key and ":selection" (`selectionLeft`, which did not change). */
import { keyed } from '../../src/lib/key.ts';

/** the keys that were measured in a browser on the ticket: [what it is, the key] */
const NOTHING_LEFT: [what: string, key: string][] = [
  ['a blank', ' '],
  ['a line feed', '\n'],
  ['a blank, a line feed and a blank', ' \n '],
  ['a tab', '\t'],
  ['a carriage return and a line feed', '\r\n'],
];
/** what the core says to a save whose head carries no key (the contract's code; the sentence is the fake core's) */
const NO_KEY = refused(400, 'idempotency_key_required', 'The Idempotency-Key header is missing.');
/** The worker's `send` as far as the key goes, in front of a core of these cases that wants a key as the core
    does: no request with a key none can be made with; a save whose head carries nothing is refused; any other
    reaches the core under its key as the head carries it. */
const toACoreThatWantsAKey = (c: ReturnType<typeof core>) => async (e: PendingSave): Promise<Answer> =>
  !carried(e.key) ? refused(0) : asTheHeadCarries(e.key) === '' ? (c.requests.push({ key: '', kind: e.request.kind }), NO_KEY) : c.send({ ...e, key: asTheHeadCarries(e.key) });
const lookAtACoreThatWantsAKey = (queue: PendingSave[], c: ReturnType<typeof core>) => flush(queue, (entry) => replay(entry, toACoreThatWantsAKey(c)), () => 0);
/** keys as the worker makes them, handed out in order (made up) */
const K103 = (n: number) => `00000000-0000-4000-8000-0000000103${String(n).padStart(2, '0')}`;
const handsOut = () => {
  let n = 0;
  return () => K103(++n);
};
/** stands where no key is to be made */
const noKey = (): string => assert.fail('a key was made where none was to be');
/** a page of its own, with words of its own selected on it (made up) */
const page103 = (key: string, n: number, words = true): PendingSave => ({
  key,
  request: { kind: 'link', url: `https://example.com/made-up-103-${n}`, title: `A made-up page 103-${n}`, ...(words ? { text: `Made-up words 103-${n}.` } : {}), entry: 'toolbar' },
  at: 1000 + n,
});

test('through the queue: a page the core has already, with selected text, under a key that is nothing but tabs, blanks, line feeds and carriage returns, in front of a save. Read as the worker reads the queue, the page has a new key: it goes out under it and is answered "already saved", its selection goes out under that key and ":selection" and is saved, and the save behind them goes out; nothing waits and nothing is refused. Read from what was written and sent again, as a press whose answer was lost is: every request under the same two keys, and the core keeps one text. As it was stored, the page went out under a head without a key, was refused, and its selection was never sent (extension#103)', async () => {
  assert.equal(NOTHING_LEFT.length, 5);
  for (const [what, key] of NOTHING_LEFT) {
    assert.equal(carried(key), true, `${what}: a request is made with it`);
    assert.equal(asTheHeadCarries(key), '', `${what}: and the head carries nothing of it`);
    const stored = [page(key), plainPage('behind-it-0103')];
    const before = JSON.stringify(stored);
    const waiting = keyed(bareQueue(stored), handsOut());
    assert.deepEqual(waiting, [{ ...page(key), key: K103(1) }, stored[1]], `${what}: the page has a new key, everything else of it is what it was, and the save behind it is the record it was`);
    assert.equal(waiting[1], stored[1], what);
    assert.equal(JSON.stringify(stored), before, `${what}: the list that was stored is as it was`);
    const c = core(() => null, { byWords: false }); // a text is told apart by its key alone: a key that changed would be a second text
    c.items.push({ kind: 'link', url: PAGE });
    const r = await lookAtACoreThatWantsAKey(waiting, c);
    assert.deepEqual(r, { sent: 2, remaining: [], rejected: [], stopped: 'empty' }, `${what}: the page with its selection and the save behind it are done, nothing waits and nothing is refused`);
    assert.deepEqual(c.requests, [{ key: K103(1), kind: 'link' }, { key: `${K103(1)}:selection`, kind: 'text' }, { key: 'behind-it-0103', kind: 'link' }], what);
    assert.deepEqual(c.heard, [[K103(1), 'duplicate'], [`${K103(1)}:selection`, 'saved'], ['behind-it-0103', 'duplicate']], what);
    assert.deepEqual(texts(c), [{ kind: 'text', text: WORDS, url: PAGE, title: TITLE, entry: 'toolbar' }], `${what}: the selected text is at the core`);
    /* the same press, read from what was written and sent again, three times: no key is made, the same keys go out */
    for (let again = 0; again < 3; again++) {
      const kept = JSON.parse(JSON.stringify([waiting[0]])) as PendingSave[];
      const read = keyed(bareQueue(kept), noKey);
      assert.equal(read, kept, `${what}: read again, the list it was`);
      assert.deepEqual(await lookAtACoreThatWantsAKey(read, c), { sent: 1, remaining: [], rejected: [], stopped: 'empty' }, what);
    }
    assert.deepEqual([...new Set(c.requests.map((x) => x.key))].sort(), [K103(1), `${K103(1)}:selection`, 'behind-it-0103'].sort(), `${what}: every request under the same keys`);
    assert.equal(texts(c).length, 1, `${what}: one text`);
    /* as it was stored: under a head without a key the page is refused, and its selection is never sent */
    const was = core(() => null, { byWords: false });
    was.items.push({ kind: 'link', url: PAGE });
    const old = await lookAtACoreThatWantsAKey(bareQueue(stored), was);
    assert.deepEqual(old, { sent: 1, remaining: [], rejected: [{ entry: stored[0], reason: 'The Idempotency-Key header is missing.' }], stopped: 'empty' }, `${what}: as it was stored, the page is refused`);
    assert.deepEqual(was.requests, [{ key: '', kind: 'link' }, { key: 'behind-it-0103', kind: 'link' }], `${what}: and its selection is not sent`);
    assert.equal(texts(was).length, 0, what);
  }
});

test('through the queue: pages under keys that are nothing but tabs, blanks, line feeds and carriage returns, two of them under the same one, some with selected text on a page the core has already and some without on a page it has not, in front of a save. Read as the worker reads the queue, each has a key of its own; each page goes out under its key, each selection under its own page\'s key and ":selection", so no two share a key; the core keeps each page it had not and each selected text, once; nothing waits and nothing is refused (extension#103)', async () => {
  const stored = [page103(' ', 0), page103('\n', 1, false), page103(' ', 2), page103(' \n ', 3, false), page103('\t', 4), page103('\r\n', 5), plainPage('behind-it-0103')];
  const waiting = keyed(bareQueue(stored), handsOut());
  assert.deepEqual(waiting.map((e) => e.key), [K103(1), K103(2), K103(3), K103(4), K103(5), K103(6), 'behind-it-0103'], 'a key each, in the order of the queue, and the save in order under its own');
  assert.deepEqual(waiting.map(({ key: _, ...rest }) => rest), stored.map(({ key: _, ...rest }) => rest), 'everything else of each is what it was');
  const c = core(() => null, { byWords: false });
  for (const n of [0, 2, 4, 5]) c.items.push({ kind: 'link', url: `https://example.com/made-up-103-${n}` });
  const r = await lookAtACoreThatWantsAKey(waiting, c);
  assert.deepEqual(r, { sent: 7, remaining: [], rejected: [], stopped: 'empty' });
  assert.deepEqual(c.requests, [
    { key: K103(1), kind: 'link' },
    { key: `${K103(1)}:selection`, kind: 'text' },
    { key: K103(2), kind: 'link' },
    { key: K103(3), kind: 'link' },
    { key: `${K103(3)}:selection`, kind: 'text' },
    { key: K103(4), kind: 'link' },
    { key: K103(5), kind: 'link' },
    { key: `${K103(5)}:selection`, kind: 'text' },
    { key: K103(6), kind: 'link' },
    { key: `${K103(6)}:selection`, kind: 'text' },
    { key: 'behind-it-0103', kind: 'link' },
  ]);
  assert.equal(new Set(c.requests.map((x) => x.key)).size, c.requests.length, 'no two requests under the same key');
  assert.deepEqual(texts(c).map((i) => i.text), [0, 2, 4, 5].map((n) => `Made-up words 103-${n}.`), 'each selected text, once');
  assert.deepEqual(c.items.filter((i) => i.kind === 'link').map((i) => i.url).sort(), [...[0, 1, 2, 3, 4, 5].map((n) => `https://example.com/made-up-103-${n}`), PAGE].sort(), 'each page, once: the two the core had not are there now, and so is the page of the save behind them');
});
