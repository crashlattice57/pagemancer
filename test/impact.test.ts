import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImpact } from '../src/engine/impact.ts';
import { needsSharedNotice, otherPages, scopeFor, shownScope } from '../src/engine/impact-scope.ts';
import { buildIndex } from '../src/engine/live-index.ts';
import { matchPage } from '../src/engine/live-match.ts';
import { routesFromFiles } from '../src/engine/routes.ts';
import { fileLabel, whereLabel } from '../src/admin/lib.ts';

test('review and history name a template without showing route parameters', () => {
  assert.equal(fileLabel('app/parks/[park]/page.tsx'), 'Parks template');
  assert.equal(fileLabel('src/pages/visits/[...slug].astro'), 'Visits template');
  assert.equal(fileLabel('app/[area]/[place]/page.tsx'), 'Shared template');
  assert.equal(fileLabel('app/visit/page.tsx'), 'Visit page');
});

function site(source: Record<string, string>) {
  const files = Object.entries(source).map(([path, content]) => ({ path, content }));
  const imports = new Map<string, string[]>();
  const entries = buildIndex(files, imports);
  const graph = buildImpact(files, imports);
  const routes = routesFromFiles(Object.keys(source));
  const scope = (file: string) => scopeFor(file, graph, routes);
  return { entries, graph, routes, scope };
}

test('page literals are local, nested shared layouts reach only their descendants', () => {
  const { scope } = site({
    'app/page.tsx': 'export default () => <h1>Three parks</h1>',
    'app/layout.tsx': 'import Header from "@/ui/Header"',
    'ui/Header.tsx': 'export default () => <header>National parks</header>',
    'app/(guide)/layout.tsx': 'import Details from "@/ui/Details"',
    'ui/Details.tsx': 'import facts from "../lib/facts.json"',
    'lib/facts.json': '{"name":"National Park Service"}',
    'app/(guide)/visit/page.tsx': 'export default () => <h1>Before you go</h1>',
    'app/(guide)/parks/page.tsx': 'export default () => <h1>Where to start</h1>',
  });
  assert.deepEqual(scope('app/page.tsx'), { kind: 'page', pages: ['/'], generated: false });
  assert.deepEqual(scope('ui/Header.tsx').pages, ['/', '/parks', '/visit']);
  assert.deepEqual(scope('lib/facts.json'), { kind: 'shared', pages: ['/parks', '/visit'], generated: false });
});

test('re-exports, lazy imports, type imports and cycles do not widen a page edit or drop a shared edit', () => {
  const { scope } = site({
    'src/pages/index.tsx': 'import { Parks } from "@/ui"; import type { Region } from "../data/regions"',
    'src/pages/parks.tsx': 'const Parks = () => import("../ui/Parks.js")',
    'src/pages/visit.tsx': '// import "@/ui"\nimport type { Parks } from "@/ui"; export default () => <div />',
    'src/ui/index.ts': 'export { default as Parks } from "./Parks"',
    'src/ui/Parks.tsx': 'export * from "./index"; const data = require("../data/map")',
    'src/data/map.ts': 'export const name = "Zion"',
    'src/data/regions.ts': 'export type Region = string',
  });
  assert.deepEqual(scope('src/data/map.ts').pages, ['/', '/parks']);
  assert.deepEqual(scope('src/data/regions.ts').pages, []);
  assert.equal(scope('src/data/regions.ts').kind, 'unknown');
});

test('generated routes warn before the sitemap arrives and expand as new addresses arrive', () => {
  const { scope, routes } = site({
    'app/[park]/[trail]/page.tsx': 'import { title } from "@/lib/trails"',
    'lib/trails.ts': 'export const title = "Trail guide"',
    'app/visit/page.tsx': 'export default () => <h1>Visit</h1>',
  });
  assert.deepEqual(scope('lib/trails.ts'), { kind: 'shared', pages: [], generated: true });
  routes.push(...['/zion/riverside/', '/zion/riverside', '/yellowstone/geyser', '/zion', '/zion/inside/canyon'].map(url => ({ url, file: '' })));
  assert.deepEqual(scope('lib/trails.ts').pages, ['/yellowstone/geyser', '/zion/riverside']);
  assert.equal(scope('app/[park]/[trail]/page.tsx').kind, 'shared');
});

test('component markup and script blocks participate without treating a single known use as proof', () => {
  const { scope } = site({
    'src/pages/index.astro': '---\nimport Card from "../ui/Card.vue"\n---\n<Card />',
    'src/ui/Card.vue': '<script setup>import data from "../data.json"</script><template>{{ data.name }}</template>',
    'src/data.json': '{"name":"Yellowstone"}',
    'src/routes/+page.svelte': '<script>import { name } from "$lib/site"</script><h1>{name}</h1>',
    'src/lib/site.ts': 'export const name = "Zion"',
  });
  assert.deepEqual(scope('src/data.json'), { kind: 'unknown', pages: ['/'], generated: false });
  assert.deepEqual(scope('src/lib/site.ts').pages, ['/']);
  assert.equal(scopeFor('other.tsx', undefined, []).kind, 'unknown');
});

test('same wording on a different page is not picked, and a shared duplicate requires a choice', () => {
  const { graph, entries } = site({
    'app/page.tsx': 'export default () => <h1>Visit the parks</h1>',
    'app/visit/page.tsx': 'export default () => <h1>Before you go</h1>',
    'app/layout.tsx': 'export default () => <header>Before you go</header>',
  });
  const opts = { excludeFiles: otherPages(graph, '/visit/?preview=1'), preferFiles: ['app/visit/page.tsx'] };
  const [other, repeated] = matchPage([{ text: 'Visit the parks', kind: 'text' }, { text: 'Before you go', kind: 'text' }], entries, opts);
  assert.deepEqual(other, { entry: null, candidates: [] });
  assert.deepEqual(repeated, { entry: null, candidates: [1, 2] });
  const onHome = matchPage([{ text: 'Visit the parks', kind: 'text' }], entries, { excludeFiles: otherPages(graph, '/') });
  assert.equal(onHome[0].entry, 0);
});

// A site as "npm create vite" makes it: one page, drawn by a component that no file names as a page.
const onePage = () => site({
  'index.html': '<!doctype html><title>Vite + React</title><div id="root"></div><script type="module" src="/src/main.jsx"></script>',
  'src/main.jsx': 'import App from "./App.jsx"\ncreateRoot(document.getElementById("root")).render(<App />)',
  'src/App.jsx': 'export default function App() { return <h1>Get started</h1> }',
});

test('a site with one page asks for no shared confirmation once the search for pages has finished', () => {
  const { scope, routes } = onePage();
  assert.deepEqual(routes.map((r) => r.url), ['/']);
  const app = scope('src/App.jsx');
  assert.equal(app.kind, 'unknown', 'nobody can tell which pages use this file');
  const known = { finding: false, count: routes.length };
  assert.equal(needsSharedNotice(app, known), false, 'no warning and no box: there is no other page');
  assert.equal(shownScope(app, known).kind, 'page', 'it is told as a change to this page');
  // A file that is known to be shared keeps its warning, on one page too.
  const whole = scope('index.html');
  assert.equal(whole.kind, 'shared');
  assert.equal(needsSharedNotice(whole, known), true);
  assert.equal(shownScope(whole, known), whole);
  assert.equal(needsSharedNotice({ kind: 'shared', pages: ['/'], generated: true }, known), true, 'a template');
  assert.equal(needsSharedNotice({ kind: 'page', pages: ['/'], generated: false }, { finding: true, count: 5 }), false, 'a page\'s own words never did');
});

test('a site with two pages still asks, and so does a site that has no list of pages yet', () => {
  const { scope } = onePage();
  const app = scope('src/App.jsx');
  assert.equal(needsSharedNotice(app, { finding: false, count: 2 }), true);
  assert.equal(shownScope(app, { finding: false, count: 2 }), app, 'the warning says what it always said');
  assert.equal(needsSharedNotice(app, { finding: false, count: 0 }), true, 'nothing is known, so nothing is skipped');
});

test('a second page that arrives late from the sitemap is asked about, and nothing is skipped while pages are being looked for', async () => {
  const { scope } = onePage();
  const app = scope('src/App.jsx');
  // The admin's own record of the pages, as the Pages screen and the review read it.
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: globalThis });
  Object.defineProperty(globalThis, 'location', { configurable: true, writable: true, value: { host: 'site.test', origin: 'http://site.test', href: 'http://site.test/pagemancer/', hash: '' } });
  const store = await import('../src/admin/store.ts');
  const { reviewStep } = await import('../src/admin/publish.ts');
  const known = () => ({ finding: store.getState().findingPages, count: store.getState().site?.routes.length ?? 0 });
  const first = { head: 'h', pages: [], media: [], hasSitemap: true, routes: [{ url: '/', file: 'index.html' }] };

  // The files name one page. The sitemap is still being read.
  store.setState({ site: first, findingPages: true });
  assert.equal(needsSharedNotice(app, known()), true, 'one page so far is not one page');

  // The sitemap names a second page.
  const grown = { ...first, routes: [...first.routes, { url: '/pricing', file: '' }] };
  store.setState({ site: grown, findingPages: false });
  assert.equal(needsSharedNotice(app, known()), true, 'two pages: asked');

  // A review that was opened on the one-page list is stopped when the list has changed under it.
  const drafts = {};
  const shown = { drafts, staged: {}, site: first as never };
  const now = { drafts, staged: {}, site: grown as never };
  assert.deepEqual(reviewStep({ shown, before: now, after: now, pending: [], off: {}, shared: () => [] }), { go: false, why: 'changed' });

  // The sitemap had nothing to add: the list is finished with one page, and only then is the box left out.
  store.setState({ site: first, findingPages: true });
  store.setState({ findingPages: false });
  assert.equal(needsSharedNotice(app, known()), false);
});

test('a picture description and the text beside it get different names when a person has to choose', () => {
  // <h1>Hi, I'm <span>Ada</span></h1> and <img alt="Ada" /> in the same file.
  assert.equal(whereLabel('span', 'src/components/Hero.tsx'), 'Hero');
  assert.equal(whereLabel('img', 'src/components/Hero.tsx', 'alt'), 'Picture description · Hero');
  assert.equal(whereLabel('h1', 'src/components/Hero.tsx'), 'Main heading · Hero');
});
