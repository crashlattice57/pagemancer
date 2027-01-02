import test from 'node:test';
import assert from 'node:assert/strict';
import { blockSite } from '../src/engine/block-site.ts';
import { copyPage, pageSource, relativeTo, removePage, routerPages } from '../src/engine/page-copy.ts';

const make = (files: Record<string, string>) => {
  const list = Object.entries(files).map(([path, content]) => ({ path, content }));
  return { list, site: blockSite(list) };
};
const copy = (files: Record<string, string>, from: string, to: string, title = 'Winter hikes') => {
  const { site, list } = make(files);
  return copyPage(site, list, from, to, title, '2026-01-02');
};

test('a Next.js page is copied with its imports, name and address kept right', () => {
  const r = copy({
    'app/(site)/visit/page.tsx': 'import { Section } from "../../../components/Layout";\nimport Map from "./Map";\nexport const metadata = { title: "Plan a visit | Three Parks", alternates: { canonical: "/visit" } };\nexport default function Visit() {\n  return <main><h1>Before you go</h1><a href="/visit">Visit</a></main>;\n}\n',
    'components/Layout.tsx': '', 'app/(site)/visit/Map.tsx': '',
  }, '/visit', '/seasons/winter-hikes');
  assert.equal(r.main, 'app/(site)/seasons/winter-hikes/page.tsx');
  assert.equal(r.files[0].content, 'import { Section } from "../../../../components/Layout";\nimport Map from "../../visit/Map";\nexport const metadata = { title: "Winter hikes | Three Parks", alternates: { canonical: "/seasons/winter-hikes" } };\nexport default function Visit() {\n  return <main><h1>Winter hikes</h1><a href="/visit">Visit</a></main>;\n}\n');
  assert.match(r.plain, /Before you go/);
  assert.equal(relativeTo('a/b/', 'a/c.ts'), '../c.ts');
});

test('every folder style gives a copy the same kind of file', () => {
  for (const [file, url, want] of [
    ['src/pages/about.astro', '/about', 'src/pages/new-one.astro'],
    ['src/pages/about/index.astro', '/about', 'src/pages/new-one/index.astro'],
    ['src/pages/index.astro', '/', 'src/pages/new-one.astro'],
    ['src/routes/about/+page.svelte', '/about', 'src/routes/new-one/+page.svelte'],
    ['app/routes/_main.about.tsx', '/about', 'app/routes/_main.new-one.tsx'],
    ['app/page.tsx', '/', 'app/new-one/page.tsx'],
  ]) assert.equal(copy({ [file]: '<h1>Hello there</h1>' }, url, '/new-one').main, want, file);
});

test('a page in a React Router list gets its own file, import and route', () => {
  const app = 'import { lazy } from "react";\nimport { Routes, Route } from "react-router-dom";\nimport About from "./pages/About";\nimport { Team } from "./pages/Team";\nconst Contact = lazy(() => import("./pages/Contact"));\nexport default () => (\n  <Routes>\n    <Route path="/about" element={<About />} />\n    <Route path="/team" element={<Team />} />\n    <Route path="/contact" element={<Contact />} />\n    <Route path="*" element={<About />} />\n  </Routes>\n);\n';
  const files = { 'src/App.tsx': app, 'src/pages/About.tsx': 'export default () => <h1>About us</h1>;\n', 'src/pages/Team.tsx': 'export const Team = () => <h1>Our team</h1>;\n', 'src/pages/Contact.tsx': 'export default () => <h1>Say hello</h1>;\n' };
  const r = copy(files, '/about', '/winter-hikes');
  assert.equal(r.main, 'src/pages/WinterHikes.tsx');
  assert.deepEqual(r.files.map(f => [f.path, f.isNew]), [['src/pages/WinterHikes.tsx', true], ['src/App.tsx', false]]);
  assert.equal(r.files[1].content, app
    .replace('"./pages/About";\n', '"./pages/About";\nimport WinterHikes from "./pages/WinterHikes";\n')
    .replace('element={<About />} />\n', 'element={<About />} />\n    <Route path="/winter-hikes" element={<WinterHikes />} />\n'));
  assert.match(copy(files, '/team', '/crew').files[1].content, /import \{ Team as Crew \} from "\.\/pages\/Crew";/);
  assert.match(copy(files, '/contact', '/write').files[1].content, /const Write = lazy\(\(\) => import\("\.\/pages\/Write"\)\);/);

  const { site, list } = make(files);
  const gone = removePage(site, list, '/contact');
  assert.deepEqual(gone.map(f => [f.path, !!f.delete]), [['src/App.tsx', false], ['src/pages/Contact.tsx', true]]);
  assert.equal(gone[0].content, app.replace('const Contact = lazy(() => import("./pages/Contact"));\n', '').replace('\n    <Route path="/contact" element={<Contact />} />', ''));
  // The catch-all still shows the About page, so its file stays.
  assert.deepEqual(removePage(site, list, '/about').map(f => f.path), ['src/App.tsx']);
});

test('a Vue Router list works the same way', () => {
  const main = 'import { createRouter } from "vue-router";\nimport Home from "./Home.vue";\nimport Visit from "./Visit.vue";\nconst router = createRouter({\n  routes: [\n    { path: "/", component: Home },\n    { path: "/visit", component: Visit },\n  ],\n});\n';
  const files = { 'src/main.ts': main, 'src/Home.vue': '<template><h1>Parks</h1></template>', 'src/Visit.vue': '<template><h1>Before you go</h1></template>' };
  const r = copy(files, '/visit', '/winter-hikes');
  assert.equal(r.files[0].content, '<template><h1>Winter hikes</h1></template>');
  assert.equal(r.files[1].content, main.replace('"./Visit.vue";\n', '"./Visit.vue";\nimport WinterHikes from "./WinterHikes.vue";\n').replace('component: Visit },', 'component: Visit },\n    { path: "/winter-hikes", component: WinterHikes },'));
  const { site, list } = make(files);
  assert.equal(removePage(site, list, '/visit')[0].content, main.replace('import Visit from "./Visit.vue";\n', '').replace('\n    { path: "/visit", component: Visit },', ''));
});

test('a blog post starts from another post with today\'s date', () => {
  const files = { 'content/blog/first.md': '---\ntitle: "First walk"\ndate: 2025-03-04\nslug: first\nupdated: 2025-04-01\n---\n\n# First walk\n\nWords. ![Map](./map.png)\n', 'app/blog/[slug]/page.tsx': 'export default () => null;' };
  const { site, list } = make(files);
  assert.deepEqual(pageSource(site, list, '/blog/first'), { kind: 'post', file: 'content/blog/first.md', prefix: '/blog/' });
  const r = copy(files, '/blog/first', '/blog/second-walk', 'Second walk');
  assert.equal(r.main, 'content/blog/second-walk.md');
  assert.equal(r.files[0].content, '---\ntitle: "Second walk"\ndate: 2026-01-02\nslug: second-walk\n---\n\n# Second walk\n\nWords. ![Map](./map.png)\n');
  assert.throws(() => copy(files, '/blog/first', '/elsewhere'), /start with \/blog\//);
});

test('bad addresses and pages the code puts together are refused in plain words', () => {
  const files = { 'app/page.tsx': '<h1>Hi</h1>', 'app/about/page.tsx': '<h1>Hi</h1>', 'app/shop/[id]/page.tsx': '' };
  assert.throws(() => copy(files, '/', '/about'), /already exists/);
  for (const bad of ['/', '/Über', '/a b', '/../x', '/a//b', 'https://x.test/a']) assert.throws(() => copy(files, '/', bad), /small letters/, bad);
  assert.throws(() => copy(files, '/', '/api/x'), /set aside/);
  assert.throws(() => copy(files, '/shop/9', '/shop/ten'), /put together/);
  const { site, list } = make(files);
  assert.throws(() => removePage(site, list, '/'), /home page/);
  assert.deepEqual(removePage(site, list, '/about'), [{ path: 'app/about/page.tsx', delete: true }]);
});

test('a page made of sections in the route list is not taken for its last section', () => {
  const files = { 'src/App.tsx': 'import { Routes, Route } from "react-router-dom";\nimport Hero from "./components/Hero";\nimport Contact from "./components/Contact";\nimport Visit from "./pages/Visit";\nimport Nav from "./components/Nav";\nexport default () => <Routes>\n  <Route path="/" element={<><Hero /><Contact /></>} />\n  <Route path="/visit" element={<><Nav /><Visit /></>} />\n</Routes>;\n',
    'src/components/Hero.tsx': 'export default () => <h1>Three parks</h1>;', 'src/components/Contact.tsx': 'export default () => <p>Say hello</p>;', 'src/components/Nav.tsx': 'export default () => <nav>Menu here</nav>;', 'src/pages/Visit.tsx': 'export default () => <h1>Before you go</h1>;' };
  const { site, list } = make(files);
  assert.deepEqual([...routerPages(site, list)], [['/visit', 'src/pages/Visit.tsx']]);
});
