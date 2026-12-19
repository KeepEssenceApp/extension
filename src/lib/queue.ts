/* Saves that have not reached the core yet: the browser was offline, it is not connected, or the core could
   not answer just now. Pure: the caller keeps the list in chrome.storage.local. */
import type { PendingSave } from './types.ts';

export const QUEUE_MAX_ITEMS = 100;
/** chrome.storage.local holds about 10 MB; leave room for the rest. */
export const QUEUE_MAX_CHARS = 6 * 1024 * 1024;

export function sizeOf(e: PendingSave): number {
  return (e.request.text?.length ?? 0) + (e.request.url?.length ?? 0) + (e.request.title?.length ?? 0) + (e.image?.base64.length ?? 0) + 200;
}

/** Adds one save. The same key twice is one save. `ok: false` means there is no room. */
export function enqueue(queue: PendingSave[], entry: PendingSave): { queue: PendingSave[]; ok: boolean } {
  if (queue.some((e) => e.key === entry.key)) return { queue, ok: true };
  const total = queue.reduce((n, e) => n + sizeOf(e), 0) + sizeOf(entry);
  if (queue.length >= QUEUE_MAX_ITEMS || total > QUEUE_MAX_CHARS) return { queue, ok: false };
  return { queue: [...queue, entry], ok: true };
}

/* ---------------------------------------------------------------- what an answer that is not "saved" means */

/** The answer that ended one attempt to send a save.
    `status` 0: nothing came back. `code`: the core's `error.code`; '' when the answer carries none, which is how an
    answer that is not the core's is told apart (the page of a gateway in front of it, an empty body). A 2xx is here
    only when it is not the core's success (lib/api.ts says how that is told): it has no `code` either.
    `at`: the request it answered, the save itself (POST /v1/items) or one of the picture's requests before it. */
export interface Refusal {
  status: number;
  code: string;
  at: 'asset' | 'save';
}

export type Verdict =
  | 'later' //         nothing came back, or 5xx, or 429: the core, or what stands in front of it, cannot answer now
  | 'not_reached' //   a 2xx that is not the core's success (extension#29): something answered in the core's place,
  //                     and the save never got to the core
  | 'not_core' //      a 4xx without the core's `error.code`: somebody else's answer, which says nothing about the save
  | 'busy' //          409 to the save itself: the core is still working on this very key (it holds it for two minutes)
  | 'unauthorized' //  the core's 401: this device was revoked
  | 'rejected'; //     any other answer of the core: it will never take this save

/** extension#13, extension#14. Only the core's own refusal is final. The status alone tells a 409 apart: the save
    lists no other 409 (the sentence that comes with it follows the language, so it is not compared). */
export function verdict(r: Refusal): Verdict {
  if (r.status === 0 || r.status >= 500 || r.status === 429) return 'later';
  if (!r.code) return r.status >= 200 && r.status < 300 ? 'not_reached' : 'not_core';
  if (r.status === 401) return 'unauthorized';
  if (r.status === 409 && r.at === 'save') return 'busy';
  return 'rejected';
}

/** What a save that was pressed just now does with the answer.
    `queue`: it waits in the queue, as `entry`, and is sent again by itself; `notCore` when it waits because a 2xx
    came back that is not the core's (the sentence then says that KeepEssence cannot be reached right now);
    `gave_up`: the core still answered 409 at BUSY_GIVE_UP_AT (see there);
    `fail`: it is said to be not saved, with the reason. */
export type Pressed = { then: 'queue'; entry: PendingSave; notCore?: true } | { then: 'unauthorized' } | { then: 'gave_up' } | { then: 'fail' };

export function onDirect(entry: PendingSave, r: Refusal, now: number): Pressed {
  const v = verdict(r);
  if (v === 'later') return { then: 'queue', entry: r.status === 0 ? entry : { ...entry, reached: true } };
  /* never "saved", and never dropped: it was not the core that said 2xx (extension#29) */
  if (v === 'not_reached') return { then: 'queue', entry: { ...entry, reached: true }, notCore: true };
  if (v === 'busy') {
    const kept = afterBusy(entry, now);
    return kept ? { then: 'queue', entry: { ...kept, reached: true } } : { then: 'gave_up' };
  }
  if (v === 'unauthorized') return { then: 'unauthorized' };
  return { then: 'fail' }; // the core refused it; or a 4xx that is not the core's: one just pressed is not hidden in the queue
}

/** What a save that waits in the queue does with the answer. Somebody else's answer never removes it.
    `reason`: what the core said, kept only with its refusal. The sentence that comes with a 409 is not kept: it is
    about the request and its key, and is never shown. */
export function onReplay(r: Refusal, reason: string): SendOutcome {
  const v = verdict(r);
  if (v === 'later' || v === 'not_core' || v === 'not_reached') return r.status === 0 ? { kind: 'later' } : { kind: 'later', reached: true };
  if (v === 'unauthorized') return { kind: 'unauthorized' };
  if (v === 'busy') return { kind: 'busy' };
  return { kind: 'rejected', reason };
}

/** True when a save in the queue waits because KeepEssence was reached and could not take it just now: then the
    queue does not wait for the network or for this browser to be connected, and nothing should say so. */
export const waitsForCore = (queue: PendingSave[] | undefined): boolean => !!queue?.some((e) => e.reached === true);

const unreached = (e: PendingSave): PendingSave => {
  if (!e.reached) return e;
  const { reached: _, ...rest } = e;
  return rest;
};

/* ---------------------------------------------------------------- 409: the core is still working on this key */

/** The core holds a key it is working on for two minutes: a save answered 409 is not sent again sooner (sooner is
    409 again). */
export const BUSY_WAIT_MS = 2 * 60 * 1000;
/** So that one save does not wait for ever: at the sixth 409 in a row it is given up and said to be not saved.
    Five waits of two minutes lie between the first and the sixth, so that is ten minutes at the least. */
export const BUSY_GIVE_UP_AT = 6;

/** The save to keep after one more 409, marked with when it may go again; null when it is given up. */
export function afterBusy(entry: PendingSave, now: number): PendingSave | null {
  const times = (entry.busy?.times ?? 0) + 1;
  return times >= BUSY_GIVE_UP_AT ? null : { ...entry, busy: { times, until: now + BUSY_WAIT_MS } };
}

/* ---------------------------------------------------------------- sending what waits */

export type SendOutcome =
  | { kind: 'done' } //          the core answered: saved or duplicate (its own answer, as lib/api.ts tells it)
  | { kind: 'later'; reached?: true } // no answer; or (`reached`) the core is busy or the answer is not the core's: keep it and stop for now
  | { kind: 'busy' } //          the core is still working on this key: keep it, not before two minutes
  | { kind: 'unauthorized' } //  the device was revoked: keep it and stop
  | { kind: 'rejected'; reason: string }; // the core will never take it: drop it and say why

/** A queued save that ended without being saved: the core refused it (`reason`: what the core said), or it was
    given up (`gaveUp`) because the core still answered 409 at BUSY_GIVE_UP_AT. A save given up carries no reason
    of the core's: what is said about it is this extension's own sentence. */
export type Ended = { entry: PendingSave; reason: string; gaveUp?: undefined } | { entry: PendingSave; gaveUp: true };

export interface FlushReport {
  remaining: PendingSave[];
  sent: number;
  rejected: Ended[];
  stopped: 'empty' | 'later' | 'unauthorized';
  /** With `stopped: 'later'`, when the first save left is waiting out the core's two minutes: the time it may go again. */
  notBefore?: number;
}

/** Sends the queue oldest first. Stops at the first save that cannot go out now, so order is kept: a save that waits
    out a 409 is not sent before its time, and the ones behind it wait with it. */
export async function flush(queue: PendingSave[], send: (e: PendingSave) => Promise<SendOutcome>, now: () => number = Date.now): Promise<FlushReport> {
  const report: FlushReport = { remaining: [], sent: 0, rejected: [], stopped: 'empty' };
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i]!;
    if (entry.busy && entry.busy.until > now()) {
      report.remaining = queue.slice(i);
      report.stopped = 'later';
      report.notBefore = entry.busy.until;
      return report;
    }
    const out = await send(entry);
    if (out.kind === 'done') report.sent++;
    else if (out.kind === 'rejected') report.rejected.push({ entry, reason: out.reason });
    else if (out.kind === 'busy') {
      const kept = afterBusy(entry, now());
      if (!kept) {
        report.rejected.push({ entry, gaveUp: true });
        continue;
      }
      report.remaining = [{ ...kept, reached: true }, ...queue.slice(i + 1)];
      report.stopped = 'later';
      report.notBefore = kept.busy!.until;
      return report;
    } else {
      /* what the wait is for now is kept with the save: something answered (`reached`), or the network and the
         connection, for which every save left waits alike */
      report.remaining = out.kind === 'later' && out.reached ? [{ ...entry, reached: true }, ...queue.slice(i + 1)] : queue.slice(i).map(unreached);
      report.stopped = out.kind;
      return report;
    }
  }
  return report;
}
