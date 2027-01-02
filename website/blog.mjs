import fs from 'node:fs';
import path from 'node:path';
import { Marked } from 'marked';
import { parseFragment } from 'parse5';

export const SITE = 'https://pagemancer.com';
export const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const xml = s => esc(s).replace(/>/g, '&gt;');
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' });
const time = date => `<time datetime="${date}">${dateFormat.format(new Date(date))}</time>`;

// Our version number goes stale in a post. docs/status.md has the current one.
// Another tool's number is fine, with its name right before it: Next.js 16.5.1, Hugo v0.140.
function pagemancerVersion(source) {
  const named = source.match(/\bpagemancer(?:['’]s)?[\s*_`[(@-]*(?:version\s+|v)?\d+\.(?:\d+|x\b)(?:\.(?:\d+|x\b))?/i);
  if (named) return named[0];
  for (const match of source.matchAll(/(?:([\w.]+)[ \t]+)?\b((?:version\s+|v)[*_`[(]*0\.(?:\d+|x\b)(?:\.(?:\d+|x\b))?)/gi)) {
    const [, before = '', number] = match;
    const tool = /^[A-Z]/.test(before) && !before.endsWith('.') && !/^(Since|In|From|Until|Before|After|With|As|On|Our|The|This|Use|Version)$/.test(before);
    if (!tool) return number;
  }
}

// One scalar per line. A colon in a title or URL is part of the value.
function readPost(dir, file) {
  const source = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
  const header = source.match(/^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/);
  if (!header) throw new Error(`${file}: start with title, description and date between --- lines`);
  const stale = pagemancerVersion(source);
  if (stale) throw new Error(`${file}: names a Pagemancer version, "${stale.replace(/\s+/g, ' ')}". Leave the number out, it goes stale`);
  const fields = Object.create(null);
  for (const line of header[1].split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue;
    const field = line.match(/^([\w-]+):\s*(.*)$/);
    if (!field) throw new Error(`${file}: invalid front matter line "${line}"`);
    const [, key, raw] = field;
    if (key in fields) throw new Error(`${file}: duplicate ${key}`);
    const value = raw.trim();
    if (value.startsWith('"')) {
      try { fields[key] = JSON.parse(value).trim(); }
      catch { throw new Error(`${file}: invalid quotes in ${key}`); }
    } else {
      fields[key] = /^'.*'$/.test(value) ? value.slice(1, -1).replaceAll("''", "'").trim() : value;
    }
  }
  for (const key of ['title', 'description', 'date']) {
    if (!fields[key]) throw new Error(`${file}: missing ${key}`);
  }
  for (const key of ['date', 'updated']) {
    const value = fields[key];
    if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || isNaN(Date.parse(value)) ||
        !new Date(value).toISOString().startsWith(value))) throw new Error(`${file}: invalid ${key}, use YYYY-MM-DD`);
  }
  const { title, description, date, updated, cover, cover_alt = '' } = fields;
  if (updated && updated < date) throw new Error(`${file}: updated is earlier than date`);
  const slug = (fields.slug ?? file.slice(0, -3)).toLowerCase();
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new Error(`${file}: invalid slug "${slug}"`);
  return { file, url: `/blog/${slug}/`, title, description, date, updated, lastmod: updated || date,
    cover, alt: cover_alt, fitTables: fields.fit_tables === 'true', markdown: source.slice(header[0].length) };
}

export function readPosts(dir) {
  const posts = fs.readdirSync(dir).filter(f => /\.md$/i.test(f)).map(f => readPost(dir, f));
  for (const key of ['url', 'title', 'description']) {
    const seen = new Map();
    for (const post of posts) {
      if (seen.has(post[key])) throw new Error(`${post.file}: duplicate ${key === 'url' ? 'slug' : key} with ${seen.get(post[key])}`);
      seen.set(post[key], post.file);
    }
  }
  return posts.sort((a, b) => b.date.localeCompare(a.date) || a.url.localeCompare(b.url));
}

// Check the rendered URLs so reference links, images and links in tables work too.
function checkLinks(node, post, out, routes) {
  for (const { name, value } of node.attrs || []) {
    if (name !== 'href' && name !== 'src') continue;
    let url;
    try { url = new URL(value, SITE + post.url); }
    catch { throw new Error(`${post.file}: invalid link ${value}`); }
    if (!['https:', 'http:', 'mailto:', 'tel:'].includes(url.protocol)) throw new Error(`${post.file}: unsupported link ${value}`);
    if (!['pagemancer.com', 'www.pagemancer.com'].includes(url.hostname)) continue;
    let target;
    try { target = decodeURIComponent(url.pathname); }
    catch { throw new Error(`${post.file}: invalid link ${value}`); }
    if (routes.has(target) || routes.has(target + '/') || routes.has(target.replace(/\/index\.html$/, '/'))) continue;
    if (target.split('/').includes('..') || !fs.statSync(path.join(out, target), { throwIfNoEntry: false })?.isFile()) {
      throw new Error(`${post.file}: broken internal link ${value}`);
    }
  }
  for (const child of node.childNodes || []) checkLinks(child, post, out, routes);
}

const text = node => node.value ?? (node.tagName === 'br' ? ' ' : node.childNodes.map(text).join(''));
const plain = node => text(node).replace(/\s+/g, ' ').trim();
function questions(nodes, file) {
  const faq = [];
  let active = false, question, hasFAQ = false;
  for (const node of nodes) {
    if (node.tagName === 'h2') {
      active = /^(faqs?|frequently asked questions)$/i.test(plain(node));
      hasFAQ ||= active;
      question = null;
    } else if (active && node.tagName === 'h3') {
      question = { '@type': 'Question', name: plain(node), acceptedAnswer: { '@type': 'Answer', text: '' } };
      faq.push(question);
    } else if (question && plain(node)) {
      question.acceptedAnswer.text = (question.acceptedAnswer.text + ' ' + plain(node)).trim();
    }
  }
  if (hasFAQ && !faq.length) throw new Error(`${file}: use ### for each FAQ question`);
  if (faq.some(q => !q.name || !q.acceptedAnswer.text)) throw new Error(`${file}: each FAQ needs a question and an answer`);
  return faq;
}

const picture = post => post.cover ? `<img src="${esc(post.cover)}" alt="${esc(post.alt)}">` : '';
// Google shows about 60 characters of a title, so the name goes at the end only when it fits.
const brand = ' | Pagemancer';
const pageTitle = title => title.length + brand.length > 60 ? title : title + brand;
const title = 'Pagemancer blog';
const description = 'Guides and CMS comparisons for developers who want clients to edit their own websites.';

export function buildBlog({ posts, out, page, save, renderer, routes }) {
  const markdown = new Marked({ renderer: {
    ...renderer,
    heading(token) { return renderer.heading.call(this, { ...token, depth: Math.max(2, token.depth) }); },
    html(token) { return xml(token.text); },
  } });
  const publisher = { '@type': 'Organization', name: 'Pagemancer', url: SITE + '/' };
  const index = posts.map(p => `<article><a href="${p.url}">${picture(p)}<h2>${esc(p.title)}</h2></a>
    ${time(p.date)}<p>${esc(p.description)}</p></article>`).join('\n');
  save('/blog/', page({ url: '/blog/', title, description, cls: 'docs blog',
    body: `<div class="wrap prose"><h1>Blog</h1><p>${description} <a href="/blog/feed.xml">RSS feed</a></p><div class="posts">${index}</div></div>`,
    ld: { '@context': 'https://schema.org', '@type': 'CollectionPage', name: title, url: SITE + '/blog/' } }));

  for (const post of posts) {
    const { url, title, description, date, updated, lastmod, cover, file } = post;
    if (cover && (!/^\/(?!\/)/.test(cover) || cover.split('/').includes('..') ||
        !fs.statSync(path.join(out, cover), { throwIfNoEntry: false })?.isFile())) {
      throw new Error(`${file}: missing cover file ${cover} (use a path starting with /)`);
    }
    const html = markdown.parse(post.markdown);
    const fragment = parseFragment(html);
    checkLinks(fragment, post, out, routes);
    const faq = questions(fragment.childNodes, file);
    const graph = [{ '@type': 'Article', headline: title, description, datePublished: date, dateModified: lastmod,
      mainEntityOfPage: SITE + url, image: SITE + (cover || '/static/og.png'), publisher, author: publisher }];
    if (faq.length) graph.push({ '@type': 'FAQPage', mainEntity: faq });
    const distance = p => Math.abs(Date.parse(p.date) - Date.parse(date));
    const related = posts.filter(p => p !== post).sort((a, b) => distance(a) - distance(b)).slice(0, 3);
    const links = related.map(p => `<li><a href="${p.url}">${esc(p.title)}</a></li>`).join('');
    save(url, page({ url, title: pageTitle(title), description, cls: 'docs blog' + (post.fitTables ? ' fit' : ''), post,
      body: `<article class="wrap prose"><a href="/blog/">All posts</a><h1>${esc(title)}</h1>
        <p class="dates"><span>Published ${time(date)}</span>${updated ? `<span>Updated ${time(updated)}</span>` : ''}</p>
        ${picture(post)}${html}${links ? `<nav aria-label="More posts"><h2>More posts</h2><ul>${links}</ul></nav>` : ''}</article>`,
      ld: { '@context': 'https://schema.org', '@graph': graph } }));
  }
  const items = posts.map(p => `<item><title>${xml(p.title)}</title><link>${SITE + p.url}</link><guid>${SITE + p.url}</guid>
<description>${xml(p.description)}</description><pubDate>${new Date(p.date).toUTCString()}</pubDate></item>`).join('\n');
  fs.writeFileSync(path.join(out, 'blog/feed.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${title}</title><link>${SITE}/blog/</link>
<description>${description}</description>${items}</channel></rss>\n`);
}
