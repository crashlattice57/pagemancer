/** Sends unpublished work to the site and brings in code changes that landed in the meantime. */
import { isStylesheet } from '../engine/theme.ts';
import { ApiError, get, post, type ChangeIn, type Committed, type NotSent, type PageInfo } from './api.ts';
import { changesBetween, merge3, type Conflict } from '../engine/merge.ts';
import { say } from './errors.ts';
import { fileLabel, pageTitle } from './lib.ts';
import { flushEdits, generation, staleFiles, unsettled } from './live-store.ts';
import { clearPublished, dismissToast, flushDrafts, followPublished, getState, loadSite, pickAgain, putDraft, setState, toast, type Draft, type State } from './store.ts';
import { words } from './wording.ts';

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
  /** The change is saved but has not reached the live site yet. */
  notSent?: NotSent;
  /** The site's own sentence about why it is waiting. */
  reason?: string;
  /** Nothing went out, because a change has not reached its draft yet. */
  notSaved?: boolean;
  /** A page that was removed from the site while it was being edited here. */
  removed?: string;
  /** Paths that stayed behind because a change in them, or in a page they belong to, was refused or is missing. */
  leftOut?: string[];
  /** New pages, by name, that stayed behind because one of their files has no unpublished version here. */
  incomplete?: string[];
}

export const NOT_SAVED = 'Some changes are not saved yet. Check your connection, then publish again.';
/** Said when the only thing in the way is wording that waits to be put back after a code change. */
export const CODE_MOVED = 'The site\'s code changed while you were editing, and one of your changes is being put back. Wait a moment, then publish again. If this message stays, open the page in the editor.';
/** The sentence for a publish that is held up by wording that has not been saved. */
export function notSavedSaid(waiting: string[] = unsettled()): string {
  const moved = staleFiles();
  return waiting.length > 0 && waiting.every((f) => moved.includes(f)) ? CODE_MOVED : NOT_SAVED;
}

const NOT_SENT: Record<NotSent, () => string> = {
  developer: () => 'Saved. Other changes in this folder have not been pushed yet. Ask your developer to push them, and this goes out with them.',
  conflict: () => words('conflict'),
  unreachable: () => words('unreachable'),
};

let standing = 0;

/**
 * Say how a change that was just saved went. Every screen that saves straight to the site ends here.
 * Returns true when the change is on its way to visitors, false when it is saved but not sent yet.
 */
export function afterCommit(response: { notSent?: NotSent; reason?: string } | null | undefined, doneMessage: string): boolean {
  const why = response?.notSent;
  if (!why) {
    if (doneMessage) toast(doneMessage);
    return true;
  }
  const site = getState().site;
  if (site && !site.notSent) setState({ site: { ...site, notSent: true } });
  dismissToast(standing);
  // A standing notice, not a success message: it stays until it is closed or the change has been sent.
  // The site's own sentence comes first: it knows why this change is waiting.
  const reason = typeof response?.reason === 'string' ? response.reason.trim() : '';
  standing = toast(reason || (NOT_SENT[why] || NOT_SENT.unreachable)(), 'info', undefined, true);
  return false;
}

/** The saved changes reached the live site, so the notice about them goes away. */
export function clearCommitNotice(): void {
  dismissToast(standing);
  standing = 0;
}

/** New pages that cannot go out because a file made for them has no unpublished version here any more. */
export function incompletePages(drafts: Record<string, Draft>): Draft[] {
  return Object.values(drafts).filter((d) => d.page?.files.some((f) => !drafts[f]));
}

const quoted = (titles: string[]) => titles.map((t) => `"${t}"`).join(', ');

/** What to do about new pages that were left out because a part of them is missing. */
export function incompleteSaid(titles: string[]): string {
  return titles.length === 1
    ? `Part of the new page ${quoted(titles)} is missing. Throw that page away and make it again.`
    : `Parts of the new pages ${quoted(titles)} are missing. Throw those pages away and make them again.`;
}

/**
 * Files that stay out of a publish because the site refused a change in them, or because a new page
 * they belong to is missing one of its files. A new page goes out whole or not at all, so one such
 * file holds back the page and every file made for it.
 * Maps each path to the refused or missing file that holds it back.
 */
export function leftOut(drafts: Record<string, Draft>, stuck: string[]): Map<string, string> {
  const out = new Map<string, string>(stuck.map((f) => [f, f]));
  for (const d of incompletePages(drafts)) for (const f of d.page!.files) if (!drafts[f] && !out.has(f)) out.set(f, f);
  const groups = Object.values(drafts).filter((d) => d.page).map((d) => [...new Set([d.path, ...d.page!.files])]);
  for (let grew = out.size > 0; grew; ) {
    grew = false;
    for (const files of groups) {
      const hit = files.find((f) => out.has(f));
      if (!hit) continue;
      for (const f of files) {
        if (out.has(f)) continue;
        out.set(f, out.get(hit)!);
        grew = true;
      }
    }
  }
  return out;
}

/** A name for a file that a person who does not read code would recognise. */
function nameFor(path: string): string {
  const s = getState();
  const d = s.drafts[path];
  if (d?.page) return d.page.title;
  const p = s.site?.pages.find((x) => x.path === path);
  if (p) return p.h1 || p.title || pageTitle(p.url);
  if (/^index\.html?$/i.test(path)) return 'The home page';
  return /\.html?$/i.test(path) ? pageTitle('/' + path) : fileLabel(path);
}

/** Bring a draft up to date with what the site holds now. Returns the spots that need a human choice. */
export function rebase(d: Draft, theirs: string, theirSha: string, choices?: ('mine' | 'theirs')[]): Conflict[] {
  const r = merge3(d.baseContent, d.content, theirs, choices);
  if (r.conflicts.length && !choices) return r.conflicts;
  // Wording and new pages that share a file are also kept apart, so both move along, with the same choices.
  const along = (part: string | undefined) => {
    if (part === undefined) return undefined;
    const picks = merge3(d.baseContent, part, theirs).conflicts.map((c) => choices?.[r.conflicts.findIndex((x) => x.base === c.base && x.theirs === c.theirs)] ?? 'mine');
    return merge3(d.baseContent, part, theirs, picks).text;
  };
  // Positions recorded against the old code mean nothing in the combined text.
  putDraft({ ...d, wording: along(d.wording), routes: along(d.routes), shape: undefined, steps: undefined, baseSha: theirSha, baseContent: theirs, content: r.text });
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

export const CLASH = 'A code change touched the same spot as one of your unpublished edits. You will be asked which to keep when you publish.';

/** A file's work that stays behind after a publish, as it was put in the list the moment the publish landed. */
interface Kept {
  path: string;
  /** What went out for the file. */
  sent: string;
  /** The draft that was put in the list. Another one in its place later is newer work. */
  mine: Draft;
  /** The file's count of thrown-away work at that moment. */
  gen: number;
}

/**
 * The moment a publish lands, put what did not go out for a file back in the list: changes that
 * were switched off, or ones made while the request was on its way. `sent` is what went out.
 *
 * Nothing is read from the site yet, so the draft keeps the version it started from. Should the
 * tab close before the file is read, the next publish is stopped and asks which to keep. Positions
 * and the record of a new page describe the file as it was before this publish, so they are dropped.
 */
function keepNow(d: Draft, sent: string): Kept | undefined {
  putDraft({ path: d.path, baseSha: d.baseSha, baseContent: sent, content: d.content, updatedAt: d.updatedAt, ...(d.listsPages ? { listsPages: true } : {}) });
  const mine = getState().drafts[d.path];
  return mine ? { path: d.path, sent, mine, gen: generation(d.path) } : undefined;
}

/**
 * Bring what was kept for a file up to date with the site.
 *
 * The site may hold more than what was sent, because a developer's change to another part of the
 * same file is combined with a publish. So the file is read as it is now and the work is carried
 * over onto that. When the two cannot be combined, or the file cannot be read, the draft keeps the
 * version it started from, so the next publish is stopped and asks which to keep.
 *
 * The person can keep working while the file is read. Work that was thrown away meanwhile is never
 * put back, and a newer edit is carried over in place of the one that was kept.
 */
async function keepRest(k: Kept): Promise<'kept' | 'merged' | 'clash'> {
  const gone = () => generation(k.path) !== k.gen || !getState().drafts[k.path];
  if (gone()) return 'kept';
  let now: { content: string; sha: string } | undefined;
  try {
    now = await get<{ content: string; sha: string }>(`file?path=${encodeURIComponent(k.path)}`);
  } catch {
    /* read again at the next publish */
  }
  if (gone()) return 'kept';
  // The draft already in the list is the conservative one, so nothing is written here.
  if (!now || typeof now.content !== 'string' || typeof now.sha !== 'string') return 'clash';
  const cur = getState().drafts[k.path];
  if (cur !== k.mine) {
    // Saved again from the site's present version: it is up to date already.
    if (cur.baseSha === now.sha) return 'kept';
    // Not an edit on top of the draft that was kept. Its own starting point stands, and the next publish checks it.
    if (cur.baseSha !== k.mine.baseSha || cur.baseContent !== k.mine.baseContent) return 'kept';
  }
  const rest: Draft = { path: cur.path, baseSha: now.sha, baseContent: k.sent, content: cur.content, updatedAt: cur.updatedAt, ...(cur.listsPages ? { listsPages: true } : {}) };
  if (now.content === k.sent) {
    putDraft(rest);
    return 'kept';
  }
  const r = merge3(k.sent, cur.content, now.content);
  if (r.conflicts.length) return 'clash';
  putDraft({ ...rest, baseContent: now.content, content: r.text });
  return 'merged';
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
  // Every way to publish comes through here, so this is where unsaved wording is checked.
  const saved = await flushEdits();
  if (saved.waiting.length) return { ok: false, merged, notSaved: true, error: notSavedSaid(saved.waiting) };
  for (let attempt = 0; attempt < 3; attempt++) {
    const s = getState();
    const left = leftOut(s.drafts, saved.stuck);
    const incomplete = incompletePages(s.drafts).filter((d) => !paths || paths.includes(d.path)).map((d) => d.page!.title);
    const changes: ChangeIn[] = [];
    const copyOf: Record<string, string> = {};
    const pages: { from: string; to: string; title: string; day: string }[] = [];
    const steps: Record<string, { texts: [number, string][]; at: [number, number]; op: string }[]> = {};
    /** Pages where only part of the draft goes out. The rest stays as an unpublished change. */
    const partial: { path: string; sent: string; full: string; draft: Draft }[] = [];
    for (const d of Object.values(s.drafts)) {
      if (paths && !paths.includes(d.path)) continue;
      if (left.has(d.path)) continue;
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
    let again = 0;
    for (const [path, f] of Object.entries(s.staged)) {
      if (paths && !paths.includes(path)) continue;
      if (pickAgain(f)) {
        again++;
        continue;
      }
      // A file that takes the place of one on the site says which version it replaces. A new file says nothing.
      changes.push({ path, base64: f.base64, ...(typeof f.replaces === 'string' ? { baseSha: f.replaces } : {}) });
    }
    if (!changes.length) {
      const why = incomplete.length && !saved.stuck.length ? incompleteSaid(incomplete) : 'The changes that are left can\'t be saved.';
      const error = left.size ? `Nothing was published. ${why}` : again ? `Nothing was published. ${again === 1 ? 'One picture has' : `${again} pictures have`} to be picked again first.` : 'There is nothing to publish.';
      return { ok: false, merged, leftOut: [...left.keys()], incomplete, error };
    }
    try {
      // A change that is saved but could not be sent on yet still counts as published here.
      const r = await post<Committed>('publish', { message, changes, copyOf, pages, steps });
      // Only what was sent is forgotten. Work that changed while the request was on its way is newer and stays.
      const newer = clearPublished(changes.map((c) => c.path), s);
      // What did not go out is back in the list in the same breath, and written to the browser
      // before anything is asked of the site: closing the tab now loses none of it.
      const rest = [
        ...partial.filter((p) => !newer.some((d) => d.path === p.path)).map((p) => keepNow({ ...p.draft, content: p.full }, p.sent)),
        ...newer.map((d) => keepNow(d, changes.find((c) => c.path === d.path)!.content!)),
      ].filter((k) => k !== undefined);
      const files = Object.fromEntries(changes.filter((c) => c.base64 !== undefined).map((c) => [c.path, s.staged[c.path]]));
      await followPublished(files);
      // Always, not only when something stayed behind: a picture added while the request was on its
      // way is in the list now, and it must be in the browser's own copy before the tab can close.
      await flushDrafts();
      await loadSite(true);
      // Also a file that was chosen while the list of files on the screen was still the old one.
      await followPublished(files);
      let clash = false;
      for (const k of rest) {
        const how = await keepRest(k);
        if (how === 'merged') merged.push(k.path);
        clash ||= how === 'clash';
      }
      if (clash) toast(CLASH, 'info');
      // Once more, as the last thing: what was written above, and a picture added while the site
      // was being read again, would otherwise wait for the short delay before a write.
      await flushDrafts();
      return { ok: true, commit: r.commit, live: r.live, merged, published: changes.map((c) => c.path), notSent: r.notSent, reason: r.reason, leftOut: [...left.keys()], incomplete };
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 409 || !e.data?.conflicts) return { ok: false, merged, error: say(e) };
      const need: PendingConflict[] = [];
      for (const c of e.data.conflicts as { path: string; sha: string | null; content: string | null }[]) {
        const d = getState().drafts[c.path];
        if (c.sha === null) {
          return { ok: false, merged, removed: c.path, error: `${nameFor(c.path)} was removed from the site while you were editing. Throw away your changes to it, or ask for a change.` };
        }
        if (!d || c.content === null) {
          return { ok: false, merged, error: `${nameFor(c.path)} was changed by someone else while you were editing. Look over the list once more, then publish.` };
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

/** What the review list was drawn from. */
export type Reviewed = Pick<State, 'drafts' | 'staged' | 'site'>;

export type ReviewStep = { go: true; off: Record<string, boolean> } | { go: false; why: 'changed' | 'confirm' };

/**
 * Move the switches of one file onto its list of changes as it is after a save. A switch belongs
 * to a change, not to its place in the list, so it follows the change when the save adds one above
 * it. Returns null when a switched-off change cannot be found again for certain.
 */
function carryOff(off: Record<string, boolean>, was: Draft, now: Draft | undefined): Record<string, boolean> | null {
  const mark = was.path + '#';
  const mine = Object.keys(off).filter((k) => off[k] && k.startsWith(mark));
  if (!mine.length) return off;
  const next = Object.fromEntries(Object.entries(off).filter(([k]) => !k.startsWith(mark)));
  if (!now) return next;
  const same = (a: { before: string; after: string }, b: { before: string; after: string }) => a.before === b.before && a.after === b.after;
  const old = changesBetween(was.baseContent, was.content);
  const fresh = changesBetween(now.baseContent, now.content);
  for (const k of mine) {
    const row = old[Number(k.slice(mark.length))];
    if (!row) continue;
    const hits = fresh.flatMap((r, i) => (same(r, row) ? [i] : []));
    if (hits.length !== 1 || old.filter((r) => same(r, row)).length !== 1) return null;
    next[mark + hits[0]] = true;
  }
  return next;
}

/**
 * Decide what a press on Publish does once the wording typed a moment ago has been saved.
 *
 * `shown` is what the list was drawn from, `before` and `after` are the store around that save,
 * and `pending` names the files the save was for. `shared` gives the files whose change reaches
 * more than one page, which is what the tick in the review covers.
 *  - the list was already out of date when the button was pressed: stop
 *  - the save changed the list, for the files it was for: carry on with the list as it is now
 *  - anything else changed meanwhile, or a switched-off change cannot be found again: stop
 *  - the save added a shared change the tick did not cover: ask for the tick again
 */
export function reviewStep(p: {
  shown: Reviewed;
  before: Reviewed;
  after: Reviewed;
  pending: string[];
  off: Record<string, boolean>;
  shared: (drafts: Record<string, Draft>, off: Record<string, boolean>) => string[];
}): ReviewStep {
  const same = (a: Reviewed, b: Reviewed) => a.drafts === b.drafts && a.staged === b.staged && a.site === b.site;
  if (!same(p.shown, p.before)) return { go: false, why: 'changed' };
  if (same(p.before, p.after)) return { go: true, off: p.off };
  if (p.after.staged !== p.before.staged || p.after.site !== p.before.site) return { go: false, why: 'changed' };
  let off = p.off;
  for (const path of new Set([...Object.keys(p.before.drafts), ...Object.keys(p.after.drafts)])) {
    const was = p.before.drafts[path];
    const now = p.after.drafts[path];
    if (was === now) continue;
    if (!p.pending.includes(path)) return { go: false, why: 'changed' };
    if (!was) continue;
    const next = carryOff(off, was, now);
    if (!next) return { go: false, why: 'changed' };
    off = next;
  }
  const covered = p.shared(p.before.drafts, p.off);
  if (p.shared(p.after.drafts, off).some((f) => !covered.includes(f))) return { go: false, why: 'confirm' };
  return { go: true, off };
}

/**
 * The first half of a press on Publish in the review: check the list is still the one on screen,
 * save the wording typed a moment ago, and say whether the publish goes ahead. A change the save
 * itself made to the list never stops it.
 */
export async function saveForPublish(shown: Reviewed, off: Record<string, boolean>, shared: (drafts: Record<string, Draft>, off: Record<string, boolean>) => string[]): Promise<ReviewStep | { go: false; why: 'unsaved' }> {
  const view = (): Reviewed => ({ drafts: getState().drafts, staged: getState().staged, site: getState().site });
  const before = view();
  // Looked at before anything is saved, so only a change made somewhere else counts as one.
  if (before.drafts !== shown.drafts || before.staged !== shown.staged || before.site !== shown.site) return { go: false, why: 'changed' };
  const pending = unsettled();
  const saved = await flushEdits();
  if (saved.waiting.length) return { go: false, why: 'unsaved' };
  return reviewStep({ shown, before, after: view(), pending, off, shared });
}

/** A short line for the history: which pages changed. */
export function describe(all: string[], pages: PageInfo[], staged: number): string {
  // A change to colors, fonts or sizes is not wording, and is said by what it is.
  const looks = all.some((p) => isStylesheet(p));
  const paths = all.filter((p) => !isStylesheet(p));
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
  if (looks) s = s ? `${s}, change the design` : 'Change the design';
  if (staged) s = s ? `${s}, add ${staged} file${staged === 1 ? '' : 's'}` : `Add ${staged} file${staged === 1 ? '' : 's'}`;
  return s || 'Update the site';
}

/** Said after a publish when the site has no address in its settings to look at. */
export const UNCHECKED = 'Published. We can\'t check the live page from here, so open it to see the change.';

/**
 * Ask the server until the published page is what visitors get. 'slow' means time ran out, and
 * 'unchecked' that the site cannot be looked at from here at all.
 */
export async function waitUntilLive(path: string, onTick?: (seconds: number) => void, limitSeconds = 240): Promise<'yes' | 'slow' | 'unchecked'> {
  const start = Date.now();
  for (;;) {
    try {
      const r = await get<{ live: boolean; checked?: false }>(`live?path=${encodeURIComponent(path)}`);
      if (r.live) return 'yes';
      // The site has no address in its settings to look at, so asking again gives the same answer.
      if (r.checked === false) return 'unchecked';
    } catch {
      /* keep trying */
    }
    const waited = (Date.now() - start) / 1000;
    if (waited > limitSeconds) return 'slow';
    onTick?.(Math.round(waited));
    await new Promise((r) => setTimeout(r, waited < 20 ? 2500 : 6000));
  }
}
