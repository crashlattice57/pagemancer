import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { needsSharedNotice, scopeFor } from '../src/engine/impact-scope.ts';
import { collectionRoutes, routesFromFiles } from '../src/engine/routes.ts';
import { createSourceReader } from '../src/server/source.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

const urls = (files: string[]) => routesFromFiles(files).map((r) => r.url);

test('routes: Next.js app router, with groups, variable parts and private folders', () => {
  assert.deepEqual(
    urls(['app/page.tsx', 'app/about/page.tsx', 'app/(marketing)/pricing/page.tsx', 'app/blog/[slug]/page.tsx', 'app/_parts/page.tsx', 'app/@modal/x/page.tsx', 'app/api/hello/route.ts', 'app/layout.tsx']),
    ['/', '/about', '/pricing'],
  );
  assert.deepEqual(urls(['src/app/page.jsx', 'src/app/contact/page.mdx']), ['/', '/contact']);
});

test('routes: pages folders (Next.js, Astro, Nuxt)', () => {
  assert.deepEqual(urls(['pages/index.tsx', 'pages/about.tsx', 'pages/_app.tsx', 'pages/api/x.ts', 'pages/blog/index.tsx', 'pages/blog/[id].tsx', 'pages/404.tsx']), ['/', '/about', '/blog']);
  assert.deepEqual(urls(['src/pages/index.astro', 'src/pages/work/first.md', 'src/pages/[...slug].astro']), ['/', '/work/first']);
  assert.deepEqual(urls(['app/pages/index.vue', 'app/pages/team.vue']), ['/', '/team']);
});

test('routes: SvelteKit and Remix', () => {
  assert.deepEqual(urls(['src/routes/+page.svelte', 'src/routes/about/+page.svelte', 'src/routes/(app)/dash/+page.svelte', 'src/routes/blog/[slug]/+page.svelte', 'src/routes/+layout.svelte']), ['/', '/about', '/dash']);
  assert.deepEqual(urls(['app/routes/_index.tsx', 'app/routes/about.tsx', 'app/routes/blog.posts.tsx', 'app/routes/blog.$id.tsx']), ['/', '/about', '/blog/posts']);
});

test('routes: a pages folder is not a list of addresses when the site names its pages in code', () => {
  const files = ['index.html', 'src/App.tsx', 'src/main.tsx', 'src/pages/Index.tsx', 'src/pages/AboutPage.tsx', 'src/pages/NotFound.tsx'];
  assert.deepEqual(urls(files), ['/', '/AboutPage', '/Index', '/NotFound'], 'by file names alone, as for Next.js or Astro');
  assert.deepEqual(routesFromFiles(files, true).map((r) => r.url), ['/']);
});

test('routes: a single-page app has its home page', () => {
  assert.deepEqual(urls(['index.html', 'src/App.tsx', 'src/main.tsx']), ['/']);
});

test('routes: posts an Astro template makes from a content folder', () => {
  const posts = (files: string[]) => collectionRoutes(files).map((r) => r.url);
  const blog = ['src/content/blog/first-post.md', 'src/content/blog/using-mdx.mdx', 'src/content/blog/2026/winter/index.md', 'src/content/blog/_draft.md', 'src/content/blog/My Post.md', 'src/content/blog/notes.txt', 'src/content/authors/sam.md'];
  assert.deepEqual(posts(['src/pages/blog/[...slug].astro', ...blog]), ['/blog/2026/winter', '/blog/first-post', '/blog/using-mdx']);
  // One variable part cannot hold a folder.
  assert.deepEqual(posts(['src/pages/blog/[slug].astro', ...blog]), ['/blog/first-post', '/blog/using-mdx']);
  assert.deepEqual(posts(['src/pages/guides/blog/[id].astro', ...blog]), ['/guides/blog/first-post', '/guides/blog/using-mdx']);
  // No template with that folder name, a template at the top, or two variable parts: nothing is guessed.
  assert.deepEqual(posts(['src/pages/news/[slug].astro', ...blog]), []);
  assert.deepEqual(posts(['src/pages/[...slug].astro', ...blog]), []);
  assert.deepEqual(posts(['src/pages/blog/[year]/[slug].astro', ...blog]), []);
  assert.deepEqual(posts(['app/blog/[slug]/page.tsx', ...blog]), []);
  // Each one says which file holds the post.
  assert.deepEqual(collectionRoutes(['src/pages/blog/[...slug].astro', ...blog]).map((r) => r.file),
    ['src/content/blog/2026/winter/index.md', 'src/content/blog/first-post.md', 'src/content/blog/using-mdx.mdx']);
});

// What Lovable exports: Vite, React Router, and the pages in src/pages under names that are not their addresses.
const LOVABLE = {
  'package.json': '{"dependencies":{"react":"18","react-router-dom":"6"},"devDependencies":{"vite":"5"}}',
  'index.html': '<!doctype html><title>Parks</title><div id="root"></div><script type="module" src="/src/main.tsx"></script>',
  'src/main.tsx': 'import App from "./App.tsx";\ncreateRoot(document.getElementById("root")!).render(<App />);',
  'src/App.tsx': [
    'import { BrowserRouter, Routes, Route } from "react-router-dom";',
    'import Index from "./pages/Index";',
    'import AboutPage from "./pages/AboutPage";',
    'import NotFound from "./pages/NotFound";',
    'const App = () => (<BrowserRouter><Routes>',
    '  <Route path="/" element={<Index />} />',
    '  <Route path="/about" element={<AboutPage />} />',
    '  <Route path="*" element={<NotFound />} />',
    '</Routes></BrowserRouter>);',
    'export default App;',
  ].join('\n'),
  'src/pages/Index.tsx': 'const Index = () => <main><h1>Visit the parks</h1></main>;\nexport default Index;',
  'src/pages/AboutPage.tsx': 'const AboutPage = () => <main><h1>About the parks</h1></main>;\nexport default AboutPage;',
  'src/pages/NotFound.tsx': 'const NotFound = () => <h1>Page not found</h1>;\nexport default NotFound;',
};

test('routes: a Vite site with React Router lists the pages its router names, and a page keeps its own words', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-router-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(LOVABLE)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  const reader = createSourceReader(createLocalStorage({ dir }), ['src', 'index.html', 'content']);
  const routes = await reader.routes();
  assert.deepEqual(routes.map((r) => [r.url, r.file]), [['/', 'src/pages/Index.tsx'], ['/about', 'src/pages/AboutPage.tsx']]);
  const { impact } = await reader.index();
  const home = scopeFor('src/pages/Index.tsx', impact, routes);
  assert.deepEqual(home.pages, ['/'], 'no second page named after the file');
  assert.equal(home.kind, 'page');
  assert.equal(needsSharedNotice(home, { finding: false, count: routes.length }), false, 'so no warning and no box to tick');
});
