/**
 * Typing into a piece of text on the page, then turning what is on screen back into source.
 * Anything the person did not touch is written back exactly as it was in the file.
 */
import { ID_ATTR, INLINE_ATOMIC, SourceDoc, decodeText, escapeAttr, escapeText, type SNode } from '../../engine/source.ts';

export interface EditSession {
  doc: SourceDoc;
  node: SNode;
  el: HTMLElement;
  map: WeakMap<Node, SNode>;
  /** Inner source when the session started. */
  before: string;
}

/** Tags a person can create by formatting. Everything else the browser invents is unwrapped. */
const NEW_TAGS: Record<string, string> = { b: 'strong', strong: 'strong', i: 'em', em: 'em', u: 'u', a: 'a', s: 's', sub: 'sub', sup: 'sup', mark: 'mark', code: 'code' };

export function beginEdit(doc: SourceDoc, node: SNode, el: HTMLElement): EditSession {
  const pristine = doc.annotatedInner(node);
  el.innerHTML = pristine;
  const map = new WeakMap<Node, SNode>();
  pair(doc, el, node, map);
  el.querySelectorAll(`[${ID_ATTR}]`).forEach((c) => {
    const sn = doc.get(Number(c.getAttribute(ID_ATTR)));
    if (sn && INLINE_ATOMIC.has(sn.tag)) c.setAttribute('contenteditable', 'false');
  });
  return { doc, node, el, map, before: doc.inner(node) };
}

/** Match each node on screen to the piece of source it came from. */
function pair(doc: SourceDoc, dom: Node, sn: SNode, map: WeakMap<Node, SNode>): void {
  const kids = Array.from(dom.childNodes);
  if (kids.length !== sn.children.length) return;
  for (let i = 0; i < kids.length; i++) {
    const d = kids[i];
    const s = sn.children[i];
    if (d.nodeType === 3 && s.kind === 'text') {
      if (decodeText(doc.text.slice(s.start, s.end)) === (d as Text).data) map.set(d, s);
    } else if (d.nodeType === 8 && s.kind === 'comment') {
      map.set(d, s);
    } else if (d.nodeType === 1 && s.kind === 'el' && (d as Element).tagName.toLowerCase() === s.tag) {
      map.set(d, s);
      if (!INLINE_ATOMIC.has(s.tag)) pair(doc, d, s, map);
    }
  }
}

/** The element's contents as source. Equal to `before` when nothing changed. */
export function serialize(s: EditSession): string {
  const out = children(s, s.el, true);
  return out;
}

function children(s: EditSession, parent: Node, isRoot: boolean): string {
  const kids = Array.from(parent.childNodes);
  // Browsers leave a stray <br> at the end of an edited block. It is not content.
  if (isRoot) {
    const last = kids[kids.length - 1];
    if (last && last.nodeType === 1 && (last as Element).tagName === 'BR' && !s.map.get(last)) kids.pop();
  }
  let out = '';
  for (const c of kids) {
    if (c.nodeType === 3) out += text(s, c as Text);
    else if (c.nodeType === 8) {
      const sn = s.map.get(c);
      out += sn ? s.doc.text.slice(sn.start, sn.end) : `<!--${(c as Comment).data}-->`;
    } else if (c.nodeType === 1) out += element(s, c as Element, out);
  }
  return out;
}

function text(s: EditSession, t: Text): string {
  const sn = s.map.get(t);
  if (sn && sn.kind === 'text') {
    const raw = s.doc.text.slice(sn.start, sn.end);
    const orig = decodeText(raw);
    if (orig === t.data) return raw;
    return patchText(raw, orig, t.data);
  }
  return escapeText(typed(t.data));
}

/** What a person typed: the browser swaps some spaces for non-breaking ones, which nobody asked for. */
function typed(v: string): string {
  return v.replace(/ /g, ' ');
}

/**
 * Write a changed run of text back while keeping the untouched start and end exactly as they
 * were in the file (entities, line breaks, indentation).
 */
export function patchText(raw: string, orig: string, next: string): string {
  const units = raw.match(/&(?:#\d+|#x[0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);?|\r\n|[\s\S]/gu) || [];
  const dec = units.map((u) => (u.length > 1 && u[0] === '&' ? decodeText(u) : u === '\r\n' ? '\n' : u));
  if (dec.join('') !== orig) return escapeText(typed(next));
  let p = 0;
  const max = Math.min(orig.length, next.length);
  while (p < max && orig[p] === next[p]) p++;
  let q = 0;
  while (q < max - p && orig[orig.length - 1 - q] === next[next.length - 1 - q]) q++;
  // Snap both cuts to unit edges.
  let pChars = 0;
  let pRaw = 0;
  let i = 0;
  while (i < units.length && pChars + dec[i].length <= p) {
    pChars += dec[i].length;
    pRaw += units[i].length;
    i++;
  }
  let qChars = 0;
  let qRaw = 0;
  let j = units.length - 1;
  while (j >= i && qChars + dec[j].length <= q) {
    qChars += dec[j].length;
    qRaw += units[j].length;
    j--;
  }
  const middle = next.slice(pChars, next.length - qChars);
  return raw.slice(0, pRaw) + escapeText(typed(middle)) + raw.slice(raw.length - qRaw);
}

function element(s: EditSession, e: Element, soFar: string): string {
  if (e.hasAttribute('data-sa-ui')) return '';
  const tag = e.tagName.toLowerCase();
  const sn = s.map.get(e);
  if (sn && sn.kind === 'el') {
    if (INLINE_ATOMIC.has(sn.tag) || sn.innerStart < 0) return s.doc.text.slice(sn.start, sn.end);
    const inner = children(s, e, false);
    const hadContent = /\S/.test(s.doc.text.slice(sn.innerStart, sn.innerEnd));
    // A formatting tag the person emptied goes away. One that was always empty (an icon) stays.
    if (hadContent && !/\S/.test(inner.replace(/<br\s*\/?>/gi, '')) && !inner.includes('<')) return inner;
    const endTag = sn.hasEndTag ? s.doc.text.slice(sn.innerEnd, sn.end) : '';
    return s.doc.text.slice(sn.start, sn.startTagEnd) + inner + endTag;
  }
  if (tag === 'br') return '<br>';
  const mapped = NEW_TAGS[tag];
  const inner = children(s, e, false);
  if (mapped) {
    if (!inner) return '';
    if (mapped === 'a') {
      const href = e.getAttribute('href') || '';
      if (!href) return inner;
      const target = e.getAttribute('target');
      return `<a href="${escapeAttr(href)}"${target === '_blank' ? ' target="_blank" rel="noopener"' : ''}>${inner}</a>`;
    }
    // Carry over a class copied from an element in the same block (the browser splits tags when formatting).
    const idAttr = e.getAttribute(ID_ATTR);
    const from = idAttr ? s.doc.get(Number(idAttr)) : undefined;
    if (from && from.kind === 'el' && from.tag === tag) return s.doc.text.slice(from.start, from.startTagEnd) + inner + `</${tag}>`;
    return `<${mapped}>${inner}</${mapped}>`;
  }
  // A wrapper the browser made (div, span, font, p): keep what is inside. Blocks become line breaks.
  if ((tag === 'div' || tag === 'p') && soFar && !/<br>$/.test(soFar)) return `<br>${inner}`;
  return inner;
}

/** Put the caret where the person clicked. */
export function caretAt(doc: Document, x: number, y: number): void {
  const anyDoc = doc as any;
  let range: Range | null = null;
  if (anyDoc.caretPositionFromPoint) {
    const pos = anyDoc.caretPositionFromPoint(x, y);
    if (pos) {
      range = doc.createRange();
      range.setStart(pos.offsetNode, pos.offset);
    }
  } else if (anyDoc.caretRangeFromPoint) {
    range = anyDoc.caretRangeFromPoint(x, y);
  }
  if (!range) return;
  range.collapse(true);
  const sel = doc.getSelection();
  if (sel) {
    sel.removeAllRanges();
    sel.addRange(range);
  }
}

/** Insert plain text at the caret (used for paste, so no outside formatting comes along). */
export function insertPlain(doc: Document, value: string): void {
  const sel = doc.getSelection();
  if (!sel || !sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();
  const lines = value.replace(/\r\n?/g, '\n').split('\n');
  const frag = doc.createDocumentFragment();
  lines.forEach((line, i) => {
    if (i) frag.appendChild(doc.createElement('br'));
    if (line) frag.appendChild(doc.createTextNode(line));
  });
  const last = frag.lastChild;
  range.insertNode(frag);
  if (last) {
    range.setStartAfter(last);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }
}
