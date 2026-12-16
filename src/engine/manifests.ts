import { mergeRoutes } from './discovery.ts';
import type { Route } from './routes.ts';

/** Extract public page paths from already parsed build output. Never expose output file names. */
export function routesFromManifest(input: unknown): Route[] {
  if (!input || typeof input !== 'object') return [];
  const manifest = input as Record<string, unknown>;
  const paths = new Set<string>();
  function add(value: unknown) {
    if (typeof value === 'string' && value.startsWith('/') && !value.startsWith('//')) paths.add(value);
  }
  // Next.js prerender-manifest.json. dynamicRoutes contains patterns, not individual pages.
  if (manifest.routes && typeof manifest.routes === 'object' && !Array.isArray(manifest.routes)) {
    for (const path of Object.keys(manifest.routes)) add(path);
  }
  // Gatsby pages and plain lists of paths. Ignore untrusted source paths in build artifacts.
  const pages = Array.isArray(input) ? input : manifest.pages;
  if (Array.isArray(pages)) {
    for (const page of pages) add(page && typeof page === 'object' ? page.path : page);
  }
  return mergeRoutes(Array.from(paths, (url) => ({ url, file: '' })), new URL('https://site.invalid'));
}
