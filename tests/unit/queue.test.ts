import assert from 'node:assert/strict';
import { test } from 'node:test';
import { afterBusy, BUSY_GIVE_UP_AT, BUSY_WAIT_MS, enqueue, flush, QUEUE_MAX_CHARS, QUEUE_MAX_ITEMS, waitsForCore, type SendOutcome } from '../../src/lib/queue.ts';
import type { PendingSave } from '../../src/lib/types.ts';

const save = (key: string, text = ''): PendingSave => ({ key, request: { kind: 'link', url: `https://example.com/${key}`, ...(text ? { text } : {}) }, at: 0 });

test('a save is added once: the same key twice is one save', () => {
  let q: PendingSave[] = [];
  ({ queue: q } = enqueue(q, save('a')));
  const again = enqueue(q, save('a'));
  assert.equal(again.ok, true);
  assert.equal(again.queue.length, 1);
});

test('a full queue refuses instead of dropping silently', () => {
  let q: PendingSave[] = [];
  for (let i = 0; i < QUEUE_MAX_ITEMS; i++) ({ queue: q } = enqueue(q, save(`k${i}`)));
  const more = enqueue(q, save('one-too-many'));
  assert.equal(more.ok, false);
  assert.equal(more.queue.length, QUEUE_MAX_ITEMS);
  const big = enqueue([], save('big', 'x'.repeat(QUEUE_MAX_CHARS)));
  assert.equal(big.ok, false);
});

test('everything goes out in the order it was saved, each with its own key', async () => {
  const seen: string[] = [];
  const r = await flush([save('a'), save('b'), save('c')], async (e) => {
    seen.push(e.key);
    return { kind: 'done' };
  });
  assert.deepEqual(seen, ['a', 'b', 'c']);
  assert.deepEqual([r.sent, r.remaining.length, r.stopped], [3, 0, 'empty']);
});

test('still offline: it stops at once and keeps everything, in order', async () => {
  let calls = 0;
  const r = await flush([save('a'), save('b')], async () => {
    calls++;
    return { kind: 'later' };
  });
  assert.equal(calls, 1);
  assert.deepEqual(r.remaining.map((e) => e.key), ['a', 'b']);
  assert.equal(r.stopped, 'later');
});

test('offline in the middle: what was sent is gone, the rest waits', async () => {
  const answers: SendOutcome[] = [{ kind: 'done' }, { kind: 'later' }];
  const r = await flush([save('a'), save('b'), save('c')], async () => answers.shift()!);
  assert.equal(r.sent, 1);
  assert.deepEqual(r.remaining.map((e) => e.key), ['b', 'c']);
});

test('revoked: nothing is lost, it waits for the next connection', async () => {
  const r = await flush([save('a'), save('b')], async () => ({ kind: 'unauthorized' }));
  assert.equal(r.stopped, 'unauthorized');
  assert.equal(r.remaining.length, 2);
});

test('a save the core refuses for good leaves the queue with its reason, and the rest goes on', async () => {
  const answers: SendOutcome[] = [{ kind: 'rejected', reason: 'too long' }, { kind: 'done' }];
  const r = await flush([save('a'), save('b')], async () => answers.shift()!);
  assert.deepEqual(r.rejected, [{ entry: save('a'), reason: 'too long' }], 'refused, with what the core said');
  assert.deepEqual([r.sent, r.remaining.length], [1, 0]);
});

/* extension#14: the save itself answered 409. The core is still working on this very key and holds it for two
   minutes, so the save stays, with the same key and the same body, and is not sent again sooner. */
const TWO_MINUTES = 2 * 60 * 1000;
const BUSY: SendOutcome = { kind: 'busy' };

test('a queued save answered 409 stays in the queue and nothing is reported as failed; it is not sent again before two minutes; then 201 takes it out, sent once more with the same key and body (extension#14)', async () => {
  assert.equal(BUSY_WAIT_MS, TWO_MINUTES);
  let clock = 1_000_000;
  const now = () => clock;
  const sent: PendingSave[] = [];
  const answers: SendOutcome[] = [BUSY, { kind: 'done' }];
  const send = async (e: PendingSave) => (sent.push(e), answers.shift()!);
  const first = save('a', 'the text of a');

  // 409
  let r = await flush([first], send, now);
  assert.deepEqual(r.rejected, [], 'not reported as failed');
  assert.equal(r.sent, 0);
  assert.equal(r.stopped, 'later');
  assert.equal(r.remaining.length, 1, 'still in the queue');
  assert.deepEqual(r.remaining[0], { ...first, busy: { times: 1, until: clock + TWO_MINUTES }, reached: true });
  assert.equal(r.notBefore, clock + TWO_MINUTES, 'the caller is told when it may go again');

  // any look before the two minutes are over sends nothing
  for (const later of [1, 20_000, 60_000, TWO_MINUTES - 1]) {
    clock = 1_000_000 + later;
    r = await flush(r.remaining, send, now);
    assert.equal(sent.length, 1, `nothing was sent ${later} ms after the 409`);
    assert.deepEqual([r.stopped, r.notBefore, r.remaining.length, r.rejected.length], ['later', 1_000_000 + TWO_MINUTES, 1, 0]);
  }

  // at two minutes it goes again, as it was: the same Idempotency-Key and the same body, so the core saves it once
  clock = 1_000_000 + TWO_MINUTES;
  r = await flush(r.remaining, send, now);
  assert.equal(sent.length, 2);
  assert.equal(sent[1]?.key, first.key);
  assert.deepEqual(sent[1]?.request, first.request);
  assert.deepEqual([r.sent, r.remaining.length, r.rejected.length, r.stopped], [1, 0, 0, 'empty']);

  // and it is out of the queue: nothing is left to send a third time
  r = await flush(r.remaining, send, now);
  assert.equal(sent.length, 2);
});

test('the saves behind one that waits out a 409 do not wait with it: they go out at the same look, in order, and the one answered 409 keeps its place and its two minutes (extension#14, extension#33)', async () => {
  let clock = 0;
  const seen: string[] = [];
  const answers: SendOutcome[] = [BUSY, { kind: 'done' }, { kind: 'done' }, { kind: 'done' }];
  const send = async (e: PendingSave) => (seen.push(e.key), answers.shift()!);
  let r = await flush([save('a'), save('b'), save('c')], send, () => clock);
  assert.deepEqual(seen, ['a', 'b', 'c'], 'b and c are sent past it, at the look in which it was answered 409');
  assert.deepEqual(r.remaining.map((e) => e.key), ['a']);
  assert.deepEqual([r.sent, r.stopped, r.notBefore], [2, 'later', TWO_MINUTES]);
  clock = TWO_MINUTES - 1;
  r = await flush(r.remaining, send, () => clock);
  assert.deepEqual(seen, ['a', 'b', 'c'], 'a is not sent before its two minutes are over');
  clock = TWO_MINUTES;
  r = await flush(r.remaining, send, () => clock);
  assert.deepEqual(seen, ['a', 'b', 'c', 'a']);
  assert.deepEqual([r.sent, r.remaining.length], [1, 0]);
});

test('409 again and again: each wait is two minutes, and at the sixth in a row, ten minutes after the first, the save is given up and reported as given up, without what the core said; the rest goes on (extension#14)', async () => {
  assert.equal(BUSY_GIVE_UP_AT, 6);
  let clock = 0;
  const times: number[] = [];
  let bSent = 0;
  const send = async (e: PendingSave): Promise<SendOutcome> => {
    if (e.key === 'b') return bSent++, { kind: 'done' };
    times.push(clock);
    return BUSY;
  };
  let r = await flush([save('a'), save('b')], send, () => clock);
  for (let n = 1; n < BUSY_GIVE_UP_AT; n++) {
    assert.deepEqual([r.rejected.length, r.remaining[0]?.busy?.times, r.remaining[0]?.busy?.until, bSent], [0, n, clock + TWO_MINUTES, 1], `after the ${n}. 409 it still waits; the one behind it went out at the first look, once (extension#33)`);
    clock = r.notBefore!;
    r = await flush(r.remaining, send, () => clock);
  }
  assert.deepEqual(times, [0, 1, 2, 3, 4, 5].map((n) => n * TWO_MINUTES), 'sent six times, two minutes apart');
  assert.equal(clock, 10 * 60 * 1000, 'ten minutes after the first 409');
  assert.deepEqual(r.rejected.map((x) => [x.entry.key, x.gaveUp, 'reason' in x]), [['a', true, false]], 'reported as given up: not a refusal, and no sentence of the core\'s goes with it');
  assert.deepEqual([r.remaining.length, r.sent, bSent, r.stopped], [0, 0, 1, 'empty'], 'and the one behind it had gone out long before: once');
});

test('trouble that is not a 409 neither counts nor clears the count: the save keeps its mark (extension#14)', async () => {
  const marked: PendingSave = { ...save('a'), busy: { times: 2, until: 500 } };
  for (const out of [{ kind: 'later' }, { kind: 'unauthorized' }] as SendOutcome[]) {
    const r = await flush([marked], async () => out, () => 500);
    assert.deepEqual(r.remaining, [marked]);
    assert.equal(r.notBefore, undefined, 'no two minutes to wait out: the usual retry');
  }
  // the next 409 is the third
  const r = await flush([marked], async () => BUSY, () => 500);
  assert.deepEqual(r.remaining[0]?.busy, { times: 3, until: 500 + TWO_MINUTES });
});

test('a save just pressed that is answered 409 is kept with its two minutes, and put in the queue as it is (extension#14)', () => {
  const fresh = save('a');
  const kept = afterBusy(fresh, 7000);
  assert.deepEqual(kept, { ...fresh, busy: { times: 1, until: 7000 + TWO_MINUTES } });
  assert.deepEqual(enqueue([], kept!).queue, [kept]);
  assert.equal(afterBusy({ ...fresh, busy: { times: BUSY_GIVE_UP_AT - 1, until: 0 } }, 7000), null, 'the sixth 409 in a row: given up');
});

/* What the queue waits for is kept with the saves, so that nothing says "once you are online and connected" when the
   browser is online and connected and it is KeepEssence that could not take a save just now (extension#13). */
test('what the queue waits for is kept with the saves: something answered and could not take it, or the network and the connection', async () => {
  const [a, b] = [save('a'), save('b')];
  assert.equal(waitsForCore([a, b]), false);
  assert.equal(waitsForCore(undefined), false);

  // something answered and nothing can be taken now (5xx, 429): the save that was sent is marked
  let r = await flush([a, b], async () => ({ kind: 'later', reached: true }));
  assert.deepEqual(r.remaining, [{ ...a, reached: true }, b]);
  assert.equal(waitsForCore(r.remaining), true);
  // 409 marks it too
  const busy = await flush([a, b], async () => BUSY, () => 0);
  assert.equal(waitsForCore(busy.remaining), true);

  // then nothing comes back (offline), or this browser was revoked: no save left says otherwise any more
  for (const out of [{ kind: 'later' }, { kind: 'unauthorized' }] as SendOutcome[]) {
    const after = await flush(r.remaining, async () => out);
    assert.deepEqual(after.remaining, [a, b], out.kind);
    assert.equal(waitsForCore(after.remaining), false, out.kind);
  }
  // and when it is saved, the mark goes with it
  r = await flush(r.remaining, async () => ({ kind: 'done' }));
  assert.deepEqual([r.remaining.length, r.sent], [0, 2]);
});
