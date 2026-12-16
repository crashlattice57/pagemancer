import assert from 'node:assert/strict';
import test from 'node:test';
import { routesFromFiles } from '../src/engine/routes.ts';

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

test('routes: a single-page app has its home page', () => {
  assert.deepEqual(urls(['index.html', 'src/App.tsx', 'src/main.tsx']), ['/']);
});
