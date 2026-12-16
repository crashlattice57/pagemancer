import type { ImpactMap } from './impact.ts';
import type { Route } from './routes.ts';

export type Impact = {
  kind: 'page' | 'shared' | 'unknown';
  /** Pages whose source can use the changed file. Conditional rendering may narrow this. */
  pages: string[];
  generated: boolean;
};

export function pagePath(url: string) {
  return url.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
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

/** A static page owns its own words. One known use of a component doesn't prove it's private. */
export function scopeFor(file: string, graph: ImpactMap | undefined, routes: Route[]): Impact {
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
    pages.size === 1 && own?.route && !own.usedBy?.length ? 'page' : 'unknown';
  return { kind, pages: [...pages].sort(), generated };
}
