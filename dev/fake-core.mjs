/* A small fake of the handful of contract operations the extension uses, for development and
   for the tests while the real core is not running. Everything is in memory.

     node dev/fake-core.mjs            → http://127.0.0.1:8794

   It reads the limits and the shared rules from contract/openapi.yaml, so GET /v1/meta answers
   what a real core answers. A manage device exists from the start (credential printed below);
   the page at approve_url lets you press Allow by hand.

   What it implements: GET /v1/meta; POST /v1/device-codes; GET /v1/device-codes/{code};
   GET …/request, POST …/approve, POST …/deny (manage); GET, DELETE /v1/devices/me;
   POST /v1/items; GET /v1/items, GET /v1/items/{id} (read tier, so a save-only device gets 403);
   POST /v1/assets, PUT upload_url, POST /v1/assets/{id}/complete; GET /v1/assets/{id} (read), which answers as the
   contract says: not the bytes but a download address, good for 5 minutes, and GET on that address gives the bytes. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
export const MANAGE_CREDENTIAL = 'fake-manage-credential';
const SAVE_FIELDS = new Set(['kind', 'url', 'title', 'text', 'asset_id', 'entry']);
const ERRORS = {
  unauthorized: { zh: '这个设备没有接入，或者已被撤销。', en: 'This device is not connected, or it was revoked.' },
  forbidden: { zh: '这个设备的权限不够。', en: "This device's tier does not allow this." },
  not_found: { zh: '没有这样东西。', en: 'No such thing.' },
  gone: { zh: '短码过期了，或者已经用过。', en: 'The code expired or was already used.' },
  bad_request: { zh: '请求不对。', en: 'The request is malformed.' },
  idempotency_key_required: { zh: '缺少 Idempotency-Key。', en: 'The Idempotency-Key header is missing.' },
  too_large: { zh: '文件太大。', en: 'The file is too large.' },
  unsupported_type: { zh: '不支持这种文件。', en: 'This file type is not supported.' },
  conflict: { zh: '上传的内容和登记的不一样。', en: 'The upload does not match what was announced.' },
};
/* What a save hears when the storage quota had no room for its picture or file. The code is `bad_request`
   (the contract: that code and no other); the sentence is the reason, shown after the client's own "Not saved: ".
   Made-up wording, of the same kind as a core's. */
export const NO_ROOM = {
  image: { zh: '空间满了，放不下这张图片。', en: 'Your storage is full and this image will not fit.' },
  file: { zh: '空间满了，放不下这个文件。', en: 'Your storage is full and this file will not fit.' },
};

/* What a save hears while the core still works on a request with the same Idempotency-Key (code `conflict`, 409).
   Nothing may depend on these words: a client tells this answer by its status alone, and never shows the sentence. */
export const IN_PROGRESS = { zh: '同一个 Idempotency-Key 的请求还在处理中。', en: 'A request with the same Idempotency-Key is still in progress.' };

/* What `complete` hears when no bytes ever came to the upload address (code `conflict`, 409): the sentence a core
   says there, which a client shows after its own "Not saved: " (extension#29). */
export const NOT_ARRIVED = { zh: '还没有收到上传的文件。', en: 'The uploaded bytes have not arrived.' };

/** Width and height of a WebP, for the three ways the header can be written. null: not a WebP. */
export function webpSize(b) {
  if (b.length < 30 || b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WEBP') return null;
  const chunk = b.toString('latin1', 12, 16);
  if (chunk === 'VP8 ') return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
  if (chunk === 'VP8L') {
    const bits = b.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') return { width: b.readUIntLE(24, 3) + 1, height: b.readUIntLE(27, 3) + 1 };
  return null;
}

/** `publicUrl`: the address the fake gives out for itself (approve_url, upload_url) when a test
    reaches it under another name than the one it listens on. */
export function createFakeCore({ contractPath = join(here, '../contract/openapi.yaml'), publicUrl = '' } = {}) {
  const contract = parse(readFileSync(contractPath, 'utf8'));
  const limits = contract['x-limits'];
  const rules = contract['x-shared-rules'];
  const state = {
    devices: new Map(), //   credential → device
    codes: new Map(), //     code → { poll_secret, device_name, client, requested_tier, expires_at, status, grant, taken }
    items: [], //            { id, request, created_at, entry }
    idempotency: new Map(), // credential + key → { status, body }
    assets: new Map(), //    id → { sha256, bytes, content_type, data, stored, over_quota, sig, downloads: signature → good until }
    requests: [], //         every request, for the tests: { method, path, headers, body }
    quotaFull: false,
    /* For the tests of what a save does when the core cannot take it now (extension#13, extension#14), or when
       something else answers in its place (extension#29):
       `inFront`: { status, body, type, headers, where }. Every request under /v1/ is answered with that, as by what
       stands in front of a core (a gateway's page while the core restarts, a page answered with a 200): not the
       core's answer, no `error.code`. `where(method, path)`, when given, says which requests are answered so
       instead of "every one under /v1/" (the PUT to the upload address is not under /v1/).
       `stillWorking`: a save is answered 409 `conflict`, as a core does while it still holds the same
       Idempotency-Key; nothing is written and nothing is kept under the key.
       `holdAnswer(request)`: for the tests of a save that the core took and whose answer never reached the client
       (extension#41). When given, it is waited for after the save was written and its answer kept under the key,
       and before the answer is sent: a client that is gone by then gets nothing, and the same key sent again is
       answered the first answer. `request` is the body of the save. */
    /** @type {{ status: number, body?: string, type?: string, headers?: Record<string, string>, where?: (method: string, path: string) => boolean } | null} */
    inFront: null,
    stillWorking: false,
    /** @type {((request: Record<string, unknown>) => unknown) | null} */
    holdAnswer: null,
  };
  state.devices.set(MANAGE_CREDENTIAL, { id: 'dev_manage', name: 'Fake manage device', category: 'client', client: 'web', tier: 'manage', created_at: new Date().toISOString(), last_used_at: null });
  let base = '';

  const langOf = (req) => (/^zh/i.test(req.headers['accept-language'] || '') ? 'zh' : 'en');
  const send = (res, status, body, headers = {}) => {
    const data = body === undefined ? '' : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(data);
  };
  const fail = (req, res, status, code) => send(res, status, { error: { code, message: ERRORS[code]?.[langOf(req)] ?? code } });
  const bearer = (req) => /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
  const tierAtLeast = (device, tier) => ['save', 'read', 'manage'].indexOf(device.tier) >= ['save', 'read', 'manage'].indexOf(tier);
  /** the calling device, or null after answering 401 / 403 */
  const device = (req, res, tier) => {
    const d = state.devices.get(bearer(req));
    if (!d) return fail(req, res, 401, 'unauthorized'), null;
    if (!tierAtLeast(d, tier)) return fail(req, res, 403, 'forbidden'), null;
    d.last_used_at = new Date().toISOString();
    return d;
  };
  const DOWNLOAD_MS = 5 * 60 * 1000;
  /** As the core does: a link saved without a title is listed under the host name of its address. */
  const titleOf = (r) => {
    if (r.title || r.kind !== 'link' || !r.url) return r.title ?? '';
    try {
      return new URL(r.url).hostname;
    } catch {
      return '';
    }
  };
  const message = (key, lang) => rules.save_messages[key][lang];
  const result = (status, key, lang, extra = {}) => ({ status, message_key: key, message: message(key, lang), ...extra });
  const newCode = () => {
    const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const pick = (n) => Array.from(randomBytes(n), (b) => abc[b % abc.length]).join('');
    return `${pick(3)}-${pick(3)}`;
  };
  const liveCode = (req, res, code) => {
    const c = state.codes.get(code);
    if (!c) return fail(req, res, 404, 'not_found'), null;
    if (Date.parse(c.expires_at) < Date.now() || c.taken) return fail(req, res, 410, 'gone'), null;
    return c;
  };

  async function handle(req, res) {
    const url = new URL(req.url, base);
    const path = url.pathname;
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    let body = null;
    if (/json/.test(req.headers['content-type'] || '') && raw.length) {
      try {
        body = JSON.parse(raw.toString('utf8'));
      } catch {
        return fail(req, res, 400, 'bad_request');
      }
    }
    state.requests.push({ method: req.method, path, headers: req.headers, body, bytes: raw.length });
    const lang = langOf(req);
    let m;
    if (state.inFront && (state.inFront.where ? state.inFront.where(req.method, path) : path.startsWith('/v1/'))) {
      return send(res, state.inFront.status, state.inFront.body ?? '', { 'Content-Type': state.inFront.type ?? 'text/html; charset=utf-8', ...state.inFront.headers });
    }

    if (req.method === 'GET' && path === '/v1/meta') return send(res, 200, { contract_version: contract.info.version, limits, shared_rules: rules });

    /* ---- connecting */
    if (req.method === 'POST' && path === '/v1/device-codes') {
      const ok = body && typeof body.device_name === 'string' && body.device_name.length >= 1 && body.device_name.length <= 60 && ['web', 'phone', 'extension', 'shortcut', 'share', 'menubar', 'eink'].includes(body.client) && ['save', 'read', 'manage'].includes(body.requested_tier);
      if (!ok) return fail(req, res, 400, 'bad_request');
      const code = newCode();
      const c = { poll_secret: randomBytes(24).toString('base64url'), device_name: body.device_name, client: body.client, requested_tier: body.requested_tier, expires_at: new Date(Date.now() + limits.device_code_minutes * 60000).toISOString(), status: 'pending', grant: null, taken: false };
      state.codes.set(code, c);
      return send(res, 201, { code, poll_secret: c.poll_secret, expires_at: c.expires_at, approve_url: `${base}/connect?code=${encodeURIComponent(code)}` });
    }
    if ((m = /^\/v1\/device-codes\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      const c = state.codes.get(decodeURIComponent(m[1]));
      if (!c || bearer(req) !== c.poll_secret) return fail(req, res, 401, 'unauthorized');
      if (Date.parse(c.expires_at) < Date.now() || c.taken) return fail(req, res, 410, 'gone');
      if (c.status === 'approved') {
        c.taken = true; // the credential is returned once
        return send(res, 200, { status: 'approved', grant: c.grant });
      }
      return send(res, 200, { status: c.status });
    }
    if ((m = /^\/v1\/device-codes\/([^/]+)\/(request|approve|deny)$/.exec(path))) {
      if (!device(req, res, 'manage')) return;
      const c = liveCode(req, res, decodeURIComponent(m[1]));
      if (!c) return;
      if (m[2] === 'request' && req.method === 'GET') return send(res, 200, { device_name: c.device_name, client: c.client, requested_tier: c.requested_tier, expires_at: c.expires_at });
      if (c.status !== 'pending') return fail(req, res, 410, 'gone');
      if (m[2] === 'deny' && req.method === 'POST') {
        c.status = 'denied';
        return send(res, 204);
      }
      if (m[2] === 'approve' && req.method === 'POST') {
        const tier = body?.tier ?? c.requested_tier;
        if (!tierAtLeast({ tier: c.requested_tier }, tier)) return fail(req, res, 400, 'bad_request'); // never above what was requested
        const credential = 'fake_' + randomBytes(24).toString('base64url');
        const d = { id: 'dev_' + randomBytes(6).toString('hex'), name: body?.device_name || c.device_name, category: 'client', client: c.client, tier, created_at: new Date().toISOString(), last_used_at: null };
        state.devices.set(credential, d);
        c.status = 'approved';
        c.grant = { credential, device: d, user: { id: 'user_1', timezone: 'Asia/Shanghai', lang: 'zh' } };
        return send(res, 200, d);
      }
    }
    if (path === '/v1/devices/me') {
      const d = device(req, res, 'save');
      if (!d) return;
      if (req.method === 'GET') return send(res, 200, { device: { ...d, this_device: true }, user: { id: 'user_1', timezone: 'Asia/Shanghai', lang: 'zh' } });
      if (req.method === 'DELETE') {
        state.devices.delete(bearer(req));
        return send(res, 204);
      }
    }

    /* ---- saving */
    if (req.method === 'POST' && path === '/v1/items') {
      const d = device(req, res, 'save');
      if (!d) return;
      const key = req.headers['idempotency-key'];
      if (!key || key.length < 8 || key.length > 128) return fail(req, res, 400, 'idempotency_key_required');
      const seen = state.idempotency.get(`${d.id} ${key}`);
      if (seen) return send(res, seen.status, seen.body); // the same key returns the first response
      if (state.stillWorking) return send(res, 409, { error: { code: 'conflict', message: IN_PROGRESS[lang] } });
      const r = body;
      const valid =
        r && typeof r === 'object' && Object.keys(r).every((k) => SAVE_FIELDS.has(k)) && // additionalProperties: false — no tags, no triage
        ['link', 'text', 'image', 'file'].includes(r.kind) &&
        (r.url === undefined || (typeof r.url === 'string' && /^https?:\/\//.test(r.url) && r.url.length <= 2000)) &&
        (r.title === undefined || (typeof r.title === 'string' && r.title.length <= 300)) &&
        (r.text === undefined || (typeof r.text === 'string' && r.text.length <= limits.text_max_chars)) &&
        (r.kind !== 'link' || r.url) && (r.kind !== 'text' || r.text) && (!['image', 'file'].includes(r.kind) || r.asset_id);
      if (!valid) return fail(req, res, 400, 'bad_request');
      let answer;
      const asset = r.asset_id ? state.assets.get(r.asset_id) : null;
      if (r.asset_id && !asset) return fail(req, res, 404, 'not_found');
      /* As the core does: a picture or a file whose bytes had no room in the storage quota is not saved, whatever
         else the request carries. 400 `bad_request` with the reason as its message; nothing is written, and the
         refusal is not kept under the Idempotency-Key, so the same key saves once the bytes are stored. */
      if (asset?.over_quota) return send(res, 400, { error: { code: 'bad_request', message: NO_ROOM[r.kind === 'image' ? 'image' : 'file'][lang] } });
      if (asset && !asset.stored) return fail(req, res, 400, 'bad_request'); // the bytes have not arrived
      /* As the core does: a link saved again is a duplicate by its address, a text saved again by its words (the core
         compares a fingerprint of the trimmed text; here the trimmed text itself). */
      const twin =
        r.kind === 'link' ? state.items.find((i) => i.request.kind === 'link' && i.request.url === r.url)
        : r.kind === 'text' ? state.items.find((i) => i.request.kind === 'text' && i.request.text.trim() === r.text.trim())
        : null;
      if (twin) answer = { status: 200, body: result('duplicate', 'duplicate', lang, { item_id: twin.id }) };
      else {
        const item = { id: 'item_' + randomBytes(6).toString('hex'), request: r, created_at: new Date().toISOString(), device_id: d.id };
        state.items.push(item);
        answer = { status: 201, body: result('saved', 'saved', lang, { item_id: item.id, ...(asset ? { image_stored: true } : {}) }) };
      }
      state.idempotency.set(`${d.id} ${key}`, answer);
      if (state.holdAnswer) await state.holdAnswer(r);
      return send(res, answer.status, answer.body);
    }
    if (req.method === 'POST' && path === '/v1/assets') {
      if (!device(req, res, 'save')) return;
      const ok = body && /^[0-9a-f]{64}$/.test(body.sha256 || '') && Number.isInteger(body.bytes) && body.bytes >= 1;
      if (!ok) return fail(req, res, 400, 'bad_request');
      if (body.bytes > limits.asset_max_bytes) return fail(req, res, 413, 'too_large');
      if (!['image/webp', 'image/png', 'image/jpeg', 'image/gif', 'application/pdf', 'text/plain', 'text/markdown'].includes(body.content_type)) return fail(req, res, 415, 'unsupported_type');
      for (const [id, a] of state.assets) if (a.stored && a.sha256 === body.sha256) return send(res, 200, { asset_id: id, status: 'stored' });
      const id = 'asset_' + randomBytes(6).toString('hex');
      state.assets.set(id, { sha256: body.sha256, bytes: body.bytes, content_type: body.content_type, data: null, stored: false, over_quota: state.quotaFull, sig: randomBytes(12).toString('hex'), downloads: new Map() });
      if (state.quotaFull) return send(res, 200, { asset_id: id, status: 'over_quota' }); // a 200, never an error: nothing is uploaded and nothing can be saved with this id
      return send(res, 200, { asset_id: id, status: 'upload', upload_url: `${base}/upload/${id}?sig=${state.assets.get(id).sig}`, expires_at: new Date(Date.now() + 600000).toISOString() });
    }
    if ((m = /^\/upload\/([^/]+)$/.exec(path)) && req.method === 'PUT') {
      const a = state.assets.get(m[1]);
      if (!a || url.searchParams.get('sig') !== a.sig) return fail(req, res, 401, 'unauthorized'); // the signature is the leave: no credential here
      if (raw.length !== a.bytes || req.headers['content-type'] !== a.content_type) return fail(req, res, 409, 'conflict');
      a.data = raw;
      return send(res, 204);
    }
    if ((m = /^\/v1\/assets\/([^/]+)\/complete$/.exec(path)) && req.method === 'POST') {
      if (!device(req, res, 'save')) return;
      const a = state.assets.get(m[1]);
      if (!a) return fail(req, res, 404, 'not_found');
      if (!a.data) return send(res, 409, { error: { code: 'conflict', message: NOT_ARRIVED[lang] } }); // nothing was ever PUT
      if (a.data.length !== a.bytes || createHash('sha256').update(a.data).digest('hex') !== a.sha256) return fail(req, res, 409, 'conflict');
      if (a.content_type === 'image/webp' && !webpSize(a.data)) return fail(req, res, 415, 'unsupported_type'); // the file header is checked
      a.stored = true;
      return send(res, 204);
    }

    /* ---- reading: only so that a save-only device can be shown to get nothing, and for the tests to look */
    if (req.method === 'GET' && path === '/v1/items') {
      if (!device(req, res, 'read')) return;
      return send(res, 200, { items: state.items.map((i) => ({ id: i.id, kind: i.request.kind, title: titleOf(i.request), url: i.request.url ?? null, created_at: i.created_at, stage: 'saved' })), next_cursor: null });
    }
    if ((m = /^\/v1\/items\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      if (!device(req, res, 'read')) return;
      const i = state.items.find((x) => x.id === m[1]);
      if (!i) return fail(req, res, 404, 'not_found');
      return send(res, 200, { id: i.id, kind: i.request.kind, title: titleOf(i.request), url: i.request.url ?? null, created_at: i.created_at, stage: 'saved', body: i.request.text ?? null, asset_id: i.request.asset_id ?? null, tags: [] });
    }
    if ((m = /^\/v1\/assets\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      if (!device(req, res, 'read')) return;
      const a = state.assets.get(m[1]);
      if (!a?.stored) return fail(req, res, 404, 'not_found');
      /* the contract's answer: where to download, never the bytes themselves */
      const sig = randomBytes(12).toString('hex');
      a.downloads.set(sig, Date.now() + DOWNLOAD_MS);
      return send(res, 200, { download_url: `${base}/download/${m[1]}?sig=${sig}`, expires_at: new Date(Date.now() + DOWNLOAD_MS).toISOString(), content_type: a.content_type, bytes: a.bytes });
    }
    if ((m = /^\/download\/([^/]+)$/.exec(path)) && req.method === 'GET') {
      const a = state.assets.get(m[1]);
      const goodUntil = a?.downloads.get(url.searchParams.get('sig') ?? '');
      if (!a?.stored || !goodUntil || goodUntil < Date.now()) return fail(req, res, 401, 'unauthorized'); // the signature is the leave: no credential here
      return send(res, 200, a.data, { 'Content-Type': a.content_type });
    }

    /* ---- the page where a manage device presses Allow (a stand-in for the real one) */
    if (req.method === 'GET' && path === '/connect') {
      const code = url.searchParams.get('code') || '';
      const c = state.codes.get(code);
      const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
      const html = `<!doctype html><meta charset="utf-8"><title>Fake core: allow a device</title>
<body style="font:15px/1.5 system-ui;max-width:520px;margin:60px auto;padding:0 20px">
<h1 style="font-size:20px">Fake core</h1>
${c ? `<p><b>${esc(c.device_name)}</b> (${esc(c.client)}) wants to connect with the tier <b>${esc(c.requested_tier)}</b>.</p>
<p style="font-size:40px;font-weight:700;letter-spacing:.08em" id="code">${esc(code)}</p>
<button id="allow">Allow</button> <button id="refuse">Refuse</button> <span id="said"></span>
<script>
const go = (what) => fetch('/v1/device-codes/${encodeURIComponent(code)}/' + what, { method: 'POST', headers: { Authorization: 'Bearer ${MANAGE_CREDENTIAL}', 'Content-Type': 'application/json' }, body: '{}' })
  .then((r) => { document.getElementById('said').textContent = r.ok ? (what === 'approve' ? 'Allowed.' : 'Refused.') : 'Error ' + r.status; });
document.getElementById('allow').onclick = () => go('approve');
document.getElementById('refuse').onclick = () => go('deny');
</script>` : '<p>No such code.</p>'}</body>`;
      return send(res, 200, html, { 'Content-Type': 'text/html; charset=utf-8' });
    }
    return fail(req, res, 404, 'not_found');
  }

  const answer = (req, res) => void handle(req, res).catch((e) => send(res, 500, { error: { code: 'server_error', message: String(e?.message || e) } }));
  const server = createServer(answer);
  let tlsServer = null;
  const sockets = new Set();
  const track = (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  };
  server.on('connection', track);
  return {
    state,
    get url() {
      return base;
    },
    start: (port = 8794) =>
      new Promise((ok, no) => {
        server.once('error', no);
        server.listen(port, '127.0.0.1', () => {
          const listening = `http://127.0.0.1:${server.address().port}`;
          base = publicUrl || listening;
          ok(listening);
        });
      }),
    /** the same core over HTTPS as well, for a browser that is told the real host name lives here */
    startTls: (tls, port = 0) =>
      new Promise((ok, no) => {
        tlsServer = createTlsServer(tls, answer);
        tlsServer.on('connection', track);
        tlsServer.once('error', no);
        tlsServer.listen(port, '127.0.0.1', () => ok(tlsServer.address().port));
      }),
    /** stops answering at once, as a core that cannot be reached; what it holds stays */
    stop: () =>
      new Promise((ok) => {
        for (const s of sockets) s.destroy();
        tlsServer?.close();
        server.close(() => ok());
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const core = createFakeCore();
  const url = await core.start(Number(process.env.PORT) || 8794);
  console.log(`fake core at ${url}\nmanage credential (for tests and curl): ${MANAGE_CREDENTIAL}`);
}
