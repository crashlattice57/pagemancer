/** Sends unpublished work to the site and brings in code changes that landed in the meantime. */
import { ApiError, get, post, type ChangeIn, type PageInfo } from './api.ts';
import { merge3, type Conflict } from '../engine/merge.ts';
import { fileLabel } from './lib.ts';
import { clearPublished, getState, loadSite, putDraft, type Draft } from './store.ts';

export interface PendingConflict {
  path: string;
  /** The file as it is on the site now. */
  theirs: string;
  theirSha: string;
  conflicts: Conflict[];
}

export interface PublishResult {
  ok: boolean;
  commit?: string;
  live?: boolean;
  /** Pages where the same lines were changed here and in code. The person has to choose. */
  needChoice?: PendingConflict[];
  /** Pages that picked up a code change automatically. */
  merged?: string[];
  /** Paths that went out. */
  published?: string[];
  error?: string;
}

/** Bring a draft up to date with what the site holds now. Returns the spots that need a human choice. */
export function rebase(d: Draft, theirs: string, theirSha: string, choices?: ('mine' | 'theirs')[]): Conflict[] {
  const r = merge3(d.baseContent, d.content, theirs, choices);
  if (r.conflicts.length && !choices) return r.conflicts;
  // Positions recorded against the old code mean nothing in the combined text.
  putDraft({ ...d, shape: undefined, steps: undefined, baseSha: theirSha, baseContent: theirs, content: r.text });
  return [];
}

/** Check every draft against the latest list of pages and fold in code changes where that is safe. */
export async function refreshDrafts(pages: PageInfo[]): Promise<PendingConflict[]> {
  const out: PendingConflict[] = [];
  for (const d of Object.values(getState().drafts)) {
    const page = pages.find((p) => p.path === d.path);
    if (!page || d.baseSha === null || page.sha === d.baseSha) continue;
    try {
      const f = await get<{ content: string; sha: string }>(`file?path=${encodeURIComponent(d.path)}`);
      const conflicts = rebase(d, f.content, f.sha);
      if (conflicts.length) out.push({ path: d.path, theirs: f.content, theirSha: f.sha, conflicts });
    } catch {
      /* the page may have been removed; publishing will say so */
    }
  }
  return out;
}

/**
 * Decides what to send for one page. Return the text to publish, 'skip' to leave the page out,
 * or 'stale' when the choice was made against a version that has since been combined with a code change.
 */
export type Picker = (d: Draft, attempt: number) => string | 'skip' | 'stale';

const SKIP = 'skip';
const STALE = 'stale';

export async function publish(message: string, paths?: string[], pick?: Picker): Promise<PublishResult> {
  const merged: string[] = [];
  for (let attempt = 0; attempt < 3; attempt++) {
    const s = getState();
    const changes: ChangeIn[] = [];
    const copyOf: Record<string, string> = {};
    const pages: { from: string; to: string; title: string; day: string }[] = [];
    const steps: Record<string, { texts: [number, string][]; at: [number, number]; op: string }[]> = {};
    /** Pages where only part of the draft goes out. The rest stays as an unpublished change. */
    const partial: { path: string; sent: string; full: string; draft: Draft }[] = [];
    for (const d of Object.values(s.drafts)) {
      if (paths && !paths.includes(d.path)) continue;
      let content = d.content;
      if (pick && d.baseSha !== null) {
        const r = pick(d, attempt);
        if (r === STALE) return { ok: false, merged, error: 'A code change landed while you were reviewing. Look over the list once more, then publish.' };
        if (r === SKIP || r === d.baseContent) continue;
        if (r !== d.content) partial.push({ path: d.path, sent: r, full: d.content, draft: d });
        content = r;
      }
      changes.push({ path: d.path, content, baseSha: d.baseSha });
      if (d.copyOf) copyOf[d.path] = d.copyOf;
      if (d.page) pages.push({ from: d.page.from, to: d.page.to, title: d.page.title, day: d.page.day });
      if (d.steps?.length) steps[d.path] = d.steps.map(({ texts, at, op }) => ({ texts, at, op }));
    }
    for (const [path, f] of Object.entries(s.staged)) {
      if (paths && !paths.includes(path)) continue;
      changes.push({ path, base64: f.base64 });
    }
    if (!changes.length) return { ok: false, error: 'There is nothing to publish.' };
    try {
      const r = await post<{ commit: string; live?: boolean }>('publish', { message, changes, copyOf, pages, steps });
      clearPublished(changes.map((c) => c.path));
      const site = await loadSite(true);
      for (const p of partial) {
        const page = site?.pages.find((x) => x.path === p.path);
        putDraft({ ...p.draft, baseSha: page ? page.sha : p.draft.baseSha, baseContent: page ? p.sent : p.draft.baseContent, content: p.full });
      }
      return { ok: true, commit: r.commit, live: r.live, merged, published: changes.map((c) => c.path) };
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || !e.data?.conflicts) return { ok: false, error: (e as Error).message };
      const need: PendingConflict[] = [];
      for (const c of e.data.conflicts as { path: string; sha: string | null; content: string | null }[]) {
        const d = getState().drafts[c.path];
        if (!d || c.content === null || c.sha === null) {
          return { ok: false, error: `"${c.path}" was changed or removed by someone else. Reload the page and try again.` };
        }
        const conflicts = rebase(d, c.content, c.sha);
        if (conflicts.length) need.push({ path: c.path, theirs: c.content, theirSha: c.sha, conflicts });
        else merged.push(c.path);
      }
      if (need.length) return { ok: false, needChoice: need, merged };
      // Merged cleanly: try again with the combined text.
    }
  }
  return { ok: false, error: 'The site keeps changing while you publish. Wait a moment and try again.' };
}

/** A short line for the history: which pages changed. */
export function describe(paths: string[], pages: PageInfo[], staged: number): string {
  const names = paths.map((p) => {
    const page = pages.find((x) => x.path === p);
    if (/^index\.html?$/i.test(p)) return 'the home page';
    const t = page ? page.h1 || page.title || p : /\.html?$/i.test(p) ? p : fileLabel(p);
    return t.length > 56 ? t.slice(0, 54).trimEnd() + '…' : t;
  });
  let s = '';
  const drafts = getState().drafts;
  const fresh = paths.flatMap((p) => drafts[p]?.page?.title ?? []);
  if (fresh.length) return `Add the page ${fresh.join(', ')}`;
  if (getState().boot?.mode === 'source' && names.length) {
    const where = [...new Set(paths.map((p) => (p === 'index.html' ? 'the whole site' : fileLabel(p))))];
    const did = paths.some((p) => drafts[p]?.steps?.length) ? 'Change' : 'Change wording in';
    s = where.length === 1 ? `${did} ${where[0]}` : where.length === 2 ? `${did} ${where[0]} and ${where[1]}` : `${did} ${where[0]} and ${where.length - 1} more places`;
  } else if (names.length === 1) s = `Edit ${names[0]}`;
  else if (names.length === 2) s = `Edit ${names[0]} and ${names[1]}`;
  else if (names.length > 2) s = `Edit ${names[0]} and ${names.length - 1} more pages`;
  if (staged) s = s ? `${s}, add ${staged} file${staged === 1 ? '' : 's'}` : `Add ${staged} file${staged === 1 ? '' : 's'}`;
  return s || 'Update the site';
}

/** Ask the server until the published page is what visitors get, or time runs out. */
export async function waitUntilLive(path: string, onTick?: (seconds: number) => void, limitSeconds = 240): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    try {
      const r = await get<{ live: boolean }>(`live?path=${encodeURIComponent(path)}`);
      if (r.live) return true;
    } catch {
      /* keep trying */
    }
    const waited = (Date.now() - start) / 1000;
    if (waited > limitSeconds) return false;
    onTick?.(Math.round(waited));
    await new Promise((r) => setTimeout(r, waited < 20 ? 2500 : 6000));
  }
}
