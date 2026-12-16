/**
 * Trace content to the pages that can render it. Record edges, not a copy of the sitemap
 * per component. Never import, evaluate or resolve anything outside the supplied index.
 */
import { buildIndex } from './live-index.ts';
import type { SourceFile } from './live-types.ts';
import { routesFromFiles } from './routes.ts';

export type ImpactMap = Record<string, { route?: string; layout?: boolean; usedBy?: string[] }>;

function routeFor(file: string) {
  // Let the existing framework parser handle route groups, indexes and private folders.
  // Mask dynamic segments only while asking it for the route.
  const path = file.replace(/\[\[\.\.\.[^\]]+\]\]/g, 'pmCatchOptional')
    .replace(/\[\.\.\.[^\]]+\]/g, 'pmCatchAll')
    .replace(/\[\[?[^\]]+\]\]?|\$[\w]+/g, 'pmRouteParam');
  return routesFromFiles([path])[0]?.url.replaceAll('pmCatchOptional', '**')
    .replaceAll('pmCatchAll', '+').replaceAll('pmRouteParam', ':');
}

function targets(from: string, ref: string, paths: Map<string, Set<string>>) {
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

/** Pass the links collected by buildIndex to reuse its parser pass. */
export function buildImpact(files: SourceFile[], links?: Map<string, string[]>): ImpactMap {
  if (!links) {
    links = new Map();
    buildIndex(files, links);
  }
  const graph: ImpactMap = Object.create(null);
  const paths = new Map<string, Set<string>>();
  const add = (key: string, file: string) => {
    if (!paths.has(key)) paths.set(key, new Set());
    paths.get(key)!.add(file);
  };
  const layouts = new Map<string, string[]>();
  for (const { path } of files) {
    const stem = path.replace(/\.[^/.]+$/, '');
    add(path, path);
    add(stem, path);
    if (stem.endsWith('/index')) add(stem.slice(0, -6), path);
    if (/^(?:src\/)?(?:app\/(?:.*\/)?(?:layout|template)|routes\/(?:.*\/)?\+layout|pages\/_(app|document))$/.test(stem)) {
      const dir = stem.slice(0, stem.lastIndexOf('/'));
      layouts.set(dir, [...(layouts.get(dir) || []), path]);
      graph[path] = { layout: true };
    } else {
      const route = routeFor(path);
      if (route) graph[path] = { route };
    }
  }
  // Layouts wrap every page below their folder without an explicit import.
  for (const { path } of files) {
    const deps = new Set<string>();
    if (graph[path]?.route) {
      const dirs = path.split('/');
      while (dirs.pop() && dirs.length) for (const layout of layouts.get(dirs.join('/')) || []) deps.add(layout);
    }
    for (const ref of links.get(path) || []) {
      for (const target of targets(path, ref, paths)) if (target !== path) deps.add(target);
    }
    for (const dep of deps) ((graph[dep] ||= {}).usedBy ||= []).push(path);
  }
  return graph;
}
