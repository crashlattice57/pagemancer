import type { Route } from './routes.ts';

/** Resolve a link against the document that supplied it. Never send a request off the site. */
export function onSite(raw: string, base: URL, adminPath = '/pagemancer', canonicalOrigin?: string): URL | null {
  const value = raw.trim();
  if (!value || value.length > 2048 || /^(?:#|\?|\/\/)|[\\\x00-\x1f]/.test(value)) return null;
  try {
    const url = new URL(value, base);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return null;
    if (url.origin !== base.origin && url.origin !== canonicalOrigin) return null;
    // This will later be used without the origin. A leading double slash would change hosts.
    if (/^\/\/|%2f|%5c/i.test(url.pathname)) return null;
    const path = decodeURIComponent(url.pathname).replace(/\/+/g, '/');
    const admin = adminPath.replace(/\/+$/, '').toLowerCase();
    if (/[\x00-\x1f\\]/.test(path) || /(?:^|\/)\./.test(path)) return null;
    if (admin && (path.toLowerCase() === admin || path.toLowerCase().startsWith(admin + '/'))) return null;
    if (/^\/(?:admin|api|pagemancer|site-admin|dashboard|auth|login|logout|account|_next|_nuxt|_app|assets|wp-admin)(?:\/|$)/i.test(path)) return null;
    // A preview's sitemap can contain links to the production host. Use only their paths here.
    return new URL(base.origin + url.pathname + url.search);
  } catch {
    return null;
  }
}

/** Match the editor's path keys. Keep letter case, but normalize slashes and unreserved escapes. */
export function pageAddress(raw: string, base: URL, adminPath?: string, canonicalOrigin?: string): string | null {
  const url = onSite(raw, base, adminPath, canonicalOrigin);
  if (!url) return null;
  const path = url.pathname.replace(/\/+/g, '/').replace(/\/$/, '') || '/';
  if (/\.(?:xml|json|pdf|png|jpe?g|webp|gif|ico|svg|avif|css|js|mjs|mp[34]|zip|gz|txt|woff2?)$/i.test(path)) return null;
  if (/(?:\[|\]|\*|%5b|%5d)|\/[:$][\w-]/i.test(path)) return null;
  return path.replace(/%[\da-f]{2}/gi, (escape) => {
    const char = String.fromCharCode(parseInt(escape.slice(1), 16));
    return /[a-z\d._~-]/i.test(char) ? char : escape.toUpperCase();
  });
}

/** A file discovered in the repository takes precedence over a link to that address. */
export function mergeRoutes(routes: Iterable<Route>, base: URL, adminPath?: string): Route[] {
  const found = new Map<string, Route>();
  for (const route of routes) {
    const url = pageAddress(route.url, base, adminPath);
    if (!url) continue;
    const current = found.get(url);
    const title = current?.title || route.title;
    const best = !current || (!current.file && route.file) ? route : current;
    if (best !== current || title !== current.title) found.set(url, { ...best, url, ...(title ? { title } : {}) });
  }
  return [...found.values()].sort((a, b) => a.url === '/' ? -1 : b.url === '/' ? 1 : a.url.localeCompare(b.url));
}
