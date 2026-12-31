/* Saves that have not reached the core yet: the browser was offline, it is not connected, or the core could
   not answer just now. Pure: the caller keeps the list in chrome.storage.local. */
import { selectionOf } from './items.ts';
import { asCarried, carried } from './key.ts';
import type { PendingSave, SaveResult } from './types.ts';

export const QUEUE_MAX_ITEMS = 100;
/** chrome.storage.local holds about 10 MB; leave room for the rest. */
export const QUEUE_MAX_CHARS = 6 * 1024 * 1024;

/** How many characters `x` is when it is a text; 0 when it is anything else. */
const chars = (x: unknown): number => (typeof x === 'string' ? x.length : 0);

/** About how much room a save takes in what is stored: the characters of its text, its address, its title and its
    picture, and 200 for the rest.
    extension#87: a part that is not a text counts nothing, whatever it is, and nothing is thrown over it. An entry
    whose picture is not a picture (a record without `base64`, a text, true) made this throw, and a save that was
    pressed while such an entry waited could not be put in the queue. The extension never queues such an entry. */
export function sizeOf(e: PendingSave): number {
  const image = e.image as { base64?: unknown } | null | undefined;
  return chars(e.request.text) + chars(e.request.url) + chars(e.request.title) + chars(image?.base64) + 200;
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

/** extension#13, extension#14. Only the core's own refusal is final by itself. The status alone tells a 409 apart:
    the save lists no other 409 (the sentence that comes with it follows the language, so it is not compared).
    extension#33: what becomes of a queued save that somebody else keeps answering is in `flush`; whether the core
    can be reached at all is told by `coreAnswered`, with this. */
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
  /* never "saved", and never dropped: it was not the core that said 2xx (extension#29). extension#33: this is the
     first answer of that kind this save got; its ten minutes run from now only when the core can be reached now,
     which the caller finds out (`coreAnswered`) before it keeps the time (`heldUpSince`) */
  if (v === 'not_reached') return { then: 'queue', entry: { ...entry, reached: true }, notCore: true };
  if (v === 'busy') {
    const kept = afterBusy(entry, now);
    return kept ? { then: 'queue', entry: { ...kept, reached: true } } : { then: 'gave_up' };
  }
  if (v === 'unauthorized') return { then: 'unauthorized' };
  return { then: 'fail' }; // the core refused it; or a 4xx that is not the core's: one just pressed is not hidden in the queue
}

/** What a save that waits in the queue does with the answer. Somebody else's answer does not remove it by itself:
    extension#33, when the core can be reached at that look, it is kept in its place, the saves behind it are sent
    past it, and it is ended only when it is answered so again ten minutes after the first time (`flush`,
    NOT_CORE_GIVE_UP_MS) and a save has reached the core since (extension#110, `CoreSaves`); when the core cannot
    be reached, the look stops there, as it did before.
    `reason`: what the core said, kept only with its refusal. The sentence that comes with a 409 is not kept: it is
    about the request and its key, and is never shown. Nor is anything that came with somebody else's answer. */
export function onReplay(r: Refusal, reason: string): SendOutcome {
  const v = verdict(r);
  if (v === 'later') return r.status === 0 ? { kind: 'later' } : { kind: 'later', reached: true };
  if (v === 'not_core' || v === 'not_reached') return { kind: 'not_core' };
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

/* ---------------------------------------------------------------- an answer that is not the core's, again and again */

/** extension#33. So that a save which something else keeps answering in the core's place (a 4xx without the core's
    `error.code`, a 2xx that is not the core's success) does not wait for ever, and does not hold up the saves
    behind it: it is ended, and said to be not saved, when it is answered so again this long after the first answer
    of that kind (`notCoreSince`). Ten minutes: the least a save answered 409 waits before it is given up
    (BUSY_GIVE_UP_AT), and made of those two numbers, so there is one ten minutes and not two.
    Only the clock counts, from that first answer on: nothing that answers in between stops it or starts it again.
    It is a floor, not a set time: the save is ended by an answer, so it is sent once more at or after that time,
    and when that answer is the core's (saved, refused, 409) or none at all, it is what that answer makes it.
    A save that gets no answer, a 5xx or a 429 has no such limit.
    And only a save that is held up alone is meant, while the core itself can be reached. When the whole way to the
    core is closed (a network that wants a sign-in first, a gateway that answers everything with its own page),
    every save gets such an answer, and none of them is to be ended for it. So the answer that starts the ten
    minutes and the answer that ends the save each count only at a look (or a press) at which the core was asked
    and answered itself (`coreAnswered`); at any other, the whole queue stops, as it does without a network.
    extension#110: and the save is ended only when the core itself has answered a save since its ten minutes began
    (`CoreSaves`); the core's answer to GET /v1/meta alone does not show that a save gets through. */
export const NOT_CORE_GIVE_UP_MS = (BUSY_GIVE_UP_AT - 1) * BUSY_WAIT_MS;

/** extension#33. Is this the core's own answer? Asked about what came back for GET /v1/meta, the request that needs
    no credential, to find out whether the core can be reached right now. Told as every answer is told here, not in
    a second way: a success of the core's (lib/api.ts says how a 2xx is told to be one), or an answer `verdict`
    takes for the core's (it carries the core's `error.code`, and is neither a 5xx nor a 429). Nothing came back, a
    5xx, a 429, a 2xx that is not the core's success and a 4xx without the core's code do not show that the core
    can be reached. */
export function coreAnswered(r: { ok: true } | { ok: false; status: number; code: string }): boolean {
  if (r.ok) return true;
  const v = verdict({ status: r.status, code: r.code, at: 'save' });
  return v !== 'later' && v !== 'not_core' && v !== 'not_reached';
}

/** When the first answer that was not the core's came for this save: what is kept with it, or `now` when this is
    the first. What is kept there and is not a number is no time, and counts as nothing kept. */
const notCoreSince = (entry: PendingSave, now: number): number => (Number.isFinite(entry.notCoreSince) ? entry.notCoreSince! : now);

/** The save with that time kept with it. For a save that was just pressed, answered by a 2xx that is not the
    core's, while the core can be reached (`onDirect`). */
export const heldUpSince = (entry: PendingSave, now: number): PendingSave => ({ ...entry, notCoreSince: notCoreSince(entry, now) });

/* ---------------------------------------------------------------- has a save reached the core since? */

/** extension#110. GET /v1/meta answered by the core shows that a GET gets through. It does not show that a save
    does: what stands in front may let every GET pass and answer every POST with its own page. Then every queued
    save is answered by something that is not the core while the core answers GET /v1/meta, each of them looks like
    a save that is held up alone, and ten minutes later the whole queue was ended and its content gone.
    So one more thing has to be true before a save is ended for it (`flush`): since the answer that started its ten
    minutes, the core itself has answered a save, any save. One moment is kept for that, by the caller (the worker,
    as `lastCoreSaveAt`): when a save last got the core's own answer, at a press or at a look at the queue.
    `last`: that moment as it is kept. What is kept there and is not a number is no moment, and neither is one that
    lies ahead of the clock: nothing then shows that a save reached the core.
    `reached`: called at the end of a look at which the core itself answered a save, once, with the moment to keep:
    the end of that look, so it is not earlier than any time that look kept with a save. */
export interface CoreSaves {
  last?: number;
  reached?: (at: number) => void;
}

/** extension#110. Was it the core itself that answered this save: it saved it, or it refused it? Its own 409 and
    its own 401 are refusals of its own too. No answer, a 5xx, a 429 and an answer that is not the core's are not
    (`verdict` tells them apart, as everywhere here). */
export const fromCore = (out: SendOutcome): boolean => out.kind === 'done' || out.kind === 'rejected' || out.kind === 'busy' || out.kind === 'unauthorized';

/** The same, asked about what came back for a save that was just pressed (background.ts, `deliver`). */
export const coreAnsweredSave = (a: Answer): boolean => a.kind === 'answered' || fromCore(onReplay(a, a.reason));

/* ---------------------------------------------------------------- the selection of a page that was saved before */

/** What is put after the key of a page's save to make the key of its selection's own save (`selectionLeft`). */
export const SELECTION_KEY = ':selection';

/** extension#39, extension#41. The button and the key save the page with the selection in it. A page that was saved
    before is answered "already saved" and the core adds nothing of that request, the selection neither. The
    selection is then saved by itself: this is that save, or null when there is none to make (the page was saved
    just now, with the selection in it; or the save is not a page with a selection).
    This is the one place that decides it, for a press that is answered at once (background.ts, `deliver`) and for
    a save that waited in the queue and is sent again (`replay`).
    Its key is the page's key and `SELECTION_KEY` after it, and nothing else goes into it. The page's key is made
    when the button is pressed and never changes when the page is sent again, so however often one press is sent,
    its selection goes out under one key, and the core keeps one item for a key (it answers the first answer again
    for seven days). A press made again has a new key, and so has its selection. A key is a UUID, 36 characters;
    with what is put after it, 46: the contract takes 8 to 128.
    extension#100: how the two are put together is in `keyOfSelection`, for the one kind of page's key with which
    no request can be made once `SELECTION_KEY` stands after it. */
export function selectionLeft(page: PendingSave, answer: SaveResult): PendingSave | null {
  const request = answer.status === 'duplicate' ? selectionOf(page.request) : null;
  return request ? { key: keyOfSelection(page.key), request, at: page.at } : null;
}

/** extension#100. The key of a selection's own save, from its page's key: the page's key as it is stored and
    `SELECTION_KEY` after it, as it always was, wherever a request can be made with that text. It may have gone
    out under that text before, so it is the same text, letter for letter: under another the core would keep the
    selection a second time. That holds also where the page's key ends in a blank or a tab, which then stands in
    the middle of the selection's key and is sent so.
    One kind of page's key is different. The page's own request goes out under the page's key as the head carries
    it: the browser takes the tabs, blanks, line feeds and carriage returns off its two ends. So a page's key that
    ends in a line feed or a carriage return does go out, and is answered. With `SELECTION_KEY` after it, that
    line break stands in the middle, and with such a text the browser makes no request (lib/key.ts, `carried`):
    `fetch` ended before anything was sent, which is taken for no answer, to be tried again later. The page was
    answered "already saved" at every look, its selection was never sent, and the page stayed at the head of the
    queue with every save behind it. Nothing was said.
    There, and only there, the selection's key is made of the page's key as the page went out under it
    (`asCarried`: without those ends) and `SELECTION_KEY`. No request was ever made with the text that stood
    there before, so the core keeps nothing under it, and the key that stands there now cannot make a second item
    of one selection. The page's key is not touched, here or in what is stored: the page went out under it.
    It is still made of the page's key and of nothing else, and the runtime says the same of the same text every
    time, so one press still has one key for its selection however often it is sent.
    A page under a key no request can be made with at all does not come here: its own request is never answered,
    and the read of the queue gives such a save a new key before it is sent (extension#98). Asked all the same,
    `asCarried` hands such a key back as it is, so the selection's key is what it always was, and nothing is
    thrown. Nor does it come here when the runtime cannot be asked: then `carried` says yes to every text.
    The extension never writes a key with anything at its ends; this is for what is stored all the same. */
const keyOfSelection = (page: string): string => {
  const whole = `${page}${SELECTION_KEY}`;
  return carried(whole) ? whole : `${asCarried(page)}${SELECTION_KEY}`;
};

/* ---------------------------------------------------------------- sending what waits */

export type SendOutcome =
  | { kind: 'done' } //          the core answered: saved or duplicate (its own answer, as lib/api.ts tells it)
  | { kind: 'later'; reached?: true } // no answer; or (`reached`) a 5xx or a 429: keep it and stop for now, with every save behind it
  | { kind: 'busy' } //          the core is still working on this key: keep it, not before two minutes; the saves behind it go on
  | { kind: 'not_core' } //      what answered is not the core (extension#33): keep it; with the core reachable the saves behind it go on, else the look stops
  | { kind: 'unauthorized' } //  the device was revoked: keep it and stop
  | { kind: 'rejected'; reason: string }; // the core will never take it: drop it and say why

/** A queued save that ended without being saved: the core refused it (`reason`: what the core said); or it was
    given up (`gaveUp`) because the core still answered 409 at BUSY_GIVE_UP_AT; or (extension#33, `notCore`) what
    answered it was still not the core NOT_CORE_GIVE_UP_MS after the first answer of that kind. The last two carry
    no reason of the core's: what is said about them is this extension's own sentence. */
export type Ended =
  | { entry: PendingSave; reason: string; gaveUp?: undefined; notCore?: undefined }
  | { entry: PendingSave; gaveUp: true }
  | { entry: PendingSave; notCore: true; gaveUp?: undefined };

export interface FlushReport {
  /** The saves that are still to be saved, in the order they were in. */
  remaining: PendingSave[];
  sent: number;
  rejected: Ended[];
  /** `later`: something is left that is sent again by itself. `unauthorized`: this device was revoked. */
  stopped: 'empty' | 'later' | 'unauthorized';
  /** With `stopped: 'later'`, when a save that was passed over is waiting out the core's two minutes: the time it
      may go again (the soonest, when there are several). */
  notBefore?: number;
}

/** What came back for one save that was sent: the core's answer, or what ended the attempt (`Refusal`) with the
    reason to show if it comes to saying that it was not saved. */
export type Answer = { kind: 'answered'; result: SaveResult } | ({ kind: 'refused'; reason: string } & Refusal);

/** extension#41. One queued save is sent again. When it is a page with a selection and the core answers "already
    saved", the selection is sent after it, by itself (`selectionLeft`), and the queued save is done only when that
    one was answered too. Until then it stays in the queue as it is, by the queue's own rules (`onReplay`, `flush`):
    the next time, the page goes out again under its key, is answered the same, and the selection goes out again
    under its own. So whatever happens between the two (no answer, a busy core, a worker that is stopped), nothing
    is lost and nothing is saved twice. A selection that the core refuses ends the queued save as any refusal does.
    When the selection was answered, nothing is said, whatever the answer was: a queued save that is answered is
    silent, and nobody pressed anything now, so no page is looked at (decided on extension#41). The text is in
    "Today". */
export async function replay(entry: PendingSave, send: (e: PendingSave) => Promise<Answer>): Promise<SendOutcome> {
  const page = await send(entry);
  if (page.kind !== 'answered') return onReplay(page, page.reason);
  const selection = selectionLeft(entry, page.result);
  if (!selection) return { kind: 'done' };
  const own = await send(selection);
  return own.kind === 'answered' ? { kind: 'done' } : onReplay(own, own.reason);
}

/** Sends the queue oldest first, each save once at the most. A save that is not done with at this look stays where
    it is in the order; what becomes of the saves behind it depends on what holds it up.
    What holds up every save alike stops the look there, and that save and all behind it stay as they are: nothing
    came back, the core or what stands in front of it cannot answer now (5xx, 429), or this device was revoked.
    extension#33: what holds up that one save only does not. It is passed over, and the look goes on with the saves
    behind it, each under its own key as before:
    - a save that waits out a 409 is not sent before its time, and one that is answered 409 now waits its two
      minutes (or is given up at BUSY_GIVE_UP_AT); the ones behind it no longer wait with it;
    - a save that is answered by something that is not the core, while the core itself can be reached, is kept, with
      the time of the first answer of that kind, and is sent again at the next look, as often as before. Answered so
      again NOT_CORE_GIVE_UP_MS after that time or later, it is ended (`Ended`, `notCore`), when a save has reached
      the core since (extension#110, below).
    Before, such a save stopped the look, and while the same answer came for it, nothing behind it was ever sent.
    `coreReached` finds out whether the core can be reached now (the caller asks it GET /v1/meta). It is asked when
    a save was answered by something that is not the core, once a look at the most: the first answer stands for the
    rest of the look. When the core cannot be reached, the answer says nothing about that one save: the whole way
    is closed, the look stops there as it does for a 5xx, no time is kept and nothing is ended, so that at most two
    requests go out at such a look, however many saves wait. Without `coreReached` nothing shows that the core can
    be reached.
    extension#110: and a save whose ten minutes are over is ended only when the core itself has answered a save
    since the answer that started them (`CoreSaves`): at this look, wherever in the order that save stands, or
    before it, by the moment the caller keeps (`saves.last`, not earlier than the save's own time). So it is decided
    when the look is over, not when the save is answered. When no save has reached the core since, this look does
    not end it: it stays where it is, with its time, is passed over as before, and is sent again at every look; the
    first look at which the two are true ends it, as it was ended before. With GET /v1/meta answered by the core and
    every save by something else, nothing is ended however long it lasts, and once the saves get through all of
    them are saved. Without `saves` nothing shows that a save ever reached the core but what this look sees. */
export async function flush(
  queue: PendingSave[],
  send: (e: PendingSave) => Promise<SendOutcome>,
  now: () => number = Date.now,
  coreReached: () => Promise<boolean> = async () => false,
  saves: CoreSaves = {},
): Promise<FlushReport> {
  const report: FlushReport = { remaining: [], sent: 0, rejected: [], stopped: 'empty' };
  let core: Promise<boolean> | undefined;
  const reached = (): Promise<boolean> => (core ??= coreReached().catch(() => false));
  /* the saves that were passed over, in their order; and the soonest time one of them that waits out a 409 may go */
  const passed: PendingSave[] = [];
  let soonest: number | undefined;
  const waitsUntil = (until: number): void => {
    soonest = soonest === undefined ? until : Math.min(soonest, until);
  };
  /* extension#110: whether the core itself answered a save at this look; and the saves whose ten minutes are over,
     each as it is kept if it waits on (`kept`, among `passed`), as it is ended if it does not, and where it then
     stands among the saves that ended at this look (`place`: in the order they were sent, as before) */
  let coreSaved = false;
  const due: { kept: PendingSave; since: number; ended: Ended; place: number }[] = [];
  /** The look is over, with every save sent or with the look stopped: the moment is handed to the caller, and the
      saves whose ten minutes are over are ended or left to wait. */
  const settle = (): void => {
    const end = now();
    if (coreSaved) saves.reached?.(end);
    const last = Number.isFinite(saves.last) && saves.last! <= end ? saves.last! : undefined;
    let ended = 0;
    for (const d of due) {
      if (!coreSaved && !(last !== undefined && last >= d.since)) continue;
      passed.splice(passed.indexOf(d.kept), 1);
      report.rejected.splice(d.place + ended++, 0, d.ended);
    }
  };
  for (let i = 0; i < queue.length; i++) {
    const entry = queue[i]!;
    if (entry.busy && entry.busy.until > now()) {
      passed.push(entry);
      waitsUntil(entry.busy.until);
      continue;
    }
    let out = await send(entry);
    if (out.kind === 'not_core' && !(await reached())) out = { kind: 'later', reached: true };
    if (fromCore(out)) coreSaved = true;
    if (out.kind === 'done') report.sent++;
    else if (out.kind === 'rejected') report.rejected.push({ entry, reason: out.reason });
    else if (out.kind === 'busy') {
      const kept = afterBusy(entry, now());
      if (!kept) {
        report.rejected.push({ entry, gaveUp: true });
        continue;
      }
      passed.push({ ...kept, reached: true });
      waitsUntil(kept.busy!.until);
    } else if (out.kind === 'not_core') {
      const at = now();
      const since = notCoreSince(entry, at);
      const kept: PendingSave = { ...entry, reached: true, notCoreSince: since };
      passed.push(kept);
      /* its ten minutes are over: whether it is ended is decided when the look is over (`settle`) */
      if (at - since >= NOT_CORE_GIVE_UP_MS) due.push({ kept, since, ended: { entry, notCore: true }, place: report.rejected.length });
    } else {
      settle();
      /* what the wait is for now is kept with the save: something answered (`reached`), or the network and the
         connection, for which every save left waits alike, the ones passed over too */
      report.remaining = out.kind === 'later' && out.reached ? [...passed, { ...entry, reached: true }, ...queue.slice(i + 1)] : [...passed, ...queue.slice(i)].map(unreached);
      report.stopped = out.kind;
      if (out.kind === 'later' && soonest !== undefined) report.notBefore = soonest;
      return report;
    }
  }
  settle();
  if (passed.length) {
    report.remaining = passed;
    report.stopped = 'later';
    if (soonest !== undefined) report.notBefore = soonest;
  }
  return report;
}
