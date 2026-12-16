import assert from 'node:assert/strict';
import test from 'node:test';
import { sitemapRoutes } from '../src/admin/sitemap.ts';
import { mergeRoutes, onSite, pageAddress } from '../src/engine/discovery.ts';
import { routesFromManifest } from '../src/engine/manifests.ts';

const origin = 'https://parks.test';
const base = new URL(origin);
const signal = new AbortController().signal;

test('discovery: preserve route bindings, normalize paths and keep case significant', () => {
  const routes = mergeRoutes([
    { url: '/trails/', file: '' },
    { url: '/trails', file: 'app/trails/page.tsx' },
    { url: 'https://parks.test/tr%61ils/?ref=map#heading', file: '' },
    { url: 'Trails', file: '' },
    { url: '/river//paths///', file: '' },
    { url: '/', file: 'app/page.tsx' },
    { url: '/trails', file: 'lib/data.ts' },
  ], base);
  assert.equal(routes.length, 4);
  assert.equal(routes[0].url, '/');
  assert.equal(routes.find((r) => r.url === '/trails')?.file, 'app/trails/page.tsx');
  assert.ok(routes.some((r) => r.url === '/river/paths'));
  assert.ok(routes.some((r) => r.url === '/Trails'));
  assert.equal(pageAddress('café/', base), '/caf%C3%A9');
});

test('discovery: reject remote, malformed, private and non-page addresses', () => {
  for (const raw of [
    'https://parks.test.bad.test/other', '//other.test/other', 'https://u@parks.test/',
    'https://parks.test:123/', 'http://parks.test/', 'javascript:void(0)', 'data:,test',
    'https://parks.test//other.test/path', '/x/..//external', '/%5Cfoo', '/%2fexample.org',
    '/.git/config', '/%61pi/events', '/edit/drafts', '/site-admin', '/pagemancer', '/pagemancer/api/site', '/account/',
    '/park/[slug]', '/_next/static/x', '/foo%ZZ', '/trails.svg', '#ref', '/image.jpg',
  ]) {
    assert.equal(pageAddress(raw, base, '/edit'), null, raw);
  }
  assert.equal(onSite('/editors', base, '/edit')?.pathname, '/editors');
});

test('discovery: prerendered Next.js routes and Gatsby paths discard patterns and build details', () => {
  assert.deepEqual(routesFromManifest({
    routes: { '/': {}, '/park/zion/': { srcRoute: '/park/[name]' }, '/api/map': {}, '/park/[name]': {} },
    dynamicRoutes: { '/park/[name]': {} },
  }), [{ url: '/', file: '' }, { url: '/park/zion', file: '' }]);
  assert.deepEqual(routesFromManifest({ pages: [{ path: '/guide/', component: 'local.tsx' }, '/guide', '/admin', null] }),
    [{ url: '/guide', file: '' }]);
  assert.deepEqual(routesFromManifest(['/parks/', '/parks', '//others.test', 'https://other.test/']), [{ url: '/parks', file: '' }]);
  assert.deepEqual(routesFromManifest(undefined), []);
});

// The browser supplies the XML parser. Exercise traversal separately from the DOM.
test('discovery: follow relative map indexes once, avoid cookies and third-party requests, ignore missing children', async () => {
  const requested: string[] = [];
  const routes = await sitemapRoutes({
    origin, signal, sitemap: '/maps/index.xml', parse: JSON.parse,
    fetcher: async (url, init) => {
      requested.push(String(url));
      assert.equal(init?.credentials, 'omit');
      assert.equal(init?.mode, 'same-origin');
      assert.equal(init?.redirect, 'error');
      if (String(url) === origin + '/maps/index.xml') return Response.json({
        index: true, locations: ['index.xml', 'pages.xml', 'pages.xml', '/missing.xml', 'https://other.test/remote.xml', '/api/data'],
      });
      if (String(url) === origin + '/maps/pages.xml') return Response.json({
        index: false, locations: ['../parks', '/parks/', 'guide', 'https://other.test/parks', '/admin', '//other.test/contact', '/'],
      });
      throw new Error('Offline');
    },
  });
  assert.deepEqual(requested, ['/maps/index.xml', '/maps/pages.xml', '/missing.xml'].map((path) => origin + path));
  assert.deepEqual(routes.map((r) => r.url), ['/parks', '/maps/guide', '/']);
});

test('discovery: limits apply to nested indexes, huge responses and interrupted reads', async () => {
  let visits = 0;
  const fetcher = async () => {
    visits++;
    return Response.json({ index: true, locations: Array.from({ length: 200 }, (_, i) => '/' + i + '.xml') });
  };
  for (const sitemap of [false, 'https://other.test/remote.xml', '/site-admin/requests']) {
    assert.deepEqual(await sitemapRoutes({ origin, signal, sitemap, fetcher }), []);
  }
  assert.equal(visits, 0);
  await sitemapRoutes({ origin, signal, fetcher, parse: JSON.parse });
  assert.equal(visits, 24);
  let parsed = false;
  await sitemapRoutes({ origin, signal, fetcher: async () => new Response('x'.repeat(2 * 1024 * 1024 + 1)), parse: () => { parsed = true; return null; } });
  assert.equal(parsed, false);
  const active = new AbortController();
  const cancelled = await sitemapRoutes({
    origin, signal: active.signal, parse: JSON.parse,
    fetcher: async () => { active.abort(); return Response.json({ index: false, locations: ['/old'] }); },
  });
  assert.deepEqual(cancelled, []);
});

test('discovery: accept only the configured live origin in XML and always request the preview', async () => {
  const visits: string[] = [];
  const liveUrl = 'https://www.parks.test';
  const fetcher: typeof fetch = async (url) => {
    visits.push(String(url));
    return String(url) === origin + '/sitemap.xml'
      ? Response.json({ index: true, locations: [liveUrl + '/children.xml', 'https://www.parks.test.example/maps.xml'] })
      : Response.json({
        index: false,
        locations: [liveUrl + '/visit/', 'https://www.parks.test:7654/private', 'http://www.parks.test/old',
          liveUrl + '//other.test/redirect', 'https://name@www.parks.test/practice', '/trails'],
      });
  };
  const routes = await sitemapRoutes({ origin, liveUrl, signal, fetcher, parse: JSON.parse });
  assert.deepEqual(visits, [origin + '/sitemap.xml', origin + '/children.xml']);
  assert.deepEqual(routes.map((r) => r.url), ['/visit', '/trails']);
  assert.deepEqual(await sitemapRoutes({ origin, signal, liveUrl, sitemap: liveUrl + '/map.xml', fetcher }), []);
  assert.equal(visits.length, 2);
});

test('discovery: include hundreds of generated pages and keep file-backed routes', async () => {
  const locations = Array.from({ length: 360 }, (_, i) => '/parks/' + i + '/view/');
  const routes = await sitemapRoutes({
    origin, signal, parse: JSON.parse,
    fetcher: async () => Response.json({ index: false, locations: [...locations, ...locations, '/visit/'] }),
  });
  const all = mergeRoutes([{ url: '/visit', file: 'app/visit/page.tsx' }, ...routes], base);
  assert.equal(all.length, 361);
  assert.equal(all.find((r) => r.url === '/visit')?.file, 'app/visit/page.tsx');
});
