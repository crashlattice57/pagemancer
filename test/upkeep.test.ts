import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSiteAdmin } from '../src/server/app.ts';
import { normalizeConfig } from '../src/server/config.ts';
import type { Change, CommitInfo, StateStore, Storage } from '../src/server/types.ts';
import { addRedirectLine, addVercelRedirect, sameAddress, updateSitemap } from '../src/server/upkeep.ts';

const MAP = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url>
    <loc>https://parks.test/</loc>
    <lastmod>2026-01-05</lastmod>
  </url>
  <url>
    <loc>https://parks.test/parks</loc>
    <lastmod>2026-01-05</lastmod>
  </url>
  <url>
    <loc>https://parks.test/visit</loc>
    <lastmod>2026-01-05</lastmod>
  </url>
</urlset>
`;

test('addresses compare the same with or without .html, index and a trailing slash', () => {
  assert.equal(sameAddress('https://parks.test/visit.html'), '/visit');
  assert.equal(sameAddress('/visit/'), '/visit');
  assert.equal(sameAddress('https://parks.test/index.html'), '/');
  assert.equal(sameAddress('/blog/index.html'), '/blog');
});

test('the sitemap gains new pages, loses deleted ones and dates changed ones, keeping its look', () => {
  const out = updateSitemap(MAP, { add: ['/lodging'], remove: ['/visit'], touch: ['/parks'] }, '', '2026-12-15');
  assert.ok(out.includes('    <loc>https://parks.test/lodging</loc>\n    <lastmod>2026-12-15</lastmod>'));
  assert.ok(!out.includes('/visit'));
  assert.ok(out.includes('<loc>https://parks.test/parks</loc>\n    <lastmod>2026-12-15</lastmod>'));
  assert.ok(out.includes('<loc>https://parks.test/</loc>\n    <lastmod>2026-01-05</lastmod>'));
  assert.ok(out.trimEnd().endsWith('</urlset>'));
  // Nothing to do leaves the file byte for byte the same.
  assert.equal(updateSitemap(MAP, { add: ['/parks'], remove: [], touch: [] }, '', '2026-12-15'), MAP);
});

test('a sitemap index is left alone', () => {
  const index = '<sitemapindex><sitemap><loc>https://parks.test/a.xml</loc></sitemap></sitemapindex>';
  assert.equal(updateSitemap(index, { add: ['/x'], remove: [], touch: [] }, 'https://parks.test', '2026-12-15'), index);
});

test('a moved page gets a permanent redirect in vercel.json and older redirects follow it', () => {
  const before = JSON.stringify({ cleanUrls: true, redirects: [{ source: '/trip', destination: '/visit', permanent: true }] }, null, 2) + '\n';
  const after = JSON.parse(addVercelRedirect(before, '/visit', '/plan')!);
  assert.deepEqual(after.redirects, [
    { source: '/trip', destination: '/plan', permanent: true },
    { source: '/visit', destination: '/plan', permanent: true },
  ]);
  assert.equal(after.cleanUrls, true);
  assert.equal(addVercelRedirect('not json', '/a', '/b'), null);
});

test('a moved page gets a line in a _redirects file', () => {
  assert.equal(addRedirectLine('/old /new 301\n', '/visit', '/plan'), '/old /new 301\n/visit /plan 301\n');
  assert.equal(addRedirectLine('', '/visit', '/plan'), '/visit /plan 301\n');
});

// ---- the same chores through a real publish

function memory(files: Record<string, string>): Storage & { files: Map<string, string>; commits: { message: string; changes: Change[] }[] } {
  const store = new Map(Object.entries(files));
  const commits: { message: string; changes: Change[] }[] = [];
  const sha = (s: string) => {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(16).padStart(8, '0') + s.length.toString(16).padStart(8, '0');
  };
  return {
    kind: 'local',
    files: store,
    commits,
    async head() {
      return String(commits.length).padStart(7, '0');
    },
    async list() {
      return [...store].map(([path, c]) => ({ path, sha: sha(c), size: c.length }));
    },
    async read(path) {
      const c = store.get(path);
      return c === undefined ? null : { bytes: new TextEncoder().encode(c), sha: sha(c) };
    },
    async commit(input) {
      for (const c of input.changes) {
        if (c.delete) store.delete(c.path);
        else store.set(c.path, c.content ?? '');
      }
      commits.push({ message: input.message, changes: input.changes });
      return { commit: String(commits.length).padStart(7, '0') };
    },
    async history(): Promise<CommitInfo[]> {
      return [];
    },
    async revert() {
      return {};
    },
    async sync() {},
  };
}

function memoryState(): StateStore {
  const data = new Map<string, unknown>();
  return {
    async get<T>(key: string) {
      return (data.get(key) as T) ?? null;
    },
    async update<T>(key: string, fn: (cur: T | null) => T | undefined) {
      const next = fn((data.get(key) as T) ?? null);
      if (next !== undefined) data.set(key, next);
      return (data.get(key) as T) ?? null;
    },
  };
}

const page = (title: string, body: string, extra = '') => `<!doctype html><html><head><title>${title}</title>${extra}</head><body><h1>${title}</h1><p>${body}</p></body></html>`;

async function site(files: Record<string, string>) {
  const storage = memory(files);
  const app = createSiteAdmin({
    config: normalizeConfig({ siteName: 'Three Parks', liveUrl: 'https://parks.test' }),
    storage,
    state: memoryState(),
    env: { secret: 'a secret for tests only', setupCode: 'open-sesame', githubToken: '' },
    assets: {},
    version: 'test',
  });
  const call = async (method: string, path: string, body?: unknown, cookie?: string) => {
    const res = await app.fetch(
      new Request(`https://parks.test/site-admin/api/${path}`, {
        method,
        headers: { 'content-type': 'application/json', 'x-site-admin': '1', ...(cookie ? { cookie } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
    return { status: res.status, data: (await res.json()) as any, cookie: (res.headers.get('set-cookie') || '').split(';')[0] };
  };
  const made = await call('POST', 'setup', { code: 'open-sesame', email: 'ranger@parks.test', name: 'Park Ranger', password: 'old-faithful-erupts-hourly' });
  assert.equal(made.status, 200);
  return { storage, call: (method: string, path: string, body?: unknown) => call(method, path, body, made.cookie) };
}

test('publishing keeps sitemap.xml in step with new, changed, hidden and deleted pages', async () => {
  const s = await site({
    'index.html': page('Three Parks', 'Geysers, granite and sandstone'),
    'parks.html': page('The parks', 'Yellowstone, Yosemite and Zion'),
    'visit.html': page('Plan your visit', 'Check current conditions'),
    'sitemap.xml': MAP,
  });
  const r = await s.call('POST', 'publish', {
    message: 'Add lodging, hide the parks page, remove visit',
    changes: [
      { path: 'lodging.html', content: page('Lodging', 'Old Faithful Inn opened in 1904'), baseSha: null },
      { path: 'parks.html', content: page('The parks', 'Yellowstone, Yosemite and Zion', '<meta name="robots" content="noindex">') },
      { path: 'index.html', content: page('Three Parks', 'Geysers, granite walls and sandstone') },
      { path: 'visit.html', delete: true },
    ],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.also, ['sitemap.xml']);
  const map = s.storage.files.get('sitemap.xml')!;
  assert.ok(map.includes('<loc>https://parks.test/lodging</loc>'));
  assert.ok(!map.includes('/parks</loc>'));
  assert.ok(!map.includes('/visit</loc>'));
  assert.match(map, /<loc>https:\/\/parks\.test\/<\/loc>\n    <lastmod>20\d\d-\d\d-\d\d<\/lastmod>/);
  assert.ok(!map.includes('<loc>https://parks.test/</loc>\n    <lastmod>2026-01-05'));
});

test('moving a page on a Vercel site adds the redirect, and the site list drops nothing', async () => {
  const s = await site({
    'index.html': page('Three Parks', 'Geysers'),
    'visit.html': page('Plan your visit', 'Check current conditions'),
    'vercel.json': '{\n  "cleanUrls": true\n}\n',
    'sitemap.xml': MAP,
  });
  const r = await s.call('POST', 'publish', {
    message: 'Move Plan your visit',
    changes: [
      { path: 'plan.html', content: page('Plan your visit', 'Check current conditions'), baseSha: null },
      { path: 'visit.html', delete: true },
    ],
    moved: [{ from: 'visit.html', to: 'plan.html' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(JSON.parse(s.storage.files.get('vercel.json')!).redirects, [{ source: '/visit', destination: '/plan', permanent: true }]);
  assert.ok(!s.storage.files.has('visit.html'));
  const map = s.storage.files.get('sitemap.xml')!;
  assert.ok(map.includes('/plan</loc>') && !map.includes('/visit</loc>'));
});

test('moving a page on a host with no redirect file leaves a signpost page that the page list hides', async () => {
  const s = await site({
    'index.html': page('Three Parks', 'Geysers'),
    'visit.html': page('Plan your visit', 'Check current conditions'),
  });
  const r = await s.call('POST', 'publish', {
    message: 'Move Plan your visit',
    changes: [
      { path: 'plan.html', content: page('Plan your visit', 'Check current conditions'), baseSha: null },
      { path: 'visit.html', delete: true },
    ],
    moved: [{ from: 'visit.html', to: 'plan.html' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const stub = s.storage.files.get('visit.html')!;
  assert.ok(stub.includes('http-equiv="refresh" content="0; url=/plan"') && stub.includes('rel="canonical" href="/plan"') && stub.includes('noindex'));
  const list = await s.call('GET', 'site');
  assert.deepEqual(list.data.pages.map((p: { path: string }) => p.path).sort(), ['index.html', 'plan.html']);
  assert.deepEqual(list.data.forwards, [{ from: '/visit', to: '/plan' }]);
});

test('a move that names pages the publish does not carry is refused', async () => {
  const s = await site({ 'index.html': page('Three Parks', 'Geysers'), 'visit.html': page('Plan your visit', 'Check') });
  const r = await s.call('POST', 'publish', { message: 'x', changes: [{ path: 'index.html', content: page('Three Parks', 'Geysers!') }], moved: [{ from: 'visit.html', to: 'plan.html' }] });
  assert.equal(r.status, 400);
});
