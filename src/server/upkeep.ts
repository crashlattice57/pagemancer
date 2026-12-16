/**
 * The chores that go with a publish: keeping sitemap.xml true to the pages that exist,
 * and sending visitors on when a page gets a new address.
 */

export interface SitemapOps {
  /** Addresses of pages that are new or newly shown to Google, like "/about". */
  add: string[];
  /** Addresses of pages that were deleted or hidden from Google. */
  remove: string[];
  /** Addresses of pages whose content changed. */
  touch: string[];
}

const BLOCK = /[ \t]*<url>[\s\S]*?<\/url>[ \t]*\r?\n?/g;

/** One form for comparing addresses: no site name, no ".html", no "index", no trailing slash. */
export function sameAddress(a: string): string {
  let p = a.trim().replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0];
  p = p.replace(/\/index\.html?$/i, '/').replace(/\.html?$/i, '');
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return (p || '/').toLowerCase();
}

/** Returns the new sitemap, or the same text when nothing had to change. */
export function updateSitemap(xml: string, ops: SitemapOps, origin: string, today: string): string {
  if (!/<urlset[\s>]/i.test(xml)) return xml; // an index of sitemaps or something else: leave it alone
  const blocks = xml.match(BLOCK) || [];
  const locOf = (b: string): string => (/<loc>\s*([^<]*?)\s*<\/loc>/i.exec(b) || [])[1] || '';
  const first = blocks.map(locOf).find((l) => /^https?:\/\//i.test(l));
  const site = (first ? /^https?:\/\/[^/]+/i.exec(first)![0] : origin).replace(/\/+$/, '');
  const remove = new Set(ops.remove.map(sameAddress));
  const touch = new Set(ops.touch.map(sameAddress));
  const have = new Set<string>();
  let out = xml.replace(BLOCK, (b) => {
    const key = sameAddress(locOf(b));
    if (remove.has(key)) return '';
    have.add(key);
    if (touch.has(key)) return b.replace(/(<lastmod>)\s*([^<]*?)\s*(<\/lastmod>)/i, (_m, a, old, c) => `${a}${stamp(old, today)}${c}`);
    return b;
  });
  const adds = ops.add.filter((a) => !have.has(sameAddress(a)) && !remove.has(sameAddress(a)));
  if (!adds.length || !site) return out;
  // New entries copy the look of the ones already there.
  const model = blocks[blocks.length - 1] || '  <url>\n    <loc></loc>\n  </url>\n';
  const outer = (/^[ \t]*/.exec(model) || [''])[0];
  const inner = (/\n([ \t]*)<loc>/.exec(model) || [])[1];
  const oneLine = inner === undefined;
  const nl = /\r\n/.test(xml) ? '\r\n' : '\n';
  const withLastmod = /<lastmod>/i.test(model);
  const modelStamp = (/<lastmod>\s*([^<]*?)\s*<\/lastmod>/i.exec(model) || [])[1] || '';
  const slashed = blocks.filter((b) => /[^/]\/<\/loc>|[^/]\/\s*<\/loc>/.test(b) && sameAddress(locOf(b)) !== '/').length * 2 > blocks.length;
  const made = adds
    .map((a) => {
      const loc = site + (slashed && a !== '/' && !/\.[a-z0-9]+$/i.test(a) ? a.replace(/\/*$/, '/') : a);
      const parts = [`<loc>${escapeXml(loc)}</loc>`, ...(withLastmod ? [`<lastmod>${stamp(modelStamp, today)}</lastmod>`] : [])];
      return oneLine ? `${outer}<url>${parts.join('')}</url>${nl}` : `${outer}<url>${nl}${parts.map((p) => inner + p).join(nl)}${nl}${outer}</url>${nl}`;
    })
    .join('');
  const end = out.search(/[ \t]*<\/urlset>/i);
  if (end < 0) return out;
  const before = out.slice(0, end);
  out = before + (before.endsWith('\n') || !before ? '' : nl) + made + out.slice(end);
  return out;
}

/** Keep the date style the file already uses: a plain day, or a day with a time. */
function stamp(old: string, today: string): string {
  return old.length > 10 ? `${today}T00:00:00+00:00` : today;
}

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Add a permanent redirect to vercel.json. Returns the new file text, or null when the file cannot be read as JSON. */
export function addVercelRedirect(text: string, from: string, to: string): string | null {
  let v: Record<string, unknown>;
  // A byte order mark at the start is not part of the JSON. It is kept in what is written back.
  const mark = text.charCodeAt(0) === 0xfeff ? text[0] : '';
  try {
    v = JSON.parse(text.slice(mark.length));
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const list = Array.isArray(v.redirects) ? (v.redirects as { source: string; destination: string; permanent?: boolean }[]) : [];
  const kept = list
    .filter((r) => sameAddress(String(r.source)) !== sameAddress(from) && sameAddress(String(r.source)) !== sameAddress(to))
    // An older redirect that pointed at the page being moved now points at its new home.
    .map((r) => (sameAddress(String(r.destination)) === sameAddress(from) ? { ...r, destination: to } : r));
  v.redirects = [...kept, { source: from, destination: to, permanent: true }];
  const indent = (/\n([ \t]+)"/.exec(text) || [])[1] || '  ';
  return mark + JSON.stringify(v, null, indent) + (text.endsWith('\n') ? '\n' : '');
}

/** Add a line to a Netlify style _redirects file. */
export function addRedirectLine(text: string, from: string, to: string): string {
  const lines = text.split(/\r?\n/).filter((l) => {
    const src = l.trim().split(/\s+/)[0] || '';
    return !src || src.startsWith('#') || (sameAddress(src) !== sameAddress(from) && sameAddress(src) !== sameAddress(to));
  });
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  return [...lines, `${from} ${to} 301`].join('\n') + '\n';
}

/** A tiny page that sends visitors on. Works on every host, for the ones with no redirect file. */
export function forwardPage(to: string, title: string): string {
  const t = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]!);
  const href = to.replace(/"/g, '%22');
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>${t}</title>
    <meta name="robots" content="noindex" />
    <link rel="canonical" href="${href}" />
    <meta http-equiv="refresh" content="0; url=${href}" />
  </head>
  <body>
    <p>This page has moved. <a href="${href}">Continue to the new page</a>.</p>
  </body>
</html>
`;
}
