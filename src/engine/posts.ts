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

/** The last part of a post's address: the slug it gives itself, or the name of its file. */
export function postName(file: string, header = ''): string {
  const slug = /^slug:[ \t]*["']?([^"'\s#]+)/m.exec(header)?.[1];
  const stem = file.replace(/\.[^/.]+$/, '').replace(/\/index$/i, '');
  return name(segments(slug || stem).pop() ?? '');
}

type PostPages = { of: Map<string, string[]>; at: (url: string) => string | null };
const known = new WeakMap<ImpactMap, { routes: readonly Route[]; pages: PostPages }>();

/** The addresses each post is shown at. An address that two posts fit equally well belongs to neither. */
export function postPages(graph: ImpactMap | undefined, routes: readonly Route[]): PostPages {
  if (!graph) return { of: new Map(), at: () => null };
  const was = known.get(graph);
  if (was?.routes === routes) return was.pages;

  const named = new Map<string, string[]>();
  for (const [file, { post }] of Object.entries(graph)) if (post) named.set(post, [...(named.get(post) || []), file]);
  const locate = (url: string, from: string) => {
    const parts = segments(url).map(name);
    const last = parts.pop();
    if (!last) return null;
    if (from) {
      // The address has a file of its own, or a content folder whose file gives itself another address.
      if (graph[from]?.post === undefined) return null;
      if (graph[from].post === last) return { file: from, fit: Infinity };
    }
    // /blog/spring fits content/blog/spring.md better than content/news/spring.md.
    const hits = (named.get(last) || []).map(file => {
      const dirs = new Set(segments(folder(file)).map(name));
      return { file, fit: parts.filter(p => dirs.has(p)).length };
    }).sort((a, b) => b.fit - a.fit);
    return hits.length && (hits.length === 1 || hits[0].fit > hits[1].fit) ? hits[0] : null;
  };

  const best = new Map<string, { fit: number; urls: string[] }>();
  for (const { url, file } of routes) {
    const hit = locate(url, file);
    if (!hit) continue;
    const now = best.get(hit.file);
    if (!now || hit.fit > now.fit) best.set(hit.file, { fit: hit.fit, urls: [url] });
    else if (hit.fit === now.fit && !now.urls.includes(url)) now.urls.push(url);
  }
  const files = new Map(routes.map(r => [r.url, r.file]));
  const pages: PostPages = {
    of: new Map([...best].map(([file, { urls }]) => [file, urls])),
    at(url) {
      const hit = locate(url, files.get(url) || '');
      // /tags/spring is not the post when /blog/spring is.
      return hit && hit.fit >= (best.get(hit.file)?.fit ?? 0) ? hit.file : null;
    },
  };
  known.set(graph, { routes, pages });
  return pages;
}

export interface OwnPost {
  file: string;
  /** Posts with a page of their own. The same words in one of them are not the words on this page. */
  others: Set<string>;
}

/** The post shown at an address, or the one named by `file` when it is not published yet. */
export function ownPost(graph: ImpactMap | undefined, routes: readonly Route[], url: string, file?: string): OwnPost | null {
  const pages = postPages(graph, routes);
  const own = file ?? pages.at(url);
  if (!own || !MARKDOWN.test(own)) return null;
  const home = (path: string) => /^src\/content\/[^/]+\//.exec(path)?.[0] ?? folder(path.replace(/\/index\.[^/.]+$/i, ''));
  const others = new Set(pages.of.keys());
  for (const [path, { post }] of Object.entries(graph || {})) if (post && home(path) === home(own)) others.add(path);
  others.delete(own);
  return { file: own, others };
}
