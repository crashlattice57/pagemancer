/**
 * SourceDoc: an HTML file held as its exact source text plus a tree of nodes that
 * know where they sit in that text. Every edit is a small splice into the text, so
 * nothing outside the edited range ever changes (no reformatting, no re-serializing).
 *
 * The same class runs in the browser (the visual editor) and in Node (the checker
 * and the tests).
 */
import { parse, parseFragment, defaultTreeAdapter, html as h5 } from 'parse5';

export type NodeKind = 'el' | 'text' | 'comment';

export interface AttrLoc {
  start: number;
  end: number;
  value: string;
}

export interface SNode {
  id: number;
  kind: NodeKind;
  tag: string; // lowercase tag for elements, '#text' or '#comment' otherwise
  start: number;
  end: number;
  /** End of the start tag. Elements only. */
  startTagEnd: number;
  /** Inner range. Equal to startTagEnd..(end tag start or end). -1 for void elements. */
  innerStart: number;
  innerEnd: number;
  hasEndTag: boolean;
  attrs: Map<string, AttrLoc>;
  parent: SNode | null;
  children: SNode[];
  /** False when the parser had to repair markup around this node, so offsets cannot be trusted. */
  safe: boolean;
  /** True for anything inside <head>. */
  inHead: boolean;
  /** Element sits in the SVG or MathML namespace. */
  foreign: boolean;
}

export const ID_ATTR = 'data-sa-id';

const VOID = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

/** Inline tags that may sit inside an editable run of text. */
export const INLINE_TEXT = new Set([
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'span', 'small', 'sup', 'sub', 'mark', 'code', 'abbr', 'cite', 'q',
  'time', 'br', 'wbr', 'del', 'ins', 'kbd', 'var', 'samp', 'bdi', 'bdo', 'label', 'font',
]);

/** Inline things that are kept exactly as written and never typed into. */
export const INLINE_ATOMIC = new Set(['svg', 'img', 'picture', 'i-icon', 'iconify-icon', 'math']);

const TEXT_CONTAINERS = new Set([
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'dt', 'dd', 'blockquote', 'figcaption', 'button', 'summary',
  'caption', 'legend', 'address', 'pre',
]);

const NEVER_TEXT = new Set([
  'html', 'body', 'select', 'option', 'table', 'tr', 'tbody', 'thead', 'tfoot', 'ul', 'ol', 'dl', 'video', 'audio', 'canvas',
  'form', 'input', 'main', 'section', 'header', 'footer', 'nav', 'head', 'picture', 'map', 'object', 'colgroup',
]);

const RAW_TEXT = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'iframe', 'xmp']);

export interface Splice {
  start: number;
  end: number;
  text: string;
}

export class SourceDoc {
  text = '';
  root: SNode[] = [];
  private byId = new Map<number, SNode>();
  private nextId = 1;
  /** Where the element added or moved by the last structural edit now starts. */
  lastStart = -1;
  /** Problems found while reading the file. Empty for a clean document. */
  warnings: string[] = [];

  constructor(text: string) {
    this.load(text);
  }

  /** Read (or re-read) the whole document. Every node gets a new id. */
  load(text: string): void {
    this.text = text;
    this.byId.clear();
    this.warnings = [];
    // A byte order mark at the start of a file is not markup. It stays in the text and the page is read from just after it.
    const skip = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    const doc = parse(skip ? text.slice(skip) : text, { sourceCodeLocationInfo: true });
    this.root = this.build(doc.childNodes as any[], null, skip, text.length, skip, false);
  }

  get(id: number): SNode | undefined {
    return this.byId.get(id);
  }

  all(): SNode[] {
    return [...this.byId.values()];
  }

  /** The element that starts at an offset (used to find an element again after a structural edit). */
  elementAt(start: number): SNode | undefined {
    for (const n of this.byId.values()) if (n.kind === 'el' && n.start === start) return n;
    return undefined;
  }

  elements(): SNode[] {
    return this.all().filter((n) => n.kind === 'el');
  }

  slice(n: SNode): string {
    return this.text.slice(n.start, n.end);
  }

  inner(n: SNode): string {
    return n.innerStart < 0 ? '' : this.text.slice(n.innerStart, n.innerEnd);
  }

  startTag(n: SNode): string {
    return this.text.slice(n.start, n.startTagEnd);
  }

  attr(n: SNode, name: string): string | null {
    const a = n.attrs.get(name);
    return a ? a.value : null;
  }

  /** First element matching a test, in document order. */
  find(test: (n: SNode) => boolean, within?: SNode): SNode | undefined {
    const walk = (list: SNode[]): SNode | undefined => {
      for (const n of list) {
        if (n.kind === 'el' && test(n)) return n;
        const hit = walk(n.children);
        if (hit) return hit;
      }
      return undefined;
    };
    return walk(within ? within.children : this.root);
  }

  findAll(test: (n: SNode) => boolean, within?: SNode): SNode[] {
    const out: SNode[] = [];
    const walk = (list: SNode[]) => {
      for (const n of list) {
        if (n.kind === 'el' && test(n)) out.push(n);
        walk(n.children);
      }
    };
    walk(within ? within.children : this.root);
    return out;
  }

  // ---------------------------------------------------------------- building

  private build(
    nodes: any[],
    parent: SNode | null,
    lo: number,
    hi: number,
    offset: number,
    inHead: boolean,
  ): SNode[] {
    const out: SNode[] = [];
    const text0 = this.text;
    let cursor = lo;
    for (const raw of nodes) {
      const name: string = raw.nodeName;
      const loc = raw.sourceCodeLocation;
      if (name === '#documentType') continue;
      if (!loc) {
        // Implied element (html, head, body, tbody written without a tag): keep its children.
        if (raw.childNodes) {
          const kids = this.build(raw.childNodes, parent, cursor, hi, offset, inHead || name === 'head');
          for (const k of kids) {
            out.push(k);
            cursor = Math.max(cursor, k.end);
          }
        }
        continue;
      }
      const start = loc.startOffset + offset;
      const end = loc.endOffset + offset;
      const node: SNode = {
        id: this.nextId++,
        kind: name === '#text' ? 'text' : name === '#comment' ? 'comment' : 'el',
        tag: name.toLowerCase(),
        start,
        end,
        startTagEnd: -1,
        innerStart: -1,
        innerEnd: -1,
        hasEndTag: false,
        attrs: new Map(),
        parent,
        children: [],
        safe: true,
        inHead: inHead,
        foreign: false,
      };
      if (node.kind === 'text' && start >= cursor && start <= hi && end > hi) {
        // Text that runs past its parent's closing tag (blank lines after </body>): keep the part inside.
        node.end = hi;
        if (node.end === node.start) continue;
      }
      const misplaced = node.start < cursor || node.end > hi || node.end < node.start;
      if (misplaced && node.kind === 'text' && !/\S/.test(text0.slice(Math.max(0, start), Math.max(0, end)))) {
        // Blank space after </body> or </html>: the browser files it under <body>. Nothing to edit, so skip it.
        continue;
      }
      if (misplaced) {
        // The parser moved this node (misnested or foster-parented markup).
        node.safe = false;
        this.warnings.push(`<${node.tag}> near offset ${start} is not where the markup says it is`);
      }
      if (node.kind === 'el') {
        node.foreign = raw.namespaceURI !== h5.NS.HTML;
        const st = loc.startTag;
        if (!st) {
          node.safe = false;
        } else {
          node.startTagEnd = st.endOffset + offset;
          if (loc.attrs) {
            for (const a of raw.attrs as { name: string; value: string; prefix?: string }[]) {
              const key = a.prefix ? `${a.prefix}:${a.name}` : a.name;
              const al = loc.attrs[key] || loc.attrs[key.toLowerCase()];
              if (al) node.attrs.set(key.toLowerCase(), { start: al.startOffset + offset, end: al.endOffset + offset, value: a.value });
            }
          }
          const isVoid = VOID.has(node.tag) && !node.foreign;
          const selfClosed = this.text[node.startTagEnd - 2] === '/' && node.startTagEnd === end && node.foreign;
          if (!isVoid && !selfClosed) {
            node.innerStart = node.startTagEnd;
            node.hasEndTag = !!loc.endTag;
            node.innerEnd = loc.endTag ? loc.endTag.startOffset + offset : end;
            if (node.innerEnd < node.innerStart) {
              node.safe = false;
              node.innerEnd = node.innerStart;
            }
          }
        }
        const kidsRaw = node.tag === 'template' && raw.content ? raw.content.childNodes : raw.childNodes;
        if (kidsRaw && node.innerStart >= 0) {
          node.children = this.build(kidsRaw, node, node.innerStart, node.innerEnd, offset, inHead || node.tag === 'head');
          if (node.children.some((c) => !c.safe)) {
            // A child was moved by the parser, so this element's inner range is not reliable either.
            node.safe = node.safe && node.children.every((c) => c.start >= node.innerStart && c.end <= node.innerEnd);
          }
        }
      }
      this.byId.set(node.id, node);
      out.push(node);
      cursor = Math.max(cursor, node.safe ? node.end : cursor);
    }
    return out;
  }

  // ---------------------------------------------------------------- output

  /**
   * The document with an id attribute on every element in <body>, for rendering in the editor.
   * `rewrite` lets the caller change a start tag in the rendered copy only (never in the source).
   */
  annotated(rewrite?: (n: SNode, startTag: string) => string | null): string {
    const edits: Splice[] = [];
    for (const n of this.byId.values()) {
      if (n.kind !== 'el' || n.startTagEnd < 0) continue;
      const tag = this.startTag(n);
      let next: string | null = null;
      if (!n.inHead && n.tag !== 'html' && n.tag !== 'head') next = withId(tag, n.id);
      if (rewrite) {
        const r = rewrite(n, next ?? tag);
        if (r != null) next = r;
      }
      if (next != null && next !== tag) edits.push({ start: n.start, end: n.startTagEnd, text: next });
    }
    const out = applySplices(this.text, edits);
    // The copy shown in the editor starts at the markup, as a browser reading the file would.
    return out.charCodeAt(0) === 0xfeff ? out.slice(1) : out;
  }

  /** Annotated source of one element's children (after an in-place text edit). */
  annotatedInner(n: SNode): string {
    if (n.innerStart < 0) return '';
    const edits: Splice[] = [];
    const walk = (list: SNode[]) => {
      for (const c of list) {
        if (c.kind === 'el' && c.startTagEnd >= 0) {
          edits.push({ start: c.start - n.innerStart, end: c.startTagEnd - n.innerStart, text: withId(this.startTag(c), c.id) });
          walk(c.children);
        }
      }
    };
    walk(n.children);
    return applySplices(this.inner(n), edits);
  }

  // ---------------------------------------------------------------- edits

  /** Replace an element's contents. Its children are re-read; everything else keeps its id. */
  setInner(id: number, html: string): void {
    const n = this.must(id);
    if (n.innerStart < 0) throw new Error(`<${n.tag}> cannot hold content`);
    const oldLen = n.innerEnd - n.innerStart;
    const delta = html.length - oldLen;
    for (const c of n.children) this.forget(c);
    this.text = this.text.slice(0, n.innerStart) + html + this.text.slice(n.innerEnd);
    this.shiftAfter(n, delta);
    n.innerEnd += delta;
    n.end += delta;
    n.children = this.readFragment(n, html);
  }

  /** Set, add or (with null) remove an attribute on an element. */
  setAttr(id: number, name: string, value: string | null): void {
    const n = this.must(id);
    if (n.startTagEnd < 0) throw new Error('element has no start tag in the source');
    const key = name.toLowerCase();
    const cur = n.attrs.get(key);
    let a: number, b: number, text: string;
    if (cur) {
      a = cur.start;
      b = cur.end;
      if (value === null) {
        // Take the space in front of the attribute with it.
        while (a > n.start && /\s/.test(this.text[a - 1])) a--;
        text = '';
      } else {
        const raw = this.text.slice(cur.start, cur.end);
        const eq = raw.indexOf('=');
        const writtenName = eq < 0 ? raw : raw.slice(0, eq).trimEnd();
        const q = eq >= 0 && raw.trimEnd().endsWith("'") && !value.includes("'") ? "'" : '"';
        text = `${writtenName}=${q}${escapeAttr(value, q)}${q}`;
      }
    } else {
      if (value === null) return;
      const close = this.text[n.startTagEnd - 2] === '/' ? n.startTagEnd - 2 : n.startTagEnd - 1;
      a = b = close;
      while (a > n.start && /\s/.test(this.text[a - 1])) a--;
      b = a;
      text = ` ${name}="${escapeAttr(value, '"')}"`;
      if (close !== a && this.text[close] === '/') text += ' ';
    }
    const delta = text.length - (b - a);
    this.text = this.text.slice(0, a) + text + this.text.slice(b);
    // Fix this element's own offsets, then everything after it.
    for (const [k, loc] of n.attrs) {
      if (k === key) continue;
      if (loc.start >= b) {
        loc.start += delta;
        loc.end += delta;
      }
    }
    if (value === null) n.attrs.delete(key);
    else if (cur) {
      const lead = text.length - text.trimStart().length;
      cur.start = a + lead;
      cur.end = a + text.length;
      cur.value = value;
    } else {
      n.attrs.set(key, { start: a + 1, end: a + text.trimEnd().length, value });
    }
    n.startTagEnd += delta;
    if (n.innerStart >= 0) {
      n.innerStart += delta;
      n.innerEnd += delta;
    }
    n.end += delta;
    for (const c of n.children) this.shiftTree(c, delta);
    this.shiftAfter(n, delta);
  }

  /** Structural edits re-read the whole document, so ids change. Returns the new text. */
  remove(id: number): string {
    const n = this.must(id);
    const { start, end } = this.wholeLines(n);
    this.load(this.text.slice(0, start) + this.text.slice(end));
    return this.text;
  }

  duplicate(id: number): string {
    const n = this.must(id);
    const indent = this.indentOf(n);
    const piece = this.slice(n);
    const insert = indent === null ? piece : `\n${indent}${piece}`;
    const at = n.end + insert.length - piece.length;
    this.load(this.text.slice(0, n.end) + insert + this.text.slice(n.end));
    this.lastStart = at;
    return this.text;
  }

  /** Move an element to sit just before or after a sibling (or any other element). */
  move(id: number, targetId: number, where: 'before' | 'after'): string {
    const n = this.must(id);
    const t = this.must(targetId);
    if (n === t) return this.text;
    if (t.start >= n.start && t.end <= n.end) throw new Error('cannot move an element inside itself');
    const piece = this.slice(n);
    const cut = this.wholeLines(n);
    const tIndent = this.indentOf(t);
    const at = where === 'before' ? t.start : t.end;
    const insert =
      tIndent === null ? piece : where === 'before' ? `${piece}\n${tIndent}` : `\n${tIndent}${piece}`;
    let text = this.text;
    const lead = where === 'after' ? insert.length - piece.length : 0;
    let landed: number;
    if (at >= cut.end) {
      text = text.slice(0, at) + insert + text.slice(at);
      text = text.slice(0, cut.start) + text.slice(cut.end);
      landed = at - (cut.end - cut.start) + lead;
    } else {
      text = text.slice(0, cut.start) + text.slice(cut.end);
      text = text.slice(0, at) + insert + text.slice(at);
      landed = at + lead;
    }
    this.load(text);
    this.lastStart = landed;
    return this.text;
  }

  /** Insert markup next to or inside an element. */
  insert(id: number, where: 'before' | 'after' | 'start' | 'end', html: string): string {
    const n = this.must(id);
    let at: number;
    let text = html;
    if (where === 'before' || where === 'after') {
      const indent = this.indentOf(n);
      at = where === 'before' ? n.start : n.end;
      if (indent !== null) text = where === 'before' ? `${html}\n${indent}` : `\n${indent}${html}`;
    } else {
      if (n.innerStart < 0) throw new Error(`<${n.tag}> cannot hold content`);
      at = where === 'start' ? n.innerStart : n.innerEnd;
    }
    this.load(this.text.slice(0, at) + text + this.text.slice(at));
    return this.text;
  }

  /** Replace a whole element (its tags and contents) with new markup. */
  replaceOuter(id: number, html: string): string {
    const n = this.must(id);
    this.load(this.text.slice(0, n.start) + html + this.text.slice(n.end));
    return this.text;
  }

  // ---------------------------------------------------------------- helpers

  private must(id: number): SNode {
    const n = this.byId.get(id);
    if (!n) throw new Error(`no element with id ${id}`);
    if (n.kind !== 'el') throw new Error('not an element');
    if (!n.safe) throw new Error(`<${n.tag}> sits in markup the browser had to repair, so it cannot be edited safely`);
    return n;
  }

  private forget(n: SNode): void {
    this.byId.delete(n.id);
    for (const c of n.children) this.forget(c);
  }

  private shiftTree(n: SNode, delta: number): void {
    n.start += delta;
    n.end += delta;
    if (n.startTagEnd >= 0) n.startTagEnd += delta;
    if (n.innerStart >= 0) {
      n.innerStart += delta;
      n.innerEnd += delta;
    }
    for (const a of n.attrs.values()) {
      a.start += delta;
      a.end += delta;
    }
    for (const c of n.children) this.shiftTree(c, delta);
  }

  /** Shift every node that comes after `n` in the document, and stretch its ancestors. */
  private shiftAfter(n: SNode, delta: number): void {
    if (!delta) return;
    let cur: SNode = n;
    for (;;) {
      const sibs = cur.parent ? cur.parent.children : this.root;
      const i = sibs.indexOf(cur);
      for (let j = i + 1; j < sibs.length; j++) this.shiftTree(sibs[j], delta);
      if (!cur.parent) break;
      cur = cur.parent;
      cur.end += delta;
      if (cur.innerEnd >= 0) cur.innerEnd += delta;
    }
  }

  private readFragment(parent: SNode, html: string): SNode[] {
    const ctx = defaultTreeAdapter.createElement(parent.tag, h5.NS.HTML, []);
    const frag = parseFragment(ctx, html, { sourceCodeLocationInfo: true });
    return this.build(frag.childNodes as any[], parent, parent.innerStart, parent.innerStart + html.length, parent.innerStart, parent.inHead);
  }

  /** Whitespace that indents this node, or null when it shares its line with other content. */
  private indentOf(n: SNode): string | null {
    let i = n.start;
    while (i > 0 && (this.text[i - 1] === ' ' || this.text[i - 1] === '\t')) i--;
    if (i === 0 || this.text[i - 1] === '\n') return this.text.slice(i, n.start);
    return null;
  }

  /** The node's range widened to whole lines when it has its lines to itself. */
  private wholeLines(n: SNode): { start: number; end: number } {
    const indent = this.indentOf(n);
    if (indent === null) return { start: n.start, end: n.end };
    let end = n.end;
    while (end < this.text.length && (this.text[end] === ' ' || this.text[end] === '\t')) end++;
    if (this.text[end] === '\r') end++;
    if (this.text[end] === '\n') return { start: n.start - indent.length, end: end + 1 };
    if (end === this.text.length) return { start: n.start - indent.length, end };
    return { start: n.start, end: n.end };
  }
}

// -------------------------------------------------------------------- utils

export function applySplices(text: string, edits: Splice[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = '';
  let pos = 0;
  for (const e of sorted) {
    if (e.start < pos) continue; // overlapping edit: keep the first
    out += text.slice(pos, e.start) + e.text;
    pos = e.end;
  }
  return out + text.slice(pos);
}

function withId(startTag: string, id: number): string {
  const m = /^<[^\s/>]+/.exec(startTag);
  if (!m) return startTag;
  return `${m[0]} ${ID_ATTR}="${id}"${startTag.slice(m[0].length)}`;
}

export function escapeAttr(v: string, quote = '"'): string {
  let s = v.replace(/&/g, '&amp;').replace(/ /g, '&nbsp;');
  s = quote === '"' ? s.replace(/"/g, '&quot;') : s.replace(/'/g, '&#39;');
  return s;
}

export function escapeText(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/ /g, '&nbsp;');
}

/** Decode the character references in a piece of raw HTML text. */
export function decodeText(raw: string): string {
  if (!raw.includes('&')) return raw;
  const frag = parseFragment(`<x-sa>${raw.replace(/</g, '&lt;')}</x-sa>`);
  const el = frag.childNodes[0] as any;
  return el && el.childNodes ? el.childNodes.map((c: any) => c.value ?? '').join('') : raw;
}

export function isVoidTag(tag: string): boolean {
  return VOID.has(tag);
}

export function isRawTextTag(tag: string): boolean {
  return RAW_TEXT.has(tag);
}

/**
 * True when an element holds only running text (words plus inline formatting and icons),
 * which makes it something a person can type into directly.
 */
export function isTextBlock(doc: SourceDoc, n: SNode): boolean {
  if (n.kind !== 'el' || !n.safe || n.innerStart < 0 || n.foreign || n.inHead) return false;
  if (RAW_TEXT.has(n.tag) || INLINE_ATOMIC.has(n.tag) || NEVER_TEXT.has(n.tag)) return false;
  const ok = (list: SNode[]): boolean => {
    for (const c of list) {
      if (c.kind !== 'el') continue;
      if (!c.safe) return false;
      if (INLINE_ATOMIC.has(c.tag)) continue;
      if (!INLINE_TEXT.has(c.tag)) return false;
      if (!ok(c.children)) return false;
    }
    return true;
  };
  if (!ok(n.children)) return false;
  if (!hasWords(doc, n)) return false;
  if (TEXT_CONTAINERS.has(n.tag) || INLINE_TEXT.has(n.tag)) return true;
  // A generic box counts only when it holds words of its own, not just a row of buttons or labels.
  return n.children.some((c) => c.kind === 'text' && /\S/.test(doc.text.slice(c.start, c.end)));
}

/** True when the element contains at least one visible character of text. */
export function hasWords(doc: SourceDoc, n: SNode): boolean {
  for (const c of n.children) {
    if (c.kind === 'text') {
      if (/\S/.test(doc.text.slice(c.start, c.end))) return true;
    } else if (c.kind === 'el' && !INLINE_ATOMIC.has(c.tag) && !RAW_TEXT.has(c.tag)) {
      if (hasWords(doc, c)) return true;
    }
  }
  return false;
}
