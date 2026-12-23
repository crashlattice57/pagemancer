import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImpact } from '../src/engine/impact.ts';
import { otherFiles, otherPages, scopeFor } from '../src/engine/impact-scope.ts';
import { buildIndex } from '../src/engine/live-index.ts';
import { matchPage } from '../src/engine/live-match.ts';
import type { PageText } from '../src/engine/live-types.ts';
import { writeEntry } from '../src/engine/live-write.ts';
import { postPages, postsFor } from '../src/engine/posts.ts';
import { collectionRoutes, routesFromFiles, type Route } from '../src/engine/routes.ts';

const BODY = ['Lorem ipsum dolor sit amet.', 'Morbi tristique senectus et netus.', 'Thanks for reading.'];
const post = (title: string, body = BODY) => `---\ntitle: '${title}'\ndescription: 'Lorem ipsum dolor sit amet'\n---\n\n${body.join('\n\n')}\n`;
const TEMPLATE = "---\nimport { getCollection, render } from 'astro:content';\nimport Header from '../../components/Header.astro';\nconst { Content } = await render(post);\n---\n<Header /><h1>{post.data.title}</h1><Content />";
const astro = {
  'src/components/Header.astro': '<nav><a href="/blog">All posts</a></nav>',
  'src/pages/index.astro': "---\nimport Header from '../components/Header.astro';\n---\n<Header /><h1>Hello</h1>",
  'src/pages/blog/index.astro': "---\nimport { getCollection } from 'astro:content';\nconst posts = await getCollection('blog');\n---\n<ul>{posts.map(p => <li>{p.data.title}</li>)}</ul>",
  'src/pages/blog/[...slug].astro': TEMPLATE,
  'src/content/blog/first-post.md': post('First post'),
  'src/content/blog/second-post.md': post('Second post'),
  'src/content/blog/third-post.md': post('Third post'),
};

function site(source: Record<string, string>, more: Route[] = []) {
  const files = Object.entries(source).map(([path, content]) => ({ path, content }));
  const imports = new Map<string, string[]>();
  const entries = buildIndex(files, imports);
  const graph = buildImpact(files, imports);
  const paths = Object.keys(source);
  const routes = [...routesFromFiles(paths), ...collectionRoutes(paths), ...more];
  /** What the editor finds for these words on this page. */
  const open = (url: string, ...texts: string[]) => {
    const excludeFiles = new Set([...otherPages(graph, url), ...otherFiles(graph, routes, url)]);
    const nodes: PageText[] = texts.map(text => ({ kind: 'text', text }));
    return matchPage(nodes, entries, { excludeFiles, preferFiles: routes.filter(r => r.url === url && r.file).map(r => r.file), posts: postsFor(graph, routes, url) });
  };
  const scope = (file: string, body: boolean) => scopeFor(file, graph, routes, body);
  return { source, entries, graph, routes, open, scope };
}

test('posts with the same words: editing the second one changes only its own file', () => {
  const s = site(astro);
  const found = s.open('/blog/second-post', 'All posts', 'Second post', ...BODY);
  assert.deepEqual(found.map(r => r.candidates), [[], [], [], [], []], 'nothing to ask');
  assert.deepEqual(found.map(r => s.entries[r.entry!].file),
    ['src/components/Header.astro', ...Array(4).fill('src/content/blog/second-post.md')]);

  const entry = s.entries[found[3].entry!];
  const before = s.source[entry.file as keyof typeof astro];
  const after = writeEntry(before, entry, 'New words.');
  assert.deepEqual(after.split('\n').filter((line, i) => line !== before.split('\n')[i]), ['New words.']);
});

test('the body of a post is on its own page only, and its title is not', () => {
  const s = site(astro);
  const file = 'src/content/blog/second-post.md';
  assert.deepEqual(s.scope(file, true), { kind: 'page', pages: ['/blog/second-post'], generated: false });
  assert.equal(s.scope(file, false).kind, 'unknown', 'the list of posts shows the title too');
  const [title, , body] = s.entries.filter(e => e.file === file);
  assert.equal(title.header, true);
  assert.equal(body.header, undefined);
});

test('words that are twice in one post are told apart by what is around them, or asked about', () => {
  const twice = ['See the map.', 'Bring water.', 'See the map.'];
  const s = site({ ...astro, 'src/content/blog/second-post.md': post('Second post', twice), 'src/content/blog/third-post.md': post('Third post', twice) });
  const at = (text: string) => s.entries.flatMap((e, i) => (e.file.endsWith('second-post.md') && e.text === text ? [i] : []));
  assert.deepEqual(s.open('/blog/second-post', ...twice).map(r => r.entry), [at('See the map.')[0], at('Bring water.')[0], at('See the map.')[1]]);
  assert.deepEqual(s.open('/blog/second-post', 'See the map.'), [{ entry: null, candidates: at('See the map.') }], 'both in this post, no other post');
});

test('a header that says the same as a post is still asked about, without the other posts', () => {
  const s = site({ ...astro, 'src/components/Header.astro': '<nav><b>Thanks for reading.</b></nav>' });
  const [found] = s.open('/blog/second-post', 'Thanks for reading.');
  assert.deepEqual(found.candidates.map(i => s.entries[i].file), ['src/components/Header.astro', 'src/content/blog/second-post.md']);
});

test('off the page of a post, words that several posts share are asked about', () => {
  const s = site(astro);
  assert.equal(s.open('/blog', 'Lorem ipsum dolor sit amet')[0].candidates.length, 3);
});

test('a page that shows whole posts keeps the warning on their text', () => {
  const home = "---\nimport { getCollection, render } from 'astro:content';\nconst posts = await getCollection('blog');\nconst all = await Promise.all(posts.map(p => render(p)));\n---\n{all.map(({ Content }) => <Content />)}";
  assert.equal(site({ ...astro, 'src/pages/index.astro': home }).scope('src/content/blog/first-post.md', true).kind, 'unknown');
  // The same through a component, and a page that draws another collection.
  const card = "---\nimport { render } from 'astro:content';\nconst { Content } = await render(Astro.props.post);\n---\n<Content />";
  assert.equal(site({ ...astro, 'src/components/Post.astro': card, 'src/pages/index.astro': "---\nimport Post from '../components/Post.astro';\n---\n<Post />" }).scope('src/content/blog/first-post.md', true).kind, 'unknown');
  assert.equal(site({ ...astro, 'src/pages/index.astro': home.replace("'blog'", "'notes'") }).scope('src/content/blog/first-post.md', true).kind, 'page');
  // A feed is not a page.
  assert.equal(site({ ...astro, 'src/pages/rss.xml.js': "import { getCollection } from 'astro:content';\nconst posts = await getCollection('blog');\nexport const GET = () => posts.map(p => p.body);" }).scope('src/content/blog/first-post.md', true).kind, 'page');
});

test('Markdown that is no page of its own, or is used by other files, keeps the warning', () => {
  const s = site({ ...astro, 'src/content/faq/tickets.md': post('Tickets'), 'src/content/blog/shared.mdx': post('Shared'), 'src/pages/visit.astro': "---\nimport Shared from '../content/blog/shared.mdx';\n---\n<Shared />" });
  assert.equal(s.scope('src/content/faq/tickets.md', true).kind, 'unknown');
  assert.notEqual(s.scope('src/content/blog/shared.mdx', true).kind, 'page');
});

test('Next.js and SvelteKit posts are found by the end of their address', () => {
  const s = site({
    'app/page.tsx': 'export default () => <h1>Home</h1>',
    'app/blog/[slug]/page.tsx': 'export default () => <main />',
    'content/blog/spring.md': post('Spring'),
    'content/blog/summer.mdx': post('Summer'),
    'content/news/spring.md': post('Spring news'),
    'content/blog/Late Season.md': post('Late season'),
    'content/blog/old-name.md': "---\ntitle: Moved\nslug: new-name\n---\n\n" + BODY[1],
  }, [{ url: '/blog/spring', file: '' }, { url: '/tags/summer', file: '' }, { url: '/blog/summer', file: '' }, { url: '/news/spring', file: '' }]);
  const own = (url: string) => postsFor(s.graph, s.routes, url).own ?? undefined;
  assert.equal(own('/blog/spring'), 'content/blog/spring.md');
  assert.equal(own('/news/spring'), 'content/news/spring.md');
  assert.equal(own('/spring'), undefined, 'two files fit equally well');
  assert.equal(own('/tags/summer'), undefined, 'a list of posts is not the post');
  assert.equal(own('/blog/late-season'), 'content/blog/Late Season.md');
  assert.equal(own('/blog/new-name'), 'content/blog/old-name.md');
  assert.equal(own('/blog/old-name'), undefined);
  assert.equal(own('/'), undefined);
  const [found] = s.open('/blog/spring', BODY[1]);
  assert.equal(s.entries[found.entry!].file, 'content/blog/spring.md');
  assert.equal(s.scope('content/blog/spring.md', true).kind, 'page');
  assert.equal(s.scope('content/blog/summer.mdx', true).kind, 'page');
  assert.equal(s.scope('content/blog/Late Season.md', true).kind, 'unknown', 'its page was never opened or listed');
});

test('a post that is not published yet owns its words too', () => {
  const s = site(astro);
  const own = postsFor(s.graph, s.routes, '/blog/fourth-post', 'src/content/blog/fourth-post.md');
  assert.equal(own.others.has('src/content/blog/first-post.md'), true);
});

test('a page that repeats the text of posts edits its own words', () => {
  const about = `---\nimport Header from '../components/Header.astro';\n---\n<Header /><p>${BODY[1]}</p><p>First post</p>`;
  const s = site({ ...astro, 'src/pages/about.astro': about, 'src/content/blog/My Trip.md': post('My trip') });
  const [text, title] = s.open('/about', BODY[1], 'First post');
  assert.equal(s.entries[text.entry!].file, 'src/pages/about.astro');
  assert.deepEqual(title.candidates.map(i => s.entries[i].file), ['src/content/blog/first-post.md', 'src/pages/about.astro'], 'a page can show the title of a post');
});

test('the text of a post seen on another page is on both', () => {
  const s = site(astro, [{ url: '/', file: 'src/content/blog/first-post.md', shows: true } as Route]);
  assert.deepEqual(s.scope('src/content/blog/first-post.md', true), { kind: 'shared', pages: ['/', '/blog/first-post'], generated: false });
  assert.equal(postPages(s.graph, s.routes).at('/'), null);
  assert.equal(s.scope('src/content/blog/second-post.md', true).kind, 'page');
});

test('a post whose description is its first paragraph is left to what is around the words', () => {
  const s = site({ ...astro, 'src/content/blog/first-post.md': "---\ntitle: 'First post'\ndescription: 'Pack light.'\n---\n\nPack light.\n\nStart early.\n" });
  const [found] = s.open('/latest', 'Pack light.', 'Start early.');
  assert.equal(s.entries[found.entry!].header, undefined, 'a page that shows the text shows the paragraph');
});

test('a post opened before the list of pages has arrived is the same post after it has', () => {
  const s = site(astro);
  const url = '/blog/second-post';
  const own = 'src/content/blog/second-post.md';
  // The editor starts on the post itself, so its address is noted first, without a file.
  const noted = [{ url, file: '' }];
  for (const routes of [[{ url: '/', file: '' }], [{ url: '/', file: '' }, ...noted], [...s.routes, ...noted], [...noted, ...s.routes]]) {
    const posts = postsFor(s.graph, routes, url);
    assert.equal(posts.own, own);
    const [found] = matchPage([{ kind: 'text', text: BODY[1] }], s.entries, { excludeFiles: new Set(), posts });
    assert.equal(s.entries[found.entry!]?.file, own);
    if (routes.length > 1) assert.deepEqual(scopeFor(own, s.graph, routes, true), { kind: 'page', pages: [url], generated: false });
  }
});
