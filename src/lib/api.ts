/* The contract's operations this client uses, and nothing else:
   GET /v1/meta, POST /v1/device-codes, GET /v1/device-codes/{code}, POST /v1/items,
   POST /v1/assets, PUT upload_url, POST /v1/assets/{id}/complete, GET and DELETE /v1/devices/me. */
import type { Device, DeviceCode, DeviceGrant, Lang, Meta, SaveRequest, SaveResult } from './types.ts';

const TIMEOUT_MS = 20000;

export type ApiResult<T> =
  | { ok: true; status: number; data: T } //                          the core's answer, a success
  | { ok: false; status: number; code: string; message: string } //   the core's error (`code`); or an answer that is not the core's (no `code`), whatever its status, a 2xx too
  | { ok: false; status: 0; code: 'network'; message: '' }; //        nothing came back

/* ---------------------------------------------------------------- is this 2xx the core's answer? (extension#29)

   A 2xx says nothing by itself: whatever answers in the core's place may answer with a 200 and a page or a JSON of
   its own. That can be what stands in front of the core at its own address (a gateway, a CDN), a proxy that reads
   HTTPS on a managed machine, or, when the address set on the options page is plain http, anything on the way. So a
   2xx is taken as the core's only when it looks the way the contract says a success of that operation looks (spec,
   contract/openapi.yaml; the line numbers below are those of spec commit 1611e77):
     - a success that carries a body: the fields the contract marks `required` are there, each of the type the
       contract gives it, and so are the ones inside them this client goes on to use; where the contract lists the
       values of a field this client acts on, it is one of them;
     - a success that is 204 and carries no body: the status is 204.
   Nothing else is looked at: no header, and no mark of this client's own. A 2xx that does not pass is handed on as
   an answer that is not the core's (`ok: false`, the status it came with, no `code`), never as a success. */
type Is<T> = (body: unknown, status: number) => body is T;
const obj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === 'string';
const among = (v: unknown, ...values: string[]): boolean => str(v) && values.includes(v);
/** Device (lines 2358-2363): `id` and `name` are what this client uses of it. */
const isDevice = (v: unknown): v is Device => obj(v) && str(v.id) && str(v.name);

/** GET /v1/meta (lines 286-291; Meta, lines 2342-2348). */
export const isMeta: Is<Meta> = (b): b is Meta => obj(b) && str(b.contract_version) && obj(b.limits) && obj(b.shared_rules);
/** POST /v1/device-codes (lines 367-379). */
export const isDeviceCode: Is<DeviceCode> = (b): b is DeviceCode => obj(b) && str(b.code) && str(b.poll_secret) && str(b.expires_at) && str(b.approve_url);
export type Poll = { status: 'pending' | 'approved' | 'denied'; grant?: DeviceGrant };
/** GET /v1/device-codes/{code} (lines 392-402); `grant`, when it is there, is a DeviceGrant (lines 2451-2457). */
export const isPoll: Is<Poll> = (b): b is Poll =>
  obj(b) && among(b.status, 'pending', 'approved', 'denied') && (b.grant === undefined || (obj(b.grant) && str(b.grant.credential) && isDevice(b.grant.device) && obj(b.grant.user)));
/** GET /v1/devices/me (lines 505-515). */
export const isThisDevice: Is<{ device: Device }> = (b): b is { device: Device } => obj(b) && isDevice(b.device) && obj(b.user);
/** POST /v1/items (lines 697-707: 200 and 201 both carry a SaveResult; SaveResult, lines 2486-2493). */
export const isSaveResult: Is<SaveResult> = (b): b is SaveResult => obj(b) && among(b.status, 'saved', 'duplicate') && str(b.message_key) && str(b.message);
/** POST /v1/assets (lines 1331-1343). */
export const isUploadTicket: Is<UploadTicket> = (b): b is UploadTicket => obj(b) && str(b.asset_id) && among(b.status, 'stored', 'upload', 'over_quota');
/** A success without a body: DELETE /v1/devices/me (lines 522-523), POST /v1/assets/{id}/complete (lines 1355-1356),
    and the PUT to the upload address. The contract has no operation for that address; what it says about the PUT is
    in the description of POST /v1/assets and of `upload_url` (spec commit b4c9ca6, lines 2026-2030 and 2081): a PUT
    that went through is answered 204 with no body, a client goes by the 204 alone, and any other 2xx is an answer the
    core did not give (extension#36). Whether the bytes have arrived is still told by the step after it, `complete`. */
export const isNoContent: Is<null> = (b, status): b is null => status === 204;

export interface Conn {
  server: string;
  lang: Lang;
  credential?: string;
}

async function call<T>(
  conn: Conn,
  method: string,
  pathOrUrl: string,
  is: Is<T>,
  opts: { bearer?: string; json?: unknown; body?: BodyInit; headers?: Record<string, string> } = {},
): Promise<ApiResult<T>> {
  const headers: Record<string, string> = { 'Accept-Language': conn.lang, ...opts.headers };
  if (opts.bearer) headers.Authorization = `Bearer ${opts.bearer}`;
  let body = opts.body;
  if (opts.json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.json);
  }
  const url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : conn.server + pathOrUrl;
  let r: Response;
  try {
    /* without the browser's cookies: this browser is known to the core by its device credential alone */
    r = await fetch(url, { method, headers, body, credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    return { ok: false, status: 0, code: 'network', message: '' };
  }
  const data = (await r.json().catch(() => null)) as unknown;
  if (r.ok) return is(data, r.status) ? { ok: true, status: r.status, data } : { ok: false, status: r.status, code: '', message: '' };
  const err = (data as { error?: { code?: string; message?: string } } | null)?.error;
  return { ok: false, status: r.status, code: err?.code ?? '', message: err?.message ?? '' };
}

export const getMeta = (c: Conn) => call(c, 'GET', '/v1/meta', isMeta);

export const createDeviceCode = (c: Conn, deviceName: string) =>
  call(c, 'POST', '/v1/device-codes', isDeviceCode, { json: { device_name: deviceName, client: 'extension', requested_tier: 'save' } });

export const pollDeviceCode = (c: Conn, code: string, pollSecret: string) =>
  call(c, 'GET', `/v1/device-codes/${encodeURIComponent(code)}`, isPoll, { bearer: pollSecret });

export const getThisDevice = (c: Conn) => call(c, 'GET', '/v1/devices/me', isThisDevice, { bearer: c.credential });

export const revokeThisDevice = (c: Conn) => call(c, 'DELETE', '/v1/devices/me', isNoContent, { bearer: c.credential });

export const saveItem = (c: Conn, request: SaveRequest, idempotencyKey: string) =>
  call(c, 'POST', '/v1/items', isSaveResult, { bearer: c.credential, json: request, headers: { 'Idempotency-Key': idempotencyKey } });

export interface UploadTicket {
  asset_id: string;
  status: 'stored' | 'upload' | 'over_quota';
  upload_url?: string;
}

export const requestUpload = (c: Conn, sha256: string, bytes: number, contentType: string) =>
  call(c, 'POST', '/v1/assets', isUploadTicket, { bearer: c.credential, json: { sha256, bytes, content_type: contentType } });

/** The upload address is signed by the core and carries its own leave; the credential is not sent to it.
    Only a 204 is the core saying that the upload went through: any other 2xx is handed on as an answer that is not
    the core's, and the save then waits in the queue as any other save does that got such an answer (extension#36). */
export const uploadBytes = (c: Conn, uploadUrl: string, bytes: Blob, contentType: string) =>
  call(c, 'PUT', new URL(uploadUrl, c.server).href, isNoContent, { body: bytes, headers: { 'Content-Type': contentType } });

export const completeUpload = (c: Conn, assetId: string) =>
  call(c, 'POST', `/v1/assets/${encodeURIComponent(assetId)}/complete`, isNoContent, { bearer: c.credential });
