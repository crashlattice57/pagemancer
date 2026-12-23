import assert from 'node:assert/strict';
import test from 'node:test';
import { collectionRoutes, routesFromFiles } from '../src/engine/routes.ts';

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
