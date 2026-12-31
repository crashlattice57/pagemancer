/** Talks to the admin server. Works same-origin (cookie) and from a statically hosted page (token). */

import type { About } from '../server/types.ts';
import { publicAddress } from './lib.ts';

export interface Me {
  id: string;
  email: string;
  name: string;
  role: 'owner' | 'editor';
  createdAt: string;
  lastLoginAt: string;
  pending: boolean;
}

export interface Boot {
  siteName: string;
  brand: { name: string; url: string; logo: string; accent: string; supportEmail: string };
  needsSetup: boolean;
  user: Me | null;
  editor: { structure: boolean; pages: boolean; seo: boolean; media: boolean };
  /** Parts of a page can be copied, moved and removed, and pages added, on a site built from code. */
  parts?: boolean;
  mode: 'html' | 'source';
  storage: string;
  /** Public sitemap path on this site. Enabled by default for sites built from code. */
  sitemap?: boolean | string;
  version: string;
  /**
   * The editor was started on a developer's own computer by the plain start command. Publishing makes a Git
   * commit in the folder and nothing is live until the developer pushes or deploys it.
   */
  local?: boolean;
  /** Only with `local`: the folder has no settings file, so setup has not been run there. */
  fresh?: boolean;
  /** Only with `fresh`, and only for the owner: what the link "Tell us it worked" fills in. */
  about?: About;
  /** Only with `local`, and only for a page open on that same computer: the command for a new password, and the one account there is. */
  reset?: { command: string; email: string };
  liveUrl: string;
  /** Only with `local`: the live site's address from the settings, for its sitemap and for addresses written into pages. Never for a link. */
  publicUrl?: string;
  cleanUrls: boolean;
  mediaDir: string;
  collections: { name: string; dir: string; template: string }[];
  blockInEditor: string[];
}

export interface PageInfo {
  path: string;
  url: string;
  sha: string;
  size: number;
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonical: string;
  noindex: boolean;
  forward?: string;
  h1: string;
  words: number;
  images: { src: string; alt: string | null }[];
  links: string[];
  warnings: number;
}

export interface MediaInfo {
  path: string;
  sha: string;
  size: number;
  image: boolean;
}

export interface RouteInfo {
  /** Address on the site, such as "/about". */
  url: string;
  /** The code file that makes the page, when it is known. */
  file: string;
}

export interface Site {
  head: string;
  layouts?: import('../engine/components.ts').EditableComponent[];
  pages: PageInfo[];
  media: MediaInfo[];
  /** For sites built from code: the addresses the site serves. */
  routes: RouteInfo[];
  hasSitemap: boolean;
  /** Old addresses that send visitors on to a new page. */
  forwards?: { from: string; to: string }[];
  /** A saved change has not reached the live site yet. */
  notSent?: boolean;
  /** Files of pages that are not saved as UTF-8, which is why they are missing from the list of pages. */
  unreadable?: string[];
}

/** Why a saved change is not on the live site yet. */
export type NotSent = 'conflict' | 'unreachable' | 'developer';

/** What the site answers after it saved a change. */
export interface Committed {
  commit?: string;
  live?: boolean;
  notSent?: NotSent;
  /** The site's own sentence about why the change is waiting, when it has one. */
  reason?: string;
}

export interface Commit {
  id: string;
  message: string;
  author: string;
  email: string;
  date: string;
  viaEditor: boolean;
  files: { path: string; status: 'added' | 'modified' | 'removed' }[];
}

export interface ChangeIn {
  path: string;
  content?: string;
  base64?: string;
  delete?: boolean;
  baseSha?: string | null;
}

export interface ChangeRequest {
  id: string;
  from: string;
  page: string;
  text: string;
  createdAt: string;
  status: 'open' | 'done';
}

declare global {
  interface Window {
    __SA__: { base: string; api: string; v: string };
    /** The first sign-in check, started by the page before this code arrived. */
    __SA_BOOT__?: Promise<Response>;
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public data: any,
  ) {
    super(message);
  }
}

export const BASE = window.__SA__?.base || '/pagemancer';
const API = window.__SA__?.api || `${BASE}/api`;

const remote = new URL(API, location.href).origin !== location.origin;
const TOKEN_KEY = `sa-token:${API}`;
let sourceSite = false;

function token(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function keepToken(t: string | undefined | null): void {
  try {
    if (t) localStorage.setItem(TOKEN_KEY, t);
    else if (t === null) localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode */
  }
}

export let onSignedOut: () => void = () => undefined;
export function setSignedOutHandler(fn: () => void): void {
  onSignedOut = fn;
}

export async function call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (method !== 'GET') headers['x-site-admin'] = '1';
  if (body !== undefined) headers['content-type'] = 'application/json';
  const t = remote ? token() : null;
  if (t) headers.authorization = `Bearer ${t}`;
  // Something the person pressed is bringing the site's files up to date. What is read next is read after that.
  if (method === 'GET' && underWay) await underWay;
  let res: Response;
  const started = method === 'GET' && path === 'boot' ? window.__SA_BOOT__ : undefined;
  window.__SA_BOOT__ = undefined;
  try {
    res = await started?.catch(() => undefined) ?? await fetch(`${API}/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: 'same-origin' });
  } catch {
    throw new ApiError(0, 'Could not reach the site. Check your connection and try again.', null);
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    if (res.status === 401 && path !== 'login' && path !== 'boot') onSignedOut();
    throw new ApiError(res.status, (data && typeof data.error === 'string' && data.error) || 'The site could not do that just now. Try again in a minute.', data);
  }
  if (path === 'boot') sourceSite = data.mode === 'source';
  return data as T;
}

let underWay: Promise<void> | null = null;
/** What a press is bringing in right now, or null. It settles after 8 seconds at most and never fails. */
export const syncing = (): Promise<void> | null => underWay;
let lastSync = -Infinity;

/**
 * Bring in what a developer changed in the site's files and send on what is still waiting.
 *
 * This can make a commit and push, so it is only ever called from something the person presses
 * inside the admin: choosing a page to edit, choosing History, pressing Refresh or "Try again".
 * Never when the admin loads and never when a screen is opened straight from an address, because
 * a link on another site can do both.
 *
 * It asks at most once in 10 seconds. What the screen reads next waits for it, for 8 seconds at
 * most, and the screen carries on whether it worked or not.
 */
export function syncOnPress(): Promise<void> {
  if (underWay) return underWay;
  if (Date.now() - lastSync < 10_000) return Promise.resolve();
  lastSync = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const asked = call('POST', 'sync', {}).then(() => undefined, () => undefined);
  const run = Promise.race([asked, new Promise<void>((done) => (timer = setTimeout(done, 8000)))]).then(() => {
    clearTimeout(timer);
    if (underWay === run) underWay = null;
  });
  underWay = run;
  return run;
}

export const get = <T = any>(path: string) => call<T>('GET', path);
export const post = <T = any>(path: string, body?: unknown) => call<T>('POST', path, body ?? {});
export const patch = <T = any>(path: string, body?: unknown) => call<T>('PATCH', path, body ?? {});
export const del = <T = any>(path: string) => call<T>('DELETE', path);

/** Images cannot send a bearer token. A static admin reads published files from the site. */
export function rawUrl(path: string): string {
  if (remote) {
    const address = (sourceSite && publicAddress(path)) || '/' + path;
    return location.origin + address.split('/').map(encodeURIComponent).join('/');
  }
  return `${API}/raw?path=${encodeURIComponent(path)}`;
}
