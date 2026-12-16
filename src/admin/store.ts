/** One small shared store for the whole admin, plus the drafts people have not published yet. */
import { useEffect, useState } from 'preact/hooks';
import { BASE, get, type Boot, type Site } from './api.ts';
import type { PartStep } from './editor/parts.ts';
import { mergeRoutes } from '../engine/discovery.ts';
import { sitemapRoutes } from './sitemap.ts';

export interface StagedFile {
  /** base64 of the file. */
  base64: string;
  /** Object URL for showing it before it is published. */
  url: string;
  size: number;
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
}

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

export interface State {
  boot: Boot | null;
  site: Site | null;
  siteLoading: boolean;
  findingPages: boolean;
  drafts: Record<string, Draft>;
  staged: Record<string, StagedFile>;
  /** Goes up when someone throws unpublished work away, so an open page can go back to what is live. */
  discards: number;
  toasts: { id: number; text: string; kind: 'ok' | 'error' | 'info'; action?: { label: string; run: () => void } }[];
}

let state: State = { boot: null, site: null, siteLoading: false, findingPages: false, drafts: {}, staged: {}, discards: 0, toasts: [] };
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
    patch = { ...patch, site: null, siteLoading: false, findingPages: false };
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
export function toast(text: string, kind: 'ok' | 'error' | 'info' = 'ok', action?: { label: string; run: () => void }): void {
  const id = toastId++;
  setState({ toasts: [...state.toasts, { id, text, kind, action }] });
  setTimeout(() => setState({ toasts: state.toasts.filter((t) => t.id !== id) }), action ? 9000 : kind === 'error' ? 7000 : 4000);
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
      void sitemapRoutes({ origin: location.origin, liveUrl: boot.liveUrl, adminPath: BASE, sitemap: boot.sitemap, signal }).then((extra) => {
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
    const staged: Record<string, { base64: string; size: number }> = {};
    for (const [k, v] of Object.entries(state.staged)) staged[k] = { base64: v.base64, size: v.size };
    d.transaction(STORE, 'readwrite').objectStore(STORE).put({ drafts: state.drafts, staged }, draftKey());
  } catch {
    /* drafts stay in memory */
  }
}

export async function restoreDrafts(): Promise<void> {
  try {
    const d = await db();
    const saved: any = await new Promise((ok) => {
      const r = d.transaction(STORE).objectStore(STORE).get(draftKey());
      r.onsuccess = () => ok(r.result);
      r.onerror = () => ok(null);
    });
    if (!saved) return;
    const staged: Record<string, StagedFile> = {};
    for (const [k, v] of Object.entries(saved.staged || {}) as [string, { base64: string; size: number }][]) {
      staged[k] = { base64: v.base64, size: v.size, url: URL.createObjectURL(base64Blob(v.base64, k)) };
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

export function stageFile(path: string, f: StagedFile): void {
  setState({ staged: { ...state.staged, [path]: f } });
  persist();
}

export function unstageFile(path: string): void {
  const staged = { ...state.staged };
  if (staged[path]) URL.revokeObjectURL(staged[path].url);
  delete staged[path];
  setState({ staged });
  persist();
}

export function clearPublished(paths: string[]): void {
  const drafts = { ...state.drafts };
  const staged = { ...state.staged };
  for (const p of paths) {
    delete drafts[p];
    if (staged[p]) {
      URL.revokeObjectURL(staged[p].url);
      delete staged[p];
    }
  }
  setState({ drafts, staged });
  persist();
}

export function changeCount(s: State = state): number {
  return Object.values(s.drafts).filter((d) => !d.listsPages).length + Object.keys(s.staged).length;
}

/** Throw away unpublished work the person no longer wants. */
export function discardDraft(path: string): void {
  dropDraft(path);
  setState({ discards: state.discards + 1 });
}
