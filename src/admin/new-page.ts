/** New pages on a site built from code. They wait in this browser, as drafts, until they are published. */
import { post } from './api.ts';
import { merge3 } from '../engine/merge.ts';
import { Said } from './errors.ts';
import { fileLabel } from './lib.ts';
import { discardLive, discardUnsaved, flushEdits, invalidateLive, stuckTrouble, unsettled, wordingOf } from './live-store.ts';
import { flushDrafts, getState, putDraft, setState, type Draft } from './store.ts';

interface Copied {
  main: string;
  from: string;
  to: string;
  title: string;
  day: string;
  stands: Record<string, string>;
  plain: string;
  files: { path: string; content: string; isNew: boolean; base: string; sha: string | null }[];
}

/** Make the files of a new page and keep them as drafts. Returns its address. */
export async function makePage(from: string, to: string, title: string): Promise<string> {
  // Wording typed a moment ago becomes a draft first, so it is seen below.
  await flushEdits();
  const drafts = getState().drafts;
  const changed = Object.fromEntries(Object.values(drafts).filter((d) => !/\.html?$/i.test(d.path)).map((d) => [d.path, d.content]));
  // A copy of a page that is itself waiting, or has waiting edits, starts from what is published.
  const { page } = await post<{ page: Copied }>('source/page-copy', { from, to, title, changed: withPages(changed) });
  // Everything is worked out before anything is kept, so a refusal changes nothing.
  const lists = page.files.filter((f) => f.path !== page.main).map((f) => {
    const list = getState().live.unsaved.includes(f.path) || unsettled().includes(f.path) ? null : listWith(f);
    if (!list) throw new Said(`Publish or discard your changes to ${fileLabel(f.path)} first, then add the page.`);
    return list;
  });
  const f = page.files.find((x) => x.path === page.main)!;
  putDraft({
    path: f.path, baseSha: f.sha, baseContent: f.base, content: f.content, updatedAt: Date.now(),
    shape: page.plain, copyOf: page.from,
    page: { from: page.from, to: page.to, title: page.title, day: page.day, stands: page.stands, plain: page.plain, files: page.files.map((x) => x.path) },
  });
  for (const list of lists) putDraft(list);
  await flushDrafts();
  return page.to;
}

/** Only route lists carry earlier new pages. Wording drafts stay out of a copy, because the server makes the same copy again. */
function withPages(changed: Record<string, string>): Record<string, string> {
  const drafts = getState().drafts;
  return Object.fromEntries(Object.entries(changed).filter(([path]) => drafts[path].listsPages || drafts[path].page).map(([path, content]) => [path, drafts[path].routes ?? content]));
}

/**
 * The draft for a file a new page was added to, with the wording that already waits in that file.
 * null when the two cannot be put together exactly: they touch the same lines, parts of the file
 * were moved as well, or the wording started from another version of the file.
 */
function listWith(f: Copied['files'][number]): Draft | null {
  const list: Draft = { path: f.path, baseSha: f.sha, baseContent: f.base, content: f.content, updatedAt: Date.now(), listsPages: true };
  const d = getState().drafts[f.path];
  const wording = d?.listsPages ? d.wording : d?.content;
  if (wording === undefined) return list;
  if (d.shape !== undefined || d.steps?.length || d.baseSha !== f.sha || d.baseContent !== f.base) return null;
  const r = merge3(f.base, wording, f.content);
  return r.conflicts.length ? null : { ...list, content: r.text, wording, routes: f.content };
}

/** Take a file out of the new pages it was changed for. Wording that waited in it before them stays as a change of its own. */
function unlist(path: string): void {
  const d = getState().drafts[path];
  discardLive(path);
  if (d?.wording !== undefined) putDraft({ path, baseSha: d.baseSha, baseContent: d.baseContent, content: d.wording, updatedAt: d.updatedAt });
}

/**
 * Throw away one new page and leave the others as they are.
 *
 * The page's own files are simply forgotten, whatever state they are in, so a new page can always
 * be thrown away, also with no connection. A list of pages that another new page still needs is
 * written again without this page. That list is only touched once every new version is known:
 * when anything fails on the way, nothing has changed.
 */
export async function discardPage(path: string): Promise<void> {
  const d = getState().drafts[path];
  if (!d?.page) return;
  const shared = d.page.files.filter((f) => f !== path);
  const staying = () => Object.values(getState().drafts).filter((x) => x.page && x.path !== path && x.page.files.some((f) => shared.includes(f)));
  const kept = shared.filter((f) => staying().some((o) => o.page!.files.includes(f)));
  const removed = [path, ...shared.filter((f) => !kept.includes(f))];
  const fresh = new Map<string, Draft>();
  if (kept.length) {
    // Unsaved wording in a list that stays belongs to the page that stays, so it has to be safe first.
    const saved = await flushEdits();
    if (kept.some((f) => saved.waiting.includes(f))) throw new Said('Some changes are not saved yet. Check your connection, then try again.');
    const refused = kept.find((f) => saved.stuck.includes(f));
    if (refused) throw stuckTrouble(refused);
    const now = Object.fromEntries(Object.values(getState().drafts).filter((x) => x.listsPages && !shared.includes(x.path)).map((x) => [x.path, x.routes ?? x.content]));
    // The list was written with this page in it, so write it again from the pages that stay, on top of its own wording changes.
    for (const f of kept) {
      // Wording that is kept beside the list is put back at the end.
      if (getState().drafts[f]?.wording !== undefined) continue;
      const wording = await wordingOf(f);
      if (wording !== undefined) now[f] = wording;
    }
    for (const o of staying().sort((a, b) => a.updatedAt - b.updatedAt)) {
      const { page } = await post<{ page: Copied }>('source/page-copy', { from: o.page!.from, to: o.page!.to, title: o.page!.title, changed: now });
      for (const f of page.files) {
        if (f.path === page.main) continue;
        now[f.path] = f.content;
        const list = listWith(f);
        if (!list) throw new Said(`Publish or discard your changes to ${fileLabel(f.path)} first, then throw the page away.`);
        fresh.set(f.path, list);
      }
    }
  }
  // Every request went through. Only now does anything change.
  for (const f of removed) unlist(f);
  for (const f of new Set([...kept, ...fresh.keys()])) {
    const next = fresh.get(f);
    if (next) {
      invalidateLive(f);
      putDraft(next);
    } else unlist(f);
  }
  setState({ discards: getState().discards + 1 });
}

/** Whether a file was made for a new page: the page itself, or a list of pages it was added to. */
export function inNewPage(file: string, drafts: Record<string, Draft> = getState().drafts): boolean {
  return !!drafts[file]?.listsPages || Object.values(drafts).some((d) => d.page?.files.includes(file));
}

/**
 * A refused change listed under "Not saved yet" in the review, with its two ways out. Throwing it
 * away is asked about first, because it can take a new page with it: `ask` is told whether the file
 * belongs to a new page, and the answer yes then goes through `discardUnsavedIn`.
 */
export function stuckInReview(file: string, ask: (unsavedOnly: boolean) => void): Said {
  const said = stuckTrouble(file);
  return new Said(said.message, [{ label: said.actions[0].label, run: () => ask(inNewPage(file)) }, ...said.actions.slice(1)]);
}

/**
 * Throw away the wording that has not been saved in a file a new page needs.
 *
 * The saved version of the file stays, because it carries the new pages: removing it would leave
 * them without their place in the list. When there is no saved version to keep and exactly one
 * new page needs the file, that page cannot be published as it is, so it is thrown away whole,
 * the same way as from its own Discard button.
 */
export async function discardUnsavedIn(file: string): Promise<void> {
  const drafts = getState().drafts;
  const owners = drafts[file] ? [] : Object.values(drafts).filter((d) => d.page?.files.includes(file));
  if (owners.length === 1) return discardPage(owners[0].path);
  // The wording is gone at once. Reading the saved edits back is not waited for.
  void discardUnsaved(file);
}
