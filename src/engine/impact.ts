/**
 * Trace content to the pages that can render it. Record edges, not a copy of the sitemap
 * per component. Never import, evaluate or resolve anything outside the supplied index.
 */
import { buildIndex } from './live-index.ts';
import { frontmatter } from './live-normalize.ts';
import type { SourceFile } from './live-types.ts';
import { lastPart, MARKDOWN, postName } from './posts.ts';
import { routesFromFiles, type Route } from './routes.ts';

export type ImpactMap = Record<string, {
  route?: string;
  layout?: boolean;
  usedBy?: string[];
  /** A content file that no other file imports: the last part of the address it is shown at. */
  post?: string;
  /** Another page of the site shows the whole post too. */
  listed?: boolean;
}>;

function routeFor(file: string, router: boolean) {
  // Let the existing framework parser handle route groups, indexes and private folders.
  // Mask dynamic segments only while asking it for the route.
  const path = file.replace(/\[\[\.\.\.[^\]]+\]\]/g, 'pmCatchOptional')
    .replace(/\[\.\.\.[^\]]+\]/g, 'pmCatchAll')
    .replace(/\[\[?[^\]]+\]\]?|\$[\w]+/g, 'pmRouteParam');
  return routesFromFiles([path], router)[0]?.url.replaceAll('pmCatchOptional', '**')
    .replaceAll('pmCatchAll', '+').replaceAll('pmRouteParam', ':');
}

export function targets(from: string, ref: string, paths: Map<string, Set<string>>) {
  const roots = ref.startsWith('.') ? [from.split('/').slice(0, -1)] :
    /^[@~]\//.test(ref) ? [[], ['src']] : ref.startsWith('$lib/') ? [['src', 'lib']] :
    ref.startsWith('/') ? [[]] : [];
  const found = new Set<string>();
  for (const parts of roots) {
    for (const part of ref.replace(/^([@~]|\$lib)\//, '').split(/[?#]/)[0].split('/')) {
      if (part === '..') parts.pop();
      else if (part && part !== '.') parts.push(part);
    }
    const path = parts.join('/');
    const matches = paths.get(path) || paths.get(path.replace(/\.jsx?$/, ''));
    if (matches) for (const match of matches) found.add(match);
  }
  return found;
}

/** Every way an import can name a file: in full, without its ending, or as the folder of an index file. */
export function pathIndex(files: string[]): Map<string, Set<string>> {
  const paths = new Map<string, Set<string>>();
  const add = (key: string, file: string) => {
    if (!paths.has(key)) paths.set(key, new Set());
    paths.get(key)!.add(file);
  };
  for (const path of files) {
    const stem = path.replace(/\.[^/.]+$/, '');
    add(path, path);
    add(stem, path);
    if (stem.endsWith('/index')) add(stem.slice(0, -6), path);
  }
  return paths;
}

/**
 * Pass the links collected by buildIndex to reuse its parser pass. `made` is for a site whose folders do not
 * follow the usual names, such as Eleventy: the page each file makes, as its own settings say it. `router` is for
 * a site that names its pages in its own code: the files in a folder called pages are not pages by their names there.
 */
export function buildImpact(files: SourceFile[], links?: Map<string, string[]>, made?: { routes: Route[]; listed: boolean }, router = false): ImpactMap {
  if (!links) {
    links = new Map();
    buildIndex(files, links);
  }
  const graph: ImpactMap = Object.create(null);
  const paths = pathIndex(files.map(f => f.path));
  const layouts = new Map<string, string[]>();
  for (const { path } of made ? [] : files) {
    const stem = path.replace(/\.[^/.]+$/, '');
    if (/^(?:src\/)?(?:app\/(?:.*\/)?(?:layout|template)|routes\/(?:.*\/)?\+layout|pages\/_(app|document))$/.test(stem)) {
      const dir = stem.slice(0, stem.lastIndexOf('/'));
      layouts.set(dir, [...(layouts.get(dir) || []), path]);
      graph[path] = { layout: true };
    } else {
      const route = routeFor(path, router);
      if (route) graph[path] = { route };
    }
  }
  // Layouts wrap every page below their folder without an explicit import.
  for (const { path, content } of files) {
    const deps = new Set<string>();
    if (graph[path]?.route) {
      const dirs = path.split('/');
      while (dirs.pop() && dirs.length) for (const layout of layouts.get(dirs.join('/')) || []) deps.add(layout);
    }
    // A Markdown page names the layout around it in its header.
    const wrap = /\.(?:md|mdx|markdown)$/i.test(path) && /^---\r?\n(?:(?!---).*\r?\n)*?layout:[ \t]*["']?([^"'\s]+)/.exec(content);
    for (const ref of [...(links.get(path) || []), ...(wrap ? [wrap[1]] : [])]) {
      for (const target of targets(path, ref, paths)) if (target !== path) deps.add(target);
    }
    for (const dep of deps) ((graph[dep] ||= {}).usedBy ||= []).push(path);
  }
  for (const { path, content } of files) {
    if (!MARKDOWN.test(path) || graph[path] || /(?:^|\/)_[^/]*$/.test(path)) continue;
    // The home page has no last part. Its file still holds its own words.
    const own = made?.routes.find((r) => r.file === path);
    const post = own ? lastPart(own.url) : postName(path, frontmatter(content)?.[1]);
    if (post || own) graph[path] = { post, ...(made?.listed ? { listed: true } : {}) };
  }
  if (!made) markListed(files, graph);
  return graph;
}

/** Astro: a page with a fixed address that draws whole entries of a collection, as a one-page blog does. */
function markListed(files: SourceFile[], graph: ImpactMap) {
  for (const { path, content } of files) {
    if (MARKDOWN.test(path) || !content.includes('astro:content') || !/\brender\s*\(|(?<!\bdocument)\.(?:body|rendered)\b/.test(content)) continue;
    const seen = new Set([path]);
    for (const file of seen) for (const user of graph[file]?.usedBy || []) seen.add(user);
    if (![...seen].some(file => file.endsWith('.astro') && graph[file]?.route && !/[+*:]/.test(graph[file].route!))) continue;
    const names = [...content.matchAll(/\bget(?:Live)?(?:Collection|Entry|Entries)\(\s*["'`]([^"'`]+)["'`]/g)].map(m => `src/content/${m[1]}/`);
    for (const [file, item] of Object.entries(graph)) {
      if (item.post && (names.length ? names.some(n => file.startsWith(n)) : true)) item.listed = true;
    }
  }
}
