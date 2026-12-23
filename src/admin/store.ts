/** One small shared store for the whole admin, plus the drafts people have not published yet. */
import { useEffect, useState } from 'preact/hooks';
import { BASE, get, syncOnPress, type Boot, type Site } from './api.ts';
import type { PartStep } from './editor/parts.ts';
import { mergeRoutes } from '../engine/discovery.ts';
import type { KnownRoute } from '../engine/posts.ts';
import { sitemapRoutes } from './sitemap.ts';

export interface StagedFile {
  /** base64 of the file. */
  base64: string;
  /** Object URL for showing it before it is published. */
  url: string;
  size: number;
  /**
   * The version of the file on the site that this one takes the place of, or null when the site has
   * no file at this address yet. Missing on a file that was chosen before versions were recorded.
   */
  replaces?: string | null;
}

export interface Draft {
  path: string;
  /** Blob id the draft started from. null for a page that does not exist yet. */
  baseSha: string | null;
  baseContent: string;
  content: string;
  /** Page this one was copied from, when it is new. */
  copyOf?: string;
  updatedAt: number;
  /** The file after parts of it were copied, moved or removed, before the wording changes that came later. */
  shape?: string;
  steps?: PartStep[];
  /** This draft is a new page on a site built from code. */
  page?: NewPage;
  /** This draft only lists the new pages above, so it goes out and is thrown away together with them. */
  listsPages?: boolean;
  /**
   * Wording that was already waiting in this file when a new page was added to it: the file with
   * only that wording, and with only the new pages. `content` holds both.
   */
  wording?: string;
  routes?: string;
}

/** Whether a draft holds nothing but a list of new pages, so it is not shown or counted as a change of its own. */
export const onlyLists = (d: Draft): boolean => !!d.listsPages && d.wording === undefined;

export interface NewPage {
  from: string;
  to: string;
  title: string;
  day: string;
  /** Files of the copied page -> files of this one. */
  stands: Record<string, string>;
  plain: string;
  /** Every file made or changed for this page. */
  files: string[];
}

/** Wording changes on a site built from code that have not reached their draft yet. Kept up to date by live-store. */
export interface LiveState {
  /** Files with a change that is on its way, waiting or stuck. */
  unsaved: string[];
  /** Files whose save will be tried again on its own. */
  waiting: string[];
  /** Files whose change the site refused, with the site's reason. */
  stuck: Record<string, string>;
}

/** Words that could not be put back by themselves after a code change. They stay until the person discards them. */
export interface LostWords {
  id: string;
  file: string;
  /** What the person typed. */
  words: string;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'ok' | 'error' | 'info';
  action?: { label: string; run: () => void };
  /** Stays until it is closed. */
  sticky?: boolean;
}

export interface State {
  boot: Boot | null;
  site: Site | null;
  siteLoading: boolean;
  findingPages: boolean;
  /** What opening pages here has shown: posts that are in no list of pages, and pages that show the text of a post. */
  opened: KnownRoute[];
  drafts: Record<string, Draft>;
  staged: Record<string, StagedFile>;
  /** Goes up when someone throws unpublished work away, so an open page can go back to what is live. */
  discards: number;
  toasts: Toast[];
  /** This browser cannot keep unpublished work (private window, storage full). */
  notKept: boolean;
  live: LiveState;
  lost: LostWords[];
}

let state: State = { boot: null, site: null, siteLoading: false, findingPages: false, opened: [], drafts: {}, staged: {}, discards: 0, toasts: [], notKept: false, live: { unsaved: [], waiting: [], stuck: {} }, lost: [] };
const listeners = new Set<() => void>();
let siteRequest = 0;
let discovery: AbortController | undefined;

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State>): void {
  if ('boot' in patch && state.boot?.user?.id !== patch.boot?.user?.id) {
    siteRequest++;
    discovery?.abort();
    patch = { ...patch, site: null, siteLoading: false, findingPages: false, opened: [] };
  }
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
}

export function useStore<T>(pick: (s: State) => T): T {
  const [, force] = useState(0);
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
  return pick(state);
}

let toastId = 1;
/** Show a short message. One that reports a problem stays until it is closed; the others leave on their own. */
export function toast(text: string, kind: 'ok' | 'error' | 'info' = 'ok', action?: { label: string; run: () => void }, sticky = kind === 'error'): number {
  // The same problem is said once, not stacked.
  const same = sticky ? state.toasts.find((t) => t.sticky && t.text === text && t.kind === kind) : undefined;
  if (same) return same.id;
  const id = toastId++;
  let toasts = [...state.toasts, { id, text, kind, action, sticky }];
  const standing = toasts.filter((t) => t.sticky);
  if (standing.length > 4) toasts = toasts.filter((t) => t !== standing[0]);
  setState({ toasts });
  if (!sticky) setTimeout(() => dismissToast(id), action ? 9000 : 4000);
  return id;
}

export function dismissToast(id: number): void {
  if (state.toasts.some((t) => t.id === id)) setState({ toasts: state.toasts.filter((t) => t.id !== id) });
}

export async function loadSite(quiet = false): Promise<Site | null> {
  const boot = state.boot;
  if (!boot?.user) return null;
  const request = ++siteRequest;
  discovery?.abort();
  setState({ siteLoading: !quiet, findingPages: false });
  try {
    const site = await get<Site>('site');
    if (request !== siteRequest) return null;
    const source = boot.mode === 'source';
    if (source) {
      site.routes = mergeRoutes(site.routes || [], new URL(location.origin), BASE);
      if (!site.routes.length) site.routes.push({ url: '/', file: '' });
    }
    const findingPages = source && boot.sitemap !== false;
    setState({ site, siteLoading: false, findingPages });
    // Show file-backed pages immediately. A slow sitemap must never hold up the editor.
    if (findingPages) {
      discovery = new AbortController();
      const { signal } = discovery;
      void sitemapRoutes({ origin: location.origin, liveUrl: boot.local ? boot.publicUrl : boot.liveUrl, adminPath: BASE, sitemap: boot.sitemap, signal }).then((extra) => {
        if (signal.aborted || request !== siteRequest || state.site !== site) return;
        if (!extra.length) return setState({ findingPages: false });
        const routes = mergeRoutes([...site.routes, ...extra], new URL(location.origin), BASE);
        setState({ site: routes.length > site.routes.length ? { ...site, routes } : site, findingPages: false });
      });
    }
    return site;
  } catch (e) {
    if (request !== siteRequest) return null;
    setState({ siteLoading: false });
    if (!quiet) toast((e as Error).message, 'error');
    return null;
  }
}

/**
 * Load the site again because the person pressed Refresh or "Try again". What a developer changed
 * in the site's files is brought in first. Only for a press: see syncOnPress.
 */
export function reloadSite(): Promise<Site | null> {
  void syncOnPress();
  return loadSite();
}

// ---------------------------------------------------------------- drafts

const DB = 'site-admin';
const STORE = 'drafts';

function db(): Promise<IDBDatabase> {
  return new Promise((ok, bad) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => ok(r.result);
    r.onerror = () => bad(r.error);
  });
}

/** Where keeping work in this browser failed last time it was tried. */
const lost = { db: false, local: false };

/** Record whether this browser could keep unpublished work, in its database or in its small storage. */
export function keptIn(where: 'db' | 'local', ok: boolean): void {
  lost[where] = !ok;
  const notKept = lost.db || lost.local;
  if (notKept !== state.notKept) setState({ notKept });
}

function draftKey(): string {
  return `${location.host}${window.__SA__?.base || ''}`;
}

let saveTimer: number | undefined;
function persist(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(flushDrafts, 300);
}

/** Write unpublished work to this browser's storage right now (used when the tab is being closed). */
export async function flushDrafts(): Promise<void> {
  clearTimeout(saveTimer);
  try {
    const d = await db();
    try {
      const staged: Record<string, { base64: string; size: number; replaces?: string | null }> = {};
      for (const [k, v] of Object.entries(state.staged)) staged[k] = { base64: v.base64, size: v.size, ...(v.replaces !== undefined ? { replaces: v.replaces } : {}) };
      await new Promise<void>((ok, bad) => {
        const tx = d.transaction(STORE, 'readwrite');
        tx.oncomplete = () => ok();
        tx.onerror = () => bad(tx.error);
        tx.onabort = () => bad(tx.error);
        tx.objectStore(STORE).put({ drafts: state.drafts, staged }, draftKey());
      });
    } finally {
      d.close();
    }
    keptIn('db', true);
  } catch {
    // Drafts stay in memory, and the person is told to publish before closing the tab.
    keptIn('db', false);
  }
}

export async function restoreDrafts(): Promise<void> {
  let d: IDBDatabase;
  try {
    d = await db();
  } catch {
    keptIn('db', false);
    return;
  }
  try {
    const saved: any = await new Promise((ok) => {
      const r = d.transaction(STORE).objectStore(STORE).get(draftKey());
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    });
    if (!saved) return;
    const staged: Record<string, StagedFile> = {};
    for (const [k, v] of Object.entries(saved.staged || {}) as [string, { base64: string; size: number; replaces?: string | null }][]) {
      staged[k] = { base64: v.base64, size: v.size, url: URL.createObjectURL(base64Blob(v.base64, k)), ...(v.replaces !== undefined ? { replaces: v.replaces } : {}) };
    }
    setState({ drafts: saved.drafts || {}, staged });
  } catch {
    /* nothing saved */
  }
}

export function base64Blob(b64: string, name: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  const type = ext === 'svg' ? 'image/svg+xml' : ext === 'jpg' ? 'image/jpeg' : ext === 'pdf' ? 'application/pdf' : `image/${ext}`;
  return new Blob([bytes], { type });
}

export function putDraft(d: Draft): void {
  const drafts = { ...state.drafts };
  if (d.content === d.baseContent && d.baseSha !== null) delete drafts[d.path];
  else drafts[d.path] = { ...d, updatedAt: Date.now() };
  setState({ drafts });
  persist();
}

export function dropDraft(path: string): void {
  const drafts = { ...state.drafts };
  delete drafts[path];
  setState({ drafts });
  persist();
}

/**
 * The version of the site's file that a file staged at this address takes the place of: null when
 * the site has none. A file that is staged a second time still replaces what the site had the first time.
 */
function replacedBy(path: string): string | null {
  const before = state.staged[path];
  if (before && before.replaces !== undefined) return before.replaces;
  return state.site?.media.find((m) => m.path === path)?.sha ?? null;
}

/**
 * Keep a file as an unpublished change. Every way to add or replace a file ends here, so this is
 * where the version it replaces is written down. Publishing sends it, and the site refuses the file
 * when someone else has changed that file since.
 */
export function stageFile(path: string, f: Omit<StagedFile, 'replaces'>): void {
  setState({ staged: { ...state.staged, [path]: { base64: f.base64, url: f.url, size: f.size, replaces: replacedBy(path) } } });
  persist();
}

/**
 * A file that was chosen before versions were recorded. Nobody can tell whether it is new or takes
 * the place of one that has been changed or deleted on the site since, so it stays out of a publish
 * until it is picked again or thrown away.
 */
export function pickAgain(f: StagedFile): boolean {
  return f.replaces === undefined;
}

export function unstageFile(path: string): void {
  const staged = { ...state.staged };
  if (staged[path]) URL.revokeObjectURL(staged[path].url);
  delete staged[path];
  setState({ staged });
  persist();
}

/**
 * Forget what a publish sent. Pass what was sent, and a draft or an upload that changed while the
 * request was on its way stays: it is newer than what went out. Returns the drafts that stayed.
 */
export function clearPublished(paths: string[], sent?: { drafts: Record<string, Draft>; staged: Record<string, StagedFile> }): Draft[] {
  const drafts = { ...state.drafts };
  const staged = { ...state.staged };
  const newer: Draft[] = [];
  for (const p of paths) {
    if (drafts[p] && sent && drafts[p] !== sent.drafts[p]) newer.push(drafts[p]);
    else delete drafts[p];
    if (staged[p] && (!sent || staged[p] === sent.staged[p])) {
      URL.revokeObjectURL(staged[p].url);
      delete staged[p];
    }
  }
  setState({ drafts, staged });
  persist();
  return newer;
}

/** The version Git gives a file with these bytes, which is what the site reports. Empty when this browser cannot work it out. */
async function versionOf(base64: string): Promise<string> {
  if (!globalThis.crypto?.subtle) return '';
  const body = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', all)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * After a publish, a newer file waiting at the same address takes the place of the one that just
 * went out, not of the one before it. Its version is worked out from what was sent. The list of
 * files read afterwards is not used: someone else may have changed the file by then, and that has
 * to be refused at the next publish.
 */
export async function followPublished(sent: Record<string, StagedFile>): Promise<void> {
  for (const [path, f] of Object.entries(sent)) {
    const was = f.replaces ?? null;
    const waits = () => {
      const now = state.staged[path];
      return now && now !== f && (now.replaces ?? null) === was ? now : undefined;
    };
    if (!waits()) continue;
    const version = await versionOf(f.base64).catch(() => '');
    const now = waits();
    if (now && version) setState({ staged: { ...state.staged, [path]: { ...now, replaces: version } } });
  }
  persist();
}

export function changeCount(s: State = state): number {
  return Object.values(s.drafts).filter((d) => !onlyLists(d)).length + Object.keys(s.staged).length;
}

/**
 * Everything that exists only in this browser: drafts, uploads waiting to be published, and wording
 * changes that are on their way to a draft, waiting for a connection, or refused by the site.
 */
export function unsavedWork(s: State = state): number {
  return changeCount(s) + s.live.unsaved.filter((f) => !s.drafts[f] || onlyLists(s.drafts[f])).length;
}

let forgetLive: (path: string) => void = () => undefined;
/** The wording editor registers how to forget a file's unsaved changes, so a discard takes those too. */
export function onDiscard(fn: (path: string) => void): void {
  forgetLive = fn;
}

/** Throw away unpublished work the person no longer wants. New pages listed in the same file keep their place in it. */
export function discardDraft(path: string): void {
  const d = state.drafts[path];
  forgetLive(path);
  if (d?.routes !== undefined) putDraft({ ...d, content: d.routes, wording: undefined, routes: undefined });
  else dropDraft(path);
  setState({ discards: state.discards + 1 });
}
