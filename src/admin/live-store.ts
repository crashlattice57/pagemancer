/**
 * Unpublished wording changes on a site built from code. Each change points at one piece of text
 * in one code file; together they become the draft of that file, which publishes like any other page.
 */
import { normalize } from '../engine/live-normalize.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { ApiError, post } from './api.ts';
import { rebase } from './publish.ts';
import { dropDraft, flushDrafts, getState, putDraft, type Draft } from './store.ts';

interface Edit {
  end: number;
  newText: string;
  /** What the code said before, as the page shows it. */
  was?: string;
}

const edits = new Map<string, Map<number, Edit>>();
let componentFiles = new Set<string>();
/** The draft text each file's edits describe, so a draft changed elsewhere (a merge, a discard) is noticed. */
const known = new Map<string, string>();
/** Files whose unpublished change is more than wording, which this editor cannot show piece by piece. */
const opaque = new Set<string>();
const timers = new Map<string, number>();
const running = new Map<string, Promise<void>>();
/** Wording that went out a moment ago. A site that is still rebuilding shows the old words for a while. */
const RECENT = `sa-live-recent:${location.host}${window.__SA__?.base || ''}`;
let recent: { from: string; to: string; at: number }[] = [];
try {
  recent = (JSON.parse(localStorage.getItem(RECENT) || '[]') as typeof recent).filter((r) => Date.now() - r.at < 30 * 60_000);
} catch {
  /* starts empty */
}
let onStale: () => void = () => undefined;
let onError: (message: string) => void = () => undefined;

const PENDING = `sa-live-pending:${location.host}${window.__SA__?.base || ''}`;

/** Edits made in the last moment are kept in the browser at once, so closing the tab mid-save loses nothing. */
function savePending(): void {
  try {
    const out: Record<string, [number, Edit][]> = {};
    for (const file of new Set([...timers.keys(), ...running.keys()])) {
      const m = edits.get(file);
      out[file] = m ? [...m] : [];
    }
    if (Object.keys(out).length) localStorage.setItem(PENDING, JSON.stringify(out));
    else localStorage.removeItem(PENDING);
  } catch {
    /* private mode: the short delay still applies */
  }
}

let resumed = false;
function resumePending(): void {
  if (resumed) return;
  resumed = true;
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING) || '{}') as Record<string, [number, Edit][]>;
    for (const [file, list] of Object.entries(saved)) {
      edits.set(file, new Map(list));
      schedule(file, 0);
    }
  } catch {
    /* nothing to bring back */
  }
}

/** Changes that could not be saved because the code moved under them. They are tried again on the fresh code. */
let stale: { file: string; was: string; newText: string }[] = [];
export function takeStale(): { file: string; was: string; newText: string }[] {
  const out = stale;
  stale = [];
  return out;
}

export function setLiveHandlers(stale: () => void, error: (message: string) => void): void {
  onStale = stale;
  onError = error;
}

export function editedText(e: SourceEntry): string | undefined {
  return edits.get(e.file)?.get(e.start)?.newText;
}

export function isLocked(file: string): boolean {
  return opaque.has(file);
}

export function editCount(): number {
  let n = 0;
  for (const m of edits.values()) n += m.size;
  return n;
}

/** Change one piece of text. Pass the original text to take the change back. */
export function setEdit(e: SourceEntry, text: string): boolean {
  if (opaque.has(e.file)) return false;
  let m = edits.get(e.file);
  if (text === e.text) {
    if (!m || !m.has(e.start)) return true;
    m.delete(e.start);
  } else {
    if (!m) edits.set(e.file, (m = new Map()));
    m.set(e.start, { end: e.end, newText: text, was: e.text });
  }
  schedule(e.file);
  savePending();
  return true;
}

function schedule(file: string, wait = 350): void {
  clearTimeout(timers.get(file));
  timers.set(
    file,
    window.setTimeout(() => {
      timers.delete(file);
      const next = (running.get(file) || Promise.resolve()).then(() => apply(file));
      running.set(file, next);
      next.finally(() => {
        if (running.get(file) === next) running.delete(file);
        savePending();
      });
    }, wait),
  );
}

async function apply(file: string): Promise<void> {
  const m = edits.get(file);
  const list = m ? [...m].map(([start, e]) => ({ start, end: e.end, newText: e.newText, was: e.was })) : [];
  const draft = getState().drafts[file];
  if (!list.length && draft?.shape !== undefined) {
    edits.delete(file);
    known.set(file, draft.shape);
    putDraft({ ...draft, content: draft.shape });
    return;
  }
  if (!list.length) {
    edits.delete(file);
    known.delete(file);
    dropDraft(file);
    return;
  }
  try {
    const r = await post<{ base: string; sha: string | null; content: string }>('source/apply', { path: file, edits: list, from: draft?.shape });
    known.set(file, r.content);
    putDraft({ ...draft, path: file, baseSha: r.sha, baseContent: r.base, content: r.content, updatedAt: Date.now() });
    await flushDrafts();
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) {
      for (const x of edits.get(file)?.values() || []) if (x.was !== undefined) stale.push({ file, was: x.was, newText: x.newText });
      edits.delete(file);
      known.delete(file);
      onStale();
    } else onError((e as Error).message);
  }
}

/** Unpublished wording in a file, as entries counted in file order. */
export function editsIn(file: string, entries: SourceEntry[]): [number, string][] {
  const m = edits.get(file);
  return m ? entries.flatMap((e, i) => (m.has(e.start) ? [[i, m.get(e.start)!.newText] as [number, string]] : [])) : [];
}

/** The file now holds its wording changes in a new shape, so later ones are counted from there. */
export function settleShape(d: Draft): void {
  edits.delete(d.path);
  opaque.delete(d.path);
  known.set(d.path, d.content);
  putDraft(d);
}

/** Go back to how a file's unpublished version was before its last part change. */
export function restoreDraft(file: string, d: Draft | undefined): void {
  edits.delete(file);
  known.delete(file);
  if (d) putDraft(d);
  else dropDraft(file);
}

/** Save everything that is still waiting on its short delay. */
export async function flushEdits(): Promise<void> {
  for (const file of [...timers.keys()]) schedule(file, 0);
  await new Promise((r) => setTimeout(r, 0));
  await Promise.all([...running.values()]);
}

/**
 * Line the edits up with the drafts in the store: pick up drafts from an earlier visit, fold in code
 * changes that landed since, and forget edits whose draft was published or discarded.
 * Returns the files whose draft now clashes with a code change.
 */
export async function syncDrafts(textAt?: (file: string, start: number) => string | undefined, force = false): Promise<string[]> {
  resumePending();
  const stuck: string[] = [];
  const drafts = getState().drafts;
  for (const file of [...edits.keys()]) {
    if (drafts[file] || timers.has(file) || running.has(file)) continue;
    // A time or option value is meaningful only to its own component. Never use it
    // as an alias for identical text in another part of the site.
    if (!componentFiles.has(file)) {
      for (const e of edits.get(file)!.values()) if (e.was !== undefined) recent.push({ from: e.was, to: e.newText, at: Date.now() });
    }
    edits.delete(file);
    known.delete(file);
  }
  for (const file of [...opaque]) if (!drafts[file]) opaque.delete(file);
  recent = recent.filter((r) => Date.now() - r.at < 30 * 60_000).slice(-200);
  try {
    localStorage.setItem(RECENT, JSON.stringify(recent));
  } catch {
    /* kept for this visit only */
  }

  for (let d of Object.values(drafts)) {
    if ((d.baseSha === null && d.shape === undefined) || /\.html?$/i.test(d.path)) continue;
    if (timers.has(d.path) || running.has(d.path)) continue;
    if (!force && known.get(d.path) === d.content) continue;
    try {
      let r = await post<{ base: string; sha: string | null; edits: { start: number; end: number; newText: string }[] | null }>('source/diff', { path: d.path, content: d.content, from: d.shape });
      if (r.sha !== null && r.sha !== d.baseSha) {
        const conflicts = rebase(d, r.base, r.sha);
        if (conflicts.length) {
          stuck.push(d.path);
          opaque.add(d.path);
          edits.delete(d.path);
          known.set(d.path, d.content);
          continue;
        }
        const cur = getState().drafts[d.path];
        if (!cur) {
          edits.delete(d.path);
          known.delete(d.path);
          continue;
        }
        d = cur;
        r = await post('source/diff', { path: d.path, content: d.content, from: d.shape });
      }
      if (!r.edits) {
        opaque.add(d.path);
        edits.delete(d.path);
      } else {
        opaque.delete(d.path);
        const m = new Map<number, Edit>();
        for (const x of r.edits) m.set(x.start, { end: x.end, newText: x.newText, was: textAt?.(d.path, x.start) });
        edits.set(d.path, m);
      }
      known.set(d.path, d.content);
    } catch {
      /* the file may be gone; publishing will say so */
    }
  }
  return stuck;
}

/** New wording for text the page still shows the old way, right after a publish. */
export function aliasFor(text: string): string | undefined {
  const n = normalize(text);
  if (!n) return undefined;
  for (let i = recent.length - 1; i >= 0; i--) if (normalize(recent[i].from) === n) return recent[i].to;
  return undefined;
}

/** Call when the index was loaded again, so stale positions are never sent. */
export function forgetPositions(registered = new Set<string>()): void {
  componentFiles = registered;
  known.clear();
}
