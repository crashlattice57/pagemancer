/** What the admin needs to know about a page without opening it in the editor. */
import { SourceDoc, decodeText, type SNode } from '../engine/source.ts';

export interface PageMeta {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonical: string;
  noindex: boolean;
  /** Where the page sends visitors at once, when it is only a signpost to a new address. */
  forward: string;
  h1: string;
  words: number;
  images: { src: string; alt: string | null }[];
  links: string[];
  /** Markup the browser had to repair. Those spots cannot be edited visually. */
  warnings: number;
}

export function pageMeta(html: string): PageMeta {
  const doc = new SourceDoc(html);
  const meta = (name: string): string => {
    const n = doc.find(
      (e) => e.tag === 'meta' && (lower(doc.attr(e, 'name')) === name || lower(doc.attr(e, 'property')) === name),
    );
    return n ? (doc.attr(n, 'content') || '').trim() : '';
  };
  const titleEl = doc.find((e) => e.tag === 'title');
  const h1 = doc.find((e) => e.tag === 'h1' && !e.inHead);
  const canonical = doc.find((e) => e.tag === 'link' && lower(doc.attr(e, 'rel')) === 'canonical');
  const body = doc.find((e) => e.tag === 'body');
  const images: PageMeta['images'] = [];
  const links: string[] = [];
  for (const e of doc.elements()) {
    if (e.inHead) continue;
    if (e.tag === 'img') {
      const src = doc.attr(e, 'src');
      if (src) images.push({ src, alt: doc.attr(e, 'alt') });
    } else if (e.tag === 'a') {
      const href = doc.attr(e, 'href');
      if (href) links.push(href);
    } else if (e.tag === 'source') {
      const src = doc.attr(e, 'src') || (doc.attr(e, 'srcset') || '').split(/[\s,]+/)[0];
      if (src) images.push({ src, alt: '' });
    }
    const style = doc.attr(e, 'style');
    if (style && style.includes('url(')) {
      const m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/.exec(style);
      if (m) images.push({ src: m[1], alt: '' });
    }
  }
  return {
    title: titleEl ? textOf(doc, titleEl) : '',
    description: meta('description'),
    ogTitle: meta('og:title'),
    ogDescription: meta('og:description'),
    ogImage: meta('og:image'),
    canonical: canonical ? doc.attr(canonical, 'href') || '' : '',
    noindex: /noindex/i.test(meta('robots')),
    forward: (() => {
      const r = doc.find((e) => e.tag === 'meta' && lower(doc.attr(e, 'http-equiv')) === 'refresh');
      const m = r ? /^\s*\d+\s*;\s*url\s*=\s*['"]?([^'"]+)/i.exec(doc.attr(r, 'content') || '') : null;
      return m ? m[1].trim() : '';
    })(),
    h1: h1 ? textOf(doc, h1) : '',
    words: body ? countWords(visibleText(doc, body)) : 0,
    images,
    links,
    warnings: doc.warnings.length,
  };
}

function lower(s: string | null): string {
  return (s || '').toLowerCase();
}

export function textOf(doc: SourceDoc, n: SNode): string {
  return visibleText(doc, n).replace(/\s+/g, ' ').trim();
}

function visibleText(doc: SourceDoc, n: SNode): string {
  let out = '';
  for (const c of n.children) {
    if (c.kind === 'text') out += decodeText(doc.text.slice(c.start, c.end));
    else if (c.kind === 'el' && !['script', 'style', 'noscript', 'template', 'svg'].includes(c.tag)) out += ' ' + visibleText(doc, c);
  }
  return out;
}

function countWords(s: string): number {
  const m = s.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

/**
 * How much markup in a page can run code or pull in outside content. People with the editor
 * role may never raise this number, which keeps a stolen editor password from adding scripts.
 */
export function riskScore(html: string): number {
  const doc = new SourceDoc(html);
  let n = 0;
  for (const e of doc.elements()) {
    if (['script', 'iframe', 'object', 'embed', 'base', 'form'].includes(e.tag)) n++;
    if (e.tag === 'meta' && lower(doc.attr(e, 'http-equiv')) === 'refresh') n++;
    if (e.tag === 'link' && /stylesheet|import|preload|modulepreload/i.test(doc.attr(e, 'rel') || '')) n++;
    for (const [name, a] of e.attrs) {
      if (name.startsWith('on')) n++;
      else if (['href', 'src', 'action', 'formaction', 'xlink:href', 'data', 'srcdoc'].includes(name)) {
        if (name === 'srcdoc' || /^\s*(javascript|vbscript|data:text\/html)/i.test(a.value.replace(/[\u0000- ]/g, ''))) n++;
      }
    }
  }
  // Style blocks can load outside files too.
  n += (html.match(/<style[\s>]/gi) || []).length;
  return n;
}

/** Reject SVG files that carry scripts. */
export function svgProblem(text: string): string | null {
  if (/<script[\s>]/i.test(text)) return 'This SVG contains a script.';
  if (/\son\w+\s*=/i.test(text)) return 'This SVG contains event handlers.';
  if (/(href|src)\s*=\s*["']?\s*javascript:/i.test(text)) return 'This SVG contains a script link.';
  if (/<foreignObject[\s>]/i.test(text)) return 'This SVG embeds outside content.';
  return null;
}
