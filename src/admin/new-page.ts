/** New pages on a site built from code. They wait in this browser, as drafts, until they are published. */
import { post } from './api.ts';
import { discardDraft, dropDraft, flushDrafts, getState, putDraft } from './store.ts';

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
  const drafts = getState().drafts;
  const changed = Object.fromEntries(Object.values(drafts).filter((d) => !/\.html?$/i.test(d.path)).map((d) => [d.path, d.content]));
  // A copy of a page that is itself waiting, or has waiting edits, starts from what is published.
  const { page } = await post<{ page: Copied }>('source/page-copy', { from, to, title, changed: lists(changed) });
  for (const f of page.files) {
    const own = f.path === page.main;
    putDraft({
      path: f.path, baseSha: f.sha, baseContent: f.base, content: f.content, updatedAt: Date.now(),
      ...(own ? { shape: page.plain, copyOf: page.from, page: { from: page.from, to: page.to, title: page.title, day: page.day, stands: page.stands, plain: page.plain, files: page.files.map((x) => x.path) } } : { listsPages: true }),
    });
  }
  await flushDrafts();
  return page.to;
}

/** Only route lists carry earlier new pages. Wording drafts stay out of a copy, because the server makes the same copy again. */
function lists(changed: Record<string, string>): Record<string, string> {
  const drafts = getState().drafts;
  return Object.fromEntries(Object.entries(changed).filter(([path]) => drafts[path].listsPages || drafts[path].page));
}

/** Throw away one new page and leave the others as they are. */
export async function discardPage(path: string): Promise<void> {
  const d = getState().drafts[path];
  if (!d?.page) return;
  const shared = d.page.files.filter((f) => f !== path);
  const others = Object.values(getState().drafts).filter((x) => x.page && x.path !== path && x.page.files.some((f) => shared.includes(f)));
  for (const f of shared) dropDraft(f);
  // The list of pages was written with this one in it, so write it again from the pages that stay.
  for (const o of others.sort((a, b) => a.updatedAt - b.updatedAt)) {
    const now = Object.fromEntries(Object.values(getState().drafts).filter((x) => x.listsPages).map((x) => [x.path, x.content]));
    const { page } = await post<{ page: Copied }>('source/page-copy', { from: o.page!.from, to: o.page!.to, title: o.page!.title, changed: now });
    for (const f of page.files) if (f.path !== page.main) putDraft({ path: f.path, baseSha: f.sha, baseContent: f.base, content: f.content, updatedAt: Date.now(), listsPages: true });
  }
  discardDraft(path);
}
