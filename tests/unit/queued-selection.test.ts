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
