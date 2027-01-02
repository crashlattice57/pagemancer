import type { ImpactMap } from './impact.ts';
import { postPages, type KnownRoute } from './posts.ts';
import type { Route } from './routes.ts';

export type Impact = {
  kind: 'page' | 'shared' | 'unknown';
  /** Pages whose source can use the changed file. Conditional rendering may narrow this. */
  pages: string[];
  generated: boolean;
};

/** What is known about the site's pages at the moment a change is judged. */
export type PagesKnown = {
  /** More pages are still being looked for, so the list can grow. */
  finding: boolean;
  /** How many pages the list holds. */
  count: number;
};

/**
 * Whether a change needs the warning that it reaches other pages, and the box that confirms it
 * before a publish. Every place that shows the warning or asks for the box decides it here.
 *
 * A change to shared content, a template or a layout always does. A change nobody could place
 * ("other pages may use this too") does not when the site has exactly one page and the search for
 * more has finished: there is no other page it could reach. While pages are still being looked
 * for, it does.
 */
export function needsSharedNotice(scope: Impact, pages: PagesKnown): boolean {
  if (scope.kind === 'page') return false;
  if (scope.kind === 'unknown' && !pages.finding && pages.count === 1) return false;
  return true;
}

/** The scope as the person is told it: a change that needs no warning is one that stays on its page. */
export function shownScope(scope: Impact, pages: PagesKnown): Impact {
  return scope.kind === 'page' || needsSharedNotice(scope, pages) ? scope : { ...scope, kind: 'page' };
}

export function pagePath(url: string) {
  return url.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
}

/** Files that only other pages bring in, following every use up to the page that makes it. */
export function otherFiles(graph: ImpactMap | undefined, routes: Route[], current: string): Set<string> {
  const exclude = new Set<string>();
  const url = pagePath(current);
  // A post is drawn by a template, so its file says nothing about what else is on the page.
  const pages = routes.filter((r) => r.file && graph?.[r.file]?.post === undefined);
  const pageFiles = new Map(pages.map((r) => [r.file, pagePath(r.url)]));
  const here = pages.find((r) => pagePath(r.url) === url)?.file;
  // Nothing is known about what this page is made of, so nothing can be ruled out either.
  if (!here || !Object.values(graph || {}).some((item) => item.usedBy?.includes(here))) return exclude;
  for (const file of Object.keys(graph || {})) {
    const seen = new Set([file]);
    let keep = false;
    let others = false;
    for (const path of seen) {
      if (path === here) keep = true;
      else if (pageFiles.has(path)) others = true;
      else {
        const users = graph![path]?.usedBy;
        // Reached the top without passing a page: a layout, or a file nobody is known to use.
        if (!users?.length) keep = true;
        else users.forEach((u) => seen.add(u));
      }
      if (keep) break;
    }
    if (!keep && others) exclude.add(file);
  }
  return exclude;
}

/** Identical words on another standalone page aren't evidence of a match here. */
export function otherPages(graph: ImpactMap | undefined, current: string): Set<string> {
  const exclude = new Set<string>();
  const url = pagePath(current);
  for (const [file, item] of Object.entries(graph || {})) {
    if (item.route && !item.usedBy?.length && file !== 'index.html' && !matches(item.route, url)) exclude.add(file);
  }
  return exclude;
}

/**
 * The files a page is made from, and which of those no other page uses. Null when the site's files don't say.
 * Layouts count for every page.
 */
export function pageFiles(graph: ImpactMap | undefined, routes: KnownRoute[], current: string): { all: Set<string>; own: Set<string> } | null {
  const url = pagePath(current);
  const pages = new Map<string, boolean>();
  for (const r of routes) if (r.file) pages.set(r.file, pages.get(r.file) || pagePath(r.url) === url);
  for (const [file, item] of Object.entries(graph || {})) if (item.route && !item.usedBy?.length && !pages.get(file)) pages.set(file, matches(item.route, url));
  const here = [...pages].filter(([, mine]) => mine).map(([file]) => file);
  // One file that nothing leads to says nothing about the rest of the page.
  if (!here.some((h) => Object.values(graph || {}).some((item) => item.usedBy?.includes(h)))) return null;
  const all = new Set<string>();
  const own = new Set<string>();
  for (const file of new Set([...here, ...Object.keys(graph || {})])) {
    let mine = false;
    let others = false;
    const seen = new Set([file]);
    for (const path of seen) {
      const page = pages.get(path);
      if (page) mine = true;
      else if (page === false) others = true;
      else if (graph?.[path]?.layout) mine = others = true;
      else graph?.[path]?.usedBy?.forEach((u) => seen.add(u));
      if (mine && others) break;
    }
    if (mine) all.add(file);
    if (mine && !others) own.add(file);
  }
  return { all, own };
}

function matches(pattern: string, url: string): boolean {
  const want = pattern.split('/').filter(Boolean);
  const have = url.split('/').filter(Boolean);
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '**') return true;
    if (want[i] === '+') return i < have.length;
    if (!have[i] || (want[i] !== ':' && want[i] !== have[i])) return false;
  }
  return want.length === have.length;
}

/**
 * A static page owns its own words. One known use of a component doesn't prove it's private.
 * `body` says the change is in the text of a post and not in the settings above it, such as the
 * title, which lists of posts show too.
 */
export function scopeFor(file: string, graph: ImpactMap | undefined, routes: KnownRoute[], body = false): Impact {
  const post = graph?.[file];
  if (post?.post !== undefined) {
    const pages = (postPages(graph, routes).of.get(file) || []).map(pagePath).sort();
    const kind = pages.length > 1 ? 'shared' : pages.length === 1 && body && !post.listed ? 'page' : 'unknown';
    return { kind, pages: kind === 'unknown' ? [] : pages, generated: false };
  }
  const seen = new Set([file]);
  const pages = new Set<string>();
  let generated = false;
  let layout = false;
  for (const path of seen) {
    const item = graph?.[path];
    if (item?.layout) layout = true;
    for (const parent of item?.usedBy || []) seen.add(parent);
    if (!item?.route) continue;
    if (/[+*:]/.test(item.route)) {
      generated = true;
      for (const { url } of routes) if (matches(item.route, pagePath(url))) pages.add(pagePath(url));
    } else pages.add(item.route);
  }
  for (const { file: source, url } of routes) if (seen.has(source)) pages.add(pagePath(url));
  const own = graph?.[file];
  const kind = generated || layout || pages.size > 1 || file === 'index.html' ? 'shared' :
    pages.size === 1 && (own?.route ? !own.usedBy?.length : own?.usedBy?.length === 1 && routes.some((r) => r.file === file && r.file !== 'index.html')) ? 'page' : 'unknown';
  return { kind, pages: [...pages].sort(), generated };
}
