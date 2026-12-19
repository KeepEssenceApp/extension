import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SAVE_MESSAGES } from '../../src/generated/contract.ts';
import * as api from '../../src/lib/api.ts';
import { sentence, toneOf } from '../../src/lib/messages.ts';
import type { SaveResult } from '../../src/lib/types.ts';

// extension#29, a reproduction only: nothing in src/ is changed, and these cases are RED on purpose. They say what
// should hold and does not yet: a 200 that is not the core's answer must not count as "the core answered".
// A 200 like that is what a Wi-Fi that wants a login first gives back (its own page instead of the request's answer),
// or a gateway that answers 200 with its own page or its own JSON.
// The answers are made as they arrive: a status and a body, through the client's own request code (the network is
// replaced by one answer), as in answers.test.ts. Everything here is made up.
const conn: api.Conn = { server: 'https://core.invalid', lang: 'en', credential: 'made-up-credential' };
const NOT_THE_CORE = {
  'the login page of a network (HTML)': { body: '<html><body><form action="/login">Sign in to use this network</form></body></html>', type: 'text/html' },
  'an empty body': { body: '', type: 'text/plain' },
  'an empty JSON object': { body: '{}', type: 'application/json' },
  "somebody else's JSON": { body: JSON.stringify({ ok: true, portal: 'made-up' }), type: 'application/json' },
  'a JSON list': { body: '[]', type: 'application/json' },
} as const;

/** What the core answers to a save (the contract's SaveResult): a status of its two, and its sentence. */
const isSaveResult = (data: unknown): data is SaveResult =>
  typeof data === 'object' && data !== null && ['saved', 'duplicate'].includes((data as SaveResult).status) && typeof (data as SaveResult).message === 'string';

/** The save's request, answered once with a 200 and this body instead of by a network. */
async function saveAnswered200(answer: { body: string; type: string }) {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(answer.body || null, { status: 200, headers: { 'Content-Type': answer.type } })) as typeof fetch;
  try {
    return await api.saveItem(conn, { kind: 'link', url: 'https://example.com/a' }, 'key-000001');
  } finally {
    globalThis.fetch = real;
  }
}

test('control: a 200 with the core\'s own answer is taken as answered, and the sentence is the core\'s', async () => {
  const core = { status: 'saved', item_id: 'itm_made_up', message_key: 'saved', message: 'Saved.' };
  const r = await saveAnswered200({ body: JSON.stringify(core), type: 'application/json' });
  assert.equal(r.ok, true);
  assert.ok(r.ok && isSaveResult(r.data));
  assert.equal(r.ok && sentence({ type: 'answered', result: r.data }, 'en', undefined, SAVE_MESSAGES), 'Saved.');
});

for (const [what, answer] of Object.entries(NOT_THE_CORE)) {
  test(`REPRODUCTION (extension#29), expected RED: a 200 with ${what} is not taken as the core's answer to a save`, async () => {
    const r = await saveAnswered200(answer);
    // what the request code hands on, printed so that the red says what happened
    const handedOn = r.ok ? `ok: true, data: ${JSON.stringify(r.data)}` : `ok: false, status ${r.status}, code ${JSON.stringify(r.code)}`;
    let said: string;
    try {
      said = r.ok ? `says ${JSON.stringify(sentence({ type: 'answered', result: r.data }, 'en', undefined, SAVE_MESSAGES))} (tone ${toneOf({ type: 'answered', result: r.data })})` : 'says nothing about "saved"';
    } catch (e) {
      said = `throws before any sentence: ${(e as Error).message}`;
    }
    assert.ok(!r.ok || isSaveResult(r.data), `taken as answered although it is not a SaveResult → ${handedOn}; the sentence code then ${said}`);
  });
}
