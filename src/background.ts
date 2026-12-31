/* Save to KeepEssence: the toolbar button and its key save the page; the right-click menu saves
   the page, the selection, a link or an image. One press, no popup, and one sentence in the page
   with what the core answered (rules B1, B2).

   - The sentence is put into the page (page.ts). Where a page cannot take it (the browser's own
     pages, the web store) a badge on the button and a system notification say the same words.
   - A queued save that ended without being saved keeps a line on the options page, and the
     button keeps the mark "!", until the user has pressed "Got it" on every line (extension#31).
     A line stays seven days at the most; then it goes by itself, and the mark with the last one
     (extension#73).
   - "Saved" is said only after the core answered. A save that could not leave, or that the core
     could not answer just now (5xx, 429, or 409 while it still works on the same key), is queued
     in chrome.storage.local and the sentence says so; it goes out later, silently. Only the
     core's own refusal ends a save at once (extension#13, extension#14). A queued one that
     something else answers in the core's place, while the core itself can be reached (it is
     asked GET /v1/meta), stays where it is and the ones behind it go out past it; answered so
     again ten minutes after the first time, it is ended and said to be not saved. When the
     core cannot be reached either, the whole queue waits, and nothing is ended (extension#33).
     Nor is it ended while no save has reached the core since its ten minutes began: the
     core's answer to GET /v1/meta does not show that a save gets through (extension#110).
   - A queued page that carried selected text and is answered "already saved" when it goes out:
     the selected text is saved as an item of its own, by the step a press that is answered at
     once takes (extension#39). Nothing is said then, and no page is gone into: nobody pressed
     anything (extension#41).
   - A page that was saved with selected text in it, pressed again with the same text selected
     while it is still open: nothing is sent, and the sentence says that both were saved before.
     What is remembered for that is a number made of the text, in memory only, of use only while
     that page is open (extension#45; lib/remembered.ts).
   - The same save pressed again in the same tab while the first one is under way, its answer not back yet: it
     joins the first. Nothing is sent for it and nothing is said for it; the one sentence answers both. Once the
     first has ended, however it ended, the next press is a press as ever (extension#114; lib/underway.ts).
   - Text that looks like a password is asked about first (rule B4), with the patterns the core
     served at GET /v1/meta.
   - This is a save-only device: nothing the user saved is ever read back (rule B11).

   Runs as a service worker, so nothing here lives in memory across events. The one thing that is only in the
   worker's memory, which saves are under way (`once`), is of no use to a worker that starts again: the saves it
   held went with the worker that was stopped. */
import { LIMITS, SAVE_MESSAGES } from './generated/contract.ts';
import { bareQueue, bareRequest } from './lib/address.ts';
import * as api from './lib/api.ts';
import { imageFrames } from './lib/frames.ts';
import { bytesOf, prepareImage } from './lib/image.ts';
import { imageAsLink, menuTarget, MENUS, nameOf, pageProblem, pageRequest, type Entry, type MenuInfo, type NoSave } from './lib/items.ts';
import { keyed } from './lib/key.ts';
import { closed, langOf, led, sentence, sentenceInstead, toneOf, type Outcome, type Said, type Tone } from './lib/messages.ts';
import { keptAt, lineOf, withLine, withoutLine } from './lib/notsaved.ts';
import { coreAnswered, coreAnsweredSave, enqueue, flush, heldUpSince, onDirect, replay, selectionLeft, type Answer, type Ended, type Refusal } from './lib/queue.ts';
import { arrived, known, markOf, openOnly, savedWith, waiting, type Mark, type RememberedByTab } from './lib/remembered.ts';
import { secretLike } from './lib/secret.ts';
import { mayReach, read, remove, serverAddress, write } from './lib/store.ts';
import type { Meta, NotSaved, PendingSave, SaveRequest } from './lib/types.ts';
import { sameSave, underWay } from './lib/underway.ts';
import { grabImage, readSelection, showToast, type ToastOptions } from './page.ts';

const t = (name: string, subs?: string | string[]) => chrome.i18n.getMessage(name, subs) || name;
/* the language of the catalogue the browser picked, so the core's sentences and this extension's own words always match */
const lang = () => langOf(chrome.i18n.getMessage('lang'));

const META_FRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 20000;
/** extension#30. The one alarm this extension sets: its name, and how far ahead it is set (`wakeLater`). */
const WAKE = 'ke-queue';
const WAKE_MS = 30000;
const RAW_IMAGE_MAX = 25 * 1024 * 1024;
const ASK_MS = 45000;

/* ---------------------------------------------------------------- the shared rules */

async function fetchMeta(server: string): Promise<Meta | null> {
  const r = await api.getMeta({ server, lang: lang() });
  if (!r.ok || !r.data?.shared_rules) return null;
  await write({ meta: { server, at: Date.now(), meta: r.data } });
  return r.data;
}

/** The rules the core last served; fetched now when there are none yet. */
async function meta(server: string): Promise<Meta | null> {
  const { meta: cached } = await read('meta');
  if (cached && cached.server === server) {
    if (Date.now() - cached.at > META_FRESH_MS) void fetchMeta(server);
    return cached.meta;
  }
  return fetchMeta(server);
}

const limit = (m: Meta | null, name: keyof typeof LIMITS): number => {
  const v = Number(m?.limits?.[name]);
  return Number.isFinite(v) && v > 0 ? v : LIMITS[name];
};

/* ---------------------------------------------------------------- telling the user */

const SHOW_MS: Record<Tone, number> = { saved: 3000, duplicate: 3000, queued: 6000, failed: 6000, ask: ASK_MS };
const BADGE: Record<Tone, string> = { saved: '✓', duplicate: '✓', queued: '…', failed: '!', ask: '?' };
/** How long a mark that says one sentence stays on the button. */
const MARK_MS = 5000;

const markColours = async (on: { tabId?: number }): Promise<void> => {
  await chrome.action.setBadgeBackgroundColor({ color: '#0B0B0B', ...on });
  await chrome.action.setBadgeTextColor({ color: '#FFFFFF', ...on });
};

/** extension#31. The mark the whole button has while nothing else is being said on it: "!" as long as a save that
    ended without being saved still has its line on the options page (lib/notsaved.ts), nothing otherwise. It is put
    there when the lines change and whenever the worker wakes: a browser that starts again has no mark left. A mark
    that says one sentence (`elsewhere`) stands in its place for its five seconds, on the whole button or on one tab,
    and then this one is back.
    extension#73: a change of the lines that is under way is written first, and then the mark is looked at. So when
    the worker starts and takes out the lines that have been there seven days (`tidy`), the mark is put back from
    what is left: with the last line gone there is no mark. */
async function standing(): Promise<void> {
  await lines;
  const { notSaved = [] } = await read('notSaved');
  try {
    if (notSaved.length) await markColours({});
    await chrome.action.setBadgeText({ text: notSaved.length ? BADGE.failed : '' });
  } catch {
    /* the browser is closing */
  }
}

async function toast(tabId: number | undefined, o: ToastOptions): Promise<boolean> {
  if (tabId == null) return false;
  try {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, func: showToast, args: [o] });
    return r?.result === true;
  } catch {
    return false; // a page extensions may not touch
  }
}

/** Where the page cannot show the sentence: a badge on the button and a system notification. */
async function elsewhere(tabId: number | undefined, tone: Tone, text: string): Promise<void> {
  const on = tabId != null ? { tabId } : {};
  try {
    await markColours(on);
    await chrome.action.setBadgeText({ text: BADGE[tone], ...on });
    /* Its time over, the button says what it said before. A tab's own mark is taken away, not set to '': an empty
       mark of the tab's own would hide the whole button's "!" on that tab (extension#31). The whole button's goes
       back to the mark that stays. */
    setTimeout(() => void (tabId != null ? chrome.action.setBadgeText({ tabId }).catch(() => {}) : standing()), MARK_MS);
  } catch {
    /* the tab is gone */
  }
  try {
    await chrome.notifications.create({ type: 'basic', iconUrl: chrome.runtime.getURL('icons/128.png'), title: t('ext_short_name'), message: text });
  } catch {
    /* notifications are off: the badge is what is left */
  }
}

async function say(tabId: number | undefined, tone: Tone, text: string): Promise<void> {
  if (!(await toast(tabId, { tone, text, ms: SHOW_MS[tone] }))) await elsewhere(tabId, tone, text);
}

async function tell(tabId: number | undefined, o: Outcome, server?: string, said?: Said): Promise<void> {
  const { meta: cached } = await read('meta');
  const rules = cached && (!server || cached.server === server) ? cached.meta.shared_rules : undefined;
  await say(tabId, toneOf(o), sentenceInstead(o, lang(), rules, SAVE_MESSAGES, said));
}

const fail = (tabId: number | undefined, why: string, server?: string, said?: Said) => tell(tabId, { type: 'failed', reason: t(why) }, server, said);

/* ---------------------------------------------------------------- sending one save */

/** `refused`: the answer that ended the attempt (lib/queue.ts says what each one means), and the reason to show
    if it comes to saying that it was not saved: the core's sentence, closed as a sentence is (lib/messages.ts,
    `closed`); or, when the answer gave none, this extension's own words for that. extension#44: those words do not
    show the status; a person can do nothing with the number. */
type Sent = Answer; // the shape is the queue's (lib/queue.ts): a save that waits is sent by the same function

const refused = (r: { status: number; code: string; message: string }, at: Refusal['at']): Sent => ({
  kind: 'refused',
  status: r.status,
  code: r.code,
  at,
  reason: closed(r.message) || t('why_status'),
});

/** Uploads the image when there is one, then saves the item. Always with the save's own
    Idempotency-Key, so sending it twice is one item. */
async function send(conn: api.Conn, entry: PendingSave): Promise<Sent> {
  let request = entry.request;
  if (entry.image) {
    const img = entry.image;
    const ticket = await api.requestUpload(conn, img.sha256, img.bytes, img.content_type);
    if (!ticket.ok) return refused(ticket, 'asset');
    if (ticket.data.status === 'upload') {
      /* the core answered, and what it said cannot be acted on: final, as before (the code is this client's own word) */
      if (!ticket.data.upload_url) return { kind: 'refused', status: 200, code: 'no_upload_url', at: 'asset', reason: t('why_status') };
      /* extension#87: the picture's bytes cannot be made from what is stored (lib/image.ts, `bytesOf`; the extension
         never queues such a picture). Final too, and nothing is thrown: the save is said to be not saved, with the
         words for a picture that cannot be read, and the saves behind it in the queue go out. */
      const bytes = bytesOf(img);
      if (!bytes) return { kind: 'refused', status: 200, code: 'no_bytes', at: 'asset', reason: t('why_image') };
      const put = await api.uploadBytes(conn, ticket.data.upload_url, new Blob([bytes], { type: img.content_type }), img.content_type);
      if (!put.ok) return refused(put, 'asset');
      const done = await api.completeUpload(conn, ticket.data.asset_id);
      if (!done.ok) return refused(done, 'asset');
    }
    /* `stored`: the same bytes are already there. `over_quota`: nothing is uploaded, and the save below is refused
       (400): the core's sentence, shown after "Not saved:", says that the storage has no room. */
    request = { ...request, asset_id: ticket.data.asset_id };
  }
  const r = await api.saveItem(conn, request, entry.key);
  return r.ok ? { kind: 'answered', result: r.data } : refused(r, 'save');
}

/* ---------------------------------------------------------------- the queue */

/** extension#93. A new key for a save that waits, or a line that is kept, without one (lib/key.ts): made as the
    key of a save that is pressed is made (`newSave`). */
const newKey = (): string => crypto.randomUUID();

let chain: Promise<unknown> = Promise.resolve();
/** One change to the stored queue at a time.
    extension#81: whenever the queue is read here it is read as it is to wait (lib/address.ts, `bareQueue`): a save
    that was queued with a `user:password@` part in its address, by a version before that was taken out, is without
    it. What is written is that, so the part goes out of what is stored too, and it is gone before the save is sent
    again. Nothing is written when no save had it.
    extension#93: and every save in it has a key (lib/key.ts, `keyed`): one that has none, an empty one, or one
    that is not a text, is given a new one, as a save that is pressed is given its key. When a key was given, the
    queue is written at once, before `change` is handed it, so before any save is sent: the key is in what is
    stored before a save goes out under it, and the save has that one key the next time it is read. That one
    write holds everything the read changed (the part taken out of an address, an entry that is not a save left
    out, the keys). A write that fails ends the change there: `change` is not called, nothing is sent, and the
    next read gives the save another key, which is the first it goes out under. What `change` hands back is
    written after it, as before, when it is another list than the one that is stored by then.
    extension#98: a save whose key is a text no request can be made with (lib/key.ts, `carried`: a line feed, a
    carriage return or NUL in it, or a character above U+00FF) is given a new key at the same place and in the
    same way, so it is written before it is sent too. No request ever went out under the key it had: `fetch`
    ended before anything was sent, which was taken for no answer, and the save stayed at the head of the queue
    with every save behind it. Nothing in this function changed for it.
    extension#103: a save whose key is nothing but tabs, blanks, line feeds and carriage returns (lib/key.ts,
    `goesOut`: a request is made with it, and the head carries nothing of it) is given a new key at the same place
    and in the same way too, so it is written before it is sent. It went out as a save without a key: the core
    refused it, and the selected text of a page the core has already was never sent. With the new key the page
    goes out, and its selected text under that key and ":selection" (lib/queue.ts, `selectionLeft`), which is
    made from the key the page has by then. Nothing in this function changed for it either. */
function withQueue<T>(change: (queue: PendingSave[]) => Promise<{ queue: PendingSave[]; value: T }>): Promise<T> {
  const next = chain.then(async () => {
    const { queue = [] } = await read('queue');
    const bared = bareQueue(queue);
    const waiting = keyed(bared, newKey);
    const given = waiting !== bared;
    if (given) await write({ queue: waiting });
    const out = await change(waiting);
    if (out.queue !== (given ? waiting : queue)) await write({ queue: out.queue });
    return out.value;
  });
  chain = next.catch(() => {});
  return next;
}

/** Puts one save in the queue. false: there is no room, and the caller says so. */
const keep = (entry: PendingSave) =>
  withQueue(async (queue) => {
    const added = enqueue(queue, entry);
    return { queue: added.queue, value: added.ok };
  });

/** extension#81. The queue is read, and nothing else is done (`withQueue`): a save an older version queued with the
    part in its address loses it in what is stored, also while this browser is not connected and nothing is sent.
    Done when the worker starts, when the browser starts and when the extension is installed or updated. */
const tidyQueue = (): Promise<void> => withQueue(async (queue) => ({ queue, value: undefined })).catch(() => {});

let retry: ReturnType<typeof setTimeout> | undefined;
/** Looks at the queue again in a while. `notBefore`: a save in it waits out a 409 until then. Never longer
    than RETRY_MS at a time: the storage calls of each look keep the worker awake while something waits, and a look
    before that time sends nothing. */
function retryLater(notBefore?: number): void {
  clearTimeout(retry);
  const wait = notBefore === undefined ? RETRY_MS : Math.min(RETRY_MS, Math.max(notBefore - Date.now(), 0) + 250);
  retry = setTimeout(() => void flushQueue(), wait);
  wakeLater();
}

/** extension#30. The timer above goes with the worker: once the browser had stopped the worker, nothing looked at
    the queue until something else started one (a press, the options page, the browser starting). So wherever that
    timer is set an alarm is set too, under one name, WAKE_MS ahead; set again, it takes the place of the one before.
    The alarm does one thing: the browser starts a worker for it. A worker that starts looks at the queue, as it
    always did (the last lines of this file), and that look is the alarm's look. The listener (further down, with
    the other listeners) does nothing: a look of its own beside that one would send a save that still waits twice
    in a row. What a look decides, what it says and what it counts are what they were (extension#33, extension#110).
    WAKE_MS is more than RETRY_MS on purpose. While the worker is awake its own timer comes first, and the look it
    starts sets the alarm again from then (here) or takes it away (`wakeNoMore`): the alarm does not fire, and
    nothing is looked at or sent that was not before. Thirty seconds is also what both pages of the browser's
    documentation allow (the page about alarms: at most once a second; the page about the worker's life: no less
    than thirty seconds, from Chrome 120), and the one time that was measured (set with `when`, the alarm started
    a stopped worker about 10 ms after its time, 3 runs of 3). Here the thirty seconds are counted by the browser,
    from when it is asked (`delayInMinutes`), not from this worker's clock.
    Without an alarm (the browser gives none) nothing is lost: the timer, and whatever starts the worker next, are
    what is left, as before. */
function wakeLater(): void {
  try {
    void chrome.alarms.create(WAKE, { delayInMinutes: WAKE_MS / 60000 }).catch(() => {});
  } catch {
    /* no alarm */
  }
}

/** extension#30. Nothing waits: the alarm is taken away. */
function wakeNoMore(): void {
  try {
    void chrome.alarms.clear(WAKE).catch(() => {});
  } catch {
    /* there was none */
  }
}

/** extension#30. An alarm does not outlast the browser: set before the browser was closed, it was gone when the
    browser was open again and never fired (measured, 4 runs of 4), and the browser's documentation says it goes when
    the extension is updated. So when the browser starts, and when the extension is installed or updated, it is set
    again if something waits. The queue is read where it always is (`withQueue`), and nothing of it is changed. */
const wakeAgain = (): Promise<void> =>
  withQueue(async (queue) => {
    if (queue.length) wakeLater();
    return { queue, value: undefined };
  }).catch(() => {});

/** The core still answered 409 at the sixth try, ten minutes or more after the first: the save is given up. What is
    said is this extension's own sentence, not what came with the 409 (that is about the request and its key). It
    names the save (extension#39: `nameOf`), because it is said minutes after the press and mostly outside the page;
    a save that has nothing to be named by gets the sentence without a name. Nothing is put before it, whatever
    save it was: "this page was already saved" belongs to the moment of the press, not to a notification later. */
const gaveUp = (tabId: number | undefined, entry: PendingSave) => {
  const name = nameOf(entry.request);
  return say(tabId, 'failed', name ? t('gave_up_busy', name) : t('gave_up_busy_unnamed'));
};

let lines: Promise<unknown> = Promise.resolve();
/** extension#31. One change to the stored lines at a time; this worker is the only one that writes them (the options
    page asks for a line to be taken away with a message), so a line that is added while another is taken away is
    not lost.
    extension#73: whenever the lines are read here they are read as they are to be kept now (lib/notsaved.ts,
    `keptAt`): without the lines that have been there seven days, and without the `user:password@` part of an
    address that was kept with one. What is written is that, so every change of the lines takes those out of what
    is stored too: a line added, a line taken away with "Got it", and `tidy`, which changes nothing else.
    extension#93: and every line has a key (lib/key.ts, `keyed`): a line that was kept under none, under an empty
    one, or under one that is not a text (by a version that kept the line of a save as it found it) is given a new
    one, each its own. It is written with the rest, so the options page, which shows what is stored, has it on the
    line, and "Got it" on that line takes that line away and no other. */
function withLines(change: (lines: NotSaved[]) => NotSaved[]): Promise<void> {
  const next = lines.then(async () => {
    const { notSaved = [] } = await read('notSaved');
    const out = change(keyed(keptAt(notSaved, Date.now()), newKey));
    if (out !== notSaved) await write({ notSaved: out });
  });
  lines = next.catch(() => {});
  return next;
}

/** extension#73. The lines that have been there seven days are taken out of what is stored, and nothing else is
    changed (`withLines`). Nothing is said: no sentence, no mark of its own, no notification. When the last line
    goes this way, the "!" goes with it, as it does whenever the stored lines change (`standing`, below). There is
    no timer for it (the worker does not live that long, and the one alarm the extension sets is the queue's:
    extension#30):
    it is done when the worker starts, when the browser starts, when the extension is installed or updated, when
    the options page has read a line that is to go, and with every other change of the lines. */
const tidy = (): Promise<void> => withLines((kept) => kept).catch(() => {});

/** A queued save ended without being saved: never quietly. Nobody may be looking at the page it came from by now,
    so it is said where a page cannot show it (the mark on the button and a system notification).
    extension#31: the mark leaves after five seconds and the notification soon after, so the save also keeps a line
    on the options page, written before anything is said (lib/notsaved.ts says which saves and what is kept). A line
    that could not be written does not keep the save from being said.
    extension#33: a save that ended because what answered it was still not the core after ten minutes (`notCore`)
    is said as a save the core refused is, with this extension's own words for a reason: nothing that came with
    somebody else's answer is shown. */
const ended = async (x: Ended, server: string): Promise<void> => {
  const line = lineOf(x, Date.now());
  if (line) await withLines((kept) => withLine(kept, line)).catch(() => {});
  return x.gaveUp ? gaveUp(undefined, x.entry) : tell(undefined, { type: 'failed', reason: x.notCore ? t('why_status') : x.reason }, server);
};

/** extension#33. Can the core be reached right now? It is asked the one thing that needs no credential, and none
    is sent with it: GET /v1/meta. Only the core's own answer says yes (lib/queue.ts, `coreAnswered`). Asked when a
    save was answered by something that is not the core, to tell a save that is held up alone from a way to the
    core that is closed for every save. */
const coreAnswers = async (server: string): Promise<boolean> => coreAnswered(await api.getMeta({ server, lang: lang() }));

/** extension#110: when a save last got the core's own answer, saved or refused by it, at a press or at a look at
    the queue (lib/queue.ts, `CoreSaves`). A time and nothing else: nothing of a save is in it. It is kept in memory
    for as long as the browser runs, as what waits for an answer is (`ask`), so nothing is added to what this
    extension writes to disk. When the browser starts again there is no moment until a save reaches the core, and
    until then no save that is held up is ended. A moment that cannot be read or kept is no moment. */
const lastCoreSave = (): Promise<number | undefined> =>
  chrome.storage.session.get('lastCoreSaveAt').then(
    (kept) => (kept as { lastCoreSaveAt?: number }).lastCoreSaveAt,
    () => undefined,
  );
const coreSavedAt = (at: number): Promise<void> => chrome.storage.session.set({ lastCoreSaveAt: at }).catch(() => {});

/* ---------------------------------------------------------------- the passage a page was saved with */

/** extension#45: what is remembered of the pages that were saved with selected text in them (lib/remembered.ts):
    for a tab, numbers made of the page that is loaded in it and of the passage. Never the passage. It is kept in
    memory for as long as the browser runs, as what waits for an answer is (`ask`), so nothing is added to what
    this extension writes to disk. What cannot be read is nothing remembered. */
const remembered = (): Promise<RememberedByTab> =>
  chrome.storage.session.get('savedWith').then(
    (kept) => (kept as { savedWith?: RememberedByTab }).savedWith ?? {},
    () => ({}),
  );

let remembering: Promise<unknown> = Promise.resolve();
/** One change at a time to what is remembered: a press and a look at the queue may both come to it. Written only
    when `change` hands back another record than the one that was read. Nothing is thrown: what cannot be kept is
    not remembered, and the save goes on as it always did. */
function withRemembered(change: (all: RememberedByTab) => RememberedByTab | Promise<RememberedByTab>): Promise<void> {
  const next = remembering.then(async () => {
    const all = await remembered();
    const out = await change(all);
    if (out !== all) await chrome.storage.session.set({ savedWith: out });
  });
  remembering = next.catch(() => {});
  return next.catch(() => {});
}

/** extension#45. A save that waited is sent, and when the core answered it, what is remembered follows: a page
    that waited with selected text in it and is answered "saved" was saved with that text, as one that is answered
    at the press is (`deliver`). Only what is kept in memory under the key of that save changes. Nothing is said,
    no page is gone into and the browser is asked about no tab, as on all of this path (extension#41). */
const sendWaiting = async (conn: api.Conn, entry: PendingSave): Promise<Sent> => {
  const sent = await send(conn, entry);
  if (sent.kind === 'answered') await withRemembered((all) => arrived(all, entry.key, sent.result.status === 'saved'));
  return sent;
};

/** Sends what is waiting, silently. Only a save that ended without being saved is spoken about.
    extension#41: a queued page that carried selected text and is answered "already saved" has that text sent
    after it, as an item of its own (lib/queue.ts, `replay`). That is silent too, whatever the core answers, and
    nothing on this path goes into a page or asks the browser about one: nobody pressed anything, and a page is
    only ever gone into after a press.
    extension#45: each save goes out through `sendWaiting`, which keeps what is remembered in step with the core's
    answer.
    extension#110: the look is handed the moment a save last got the core's own answer (`lastCoreSave`), and
    when the core itself answered a save at this look, the moment the look hands back is kept in its place, before
    what is left of the queue is written (lib/queue.ts, `CoreSaves`). No request is made for it. */
async function flushQueue(): Promise<void> {
  const server = await serverAddress();
  const { credential } = await read('credential');
  if (!credential) return;
  const conn: api.Conn = { server, lang: lang(), credential };
  let coreSaveAt: number | undefined;
  const report = await withQueue(async (queue) => {
    if (!queue.length) return { queue, value: null };
    const r = await flush(queue, (entry) => replay(entry, (e) => sendWaiting(conn, e)), Date.now, () => coreAnswers(server), { last: await lastCoreSave(), reached: (at) => (coreSaveAt = at) });
    if (coreSaveAt !== undefined) await coreSavedAt(coreSaveAt);
    return { queue: r.remaining, value: r };
  });
  /* extension#30: nothing waits any more (the queue was empty, or this look sent the last of it): no alarm */
  if (!report || !report.remaining.length) wakeNoMore();
  if (!report) return;
  for (const x of report.rejected) await ended(x, server);
  if (report.stopped === 'unauthorized') await remove('credential', 'device');
  if (report.stopped === 'later') retryLater(report.notBefore);
}

/* ---------------------------------------------------------------- saving */

async function notConnected(tabId: number | undefined, entry: PendingSave, server: string, said?: Said): Promise<void> {
  if (await keep(entry)) await say(tabId, 'queued', led(said, said?.waiting ? `${t('not_connected')} ${said.waiting}` : t('not_connected')));
  else await fail(tabId, 'why_queue_full', server, said);
  await chrome.runtime.openOptionsPage(); // the user just pressed: this is where connecting happens
}

/** A save that could not go out now: it waits in the queue and the sentence says so; it is sent again by itself.
    `notCore`: a 2xx came back that is not the core's answer (extension#29).
    `mark`: the save is a page with selected text in it, pressed on a page the browser gave an id (extension#45). */
async function waits(entry: PendingSave, tabId: number | undefined, server: string, said?: Said, notCore = false, mark?: Mark): Promise<void> {
  if (!(await keep(entry))) return fail(tabId, 'why_queue_full', server, said);
  /* extension#45: a page with selected text in it waits. Which passage of which page went under this key is
     remembered, so that the page is known to be saved with it once the core answers "saved" to this save */
  if (mark && tabId != null) await withRemembered((all) => waiting(all, tabId, mark, entry.key));
  /* something answered and could not take it: the browser is online, so the sentence about being back online is not
     said. Which of this extension's own two it is: the core is busy, or it was not the core that answered. */
  const own = notCore ? 'queued_not_core' : entry.reached ? 'queued_busy' : null;
  if (own) await say(tabId, 'queued', led(said, said?.waiting ? `${t(own)} ${said.waiting}` : t(own)));
  else await tell(tabId, { type: 'queued' }, server, said);
  retryLater(entry.busy?.until);
}

/** extension#39. What is said about the selection of a page that was saved before, once it is sent by itself: one
    sentence for the page and the selection together. Saved, or there already: a sentence of its own. Waiting, in
    the queue or for this browser to be connected: "This page was already saved. Your selected text: " and then the
    sentence that is said about any save that waits. Not saved: "This page was already saved. Your selected text
    wasn't saved: " and then the reason (lib/messages.ts, `lead` and `notSaved`). */
const pageWasSaved = (): Said => ({
  done: t('page_dup_text_saved'),
  same: t('page_dup_text_dup'),
  lead: (rest) => t('page_dup_then', rest),
  notSaved: (reason) => t('page_dup_text_failed', reason),
});

/** From a finished request to the sentence. `said`: what the sentence says besides the core's (see sentenceInstead).
    `mark`: the save is a page with selected text in it (extension#45, `pageMark`). */
async function deliver(entry: PendingSave, tabId: number | undefined, server: string, said?: Said, mark?: Mark): Promise<void> {
  const { credential } = await read('credential');
  if (!credential) return notConnected(tabId, entry, server, said);
  const sent = await send({ server, lang: lang(), credential }, entry);
  /* extension#110: the core itself answered this save, saved or refused: that moment is kept (lib/queue.ts, `CoreSaves`) */
  if (coreAnsweredSave(sent)) await coreSavedAt(Date.now());
  if (sent.kind === 'answered') {
    /* extension#39: the page was saved before, and the press carried a selection. The core added nothing of that
       request, so "already saved" alone would be said while the selected text is nowhere. The selection goes out by
       itself, as the right-click menu sends it, and what is said is one sentence about both. The text was held to
       the rule about what looks like a password before the page's request left (saveRequest), so it is not asked
       about again, and it never leaves unasked.
       extension#41: which save that is, and under which key it goes, is decided in one place (lib/queue.ts,
       `selectionLeft`), the same for a queued page that is sent again later (`flushQueue`). */
    const selection = selectionLeft(entry, sent.result);
    if (selection) return deliver(selection, tabId, server, pageWasSaved());
    /* extension#45: the page is new at the core and the selected text is in its item. That is remembered for as
       long as this page is open, so that the same text pressed again here is not saved once more as an item of its
       own (`saveRequest`). */
    if (mark && tabId != null && sent.result.status === 'saved') await withRemembered((all) => savedWith(all, tabId, mark));
    await tell(tabId, { type: 'answered', result: sent.result }, server, said);
    void flushQueue();
    return;
  }
  const next = onDirect(entry, sent, Date.now());
  switch (next.then) {
    case 'queue': // nothing came back; or the core cannot take it just now (5xx, 429, or 409: it still works on this key); or a 2xx that is not the core's
      /* extension#33: a 2xx that is not the core's is the first answer of that kind, and its ten minutes run from
         now, when the core can be reached now; when it cannot, no time is kept */
      return waits(next.notCore && (await coreAnswers(server)) ? heldUpSince(next.entry, Date.now()) : next.entry, tabId, server, said, next.notCore, mark);
    case 'unauthorized': // revoked on the devices page: this browser has to be allowed again
      await remove('credential', 'device');
      return notConnected(tabId, entry, server, said);
    case 'gave_up':
      return gaveUp(tabId, entry);
    case 'fail':
      return tell(tabId, { type: 'failed', reason: sent.reason }, server, said);
  }
}

async function ready(tabId: number | undefined): Promise<string | null> {
  const server = await serverAddress();
  if (await mayReach(server)) return server;
  await fail(tabId, 'why_permission');
  await chrome.runtime.openOptionsPage();
  return null;
}

/** A press becomes a save here. extension#81: with its address without the `user:password@` part (lib/address.ts,
    `bareRequest`), so that is what is queued, what is sent again and what is sent at once. */
const newSave = (request: SaveRequest): PendingSave => ({ key: crypto.randomUUID(), request: bareRequest(request), at: Date.now() });

/** extension#45. The numbers of a press on a page with text selected (lib/remembered.ts, `markOf`), or null when
    there is nothing to tell this press by: the save is not a page with selected text; the browser gave no id for
    the page (`document`); or this browser is not connected. Then nothing is known again and nothing is remembered,
    and the save goes on as it always did. */
async function pageMark(request: SaveRequest, server: string, document: string | undefined): Promise<Mark | null> {
  if (request.kind !== 'link' || !request.url || !request.text || !document) return null;
  try {
    const { credential, device } = await read('credential', 'device');
    if (!credential || !device?.id) return null;
    return await markOf({ document, server, device: device.id, url: request.url, text: request.text });
  } catch {
    return null;
  }
}

/** The tabs that are open now, by their id; null when the browser does not say. Only the ids are read. */
const openTabs = (): Promise<number[] | null> =>
  chrome.tabs.query({}).then(
    (tabs) => tabs.flatMap((tab) => (tab.id == null ? [] : [tab.id])),
    () => null,
  );

/** extension#45. Was the page that is loaded in this tab saved with this very passage in it? Looked up in what is
    remembered; and what is remembered for tabs that have been closed since is taken out at this look. */
async function savedWithIt(tabId: number, mark: Mark): Promise<boolean> {
  let found = false;
  await withRemembered(async (all) => {
    found = known(all, tabId, mark);
    if (!Object.keys(all).length) return all;
    const open = await openTabs();
    return open ? openOnly(all, open) : all;
  });
  return found;
}

/** extension#114: the saves that are under way in this worker, each told by its tab and by what is sent of it
    (lib/underway.ts). In the worker's memory and nowhere else: nothing of it is stored, in memory the browser keeps
    or on disk. */
const once = underWay();

/** A request without an image. Text is checked against the shared rule first.
    extension#45: `document` comes with a press of the button or of the key: the id the browser gave the page the
    selected text was read from. When that page was saved with this very text in it and is still open, nothing is
    sent, not the page, not the text and no question to the core: the sentence says that both were saved before,
    as it does when the core answers so (`pageWasSaved`). It is said from what this browser remembers; the core is
    not asked. The right-click menu's "save selection" does not come this way.
    extension#114: the whole of it runs once for the same save in the same tab (`once`, above). The press is taken
    in on the first line, before anything is waited for: a second press that comes while the first one waits, for
    what is stored, for the rules or for the core's answer, finds it there and joins it. The first is over when
    its sentence has been said (or its question shown), and with "saved" what extension#45 remembers has been
    written by then, so no press falls between the two. */
async function saveRequest(request: SaveRequest, tabId: number | undefined, confirmed = false, document?: string): Promise<void> {
  return once(sameSave(request, tabId), async () => {
    const server = await ready(tabId);
    if (!server) return;
    const mark = await pageMark(request, server, document);
    if (mark && tabId != null && (await savedWithIt(tabId, mark))) return say(tabId, 'duplicate', t('page_dup_text_dup'));
    if (request.text && !confirmed) {
      const m = await meta(server);
      if (!m?.shared_rules?.secret_like) return fail(tabId, 'why_unreachable', server); // cannot check: neither upload nor drop silently
      if (secretLike(request.text, m.shared_rules.secret_like)) return ask(request, tabId, server, document);
    }
    return deliver(newSave(request), tabId, server, undefined, mark ?? undefined);
  });
}

/* ---------------------------------------------------------------- looks like a password: ask first */

interface Ask {
  request: SaveRequest;
  tabId: number | undefined;
  at: number;
  /** extension#45: the id of the page the text was read from, when the browser gave one (`saveRequest`) */
  document?: string;
}

async function ask(request: SaveRequest, tabId: number | undefined, server: string, document?: string): Promise<void> {
  const id = crypto.randomUUID();
  const { asks = {} } = (await chrome.storage.session.get('asks')) as { asks?: Record<string, Ask> };
  const now = Date.now();
  for (const k of Object.keys(asks)) if ((asks[k]?.at ?? 0) < now - 2 * ASK_MS) delete asks[k];
  asks[id] = document ? { request, tabId, at: now, document } : { request, tabId, at: now };
  await chrome.storage.session.set({ asks }); // in memory only: what may be a password is not written to disk while it waits
  const { meta: cached } = await read('meta');
  const text = sentence({ type: 'ask' }, lang(), cached?.meta.shared_rules, SAVE_MESSAGES);
  const shown = await toast(tabId, { tone: 'ask', text, ms: ASK_MS, askId: id, yes: t('ask_yes'), no: t('ask_no'), declined: t('not_saved') });
  if (shown) return;
  delete asks[id];
  await chrome.storage.session.set({ asks });
  await fail(tabId, 'why_cannot_ask', server); // this page cannot show the question: say it was not saved, and why
}

async function answered(id: string, yes: boolean): Promise<void> {
  const { asks = {} } = (await chrome.storage.session.get('asks')) as { asks?: Record<string, Ask> };
  const a = asks[id];
  delete asks[id];
  await chrome.storage.session.set({ asks });
  if (a && yes) await saveRequest(a.request, a.tabId, true, a.document);
}

/* ---------------------------------------------------------------- images */

async function imageBytes(srcUrl: string, tabId: number | undefined, frameId: number | undefined): Promise<Blob | 'too_large' | null> {
  const fromUrl = async (url: string): Promise<Blob | 'too_large' | null> => {
    try {
      const r = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(20000) });
      if (!r.ok) return null;
      const b = await r.blob();
      return b.size > RAW_IMAGE_MAX ? 'too_large' : b.size ? b : null;
    } catch {
      return null;
    }
  };
  if (srcUrl.startsWith('data:')) return fromUrl(srcUrl);
  if (tabId != null) {
    try {
      const target = frameId ? { tabId, frameIds: [frameId] } : { tabId };
      const [r] = await chrome.scripting.executeScript({ target, func: grabImage, args: [srcUrl, RAW_IMAGE_MAX] });
      const got = r?.result;
      if (got && 'tooLarge' in got) return 'too_large';
      if (got) return fromUrl(got.dataUrl);
    } catch {
      /* the page cannot be scripted */
    }
  }
  return fromUrl(srcUrl); // works where the image's host allows it
}

async function saveImage(srcUrl: string, request: SaveRequest, tabId: number | undefined, frameId: number | undefined): Promise<void> {
  const server = await ready(tabId);
  if (!server) return;
  const m = await meta(server);
  const raw = await imageBytes(srcUrl, tabId, frameId);
  if (raw === 'too_large') return fail(tabId, 'why_image_large', server);
  const prepared = raw ? await prepareImage(raw, limit(m, 'image_long_edge_px'), limit(m, 'asset_max_bytes')) : null;
  // An animation (a GIF, an APNG, an animated WebP) is drawn as one picture. Say so only when the bytes really hold more
  // than one (counted from the file, not from its type), and not which of them: what is known is that one was kept.
  const animated = raw ? imageFrames(new Uint8Array(await raw.arrayBuffer())) > 1 : false;
  if (prepared?.ok) return deliver({ ...newSave(request), image: prepared.image }, tabId, server, animated ? { added: t('gif_one_frame') } : undefined);
  if (prepared && prepared.why === 'too_large') return fail(tabId, 'why_image_large', server);
  /* the browser may not read these bytes (another site's image): its address is saved as a link instead */
  const link = imageAsLink(srcUrl, request.entry);
  if (!link) return fail(tabId, 'why_image', server);
  return deliver(newSave(link), tabId, server, { done: t('saved_image_as_link'), waiting: t('queued_image_as_link') });
}

/* ---------------------------------------------------------------- what the user presses */

/** The selected text of the tab (of one frame, or of the first frame that has any).
    extension#45: and `document`, the id the browser gave the page that is loaded in the tab (the top frame's
    `documentId`), which comes with what was read. A new one for every page the browser loads: this is how a page
    is told from the same address opened again. None when the top frame was not read. */
async function selectionIn(tabId: number | undefined, frameId?: number): Promise<{ text: string; document?: string }> {
  if (tabId == null) return { text: '' };
  try {
    const target = frameId ? { tabId, frameIds: [frameId] } : { tabId, allFrames: true };
    const results = await chrome.scripting.executeScript({ target, func: readSelection });
    const text = results.map((r) => r.result ?? '').find((s) => s.trim()) ?? '';
    const document = results.find((r) => r.frameId === 0)?.documentId;
    return document ? { text, document } : { text };
  } catch {
    return { text: '' };
  }
}

/** What was pressed on cannot be saved, said in one sentence of this extension's own (lib/items.ts, `NoSave`).
    extension#39: the browser's own pages, a page of an extension, a file on this computer have no address that can
    be saved (only http and https are). Such a page mostly cannot show the sentence either, so it is the mark on the
    button and a notification.
    extension#44: a web page whose address is longer than the contract takes, a link that is not a web address, and
    a link whose web address is too long each say their own sentence, not the one about the browser's own pages.
    Each reason is the name of its sentence in the locale files. */
const cannotSave = (tabId: number | undefined, why: NoSave) => say(tabId, 'failed', t(why));

async function pressed(tab: chrome.tabs.Tab | undefined, entry: Entry): Promise<void> {
  const problem = pageProblem(tab?.url);
  if (!tab || problem) return cannotSave(tab?.id, problem ?? 'not_web');
  const selection = await selectionIn(tab.id);
  const request = pageRequest(tab, selection.text, entry);
  if (request) await saveRequest(request, tab.id, false, selection.document);
}

async function menu(info: MenuInfo & { frameId?: number }, tab: chrome.tabs.Tab | undefined): Promise<void> {
  const selection = info.menuItemId === 'save-selection' ? (await selectionIn(tab?.id, info.frameId)).text : undefined;
  const target = menuTarget(info, tab ?? {}, selection);
  if (target.what === 'request') return saveRequest(target.request, tab?.id);
  if (target.what === 'image') return saveImage(target.srcUrl, target.request, tab?.id, info.frameId);
  if (target.why !== 'nothing') return cannotSave(tab?.id, target.why);
}

async function menus(): Promise<void> {
  await chrome.contextMenus.removeAll();
  for (const m of MENUS) chrome.contextMenus.create({ id: m.id, title: t(m.title), contexts: m.contexts });
}

chrome.runtime.onInstalled.addListener((details) => {
  void menus();
  void tidy(); // extension#73: a new version reads the lines an older one kept
  void tidyQueue(); // extension#81: and the queue an older one kept
  void wakeAgain(); // extension#30: and what waits has its alarm again
  if (details.reason === 'install') void chrome.runtime.openOptionsPage(); // first use: connecting starts there
});
chrome.runtime.onStartup.addListener(() => {
  void menus();
  void tidy(); // extension#73: every time the browser starts
  void tidyQueue(); // extension#81
  void wakeAgain(); // extension#30
});
/* extension#30: the alarm (`wakeLater`). Nothing is done here: a worker the browser had stopped has been started for
   it, and looks at the queue as every worker that starts does (the last lines of this file). The listener has to be
   here all the same, put there as the worker starts: it is what the browser starts a worker for. */
chrome.alarms?.onAlarm.addListener(() => {});
chrome.action.onClicked.addListener((tab) => void pressed(tab, 'toolbar'));
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === 'save-page') void pressed(tab, 'shortcut');
});
chrome.contextMenus.onClicked.addListener((info, tab) => void menu(info, tab));

chrome.runtime.onMessage.addListener((m: { type?: string; id?: string; save?: boolean; key?: string } | undefined) => {
  if (m?.type === 'ke-answer' && typeof m.id === 'string') void answered(m.id, m.save === true);
  else if (m?.type === 'ke-flush') void flushQueue(); // the options page: just connected
  else if (m?.type === 'ke-seen' && typeof m.key === 'string') {
    const key = m.key; // the options page: "Got it" was pressed on the line of this save (extension#31)
    void withLines((kept) => withoutLine(kept, key));
  } else if (m?.type === 'ke-tidy') void tidy(); // the options page read a line that is to go (extension#73)
  return false;
});

/* extension#73: whenever the worker starts, the lines that have been there seven days go. Asked for before the mark
   is looked at for the first time, which waits for it (`standing`). */
void tidy();

/* extension#31: the mark that stays follows the stored lines, whoever changed them (the last line taken away, the
   lines dropped with the queue when the address is changed), and is put back whenever the worker wakes */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'notSaved' in changes) void standing();
});
void standing();

/* extension#81: whenever the worker starts, the queue is read as it is to wait, connected or not */
void tidyQueue();

/* what is waiting goes out when the browser is back online, and whenever the worker wakes */
self.addEventListener('online', () => void flushQueue());
void flushQueue();

/* Test builds only (dist-test/, never packaged; build.mjs drops this labelled block otherwise): an automated browser cannot press the toolbar
   button, the key or the right-click menu, so the same three entry points are reachable by tab id. */
TEST: {
  /* without activeTab the browser hides a tab's address on hosts the build may not touch: the test passes it in */
  const tabOf = async (tabId: number, as?: Partial<chrome.tabs.Tab>) => ({ ...(await chrome.tabs.get(tabId)), ...as });
  (globalThis as unknown as { keTest: unknown }).keTest = {
    toolbar: async (tabId: number, as?: Partial<chrome.tabs.Tab>) => pressed(await tabOf(tabId, as), 'toolbar'),
    shortcut: async (tabId: number, as?: Partial<chrome.tabs.Tab>) => pressed(await tabOf(tabId, as), 'shortcut'),
    menu: async (info: MenuInfo & { frameId?: number }, tabId: number, as?: Partial<chrome.tabs.Tab>) => menu(info, await tabOf(tabId, as)),
  };
}
