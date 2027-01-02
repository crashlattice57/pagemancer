/**
 * Unpublished wording changes on a site built from code. Each change points at one piece of text
 * in one code file; together they become the draft of that file, which publishes like any other page.
 */
import { normalize } from '../engine/live-normalize.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { ApiError, post } from './api.ts';
import { Said } from './errors.ts';
import { rebase } from './publish.ts';
import { dropDraft, flushDrafts, getState, keptIn, onDiscard, putDraft, setState, type Draft, type LostWords } from './store.ts';

interface Edit {
  end: number;
  newText: string;
  /** What the code said before, as the page shows it. */
  was?: string;
  /**
   * Set when the code moved under this change, so its place means nothing any more. A waiting one
   * is put back on the fresh code; a lost one could not be, and stays until the person discards it.
   */
  moved?: 'waiting' | 'lost';
  /** Set on a waiting change when the person changed the same words again meanwhile: what they typed last stays. */
  retyped?: boolean;
}

const edits = new Map<string, Map<number, Edit>>();
let componentFiles = new Set<string>();
/** The draft text each file's edits describe, so a draft changed elsewhere (a merge, a discard) is noticed. */
const known = new Map<string, string>();
/** Files whose unpublished change is more than wording, which this editor cannot show piece by piece. */
const opaque = new Set<string>();
const timers = new Map<string, number>();
const running = new Map<string, Promise<void>>();

/**
 * A save that did not land. A waiting one is tried again on its own (or after the next sign-in);
 * a stuck one was refused by the site and stays until the person throws it away.
 */
interface Failed {
  state: 'waiting' | 'stuck';
  /** The site's own sentence about what went wrong. */
  reason: string;
  /** How many tries in a row have failed. */
  attempt: number;
}
const failed = new Map<string, Failed>();
/**
 * Changes that could not be saved because the code moved under them, by file, each with the place
 * it had in the old code. They are unsaved work like any other until they are put back on the fresh
 * code or thrown away: kept in the browser's copy, counted, and never sent as they are.
 */
const stale = new Map<string, [number, Edit][]>();
const isLost = ([, x]: [number, Edit]) => x.moved === 'lost';
/** Keep this list for a file, or forget the file when nothing is left in it. */
function keepStale(file: string, list: [number, Edit][]): void {
  if (list.length) stale.set(file, list);
  else stale.delete(file);
}
/** Goes up when a file's unsaved work is thrown away, so an answer that is still on its way is ignored. */
const gens = new Map<string, number>();
const gen = (file: string) => gens.get(file) ?? 0;
/** How often a file's unsaved work was thrown away or replaced. An answer that set out under another number is out of date. */
export const generation = gen;
/** Files with a part being moved, copied or removed right now. They take no wording until the site has answered. */
const held = new Set<string>();

/** Stop wording for a file while one of its parts is being changed. Call what is returned when that is over. */
export function holdWording(file: string): () => void {
  held.add(file);
  return () => {
    held.delete(file);
  };
}

/** Files with wording that has not reached its draft: on a short delay, on its way, waiting or refused. */
export function unsettled(): string[] {
  return [...new Set([...timers.keys(), ...running.keys(), ...failed.keys()])];
}

/** Wording that went out a moment ago. A site that is still rebuilding shows the old words for a while. */
const RECENT = `sa-live-recent:${location.host}${window.__SA__?.base || ''}`;
let recent: { from: string; to: string; at: number }[] = [];
try {
  recent = (JSON.parse(localStorage.getItem(RECENT) || '[]') as typeof recent).filter((r) => Date.now() - r.at < 30 * 60_000);
} catch {
  /* starts empty */
}
let onStale: () => void = () => undefined;
let onError: (message: string, file: string, state: 'waiting' | 'stuck') => void = () => undefined;

const PENDING = `sa-live-pending:${location.host}${window.__SA__?.base || ''}`;
/** Said when wording is typed into a file that cannot take it until what waits there has gone out. */
export const PUBLISH_FIRST = 'This part of the site has a change waiting that has to be published first.';
/**
 * A file new pages were added to. Its unpublished version is the list with those pages in it, and a
 * wording save would be worked out from the published file, without them. So it takes no wording
 * until the new pages are published.
 */
const listed = (file: string) => !!getState().drafts[file]?.listsPages;
const OFFLINE = 'Could not reach the site. Check your connection and try again.';

export type SaveStep = { state: 'waiting'; delay: number | null } | { state: 'stuck' } | { state: 'stale' };

const DELAYS = [4000, 8000, 16000];

/**
 * What happens to a save that failed. `status` is the site's answer (0 when there was none) and
 * `attempt` counts the failures in a row, starting at 1.
 *  - no answer, a timeout, "too busy" or a fault on the site: wait and try again after 4, 8 and 16 seconds, then every 30
 *  - signed out: wait, with no timer; the next sign-in tries again
 *  - the code moved under the change: read the code again and put the change back
 *  - any other refusal: stuck until the person decides
 */
export function nextSave(status: number, attempt: number): SaveStep {
  if (status === 409) return { state: 'stale' };
  if (status === 401) return { state: 'waiting', delay: null };
  if (status === 0 || status === 408 || status === 429 || status >= 500) return { state: 'waiting', delay: DELAYS[attempt - 1] ?? 30_000 };
  return { state: 'stuck' };
}

/**
 * Edits that have not reached their draft are kept in the browser at once, so closing the tab mid-save
 * loses nothing. Returns false when the browser refused to keep them.
 */
export function savePending(): boolean {
  try {
    const out: Record<string, [number, Edit][]> = {};
    for (const file of new Set([...timers.keys(), ...running.keys(), ...failed.keys(), ...stale.keys()])) {
      const m = edits.get(file);
      // Wording that waits to be put back after a code change is kept the same way. Typed since, a newer edit of the same spot wins.
      out[file] = [...(stale.get(file) || []), ...(m ? [...m] : [])];
    }
    if (Object.keys(out).length) localStorage.setItem(PENDING, JSON.stringify(out));
    else localStorage.removeItem(PENDING);
    keptIn('local', true);
    return true;
  } catch {
    // A private window or full storage: the person is told to publish before closing the tab.
    keptIn('local', false);
    return false;
  }
}

/** Let the rest of the admin see which files hold work that only exists here. */
function tell(): void {
  const unsaved = [...new Set([...[...timers.keys(), ...running.keys(), ...failed.keys()].filter((f) => edits.get(f)?.size), ...stale.keys()])].sort();
  const waiting = [...new Set([...[...failed].filter(([, f]) => f.state === 'waiting').map(([file]) => file), ...staleFiles()])].sort();
  const stuck = Object.fromEntries([...failed].filter(([, f]) => f.state === 'stuck').map(([file, f]) => [file, f.reason] as const).sort(([a], [b]) => a.localeCompare(b)));
  const next = { unsaved, waiting, stuck };
  if (JSON.stringify(next) !== JSON.stringify(getState().live)) setState({ live: next });
  const lost: LostWords[] = [...stale].flatMap(([file, list]) => list.filter(isLost).map(([start, x]) => ({ id: lostId(file, start, x), file, words: x.newText.trim() })));
  if (JSON.stringify(lost) !== JSON.stringify(getState().lost)) setState({ lost });
}

function mark(): void {
  savePending();
  tell();
}

let resumed = false;
function resumePending(): void {
  if (resumed) return;
  resumed = true;
  try {
    const saved = JSON.parse(localStorage.getItem(PENDING) || '{}') as Record<string, [number, Edit][]>;
    for (const [file, list] of Object.entries(saved)) {
      // The place of a change that met a code change is from the old code, so it is not sent: it waits to be put back.
      keepStale(file, list.filter(([, x]) => x.moved));
      const rest = list.filter(([, x]) => !x.moved);
      if (!rest.length) continue;
      edits.set(file, new Map(rest));
      schedule(file, 0);
    }
    tell();
  } catch {
    /* nothing to bring back */
  }
}

/** Whether a change is waiting to be put back because the code moved under it. */
export function hasStale(): boolean {
  return staleFiles().length > 0;
}

/** The files with a change that waits to be put back. */
export function staleFiles(): string[] {
  return [...stale].filter(([, list]) => !list.every(isLost)).map(([file]) => file);
}

const lostId = (file: string, start: number, x: Edit) => JSON.stringify([file, start, x.was, x.newText]);

/** Throw away words that could not be put back. Only the person does this. */
export function discardLost(id: string): void {
  for (const [file, list] of [...stale]) keepStale(file, list.filter((s) => !isLost(s) || lostId(file, ...s) !== id));
  mark();
}

/**
 * Put the changes that wait back where their words are now. `entries` is the code as it was just
 * read. Each change stays kept and counted until its new place has taken it. One that has no place
 * of its own, or whose words the person changed again since, becomes a standing notice. With `again`
 * every one does, because they were refused a moment ago already. Returns how many did.
 */
export function putStaleBack(entries: SourceEntry[], again: boolean): number {
  let lost = 0;
  for (const file of staleFiles()) {
    // An edit that was read back from a saved draft without its old words is in that draft still, so it needs no putting back.
    const list = stale.get(file)!.filter((s) => isLost(s) || s[1].was !== undefined);
    const taken = new Set<number>();
    const placesOf = (x: Edit) => entries.filter((e) => e.file === file && e.text === x.was && !taken.has(e.start));
    // A change that had reached the draft before is read back from it, and is in its place already.
    const left = list.filter((s) => {
      const there = isLost(s) ? undefined : placesOf(s[1]).find((e) => edits.get(file)?.get(e.start)?.newText === s[1].newText);
      if (there) taken.add(there.start);
      return !there;
    });
    const kept: [number, Edit][] = [];
    for (const s of left) {
      const [start, x] = s;
      if (!isLost(s)) {
        const places = again || x.retyped ? [] : placesOf(x);
        const alone = left.filter((o) => !isLost(o) && o[1].was === x.was).length === 1;
        if (places.length === 1 && alone && setEdit(places[0], x.newText)) continue;
        lost++;
      }
      kept.push([start, { ...x, moved: 'lost' }]);
    }
    keepStale(file, kept);
  }
  mark();
  return lost;
}

/** `error` is called once when a file's save starts failing, not on every later try. */
export function setLiveHandlers(stale: () => void, error: (message: string, file: string, state: 'waiting' | 'stuck') => void): void {
  onStale = stale;
  onError = error;
}

/**
 * One putting-back at a time. A call while one is running only notes that there is more to do, and
 * the running one goes round once more when it is done, a few times at most. Two files that meet a
 * code change together would otherwise each read the code again and keep dropping the other's reading.
 */
export function oneAtATime(pass: () => Promise<void>, limit = 3): () => void {
  let running = false;
  let more = false;
  return () => {
    if (running) {
      more = true;
      return;
    }
    running = true;
    void (async () => {
      try {
        for (let round = 0; round < limit; round++) {
          more = false;
          await pass();
          if (!more) break;
        }
      } catch {
        /* the change stays kept, and the next one that meets a code change starts this again */
      } finally {
        running = false;
      }
    })();
  };
}

export function editedText(e: SourceEntry): string | undefined {
  return edits.get(e.file)?.get(e.start)?.newText;
}

export function isLocked(file: string): boolean {
  return opaque.has(file) || listed(file);
}

export function editCount(): number {
  let n = 0;
  for (const m of edits.values()) n += m.size;
  return n;
}

/** Change one piece of text. Pass the original text to take the change back. */
export function setEdit(e: SourceEntry, text: string): boolean {
  if (isLocked(e.file) || held.has(e.file)) return false;
  let m = edits.get(e.file);
  if (text === e.text) {
    if (!m || !m.has(e.start)) return true;
    m.delete(e.start);
  } else {
    if (!m) edits.set(e.file, (m = new Map()));
    m.set(e.start, { end: e.end, newText: text, was: e.text });
  }
  for (const [, x] of stale.get(e.file) || []) if (x.moved === 'waiting' && x.was === e.text) x.retyped = true;
  schedule(e.file);
  mark();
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
        mark();
      });
    }, wait),
  );
  tell();
}

async function apply(file: string): Promise<void> {
  const started = gen(file);
  const m = edits.get(file);
  const list = m ? [...m].map(([start, e]) => ({ start, end: e.end, newText: e.newText, was: e.was })) : [];
  const draft = getState().drafts[file];
  if (draft?.listsPages) {
    // Typed just before a new page was added to this file. Nothing is asked of the site, and the list stays as it is.
    if (list.length) park(file);
    else {
      edits.delete(file);
      failed.delete(file);
    }
    return;
  }
  if (!list.length && draft?.shape !== undefined) {
    edits.delete(file);
    failed.delete(file);
    known.set(file, draft.shape);
    putDraft({ ...draft, content: draft.shape });
    return;
  }
  if (!list.length) {
    edits.delete(file);
    failed.delete(file);
    known.delete(file);
    dropDraft(file);
    return;
  }
  try {
    const r = await post<{ base: string; sha: string | null; content: string }>('source/apply', { path: file, edits: list, from: draft?.shape });
    // Thrown away while the request was on its way: the answer must not bring the draft back.
    if (gen(file) !== started) return;
    // A new page was added to this file while the save was on its way. The answer knows nothing of it.
    if (listed(file)) return park(file);
    known.set(file, r.content);
    failed.delete(file);
    putDraft({ ...draft, path: file, baseSha: r.sha, baseContent: r.base, content: r.content, updatedAt: Date.now() });
    await flushDrafts();
  } catch (e) {
    if (gen(file) !== started) return;
    const status = e instanceof ApiError ? e.status : 0;
    const was = failed.get(file);
    const attempt = (was?.state === 'waiting' ? was.attempt : 0) + 1;
    const step = nextSave(status, attempt);
    if (step.state === 'stale') {
      // The edits leave the list of what is sent, and stay in the browser's copy and in the count
      // of unsaved work until they have been put back on the fresh code or thrown away. Closing
      // the tab now loses nothing.
      const list = [...(edits.get(file) || [])];
      // Typed again in the same spot while the first change still waited: the newer words take its place.
      const before = (stale.get(file) || []).filter((s) => isLost(s) || !list.some(([start, x]) => start === s[0] && x.was === s[1].was));
      keepStale(file, [...before, ...list.map(([start, x]): [number, Edit] => [start, { ...x, moved: 'waiting' }])]);
      edits.delete(file);
      known.delete(file);
      failed.delete(file);
      mark();
      onStale();
      return;
    }
    // The edit stays in memory and in the browser's copy. Nothing is dropped because a save failed.
    const reason = e instanceof ApiError ? e.message : OFFLINE;
    failed.set(file, { state: step.state, reason, attempt: step.state === 'waiting' ? attempt : 0 });
    if (step.state === 'waiting' && step.delay !== null) schedule(file, step.delay);
    // Said once, when the trouble starts. Being signed out is said by the sign-in screen.
    if (was?.state !== step.state && status !== 401) onError(step.state === 'stuck' ? stuckMessage(reason) : reason, file, step.state);
  }
}

/** Keep wording that cannot go into a list of new pages. It is said once and stays until the person throws it away. */
function park(file: string): void {
  const was = failed.get(file);
  failed.set(file, { state: 'stuck', reason: PUBLISH_FIRST, attempt: 0 });
  if (was?.state !== 'stuck') onError(stuckMessage(PUBLISH_FIRST), file, 'stuck');
}

export function stuckMessage(reason: string): string {
  return `This change can't be saved: ${reason}`;
}

/** The refusal of one file's change, with the two ways out. */
export function stuckTrouble(file: string): Said {
  return new Said(stuckMessage(failed.get(file)?.reason || getState().live.stuck[file] || ''), [
    { label: 'Throw this change away', run: () => discardUnsaved(file) },
    { label: 'Ask for a change', run: () => { location.hash = '/requests'; } },
  ]);
}

/** Unpublished wording in a file, as entries counted in file order. */
export function editsIn(file: string, entries: SourceEntry[]): [number, string][] {
  const m = edits.get(file);
  return m ? entries.flatMap((e, i) => (m.has(e.start) ? [[i, m.get(e.start)!.newText] as [number, string]] : [])) : [];
}

/**
 * The file now holds its wording changes in a new shape, so later ones are counted from there.
 * A wording save that is still on its way was worked out from the old shape: it is ignored when it
 * answers, so it cannot put the file back as it was before the part was moved, copied or removed.
 */
export function settleShape(d: Draft): void {
  invalidateLive(d.path, true);
  known.set(d.path, d.content);
  putDraft(d);
}

/**
 * Forget everything this browser holds for a file apart from its draft: the timer, a failed save,
 * the edits and their copy in the browser. A request that is still on its way is ignored when it answers.
 *
 * `keepMoved` is for a part of the file being moved, copied or removed, or such a step being taken
 * back. Wording that waits to be put back after a code change is not part of that step and nobody
 * threw it away, so it stays. Words that could not be put back stay in every case: they are on
 * screen with a Discard of their own.
 */
export function invalidateLive(file: string, keepMoved = false): void {
  gens.set(file, gen(file) + 1);
  clearTimeout(timers.get(file));
  timers.delete(file);
  running.delete(file);
  failed.delete(file);
  edits.delete(file);
  known.delete(file);
  opaque.delete(file);
  if (!keepMoved) keepStale(file, (stale.get(file) || []).filter(isLost));
  mark();
}

/** Throw away a file's unpublished work as one step: what is still unsaved, then the draft itself. */
export function discardLive(file: string): void {
  invalidateLive(file);
  dropDraft(file);
}

/**
 * Throw away only the wording that has not been saved. A draft that was saved earlier stays as it is,
 * and the edits are read back from it. The wording is gone at once; the returned promise is only
 * for the reading, and never rejects.
 */
export function discardUnsaved(file: string): Promise<void> {
  const before = edits.get(file);
  invalidateLive(file);
  setState({ discards: getState().discards + 1 });
  const d = getState().drafts[file];
  if (!d || wordless(d)) return Promise.resolve();
  // When the site cannot be reached now, the next reading of the drafts brings the saved edits back.
  return reconcile(d, (start) => before?.get(start)?.was).then(() => undefined, () => undefined);
}

onDiscard(invalidateLive);

/** Go back to how a file's unpublished version was before its last part change. */
export function restoreDraft(file: string, d: Draft | undefined): void {
  invalidateLive(file, true);
  if (d) putDraft(d);
  else dropDraft(file);
}

/**
 * Save everything that is still waiting on its short delay, and try once more what failed for a
 * passing reason. Resolves to the files that are still not saved afterwards.
 */
export async function flushEdits(): Promise<{ waiting: string[]; stuck: string[] }> {
  const again = [...failed].filter(([, f]) => f.state === 'waiting').map(([file]) => file);
  for (const file of new Set([...timers.keys(), ...again])) schedule(file, 0);
  await new Promise((r) => setTimeout(r, 0));
  await Promise.all([...running.values()]);
  // Wording that waits to be put back is not saved either, so nothing goes out around it.
  return {
    waiting: [...new Set([...[...failed].filter(([, f]) => f.state === 'waiting').map(([file]) => file), ...staleFiles()])],
    stuck: [...failed].filter(([, f]) => f.state === 'stuck').map(([file]) => file),
  };
}

/** Try the saves that wait on a sign-in. The ones on a timer keep their own pace. */
export function retryWaiting(): void {
  for (const [file, f] of failed) if (f.state === 'waiting' && !timers.has(file) && !running.has(file)) schedule(file, 0);
}

// The moment the connection is back, try at once and do not wait out the rest of the delay.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('online', () => {
    for (const [file, f] of failed) if (f.state === 'waiting' && timers.has(file) && !running.has(file)) schedule(file, 0);
  });
}

/** The published file with this browser's wording changes laid over it. undefined when it has none. */
export async function wordingOf(file: string): Promise<string | undefined> {
  const m = edits.get(file);
  if (!m?.size) return undefined;
  const list = [...m].map(([start, e]) => ({ start, end: e.end, newText: e.newText, was: e.was }));
  return (await post<{ content: string }>('source/apply', { path: file, edits: list })).content;
}

/** A draft with no wording to read back piece by piece: a page made here, a plain HTML page, or a stylesheet with a new design value. */
const wordless = (d: Draft) => (d.baseSha === null && d.shape === undefined) || /\.(?:html?|css)$/i.test(d.path);

/**
 * Read one draft's wording changes back from the site and fold in a code change that landed since.
 * Resolves to true when the draft clashes with that code change.
 */
async function reconcile(d: Draft, was: (start: number) => string | undefined): Promise<boolean> {
  const file = d.path;
  const started = gen(file);
  type Diff = { base: string; sha: string | null; edits: { start: number; end: number; newText: string }[] | null };
  // The answer describes this draft as it was when the site was asked. It is dropped when the file's
  // work was thrown away meanwhile, when the draft is no longer this one, or when a save started or
  // failed for the file: its edits are newer.
  const outdated = () => gen(file) !== started || getState().drafts[file] !== d || timers.has(file) || running.has(file) || failed.has(file);
  let r = await post<Diff>('source/diff', { path: file, content: d.wording ?? d.content, from: d.shape });
  if (outdated()) return false;
  if (r.sha !== null && r.sha !== d.baseSha) {
    const conflicts = rebase(d, r.base, r.sha);
    if (conflicts.length) {
      opaque.add(file);
      edits.delete(file);
      known.set(file, d.content);
      return true;
    }
    const cur = getState().drafts[file];
    if (!cur) {
      edits.delete(file);
      known.delete(file);
      return false;
    }
    d = cur;
    r = await post<Diff>('source/diff', { path: file, content: d.wording ?? d.content, from: d.shape });
    if (outdated()) return false;
  }
  if (!r.edits) {
    opaque.add(file);
    edits.delete(file);
  } else {
    opaque.delete(file);
    const m = new Map<number, Edit>();
    for (const x of r.edits) m.set(x.start, { end: x.end, newText: x.newText, was: was(x.start) });
    edits.set(file, m);
  }
  known.set(file, d.content);
  return false;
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
    // An edit whose save failed has no draft yet. It is unsaved work, not something that was published.
    if (drafts[file] || timers.has(file) || running.has(file) || failed.has(file)) continue;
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

  for (const d of Object.values(drafts)) {
    if (wordless(d)) continue;
    // Saved again or thrown away while an earlier file was being read: this copy is no longer the draft.
    if (getState().drafts[d.path] !== d) continue;
    // A file with a failed save keeps its edits exactly as they are, also when everything else is read again.
    if (timers.has(d.path) || running.has(d.path) || failed.has(d.path)) continue;
    if (!force && known.get(d.path) === d.content) continue;
    try {
      if (await reconcile(d, (start) => textAt?.(d.path, start))) stuck.push(d.path);
    } catch {
      /* the file may be gone; publishing will say so */
    }
  }
  retryWaiting();
  return stuck;
}

/** New wording for text the page still shows the old way, right after a publish. */
export function aliasFor(text: string): string | undefined {
  const n = normalize(text);
  if (!n) return undefined;
  for (let i = recent.length - 1; i >= 0; i--) if (normalize(recent[i].from) === n) return recent[i].to;
  return undefined;
}

/** The same, as a list, for words that are only some of what the page shows. */
export const renamed = (): { from: string; to: string }[] => recent;

/** Call when the index was loaded again, so stale positions are never sent. */
export function forgetPositions(registered = new Set<string>()): void {
  componentFiles = registered;
  known.clear();
}
