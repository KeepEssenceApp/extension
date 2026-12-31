/* The few shapes of the contract (contract/openapi.yaml) this client uses. */

export type Lang = 'zh' | 'en';
export type Bilingual = { zh: string; en: string };

export interface SecretPattern {
  name: string;
  regex: string;
  flags?: string;
  any_length?: boolean;
  description?: string;
}

export interface SecretRule {
  max_length_checked?: number;
  patterns: SecretPattern[];
}

export interface SharedRules {
  secret_like?: SecretRule;
  save_messages?: Record<string, Bilingual | string>;
}

export interface Meta {
  contract_version: string;
  limits: Record<string, unknown>;
  shared_rules: SharedRules;
}

/** SaveRequest. No tags and no triage information exist in this type on purpose (rule B7). */
export interface SaveRequest {
  kind: 'link' | 'text' | 'image';
  url?: string;
  title?: string;
  text?: string;
  asset_id?: string;
  entry?: string;
}

export interface SaveResult {
  status: 'saved' | 'duplicate';
  item_id?: string;
  message_key: string;
  message: string;
  image_stored?: boolean;
}

export interface Device {
  id: string;
  name: string;
  tier?: 'save' | 'read' | 'manage';
}

export interface DeviceGrant {
  credential: string;
  device: Device;
}

export interface DeviceCode {
  code: string;
  poll_secret: string;
  expires_at: string;
  approve_url: string;
}

/** An image already converted, waiting to be uploaded through the asset flow. */
export interface PreparedImage {
  base64: string;
  sha256: string;
  bytes: number;
  content_type: 'image/webp';
}

/** One save as the user triggered it. `key` is the Idempotency-Key and never changes on a retry.
    extension#81: the address in `request` is without its `user:password@` part (lib/address.ts).
    extension#93: a save that is stored without a key, with an empty one, or with one that is not a text, is given
    one when the queue is read, and has it from then on (lib/key.ts).
    extension#98: so is one that is stored under a text no request can be made with (lib/key.ts, `carried`). */
export interface PendingSave {
  key: string;
  request: SaveRequest;
  image?: PreparedImage;
  at: number;
  /** Set once the core answered 409 to the save itself: it is still working on this very key (extension#14).
      `times`: how many times in a row it said so. `until`: the save is not sent again before this time. */
  busy?: { times: number; until: number };
  /** Set while it waits because something answered the last time it was sent and could not take it just now (5xx,
      429, 409, or an answer that is not the core's): it does not wait for the network, nor to be connected. */
  reached?: true;
  /** extension#33. Set the first time what answered this save was not the core (a 4xx without the core's
      `error.code`, or a 2xx that is not the core's success) while the core itself could be reached: when that
      was. It is not changed afterwards, whatever answers later. A save that is answered so again ten minutes after
      it, or later, with the core reachable, is ended and said to be not saved (lib/queue.ts, NOT_CORE_GIVE_UP_MS),
      when the core itself has answered a save since that time (extension#110; lib/queue.ts, `CoreSaves`). */
  notCoreSince?: number;
}

/** extension#31. What is kept of a save that ended without being saved, for its line on the options page: the title
    of the page it was pressed on and that page's address (for a link: the link's own address), the save's key (by
    which the line is taken away), and when it ended. Nothing of what was to be saved is kept: no text, no picture.
    extension#69: a save that has neither a title nor a web address keeps a line too, of its key and when it ended
    only.
    extension#73: the address is kept without its `user:password@` part, and a line is kept seven days at the most,
    counted from `at` (lib/notsaved.ts).
    extension#93: a line that is stored without a key, with an empty one, or with one that is not a text, is given
    one when the worker reads the lines (lib/key.ts). */
export interface NotSaved {
  key: string;
  title?: string;
  url?: string;
  at: number;
}
