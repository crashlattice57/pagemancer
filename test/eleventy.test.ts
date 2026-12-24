import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { detect } from '../src/cli/detect.ts';
import { blockSite } from '../src/engine/block-site.ts';
import { eleventyFolders, eleventyPages, eleventyReads, usesEleventy } from '../src/engine/eleventy.ts';
import { buildImpact } from '../src/engine/impact.ts';
import { scopeFor } from '../src/engine/impact-scope.ts';
import { copyPage, pageSource, removePage } from '../src/engine/page-copy.ts';
import { postsFor } from '../src/engine/posts.ts';
import { builtPagesOf } from '../src/server/built-pages.ts';
import { discoverRoutes } from '../src/server/modules.ts';
import { createSourceReader } from '../src/server/source.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

const PKG = '{"devDependencies":{"@11ty/eleventy":"^3.1.8"},"scripts":{"start":"npx @11ty/eleventy --serve --quiet"}}';
const CONFIG = `import feed from "@11ty/eleventy-plugin-rss";
export default async function (eleventyConfig) {
  eleventyConfig.addPassthroughCopy({ "./public/": "/" });
  eleventyConfig.addPlugin(feed, { outputPath: "/feed/feed.xml" });
}
export const config = {
  templateFormats: ["md", "njk", "html", "liquid", "11ty.js"],
  dir: { input: "content", includes: "../_includes", data: "../_data", output: "_site" },
};`;
/** Laid out like Eleventy's own blog starter. */
const BLOG: Record<string, string> = {
  'package.json': PKG,
  'eleventy.config.js': CONFIG,
  '_data/metadata.js': 'export default { title: "Trail notes" };',
  '_includes/layouts/post.njk': '---\nlayout: layouts/base.njk\n---\n<h1>{{ title }}</h1>{{ content | safe }}',
  '_includes/postslist.njk': '{% for post in postslist %}<a href="{{ post.url }}">{{ post.data.title }}</a>{% endfor %}',
  'content/content.11tydata.js': 'export default {\n\tlayout: "layouts/home.njk", // permalink stays the usual one\n};',
  'content/index.njk': '---js\nconst eleventyNavigation = { key: "Home", order: 1 };\n---\n<h1>Latest</h1>',
  'content/about.md': '---js\nconst eleventyNavigation = {\n\tkey: "About",\n\torder: 3\n};\n---\n# About\n\nThe trail starts here.\n',
  'content/blog.njk': '<h1>Archive</h1>',
  'content/tags.njk': '<h1>Tags</h1>',
  'content/404.md': '---\npermalink: 404.html\n---\n# Not found',
  'content/sitemap.xml.njk': '---\npermalink: /sitemap.xml\nlayout: false\n---\n{% for page in collections.all %}{{ page.url }}{% endfor %}',
  'content/tag-pages.njk': '---js\nconst pagination = { data: "collections", size: 1, alias: "tag" };\nconst eleventyComputed = {\n\ttitle: "Tagged",\n\tpermalink: function(data) {\n\t\treturn `/tags/${this.slugify(data.tag)}/`;\n\t}\n};\n---\n<h1>Tagged</h1>',
  'content/blog/blog.11tydata.js': 'export default { tags: ["posts"], "layout": "layouts/post.njk" };',
  'content/blog/firstpost.md': '---\ntitle: First walk\ndate: 2018-05-01\n---\nThe trail starts here.\n',
  'content/blog/secondpost.md': '---\ntitle: Second walk\ndate: 2018-07-04\n---\nThe trail starts here.\n\nThe second bridge is out.\n',
  'content/blog/fourthpost/fourthpost.md': '---\ntitle: Fourth walk\n---\nThe trail starts here.\n',
  'content/blog/fifthpost.md': '---js\nconst title = "Fifth walk";\nconst draft = true;\n---\nNot ready.\n',
};
const LISTED = [
  ['/', 'content/index.njk'], ['/about', 'content/about.md'], ['/blog', 'content/blog.njk'], ['/blog/firstpost', 'content/blog/firstpost.md'],
  ['/blog/fourthpost', 'content/blog/fourthpost/fourthpost.md'], ['/blog/secondpost', 'content/blog/secondpost.md'], ['/tags', 'content/tags.njk'],
];

const sources = (files: Record<string, string>) => Object.entries(files).map(([path, content]) => ({ path, content }));
const pages = (files: Record<string, string>, config = '', pkg = '', ignore = '') =>
  eleventyPages(sources(files).filter((f) => eleventyReads(f.path)), eleventyFolders(config, pkg), ignore).routes.map((r) => [r.url, r.file]);
const urls = (files: Record<string, string>, config = '', pkg = '', ignore = '') => pages(files, config, pkg, ignore).map(([url]) => url);

function onDisk(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'eleventy-'));
  put(dir, files);
  return dir;
}
function put(dir: string, files: Record<string, string>, time?: number) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
    if (time) utimesSync(join(dir, path), time, time);
  }
}

test('eleventy: every page of a site like its own blog starter, with the file that makes it', () => {
  assert.deepEqual(pages(BLOG, CONFIG, PKG), LISTED);
});

test('eleventy: folders come from the settings file however they are written, and the command wins', () => {
  const at = (config: string, pkg = '') => {
    const f = eleventyFolders(config, pkg);
    return [f.input, f.output, ...f.parts];
  };
  assert.deepEqual(at(''), ['', '_site', '_includes', '_data']);
  assert.deepEqual(at('module.exports = function (c) { return { dir: { input: "src", output: "dist" } }; };'), ['src', 'dist', 'src/_includes', 'src/_data']);
  assert.deepEqual(at('module.exports = (c) => { c.setInputDirectory("./site/"); c.setOutputDirectory("public"); c.setLayoutsDirectory("_layouts"); };'), ['site', 'public', 'site/_includes', 'site/_data', 'site/_layouts']);
  assert.deepEqual(at('const input = "src";\nconst dir = { input, output: `build` };\nexport default () => ({ dir });').slice(0, 2), ['src', 'build']);
  assert.deepEqual(at('module.exports = { dir: { input: "src" } };', '{"scripts":{"build":"eleventy --input=old","start":"eleventy --serve --input=docs --output=www"}}').slice(0, 2), ['docs', 'www']);
  // Another setting with the same name is not the folders.
  assert.deepEqual(at('module.exports = (c) => { c.addPlugin(img, { dir: { cache: ".cache" } }); };').slice(0, 2), ['', '_site']);
  // Made up in code: nothing is guessed.
  const unknown = 'module.exports = { dir: { input: process.env.SITE, output: "x" } };';
  assert.equal(at(unknown)[0], null);
  assert.deepEqual(urls({ 'about.md': '# About' }, unknown), []);
  assert.deepEqual(urls({ 'about.md': '# About' }, 'this is not { code'), []);
});

test('eleventy: a page can name its own address, and its folder can do it for a group', () => {
  const files = {
    'src/index.md': '# Home', 'src/plain.md': '---\npermalink: /somewhere/else/\n---\nx', 'src/old.html': '---\npermalink: "old-page.html"\n---\n<p>x</p>',
    'src/none.md': '---\npermalink: false\n---\nx', 'src/_redirects.njk': '---\npermalink: /_redirects\n---\n/a /b',
    'src/code.md': '---\npermalink: "/{{ section | slug }}/x/"\n---\nx', 'src/map.md': '---\npermalink:\n  build: /x/\n---\nx',
    'src/block.md': '---\npermalink: >-\n  /folded/address/\ntitle: x\n---\nx',
    'src/posts/posts.json': '{ "permalink": "/writing/{{ page.fileSlug }}/" }', 'src/posts/2026-01-31-winter.md': 'x', 'src/posts/own.md': '---\npermalink: /own/ # here\n---\nx',
    'src/news/news.11tydata.js': 'module.exports = { eleventyComputed: { permalink: (data) => "/n/" + data.x } };', 'src/news/one.md': 'x',
    'src/titled/titled.json': '{ "permalink": "/t/{{ title | slugify }}/" }', 'src/titled/a.md': '---\ntitle: Winter in the Park\n---\n', 'src/titled/b.md': '---\ntitle: Don\'t feed JavaScript bears\n---\n',
    'src/quiet/quiet.11tydata.json': '{ "permalink": false }', 'src/quiet/a.md': 'x',
    // Without an address of its own a dated file keeps the date.
    'src/2026-02-01-dated.md': 'x', 'src/Über Us.md': 'x', 'src/list.njk': '---\npagination:\n  data: collections.posts\n  size: 5\n---\n', 'src/_data/x.json': '{}', 'src/_includes/part.html': '<p>x</p>', 'src/notes.txt': 'x',
  };
  assert.deepEqual(pages(files, 'module.exports = { dir: { input: "src" } };'), [
    ['/', 'src/index.md'], ['/%C3%9Cber%20Us', 'src/Über Us.md'], ['/2026-02-01-dated', 'src/2026-02-01-dated.md'], ['/folded/address', 'src/block.md'], ['/list', 'src/list.njk'], ['/old-page.html', 'src/old.html'],
    ['/own', 'src/posts/own.md'], ['/somewhere/else', 'src/plain.md'], ['/t/winter-in-the-park', 'src/titled/a.md'], ['/writing/winter', 'src/posts/2026-01-31-winter.md'],
  ]);
});

test('eleventy: an address set for the whole site in code leaves only the pages that name their own', () => {
  const files = { 'about.md': 'x', 'visit.md': '---\npermalink: /visit/\n---\nx' };
  assert.deepEqual(urls(files), ['/about', '/visit']);
  assert.deepEqual(urls(files, 'module.exports = (c) => { c.addGlobalData("permalink", () => (d) => d.page.filePathStem + ".html"); };'), ['/visit']);
  assert.deepEqual(urls({ ...files, '_data/eleventyComputed.js': 'module.exports = { permalink: (d) => "/x" };' }), ['/visit']);
  assert.deepEqual(urls({ ...files, '_includes/base.njk': '---\npermalink: "/p/{{ title }}/"\n---\n' }), ['/visit']);
});

test('eleventy: what the site leaves out is left out here', () => {
  const files = { 'index.md': 'x', 'README.md': 'x', 'drafts/a.md': 'x', 'notes/b.md': 'x', '_site/index.html': 'x', '_site/old/index.html': 'x', 'node_modules/p/readme.md': 'x' };
  assert.deepEqual(urls(files, 'module.exports = (c) => { c.ignores.add("notes/**"); };', '', '# not pages\nREADME.md\ndrafts/\n'), ['/']);
  assert.deepEqual(urls({ 'a.md': 'x', 'b.html': 'x', 'c.webc': 'x' }, 'module.exports = { templateFormats: ["md", "webc"] };'), ['/a', '/c']);
});

test('eleventy: another kind of site that has it installed is not one', () => {
  assert.equal(usesEleventy(PKG, false), true);
  assert.equal(usesEleventy('{"dependencies":{"astro":"5"},"devDependencies":{"@11ty/eleventy":"3"}}', true), false);
  assert.equal(usesEleventy('{"dependencies":{"react":"19"}}', false), false);
  assert.equal(usesEleventy('', true), true);
});

test('eleventy: the words of a page belong to its own file', () => {
  const made = eleventyPages(sources(BLOG).filter((f) => eleventyReads(f.path)), eleventyFolders(CONFIG, PKG));
  const files = sources(BLOG).filter((f) => /\.(?:md|js)$/.test(f.path));
  const graph = buildImpact(files, undefined, made);
  assert.equal(postsFor(graph, made.routes, '/blog/secondpost').own, 'content/blog/secondpost.md');
  assert.deepEqual(scopeFor('content/blog/secondpost.md', graph, made.routes, true), { kind: 'page', pages: ['/blog/secondpost'], generated: false });
  assert.deepEqual(scopeFor('content/about.md', graph, made.routes, true).kind, 'page');
  // The title is in the list of posts too.
  assert.equal(scopeFor('content/blog/secondpost.md', graph, made.routes, false).kind, 'unknown');

  // The home page, a dated post and an address that has nothing to do with the file's name.
  const site = { 'index.md': 'Hi', 'posts/posts.json': '{"permalink":"/w/{{ page.fileSlug }}/"}', 'posts/2026-01-31-winter.md': 'Snow', 'a.md': '---\npermalink: /far/away/\n---\nx' };
  const own = eleventyPages(sources(site), eleventyFolders(''));
  const map = buildImpact(sources(site).filter((f) => f.path.endsWith('.md')), undefined, own);
  for (const [url, file] of [['/', 'index.md'], ['/w/winter', 'posts/2026-01-31-winter.md'], ['/far/away', 'a.md']]) {
    assert.equal(postsFor(map, own.routes, url).own, file);
    assert.equal(scopeFor(file, map, own.routes, true).kind, 'page', url);
  }

  // A home page that prints whole posts shares their text.
  const whole = { ...BLOG, 'content/index.njk': '{% for post in collections.posts %}{{ post.content | safe }}{% endfor %}' };
  const shared = eleventyPages(sources(whole).filter((f) => eleventyReads(f.path)), eleventyFolders(CONFIG, PKG));
  assert.equal(scopeFor('content/blog/secondpost.md', buildImpact(files, undefined, shared), shared.routes, true).kind, 'unknown');
  // A feed that does is no page.
  const feed = { ...BLOG, 'content/feed.njk': '---\npermalink: /feed.xml\n---\n{% for post in collections.posts %}{{ post.content }}{% endfor %}' };
  assert.equal(eleventyPages(sources(feed).filter((f) => eleventyReads(f.path)), eleventyFolders(CONFIG, PKG)).listed, false);
});

test('eleventy: a page is copied and deleted by the file that makes it', () => {
  const files = {
    'content/about.md': '# About\n', 'content/blog/first.md': '---\ntitle: First\n---\nx', 'content/blog/fourth/fourth.md': '---\ntitle: Fourth\n---\nx',
    'posts/2026-01-31-winter.md': '---\ntitle: Winter\n---\nx', 'posts/own.md': '---\ntitle: Own\npermalink: /own/\n---\nx', 'posts/js.md': '---js\nconst permalink = "/js/";\n---\nx',
  };
  const made = new Map([['/', 'content/index.njk'], ['/about', 'content/about.md'], ['/blog/first', 'content/blog/first.md'], ['/blog/fourth', 'content/blog/fourth/fourth.md'], ['/w/winter', 'posts/2026-01-31-winter.md'], ['/own', 'posts/own.md'], ['/js', 'posts/js.md']]);
  const list = sources(files);
  const site = { ...blockSite(list), pages: made };
  const main = (from: string, to: string) => copyPage(site, list, from, to, 'New one', '2026-12-24').main;
  assert.equal(main('/about', '/contact'), 'content/contact.md');
  assert.equal(main('/blog/first', '/blog/second'), 'content/blog/second.md');
  assert.equal(main('/blog/fourth', '/blog/second'), 'content/blog/second/second.md');
  assert.equal(main('/w/winter', '/w/spring'), 'posts/2026-12-24-spring.md');
  assert.match(copyPage(site, list, '/own', '/mine', 'Mine').files[0].content, /^permalink: \/mine\/$/m);
  assert.throws(() => main('/js', '/mine'), /cannot be copied/);
  assert.deepEqual(removePage(site, list, '/w/winter'), [{ path: 'posts/2026-01-31-winter.md', delete: true }]);
  // A tag page that shares its last word with a post is not that post.
  assert.equal(pageSource(site, list, '/tags/first'), null);
  assert.throws(() => removePage(site, list, '/tags/first'), /cannot be deleted/);
});

test('eleventy: Pages lists the site from its files, and adds what the finished site holds', async () => {
  const dir = onDisk(BLOG);
  try {
    assert.deepEqual(detect(dir).sourceDirs, ['content', '_includes', '_data']);
    const reader = createSourceReader(createLocalStorage({ dir }), detect(dir).sourceDirs);
    assert.deepEqual((await reader.routes()).map((r) => [r.url, r.file]), LISTED);

    const provider = builtPagesOf(dir);
    const extra = async () => (await discoverRoutes(reader, [provider])).filter((r) => !r.file).map((r) => r.url);
    assert.deepEqual(await extra(), []);
    const now = Date.now() / 1000;
    const page = (path: string) => ({ [`_site/${path}`]: '<html><body>x</body></html>' });
    put(dir, { ...page('index.html'), ...page('about/index.html'), ...page('blog/firstpost/index.html'), ...page('404.html') }, now);
    // A tag page and a draft that no file is certain to make, and a page left over from a build of last week.
    put(dir, { ...page('tags/another-tag/index.html'), ...page('blog/fifthpost/index.html') }, now - 1);
    put(dir, page('gone/index.html'), now - 600_000);
    assert.deepEqual(await extra(), ['/blog/fifthpost', '/tags/another-tag']);

    // Deleting a post leaves its finished page behind until the folder is cleared by hand.
    rmSync(join(dir, 'content/blog/firstpost.md'));
    const after = (await discoverRoutes(reader, [provider])).map((r) => r.url);
    assert.ok(!after.includes('/blog/firstpost'));
    assert.ok(after.includes('/blog/secondpost'));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('eleventy: a site with its pages at the top of the project is read there', () => {
  const dir = onDisk({ 'package.json': PKG, 'index.njk': '<h1>Hi</h1>', 'about.md': 'x', 'blog/one.md': 'x', 'scripts/build.js': 'x', 'README.md': 'x', '.eleventyignore': 'README.md\n', '_includes/base.njk': 'x' });
  try {
    assert.deepEqual(detect(dir).sourceDirs, ['_includes', 'index.njk', 'about.md', 'blog']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
