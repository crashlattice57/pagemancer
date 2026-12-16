/** Read public sitemaps in the browser, including when the admin API runs on a different host. */
import { onSite, pageAddress } from '../engine/discovery.ts';
import type { Route } from '../engine/routes.ts';

const maxMaps = 24;
const maxBytes = 2 * 1024 * 1024;
const maxPages = 10_000;

interface Sitemap {
  index: boolean;
  locations: string[];
}

/** Only direct URL entries count. An image, video or alternate language may have its own links. */
export function parseSitemap(xml: string): Sitemap | null {
  if (/<!DOCTYPE/i.test(xml)) return null;
  const root = new DOMParser().parseFromString(xml, 'application/xml').documentElement;
  const index = root.localName === 'sitemapindex';
  if ((!index && root.localName !== 'urlset') || root.querySelector('parsererror')) return null;
  const locations: string[] = [];
  for (const entry of root.children) {
    if (entry.localName !== (index ? 'sitemap' : 'url') || entry.namespaceURI !== root.namespaceURI) continue;
    for (const child of entry.children) {
      if (child.localName !== 'loc' || child.namespaceURI !== root.namespaceURI || child.childElementCount) continue;
      const address = child.textContent?.trim();
      if (address) locations.push(address);
      break;
    }
  }
  return { index, locations };
}

/** Cap the decoded body even on a compressed or chunked response. */
async function readMap(res: Response): Promise<string | null> {
  if (!res.ok || !res.body || Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel();
    return null;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let xml = '';
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return xml + decoder.decode();
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return null;
    }
    xml += decoder.decode(value, { stream: true });
  }
}

interface SitemapOptions {
  origin: string;
  liveUrl?: string;
  adminPath?: string;
  sitemap?: boolean | string;
  signal: AbortSignal;
  fetcher?: typeof fetch;
  parse?: (xml: string) => Sitemap | null;
}

export async function sitemapRoutes({
  origin, liveUrl, sitemap, adminPath, signal, fetcher = fetch, parse = parseSitemap,
}: SitemapOptions): Promise<Route[]> {
  if (signal.aborted || sitemap === false) return [];
  const first = onSite(typeof sitemap === 'string' ? sitemap : '/sitemap.xml', new URL(origin), adminPath);
  if (!first) return [];
  let canonicalOrigin: string | undefined;
  if (liveUrl) {
    try {
      const live = new URL(liveUrl);
      if (/^https?:$/.test(live.protocol) && !live.username && !live.password) canonicalOrigin = live.origin;
    } catch { /* A malformed public address cannot authorize a second origin. */ }
  }
  const maps = new Map([[first.href, first]]);
  const pages = new Set<string>();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal.addEventListener('abort', stop, { once: true });
  const timeout = setTimeout(stop, 8000);

  async function visit(map: URL) {
    try {
      const res = await fetcher(map.href, {
        credentials: 'omit', mode: 'same-origin', redirect: 'error', signal: controller.signal,
      });
      const xml = await readMap(res);
      if (!xml || controller.signal.aborted) return;
      const doc = parse(xml);
      if (!doc) return;
      for (const loc of doc.locations) {
        if (doc.index) {
          if (maps.size >= maxMaps) break;
          const child = onSite(loc, map, adminPath, canonicalOrigin);
          if (child) maps.set(child.href, child);
        } else {
          if (pages.size >= maxPages) break;
          const url = pageAddress(loc, map, adminPath, canonicalOrigin);
          if (url) pages.add(url);
        }
      }
    } catch {
      // A missing or malformed sitemap should never block editing the pages already found.
    }
  }

  try {
    // The map doubles as a queue and a visited set. Ignore cycles and repeated child maps.
    for (let i = 0; i < maps.size && pages.size < maxPages && !controller.signal.aborted;) {
      const batch = [...maps.values()].slice(i, i + 3);
      i += batch.length;
      await Promise.all(batch.map(visit));
    }
    return signal.aborted ? [] : Array.from(pages, (url) => ({ url, file: '' }));
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', stop);
  }
}
