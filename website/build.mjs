// Builds the Pagemancer website into out/. Run: npm run build
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { marked } from 'marked';
import { parse } from 'parse5';
import { buildFile } from './src/build-file.mjs';
import { buildBlog, readPosts, esc, SITE } from './blog.mjs';
const here = import.meta.dirname, out = path.join(here, 'out'), REPO = 'https://github.com/crashlattice57/pagemancer';
const read = p => fs.readFileSync(path.join(here, p), 'utf8');
const mark = read('../src/admin/brand.ts').match(/return `([\s\S]*?)`;/)[1].replaceAll('${id}', 'pm').replaceAll("'", '"');
const version = JSON.parse(read('../package.json')).version;

const DOCS = [
  ['setup', 'Setup wizard', 'Open the editor on your computer with one command, then put it on your live site. Includes what to do when a command stops.'],
  ['install', 'Installing by host', 'Steps for your own server, Docker, Vercel, Next.js, Netlify, Cloudflare Pages and static hosts.'],
  ['status', 'What works today', 'How each framework and host was tested, the known limits and where to get help.'],
  ['settings', 'Settings', 'Every setting and environment variable, and what happens when you leave it out.'],
  ['discovery', 'Finding pages', 'How Pagemancer finds the pages on a site built from templates, using its files, links and sitemap, and what to do when one is missing.'],
  ['shared-content', 'Shared content', 'What happens when the same words, picture or link appear on several pages, and how to see where a change will show before you publish.'],
  ['modules', 'Extending Pagemancer', 'Add a framework, storage provider, sign-in method or editable component.'],
  ['for-coding-agents', 'Notes for coding agents', 'What a coding agent should know on a site that uses Pagemancer, with notes to paste into AGENTS.md or CLAUDE.md and the exit codes.'],
];
const FAQ = [
  ['How do I install it?', 'The browser editor needs no installation. For Git publishing, run the command in the setup guide from your site’s folder. It starts your site and opens the editor. Version ' + version + ' is out now on GitHub.'],
  ['Is there a hosted version?', 'It’s on the way. You’ll connect a GitHub repository, merge one pull request, and we run the editor for you. Leave your email in the hosted section of the home page and you’ll get one message when it opens. The open source version stays free.'],
  ['Is it free?', 'Yes. The code is under the MIT license, so you can use it, change it and put it on client sites.'],
  ['Does my content move into a database?', 'No. The words and pictures stay in your site’s own files, and each publish from the installed editor is a Git commit. If you remove Pagemancer, the site and its content stay as they are.'],
  ['Does the person editing need a GitHub account?', 'No. They sign in at /pagemancer on your site with an email and password. You invite them with a link.'],
  ['What can’t it edit?', 'Sentences that code assembles from several values, and content that comes from a database or another service. The editor tells you when you click one and offers to send the developer a note.'],
  ['Does it work on a phone?', 'The browser editor has a phone layout. We tested it at phone width in Chrome on Linux. We haven’t checked it on a physical phone yet.'],
];

const posts = readPosts(path.join(here, 'posts'));
const blogLink = posts.length ? '<a class="keep" href="/blog/">Blog</a>' : '';
const pages = ['/', '/docs/', ...DOCS.map(d => `/docs/${d[0]}/`), '/privacy/'];
const today = new Date().toISOString().slice(0, 10);
const lastmod = new Map();
const previous = new Map();
// What a page itself says: its title, description and the words in <main>. The menu, footer, scripts, styles, the docs
// side menu and the docs line with the current version are on many pages, so a change there doesn't give a page a new date.
const docsVersion = 'These docs cover version ';
const ownWords = html => {
  let title = '', description = '', main = '';
  const attr = (node, name) => node.attrs?.find(a => a.name === name)?.value ?? '';
  const words = node => {
    if (/^(script|style)$/.test(node.tagName) || (node.tagName === 'nav' && attr(node, 'class') === 'side')) return '';
    const text = node.value ?? (node.childNodes || []).map(words).join(' ');
    return attr(node, 'class') === 'status' && text.startsWith(docsVersion) ? '' : text;
  };
  const walk = node => {
    if (node.tagName === 'title' && !title) title = words(node);
    else if (node.tagName === 'meta' && attr(node, 'name') === 'description') description = attr(node, 'content');
    else if (node.tagName === 'main') main = words(node);
    else for (const child of node.childNodes || []) walk(child);
  };
  walk(parse(html));
  return [title, description, main].map(s => s.replace(/\s+/g, ' ').trim()).join('\n');
};
// A page keeps its date in the last build's sitemap until its own words change. Posts take theirs from their front matter.
if (fs.existsSync(path.join(out, 'sitemap.xml'))) {
  const sitemap = read('out/sitemap.xml');
  for (const url of pages) {
    const file = path.join(out, url, 'index.html');
    const start = sitemap.indexOf(`<loc>${SITE + url}</loc><lastmod>`);
    if (start < 0 || !fs.existsSync(file)) continue;
    const date = sitemap.slice(start).match(/<lastmod>([0-9-]+)<\/lastmod>/)?.[1];
    if (date) previous.set(url, { date, words: ownWords(fs.readFileSync(file, 'utf8')) });
  }
}

fs.rmSync(out, { recursive: true, force: true }); fs.mkdirSync(out, { recursive: true });
fs.cpSync(path.join(here, 'static'), path.join(out, 'static'), { recursive: true });
if (fs.existsSync(path.join(here, 'public'))) fs.cpSync(path.join(here, 'public'), out, { recursive: true });
const asset = (name, text) => { const f = name.replace('.', '.' + crypto.createHash('sha256').update(text).digest('hex').slice(0, 8) + '.'); fs.writeFileSync(path.join(out, 'static', f), text); return '/static/' + f; };
const css = asset('style.css', read('src/style.css') + (posts.length ? read('src/blog.css') : '')), js = asset('edit.js', read('src/edit.js') + read('src/book.js'));
fs.writeFileSync(path.join(out, 'favicon.svg'), mark);
await buildFile(here, out, mark);

const feed = '<link rel="alternate" type="application/rss+xml" title="Pagemancer blog" href="/blog/feed.xml">';
const imageTags = post => {
  const image = esc(SITE + (post?.cover || '/static/og.png'));
  const details = post?.cover ? `<meta property="og:image:alt" content="${esc(post.alt)}">` :
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">';
  return `<meta property="og:image" content="${image}">${details}<meta name="twitter:card" content="summary_large_image">` +
    (post ? `<meta name="twitter:title" content="${esc(post.title)}"><meta name="twitter:description" content="${esc(post.description)}"><meta name="twitter:image" content="${image}">${post.cover ? `<meta name="twitter:image:alt" content="${esc(post.alt)}">` : ''}` : '');
};
// Visit counting (Umami, through /stats on this domain). ?analytics_test=1 or ?me=1 sends this browser's visits to the
// Test traffic website from then on (?analytics_test=0 undoes it), as does any host that is not pagemancer.com.
// Recordings and click maps load after the counter, never with Do Not Track, Global Privacy Control or the opt-out.
const STATS = `(function(){var id="9eb34788-a805-40d7-9909-1d00167a4b33",test="fac732b9-762d-4931-9236-792ca331c753",q=new URLSearchParams(location.search),k="pagemancer.analytics_test",ls={};
try{ls=localStorage}catch(e){}
if(q.get("analytics_test")==="1"||q.get("me")==="1")try{ls.setItem(k,"1")}catch(e){}
if(q.get("analytics_test")==="0")try{ls.removeItem(k)}catch(e){}
var isTest=q.get("analytics_test")==="1"||q.get("me")==="1"||(ls.getItem&&ls.getItem(k)==="1")||!/^(www\\.)?pagemancer\\.com$/.test(location.hostname);
if(isTest)id=test;
var off=navigator.doNotTrack==="1"||navigator.globalPrivacyControl===true||(ls.getItem&&ls.getItem("umami.disabled")==="1");
if(off)return;
var s=document.createElement("script");s.defer=true;s.src="/stats/script.js";s.dataset.websiteId=id;s.dataset.doNotTrack="true";s.dataset.performance="true";s.dataset.errors="true";
s.onload=function(){var r=document.createElement("script");r.defer=true;r.src="/stats/recorder.js";r.dataset.websiteId=id;document.head.appendChild(r)};
document.head.appendChild(s)})()`;
// Umami events on every link to the setup guide and the repository. "from" is the page, plus the part of it the link sits in.
const countLinks = (html, url) => {
  let place = '';
  return html.replace(/<(section|header|footer|nav class="side")(?=[\s>])([^>]*)>|<\/(section|header|footer|nav)>|<a ([^>]*?)href="([^"]*)"/g, (tag, part, attrs, end, before, href) => {
    if (part) { place = part === 'section' ? attrs.match(/\bid="([\w-]+)/)?.[1] || attrs.match(/\bclass="([\w-]+)/)?.[1] || '' : { header: 'menu', footer: 'footer' }[part] || 'side'; return tag; }
    if (end) { if (end !== 'nav' || place === 'side') place = ''; return tag; }
    const event = /^(https:\/\/(www\.)?pagemancer\.com)?\/docs\/setup\/?([?#]|$)/.test(href) ? url !== '/docs/setup/' && 'setup-click' :
      /^https:\/\/github\.com\/crashlattice57\/pagemancer([/?#]|$)/.test(href) && 'github-click';
    return event ? `<a ${before}href="${href}" data-umami-event="${event}" data-umami-event-from="${url}${place && '#' + place}"` : tag;
  });
};
const page = ({ url, title, description, body, cls = '', ld, extra = '', post }) => countLinks(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(description)}"><link rel="canonical" href="${SITE + url}">
<meta property="og:type" content="${post ? 'article' : 'website'}"><meta property="og:site_name" content="Pagemancer"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${SITE + url}">${imageTags(post)}${url.startsWith('/blog/') ? feed : ''}
<meta name="theme-color" content="#110d3c"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="preload" href="/static/fonts/grenze-gotisch.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="${css}">
<script>${STATS}</script>
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script></head>
<body class="${cls}"><a class="skip" href="#main">Skip to the page</a>
<header class="top"><div class="wrap"><a class="logo" href="/">${mark.replace('<svg ', '<svg aria-hidden="true" ')}Pagemancer</a><nav aria-label="Main"><a href="/#how">How it works</a><a href="/#setup">Setup</a><a class="keep" href="/docs/">Docs</a>${blogLink}<a class="keep" href="${REPO}">GitHub</a></nav></div></header>
<main id="main">${body}</main>
<footer><div class="wrap foot"><p>Pagemancer is available under the MIT license.</p><nav aria-label="Footer"><a href="/docs/">Docs</a><a href="/docs/setup/">Setup</a><a href="/docs/install/">Install</a><a href="/docs/status/">What works today</a><a href="/docs/modules/">Extend it</a>${blogLink}<a href="${REPO}">GitHub</a><a href="/privacy/">Privacy</a></nav></div><p class="powered"><a href="https://mooreiq.ai/"><img src="/moore-iq-mark-light.png" alt="" width="24" height="22" loading="lazy">Powered by Moore IQ</a></p></footer>
${extra}</body></html>`, url);
const save = (url, html) => {
  const f = path.join(out, url, 'index.html');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  html = html.replaceAll('<pre>', '<pre tabindex="0">');
  fs.writeFileSync(f, html);
  const old = previous.get(url);
  lastmod.set(url, old?.words === ownWords(html) ? old.date : today);
};
const maker = { '@type': 'Organization', name: 'Pagemancer', url: SITE + '/' };

const homeText = 'Edit a website folder or ZIP in your browser and download a copy. No account needed. Developers can install the open source editor for Git publishing.';
// A part of the home page between <!--posts--> marks shows only while every post it links to exists.
const withPosts = html => html.replace(/<!--posts-->([\s\S]*?)<!--\/posts-->/g, (_, part) => [...part.matchAll(/href="(\/blog\/[^"]+)"/g)].every(m => posts.some(p => p.url === m[1])) ? part : '');
// The code section shows the sample site's real page. The heading's line follows what a visitor types in the book.
const code = read('../fixtures/static-html/site/index.html').split('\n').slice(10, 29).map((l, i) => /<h1>/.test(l) ? `<span class="lit rr-mask" id="lit">${esc(l)}</span>` : `<span${i < 5 || i > 11 ? ' class="far"' : ''}>${esc(l)}\n</span>`).join('');
save('/', page({ url: '/', cls: 'home', title: 'Pagemancer | Edit your website without touching code', description: homeText,
  body: withPosts(read('src/home.html')).replace('<!--CODE-->', () => code).replace('<!--FAQ-->', FAQ.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n')),
  extra: read('src/panel.html') + `<script type="module" src="${js}"></script>`,
  ld: { '@context': 'https://schema.org', '@graph': [{ '@type': 'WebSite', name: 'Pagemancer', url: SITE + '/' }, { '@type': 'SoftwareApplication', name: 'Pagemancer', applicationCategory: 'DeveloperApplication', operatingSystem: 'Linux, macOS, Windows', softwareVersion: version, downloadUrl: REPO + '/releases', description: homeText, url: SITE + '/', image: SITE + '/static/og.png', license: 'https://opensource.org/license/mit', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, author: maker }, { '@type': 'VideoObject', name: 'Watch a client change one word', description: 'A client asks for one word on their website, changes it on a phone with Pagemancer, and the developer’s repository gets one commit.', thumbnailUrl: SITE + '/static/video/one-word.jpg', uploadDate: '2026-12-25T12:00:00-07:00', duration: 'PT25S', contentUrl: SITE + '/static/video/one-word.mp4', inLanguage: 'en', publisher: maker }] } }));

const side = cur => `<nav class="side" aria-label="Docs"><a href="/docs/"${cur ? '' : ' aria-current="page"'}>Overview</a>${DOCS.map(([s, t]) => `<a href="/docs/${s}/"${s === cur ? ' aria-current="page"' : ''}>${t}</a>`).join('')}</nav>`;
const status = `<p class="status">${docsVersion}${version}. <a href="${REPO}">See the code on GitHub</a>.</p>`;
const slug = s => s.toLowerCase().replace(/<[^>]+>|`/g, '').replace(/&[a-z0-9#]+;/g, '').replace(/[^\w\- ]/g, '').trim().replace(/ /g, '-');
const known = new Set(DOCS.map(d => d[0]));
const renderer = {
  heading({ tokens, depth }) { const t = this.parser.parseInline(tokens); return `<h${depth} id="${slug(t)}">${t}</h${depth}>\n`; },
  table(t) { const c = (x, k) => `<${k}>${this.parser.parseInline(x.tokens)}</${k}>`; return `<div class="table" tabindex="0"><table><thead><tr>${t.header.map(x => c(x, 'th')).join('')}</tr></thead><tbody>${t.rows.map(r => `<tr>${r.map(x => c(x, 'td')).join('')}</tr>`).join('')}</tbody></table></div>`; },
};
marked.use({ renderer: {
  ...renderer,
  link({ href, tokens }) {
    const text = this.parser.parseInline(tokens), m = href.match(/^([\w-]+)\.md(#.*)?$/);
    if (m && known.has(m[1])) return `<a href="/docs/${m[1]}/${m[2] || ''}">${text}</a>`;
    if (/^(https?:|#)/.test(href)) return `<a href="${esc(href)}">${text}</a>`;
    console.log('plain text instead of a link to', href); return text;
  },
} });
for (const [s, t, d] of DOCS) save(`/docs/${s}/`, page({ url: `/docs/${s}/`, title: `${t} | Pagemancer docs`, description: d, cls: 'docs',
  body: `<div class="wrap doc-grid">${side(s)}<article class="prose">${status}${marked.parse(read(`../docs/${s}.md`))}</article></div>`,
  ld: { '@context': 'https://schema.org', '@type': 'TechArticle', headline: t, description: d, url: `${SITE}/docs/${s}/`, author: maker } }));
const docsText = 'Guides for installing, configuring and extending Pagemancer on a website built with code.';
save('/docs/', page({ url: '/docs/', title: 'Pagemancer docs | Setup, hosting and settings', description: docsText, cls: 'docs',
  body: `<div class="wrap doc-grid">${side('')}<article class="prose"><h1>Docs</h1>${status}<ul class="doc-list">${DOCS.map(([s, t, d]) => `<li><a href="/docs/${s}/">${t}</a><span>${d}</span></li>`).join('')}</ul></article></div>`,
  ld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: 'Pagemancer docs', url: SITE + '/docs/' } }));
save('/privacy/', page({ url: '/privacy/', title: 'Privacy | Pagemancer', description: 'What pagemancer.com collects when you visit, including clicks and recordings, where it is kept and how to turn it off.', cls: 'docs',
  body: `<div class="wrap prose solo">${read('src/privacy.html')}</div>`,
  ld: { '@context': 'https://schema.org', '@type': 'WebPage', name: 'Privacy', url: SITE + '/privacy/' } }));
fs.writeFileSync(path.join(out, '404.html'), page({ url: '/404.html', title: 'Page not found | Pagemancer', description: 'This page is not here.', cls: 'docs', body: `<div class="wrap prose" style="padding:90px 0 200px"><h1>This page vanished</h1><p>Try the <a href="/">home page</a> or the <a href="/docs/">docs</a>.</p></div>`, ld: {} }).replace('<link rel="canonical" href="' + SITE + '/404.html">', '<meta name="robots" content="noindex">'));

if (posts.length) {
  pages.push('/blog/', ...posts.map(p => p.url));
  const routes = new Set([...pages, '/blog/feed.xml', '/robots.txt', '/sitemap.xml']);
  buildBlog({ posts, out, page, save, renderer, routes });
  lastmod.set('/blog/', posts.map(p => p.lastmod).sort().at(-1));
  for (const post of posts) lastmod.set(post.url, post.lastmod);
}
fs.writeFileSync(path.join(out, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map(u => `<url><loc>${SITE + u}</loc><lastmod>${lastmod.get(u)}</lastmod></url>`).join('\n')}\n</urlset>\n`);
fs.writeFileSync(path.join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${SITE}/sitemap.xml\n`);
// The guide for AI assistants (llmstxt.org). The lists use each page's own title and description, so new docs and posts join by themselves.
const lines = list => list.map(([url, title, text]) => `- [${title}](${SITE + url}): ${text}`).join('\n');
const fill = {
  version, repo: REPO,
  docs: lines([['/docs/', 'Docs overview', docsText], ...DOCS.map(([s, t, d]) => [`/docs/${s}/`, t, d])]),
  blog: posts.length ? `## Blog\n\n${lines(posts.map(p => [p.url, p.title, p.description]))}\n\n` : '',
};
fs.writeFileSync(path.join(out, 'llms.txt'), read('src/llms.txt').replace(/\{\{(\w+)\}\}/g, (_, key) => fill[key]));
console.log('built', pages.length, 'pages');
