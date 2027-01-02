import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';

// A sibling of website/ shares its real docs and brand, but never reads or writes the site's posts or out/.
function website(t: TestContext) {
  const dir = mkdtempSync(join(process.cwd(), '.website-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of ['build.mjs', 'blog.mjs', 'src', 'public', 'static']) {
    cpSync(join('website', name), join(dir, name), { recursive: true });
  }
  mkdirSync(join(dir, 'posts'));
  const build = (failure?: RegExp) => {
    const run = spawnSync(process.execPath, ['build.mjs'], { cwd: dir, encoding: 'utf8', timeout: 30_000 });
    if (failure) {
      assert.notEqual(run.status, 0);
      assert.match(run.stderr, failure);
    } else assert.equal(run.status, 0, run.stderr);
  };
  const out = join(dir, 'out');
  const post = (slug: string, source: string) => writeFileSync(join(dir, 'posts', slug + '.md'), source);
  const read = (name: string) => readFileSync(join(out, name), 'utf8');
  return { dir, out, build, post, read };
}

const first = `---
title: "Parks: maps & trails"
description: Read the map & find a trail.
date: 2026-01-04
updated: 2026-02-03
cover: /static/art/book.webp
cover_alt: An open book
primary_keyword: private phrase
---
# Maps

- [Setup](/docs/setup/?from=guide#setup)
- [Nearby](../nearby/)
- [Park maps](https://www.nps.gov/)

| Park | State |
| --- | --- |
| Arches | Utah |

\`\`\`js
console.log("<a href='/not-a-link'>")
\`\`\`

![The sky](/static/art/sky.webp)

## FAQ
### Where is **Arches**?
In [Utah](https://www.nps.gov/arch/).

### What should I bring?
A map.

## Further reading
More maps.
`;
const second = `---
title: Nearby parks
description: Directions to the parks.
date: 2026-01-15
---
[Maps](https://pagemancer.com/blog/maps/)
`;

test('website: a post builds from Markdown, links to its neighbor and appears in the index, sitemap and feed', t => {
  const { build, read, post } = website(t);
  post('maps', first);
  post('nearby', second);
  build();
  const index = read('blog/index.html'), maps = read('blog/maps/index.html'), nearby = read('blog/nearby/index.html');
  for (const html of [index, maps, nearby, read('index.html'), read('docs/setup/index.html')]) {
    assert.match(html, /<header[^]*?href="\/blog\/">Blog<\/a>[^]*?<\/header>/);
    assert.match(html, /<footer>[^]*?href="\/blog\/">Blog<\/a>/);
    assert.doesNotMatch(html, /private phrase/);
  }
  for (const [path, html] of [['', index], ['maps/', maps], ['nearby/', nearby]]) {
    assert.equal(html.match(/<h1\b/g)?.length, 1);
    assert.ok(html.includes(`rel="canonical" href="https://pagemancer.com/blog/${path}"`));
    assert.match(html, /<head>[^]*?type="application\/rss\+xml"[^>]+href="\/blog\/feed.xml"[^]*?<\/head>/);
  }
  assert.ok(index.indexOf('Nearby parks') >= 0 && index.indexOf('Nearby parks') < index.indexOf('Parks: maps'));
  for (const html of [index, maps]) {
    assert.match(html, /<img src="\/static\/art\/book.webp" alt="An open book">/);
    assert.match(html, /<time datetime="2026-01-04">January 4, 2026/);
    assert.match(html, /Read the map &amp; find a trail/);
  }
  assert.match(maps, /<title>Parks: maps &amp; trails \| Pagemancer<\/title>/);
  assert.match(maps, /<meta name="description" content="Read the map &amp; find a trail."/);
  assert.match(maps, /Updated <time datetime="2026-02-03">/);
  assert.match(maps, /<div class="table" tabindex="0"><table>/);
  assert.match(maps, /<pre tabindex="0"><code class="language-js">console.log\(&quot;&lt;a/);
  assert.match(maps, /<img src="\/static\/art\/sky.webp" alt="The sky"/);
  assert.match(maps, /<li><a href="\/docs\/setup\/\?from=guide#setup" data-umami-event="setup-click" data-umami-event-from="\/blog\/maps\/">Setup/);
  assert.match(maps, /More posts[^]*?href="\/blog\/nearby\/"/);
  assert.match(nearby, /More posts[^]*?href="\/blog\/maps\/"/);
  for (const tag of ['og:image', 'twitter:image']) assert.ok(maps.includes(`"${tag}" content="https://pagemancer.com/static/art/book.webp"`));
  const [article, faq] = JSON.parse(maps.match(/<script type="application\/ld\+json">(.+?)<\/script>/)![1])['@graph'];
  assert.equal(article['@type'], 'Article');
  assert.equal(article.headline, 'Parks: maps & trails');
  assert.equal(article.publisher.name, 'Pagemancer');
  assert.equal(article.datePublished, '2026-01-04');
  assert.equal(article.dateModified, '2026-02-03');
  assert.equal(faq['@type'], 'FAQPage');
  assert.equal(faq.mainEntity[0].name, 'Where is Arches?');
  assert.deepEqual(faq.mainEntity.map((q: any) => q.acceptedAnswer.text), ['In Utah.', 'A map.']);
  assert.doesNotMatch(nearby, /FAQPage|Updated <time/);
  const sitemap = read('sitemap.xml'), feed = read('blog/feed.xml');
  assert.equal(sitemap.match(/<url>/g)?.length, 14);
  for (const [path, date] of [['', '2026-02-03'], ['maps/', '2026-02-03'], ['nearby/', '2026-01-15']]) {
    assert.ok(sitemap.includes(`<loc>https://pagemancer.com/blog/${path}</loc><lastmod>${date}</lastmod>`));
  }
  assert.equal(feed.match(/<item>/g)?.length, 2);
  assert.match(feed, /<title>Nearby parks<\/title>[^]*?<title>Parks: maps &amp; trails<\/title>/);
  assert.match(feed, /<guid>https:\/\/pagemancer.com\/blog\/maps\/<\/guid>/);
  assert.match(feed, /<pubDate>Sun, 04 Jan 2026 00:00:00 GMT<\/pubDate>/);
  assert.doesNotMatch(feed, /private phrase/);
});

test('website: zero posts leaves the home page, docs overview, eight guides and privacy page alone, even after removing a post', t => {
  const { dir, out, build, read, post } = website(t);
  const paths = ['/', '/docs/', ...['setup', 'install', 'status', 'settings', 'discovery', 'shared-content', 'modules', 'for-coding-agents'].map(s => '/docs/' + s + '/'), '/privacy/'];
  const check = () => {
    assert.equal(existsSync(join(out, 'blog')), false);
    const sitemap = read('sitemap.xml');
    assert.deepEqual([...sitemap.matchAll(/<loc>https:\/\/pagemancer\.com([^<]+)<\/loc>/g)].map(m => m[1]), paths);
    return paths.map(path => {
      const html = read(path + 'index.html');
      assert.ok(html.includes(`rel="canonical" href="https://pagemancer.com${path}"`));
      assert.doesNotMatch(html, /href="\/blog\/|>Blog<|application\/rss/);
      return html;
    });
  };
  build();
  const before = check();
  const dated = read('sitemap.xml').replace(/<lastmod>[^<]+/g, '<lastmod>2026-01-01');
  writeFileSync(join(out, 'sitemap.xml'), dated);
  build();
  assert.equal(read('sitemap.xml'), dated);
  post('nearby', second.replace('/blog/maps/', '/docs/'));
  build();
  assert.doesNotMatch(read('blog/nearby/index.html'), /More posts/);
  rmSync(join(dir, 'posts/nearby.md'));
  build();
  assert.deepEqual(check(), before);
});

test('website: a page gets a new sitemap date when its own words change, and keeps it when only the shared parts do', t => {
  const { dir, out, build, read, post } = website(t);
  const change = (name: string, from: string, to: string) => {
    const source = readFileSync(join(dir, name), 'utf8');
    assert.equal(source.split(from).length, 2, `${name} has "${from}" once`);
    writeFileSync(join(dir, name), source.replace(from, () => to));
  };
  // Builds after a change and returns the pages whose date moved.
  const moved = () => {
    writeFileSync(join(out, 'sitemap.xml'), read('sitemap.xml').replace(/<lastmod>[^<]+/g, '<lastmod>2026-01-01'));
    build();
    return [...read('sitemap.xml').matchAll(/<loc>https:\/\/pagemancer\.com([^<]+)<\/loc><lastmod>([^<]+)/g)].filter(m => m[2] !== '2026-01-01').map(m => m[1]);
  };
  build();
  const before = read('docs/modules/index.html');
  writeFileSync(join(dir, 'src/style.css'), readFileSync(join(dir, 'src/style.css'), 'utf8') + '\nbody{color:#111}\n');
  change('build.mjs', '<a class="skip" href="#main">Skip to the page</a>', '<a class="skip" href="#main">Skip ahead</a>');
  change('build.mjs', '<p>Pagemancer is available under the MIT license.</p>', '<p>MIT license.</p>');
  change('build.mjs', '>Overview</a>', '>Start</a>');
  change('build.mjs', '<p class="status">${docsVersion}${version}.', '<p class="status">${docsVersion}99.0.0.');
  assert.deepEqual(moved(), []);
  const after = read('docs/modules/index.html');
  for (const part of ['Skip ahead', '<p>MIT license.</p>', '>Start</a>', 'These docs cover version 99.0.0.']) {
    assert.ok(after.includes(part) && !before.includes(part), part);
  }
  change('src/privacy.html', '<h1>', '<h1>Your ');
  assert.deepEqual(moved(), ['/privacy/']);
  change('src/home.html', 'Add it to the site you already have', 'Add it to your site');
  assert.deepEqual(moved(), ['/']);
  // A docs page's description is also on the docs overview.
  change('build.mjs', 'Add a framework, storage provider', 'Add a host, storage provider');
  assert.deepEqual(moved(), ['/docs/', '/docs/modules/']);
  change('build.mjs', "title: 'Privacy | Pagemancer'", "title: 'Your privacy | Pagemancer'");
  assert.deepEqual(moved(), ['/privacy/']);
  post('nearby', second.replace('/blog/maps/', '/docs/'));
  build();
  assert.deepEqual(moved(), ['/blog/', '/blog/nearby/']);
  assert.ok(read('sitemap.xml').includes('<loc>https://pagemancer.com/blog/nearby/</loc><lastmod>2026-01-15</lastmod>'));
});

test('website: llms.txt lists every docs page and post, and the search key file holds only its key', t => {
  const { build, read, post } = website(t);
  const key = '7d13e67f92c34cf8ab73b07593812929';
  build();
  assert.doesNotMatch(read('llms.txt'), /## Blog|\{\{|undefined/);
  post('maps', first);
  post('nearby', second);
  build();
  const text = read('llms.txt'), sitemap = read('sitemap.xml');
  assert.match(text, /^# Pagemancer\n\n> [^\n]+`npx pagemancer`[^\n]+\n\n/);
  assert.deepEqual([...read('index.html').matchAll(/data-command>([^<]+)</g)].map(m => m[1]), ['npx pagemancer', 'npx pagemancer']);
  assert.doesNotMatch(text, /\{\{|undefined/);
  assert.ok(text.includes(`The current version is ${JSON.parse(readFileSync('package.json', 'utf8')).version}.`));
  const listed = [...text.matchAll(/^- \[[^\]]+\]\((https:\/\/pagemancer\.com[^)]+)\): \S/gm)].map(m => m[1]);
  const wanted = [...sitemap.matchAll(/<loc>([^<]+\/(?:docs|blog)\/[^<]*)<\/loc>/g)].map(m => m[1]).filter(url => !url.endsWith('/blog/'));
  assert.deepEqual(listed, wanted);
  assert.doesNotMatch(sitemap, /llms\.txt/);
  assert.equal(read(key + '.txt').trim(), key);
});

test('website: links to the setup guide and the repository are counted with the page and part they sit in', t => {
  const { build, read, post } = website(t);
  post('maps', first.replace('[Nearby](../nearby/)', '[Setup](https://pagemancer.com/docs/setup/) and [issues](https://github.com/crashlattice57/pagemancer/issues)'));
  build();
  const counted = (html: string) => [...html.matchAll(/<a [^>]*data-umami-event="([^"]+)" data-umami-event-from="([^"]+)"/g)].map(m => m[1] + ' ' + m[2]);
  assert.deepEqual(counted(read('index.html')), ['github-click /#menu', 'setup-click /#hero', 'setup-click /#setup', 'setup-click /#footer', 'github-click /#footer']);
  assert.deepEqual(counted(read('blog/maps/index.html')), ['github-click /blog/maps/#menu', 'setup-click /blog/maps/', 'setup-click /blog/maps/', 'github-click /blog/maps/', 'setup-click /blog/maps/#footer', 'github-click /blog/maps/#footer']);
  assert.ok(counted(read('docs/install/index.html')).includes('setup-click /docs/install/#side'));
  assert.doesNotMatch(read('docs/setup/index.html'), /setup-click/);
  for (const path of ['index.html', 'blog/maps/index.html', 'docs/status/index.html', 'docs/index.html']) {
    for (const [link] of read(path).matchAll(/<a [^>]*href="(?:(?:https:\/\/pagemancer\.com)?\/docs\/setup\/|https:\/\/github\.com\/crashlattice57\/pagemancer)[^>]*>/g)) assert.match(link, /data-umami-event=/);
  }
});

test('website: the hosted form says when somebody came from a publish on their own computer', async t => {
  const { build, read } = website(t);
  build();
  const html = read('index.html');
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(s => s.includes('form.join'))!;
  assert.match(html, /<form class="join" data-site="pagemancer" data-source="home-hosted"/);
  assert.match(html, /<input type="hidden" name="source" value="home-hosted">/);
  for (const [search, source] of [['', 'home-hosted'], ['?from=local-publish', 'local-publish'], ['?from=somewhere', 'home-hosted']]) {
    const field = { value: 'home-hosted' };
    const message = { textContent: '' };
    let submit: (e: unknown) => void = () => undefined;
    const form = {
      dataset: { site: 'pagemancer', source: 'home-hosted' }, elements: { source: field }, action: 'https://list.example.invalid', email: { value: 'a@example.invalid' }, company: { value: '' },
      querySelector: (s: string) => (s === 'button' ? {} : message), addEventListener: (_: string, f: typeof submit) => (submit = f),
    };
    const sent: { source: string }[] = [];
    const counted: unknown[] = [];
    const umami = { track: (name: string, data: unknown) => counted.push([name, data]) };
    runInNewContext(script, { location: { search }, URLSearchParams, window: { umami }, umami, Date, JSON, document: { querySelectorAll: () => [form] },
      fetch: async (_: string, o: { body: string }) => (sent.push(JSON.parse(o.body)), { json: async () => ({ ok: true, message: 'Check your email.' }) }) });
    submit({ preventDefault() {} });
    await new Promise(ok => setTimeout(ok, 5));
    assert.equal(field.value, source, search);
    assert.equal(sent[0].source, source, search);
    assert.equal(JSON.stringify(counted), JSON.stringify([['hosted-signup', { from: source }]]));
  }
});

test('website: a bad post stops the build with its filename and the reason', t => {
  const { post, build } = website(t);
  for (const key of ['title', 'description', 'date']) {
    post('maps', first.replace(new RegExp('^' + key + ':.*$', 'm'), ''));
    build(new RegExp('maps.md: missing ' + key));
  }
  post('maps', first.replace('2026-01-04', '2026-02-30'));
  build(/maps.md: invalid date/);
  post('maps', first.replace('book.webp', 'missing.webp'));
  build(/maps.md: missing cover file .*missing.webp/);
  post('maps', first);
  build(/maps.md: broken internal link \.\.\/nearby\//);
  post('nearby', second.replace('/blog/maps/', '/docs/missing/'));
  build(/nearby.md: broken internal link https:\/\/pagemancer.com\/docs\/missing\//);
  post('nearby', second.replace('title:', 'slug: maps\ntitle:'));
  build(/nearby.md: duplicate slug with maps.md/);
});

test('website: a post that names a Pagemancer version stops the build, and other tools keep their numbers', t => {
  const { post, build } = website(t);
  for (const line of ['Since version 0.12.0, clicking it opens the words.', 'We ran Pagemancer 0.8.4 on a copy.', 'It runs Pagemancer v0.12.',
    'Get **Pagemancer** 0.12.3 today.', 'Run `npx pagemancer@0.12.3`.', 'The macOS check passed for version 0.8.2.', 'New in v0.12.0.',
    'It works in Pagemancer 1.2.', 'Since version\n0.12.0 it opens.', 'Pagemancer 0.8.x does this.']) {
    post('nearby', second + line + '\n');
    build(/nearby.md: names a Pagemancer version/);
  }
  post('nearby', second.replace('Directions to the parks.', 'Directions in Pagemancer 0.12.0.'));
  build(/nearby.md: names a Pagemancer version/);
  post('maps', first);
  post('nearby', second + `Pagemancer works with Next.js 15 and Astro 5. They ran Astro 7.5.1 and Next.js 16.5.1 in Pagemancer.
Since Next.js version 16.5.1, Hugo v0.140.0, Hugo version 0.140 and Astro 0.26. TinaCMS has the Apache 2.0 license.
Pagemancer needs Node 22.12 or newer, npm 12.2.3 and about 0.5 seconds. Run npx pagemancer@latest.
`);
  build();
});

test('website: the posts on the site pass every check', t => {
  const { dir, build } = website(t);
  cpSync(join('website', 'posts'), join(dir, 'posts'), { recursive: true });
  build();
});
