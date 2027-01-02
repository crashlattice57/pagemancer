/** For `doctor`: open every page of the site, and say how much of it the editor can change and why the rest can't be. */
import { parse } from 'parse5';
import { otherFiles, otherPages, pageFiles } from '../engine/impact-scope.ts';
import { matchWords, type PlacedText } from '../engine/page-match.ts';
import { readPage } from '../engine/page-read.ts';
import { postsFor } from '../engine/posts.ts';
import { unseenWords, type PageWhy, type Why } from '../engine/why.ts';
import type { ImpactMap } from '../engine/impact.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import type { SourceReader } from '../server/app.ts';
import { findBrowser, openBrowser, type Browser } from './browser.ts';

export interface FixedWords extends Why {
  text: string;
}
export interface PageCheck {
  url: string;
  /** The page the address leads to, when it is another one. */
  to?: string;
  total: number;
  editable: number;
  status?: number;
  /** Why most of the page can't be changed, when most of it can't. */
  cause?: PageWhy;
  fixed: FixedWords[];
  /** The page could not be read. */
  problem?: string;
}
export interface SiteCheck {
  pages: PageCheck[];
  /** Pages left out because there are more than one run opens. */
  more: number;
  /** True when the pages were opened in a browser, as visitors do. */
  browser: boolean;
  /** Where the site keeps words outside its files, as far as its own code says. */
  services?: string[];
}

/** What `readPage` needs of a document, over HTML that was fetched and not run. */
function asDocument(html: string): Document {
  const wrap = (n: any, parent: any): any => {
    if (n.nodeName === '#text') return { nodeType: 3, data: n.value, textContent: n.value, parentElement: parent };
    if (!n.tagName) return { nodeType: 8 };
    const attrs = new Map<string, string>((n.attrs ?? []).map((a: any) => [a.name, a.value]));
    const el: any = { nodeType: 1, tagName: n.namespaceURI === 'http://www.w3.org/1999/xhtml' ? n.tagName.toUpperCase() : n.tagName, parentElement: parent,
      getAttribute: (k: string) => attrs.get(k) ?? null, hasAttribute: (k: string) => attrs.has(k) };
    el.childNodes = (n.childNodes ?? []).map((c: any) => wrap(c, el));
    el.children = el.childNodes.filter((c: any) => c.nodeType === 1);
    el.firstChild = el.childNodes[0] ?? null;
    el.textContent = el.childNodes.map((c: any) => c.textContent ?? '').join('');
    return el;
  };
  const top = (parse(html).childNodes as any[]).find((n) => n.tagName === 'html');
  const root = wrap(top, null);
  return { head: root.children.find((c: any) => c.tagName === 'HEAD'), body: root.children.find((c: any) => c.tagName === 'BODY') } as Document;
}

const EMPTY = 'The page shows no words.';
type Read = { text: string; attr?: string; meta?: string; run: number }[];
const strip = (found: ReturnType<typeof readPage>): Read => found.map(({ shown, attr, meta, run }) => ({ text: shown, attr, meta, run }));
// A build tool can wrap inner functions in a helper of its own, which a page does not have.
const onPage = (then: string) => `(() => { const __name = (f) => f; const read = ${readPage.toString()}; return read(document)${then}; })()`;
const SCRIPT = `({ at: location.origin + location.pathname, words: ${onPage('.map(({ shown, attr, meta, run }) => ({ text: shown, attr, meta, run }))')} })`;
const SIZE = onPage('.length');

export async function checkPages(origin: string, reader: SourceReader, o: { most?: number; browser?: string | null } = {}): Promise<SiteCheck> {
  const { most = 30 } = o;
  const index = await reader.index();
  const entries = index.entries as SourceEntry[];
  const graph = index.impact as ImpactMap | undefined;
  const routes = await reader.routes();
  const urls = routes.map((r) => r.url).filter((u) => !/[[\]:*]/.test(u));
  const chosen = (urls.length ? urls : ['/']).slice(0, most);
  const path = o.browser === undefined ? findBrowser() : o.browser;
  let browser: Browser | undefined;
  if (path) browser = await openBrowser(path).catch(() => undefined);
  const pages: PageCheck[] = [];
  let services: string[] | undefined;

  async function read(url: string): Promise<{ status?: number; value: { at: string; words: Read }; scripted?: boolean }> {
    if (browser) return browser.read<{ at: string; words: Read }>(origin + url, SCRIPT, SIZE);
    const res = await fetch(origin + url, { redirect: 'follow', credentials: 'omit', signal: AbortSignal.timeout(20_000) });
    const html = await res.text();
    return { status: res.status, value: { at: res.url || origin + url, words: strip(readPage(asDocument(html))) }, scripted: /<script\b/i.test(html) };
  }

  async function check(url: string): Promise<PageCheck> {
    const blank = { url, total: 0, editable: 0, fixed: [] };
    try {
      const { status, value: { at, words: value }, scripted } = await read(url);
      const shown = new URL(at, origin);
      if (shown.origin !== origin) return { ...blank, status, problem: 'The page sends visitors to another site.' };
      // An address that leads to another page is judged as the page it leads to.
      const here = shown.pathname.replace(/\/+$/, '') || '/';
      const gone = status === 404 || status === 410;
      const page: PlacedText[] = value.map(({ text, attr, meta, run }) =>
        meta === 'description' ? { text, kind: 'attr', attr: 'description' } : attr ? { text, kind: 'attr', attr } : { text, kind: 'text', run });
      const excludeFiles = otherPages(graph, here);
      for (const file of otherFiles(graph, routes, here)) excludeFiles.add(file);
      const match = matchWords(page, entries, { excludeFiles, preferFiles: routes.filter((r) => r.url === here && r.file).map((r) => r.file), posts: postsFor(graph, routes, here) });
      const later = new Set([...match.joined.values()].flatMap((all) => all.slice(1)));
      const counted = page.flatMap((p, i) => (p.kind === 'text' && !value[i].meta && !later.has(i) ? [i] : []));
      const out = counted.filter((i) => match.results[i].entry === null && !match.results[i].candidates.length);
      if (gone) return { ...blank, status, cause: { cause: 'missing' } };
      if (status && status >= 500) return { ...blank, status, problem: `The site answered with an error (${status}).` };
      if (scripted && counted.length < 3) return { ...blank, status, problem: 'The page is put together in the visitor\'s browser, so it can only be checked in one.' };
      if (!counted.length) return { ...blank, status, problem: EMPTY };
      const texts = out.map((i) => page[i].text.replace(/\s+/g, ' ').trim());
      const counts = { total: counted.length, editable: counted.length - out.length, status };
      const own = pageFiles(graph, routes, here)?.own;
      const used = new Set([...match.results.flatMap((r) => [...(r.entry === null ? [] : [r.entry]), ...r.candidates]), ...[...match.filled.values()].flat().filter((s): s is number => typeof s === 'number')]);
      const unseen = own && unseenWords(entries, own, used);
      const why = await reader.explain?.(texts, { ...counts, ...unseen, url: here }, true);
      services = why?.services ?? services;
      return {
        url, ...(here !== url ? { to: here } : {}), ...counts, ...(why?.page ? { cause: why.page } : {}),
        fixed: texts.map((text, i) => ({ text, ...(why?.reasons[i] ?? { why: 'none' as const }) })),
      };
    } catch (e) {
      return { ...blank, problem: (e as Error).message || 'The page could not be opened.' };
    }
  }

  try {
    const queue = [...chosen];
    const done = new Map<string, PageCheck>();
    await Promise.all(Array.from({ length: browser ? 3 : 4 }, async () => {
      for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
        const page = await check(url);
        done.set(url, page);
      }
    }));
    // A dev server that was still getting ready shows an empty page at first. Look once more.
    for (const [url, page] of done) if (page.problem === EMPTY) done.set(url, await check(url));
    pages.push(...chosen.map((u) => done.get(u)!));
  } finally {
    await browser?.close();
  }
  return { pages, more: Math.max(0, urls.length - chosen.length), browser: !!browser, services };
}
