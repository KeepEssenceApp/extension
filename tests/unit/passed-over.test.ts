import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import * as api from '../../src/lib/api.ts';
import { leavesLine, lineOf } from '../../src/lib/notsaved.ts';
import { BUSY_GIVE_UP_AT, BUSY_WAIT_MS, coreAnswered, flush, heldUpSince, NOT_CORE_GIVE_UP_MS, onDirect, onReplay, replay, waitsForCore, type Answer, type CoreSaves, type SendOutcome } from '../../src/lib/queue.ts';
import type { PendingSave, SaveResult } from '../../src/lib/types.ts';

// extension#33: a queued save that something else keeps answering in the core's place, while the core itself can be
// reached, stays where it is, the saves behind it go out past it at the same look, and ten minutes after the first
// answer of that kind it is ended. Whether the core can be reached is asked with GET /v1/meta, once a look at the
// most; when it cannot, the whole queue stops as it did before, and nothing is ended.
// The answers are made as they arrive: a status and a body, through the client's own request code (the network is
// replaced by one answer per request), as in answers.test.ts. No case waits: the clock is the one handed to `flush`.
// Everything here is made up.
const conn: api.Conn = { server: 'https://core.invalid', lang: 'en', credential: 'made-up-credential' };
const read = (file: string): string => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');

type Body = { status: number; body: string; type: string };
const core = (status: number, body: unknown): Body => ({ status, body: JSON.stringify(body), type: 'application/json; charset=utf-8' });
const SAVED = core(201, { status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' });
const REFUSED = core(422, { error: { code: 'too_long', message: 'The text is too long.' } });
const STILL_WORKING = core(409, { error: { code: 'conflict', message: 'A request with the same key is still in progress.' } });
const CORE_503 = core(503, { error: { code: 'unavailable', message: 'Try again in a moment.' } });
const CORE_429 = core(429, { error: { code: 'rate_limited', message: 'Too many requests.' } });
const REVOKED = core(401, { error: { code: 'unauthorized', message: 'This device was revoked.' } });
const NOTHING = 'nothing' as const;
/** GET /v1/meta as the core answers it (the three fields the contract requires) */
const META = core(200, { contract_version: '1.0.0', limits: {}, shared_rules: {} });
const A_502_PAGE: Body = { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>', type: 'text/html' };

/** The answers that are not the core's: no `error.code`, and no success of the core's. */
const NOT_THE_CORE: Record<string, Body> = {
  "a 4xx that is somebody else's page (403, HTML)": { status: 403, body: '<html><body><h1>403 Forbidden</h1></body></html>', type: 'text/html' },
  "a 4xx that is somebody else's JSON (404)": { status: 404, body: JSON.stringify({ message: 'no Route matched with those values' }), type: 'application/json' },
  "a 4xx with a sentence of somebody else's where the core's would be (403)": { status: 403, body: JSON.stringify({ error: { message: 'A sentence that is not the core\'s.' } }), type: 'application/json' },
  'a 400 without a body and without a type, as the HTTP layer answers before the core is asked': { status: 400, body: '', type: '' },
  "a 401 that is not the core's": { status: 401, body: '<html><body>Sign in to this network</body></html>', type: 'text/html' },
  "a 2xx that is not the core's success (200, a page)": { status: 200, body: '<html><body><h1>One moment</h1></body></html>', type: 'text/html' },
  "a 2xx that is not the core's success (200, an empty JSON object)": { status: 200, body: '{}', type: 'application/json' },
};
const PAGE_403 = NOT_THE_CORE["a 4xx that is somebody else's page (403, HTML)"]!;

const save = (n: number, more: Partial<PendingSave> = {}): PendingSave => ({ key: `key-00000${n}`, request: { kind: 'link', url: `https://example.com/made-up-${n}`, title: `A made-up page ${n}` }, at: n, ...more });

type Sent = { key: string; head: string | null; body: string };
type Asked = { method: string; url: string; heads: string[] };
/** extension#110. What the worker keeps between two looks (background.ts, `flushQueue`): the moment a save last got
    the core's own answer. `moments` holds every moment a look handed back, in order, so the last of them is what is
    kept. `saves` is what one look is handed, and is asked for anew for every look: the moment as it is kept when
    that look begins, which is how the worker reads it; what the look itself hands back is not in it.
    `from`: what is kept before the first look. */
function keeping(from?: number) {
  const moments: number[] = from === undefined ? [] : [from];
  return {
    moments,
    get saves(): CoreSaves {
      return { last: moments.at(-1), reached: (at) => void moments.push(at) };
    },
  };
}
/** Sends as the worker does, through the client's request code; `answers` says what comes back for a save, and may
    say something else each time it is asked. Every request that was made is kept in `sent`, with the key in its
    head and its body.
    `core` is what a look is handed to find out whether the core can be reached: GET /v1/meta through the client's
    request code, as the worker asks it (background.ts, `coreAnswers`), answered by `meta` (the core's own answer
    unless a case says otherwise). Every such request is kept in `metas`, and `order` holds all requests in the
    order they were made.
    extension#110: `saves` and `moments` are what the worker keeps between looks (`keeping`). */
function wire(answers: (entry: PendingSave, nth: number) => Body | typeof NOTHING, meta: Body | typeof NOTHING | (() => Body | typeof NOTHING) = META) {
  const sent: Sent[] = [];
  const metas: Asked[] = [];
  const order: string[] = [];
  const times = new Map<string, number>();
  const core = async (): Promise<boolean> => {
    const answer = typeof meta === 'function' ? meta() : meta;
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      metas.push({ method: String(init?.method), url: String(url), heads: [...new Headers(init?.headers).keys()].sort() });
      order.push('meta');
      if (answer === NOTHING) throw new TypeError('fetch failed');
      return new Response(answer.body || null, { status: answer.status, headers: answer.type ? { 'Content-Type': answer.type } : {} });
    }) as typeof fetch;
    try {
      return coreAnswered(await api.getMeta({ server: conn.server, lang: conn.lang }));
    } finally {
      globalThis.fetch = real;
    }
  };
  const send = async (entry: PendingSave): Promise<SendOutcome> => {
    const nth = (times.get(entry.key) ?? 0) + 1;
    times.set(entry.key, nth);
    const answer = answers(entry, nth);
    const real = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      sent.push({ key: entry.key, head: new Headers(init?.headers).get('Idempotency-Key'), body: String(init?.body) });
      order.push(entry.key);
      if (answer === NOTHING) throw new TypeError('fetch failed');
      return new Response(answer.body || null, { status: answer.status, headers: answer.type ? { 'Content-Type': answer.type } : {} });
    }) as typeof fetch;
    try {
      const r = await api.saveItem(conn, entry.request, entry.key);
      return r.ok ? { kind: 'done' } : onReplay({ status: r.status, code: r.code, at: 'save' }, r.message);
    } finally {
      globalThis.fetch = real;
    }
  };
  const kept = keeping();
  return {
    send,
    sent,
    keys: () => sent.map((s) => s.key),
    core,
    metas,
    order,
    moments: kept.moments,
    get saves(): CoreSaves {
      return kept.saves;
    },
  };
}

const T0 = 5_000_000;
const TEN_MINUTES = 10 * 60 * 1000;
const LOOK_MS = 20_000; // background.ts, RETRY_MS: how far apart the looks are while something waits

test('the ten minutes are the ten minutes of the 409 give-up, made of its two numbers, and the looks are still twenty seconds apart (extension#33)', () => {
  assert.equal(NOT_CORE_GIVE_UP_MS, TEN_MINUTES);
  assert.equal(NOT_CORE_GIVE_UP_MS, (BUSY_GIVE_UP_AT - 1) * BUSY_WAIT_MS);
  assert.ok(read('lib/queue.ts').includes('export const NOT_CORE_GIVE_UP_MS = (BUSY_GIVE_UP_AT - 1) * BUSY_WAIT_MS;\n'), 'no second number for ten minutes');
  const worker = read('background.ts');
  assert.ok(worker.includes('const RETRY_MS = 20000;\n'), 'the time between two looks');
  assert.ok(worker.includes('  const wait = notBefore === undefined ? RETRY_MS : Math.min(RETRY_MS, Math.max(notBefore - Date.now(), 0) + 250);\n'), 'never longer than that, whatever waits: nothing backs off');
  assert.equal(LOOK_MS, 20000);
});

test('a queued save that is answered by something that is not the core stays first in the queue, and the saves behind it are sent at the same look, in their order, each under its own key, and are saved (extension#33)', async () => {
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    const [stuck, b, c] = [save(1), save(2), save(3)];
    const w = wire((entry) => (entry.key === stuck.key ? answer : SAVED));
    const r = await flush([stuck, b, c], w.send, () => T0, w.core);
    assert.deepEqual(w.keys(), ['key-000001', 'key-000002', 'key-000003'], `${what}: all three are sent, oldest first`);
    for (const [i, entry] of [stuck, b, c].entries()) {
      assert.equal(w.sent[i]!.head, entry.key, `${what}: each under its own key`);
      assert.deepEqual(JSON.parse(w.sent[i]!.body), entry.request, `${what}: each with its own request`);
    }
    assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T0 }], sent: 2, rejected: [], stopped: 'later' }, `${what}: the two behind it are saved, it alone is left, and nothing is reported`);
    assert.equal(r.notBefore, undefined, `${what}: it waits for no set time: the next look sends it again`);
    assert.equal(waitsForCore(r.remaining), true, `${what}: it does not wait for the network`);
    assert.deepEqual(w.order, [stuck.key, 'meta', b.key, c.key], `${what}: the core is asked right after that answer, once, and then the look goes on`);
    assert.deepEqual(w.metas, [{ method: 'GET', url: 'https://core.invalid/v1/meta', heads: ['accept-language'] }], `${what}: GET /v1/meta, with no credential and no key`);
  }
});

test('every save that is held up alone keeps its place among the others, and the mark of the first such answer is set once and never moved (extension#33)', async () => {
  const [a, s1, b, s2, c] = [save(1), save(2), save(3), save(4), save(5)];
  const w = wire((entry) => (entry.key === s1.key || entry.key === s2.key ? PAGE_403 : SAVED));
  let r = await flush([a, s1, b, s2, c], w.send, () => T0, w.core);
  assert.deepEqual(w.keys(), [a, s1, b, s2, c].map((e) => e.key));
  assert.deepEqual(r.remaining, [{ ...s1, reached: true, notCoreSince: T0 }, { ...s2, reached: true, notCoreSince: T0 }], 'the two that were held up, in the order they were in');
  assert.equal(r.sent, 3);
  assert.deepEqual(w.order, [a.key, s1.key, 'meta', b.key, s2.key, c.key], 'the core is asked once at a look: at the second save that is held up it is not asked again');

  /* a save pressed later joins behind them; at the next looks the two are sent again, under the keys they had */
  const d = save(6);
  r = await flush([...r.remaining, d], w.send, () => T0 + LOOK_MS, w.core);
  assert.deepEqual(w.keys().slice(5), [s1.key, s2.key, d.key]);
  assert.deepEqual(r.remaining, [{ ...s1, reached: true, notCoreSince: T0 }, { ...s2, reached: true, notCoreSince: T0 }], 'the time of the first answer stays what it was');
  r = await flush(r.remaining, w.send, () => T0 + 2 * LOOK_MS, w.core);
  assert.deepEqual(r.remaining, [{ ...s1, reached: true, notCoreSince: T0 }, { ...s2, reached: true, notCoreSince: T0 }]);
  for (const s of w.sent) assert.equal(s.head, s.key, 'every request under the key of its save');
  assert.equal(w.metas.length, 3, 'three looks, the core asked three times');
});

test('ten minutes after the first such answer, answered so again: the save is ended, once, as a save that was not saved, with one line; one millisecond earlier it still waits; it was sent at every look and nothing behind it waited (extension#33)', async () => {
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    const [stuck, b] = [save(1), save(2)];
    const w = wire((entry) => (entry.key === stuck.key ? answer : SAVED));
    let clock = T0;
    let r = await flush([stuck, b], w.send, () => clock, w.core, w.saves);
    assert.deepEqual([r.sent, r.remaining.length], [1, 1], what);
    /* a look every twenty seconds, up to the last one before the ten minutes are over */
    for (clock = T0 + LOOK_MS; clock < T0 + TEN_MINUTES; clock += LOOK_MS) {
      r = await flush(r.remaining, w.send, () => clock, w.core, w.saves);
      assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T0 }], sent: 0, rejected: [], stopped: 'later' }, `${what}: ${clock - T0} ms after the first answer it waits on`);
    }
    assert.equal(w.sent.filter((s) => s.key === stuck.key).length, 30, `${what}: sent at each of the thirty looks so far, as often as before this change`);
    clock = T0 + TEN_MINUTES - 1;
    r = await flush(r.remaining, w.send, () => clock, w.core, w.saves);
    assert.deepEqual([r.remaining.length, r.rejected.length, r.stopped], [1, 0, 'later'], `${what}: one millisecond before ten minutes it is not ended`);

    clock = T0 + TEN_MINUTES;
    const before = w.sent.length;
    r = await flush(r.remaining, w.send, () => clock, w.core, w.saves);
    assert.equal(w.sent.length, before + 1, `${what}: it is sent once more at ten minutes`);
    assert.equal(w.sent.at(-1)!.head, stuck.key, `${what}: under its key`);
    assert.deepEqual(r, { remaining: [], sent: 0, rejected: [{ entry: { ...stuck, reached: true, notCoreSince: T0 }, notCore: true }], stopped: 'empty' }, `${what}: ended, and nothing is left`);
    const ended = r.rejected[0]!;
    assert.deepEqual(['reason' in ended, 'gaveUp' in ended], [false, false], `${what}: it carries no sentence of anybody's, and it is not the 409 give-up`);
    assert.equal(leavesLine(ended), true, what);
    assert.deepEqual(lineOf(ended, clock), { key: stuck.key, title: 'A made-up page 1', url: 'https://example.com/made-up-1', at: clock }, `${what}: one line, as for any save that was not saved`);
    assert.equal(w.sent.filter((s) => s.key === b.key).length, 1, `${what}: the one behind it went out once, at the first look`);

    /* nothing is left to send or to end a second time */
    r = await flush(r.remaining, w.send, () => clock + LOOK_MS, w.core, w.saves);
    assert.deepEqual([w.sent.length, r.rejected.length, r.stopped], [before + 1, 0, 'empty'], what);
  }
});

test('the ten minutes are a floor: the save is ended by an answer, so at ten minutes or later it is sent once more, and it becomes what that answer makes it; saved is saved (extension#33)', async () => {
  const at = (clock: number, answer: Body | typeof NOTHING) => {
    const marked = save(1, { reached: true, notCoreSince: T0 });
    const behind = save(2);
    const w = wire((entry) => (entry.key === marked.key ? answer : SAVED));
    return flush([marked, behind], w.send, () => clock, w.core).then((r) => ({ r, w, marked, behind }));
  };
  for (const clock of [T0 + TEN_MINUTES, T0 + TEN_MINUTES + 1, T0 + 6 * TEN_MINUTES]) {
    const saved = await at(clock, SAVED);
    assert.deepEqual(saved.r, { remaining: [], sent: 2, rejected: [], stopped: 'empty' }, 'the core answers "saved": it is saved, and nothing is said');

    const refused = await at(clock, REFUSED);
    assert.deepEqual(refused.r.rejected, [{ entry: refused.marked, reason: 'The text is too long.' }], "the core refuses it: ended with the core's own reason, as before");

    const busy = await at(clock, STILL_WORKING);
    assert.deepEqual(busy.r, { remaining: [{ ...busy.marked, busy: { times: 1, until: clock + BUSY_WAIT_MS } }], sent: 1, rejected: [], stopped: 'later', notBefore: clock + BUSY_WAIT_MS }, 'the core answers 409: it waits its two minutes, and is not ended');

    for (const answer of [NOTHING, CORE_503, CORE_429] as const) {
      const none = await at(clock, answer);
      assert.deepEqual(none.r.rejected, [], 'no answer, a 5xx or a 429: not ended');
      assert.deepEqual(none.r.remaining.map((e) => [e.key, e.notCoreSince]), [[none.marked.key, T0], [none.behind.key, undefined]], 'and the look stops there, as before');
      assert.deepEqual(none.w.keys(), [none.marked.key]);
    }

    const again = await at(clock, PAGE_403);
    assert.deepEqual(again.r, { remaining: [], sent: 1, rejected: [{ entry: again.marked, notCore: true }], stopped: 'empty' }, 'answered by something that is not the core again: ended, however late the look comes');
  }
});

test('only the clock counts, from the first such answer: another kind of answer in between neither stops the ten minutes nor starts them again (extension#33)', async () => {
  /* extension#110: a save behind it is saved by the core at the first look, so a save has reached the core since
     its ten minutes began; held up with nothing else ever saved, it would wait on (the cases of extension#110) */
  const [stuck, behind] = [save(1), save(2)];
  const then = (between: Body | typeof NOTHING) => wire((e, nth) => (e.key === behind.key ? SAVED : nth === 2 ? between : PAGE_403));
  /* 403 page, then a 503 of the core's after five minutes, then the page again at ten */
  let w = then(CORE_503);
  let r = await flush([stuck, behind], w.send, () => T0, w.core, w.saves);
  r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES / 2, w.core, w.saves);
  assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T0 }], sent: 0, rejected: [], stopped: 'later' }, 'the 503 leaves the time of the first answer as it is');
  r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES, w.core, w.saves);
  assert.deepEqual(r.rejected, [{ entry: { ...stuck, reached: true, notCoreSince: T0 }, notCore: true }], 'ten minutes after the first answer, not after the 503');

  /* nothing comes back in between: the mark of having been answered goes, the time stays */
  w = then(NOTHING);
  r = await flush([stuck, behind], w.send, () => T0, w.core, w.saves);
  r = await flush(r.remaining, w.send, () => T0 + LOOK_MS, w.core, w.saves);
  assert.deepEqual(r, { remaining: [{ ...stuck, notCoreSince: T0 }], sent: 0, rejected: [], stopped: 'later' });
  r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES, w.core, w.saves);
  assert.equal(r.rejected.length, 1);

  /* a 409 of the core's in between: its two minutes are waited out, and the count of 409s is its own */
  w = then(STILL_WORKING);
  r = await flush([stuck, behind], w.send, () => T0, w.core, w.saves);
  r = await flush(r.remaining, w.send, () => T0 + LOOK_MS, w.core, w.saves);
  assert.deepEqual(r.remaining, [{ ...stuck, reached: true, notCoreSince: T0, busy: { times: 1, until: T0 + LOOK_MS + BUSY_WAIT_MS } }]);
  r = await flush(r.remaining, w.send, () => T0 + LOOK_MS + BUSY_WAIT_MS - 1, w.core, w.saves);
  assert.equal(w.keys().filter((k) => k === stuck.key).length, 2, 'not sent before the two minutes are over');
  r = await flush(r.remaining, w.send, () => T0 + LOOK_MS + BUSY_WAIT_MS, w.core, w.saves);
  assert.deepEqual(r.remaining, [{ ...stuck, reached: true, notCoreSince: T0, busy: { times: 1, until: T0 + LOOK_MS + BUSY_WAIT_MS } }], 'the page again: still the first time, and the 409 is still counted once');
  r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES, w.core, w.saves);
  assert.deepEqual(r.rejected.map((x) => [x.entry.key, 'notCore' in x]), [[stuck.key, true]]);
});

test('a save that is held up alone meets, inside its ten minutes, a stretch in which the whole queue stops; when that is over and it is answered as before, it waits on while its ten minutes are not over and is ended once they are; the stretch itself ends nothing, moves no time, and lets nothing behind it out (extension#33)', async () => {
  const HOUR = 60 * 60 * 1000;
  const stops: [string, Body | typeof NOTHING, 'later' | 'unauthorized', boolean][] = [
    ['nothing comes back', NOTHING, 'later', false],
    ["the core's own 503", CORE_503, 'later', true],
    ["a 502 that is somebody else's page", A_502_PAGE, 'later', true],
    ["the core's own 429", CORE_429, 'later', true],
    ["the core's own 401", REVOKED, 'unauthorized', false],
  ];
  /* `from` … `to`: the stretch. Before and after it the first save is answered by a page, every other one is saved. */
  for (const [how, from, to] of [['over before the ten minutes are', T0 + 60_000, T0 + 4 * 60_000], ['longer than the ten minutes', T0 + 60_000, T0 + 2 * HOUR]] as const) {
    for (const [what, stop, stopped, answered] of stops) {
      const [stuck, behind, late] = [save(1), save(2), save(3)];
      let clock = T0;
      const w = wire((entry) => (clock >= from && clock <= to ? stop : entry.key === stuck.key ? PAGE_403 : SAVED));
      const look = (queue: PendingSave[], at: number) => {
        clock = at;
        return flush(queue, w.send, () => at, w.core, w.saves);
      };
      const held = answered ? { ...stuck, reached: true as const, notCoreSince: T0 } : { ...stuck, notCoreSince: T0 };

      let r = await look([stuck, behind], T0);
      assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T0 }], sent: 1, rejected: [], stopped: 'later' }, `${what}, ${how}: before the stretch it is passed over`);

      /* the stretch, a look every twenty seconds for its first three minutes and a look at its end: a save that
         joined the queue is never sent, nothing is ended, and the time of the first answer stays what it was */
      let queue = [...r.remaining, late];
      const during = [...Array.from({ length: 10 }, (_, n) => from + n * LOOK_MS), to];
      for (const at of during) {
        r = await look(queue, at);
        assert.deepEqual(r, { remaining: [held, late], sent: 0, rejected: [], stopped }, `${what}, ${how}: ${at - T0} ms after the first answer`);
        queue = r.remaining;
      }
      assert.deepEqual(w.keys().filter((k) => k === late.key), [], `${what}, ${how}: the one behind it did not go out during the stretch`);

      /* over. The page answers the first again; the one behind it goes out past it at that look */
      r = await look(queue, to + LOOK_MS);
      if (to + LOOK_MS - T0 < TEN_MINUTES) {
        assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T0 }], sent: 1, rejected: [], stopped: 'later' }, `${what}, ${how}: answered as before inside its ten minutes, it waits on`);
        r = await look(r.remaining, T0 + TEN_MINUTES - 1);
        assert.deepEqual([r.remaining.length, r.rejected.length], [1, 0], `${what}, ${how}: one millisecond before the ten minutes are over it still waits`);
        r = await look(r.remaining, T0 + TEN_MINUTES);
        assert.deepEqual(r, { remaining: [], sent: 0, rejected: [{ entry: { ...stuck, reached: true, notCoreSince: T0 }, notCore: true }], stopped: 'empty' }, `${what}, ${how}: ended ten minutes after the first answer, the stretch counted in`);
      } else {
        assert.deepEqual(r, { remaining: [], sent: 1, rejected: [{ entry: held, notCore: true }], stopped: 'empty' }, `${what}, ${how}: the first answer of that kind after the stretch ends it, and no look before that did`);
      }
      assert.deepEqual(w.keys().filter((k) => k === late.key), [late.key], `${what}, ${how}: the one behind it went out once, at the first look after the stretch`);
      assert.ok(w.sent.every((s) => s.head === s.key), 'each under its own key, every time');
    }
  }
});

test('what holds up every save alike still stops the whole queue, and has no time limit: no answer, a 5xx or a 429, and the core\'s own 401 (extension#33)', async () => {
  const [a, b, c] = [save(1), save(2), save(3)];
  for (const [what, answer, stopped, reached] of [
    ['nothing comes back', NOTHING, 'later', false],
    ["the core's 503", CORE_503, 'later', true],
    ["a 502 that is somebody else's page", { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>', type: 'text/html' }, 'later', true],
    ["the core's 429", CORE_429, 'later', true],
    ["a 429 that is somebody else's page", { status: 429, body: '<html>Too many requests</html>', type: 'text/html' }, 'later', true],
    ["the core's own 401", REVOKED, 'unauthorized', false],
  ] as const) {
    const w = wire(() => answer);
    let r = await flush([a, b, c], w.send, () => T0, w.core);
    assert.deepEqual(w.keys(), [a.key], `${what}: the ones behind it are not sent`);
    assert.deepEqual(r, { remaining: [reached ? { ...a, reached: true } : a, b, c], sent: 0, rejected: [], stopped }, `${what}: all three are kept, in order, and none carries a time`);
    /* and for six hours of looks nothing is ended and nothing behind it goes out */
    for (let clock = T0 + LOOK_MS; clock <= T0 + 36 * TEN_MINUTES; clock += 7 * LOOK_MS) r = await flush(r.remaining, w.send, () => clock, w.core);
    assert.deepEqual(r, { remaining: [reached ? { ...a, reached: true } : a, b, c], sent: 0, rejected: [], stopped }, `${what}: the same six hours later`);
    assert.ok(w.sent.every((s) => s.key === a.key), what);
    assert.deepEqual(w.metas, [], `${what}: the core is not asked whether it can be reached: no save was answered in its place`);
  }
});

test('the look stops at such a save also when one was passed over before it: the one passed over keeps its place and its time, and waits for what the others wait for (extension#33)', async () => {
  const [stuck, x, y] = [save(1), save(2), save(3)];
  const marked = { ...stuck, reached: true as const, notCoreSince: T0 - LOOK_MS };
  for (const [what, answer, expected] of [
    ['nothing comes back', NOTHING, { remaining: [{ ...stuck, notCoreSince: T0 - LOOK_MS }, x, y], sent: 0, rejected: [], stopped: 'later' }],
    ["the core's 503", CORE_503, { remaining: [marked, { ...x, reached: true }, y], sent: 0, rejected: [], stopped: 'later' }],
    ["the core's own 401", REVOKED, { remaining: [{ ...stuck, notCoreSince: T0 - LOOK_MS }, x, y], sent: 0, rejected: [], stopped: 'unauthorized' }],
  ] as const) {
    const w = wire((entry) => (entry.key === stuck.key ? PAGE_403 : answer));
    const r = await flush([marked, x, y], w.send, () => T0, w.core);
    assert.deepEqual(w.keys(), [stuck.key, x.key], `${what}: the save behind the one that stopped the look is not sent`);
    assert.deepEqual(r, expected, what);
    assert.equal(waitsForCore(r.remaining), what === "the core's 503", what);
  }
});

test('a save that waits out a 409 keeps its own two minutes and is not sent before them, and the saves behind it do not wait with it; the caller is told the soonest time one of them may go, never a time that is past (extension#33)', async () => {
  const waiting = save(1, { busy: { times: 2, until: T0 + 90_000 }, reached: true });
  const [b, c] = [save(2), save(3)];
  let w = wire(() => SAVED);
  let r = await flush([waiting, b, c], w.send, () => T0, w.core);
  assert.deepEqual(w.keys(), [b.key, c.key], 'the one that waits is not sent; the two behind it are');
  assert.deepEqual(r, { remaining: [waiting], sent: 2, rejected: [], stopped: 'later', notBefore: T0 + 90_000 });
  assert.equal(r.remaining[0], waiting, 'kept as it was');

  /* two that wait, and one held up by a page between them: the soonest of the two times */
  const sooner = save(4, { busy: { times: 1, until: T0 + 5_000 }, reached: true });
  w = wire((entry) => (entry.key === b.key ? PAGE_403 : SAVED));
  r = await flush([waiting, b, sooner, c], w.send, () => T0, w.core);
  assert.deepEqual(w.keys(), [b.key, c.key]);
  assert.deepEqual(r, { remaining: [waiting, { ...b, reached: true, notCoreSince: T0 }, sooner], sent: 1, rejected: [], stopped: 'later', notBefore: T0 + 5_000 });

  /* its time is over: it is sent, answered 409 again, and the time told is the new one, two minutes ahead */
  w = wire((entry) => (entry.key === waiting.key ? STILL_WORKING : SAVED));
  r = await flush([waiting, b], w.send, () => T0 + 90_000, w.core);
  assert.deepEqual(w.keys(), [waiting.key, b.key]);
  assert.deepEqual(r, { remaining: [{ ...waiting, busy: { times: 3, until: T0 + 90_000 + BUSY_WAIT_MS } }], sent: 1, rejected: [], stopped: 'later', notBefore: T0 + 90_000 + BUSY_WAIT_MS });

  /* given up at the sixth 409, as before; the one behind it is sent all the same */
  const last = save(5, { busy: { times: BUSY_GIVE_UP_AT - 1, until: T0 }, reached: true });
  w = wire((entry) => (entry.key === last.key ? STILL_WORKING : SAVED));
  r = await flush([last, b], w.send, () => T0, w.core);
  assert.deepEqual(r, { remaining: [], sent: 1, rejected: [{ entry: last, gaveUp: true }], stopped: 'empty' });

  /* the look stops behind one that waits (nothing comes back for the next): the time is told all the same */
  w = wire(() => NOTHING);
  r = await flush([waiting, b, c], w.send, () => T0, w.core);
  assert.deepEqual(r, { remaining: [{ key: waiting.key, request: waiting.request, at: waiting.at, busy: waiting.busy }, b, c], sent: 0, rejected: [], stopped: 'later', notBefore: T0 + 90_000 });
  w = wire(() => REVOKED);
  r = await flush([waiting, b, c], w.send, () => T0, w.core);
  assert.deepEqual([r.stopped, r.notBefore], ['unauthorized', undefined], 'revoked: nothing is looked at again by itself');
});

test('a 2xx that is not the core\'s at the press is the first such answer when the core can be reached then: the ten minutes run from the press; when it cannot, no time is kept, and the ten minutes run from the first look at which the core can be reached (extension#33)', async () => {
  const pressed = save(1);
  const next = onDirect(pressed, { status: 200, code: '', at: 'save' }, T0);
  assert.deepEqual(next, { then: 'queue', entry: { ...pressed, reached: true }, notCore: true }, 'the answer alone keeps no time');
  if (next.then !== 'queue') return;
  /* what the worker does with it: the core is asked, and only its own answer keeps the time */
  const worker = read('background.ts');
  assert.ok(worker.includes('      return waits(next.notCore && (await coreAnswers(server)) ? heldUpSince(next.entry, Date.now()) : next.entry, tabId, server, said, next.notCore, mark);\n'), 'the press asks the core before the time is kept');
  assert.ok(worker.includes('const coreAnswers = async (server: string): Promise<boolean> => coreAnswered(await api.getMeta({ server, lang: lang() }));\n'), 'with GET /v1/meta, handed no credential');
  assert.ok(worker.includes('    const r = await flush(queue, (entry) => replay(entry, (e) => sendWaiting(conn, e)), Date.now, () => coreAnswers(server), { last: await lastCoreSave(), reached: (at) => (coreSaveAt = at) });\n'), 'and every look at the queue is handed the same question (and, extension#110, the moment a save last reached the core)');

  /* the core could be reached at the press */
  const kept = heldUpSince(next.entry, T0);
  assert.deepEqual(kept, { ...pressed, reached: true, notCoreSince: T0 });
  assert.deepEqual(heldUpSince(kept, T0 + LOOK_MS), kept, 'a time that is kept is not moved');
  /* extension#110: with a save that got the core's own answer at that moment or later (another press, say); with
     none, it would wait on (the cases of extension#110) */
  let w = wire(() => PAGE_403);
  let r = await flush([kept], w.send, () => T0 + TEN_MINUTES - 1, w.core, { last: T0 });
  assert.deepEqual(r.remaining, [kept], 'not yet');
  r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES, w.core, { last: T0 });
  assert.deepEqual(r.rejected, [{ entry: kept, notCore: true }], 'ten minutes after the press');

  /* the core could not be reached at the press: the save waits without a time, for as long as that lasts */
  let open = false;
  w = wire(() => PAGE_403, () => (open ? META : PAGE_403));
  r = await flush([next.entry], w.send, () => T0 + LOOK_MS, w.core);
  for (let clock = T0 + 2 * LOOK_MS; clock <= T0 + 3 * TEN_MINUTES; clock += LOOK_MS) r = await flush(r.remaining, w.send, () => clock, w.core);
  assert.deepEqual(r, { remaining: [next.entry], sent: 0, rejected: [], stopped: 'later' }, 'half an hour of looks: it waits as it was queued, and no time is kept');
  open = true;
  const T1 = T0 + 3 * TEN_MINUTES + LOOK_MS;
  r = await flush(r.remaining, w.send, () => T1, w.core);
  assert.deepEqual(r.remaining, [{ ...next.entry, notCoreSince: T1 }], 'the first look at which the core answers: the ten minutes run from there');
  r = await flush(r.remaining, w.send, () => T1 + TEN_MINUTES - 1, w.core, { last: T1 });
  assert.equal(r.rejected.length, 0);
  r = await flush(r.remaining, w.send, () => T1 + TEN_MINUTES, w.core, { last: T1 });
  assert.deepEqual(r.rejected, [{ entry: { ...next.entry, notCoreSince: T1 }, notCore: true }]);

  /* the other ways into the queue at the press set no time: no answer, a 5xx, a 409 */
  for (const refusal of [{ status: 0, code: 'network' }, { status: 502, code: '' }, { status: 503, code: 'unavailable' }, { status: 429, code: '' }, { status: 409, code: 'conflict' }]) {
    const other = onDirect(pressed, { ...refusal, at: 'save' as const }, T0);
    assert.equal(other.then, 'queue');
    if (other.then === 'queue') assert.deepEqual(['notCoreSince' in other.entry, other.notCore], [false, undefined], `${refusal.status} ${refusal.code}: no time, and the core is not asked`);
  }
  /* and a 4xx that is not the core's at the press is said at once, as before: it is not queued */
  assert.deepEqual(onDirect(pressed, { status: 403, code: '', at: 'save' }, T0), { then: 'fail' });
});

test('what is kept as that time and is not a number is no time: the ten minutes run from the answer that finds it (extension#33)', async () => {
  for (const odd of ['2026-12-31', null, {}, true, Number.NaN, Number.POSITIVE_INFINITY]) {
    const stored = { ...save(1), notCoreSince: odd } as unknown as PendingSave;
    const w = wire(() => PAGE_403);
    const r = await flush([stored], w.send, () => T0 + 6 * TEN_MINUTES, w.core);
    assert.deepEqual(r, { remaining: [{ ...save(1), reached: true, notCoreSince: T0 + 6 * TEN_MINUTES }], sent: 0, rejected: [], stopped: 'later' }, String(odd));
  }
});

test('a queued page whose selected text goes out by itself, and that text is answered by something that is not the core: the queued save is passed over like any other and ended the same way, as one save (extension#33)', async () => {
  const THERE: SaveResult = { status: 'duplicate', item_id: 'itm_made_up', message_key: 'duplicate', message: 'Already saved.' };
  const NEW: SaveResult = { status: 'saved', item_id: 'itm_made_up_2', message_key: 'saved', message: 'Saved.' };
  const page = save(1, { request: { kind: 'link', url: 'https://example.com/made-up-1', title: 'A made-up page 1', text: 'Some made-up words.', entry: 'toolbar' } });
  const behind = save(2);
  const sent: string[] = [];
  const send = async (e: PendingSave): Promise<Answer> => {
    sent.push(e.key);
    if (e.key === behind.key) return { kind: 'answered', result: NEW };
    return e.request.kind === 'link' ? { kind: 'answered', result: THERE } : { kind: 'refused', status: 403, code: '', at: 'save', reason: 'A sentence that is not the core\'s.' };
  };
  const kept = keeping();
  let r = await flush([page, behind], (entry) => replay(entry, send), () => T0, async () => true, kept.saves);
  assert.deepEqual(sent, [page.key, `${page.key}:selection`, behind.key]);
  assert.deepEqual(r, { remaining: [{ ...page, reached: true, notCoreSince: T0 }], sent: 1, rejected: [], stopped: 'later' });
  r = await flush(r.remaining, (entry) => replay(entry, send), () => T0 + TEN_MINUTES, async () => true, kept.saves);
  assert.deepEqual(sent.slice(3), [page.key, `${page.key}:selection`], 'both go out once more, under the same two keys');
  assert.deepEqual(r.rejected, [{ entry: { ...page, reached: true, notCoreSince: T0 }, notCore: true }], 'one ending, for the page as it was queued; nothing of the sentence that came is carried');
});

test('what shows that the core can be reached: its own answer to GET /v1/meta, told as every answer is told here; nothing at all, a 5xx, a 429, and an answer that is not the core\'s do not show it (extension#33)', async () => {
  const table: [string, Body | typeof NOTHING, boolean][] = [
    ["the core's meta (200)", META, true],
    ["the core's own refusal (404 with its code)", core(404, { error: { code: 'not_found', message: 'A made-up sentence of the core.' } }), true],
    ["the core's own 401", REVOKED, true],
    ["the core's own 409", STILL_WORKING, true],
    ['nothing comes back', NOTHING, false],
    ["the core's own 503", CORE_503, false],
    ["a 502 that is somebody else's page", A_502_PAGE, false],
    ["the core's own 429", CORE_429, false],
    ["a 429 that is somebody else's page", { status: 429, body: '<html>Too many requests</html>', type: 'text/html' }, false],
    ['a 204', { status: 204, body: '', type: '' }, false],
    ['a 200 with a body that is not the meta the contract describes', core(200, { contract_version: '1.0.0' }), false],
    ...Object.entries(NOT_THE_CORE).map(([what, answer]): [string, Body, boolean] => [`meta answered by ${what}`, answer, false]),
  ];
  for (const [what, answer, reached] of table) {
    const w = wire(() => SAVED, answer);
    assert.equal(await w.core(), reached, what);
    assert.deepEqual(w.metas, [{ method: 'GET', url: 'https://core.invalid/v1/meta', heads: ['accept-language'] }], `${what}: one GET, no credential, no key`);
  }
  /* the same, as the answers reach `coreAnswered` */
  assert.equal(coreAnswered({ ok: true }), true);
  assert.equal(coreAnswered({ ok: false, status: 404, code: 'not_found' }), true);
  for (const [status, code] of [[0, 'network'], [200, ''], [403, ''], [400, ''], [401, ''], [500, 'internal'], [503, ''], [429, 'rate_limited'], [429, '']] as const) assert.equal(coreAnswered({ ok: false, status, code }), false, `${status} ${code}`);
  assert.ok(read('lib/queue.ts').includes("  const v = verdict({ status: r.status, code: r.code, at: 'save' });\n  return v !== 'later' && v !== 'not_core' && v !== 'not_reached';\n"), 'told with `verdict`, not in a second way');
});

test('the whole way to the core is closed (every save and GET /v1/meta are answered by something that is not the core; or meta by nothing, a 5xx or a 429): the whole queue stops at its first save, as before; nothing behind it is sent, no time is kept, nothing is ended however long it lasts, and two requests go out at a look however many saves wait; once the core answers, every save is saved, whole (extension#33)', async () => {
  const closed: [string, Body | typeof NOTHING][] = [
    ['meta is answered as the saves are', NOTHING],
    ['meta gets no answer', NOTHING],
    ["meta is answered by a 502 that is somebody else's page", A_502_PAGE],
    ["meta is answered by the core's own 503", CORE_503],
    ["meta is answered by a 429 that is somebody else's page", { status: 429, body: '<html>Too many requests</html>', type: 'text/html' }],
  ];
  for (const [how, metaAnswer] of closed) {
    for (const [kind, answer] of Object.entries(NOT_THE_CORE)) {
      for (const many of [1, 3, 40]) {
        const what = `${kind}; ${how}; ${many} waiting`;
        const queue = Array.from({ length: many }, (_, i) => save(i + 1));
        /* the second carries the text that was selected on its page */
        if (queue[1]) queue[1] = { ...queue[1], request: { ...queue[1].request, text: 'Some made-up words that were selected.', entry: 'toolbar' } };
        let open = false;
        const w = wire(
          () => (open ? SAVED : answer),
          () => (open ? META : how === 'meta is answered as the saves are' ? answer : metaAnswer),
        );
        const stopped = { remaining: [{ ...queue[0]!, reached: true as const }, ...queue.slice(1)], sent: 0, rejected: [], stopped: 'later' as const };
        let r = await flush(queue, w.send, () => T0, w.core);
        assert.deepEqual(r, stopped, `${what}: the first look`);
        /* six hours of looks, far more than ten minutes */
        let looks = 1;
        let clock = T0;
        for (clock = T0 + LOOK_MS; clock <= T0 + 36 * TEN_MINUTES; clock += 9 * LOOK_MS) {
          r = await flush(r.remaining, w.send, () => clock, w.core);
          looks++;
          assert.deepEqual(r, stopped, `${what}: ${clock - T0} ms later nothing is ended, nothing behind the first is sent, and no time is kept`);
        }
        assert.deepEqual([w.sent.length, w.metas.length], [looks, looks], `${what}: two requests a look, the first save and the question, whatever the queue's length`);
        assert.ok(w.sent.every((s) => s.key === queue[0]!.key && s.head === s.key), `${what}: only the first save is ever sent, under its key`);
        assert.ok(r.remaining.every((e) => !('notCoreSince' in e) && !('busy' in e)), `${what}: no save carries a time`);
        assert.equal(waitsForCore(r.remaining), true, `${what}: what the options page says is what it said before`);

        /* the way is open again: all of them are saved at the next look, oldest first, each as it was queued */
        open = true;
        const before = w.sent.length;
        r = await flush(r.remaining, w.send, () => clock, w.core);
        assert.deepEqual(r, { remaining: [], sent: many, rejected: [], stopped: 'empty' }, `${what}: all saved`);
        assert.deepEqual(w.sent.slice(before).map((s) => [s.key, s.head, JSON.parse(s.body)]), queue.map((e) => [e.key, e.key, e.request]), `${what}: each under its own key, with its whole request, the selected text too`);
        assert.equal(w.metas.length, looks, `${what}: and the core is not asked when no save is answered in its place`);
      }
    }
  }
});

test('the answer that starts the ten minutes and the answer that ends the save each count only at a look at which the core answered GET /v1/meta itself; in between only the clock counts (extension#33)', async () => {
  for (const [what, closed] of [
    ['meta answered by the page', PAGE_403],
    ['meta without an answer', NOTHING],
    ["meta answered by the core's 503", CORE_503],
  ] as const) {
    const [stuck, behind] = [save(1), save(2)];
    let open = true;
    const w = wire(
      (entry) => (entry.key === stuck.key || !open ? PAGE_403 : SAVED),
      () => (open ? META : closed),
    );
    const look = (queue: PendingSave[], at: number, isOpen: boolean) => {
      open = isOpen;
      return flush(queue, w.send, () => at, w.core);
    };

    /* the start. Closed at the first looks: no time. Open at T0 + 5 minutes: the time is that look's */
    let r = await look([stuck, behind], T0, false);
    assert.deepEqual(r, { remaining: [{ ...stuck, reached: true }, behind], sent: 0, rejected: [], stopped: 'later' }, `${what}: closed, the look stops and keeps no time`);
    r = await look(r.remaining, T0 + LOOK_MS, false);
    const T1 = T0 + TEN_MINUTES / 2;
    r = await look(r.remaining, T1, true);
    assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T1 }], sent: 1, rejected: [], stopped: 'later' }, `${what}: open, the save is held up alone: passed over, and its time is this look's, not the first answer's`);
    r = await look(r.remaining, T0 + TEN_MINUTES, true);
    assert.deepEqual([r.remaining.length, r.rejected.length], [1, 0], `${what}: ten minutes after the first answer of all it is not ended: that one did not count`);

    /* the end. The ten minutes are over, and the way is closed at that look and for an hour after it: not ended */
    const late = save(3);
    let queue = [...r.remaining, late];
    for (const at of [T1 + TEN_MINUTES, T1 + TEN_MINUTES + LOOK_MS, T1 + 7 * TEN_MINUTES]) {
      r = await look(queue, at, false);
      assert.deepEqual(r, { remaining: [{ ...stuck, reached: true, notCoreSince: T1 }, late], sent: 0, rejected: [], stopped: 'later' }, `${what}: ${at - T1} ms after its time, closed: it waits on with its time, and the one behind it is not sent`);
      queue = r.remaining;
    }
    /* open again: the next answer of that kind ends it, and the one behind it goes out */
    r = await look(queue, T1 + 7 * TEN_MINUTES + LOOK_MS, true);
    assert.deepEqual(r, { remaining: [], sent: 1, rejected: [{ entry: { ...stuck, reached: true, notCoreSince: T1 }, notCore: true }], stopped: 'empty' }, `${what}: open again, ended by that answer; the clock ran on while the way was closed`);
    assert.ok(w.sent.every((s) => s.head === s.key), 'each under its own key, every time');
  }
});

test('the core is asked whether it can be reached once a look at the most, right after the first answer that is not the core\'s, and not at all at a look without one (extension#33)', async () => {
  const [a, b, c, d] = [save(1), save(2), save(3), save(4)];
  /* three of four are answered by a page, the core can be reached: one question, after the first of them */
  let w = wire((entry) => (entry.key === d.key ? SAVED : PAGE_403));
  let r = await flush([a, b, c, d], w.send, () => T0, w.core);
  assert.deepEqual(w.order, [a.key, 'meta', b.key, c.key, d.key]);
  assert.deepEqual(r.remaining.map((e) => [e.key, e.notCoreSince]), [[a.key, T0], [b.key, T0], [c.key, T0]]);
  /* the core cannot be reached: one question, and the look is over */
  w = wire(() => PAGE_403, PAGE_403);
  r = await flush([a, b, c, d], w.send, () => T0, w.core);
  assert.deepEqual(w.order, [a.key, 'meta']);
  /* a look without such an answer: saved, refused, 409, a 5xx, nothing, revoked */
  for (const answer of [SAVED, REFUSED, STILL_WORKING, CORE_503, NOTHING, REVOKED] as const) {
    w = wire(() => answer);
    await flush([a, b], w.send, () => T0, w.core);
    assert.deepEqual(w.metas, [], 'not asked');
  }
  /* a save that waits out a 409 is not sent, the next is answered by a page while the core cannot be reached: the
     look stops, the time the first may go again is still told */
  const waiting = save(5, { busy: { times: 1, until: T0 + 60_000 }, reached: true });
  w = wire(() => PAGE_403, NOTHING);
  r = await flush([waiting, a, b], w.send, () => T0, w.core);
  assert.deepEqual(r, { remaining: [waiting, { ...a, reached: true }, b], sent: 0, rejected: [], stopped: 'later', notBefore: T0 + 60_000 });
  /* a look that is handed no way to ask: nothing shows that the core can be reached */
  w = wire(() => PAGE_403);
  r = await flush([a, b], w.send, () => T0);
  assert.deepEqual([r, w.order], [{ remaining: [{ ...a, reached: true }, b], sent: 0, rejected: [], stopped: 'later' }, [a.key]]);
  /* and a question that fails is no answer of the core's */
  r = await flush([a, b], w.send, () => T0, async () => {
    throw new Error('made up');
  });
  assert.deepEqual(r.remaining, [{ ...a, reached: true }, b]);
});

test('nothing that came with somebody else\'s answer is carried on, and what is said at the end is this extension\'s own words for a reason, which were there before; no word is added in any language (extension#33)', () => {
  assert.deepEqual(onReplay({ status: 403, code: '', at: 'save' }, 'A sentence that is not the core\'s.'), { kind: 'not_core' });
  assert.deepEqual(onReplay({ status: 200, code: '', at: 'asset' }, 'A sentence that is not the core\'s.'), { kind: 'not_core' });
  const worker = read('background.ts');
  const ended = worker.slice(worker.indexOf('const ended = async (x: Ended, server: string)'), worker.indexOf('/** Sends what is waiting, silently.'));
  assert.ok(ended.includes("  return x.gaveUp ? gaveUp(undefined, x.entry) : tell(undefined, { type: 'failed', reason: x.notCore ? t('why_status') : x.reason }, server);\n"), 'said as a save the core refused is said, with the words of `why_status` for the reason');
  for (const lang of ['en', 'zh_CN']) {
    const words = JSON.parse(read(`_locales/${lang}/messages.json`)) as Record<string, { message: string }>;
    assert.ok(words.why_status?.message, `${lang}: the words are there`);
    assert.deepEqual(Object.keys(words).filter((name) => /not_?core/i.test(name)), ['queued_not_core'], `${lang}: no name was added for this ending (the one that is there is said at the press: extension#29)`);
  }
});

// extension#110: GET /v1/meta answered by the core shows that a GET gets through, not that a save does. A save whose
// ten minutes are over is ended only when a save has got the core's own answer since it was first held up; until
// then it waits on, is passed over and is sent at every look, as before.

test('a save that is held up alone is ended at ten minutes when another save got the core\'s own answer after it was first held up, at a look or at a press, saved or refused by the core; a save the core answered before that does not count (extension#110)', async () => {
  const [stuck, other] = [save(1), save(2)];
  /* at a look: the other save is in the queue at the second look, and the core itself answers it */
  for (const [how, answer] of Object.entries({ 'saved by the core': SAVED, 'refused by the core': REFUSED })) {
    const w = wire((entry) => (entry.key === other.key ? answer : PAGE_403));
    let r = await flush([stuck], w.send, () => T0, w.core, w.saves);
    const held = { ...stuck, reached: true as const, notCoreSince: T0 };
    assert.deepEqual([r.remaining, w.moments], [[held], []], `${how}: held up; no save has reached the core, so no moment is handed back`);
    r = await flush([...r.remaining, other], w.send, () => T0 + LOOK_MS, w.core, w.saves);
    assert.deepEqual(w.moments, [T0 + LOOK_MS], `${how}: the look at which the core answered a save hands back the moment, once: when that look was over`);
    assert.deepEqual([r.remaining, r.rejected.filter((x) => 'notCore' in x)], [[held], []], `${how}: the one held up waits on`);
    r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES - 1, w.core, w.saves);
    assert.deepEqual(r, { remaining: [held], sent: 0, rejected: [], stopped: 'later' }, `${how}: one millisecond before its ten minutes are over it waits`);
    r = await flush(r.remaining, w.send, () => T0 + TEN_MINUTES, w.core, w.saves);
    assert.deepEqual(r, { remaining: [], sent: 0, rejected: [{ entry: held, notCore: true }], stopped: 'empty' }, `${how}: ended at ten minutes, as one save that was not saved`);
    assert.deepEqual(w.moments, [T0 + LOOK_MS], `${how}: a look at which the core answered no save hands back nothing`);
    assert.deepEqual(w.keys().filter((k) => k === stuck.key).length, 4, `${how}: it was sent at every look`);
  }
  /* at a press: the worker keeps the moment itself (background.ts, `deliver`), and the look is handed it. The moment
     counts from the time the save was first held up on, that time included */
  const held = { ...stuck, reached: true as const, notCoreSince: T0 };
  for (const [last, ends] of [[T0 + TEN_MINUTES, true], [T0 + 1, true], [T0, true], [T0 - 1, false], [1, false]] as const) {
    const w = wire(() => PAGE_403);
    const r = await flush([held], w.send, () => T0 + TEN_MINUTES, w.core, { last });
    assert.deepEqual(r, ends ? { remaining: [], sent: 0, rejected: [{ entry: held, notCore: true }], stopped: 'empty' } : { remaining: [held], sent: 0, rejected: [], stopped: 'later' }, `a save reached the core at ${last - T0} ms from the first such answer`);
    assert.deepEqual([w.keys(), w.metas.length], [[stuck.key], 1], 'sent once at that look either way, and the core asked once whether it can be reached');
  }
});

test('the core answers GET /v1/meta and every save is answered by something that is not the core: no save is ended, at ten minutes or hours later, and none is told of; every save is still sent at every look, in its order, under its own key; when the way is open again they are all saved, as they were queued (extension#110)', async () => {
  const HOURS = 6 * 60 * 60 * 1000;
  /* what is kept as the moment a save last reached the core, when none has since these were held up */
  const NO_MOMENT_SINCE: Record<string, unknown> = {
    'nothing is kept': undefined,
    'a save reached the core before these were held up': T0 - 1,
    'what is kept is not a number': 'yesterday',
    'what is kept is not a time': Number.NaN,
    'what is kept has no end': Number.POSITIVE_INFINITY,
    'what is kept lies ahead of the clock': T0 + 2 * HOURS,
  };
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    for (const [kept, last] of Object.entries(NO_MOMENT_SINCE)) {
      const queue = [save(1, { request: { kind: 'link', url: 'https://example.com/made-up-1', title: 'A made-up page 1', text: 'Some made-up words that were selected.', entry: 'toolbar' } }), save(2), save(3)];
      let open = false;
      const w = wire(() => (open ? SAVED : answer));
      const moments: number[] = [];
      const saves = { last: last as number | undefined, reached: (at: number) => void moments.push(at) };
      const held = queue.map((e) => ({ ...e, reached: true as const, notCoreSince: T0 }));
      let r = await flush(queue, w.send, () => T0, w.core, saves);
      let looks = 1;
      for (const at of [T0 + LOOK_MS, T0 + TEN_MINUTES - 1, T0 + TEN_MINUTES, T0 + TEN_MINUTES + LOOK_MS, T0 + 2 * TEN_MINUTES, T0 + HOURS]) {
        r = await flush(r.remaining, w.send, () => at, w.core, saves);
        looks++;
        assert.deepEqual(r, { remaining: held, sent: 0, rejected: [], stopped: 'later' }, `${what}, ${kept}: ${at - T0} ms after the first such answer nothing is ended, and every save keeps its place and its time`);
      }
      assert.deepEqual(w.keys(), Array.from({ length: looks }, () => queue.map((e) => e.key)).flat(), `${what}, ${kept}: every save was sent at every look, in its order`);
      assert.deepEqual([w.metas.length, moments], [looks, []], `${what}, ${kept}: the core was asked once a look, and no look handed back a moment`);
      /* the way is open again: all of them are saved at the next look, as they were queued */
      open = true;
      r = await flush(r.remaining, w.send, () => T0 + HOURS + LOOK_MS, w.core, saves);
      assert.deepEqual(r, { remaining: [], sent: 3, rejected: [], stopped: 'empty' }, `${what}, ${kept}: all saved`);
      assert.deepEqual(w.sent.slice(-3).map((s) => [s.key, s.head, JSON.parse(s.body)]), queue.map((e) => [e.key, e.key, e.request]), `${what}, ${kept}: each under its own key, with all it was queued with, the selected text too`);
      assert.deepEqual(moments, [T0 + HOURS + LOOK_MS], `${what}, ${kept}: and that look hands back the moment`);
    }
  }
});

test('the first look at which the core itself answers a save ends, at that look, every save whose ten minutes are over and that is answered at it as before, whether the answered save stands before, between or behind them, and also when the look then stops; a save whose ten minutes are not over waits for its own (extension#110)', async () => {
  const [a, b, c] = [save(1), save(2), save(3)];
  const L = T0 + TEN_MINUTES + TEN_MINUTES / 2;
  /** Every save is answered by a page from T0 on, past ten minutes; then, at the look at `L`, `opens` says what
      comes back for each */
  const until = async (opens: (entry: PendingSave) => Body | typeof NOTHING, queue: PendingSave[] = [a, b, c]) => {
    let open = false;
    const w = wire((entry) => (open ? opens(entry) : PAGE_403));
    let r = await flush(queue, w.send, () => T0, w.core, w.saves);
    for (const at of [T0 + TEN_MINUTES, T0 + TEN_MINUTES + LOOK_MS]) {
      r = await flush(r.remaining, w.send, () => at, w.core, w.saves);
      assert.deepEqual([r.rejected, r.remaining.map((e) => [e.key, e.notCoreSince]), w.moments], [[], queue.map((e) => [e.key, T0]), []], 'ten minutes are over and no save has reached the core: none is ended');
    }
    open = true;
    return { w, r: await flush(r.remaining, w.send, () => L, w.core, w.saves) };
  };
  const ended = (e: PendingSave) => ({ entry: { ...e, reached: true, notCoreSince: T0 }, notCore: true });
  /* the save the core answers stands first, in the middle, last */
  for (const first of [a, b, c]) {
    const { w, r } = await until((entry) => (entry.key === first.key ? SAVED : PAGE_403));
    assert.deepEqual(r, { remaining: [], sent: 1, rejected: [a, b, c].filter((e) => e !== first).map(ended), stopped: 'empty' }, `${first.key} is saved: the two others are ended at that look, in their order`);
    assert.deepEqual(w.moments, [L], 'and the look hands back the moment');
  }
  /* the core refuses the one in the middle: the three endings are told in the order the saves were sent */
  let { w, r } = await until((entry) => (entry.key === b.key ? REFUSED : PAGE_403));
  assert.deepEqual(r, { remaining: [], sent: 0, rejected: [ended(a), { entry: { ...b, reached: true, notCoreSince: T0 }, reason: 'The text is too long.' }, ended(c)], stopped: 'empty' });
  assert.deepEqual(w.moments, [L]);
  /* the look stops at the third (nothing comes back) after the core saved the second: the first is ended */
  ({ w, r } = await until((entry) => (entry.key === a.key ? PAGE_403 : entry.key === b.key ? SAVED : NOTHING)));
  assert.deepEqual([r.sent, r.rejected, r.remaining.map((e) => e.key), r.stopped, w.moments], [1, [ended(a)], [c.key], 'later', [L]]);
  /* the look stops at the second before the core answered any save: nothing is ended, and the first keeps its time */
  ({ w, r } = await until((entry) => (entry.key === a.key ? PAGE_403 : NOTHING)));
  assert.deepEqual([r.sent, r.rejected, r.remaining.map((e) => [e.key, e.notCoreSince]), r.stopped, w.moments], [0, [], [[a.key, T0], [b.key, T0], [c.key, T0]], 'later', []]);
  /* one that was first held up a minute before that look is not ended at it: it waits for its own ten minutes, and
     is ended then, the core having answered a save since it was held up */
  const late = save(4);
  const held = { ...late, reached: true as const, notCoreSince: L - 60_000 };
  w = wire((entry) => (entry.key === c.key ? SAVED : PAGE_403));
  r = await flush([a], w.send, () => T0, w.core, w.saves);
  r = await flush([...r.remaining, late], w.send, () => L - 60_000, w.core, w.saves);
  assert.deepEqual([r.rejected, r.remaining.map((e) => [e.key, e.notCoreSince]), w.moments], [[], [[a.key, T0], [late.key, L - 60_000]], []]);
  r = await flush([...r.remaining, c], w.send, () => L, w.core, w.saves);
  assert.deepEqual([r, w.moments], [{ remaining: [held], sent: 1, rejected: [ended(a)], stopped: 'later' }, [L]]);
  r = await flush(r.remaining, w.send, () => L - 60_000 + TEN_MINUTES - 1, w.core, w.saves);
  assert.deepEqual([r.rejected, r.remaining], [[], [held]], 'not before its own ten minutes are over');
  r = await flush(r.remaining, w.send, () => L - 60_000 + TEN_MINUTES, w.core, w.saves);
  assert.deepEqual([r.rejected, r.remaining, w.moments], [[{ entry: held, notCore: true }], [], [L]]);
});

test('what counts as a save that reached the core is the core\'s own answer to it, saved or refused, its own 409 and its own 401 too; no answer, a 5xx, a 429 and somebody else\'s answer do not count; the worker keeps the moment at a press and at a look, in memory and not among what it writes to disk (extension#110)', async () => {
  /* read here and not at the top, so that this case alone says so where the two are not there */
  const { fromCore, coreAnsweredSave } = await import('../../src/lib/queue.ts');
  const outcomes: [SendOutcome, boolean][] = [
    [{ kind: 'done' }, true],
    [{ kind: 'rejected', reason: 'The text is too long.' }, true],
    [{ kind: 'busy' }, true],
    [{ kind: 'unauthorized' }, true],
    [{ kind: 'later' }, false],
    [{ kind: 'later', reached: true }, false],
    [{ kind: 'not_core' }, false],
  ];
  for (const [out, counts] of outcomes) assert.equal(fromCore(out), counts, JSON.stringify(out));
  const refused = (status: number, code = '', at: 'asset' | 'save' = 'save'): Answer => ({ kind: 'refused', status, code, at, reason: 'A made-up sentence.' });
  const pressed: [Answer, boolean][] = [
    [{ kind: 'answered', result: { status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' } }, true],
    [{ kind: 'answered', result: { status: 'duplicate', item_id: 'itm_made_up', message_key: 'duplicate', message: 'Already saved.' } }, true],
    [refused(422, 'too_long'), true],
    [refused(413, 'too_large', 'asset'), true],
    [refused(409, 'conflict'), true],
    [refused(401, 'unauthorized'), true],
    [refused(0), false],
    [refused(503, 'unavailable'), false],
    [refused(502), false],
    [refused(429, 'rate_limited'), false],
    [refused(403), false],
    [refused(401), false],
    [refused(200), false],
  ];
  for (const [answer, counts] of pressed) assert.equal(coreAnsweredSave(answer), counts, JSON.stringify(answer));
  /* a look: the core's own 409 and its own 401 to a queued save hand back the moment like a saved one */
  for (const answer of [STILL_WORKING, REVOKED]) {
    const w = wire(() => answer);
    await flush([save(1)], w.send, () => T0, w.core, w.saves);
    assert.deepEqual(w.moments, [T0], String(answer.status));
  }
  for (const answer of [NOTHING, CORE_503, CORE_429, A_502_PAGE, PAGE_403] as const) {
    const w = wire(() => answer);
    await flush([save(1), save(2)], w.send, () => T0, w.core, w.saves);
    assert.deepEqual(w.moments, [], answer === NOTHING ? 'nothing' : String(answer.status));
  }
  /* the worker: the moment is read for the look where the queue is read for it, kept before what is left of the
     queue is written, and kept at a press the core answered */
  const worker = read('background.ts');
  const look = worker.slice(worker.indexOf('async function flushQueue('), worker.indexOf('async function notConnected('));
  const lines = ['  let coreSaveAt: number | undefined;\n', '  const report = await withQueue(async (queue) => {\n', ', { last: await lastCoreSave(), reached: (at) => (coreSaveAt = at) });\n', '    if (coreSaveAt !== undefined) await coreSavedAt(coreSaveAt);\n', '    return { queue: r.remaining, value: r };\n'];
  for (const line of lines) assert.ok(look.includes(line), line);
  assert.deepEqual(lines.map((line) => look.indexOf(line)), lines.map((line) => look.indexOf(line)).sort((x, y) => x - y), 'in this order');
  assert.ok(worker.includes('  if (coreAnsweredSave(sent)) await coreSavedAt(Date.now());\n'), 'the press');
  /* kept in memory for as long as the browser runs, as what waits for an answer is; nothing is added to what is
     written to disk, and no page of the extension reads it */
  assert.ok(worker.includes("  chrome.storage.session.get('lastCoreSaveAt').then(\n"), 'read from what is kept in memory');
  assert.ok(worker.includes('const coreSavedAt = (at: number): Promise<void> => chrome.storage.session.set({ lastCoreSaveAt: at }).catch(() => {});\n'), 'and kept there');
  assert.equal(worker.split('lastCoreSaveAt').length - 1, 4, 'named in those two and nowhere else in the worker');
  for (const file of ['lib/store.ts', 'options.ts', 'page.ts']) assert.ok(!read(file).includes('lastCoreSaveAt'), `${file} does not name it`);
});
