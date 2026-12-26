/* The fake core (dev/fake-core.mjs) is what the browser cases and a person developing run against, so it has to
   answer as the contract says where this extension depends on it (extension#16): what GET /v1/meta gives, and what
   a save hears when the storage quota has no room for its picture. And where the cases read back what was saved
   (extension#20): a stored file is answered with a download address, not with its bytes, and a link saved without
   a title is listed under its host name, as a real core lists it. Made-up content only. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { parse } from 'yaml';
import { createFakeCore, IN_PROGRESS, MANAGE_CREDENTIAL, NO_ROOM } from '../../dev/fake-core.mjs';

const contract = parse(readFileSync(new URL('../../contract/openapi.yaml', import.meta.url), 'utf8'));
const core = createFakeCore();
let url = '';
before(async () => {
  url = await core.start(0); // a port the system gives: the browser cases use 8794
});
after(() => core.stop());

type Answer = { status: number; data: any };
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> {
  const r = await fetch(url + path, {
    method,
    headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    /* not JSON: the text is the answer */
  }
  return { status: r.status, data };
}

/** The smallest thing the fake takes for a WebP: a RIFF header that says VP8X, one pixel by one. */
function picture(seed: number): Buffer {
  const b = Buffer.alloc(30);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(22, 4);
  b.write('WEBP', 8, 'latin1');
  b.write('VP8X', 12, 'latin1');
  b.writeUInt32LE(10, 16);
  b.writeUInt8(seed, 20); // different bytes are a different file
  return b;
}
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const ask = (b: Buffer) => call('POST', '/v1/assets', { sha256: sha256(b), bytes: b.length, content_type: 'image/webp' });
const items = async () => (await call('GET', '/v1/items')).data.items.length as number;

test('GET /v1/meta gives the limits and the shared rules of the contract copy, all of them', async () => {
  const meta = await call('GET', '/v1/meta');
  assert.equal(meta.status, 200);
  assert.deepEqual(meta.data.limits, contract['x-limits']);
  assert.deepEqual(meta.data.shared_rules, contract['x-shared-rules']);
  assert.equal(meta.data.contract_version, contract.info.version);
  // what this copy of the contract holds today: 35 limits and 8 secret-like patterns, one of them for text of any length
  assert.equal(Object.keys(meta.data.limits).length, 35);
  const patterns = meta.data.shared_rules.secret_like.patterns as { name: string; any_length?: boolean }[];
  assert.equal(patterns.length, 8);
  assert.deepEqual(patterns.filter((p) => p.any_length).map((p) => p.name), ['private_key_block']);
});

test('over the storage quota: the upload is answered over_quota with 200, the save 400 bad_request with the reason, and nothing is written', async () => {
  const bytes = picture(1);
  const before = await items();
  core.state.quotaFull = true;
  const ticket = await ask(bytes);
  assert.equal(ticket.status, 200, 'over_quota is never an error');
  assert.equal(ticket.data.status, 'over_quota');
  assert.equal(ticket.data.upload_url, undefined, 'there is nowhere to upload to');
  for (const [lang, sentence] of [['en', NO_ROOM.image.en], ['zh-CN', NO_ROOM.image.zh]] as const) {
    const save = await call('POST', '/v1/items', { kind: 'image', asset_id: ticket.data.asset_id, url: 'https://example.org/a-made-up-page' }, { 'Idempotency-Key': 'made-up-key-0001', 'Accept-Language': lang });
    assert.equal(save.status, 400);
    assert.deepEqual(save.data, { error: { code: 'bad_request', message: sentence } });
  }
  const file = await call('POST', '/v1/items', { kind: 'file', asset_id: ticket.data.asset_id }, { 'Idempotency-Key': 'made-up-key-0002', 'Accept-Language': 'en' });
  assert.deepEqual([file.status, file.data.error.code, file.data.error.message], [400, 'bad_request', NO_ROOM.file.en]);
  assert.equal(await items(), before, 'no item');
  core.state.quotaFull = false;

  /* the refusal is not kept under the Idempotency-Key: once there is room the same key saves */
  const again = await ask(bytes);
  assert.equal(again.data.status, 'upload');
  const put = await fetch(again.data.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/webp' }, body: new Uint8Array(bytes) });
  assert.equal(put.status, 204);
  assert.equal((await call('POST', `/v1/assets/${again.data.asset_id}/complete`)).status, 204);
  const saved = await call('POST', '/v1/items', { kind: 'image', asset_id: again.data.asset_id, url: 'https://example.org/a-made-up-page' }, { 'Idempotency-Key': 'made-up-key-0001' });
  assert.equal(saved.status, 201);
  assert.deepEqual([saved.data.status, saved.data.message_key, saved.data.image_stored], ['saved', 'saved', true]);
  assert.equal(await items(), before + 1);
});

test('a save is never answered with the two keys of the older quota answer, and a file whose bytes have not arrived is not saved', async () => {
  const bytes = picture(2);
  const before = await items();
  const ticket = await ask(bytes);
  assert.equal(ticket.data.status, 'upload');
  const early = await call('POST', '/v1/items', { kind: 'image', asset_id: ticket.data.asset_id }, { 'Idempotency-Key': 'made-up-key-0003' });
  assert.deepEqual([early.status, early.data.error.code], [400, 'bad_request']);
  assert.equal(await items(), before);
  const source = readFileSync(new URL('../../dev/fake-core.mjs', import.meta.url), 'utf8');
  assert.ok(!/skipped_quota/.test(source), 'the fake has no answer with saved_image_skipped_quota or saved_file_skipped_quota');
});

test('GET /v1/assets/{id} answers where to download, as the contract says, and that address gives the stored bytes', async () => {
  const bytes = picture(3);
  const ticket = await ask(bytes);
  assert.equal(ticket.data.status, 'upload');
  assert.equal((await call('GET', `/v1/assets/${ticket.data.asset_id}`)).status, 404, 'nothing to download before the bytes are stored');
  assert.equal((await fetch(ticket.data.upload_url, { method: 'PUT', headers: { 'Content-Type': 'image/webp' }, body: new Uint8Array(bytes) })).status, 204);
  assert.equal((await call('POST', `/v1/assets/${ticket.data.asset_id}/complete`)).status, 204);

  const where = await call('GET', `/v1/assets/${ticket.data.asset_id}`);
  assert.equal(where.status, 200);
  const schema = contract.paths['/v1/assets/{id}'].get.responses['200'].content['application/json'].schema;
  assert.deepEqual(Object.keys(where.data).sort(), [...schema.required].sort(), 'exactly the fields the contract requires');
  assert.deepEqual([where.data.content_type, where.data.bytes], ['image/webp', bytes.length]);
  const left = Date.parse(where.data.expires_at) - Date.now();
  assert.ok(left > 4 * 60 * 1000 && left <= 5 * 60 * 1000, 'good for 5 minutes');

  /* the address carries its own leave: no credential is sent to it */
  const got = await fetch(where.data.download_url);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('content-type'), 'image/webp');
  assert.ok(Buffer.from(await got.arrayBuffer()).equals(bytes), 'byte for byte what was uploaded');
  const other = new URL(where.data.download_url);
  other.searchParams.set('sig', 'made-up-signature');
  assert.equal((await fetch(other)).status, 401, 'another signature opens nothing');

  /* asked again for the same bytes, the fake says it holds them, under the same id */
  const again = await ask(bytes);
  assert.deepEqual(again.data, { asset_id: ticket.data.asset_id, status: 'stored' });
});

test('a link saved without a title is listed under the host name of its address; a title that was given stays', async () => {
  const bare = await call('POST', '/v1/items', { kind: 'link', url: 'https://made-up-host.example/a/made-up/path' }, { 'Idempotency-Key': 'made-up-key-0004' });
  const titled = await call('POST', '/v1/items', { kind: 'link', url: 'https://made-up-host.example/another', title: 'A made-up title' }, { 'Idempotency-Key': 'made-up-key-0005' });
  const text = await call('POST', '/v1/items', { kind: 'text', text: 'A made-up sentence.', url: 'https://made-up-host.example/a/made-up/path' }, { 'Idempotency-Key': 'made-up-key-0006' });
  assert.deepEqual([bare.status, titled.status, text.status], [201, 201, 201]);
  const title = async (id: string) => [(await call('GET', `/v1/items/${id}`)).data.title, (await call('GET', '/v1/items')).data.items.find((i: { id: string }) => i.id === id).title];
  assert.deepEqual(await title(bare.data.item_id), ['made-up-host.example', 'made-up-host.example']);
  assert.deepEqual(await title(titled.data.item_id), ['A made-up title', 'A made-up title']);
  assert.deepEqual(await title(text.data.item_id), ['', ''], 'only a link: other kinds are left as they were');
});

/* extension#13, extension#14: the two switches the browser cases use to make a core that cannot take a save now. */
test('for the tests: what stands in front of the core can answer instead of it, and the core can still be working on a key; neither writes anything', async () => {
  const before = await items();
  const save = (key: string, lang = 'en') => call('POST', '/v1/items', { kind: 'link', url: 'https://example.org/a-made-up-page-for-the-switches' }, { 'Idempotency-Key': key, 'Accept-Language': lang });

  core.state.inFront = { status: 502, body: '<html><body><h1>502 Bad Gateway</h1></body></html>' };
  const gateway = await fetch(`${url}/v1/items`, { method: 'POST', headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'made-up-key-0101' }, body: '{"kind":"link","url":"https://example.org/x"}' });
  assert.equal(gateway.status, 502);
  assert.match(gateway.headers.get('content-type') ?? '', /^text\/html/);
  assert.equal(await gateway.text(), '<html><body><h1>502 Bad Gateway</h1></body></html>', 'a page, with no error.code in it');
  assert.equal((await fetch(`${url}/v1/meta`)).status, 502, 'everything under /v1/ is behind it');
  core.state.inFront = null;

  core.state.stillWorking = true;
  for (const [lang, sentence] of [['en', IN_PROGRESS.en], ['zh-CN', IN_PROGRESS.zh]] as const) {
    const busy = await save('made-up-key-0102', lang);
    assert.equal(busy.status, 409);
    assert.deepEqual(busy.data, { error: { code: 'conflict', message: sentence } });
  }
  core.state.stillWorking = false;
  assert.equal(await items(), before, 'no item');

  /* neither answer is kept under the Idempotency-Key: the same keys save afterwards, once each */
  assert.equal((await save('made-up-key-0102')).status, 201);
  assert.equal((await save('made-up-key-0102')).status, 201, 'the same key returns the first response');
  assert.equal(await items(), before + 1);
});

/* extension#39: the browser cases save a selection by itself on a page that was saved before, and once more. A real
   core answers the second one as a duplicate (the same words, while the first item is still there), so the fake does. */
test('a text saved again is a duplicate by its words, wherever it came from; a link that carries the same words is not that text', async () => {
  const words = 'A made-up paragraph, saved by itself.';
  const save = (body: unknown, key: string) => call('POST', '/v1/items', body, { 'Idempotency-Key': key });
  const link = await save({ kind: 'link', url: 'https://made-up-host.example/with-a-selection', text: words }, 'made-up-key-3901');
  assert.deepEqual([link.status, link.data.status], [201, 'saved']);
  const before = await items();
  const first = await save({ kind: 'text', text: words, url: 'https://made-up-host.example/with-a-selection' }, 'made-up-key-3902');
  assert.deepEqual([first.status, first.data.status, first.data.message_key], [201, 'saved', 'saved'], 'the link that carries the words does not make the text a duplicate');
  assert.equal(await items(), before + 1);
  const again = await save({ kind: 'text', text: `  ${words}\n`, url: 'https://made-up-host.example/another-page' }, 'made-up-key-3903');
  assert.deepEqual([again.status, again.data.status, again.data.message_key, again.data.item_id], [200, 'duplicate', 'duplicate', first.data.item_id]);
  assert.equal(await items(), before + 1, 'nothing is written for a duplicate');
  const other = await save({ kind: 'text', text: `${words} And one more sentence.` }, 'made-up-key-3904');
  assert.deepEqual([other.status, other.data.status], [201, 'saved']);
});

/* extension#41: the switch the browser cases use for a save that the core took and whose answer never arrived. */
test('for the tests: an answer can be held back after the save was written; a client that is gone by then gets nothing, and the same key is answered the first answer, with one item', async () => {
  const before = await items();
  const request = { kind: 'text', text: 'A made-up sentence that is held back.', url: 'https://example.org/a-made-up-page-for-the-held-answer' };
  let release = () => {};
  const held: unknown[] = [];
  core.state.holdAnswer = (r) => (held.push(r), new Promise<void>((ok) => (release = ok)));
  const gone = new AbortController();
  const first = fetch(`${url}/v1/items`, { method: 'POST', signal: gone.signal, headers: { Authorization: `Bearer ${MANAGE_CREDENTIAL}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'made-up-key-0201' }, body: JSON.stringify(request) }).then((r) => r.status, () => 'no answer');
  for (let i = 0; i < 200 && !held.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  assert.deepEqual(held, [request], 'it is the save that is held');
  assert.equal(await items(), before + 1, 'written before the answer is sent');
  gone.abort(); // the client goes away without its answer
  assert.equal(await first, 'no answer');
  core.state.holdAnswer = null;
  release();
  const again = await call('POST', '/v1/items', request, { 'Idempotency-Key': 'made-up-key-0201' });
  assert.equal(again.status, 201, 'the first answer: saved');
  assert.equal(await items(), before + 1, 'one item');
});

/* extension#41: the selection's own save goes out under the page's key with ":selection" after it. At the core these
   are two keys. Each keeps its own first answer; neither is answered from the other's, and neither keeps the other
   from being taken. */
test('two keys of which one begins with the other are two keys: the page\'s answer is kept under the page\'s and the text\'s under the text\'s; sent again, in any order, each is answered its own first answer, and one item is written', async () => {
  const key = 'made-up-key-4101';
  const address = 'https://example.org/a-made-up-page-for-the-two-keys';
  const words = 'A made-up paragraph for the two keys.';
  const page = { kind: 'link', url: address, text: words };
  const text = { kind: 'text', text: words, url: address };
  const save = (body: unknown, k: string) => call('POST', '/v1/items', body, { 'Idempotency-Key': k });
  assert.equal((await save({ kind: 'link', url: address }, 'made-up-key-4100')).status, 201, 'the page was saved before, from somewhere else');
  const before = await items();

  const page1 = await save(page, key);
  assert.deepEqual([page1.status, page1.data.status], [200, 'duplicate'], 'the page: already saved');
  const text1 = await save(text, `${key}:selection`);
  assert.deepEqual([text1.status, text1.data.status], [201, 'saved'], 'the page\'s answer under the page\'s key does not keep the text from being taken under its own');
  assert.notEqual(text1.data.item_id, page1.data.item_id);
  assert.equal(await items(), before + 1);

  /* again, the text first this time: each is answered from its own record */
  const text2 = await save(text, `${key}:selection`);
  const page2 = await save(page, key);
  const text3 = await save(text, `${key}:selection`);
  assert.deepEqual([text2, text3], [text1, text1], 'the text: its first answer, saved, with its own item');
  assert.deepEqual(page2, page1, 'the page: its first answer, with the page\'s item');
  assert.equal(await items(), before + 1, 'one item more, however often the two are sent');

  /* the answers above came from the keys, not from the words: the same words under a key the core has not seen are
     told "it was there" */
  const other = await save(text, 'made-up-key-4102');
  assert.deepEqual([other.status, other.data.status, other.data.item_id], [200, 'duplicate', text1.data.item_id]);
  assert.equal(await items(), before + 1);

  /* what the core keeps: one record for each of the two keys */
  const kept = [...core.state.idempotency.keys()].map((k: string) => k.split(' ').at(-1)!).filter((k) => k.startsWith(key)).sort();
  assert.deepEqual(kept, [key, `${key}:selection`]);
});
