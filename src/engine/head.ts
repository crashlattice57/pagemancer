/** Reads and writes the parts of <head> that people care about: title, description, sharing image. */
import { SourceDoc, decodeText, escapeAttr, escapeText, type SNode } from './source.ts';

export interface HeadFields {
  title: string;
  description: string;
  ogTitle: string;
  ogDescription: string;
  ogImage: string;
  canonical: string;
  noindex: boolean;
}

const META: Record<string, { attr: 'name' | 'property'; key: string }> = {
  description: { attr: 'name', key: 'description' },
  ogTitle: { attr: 'property', key: 'og:title' },
  ogDescription: { attr: 'property', key: 'og:description' },
  ogImage: { attr: 'property', key: 'og:image' },
};

function findMeta(doc: SourceDoc, key: string): SNode | undefined {
  return doc.find((e) => e.tag === 'meta' && e.inHead && ((doc.attr(e, 'name') || '').toLowerCase() === key || (doc.attr(e, 'property') || '').toLowerCase() === key));
}

export function readHead(doc: SourceDoc): HeadFields {
  const title = doc.find((e) => e.tag === 'title' && e.inHead);
  const canonical = doc.find((e) => e.tag === 'link' && (doc.attr(e, 'rel') || '').toLowerCase() === 'canonical');
  const val = (k: string) => {
    const n = findMeta(doc, k);
    return n ? doc.attr(n, 'content') || '' : '';
  };
  return {
    title: title ? decodeText(doc.inner(title)).replace(/\s+/g, ' ').trim() : '',
    description: val('description'),
    ogTitle: val('og:title'),
    ogDescription: val('og:description'),
    ogImage: val('og:image'),
    canonical: canonical ? doc.attr(canonical, 'href') || '' : '',
    noindex: /noindex/i.test(val('robots')),
  };
}

/** Add a line inside <head> without disturbing ids in <body>. */
function addToHead(doc: SourceDoc, html: string): void {
  const head = doc.find((e) => e.tag === 'head');
  if (!head) throw new Error('This page has no <head>, so its settings cannot be changed here.');
  const inner = doc.inner(head);
  // Put it after the last <meta> or <title>, matching that line's indentation.
  const kids = head.children.filter((c) => c.kind === 'el' && (c.tag === 'meta' || c.tag === 'title'));
  const after = kids[kids.length - 1];
  let at = after ? after.end - head.innerStart : 0;
  let indent = '';
  if (after) {
    const lineStart = inner.lastIndexOf('\n', after.start - head.innerStart - 1) + 1;
    indent = /^[ \t]*/.exec(inner.slice(lineStart))![0];
  } else {
    const m = /^\n?([ \t]*)/.exec(inner);
    indent = m ? m[1] : '';
    at = 0;
  }
  const piece = after ? `\n${indent}${html}` : `\n${indent}${html}`;
  doc.setInner(head.id, inner.slice(0, at) + piece + inner.slice(at));
}

export function writeHead(doc: SourceDoc, patch: Partial<HeadFields>): void {
  if (patch.title !== undefined) {
    const t = doc.find((e) => e.tag === 'title' && e.inHead);
    if (t) doc.setInner(t.id, escapeText(patch.title));
    else addToHead(doc, `<title>${escapeText(patch.title)}</title>`);
  }
  for (const field of ['description', 'ogTitle', 'ogDescription', 'ogImage'] as const) {
    const v = patch[field];
    if (v === undefined) continue;
    const { attr, key } = META[field];
    const n = findMeta(doc, key);
    if (n) {
      if (v === '' && field !== 'description') {
        // An empty sharing field falls back to the page's own title and description.
        removeHeadNode(doc, n);
      } else doc.setAttr(n.id, 'content', v);
    } else if (v !== '') addToHead(doc, `<meta ${attr}="${key}" content="${escapeAttr(v)}">`);
  }
  if (patch.noindex !== undefined) {
    const n = findMeta(doc, 'robots');
    if (patch.noindex) {
      if (n) {
        const cur = doc.attr(n, 'content') || '';
        if (!/noindex/i.test(cur)) doc.setAttr(n.id, 'content', cur ? `noindex, ${cur.replace(/\bindex\b,?\s*/i, '')}`.replace(/,\s*$/, '') : 'noindex');
      } else addToHead(doc, '<meta name="robots" content="noindex">');
    } else if (n) {
      const rest = (doc.attr(n, 'content') || '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s && !/^noindex$/i.test(s));
      if (rest.length) doc.setAttr(n.id, 'content', rest.join(', '));
      else removeHeadNode(doc, n);
    }
  }
}

function removeHeadNode(doc: SourceDoc, n: SNode): void {
  const head = doc.find((e) => e.tag === 'head')!;
  const inner = doc.inner(head);
  let a = n.start - head.innerStart;
  let b = n.end - head.innerStart;
  // Take the node's whole line when it has the line to itself.
  const lineStart = inner.lastIndexOf('\n', a - 1) + 1;
  if (/^[ \t]*$/.test(inner.slice(lineStart, a))) {
    const nl = inner.indexOf('\n', b);
    if (nl >= 0 && /^[ \t\r]*$/.test(inner.slice(b, nl))) {
      a = lineStart;
      b = nl + 1;
    }
  }
  doc.setInner(head.id, inner.slice(0, a) + inner.slice(b));
}
