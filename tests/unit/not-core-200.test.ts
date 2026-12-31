import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import { SAVE_MESSAGES } from '../../src/generated/contract.ts';
import * as api from '../../src/lib/api.ts';
import { sentence } from '../../src/lib/messages.ts';
import { flush, onDirect, onReplay, verdict, waitsForCore, type Refusal } from '../../src/lib/queue.ts';
import type { PendingSave } from '../../src/lib/types.ts';

// extension#29: a 2xx that is not the core's answer is not "the core answered".
// Such a 2xx comes from whatever answers in the core's place: a page or a JSON of its own, with a 200.
// What tells the core's answer apart is the contract (contract/openapi.yaml), and nothing else: the fields it marks
// `required` in the success of each operation, the values it lists, and 204 where a success has no body. The cases
// below read those lists from the contract itself, so the code and the contract cannot part without a red.
// The answers are made as they arrive: a status and a body, through the client's own request code (the network is
// replaced by one answer), as in answers.test.ts. Everything here is made up.
const conn: api.Conn = { server: 'https://core.invalid', lang: 'en', credential: 'made-up-credential' };
const NOT_THE_CORE = {
  'a page of its own (HTML)': { body: '<html><body><h1>One moment</h1><p>A page that is nobody\'s answer to the request.</p></body></html>', type: 'text/html' },
  'an empty body': { body: '', type: 'text/plain' },
  'an empty JSON object': { body: '{}', type: 'application/json' },
  "somebody else's JSON": { body: JSON.stringify({ ok: true, portal: 'made-up' }), type: 'application/json' },
  'a JSON list': { body: '[]', type: 'application/json' },
} as const;

type Answer = { status?: number; body: string; type: string };
/** One request of the client, answered once with this status (200 when none is given) and body instead of by a network. */
async function answered<T>(answer: Answer, request: () => Promise<T>): Promise<T> {
  const real = globalThis.fetch;
  const status = answer.status ?? 200;
  globalThis.fetch = (async () => new Response(status === 204 || !answer.body ? null : answer.body, { status, headers: { 'Content-Type': answer.type } })) as typeof fetch;
  try {
    return await request();
  } finally {
    globalThis.fetch = real;
  }
}
const json = (body: unknown, status = 200): Answer => ({ status, body: JSON.stringify(body), type: 'application/json; charset=utf-8' });
const save = () => api.saveItem(conn, { kind: 'link', url: 'https://example.com/a' }, 'key-000001');

/* ---------------------------------------------------------------- the contract, read here */

type Schema = { $ref?: string; required?: string[]; properties?: Record<string, { enum?: string[]; description?: string }> };
const contract = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8')) as {
  paths: Record<string, Record<string, { description?: string; responses: Record<string, { content?: Record<string, { schema: Schema }> }> }>>;
  components: { schemas: Record<string, Schema> };
};
/** The schema of a success of one operation, as the contract gives it; null when that success has no body. */
function success(path: string, method: string, status: string): Schema | null {
  const response = contract.paths[path]?.[method]?.responses[status];
  assert.ok(response, `the contract lists ${status} for ${method.toUpperCase()} ${path}`);
  const schema = response.content?.['application/json']?.schema;
  if (!schema) return null;
  return schema.$ref ? contract.components.schemas[schema.$ref.split('/').pop()!]! : schema;
}

const DEVICE = { id: 'dev_made_up', name: 'Made-up browser', category: 'client', created_at: '2026-01-01T00:00:00Z' };
const USER = { id: 'user_made_up', timezone: 'Australia/Melbourne' };
/* Each operation whose success carries a body: where the contract says what it looks like, an answer made after it,
   the client's request, and the field whose listed values the client acts on. */
const WITH_A_BODY = [
  { name: 'GET /v1/meta', at: ['/v1/meta', 'get', ['200']], body: { contract_version: '1.0.0', limits: {}, shared_rules: {} }, is: api.isMeta, request: () => api.getMeta(conn) },
  {
    name: 'POST /v1/device-codes',
    at: ['/v1/device-codes', 'post', ['201']],
    body: { code: 'K7M-2QX', poll_secret: 'made-up-poll-secret', expires_at: '2026-01-01T00:10:00Z', approve_url: 'https://core.invalid/connect?code=K7M-2QX' },
    is: api.isDeviceCode,
    request: () => api.createDeviceCode(conn, 'Made-up browser'),
  },
  { name: 'GET /v1/device-codes/{code}', at: ['/v1/device-codes/{code}', 'get', ['200']], body: { status: 'pending' }, is: api.isPoll, request: () => api.pollDeviceCode(conn, 'K7M-2QX', 'made-up-poll-secret'), listed: 'status' },
  { name: 'GET /v1/devices/me', at: ['/v1/devices/me', 'get', ['200']], body: { device: DEVICE, user: USER }, is: api.isThisDevice, request: () => api.getThisDevice(conn) },
  {
    name: 'POST /v1/items',
    at: ['/v1/items', 'post', ['200', '201']],
    body: { status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' },
    is: api.isSaveResult,
    request: save,
    listed: 'status',
  },
  { name: 'POST /v1/assets', at: ['/v1/assets', 'post', ['200']], body: { asset_id: 'asset_made_up', status: 'stored' }, is: api.isUploadTicket, request: () => api.requestUpload(conn, 'a'.repeat(64), 10, 'image/webp'), listed: 'status' },
] as const;
/* Each operation whose success is 204 and has no body. */
const WITHOUT_A_BODY = [
  { name: 'DELETE /v1/devices/me', at: ['/v1/devices/me', 'delete'], request: () => api.revokeThisDevice(conn) },
  { name: 'POST /v1/assets/{id}/complete', at: ['/v1/assets/{id}/complete', 'post'], request: () => api.completeUpload(conn, 'asset_made_up') },
] as const;

/* ---------------------------------------------------------------- the save: what was red in the reproduction */

test("control: a 200 with the core's own answer is taken as answered, and the sentence is the core's", async () => {
  const core = { status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' };
  const r = await answered(json(core), save);
  assert.equal(r.ok, true);
  assert.ok(r.ok && api.isSaveResult(r.data, r.status));
  assert.equal(r.ok && sentence({ type: 'answered', result: r.data }, 'en', undefined, SAVE_MESSAGES), 'Saved.');
  // and the other success the contract lists for a save: 201, and `duplicate`
  const again = await answered(json({ status: 'duplicate', item_id: 'itm_made_up', message_key: 'duplicate', message: 'Already saved. Nothing was added.' }, 201), save);
  assert.ok(again.ok && again.data.status === 'duplicate');
});

for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
  test(`a 200 with ${what} is not taken as the core's answer to a save: it is handed on as an answer that is not the core's (extension#29)`, async () => {
    const r = await answered(answer, save);
    // what the reproduction asked for, by the same rule the code goes by: the contract's SaveResult
    assert.ok(!r.ok || api.isSaveResult(r.data, r.status), `taken as answered although it is not a SaveResult: ${JSON.stringify(r)}`);
    // and exactly what is handed on: no success, the status it came with, no code of the core's, no sentence
    assert.deepEqual(r, { ok: false, status: 200, code: '', message: '' });
  });
}

/* ---------------------------------------------------------------- every operation, held to the contract */

for (const op of WITH_A_BODY) {
  test(`${op.name}: a 2xx is the core's only with every field the contract marks required, of its type; nothing else passes (extension#29)`, async () => {
    const [path, method, statuses] = op.at;
    const is = op.is as (body: unknown, status: number) => boolean;
    for (const status of statuses) {
      const schema = success(path, method, status);
      assert.ok(schema?.required?.length, `${op.name} ${status}: the contract marks fields required`);
      // the answer made after the contract is taken, through the request code and by the rule alone
      const r = await answered(json(op.body, Number(status)), op.request as () => Promise<api.ApiResult<unknown>>);
      assert.deepEqual(r, { ok: true, status: Number(status), data: op.body });
      // every required field of the contract is in the made answer, and without any one of them it is not the core's
      for (const field of schema.required) {
        assert.ok(field in op.body, `${op.name}: the made answer has the contract's required field ${field}`);
        const { [field]: _, ...without } = op.body as Record<string, unknown>;
        assert.equal(is(without, Number(status)), false, `${op.name}: passes without ${field}`);
        assert.equal(is({ ...op.body, [field]: 7 }, Number(status)), false, `${op.name}: passes with ${field} of another type`);
        const lacking = await answered(json(without, Number(status)), op.request as () => Promise<api.ApiResult<unknown>>);
        assert.deepEqual(lacking, { ok: false, status: Number(status), code: '', message: '' });
      }
      // where the client acts on a field whose values the contract lists: each listed value passes, another does not
      if ('listed' in op) {
        const values = schema.properties?.[op.listed]?.enum;
        assert.ok(values?.length, `${op.name}: the contract lists the values of ${op.listed}`);
        for (const value of values) assert.equal(is({ ...op.body, [op.listed]: value }, Number(status)), true, `${op.name}: ${op.listed} ${value}`);
        assert.equal(is({ ...op.body, [op.listed]: 'made-up-value' }, Number(status)), false);
      }
    }
    // what somebody else answers with a 200 is never this operation's success
    for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
      assert.deepEqual(await answered(answer, op.request as () => Promise<api.ApiResult<unknown>>), { ok: false, status: 200, code: '', message: '' }, `${op.name}: ${what}`);
    }
    assert.equal(is(null, 200), false);
    assert.equal(is('saved', 200), false);
  });
}

test('the approval that carries the credential: `grant` is held to the contract too, and an answer without it is still the core\'s (extension#29)', async () => {
  const grant = success('/v1/device-codes/{code}', 'get', '200')?.properties?.grant as Schema | undefined;
  assert.equal(grant?.$ref, '#/components/schemas/DeviceGrant');
  const required = contract.components.schemas.DeviceGrant?.required ?? [];
  assert.deepEqual([...required].sort(), ['credential', 'device', 'user']);
  const whole = { credential: 'made-up-credential', device: DEVICE, user: USER };
  assert.equal(api.isPoll({ status: 'approved', grant: whole }, 200), true);
  for (const field of required) {
    const { [field]: _, ...without } = whole as Record<string, unknown>;
    assert.equal(api.isPoll({ status: 'approved', grant: without }, 200), false, `passes with a grant without ${field}`);
  }
  assert.equal(api.isPoll({ status: 'approved', grant: 'made-up' }, 200), false);
  // what this client uses of a device, wherever one is answered
  for (const field of ['id', 'name']) {
    assert.ok(contract.components.schemas.Device?.required?.includes(field));
    const { [field]: _, ...device } = DEVICE as Record<string, unknown>;
    assert.equal(api.isPoll({ status: 'approved', grant: { ...whole, device } }, 200), false);
    assert.equal(api.isThisDevice({ device, user: USER }, 200), false);
  }
  assert.equal(api.isPoll({ status: 'approved' }, 200), true); // `grant` is not required: the poll after the first is 410, not this
});

for (const op of WITHOUT_A_BODY) {
  test(`${op.name}: the contract's success is 204 without a body, and only a 204 is taken as it (extension#29)`, async () => {
    const [path, method] = op.at;
    const listed = Object.keys(contract.paths[path]![method]!.responses).filter((s) => s.startsWith('2'));
    assert.deepEqual(listed, ['204'], 'the one success the contract lists');
    assert.equal(success(path, method, '204'), null, 'and it has no body');
    assert.deepEqual(await answered({ status: 204, body: '', type: 'text/plain' }, op.request), { ok: true, status: 204, data: null });
    for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
      assert.deepEqual(await answered(answer, op.request), { ok: false, status: 200, code: '', message: '' }, `${op.name}: a 200 with ${what}`);
    }
    // a 2xx with a body that would pass elsewhere is still not this operation's success
    assert.equal(api.isNoContent({ status: 'saved', message_key: 'saved', message: 'Saved.' }, 200), false);
    assert.equal(api.isNoContent(null, 201), false);
  });
}

test('PUT to the upload address: the contract says that an upload that went through is answered 204 with no body, and only a 204 is taken as it; any other 2xx is not the core\'s answer (extension#36, spec#76)', async () => {
  // the contract has no operation for the upload address: what it says about the PUT is in the description of the
  // operation that gives the address, and of `upload_url` in its answer
  assert.deepEqual(Object.keys(contract.paths).filter((p) => /upload/i.test(p)), []);
  const oneLine = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ');
  assert.ok(
    oneLine(contract.paths['/v1/assets']!.post!.description).includes('a client takes 204 alone as an upload that went through, and takes any other 2xx as an answer this service did not give'),
    'the contract says what a client goes by',
  );
  assert.ok(oneLine(success('/v1/assets', 'post', '200')?.properties?.upload_url?.description).includes('A PUT that went through is answered 204 with no body.'), 'and what the address answers with');
  const put = () => api.uploadBytes(conn, 'https://core.invalid/made-up-upload-address?sig=made-up', new Blob(['made-up bytes']), 'image/webp');
  assert.deepEqual(await answered({ status: 204, body: '', type: 'text/plain' }, put), { ok: true, status: 204, data: null });
  // any other 2xx is handed on as an answer that is not the core's: with a body of its own, or with none
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    assert.deepEqual(await answered(answer, put), { ok: false, status: 200, code: '', message: '' }, `a 200 with ${what}`);
  }
  for (const status of [201, 202, 206]) {
    assert.deepEqual(await answered({ status, body: '', type: 'text/plain' }, put), { ok: false, status, code: '', message: '' }, `a ${status} without a body`);
  }
  // and the save it belongs to then waits, as after any other 2xx that is not the core's (the upload steps are `asset`)
  assert.equal(verdict({ status: 200, code: '', at: 'asset' }), 'not_reached');
  // an answer that is no 2xx ends the step as before
  assert.deepEqual(await answered({ status: 403, body: '<html>Forbidden</html>', type: 'text/html' }, put), { ok: false, status: 403, code: '', message: '' });
});

/* ---------------------------------------------------------------- what a save does with such an answer */

const pressed: PendingSave = { key: 'key-000001', request: { kind: 'link', url: 'https://example.com/a' }, at: 0 };
const NOW = 5_000_000;

test('a 2xx that is not the core\'s, to a save just pressed: it waits in the queue, is never said to be saved, and is not dropped (extension#29)', async () => {
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    const r = await answered(answer, save);
    assert.equal(r.ok, false);
    if (r.ok) return;
    for (const at of ['save', 'asset'] as const) {
      const refusal: Refusal = { status: r.status, code: r.code, at };
      assert.equal(verdict(refusal), 'not_reached', what);
      assert.deepEqual(onDirect(pressed, refusal, NOW), { then: 'queue', entry: { ...pressed, reached: true }, notCore: true }, what);
    }
  }
  // any 2xx without the core's code, and only a 2xx: a 4xx without it stays what it was (extension#13)
  for (const status of [200, 201, 202, 204, 299]) assert.equal(verdict({ status, code: '', at: 'save' }), 'not_reached');
  for (const status of [300, 304, 400, 403, 404]) assert.equal(verdict({ status, code: '', at: 'save' }), 'not_core');
  assert.deepEqual(onDirect(pressed, { status: 403, code: '', at: 'save' }, NOW), { then: 'fail' });
  // the other ways into the queue do not carry the mark of this one
  assert.deepEqual(onDirect(pressed, { status: 0, code: 'network', at: 'save' }, NOW), { then: 'queue', entry: pressed });
  assert.deepEqual(onDirect(pressed, { status: 502, code: '', at: 'save' }, NOW), { then: 'queue', entry: { ...pressed, reached: true } });
});

/* extension#109. `flush` is handed no way to ask whether the core can be reached here (no `coreReached`), so
   nothing shows that it can: the whole queue stops at the first save, as it did before extension#33, and that is
   what this case holds. With the core's own answer to that question the save is passed over and the one behind it
   is sent (tests/unit/passed-over.test.ts). */
test('a 2xx that is not the core\'s, to a queued save that is sent again at a look that is given no way to ask whether the core can be reached: it stays in the queue, the ones behind it too, and nothing is reported (extension#29)', async () => {
  const behind: PendingSave = { key: 'key-000002', request: { kind: 'link', url: 'https://example.com/b' }, at: 1 };
  for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
    const sent: string[] = [];
    const report = await flush(
      [pressed, behind],
      async (entry) => {
        sent.push(entry.key);
        const r = await answered(answer, () => api.saveItem(conn, entry.request, entry.key));
        return r.ok ? { kind: 'done' } : onReplay({ status: r.status, code: r.code, at: 'save' }, r.message);
      },
      () => NOW,
    );
    assert.deepEqual(sent, ['key-000001'], `${what}: the one behind is not sent past it`);
    assert.deepEqual(report, { remaining: [{ ...pressed, reached: true }, behind], sent: 0, rejected: [], stopped: 'later' }, what);
    // the options page then says "N queued, to be saved automatically", not "once you are online and connected"
    assert.equal(waitsForCore(report.remaining), true);
  }
  // and once the core itself answers, it goes out and leaves the queue
  const after = await flush(
    [{ ...pressed, reached: true }, behind],
    async (entry) => {
      const r = await answered(json({ status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' }, 201), () => api.saveItem(conn, entry.request, entry.key));
      return r.ok ? { kind: 'done' } : onReplay({ status: r.status, code: r.code, at: 'save' }, r.message);
    },
    () => NOW,
  );
  assert.deepEqual(after, { remaining: [], sent: 2, rejected: [], stopped: 'empty' });
});
