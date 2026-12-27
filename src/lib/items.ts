/* What is sent for each thing the user can point at. Nothing here adds tags or triage
   information (rule B7): the request has only what the contract's SaveRequest lists. */
import type { SaveRequest } from './types.ts';

export type Entry = 'toolbar' | 'shortcut' | 'context-menu';

export const MENU_IDS = ['save-page', 'save-selection', 'save-link', 'save-image'] as const;
export type MenuId = (typeof MENU_IDS)[number];

export const MENUS: { id: MenuId; title: string; contexts: ['page' | 'selection' | 'link' | 'image'] }[] = [
  { id: 'save-page', title: 'menu_page', contexts: ['page'] },
  { id: 'save-selection', title: 'menu_selection', contexts: ['selection'] },
  { id: 'save-link', title: 'menu_link', contexts: ['link'] },
  { id: 'save-image', title: 'menu_image', contexts: ['image'] },
];

const TITLE_MAX = 300;
const URL_MAX = 2000;
const TEXT_MAX = 200000;

/** extension#44. Why an address cannot be saved: it is not a web address (only http and https are), or it is one
    and is longer than the contract takes. null: it can be saved. */
export function addressProblem(url: string | undefined): 'not_web' | 'too_long' | null {
  if (!url || !/^https?:\/\//i.test(url)) return 'not_web';
  return url.length > URL_MAX ? 'too_long' : null;
}

export function isWeb(url: string | undefined): url is string {
  return addressProblem(url) === null;
}

const clip = (s: string | undefined, max: number): string | undefined => {
  const t = (s ?? '').trim();
  return t ? t.slice(0, max) : undefined;
};

function compact(r: SaveRequest): SaveRequest {
  const out: SaveRequest = { kind: r.kind };
  if (r.url) out.url = r.url;
  if (r.title) out.title = r.title;
  if (r.text) out.text = r.text;
  if (r.asset_id) out.asset_id = r.asset_id;
  if (r.entry) out.entry = r.entry;
  return out;
}

export interface TabLike {
  url?: string;
  title?: string;
}

/** The current page, with the selection when there is one. null: not a web page. */
export function pageRequest(tab: TabLike, selection: string | undefined, entry: Entry): SaveRequest | null {
  if (!isWeb(tab.url)) return null;
  return compact({ kind: 'link', url: tab.url, title: clip(tab.title, TITLE_MAX), text: clip(selection, TEXT_MAX), entry });
}

export interface MenuInfo {
  menuItemId: string | number;
  pageUrl?: string;
  frameUrl?: string;
  linkUrl?: string;
  srcUrl?: string;
  selectionText?: string;
}

export type MenuTarget =
  | { what: 'request'; request: SaveRequest }
  | { what: 'image'; srcUrl: string; request: SaveRequest }
  | { what: 'none'; why: NoSave | 'nothing' };

/** extension#44. What was pressed on cannot be saved, and why: the page has no web address (`not_web`); the page's
    web address is too long (`page_too_long`); the link is not a web address (`link_not_web`); the link's web
    address is too long (`link_too_long`). Each is the name of its sentence in the locale files. */
export type NoSave = 'not_web' | 'page_too_long' | 'link_not_web' | 'link_too_long';

/** Why a page with this address cannot be saved; null when it can. */
export const pageProblem = (url: string | undefined): 'not_web' | 'page_too_long' | null => {
  const problem = addressProblem(url);
  return problem === 'too_long' ? 'page_too_long' : problem;
};

/** What a context-menu click means. `selection` is the text read from the page (with its line
    breaks) when that worked; the menu's own flattened copy otherwise. */
export function menuTarget(info: MenuInfo, tab: TabLike, selection?: string): MenuTarget {
  const origin = isWeb(tab.url) ? tab.url : isWeb(info.pageUrl) ? info.pageUrl : undefined;
  const title = clip(tab.title, TITLE_MAX);
  const entry: Entry = 'context-menu';
  switch (info.menuItemId) {
    case 'save-page': {
      const r = pageRequest({ url: origin, title }, undefined, entry);
      if (r) return { what: 'request', request: r };
      /* a web page whose address is too long says so; the tab's address may be hidden from the extension, then the
         menu's own is what is known */
      const tooLong = [tab.url, info.pageUrl].some((url) => addressProblem(url) === 'too_long');
      return { what: 'none', why: tooLong ? 'page_too_long' : 'not_web' };
    }
    case 'save-selection': {
      const text = clip(selection, TEXT_MAX) ?? clip(info.selectionText, TEXT_MAX);
      if (!text) return { what: 'none', why: 'nothing' };
      return { what: 'request', request: selectionRequest(text, origin, title, entry) };
    }
    case 'save-link': {
      const problem = addressProblem(info.linkUrl);
      if (problem) return { what: 'none', why: problem === 'too_long' ? 'link_too_long' : 'link_not_web' };
      return { what: 'request', request: compact({ kind: 'link', url: info.linkUrl, entry }) };
    }
    case 'save-image': {
      if (!info.srcUrl) return { what: 'none', why: 'nothing' };
      return { what: 'image', srcUrl: info.srcUrl, request: compact({ kind: 'image', url: origin, title, entry }) };
    }
    default:
      return { what: 'none', why: 'nothing' };
  }
}

/** A selection saved by itself: the text, with the page it stands on as where it came from. */
const selectionRequest = (text: string, url: string | undefined, title: string | undefined, entry: string | undefined): SaveRequest =>
  compact({ kind: 'text', text, url, title, entry });

/** extension#39. The button and the key save the page with the selection in it (`pageRequest`). When the page was
    saved before, the core adds nothing of that request, the selection neither. The selection is then saved by
    itself, as the right-click menu saves it: this is that request, made from the page's. `entry` stays what was
    pressed. null: the request is not a page with a selection. */
export function selectionOf(page: SaveRequest): SaveRequest | null {
  return page.kind === 'link' && page.text ? selectionRequest(page.text, page.url, page.title, page.entry) : null;
}

/** extension#87. The title of a request as a text: what stands there, without the white space around it; '' when
    there is none, and '' when what stands there is not a text (a number, true, a list, a record). The extension
    never queues such a request. One that waits in the queue all the same is sent as it is, and whoever has to
    show or say its title reads it through this, so nothing is thrown over it: its line among the saves that were
    not saved (lib/notsaved.ts, `lineOf`) and its name (`nameOf`) are those of a save without a title. This is the
    one place that decides it. */
export function titleOf(request: SaveRequest): string {
  const title: unknown = request.title;
  return typeof title === 'string' ? title.trim() : '';
}

const NAME_MAX = 30;

/** extension#39. What a save is called when the user has to be told which one it was (a save that was given up:
    nobody may be looking at its page by then): the title of the page it was pressed on, also for a selection or a
    picture of that page; a title longer than 30 characters is cut there, with "…" after it. Without a title: the
    host of the save's address (`example.com`). '' when it has neither.
    extension#87: a title that is not a text is no title (`titleOf`). */
export function nameOf(request: SaveRequest): string {
  const title = titleOf(request);
  if (title) {
    const chars = [...title]; // whole characters: a sign made of two code units is not cut in half
    return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('').trimEnd()}…` : title;
  }
  try {
    return request.url ? new URL(request.url).hostname : '';
  } catch {
    return '';
  }
}

/** When the bytes of an image cannot be read, its address is saved as a link instead. */
export function imageAsLink(srcUrl: string, entry: string | undefined): SaveRequest | null {
  return isWeb(srcUrl) ? compact({ kind: 'link', url: srcUrl, entry }) : null;
}

export function deviceName(brands: { brand: string }[] | undefined, isBrave: boolean, os: string): string {
  const names = (brands ?? []).map((b) => b.brand);
  const browser = isBrave ? 'Brave' : names.includes('Microsoft Edge') ? 'Edge' : names.includes('Google Chrome') ? 'Chrome' : 'Chromium';
  const system = ({ mac: 'Mac', win: 'Windows', linux: 'Linux', cros: 'ChromeOS', android: 'Android' } as Record<string, string>)[os] ?? os;
  return `${browser} on ${system}`;
}

/** `https://host[:port]` of what the user typed, or null. A bare host is taken as https. */
export function serverOrigin(input: string | undefined): string | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.origin;
  } catch {
    return null;
  }
}
