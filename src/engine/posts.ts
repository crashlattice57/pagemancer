/**
 * Which Markdown file is the page being looked at. A blog has no page file per post: a template
 * draws each one from a content file, so the address has to be traced back to that file.
 */
import type { ImpactMap } from './impact.ts';
import type { Route } from './routes.ts';

export const MARKDOWN = /\.(?:mdx?|mdoc|markdown)$/i;

const segments = (path: string) => path.split(/[?#]/)[0].split('/').filter(Boolean);
const folder = (file: string) => file.slice(0, file.lastIndexOf('/') + 1);

/** One part of an address the way frameworks write it, so "My Post.md" and /blog/my-post agree. */
function name(part: string): string {
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    /* not an escaped address */
  }
  return text.trim().toLowerCase().replace(/\s+/g, '-').replace(/[^\p{L}\p{M}\p{N}_-]/gu, '');
}

/** The last part of an address, written the way `postName` writes it. Empty for the home page. */
export function lastPart(url: string): string {
  return name(segments(url).pop() ?? '');
}

/** The last part of a post's address: the slug it gives itself, or the name of its file. */
export function postName(file: string, header = ''): string {
  const slug = /^slug:[ \t]*["']?([^"'\s#]+)/m.exec(header)?.[1];
  const stem = file.replace(/\.[^/.]+$/, '').replace(/\/index$/i, '');
  return name(segments(slug || stem).pop() ?? '');
}

/** `shows` says the words of the post in `file` were seen on this page, which is not the post's own. */
export type KnownRoute = Route & { shows?: boolean };

type PostPages = { of: Map<string, string[]>; at: (url: string) => string | null };
const known = new WeakMap<ImpactMap, { routes: readonly KnownRoute[]; pages: PostPages }>();

/** The addresses each post is shown at. An address that two posts fit equally well belongs to neither. */
export function postPages(graph: ImpactMap | undefined, routes: readonly KnownRoute[]): PostPages {
  if (!graph) return { of: new Map(), at: () => null };
  const was = known.get(graph);
  if (was?.routes === routes) return was.pages;

  const named = new Map<string, string[]>();
  for (const [file, { post }] of Object.entries(graph)) if (post) named.set(post, [...(named.get(post) || []), file]);
  const locate = (url: string, from: string) => {
    const parts = segments(url).map(name);
    const last = parts.pop() ?? '';
    if (!last && !from) return null;
    if (from) {
      // The address has a file of its own, or a content folder whose file gives itself another address.
      if (graph[from]?.post === undefined) return null;
      if (graph[from].post === last) return { file: from, fit: Infinity };
      if (!last) return null;
    }
    // /blog/spring fits content/blog/spring.md better than content/news/spring.md.
    const hits = (named.get(last) || []).map(file => {
      const dirs = new Set(segments(folder(file)).map(name));
      return { file, fit: parts.filter(p => dirs.has(p)).length };
    }).sort((a, b) => b.fit - a.fit);
    return hits.length && (hits.length === 1 || hits[0].fit > hits[1].fit) ? hits[0] : null;
  };

  const best = new Map<string, { fit: number; urls: string[] }>();
  for (const { url, file, shows } of routes) {
    if (shows) continue;
    const hit = locate(url, file);
    if (!hit) continue;
    const now = best.get(hit.file);
    if (!now || hit.fit > now.fit) best.set(hit.file, { fit: hit.fit, urls: [url] });
    else if (hit.fit === now.fit && !now.urls.includes(url)) now.urls.push(url);
  }
  // An address can be known twice: opened before the list of pages arrived, then listed with its file.
  const files = new Map<string, string>();
  for (const { url, file, shows } of routes) if (!shows && !files.get(url)) files.set(url, file);
  const of = new Map([...best].map(([file, { urls }]) => [file, urls]));
  for (const { url, file, shows } of routes) if (shows && of.has(file)) of.set(file, [...new Set([...of.get(file)!, url])]);
  const pages: PostPages = {
    of,
    at(url) {
      const hit = locate(url, files.get(url) || '');
      // /tags/spring is not the post when /blog/spring is.
      return hit && hit.fit >= (best.get(hit.file)?.fit ?? 0) ? hit.file : null;
    },
  };
  known.set(graph, { routes, pages });
  return pages;
}

export interface PagePosts {
  /** The post shown at this address. */
  own: string | null;
  /** Posts with a page of their own. The same words in one of them are not the words on this post's page. */
  others: Set<string>;
  /** The ones among them whose text is on no other page. Their titles can still be on this one. */
  apart: Set<string>;
}

/** What is known about the posts when a page is read. `file` names a post that is not published yet. */
export function postsFor(graph: ImpactMap | undefined, routes: readonly KnownRoute[], url: string, file?: string): PagePosts {
  const pages = postPages(graph, routes);
  const at = file ?? pages.at(url);
  const own = at && MARKDOWN.test(at) ? at : null;
  const home = (path: string) => /^src\/content\/[^/]+\//.exec(path)?.[0] ?? folder(path.replace(/\/index\.[^/.]+$/i, ''));
  // A file beside a post is a post, also when its address is not known yet.
  const others = new Set(pages.of.keys());
  const homes = new Set([...others, ...(own ? [own] : [])].map(home));
  for (const [path, { post }] of Object.entries(graph || {})) if (post && homes.has(home(path))) others.add(path);
  if (own) others.delete(own);
  return { own, others, apart: new Set([...others].filter(path => (pages.of.get(path)?.length ?? 1) === 1 && !graph?.[path]?.listed)) };
}
