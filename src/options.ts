/* The options page: connecting with a short code (rule B8: the only action is pressing Allow
   in KeepEssence; the credential is never shown), then the name, the address and "disconnect".
   Nothing the user saved is shown here or anywhere in this extension. A save that ended without
   being saved has a line here, with the title and the address of its page, until "Got it" is
   pressed on it (extension#31), for seven days at the most (extension#73). */
import { savesOf } from './lib/address.ts';
import * as api from './lib/api.ts';
import { howLines } from './lib/how.ts';
import { deviceName, serverOrigin } from './lib/items.ts';
import { closed, langOf, withReason } from './lib/messages.ts';
import { keptAt, lineShows } from './lib/notsaved.ts';
import { verdict, waitsForCore } from './lib/queue.ts';
import { DEFAULT_SERVER, mayReach, originPattern, read, remove, serverAddress, type Stored, write } from './lib/store.ts';
import type { DeviceCode, NotSaved } from './lib/types.ts';

const POLL_MS = 2000;
const t = (name: string, subs?: string | string[]) => chrome.i18n.getMessage(name, subs) || name;
const lang = langOf(chrome.i18n.getMessage('lang'));
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n ?? '');

const view = (name: 'loading' | 'connected' | 'connect' | 'grant') => ($('connection').dataset.view = name);
const show = (el: HTMLElement, text: string | null) => {
  el.hidden = text === null;
  el.textContent = text ?? '';
};

async function defaultName(): Promise<string> {
  const nav = navigator as Navigator & { userAgentData?: { brands?: { brand: string }[] }; brave?: unknown };
  const { os } = await chrome.runtime.getPlatformInfo();
  return deviceName(nav.userAgentData?.brands, !!nav.brave, os);
}

/* ---------------------------------------------------------------- connecting */

let attempt = 0; // a newer request, or leaving this view, ends the older poll
let current: DeviceCode | null = null;

function codeState(text: string, opts: { off?: boolean; again?: boolean; danger?: boolean } = {}): void {
  const state = $('code-state');
  state.textContent = text;
  state.className = opts.danger ? 'danger' : 'hint';
  $('code').classList.toggle('off', !!opts.off);
  $('again').hidden = !opts.again;
  $<HTMLButtonElement>('approve').disabled = !!opts.off || !current;
}

/** The core's own sentence about a request that did not do it, closed as a sentence is (lib/messages.ts, `closed`),
    for the line that says so. Empty when the answer carried none: nothing came back, or what came back is not the
    core's, whatever its status. The line is then this page's own whole sentence, which says that KeepEssence cannot
    be reached right now and what to do. extension#44: the status is never shown (extension#29 had already taken the
    number of a 2xx out: it would say that all went well). */
const coreSaid = (r: { message: string }): string => closed(r.message);

/** Whether an answer says that the core no longer knows this browser. It is told the way a save tells it, by the
    same function (lib/queue.ts, `verdict`; its `at` only tells a 409 apart and plays no part here). */
const revoked = (r: { status: number; code: string }): boolean => verdict({ status: r.status, code: r.code, at: 'save' }) === 'unauthorized';

/** extension#59. Whether the connection this browser holds now is still the one a request was made for. An answer
    can come back up to 20 seconds after its request (lib/api.ts). In that time the core may have revoked this
    browser, the browser may have found out, and it may have been connected again with a new code. What such an
    answer says is about the connection the request was made for, and it is acted on only while that is still the
    one this browser holds. */
const still = async (credential: string | undefined): Promise<boolean> => (await read('credential')).credential === credential;

async function startConnecting(): Promise<void> {
  const mine = ++attempt;
  const server = await serverAddress();
  current = null;
  view('connect');
  $('code').textContent = '';
  codeState(t('opt_code_starting'));
  const name = $<HTMLInputElement>('name').value.trim() || (await defaultName());
  const conn: api.Conn = { server, lang };
  const made = await api.createDeviceCode(conn, name.slice(0, 60));
  if (mine !== attempt) return;
  if (!made.ok) {
    const reason = coreSaid(made);
    codeState(reason ? t('opt_code_failed', reason) : t('opt_code_unreachable'), { again: true, danger: true });
    return;
  }
  current = made.data;
  $('code').textContent = current.code;
  const minutes = Math.max(1, Math.round((Date.parse(current.expires_at) - Date.now()) / 60000));
  codeState(t('opt_code_waiting', String(minutes)));
  void api.getMeta(conn).then((m) => (m.ok && m.data?.shared_rules ? write({ meta: { server, at: Date.now(), meta: m.data } }) : undefined));
  void poll(mine, conn, current);
}

async function poll(mine: number, conn: api.Conn, dc: DeviceCode): Promise<void> {
  while (mine === attempt) {
    if (Date.now() > Date.parse(dc.expires_at)) return ended(mine, 'opt_code_expired');
    const r = await api.pollDeviceCode(conn, dc.code, dc.poll_secret);
    if (mine !== attempt) return;
    if (r.ok && r.data.status === 'approved' && r.data.grant?.credential) {
      attempt++;
      current = null;
      /* stored, never shown: the document of this page never holds it */
      await write({ credential: r.data.grant.credential, device: { id: r.data.grant.device.id, name: r.data.grant.device.name } });
      void chrome.runtime.sendMessage({ type: 'ke-flush' }).catch(() => {});
      return;
    }
    if (r.ok && r.data.status === 'denied') return ended(mine, 'opt_code_denied');
    /* 410: used or expired. A 2xx that is not the core's answer (extension#29) ends nothing: it is asked again, as
       when nothing came back, until the code's own time is over. */
    if (!r.ok && r.status >= 300 && r.status < 500 && r.status !== 429) return ended(mine, 'opt_code_expired');
    await wait(POLL_MS);
  }
}

function ended(mine: number, words: string): void {
  if (mine !== attempt) return;
  attempt++;
  current = null;
  codeState(t(words), { off: true, again: true, danger: true });
}

let nudge: (() => void) | null = null;
const wait = (ms: number) =>
  new Promise<void>((ok) => {
    nudge = ok;
    setTimeout(ok, ms);
  });
/* a background tab's timers are slowed down: ask at once when the user comes back from pressing Allow */
document.addEventListener('visibilitychange', () => !document.hidden && nudge?.());
window.addEventListener('focus', () => nudge?.());

$('approve').addEventListener('click', () => {
  if (current && /^https?:\/\//i.test(current.approve_url)) void chrome.tabs.create({ url: current.approve_url });
});
$('again').addEventListener('click', () => void startConnecting());
$('name').addEventListener('change', async () => {
  const name = $<HTMLInputElement>('name').value.trim();
  if (name) await write({ deviceName: name });
  else await remove('deviceName');
  void startConnecting();
});

/* ---------------------------------------------------------------- connected */

/** extension#62. The word on the button "Disconnect". From the press until the answer is back (20 seconds at the
    most, lib/api.ts) the button says "Disconnecting…" in the place of its own word, so that a person can tell a
    press that was taken and waits from one that was not taken. Only the word changes: the button is disabled for
    that time as it was before, and nothing is added anywhere else on the page. */
const disconnectSays = (waiting: boolean): void => {
  $('disconnect').textContent = t(waiting ? 'opt_disconnecting' : 'opt_disconnect');
};

/** extension#68. The press of "Disconnect" whose answer this page waits for, and the connection it was pressed on:
    the credential its request carries ('' when there was none; null until that has been read). null when the page
    waits for no answer. From a press until its answer is back the button is disabled, so there is one at the most.
    The page stops waiting for it, too, when it comes to show another connection than the one the button was pressed
    on (this browser was revoked, found out, and was connected again with a new code; `init`): a person who wants to
    disconnect is not held up by an answer that does not come. The button can then be pressed at once, for the
    connection the page shows, and the answer that is still out is dropped: when it comes, nothing is done with it. */
let waitsFor: { on: string | null } | null = null;

$('disconnect').addEventListener('click', async () => {
  const button = $<HTMLButtonElement>('disconnect');
  const press: NonNullable<typeof waitsFor> = { on: null };
  waitsFor = press;
  button.disabled = true;
  disconnectSays(true);
  show($('disconnect-error'), null);
  const server = await serverAddress();
  const { credential } = await read('credential');
  press.on = credential ?? '';
  const r = await api.revokeThisDevice({ server, lang, credential });
  /* extension#68. An answer the page no longer waits for is dropped here, before anything is done with it: the
     button and its word are left as they are (they may belong to a press on the connection the page shows now),
     nothing is written under the button, and nothing that is stored is read or changed. It is not asked again. */
  if (waitsFor !== press) return;
  waitsFor = null;
  button.disabled = false;
  disconnectSays(false);
  /* extension#59. The answer is about the connection the button was pressed for. When this browser no longer holds
     that one (it is not connected any more, or it is connected again with a new code), nothing is done with the
     answer: the connection it holds now is not ended, and "Not disconnected: …" is not written under it. */
  if (!(await still(credential))) return;
  if (r.ok || revoked(r)) {
    await remove('credential', 'device'); // revoked (or it already was): the core no longer knows this browser
    return;
  }
  /* extension#44. It was not done, and the page stays as it is. Said with the core's reason, and that this browser
     is still connected; or, without one, as one whole sentence that also says to press "Disconnect" again. */
  const reason = coreSaid(r);
  show($('disconnect-error'), reason ? withReason((said) => t('opt_disconnect_failed', said), reason) : t('opt_disconnect_unreachable'));
});

/* ---------------------------------------------------------------- not saved */

let listed: string | null = null; // the lines this page shows now; the list is built again only when they changed

/** extension#31. The saves that ended without being saved, each on a line of its own until "Got it" is pressed on
    it: above them how many there are; on each line what the save is called, as a link that opens its page in a new
    tab (lib/notsaved.ts, `lineShows`: the title, or the address itself; no link when there is no address), and the
    button. The lines are in the order the saves ended, so none moves when another comes. Pressing the button asks
    the worker to take the line away (it is the only one that writes them); the page then follows what is stored,
    as it does everywhere else.
    Every button has the same word, so each is described by what its line is called (for a screen reader; no words
    are added for it). A button pressed from the keyboard leaves the keyboard on the button that takes its place.
    extension#69: a save that had neither a title nor a web address has a line too. It has nothing of its own to be
    called by, so the line says the catalogue's words for it. They are not a link, and the button is described by
    them as by any line that is not a link.
    extension#71: the sentence that counts the lines is the card's heading. Under it one small line says what to do
    next: to open a title, go back to that page and save it again, then press the button. Opening a title is only
    possible on a line that is a link, so when no line is one the small line is the shorter sentence that leaves
    that part out. Which of the two it is, is decided here every time the lines change, as the list is.
    extension#73: a line without a title shows its address up to the "?", and its link still goes to the whole
    address (`lineShows`). */
function notSaved(lines: NotSaved[]): void {
  const now = JSON.stringify(lines.map((l) => [l.key, l.title, l.url]));
  if (now === listed) return;
  listed = now;
  const list = $('not-saved-list');
  const held = [...list.querySelectorAll('button')].findIndex((b) => b === document.activeElement);
  $('not-saved').hidden = lines.length === 0;
  $('not-saved-line').textContent = lines.length ? t('opt_not_saved', String(lines.length)) : '';
  const linked = lines.some((line) => lineShows(line).href !== null);
  $('not-saved-next').textContent = !lines.length ? '' : linked ? t('opt_not_saved_next') : t('opt_not_saved_next_nolink');
  list.replaceChildren(
    ...lines.map((line, i) => {
      const { text, href } = lineShows(line);
      let name: HTMLElement;
      if (href) {
        const link = document.createElement('a');
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        name = link;
      } else name = document.createElement('span');
      name.textContent = text || t('opt_not_saved_untitled');
      name.id = `not-saved-name-${i}`;
      const seen = document.createElement('button');
      seen.className = 'ghost';
      seen.textContent = t('opt_not_saved_seen');
      seen.setAttribute('aria-describedby', name.id);
      seen.addEventListener('click', () => void chrome.runtime.sendMessage({ type: 'ke-seen', key: line.key }).catch(() => {}));
      const row = document.createElement('li');
      row.append(name, seen);
      return row;
    }),
  );
  tips();
  if (held >= 0) list.querySelectorAll('button')[Math.min(held, lines.length - 1)]?.focus();
}

/** extension#73. The lines are shown as they are to be kept now (lib/notsaved.ts, `keptAt`): a line that has been
    there seven days is not shown, and no address is shown or linked with a `user:password@` part. When what is
    stored is not that, the worker is asked to make it so (it is the only one that writes the lines); the page
    then follows what is stored, as everywhere else.
    extension#80: this is the one place that does it. It is handed the stored lines when the page is opened and
    whenever the page follows a change of the connection or the address (`init`; until extension#83 a change of
    the queue was followed so too); when the lines changed and neither of those did; and when the page is shown
    again. The last two look at the lines and at nothing else (the two listeners at the end of this file). */
function look(kept: NotSaved[]): void {
  const lines = keptAt(kept, Date.now());
  if (lines !== kept) void chrome.runtime.sendMessage({ type: 'ke-tidy' }).catch(() => {});
  notSaved(lines);
}

/** extension#71. Whether what a line shows is cut: its text, laid out on its one line, is wider than the room the
    line has for it (options.css gives it the room the button leaves and ends it with "…" there). Both widths are
    the browser's own, as it laid the line out, in fractions of a pixel: nothing is counted and no width is written
    anywhere. Fractions, because the room is seldom a whole number of pixels and a text that is over by less than
    one pixel is cut all the same: it is drawn with its "…". The two whole-pixel sizes an element has for this are
    rounded and are equal there, so they say that it fits (measured, docs/pitfalls.md). This is the one place where
    this page asks the browser for a size, and it only asks: it changes nothing. */
function cut(name: HTMLElement): boolean {
  const whole = document.createRange();
  whole.selectNodeContents(name);
  return whole.getBoundingClientRect().width > name.getBoundingClientRect().width;
}

/** extension#71. A line that is cut gets the browser's own small note on hover, and the note says the whole of what
    the line shows: it is taken from the text of the line itself, whatever that is (a title, an address, the words of
    a line that has neither), never from anything else that is kept of the save. A line that is not cut has none.
    This is looked at again whenever the lines are built and whenever the list gets wider or narrower (the window
    was made so, or the card came into view), so that it stays true: the observer below is told of every change of
    the list's size, at most once for each picture the browser draws, and a list that is not on the page has no
    size. Every line is measured before any is written to: reading and writing do not take turns. */
function tips(): void {
  const names = [...$('not-saved-list').querySelectorAll<HTMLElement>('li > :first-child')];
  const cutOnes = new Set(names.filter((name) => cut(name)));
  for (const name of names) {
    if (cutOnes.has(name)) name.setAttribute('title', name.textContent ?? '');
    else name.removeAttribute('title');
  }
}
new ResizeObserver(tips).observe($('not-saved-list'));

/* ---------------------------------------------------------------- the address */

$('grant').addEventListener('click', async () => {
  const server = await serverAddress();
  if (await chrome.permissions.request({ origins: [originPattern(server)] }).catch(() => false)) void init();
});

$('server-save').addEventListener('click', () => {
  const error = $('server-error');
  show(error, null);
  const next = serverOrigin($<HTMLInputElement>('server').value);
  if (!next) return show(error, t('opt_server_bad'));
  /* asked right here, inside the click: the browser only shows its question for a user gesture */
  const asked = next === DEFAULT_SERVER ? Promise.resolve(true) : chrome.permissions.request({ origins: [originPattern(next)] }).catch(() => false);
  void asked.then(async (granted) => {
    if (!granted) return show(error, t('opt_server_refused'));
    const was = await serverAddress();
    if (next === was) return init();
    attempt++;
    current = null;
    const { credential } = await read('credential');
    if (credential) await api.revokeThisDevice({ server: was, lang, credential }); // the old core should forget this browser
    /* extension#31: the lines of saves that were not saved go with the queue they came from. They are about the
       KeepEssence at the old address. Disconnecting, and connecting again, leaves them, as it leaves the queue. */
    await remove('credential', 'device', 'meta', 'queue', 'notSaved');
    await write({ server: next });
    return init();
  });
});

/* ---------------------------------------------------------------- the queue */

/** extension#83. What the page says about the saves that wait in the queue: how many there are, in one of two
    places by whether this browser is connected. It is all that the page draws from the queue, and this is the one
    place that draws it. It is handed what is stored of the connection and of the queue: by `init`, which read them
    with all the rest, when the page is opened and whenever it follows a change of the connection or of the
    address; and by the listener for what is stored (at the end of this file), which reads the two by themselves,
    when the queue changed and neither of those did. */
function queueSays(stored: Pick<Stored, 'credential' | 'queue'>): void {
  const waits = savesOf(stored.queue); // extension#85: an entry that is not a save does not wait and is not counted
  const waiting = waits.length;
  /* extension#39. Not connected, and something waits: a press before connecting put it in the queue and opened this
     page. It is said at the top of the card, under its title, in the size of the body, so that it is what a person
     sees first: the press did not save yet, and connecting is what saves it. */
  show($('waiting-line'), !stored.credential && waiting ? t('opt_queued_connect', String(waiting)) : null);
  /* Connected: the small line at the bottom of the card, as it was. "once you are online and connected" is said only
     when that is what the queue waits for. */
  show($('queued-line'), stored.credential && waiting ? t(waitsForCore(waits) ? 'opt_queued_busy' : 'opt_queued', String(waiting)) : null);
}

/* ---------------------------------------------------------------- start */

let checked = ''; // the credential last checked with the core, so a stored change does not ask again
/* extension#55. The connection this page last showed: the credential it is connected with, '' when it shows none
   (not connected, or the address may not be reached), null before the first look. */
let shown: string | null = null;

async function init(): Promise<void> {
  const server = await serverAddress();
  const stored = await read('credential', 'device', 'deviceName', 'queue', 'notSaved');
  const address = $<HTMLInputElement>('server');
  if (document.activeElement !== address) address.value = server;
  look(stored.notSaved ?? []); // whatever the connection is: connected or not, the address allowed or not
  queueSays(stored); // the same: what waits is said whatever the connection is
  $('server-line').textContent = $('connect-server-line').textContent = t('opt_server_at', server);

  const reach = await mayReach(server);
  /* extension#55. The line under "Disconnect" ("Not disconnected: …") is about the connection the button was pressed
     for. Once that is no longer the connection this page shows (not connected any more, connected again, another
     address, the address no longer allowed) the line is taken away, here, where the page follows what is stored.
     Before, it went only at the next press, so it could stand beside "Connected" of a connection made after it. A
     change that leaves the connection as it is (the queue, the name) leaves the line. */
  const connection = reach ? (stored.credential ?? '') : '';
  if (connection !== shown) {
    show($('disconnect-error'), null);
    /* extension#62. "Disconnecting…" is about the connection the button was pressed for as well. An answer can still
       be out when this page shows another connection (revoked, found out, connected again with a new code): the
       button then has its own word again, at once. A change that leaves the connection as it is leaves the word. */
    disconnectSays(false);
    /* extension#68. And the button can be pressed again, at once: the page shows a connection, and it is not the one
       the button was pressed on, so the page no longer waits for that answer (`waitsFor`). Not while no connection
       is shown: the button is not on the page then, and it stays as it was until a connection is shown again or
       the answer is back. Not for the connection the button was pressed on either: that answer is still waited
       for. */
    if (connection && waitsFor && waitsFor.on !== null && waitsFor.on !== connection) {
      waitsFor = null;
      $<HTMLButtonElement>('disconnect').disabled = false;
    }
  }
  shown = connection;

  if (!reach) {
    attempt++;
    current = null;
    $('grant-line').textContent = t('opt_server_grant', server);
    view('grant');
    return;
  }
  if (stored.credential) {
    attempt++;
    current = null;
    $('connected-line').textContent = t('opt_connected', stored.device?.name ?? '');
    view('connected');
    if (checked === stored.credential) return;
    checked = stored.credential;
    const me = await api.getThisDevice({ server, lang, credential: stored.credential });
    /* extension#59. The answer is about the connection that was asked about. When this browser no longer holds that
       one, nothing is done with the answer: the core's own 401 for it does not end the connection held now, and the
       name it carries is not stored as the name of another connection (or of none). */
    if (!(await still(stored.credential))) return;
    if (me.ok && me.data.device.name !== stored.device?.name) {
      await write({ device: { id: me.data.device.id, name: me.data.device.name } }); // renamed on the devices page
    } else if (!me.ok && revoked(me)) {
      await remove('credential', 'device'); // revoked on the devices page
    }
    return;
  }
  checked = '';
  const name = $<HTMLInputElement>('name');
  if (!name.value) name.value = stored.deviceName ?? (await defaultName());
  if ($('connection').dataset.view !== 'connect' || !current) await startConnecting();
}

/* the stored state is the truth: connected, revoked, queued — the page follows it.
   extension#80: by what changed. The connection or the address: the page does all that it does when it is opened
   (`init`), as before. The lines of the saves that were not saved, and none of those: the lines are drawn from
   what they are now, and nothing else on the page is touched (`look`). Before, such a change was followed with
   `init` as well, and `init` starts connecting again when no code is waited for. The worker writes the lines when
   it takes one out, which the page shown again asks for by itself when a line has had its seven days: so a person
   who came back found a new code where "Refused" had been said, with one more code asked of the core and nothing
   pressed. Pressing "Got it" on a line did the same, and does not any more. Which of them a change is, is read
   from the names that changed and from nothing else: the page does not note what it asked the worker for.
   extension#83: the queue is followed the same way. It changed, and neither the connection nor the address did:
   what the page says about the saves that wait is drawn from what is stored now, and nothing else on the page is
   touched (`queueSays`; which of its two places says it depends on whether this browser is connected, so that is
   read with the queue, and nothing is written). Before, such a change was followed with `init` too. The worker
   puts a save into the queue when one is pressed while this browser is not connected, in whatever tab: so a page
   that said "Refused" (or that the code expired, or that none was got) got a new code by itself, with one more
   code asked of the core and nothing pressed on it. The lines and the queue in one change: each of the two is
   drawn, and `init` is not called. With the connection or the address in the change it is `init`, whatever else
   changed with them: `init` draws the lines and what waits as well. */
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if ('credential' in changes || 'device' in changes || 'server' in changes) void init();
  else {
    if ('notSaved' in changes) look((changes.notSaved.newValue as NotSaved[] | undefined) ?? []);
    if ('queue' in changes) void read('credential', 'queue').then(queueSays);
  }
});

/* extension#73. When this page is shown again (its tab, or its window, was not in front), it looks at the lines
   again: a line that has been there seven days in the meantime is not shown any more, and the worker is asked to
   take it out of what is stored (`look`). There is no timer: a page that is in front without a break is looked at
   again when something stored changes.
   extension#80: the lines, and nothing else. Before, the page did here all that it does when it is opened (`init`).
   That also starts connecting again when no code is waited for, and puts the stored address back into its field:
   a person who came back to the page found a new code where "Refused" had been said (or that the code expired, or
   that none was got), with one more code asked of the core and nothing pressed, and an address typed and not yet
   saved was gone. Now the lines are read from what is stored, they alone, nothing is written, and nothing else on
   the page is touched. Becoming hidden does nothing. When a line is to go, the worker takes it out; that is a
   change of the lines, which the page follows with the lines alone as well (the listener above). */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void read('notSaved').then((stored) => look(stored.notSaved ?? []));
});

void (async () => {
  const key = (await chrome.commands.getAll()).find((c) => c.name === 'save-page')?.shortcut;
  const how = howLines(key, t);
  $('how').textContent = how.lead;
  show($('how-nokey'), how.hint);
  await init();
})();
