import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as api from '../../src/lib/api.ts';
import { BUSY_GIVE_UP_AT, BUSY_WAIT_MS, onDirect, onReplay, verdict, type Refusal } from '../../src/lib/queue.ts';
import type { PendingSave } from '../../src/lib/types.ts';

// extension#13, extension#14: what a save does with an answer that is not "saved".
// The answers are made as they arrive: a status and a body, through the client's own request code (the network is
// replaced by one answer), so that "is this the core's answer" is decided here the way it is in the browser.
const conn: api.Conn = { server: 'https://core.invalid', lang: 'en', credential: 'made-up-credential' };
const CORE = (code: string, message = `the core says ${code}`) => ({ body: JSON.stringify({ error: { code, message } }), type: 'application/json; charset=utf-8' });
const HTML = { body: '<html><body><h1>502 Bad Gateway</h1></body></html>', type: 'text/html' };
const EMPTY = { body: '', type: 'text/plain' };
const OTHER_JSON = { body: JSON.stringify({ message: 'no Route matched with those values' }), type: 'application/json' };
/** the save as it is when it is pressed */
const pressed: PendingSave = { key: 'key-000001', request: { kind: 'link', url: 'https://example.com/a' }, at: 0 };
const NOW = 5_000_000;

/** The save's request, answered once with this status and body instead of by a network. */
async function saveAnswered(status: number, answer: { body: string; type: string } | 'nothing'): Promise<Refusal & { message: string }> {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => {
    if (answer === 'nothing') throw new TypeError('fetch failed');
    return new Response(answer.body || null, { status, headers: { 'Content-Type': answer.type } });
  }) as typeof fetch;
  try {
    const r = await api.saveItem(conn, { kind: 'link', url: 'https://example.com/a' }, 'key-000001');
    assert.equal(r.ok, false);
    if (r.ok) throw new Error('unreachable');
    return { status: r.status, code: r.code, at: 'save', message: r.message };
  } finally {
    globalThis.fetch = real;
  }
}

test('the core refuses a save for good (a 4xx with its error.code): a queued save is dropped with the core\'s reason; one just pressed is said to be not saved (extension#13)', async () => {
  for (const [status, code] of [[400, 'bad_request'], [403, 'forbidden'], [404, 'not_found'], [413, 'too_large'], [415, 'unsupported_type'], [422, 'bad_request']] as const) {
    const r = await saveAnswered(status, CORE(code));
    assert.equal(r.code, code);
    assert.equal(verdict(r), 'rejected', `${status} ${code}`);
    assert.deepEqual(onReplay(r, r.message), { kind: 'rejected', reason: `the core says ${code}` }, `${status} ${code}`);
    assert.deepEqual(onDirect(pressed, r, NOW), { then: 'fail' }, `${status} ${code}`);
  }
});

test('5xx and 429, the core\'s or a gateway\'s: a queued save is kept; one just pressed goes into the queue instead of being a failure (extension#13)', async () => {
  const answers = [
    [502, HTML], [502, EMPTY], [503, HTML], [504, EMPTY], [500, CORE('server_error')], [503, CORE('unavailable')], [500, OTHER_JSON],
    [429, CORE('rate_limited')], [429, HTML], [429, EMPTY],
  ] as const;
  for (const [status, answer] of answers) {
    const r = await saveAnswered(status, answer);
    const what = `${status} ${answer.type} ${answer.body.slice(0, 20)}`;
    assert.equal(verdict(r), 'later', what);
    assert.deepEqual(onReplay(r, r.message), { kind: 'later', reached: true }, what);
    // queued as it was pressed, and marked: something answered, so it does not wait for the network
    assert.deepEqual(onDirect(pressed, r, NOW), { then: 'queue', entry: { ...pressed, reached: true } }, what);
  }
});

test('nothing came back (offline, a timeout): kept, and one just pressed is queued, as before', async () => {
  const r = await saveAnswered(0, 'nothing');
  assert.deepEqual([r.status, r.code], [0, 'network']);
  assert.equal(verdict(r), 'later');
  assert.deepEqual(onReplay(r, ''), { kind: 'later' });
  assert.deepEqual(onDirect(pressed, r, NOW), { then: 'queue', entry: pressed }, 'not marked: this one waits for the network');
});

test('a 4xx that is not the core\'s (no error.code: a gateway\'s page, an empty body, somebody else\'s JSON) does not remove a queued save by itself; it is kept and sent again later (extension#13), in its place, and the ones behind it are not held up by it (extension#33)', async () => {
  for (const status of [400, 401, 403, 404, 405, 409, 410, 413, 418]) {
    for (const answer of [HTML, EMPTY, OTHER_JSON]) {
      const r = await saveAnswered(status, answer);
      const what = `${status} ${answer.type} ${answer.body.slice(0, 20)}`;
      assert.equal(r.code, '', what);
      assert.equal(verdict(r), 'not_core', what);
      assert.deepEqual(onReplay(r, r.message), { kind: 'not_core' }, what);
      // one just pressed is not hidden in the queue: the ticket queues it for 5xx and 429 only
      assert.deepEqual(onDirect(pressed, r, NOW), { then: 'fail' }, what);
    }
  }
});

test('only the core\'s own 401 means this device was revoked; a gateway\'s 401 does not (extension#13)', async () => {
  const core = await saveAnswered(401, CORE('unauthorized'));
  assert.equal(verdict(core), 'unauthorized');
  assert.deepEqual(onReplay(core, core.message), { kind: 'unauthorized' });
  assert.deepEqual(onDirect(pressed, core, NOW), { then: 'unauthorized' });
  const gateway = await saveAnswered(401, HTML);
  assert.deepEqual(onReplay(gateway, gateway.message), { kind: 'not_core' });
});

test('409 to the save itself is the exception to "a 4xx with error.code is dropped": the core is still working on the key, so the save is kept (extension#14)', async () => {
  // the sentence follows Accept-Language: the status decides, not the words
  for (const message of ['同一个 Idempotency-Key 的请求还在处理中。', 'A request with the same Idempotency-Key is still in progress.']) {
    const r = await saveAnswered(409, CORE('conflict', message));
    assert.equal(verdict(r), 'busy');
    assert.deepEqual(onReplay(r, r.message), { kind: 'busy' }, 'kept; the sentence that came with the 409 is not carried on, so nothing can show it');
    // one just pressed: queued with the same key and body, not to be sent before two minutes are over
    assert.deepEqual(onDirect(pressed, r, NOW), { then: 'queue', entry: { ...pressed, busy: { times: 1, until: NOW + BUSY_WAIT_MS }, reached: true } });
    // (a save cannot be pressed six times with one key, but the rule is one: the sixth 409 in a row is the end)
    assert.deepEqual(onDirect({ ...pressed, busy: { times: BUSY_GIVE_UP_AT - 1, until: 0 } }, r, NOW), { then: 'gave_up' });
  }
  // a 409 of one of the picture's requests is not that: it stays what a 4xx with error.code is
  assert.equal(verdict({ status: 409, code: 'conflict', at: 'asset' }), 'rejected');
});
