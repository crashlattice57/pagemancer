/**
 * The parts of a page that can be copied, moved and removed: a card in a list, a paragraph, a section.
 * Each one is a range in a source file that has neighbours of the same kind. A change moves whole
 * ranges and leaves every other character alone, and the result has to parse before it is accepted.
 */
import type { SourceEntry } from './live-types.ts';
import { parse, parseExpression, type ParserPlugin } from '@babel/parser';
import { VISITOR_KEYS, type Node } from '@babel/types';
import { afterExpression, afterTag, frontmatter, indexFile } from './live-index.ts';

export type BlockOp = 'copy' | 'remove' | 'up' | 'down';

/** A range of entries in one file, counted in file order: from the first up to, not including, the second. */
export type Span = [number, number];

export interface Owned {
  /** Wording inside this file. */
  spans: Span[];
  /** Other files whose wording this part brings onto the page. */
  files: string[];
}

export interface Block {
  file: string;
  start: number;
  end: number;
  kind: 'element' | 'item' | 'text';
  index: number;
  count: number;
  tag?: string;
  cls?: string;
  /** A short name for a person: "Card", "Paragraph", "Section". */
  label: string;
  /** The entries written inside this part. */
  span: Span;
  /** The entries written inside the part before it and the part after it. */
  prev?: Span;
  next?: Span;
  own: Owned;
  others: Owned;
  /** A copy would show the very same words, because they live in another file. */
  fixedWords?: boolean;
}

interface Item { start: number; end: number; tag?: string; cls?: string; spread?: boolean }
interface Group { kind: Block['kind']; items: Item[] }
interface Decl { name: string; start: number; end: number; exported?: boolean }
export interface Outline { groups: Group[]; decls: Decl[]; tags: Item[] }

const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i;
/** Plumbing, and tags whose order or number matters to the code. */
const FIXED = /^(?:br|wbr|script|style|head|title|meta|link|base|source|track|option|path|circle|rect|line|polyline|polygon|g|defs|use|stop|ellipse|Head|Helmet|Script|Routes?|Switch|Suspense|Fragment|Toaster|Sonner|Outlet|RouterView|slot|template|html|body|main|.*Provider|.*Router)$/;
const PLUGINS: ParserPlugin[] = ['jsx', 'decorators-legacy', 'importAttributes' as ParserPlugin, 'typescript'];

function name(node: Node | null | undefined): string {
  if (!node) return '';
  if (node.type === 'JSXIdentifier' || node.type === 'Identifier') return node.name;
  if (node.type === 'JSXMemberExpression') return name(node.object) + '.' + node.property.name;
  return '';
}

function jsxItem(node: Node, at: number): Item | null {
  if (node.type !== 'JSXElement') return null;
  const tag = name(node.openingElement.name);
  if (!tag || FIXED.test(tag)) return null;
  const item: Item = { start: node.start! + at, end: node.end! + at, tag };
  for (const a of node.openingElement.attributes) {
    if (a.type === 'JSXAttribute' && /^class(?:Name)?$/.test(name(a.name as Node)) && a.value?.type === 'StringLiteral') item.cls = a.value.value;
  }
  return item;
}

function readScript(code: string, at: number, out: Outline, expression = false, ts = true): void {
  const options = { sourceType: 'unambiguous' as const, plugins: ts ? PLUGINS : PLUGINS.slice(0, 3), errorRecovery: false, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true };
  const root = expression ? parseExpression(code, options) : parse(code, options).program;
  if (root.type === 'Program') {
    for (const statement of root.body) {
      const exported = /^Export/.test(statement.type);
      const d = statement.type === 'ExportNamedDeclaration' || statement.type === 'ExportDefaultDeclaration' ? statement.declaration : statement;
      if (!d) continue;
      const range = { start: statement.start! + at, end: statement.end! + at, exported };
      if (d.type === 'VariableDeclaration') for (const v of d.declarations) out.decls.push({ name: name(v.id as Node), ...range });
      else if (d.type === 'FunctionDeclaration' || d.type === 'ClassDeclaration') out.decls.push({ name: name(d.id) || 'default', ...range });
      else if (statement.type === 'ExportDefaultDeclaration') out.decls.push({ name: 'default', ...range });
    }
  }
  const walk = (node: Node) => {
    if (node.type.startsWith('TS') && !/Expression$|Assertion$/.test(node.type)) return;
    if (node.type === 'JSXElement' || node.type === 'JSXFragment') {
      const own = jsxItem(node, at);
      if (own) out.tags.push(own);
      if (node.type === 'JSXElement' && /^svg$/i.test(name(node.openingElement.name))) return;
      // Words next to a tag make it part of a sentence, not a part of its own.
      const sentence = node.children.some(c => (c.type === 'JSXText' && /[^\s]/.test(c.value)) ||
        (c.type === 'JSXExpressionContainer' && (c.expression.type === 'StringLiteral' && c.expression.value.trim() || c.expression.type === 'TemplateLiteral')));
      const items = sentence ? [] : node.children.flatMap(c => jsxItem(c, at) ?? []);
      if (items.length) out.groups.push({ kind: 'element', items });
    } else if (node.type === 'ArrayExpression' && node.elements.length) {
      const list = node.elements;
      const same = ['ObjectExpression', 'StringLiteral', 'ArrayExpression', 'JSXElement'].some(t => list.every(e => e?.type === t));
      if (same) out.groups.push({ kind: 'item', items: list.map(e => ({ start: e!.start! + at, end: e!.end! + at })) });
    }
    for (const key of VISITOR_KEYS[node.type]) {
      const child = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
      if (Array.isArray(child)) child.forEach(c => c && walk(c));
      else if (child) walk(child);
    }
  };
  walk(root);
}

function readInner(content: string, start: number, end: number, out: Outline, expression: boolean): void {
  const raw = content.slice(start, end);
  const lead = raw.length - raw.trimStart().length;
  if (!raw.trim()) return;
  try {
    readScript(raw.trim(), start + lead, out, expression);
  } catch {
    // A template block such as {#if}, or code this reader does not know. Nothing inside it is offered.
  }
}

/** Astro, Vue and Svelte. Anything that does not close cleanly gives no elements at all. */
function readMarkup(path: string, content: string, out: Outline): void {
  interface Open extends Item { children: Item[]; words: boolean; control?: boolean; fixed?: boolean }
  const root: Open = { start: 0, end: content.length, children: [], words: false };
  const stack: Open[] = [root];
  const groups: Group[] = [];
  const top = () => stack[stack.length - 1];
  const close = (o: Open) => {
    if (!o.words && !o.control && o.children.length) groups.push({ kind: 'element', items: o.children });
  };
  let i = 0;
  const header = /\.astro$/i.test(path) ? frontmatter(content) : null;
  if (header?.index === 0) {
    const from = content.indexOf(header[1], 3);
    readInner(content, from, from + header[1].length, out, false);
    i = header[0].length;
  }
  let sound = true;
  while (i < content.length) {
    if (content[i] === '{') {
      const end = afterExpression(content, i);
      const body = content.slice(i + 1, end - 1);
      if (/^\s*#/.test(body)) stack.push({ start: i, end, children: [], words: false, control: true });
      else if (/^\s*\//.test(body)) {
        if (!top().control) { sound = false; break; }
        stack.pop();
      } else if (!/^\s*[:@{]/.test(body)) {
        if (/\.astro$/i.test(path)) readInner(content, i + 1, end - 1, out, true);
        // Text put together by the code counts as words when it sits beside a tag on the same line.
        if (/^\s*(["'`])/.test(body)) top().words = true;
      }
      i = end;
    } else if (content[i] === '<' && /[a-z!/]/i.test(content[i + 1] ?? '')) {
      const next = Math.max(i + 1, afterTag(content, i));
      const m = /^<(\/?)([\w:.-]+)/.exec(content.slice(i, i + 80));
      if (!m) { i = next; continue; }
      const tag = m[2];
      if (m[1]) {
        const o = stack.pop();
        if (!o || o === root || o.tag !== tag) { sound = false; break; }
        o.end = next;
        close(o);
        if (!o.fixed) {
          const { start, end, cls } = o;
          const item = { start, end, tag, cls };
          out.tags.push(item);
          top().children.push(item);
        }
      } else if (/^(?:script|style)$/i.test(tag)) {
        if (/^script$/i.test(tag)) {
          const open = /^<script(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(content.slice(i))?.[0].length ?? 0;
          const shut = content.lastIndexOf('</', next);
          if (open && shut > i) readInner(content, i + open, shut, out, false);
        }
      } else {
        const raw = content.slice(i, next);
        const cls = /\sclass\s*=\s*(["'])(.*?)\1/s.exec(raw)?.[2];
        const fixed = FIXED.test(tag) || /\s(?:v-(?:if|else|else-if|for|slot)\b|#|slot\s*=)/.test(raw);
        if (VOID.test(tag) || raw.endsWith('/>')) {
          const item = { start: i, end: next, tag, cls };
          if (!fixed) {
            out.tags.push(item);
            top().children.push(item);
          }
        } else stack.push({ start: i, end: next, tag, cls, children: [], words: /^svg$/i.test(tag), fixed });
      }
      i = next;
    } else {
      const from = i++;
      while (i < content.length && !/[<{]/.test(content[i])) i++;
      if (content.slice(from, i).replace(/[\s}]/g, '')) top().words = true;
    }
  }
  if (!sound || stack.length !== 1) {
    out.tags.length = 0;
    return;
  }
  close(root);
  out.groups.push(...groups);
}

function readMarkdown(content: string, out: Outline): void {
  const header = frontmatter(content);
  let at = header?.index === 0 ? header[0].length : 0;
  const parts: Item[] = [];
  let open: Item | null = null;
  let fence = '';
  let list: (Item & { indent: number })[] = [];
  const endList = () => {
    if (list.length) out.groups.push({ kind: 'text', items: list });
    list = [];
  };
  const shut = () => {
    if (open) parts.push(open);
    open = null;
  };
  for (const m of content.slice(at).matchAll(/[^\n]*(?:\n|$)/g)) {
    if (!m[0]) break;
    const line = m[0].replace(/\r?\n$/, '');
    const start = at + m.index!;
    const end = start + line.length;
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && !line.trim()) {
      shut();
      continue;
    }
    if (mark && !fence) fence = mark;
    else if (mark && fence && mark.startsWith(fence)) fence = '';
    const bullet = fence ? null : /^(\s*)(?:[-*+]|\d+[.)])\s+\S/.exec(line);
    if (!bullet && list.length && /^\s{2,}\S/.test(line)) list[list.length - 1].end = end;
    else if (!bullet) endList();
    if (bullet) {
      const indent = bullet[1].length;
      if (list.length && indent > list[0].indent) list[list.length - 1].end = end;
      else {
        if (list.length && indent < list[0].indent) endList();
        list.push({ start, end, tag: 'li', indent });
      }
    }
    if (!open) {
      const tag = bullet ? 'ul' : /^#{1,6}\s/.test(line) ? `h${line.indexOf(' ')}` : /^\s*>/.test(line) ? 'blockquote' : 'p';
      open = { start, end, tag };
      // Imports and raw tags belong to the code of an MDX file.
      if (/^\s*(?:import|export|<|\{)/.test(line)) open.spread = true;
    } else (open as Item).end = end;
    if (/^#{1,6}\s/.test(line) && !fence) shut();
  }
  shut();
  endList();
  const plain = parts.filter(p => !p.spread);
  if (plain.length) out.groups.push({ kind: 'text', items: plain });
}

export function outline(path: string, content: string): Outline {
  const out: Outline = { groups: [], decls: [], tags: [] };
  try {
    if (/\.json$/i.test(path)) readScript(content, 0, out, true);
    else if (/\.(?:astro|vue|svelte)$/i.test(path)) readMarkup(path, content, out);
    else if (/\.(?:mdx?|mdoc|markdown)$/i.test(path)) readMarkdown(content, out);
    else if (/\.[cm]?[jt]sx?$/i.test(path)) readScript(content, 0, out, false, /\.[cm]?tsx?$/i.test(path));
  } catch {
    return { groups: [], decls: [], tags: [] };
  }
  return out;
}

function labelFor(kind: Block['kind'], item: Item): string {
  const tag = item.tag || '';
  if (kind === 'item') return 'Item';
  if (/^h[1-6]$/.test(tag)) return 'Heading';
  if (tag === 'li') return 'List item';
  if (tag === 'ul' || tag === 'ol') return 'List';
  if (tag === 'p') return 'Paragraph';
  if (tag === 'blockquote') return 'Quote';
  if (tag === 'tr') return 'Row';
  if (/^(?:img|picture|figure|video|Image)$/.test(tag)) return 'Picture';
  if (/^(?:a|button|.*Link|.*Button)$/.test(tag)) return 'Button or link';
  if (/^(?:article|.*Card)$/.test(tag)) return 'Card';
  if (/^(?:section|header|footer|nav|aside|main)$/.test(tag) || /^[A-Z]/.test(tag)) return 'Section';
  return 'Block';
}

/** Names a file brings in from other files: name -> where it says it comes from. */
export function importedNames(content: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of content.matchAll(/^[ \t]*import\s+(?!type\b)([\w$*{}\s,]+?)\s+from\s+(["'])([^"'\n]+)\2/gm)) {
    for (const part of m[1].replace(/[{}]/g, ',').split(',')) {
      const local = part.trim().replace(/^type\s+.*/, '').split(/\s+as\s+/).pop()!.trim();
      if (/^[\w$]+$/.test(local)) out.set(local, m[3]);
    }
  }
  for (const m of content.matchAll(/(?:const|let)\s+([\w$]+)\s*=[^;\n]*?import\(\s*(["'])([^"'\n]+)\2\s*\)/g)) out.set(m[1], m[3]);
  return out;
}

export interface BlockSite {
  read(file: string): string | undefined;
  outline(file: string): Outline;
  entries(file: string): SourceEntry[];
  names(file: string): Map<string, string>;
  /** The files an import in `from` can mean. */
  resolve(from: string, spec: string): string[];
  /** Everything a file brings in, directly or through another file, including itself. */
  closure(file: string): Set<string>;
  usedBy(file: string): string[];
  /** Files that make the page being edited, most specific first. */
  prefer?: string[];
  /** Address -> file, for a site whose own settings say which file makes each page. */
  pages?: ReadonlyMap<string, string>;
}

/** The parts of the page around one entry, smallest first. */
export function blocksAt(site: BlockSite, file: string, entry: number): Block[] {
  const out: Block[] = [];
  const seen = new Set<string>();
  let at: { file: string; start: number; end: number } | null = null;
  const first = site.read(file);
  if (first === undefined) return out;
  const target = site.entries(file)[entry];
  if (!target) return out;
  at = { file, start: target.start, end: target.end };

  for (let hop = 0; at && hop < 8; hop++) {
    const here: { file: string; start: number; end: number } = at;
    at = null;
    const mark = `${here.file}:${here.start}`;
    if (seen.has(mark)) break;
    seen.add(mark);
    const content = site.read(here.file);
    if (content === undefined) break;
    const o = site.outline(here.file);
    const entries = site.entries(here.file);
    const names = site.names(here.file);
    const spanOf = (r: { start: number; end: number }): Span => {
      let a = 0;
      while (a < entries.length && entries[a].start < r.start) a++;
      let b = a;
      while (b < entries.length && entries[b].end <= r.end) b++;
      return [a, b];
    };
    const ownedBy = (ranges: { start: number; end: number }[]): Owned => {
      const spans: Span[] = [];
      const files = new Set<string>();
      const done = new Set<string>();
      const take = (r: { start: number; end: number }) => {
        spans.push(spanOf(r));
        // Words used in this range that name a declaration in the file, or something from another file.
        for (const w of new Set(content.slice(r.start, r.end).match(/[A-Za-z_$][\w$]*/g) || [])) {
          if (done.has(w)) continue;
          const from = names.get(w);
          const decls = o.decls.filter(d => d.name === w && !(d.start <= r.start && d.end >= r.end));
          if (!from && !decls.length) continue;
          done.add(w);
          if (from) for (const f of site.resolve(here.file, from)) for (const x of site.closure(f)) files.add(x);
          else decls.forEach(take);
        }
      };
      ranges.forEach(take);
      files.delete(here.file);
      return { spans: spans.filter(([a, b]) => b > a), files: [...files] };
    };

    const hits = o.groups
      .flatMap(g => {
        const index = g.items.findIndex(it => it.start <= here.start && it.end >= here.end);
        return index < 0 ? [] : [{ g, index }];
      })
      .sort((a, b) => (a.g.items[a.index].end - a.g.items[a.index].start) - (b.g.items[b.index].end - b.g.items[b.index].start));
    for (const { g, index } of hits) {
      // A lone element is its parent in all but name. A lone item still counts: the list may grow.
      if (g.items.length === 1 && g.kind !== 'item') continue;
      const item = g.items[index];
      const span = spanOf(item);
      const own = ownedBy([item]);
      const component = !!item.tag && /^[A-Z]/.test(item.tag);
      out.push({
        file: here.file, start: item.start, end: item.end, kind: g.kind, index, count: g.items.length, tag: item.tag, cls: item.cls,
        label: labelFor(g.kind, item), span,
        prev: index ? spanOf(g.items[index - 1]) : undefined,
        next: index < g.items.length - 1 ? spanOf(g.items[index + 1]) : undefined,
        own, others: ownedBy(g.items.filter((_, i) => i !== index)),
        fixedWords: component && span[0] === span[1] || undefined,
      });
    }

    // The edge of a component: carry on from the one place it is used.
    const decl = o.decls.find(d => d.start <= here.start && d.end >= here.end);
    if (/\.(?:json|mdx?|mdoc|markdown|ya?ml)$/i.test(here.file)) break;
    if (decl && !/^[A-Z]|^default$/.test(decl.name)) break;
    const local = decl ? o.tags.filter(t => t.tag === decl.name && !(t.start >= decl.start && t.end <= decl.end)) : [];
    if (local.length === 1) {
      at = { file: here.file, start: local[0].start, end: local[0].end };
      continue;
    }
    if (local.length) break;
    const uses: { file: string; start: number; end: number }[] = [];
    for (const user of site.usedBy(here.file)) {
      const text = site.read(user);
      if (text === undefined || !/\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/i.test(user)) continue;
      const from = site.names(user);
      for (const t of site.outline(user).tags) {
        const spec = from.get(t.tag!);
        if (!spec || !site.resolve(user, spec).includes(here.file)) continue;
        if (decl && decl.name !== 'default' && t.tag !== decl.name && !(decl.exported && /export\s+default/.test(content.slice(decl.start, decl.end)))
          && !new RegExp(`export\\s+default\\s+${decl.name}\\b`).test(content)) continue;
        uses.push({ file: user, start: t.start, end: t.end });
      }
    }
    const near = uses.filter(u => site.prefer?.includes(u.file));
    if (uses.length === 1) at = uses[0];
    else if (near.length === 1) at = near[0];
  }
  return out;
}

const NAMES = ['title', 'name', 'heading', 'label', 'question', 'headline'];

/** A copy must not share an id with the original, and its name says that it is a copy. */
function freshCopy(text: string, kind: Block['kind'], all: string, siblings: string[]): { text: string; renames: { from: string; to: string }[] } {
  const renames: { from: string; to: string }[] = [];
  const unique = (value: string) => {
    const base = value.replace(/-\d+$/, '');
    let n = 2;
    while (new RegExp(`(["'\`])${(base + '-' + n).replace(/[^\w-]/g, '\\$&')}\\1`).test(all)) n++;
    return `${base}-${n}`;
  };
  if (kind === 'element') {
    return { text: text.replace(/^(<[\w.:-]+(?:\s(?:[^>"'{]|"[^"]*"|'[^']*')*?)?\s(?:id|key)=)(["'])([\w-]+)\2/, (_, pre, q, v) => `${pre}${q}${unique(v)}${q}`), renames };
  }
  if (kind !== 'item' || !text.startsWith('{')) return { text, renames };
  const node = parseExpression(text, { plugins: PLUGINS });
  if (node.type !== 'ObjectExpression') return { text, renames };
  const edits: { start: number; end: number; text: string }[] = [];
  const props = node.properties.flatMap(p => (p.type === 'ObjectProperty' && !p.computed ? [{ key: p.key.type === 'StringLiteral' ? p.key.value : name(p.key), value: p.value }] : []));
  for (const { key, value } of props) {
    if (!/^(?:id|slug|key|uid)$/.test(key)) continue;
    if (value.type === 'StringLiteral') edits.push({ start: value.start! + 1, end: value.end! - 1, text: unique(value.value) });
    if (value.type === 'NumericLiteral') {
      const used = siblings.flatMap(s => [...s.matchAll(new RegExp(`["']?\\b${key}["']?\\s*:\\s*(\\d+)`, 'g'))].map(m => Number(m[1])));
      edits.push({ start: value.start!, end: value.end!, text: String(Math.max(value.value, ...used) + 1) });
    }
  }
  const title = NAMES.map(n => props.find(p => p.key === n && p.value.type === 'StringLiteral')).find(Boolean);
  if (title && title.value.type === 'StringLiteral') {
    edits.push({ start: title.value.end! - 1, end: title.value.end! - 1, text: ' copy' });
    renames.push({ from: title.value.value, to: title.value.value + ' copy' });
  }
  for (const e of edits.sort((a, b) => b.start - a.start)) text = text.slice(0, e.start) + e.text + text.slice(e.end);
  return { text, renames };
}

export interface BlockResult {
  content: string;
  renames: { from: string; to: string }[];
}

/** Take out imports that only the removed part used. Strict sites refuse to build with an import nobody needs. */
function dropImports(path: string, content: string, removed: string): string {
  if (!/\.(?:[cm]?[jt]sx?|astro|vue|svelte|mdx)$/i.test(path)) return content;
  let next = content;
  for (const m of [...content.matchAll(/^[ \t]*import\s+(?!type\b)([\w$*{}\s,]+?)\s+from\s+(["'])[^"'\n]+\2[ \t]*;?[ \t]*(?:\r?\n|$)/gm)].reverse()) {
    const rest = content.slice(0, m.index) + content.slice(m.index + m[0].length);
    const idle = (local: string) => {
      const word = new RegExp(`(?<![\\w$])${local.replace(/\$/g, '\\$')}(?![\\w$])`);
      return word.test(removed) && !word.test(rest);
    };
    const braces = /\{([\s\S]*)\}/.exec(m[1]);
    const named = braces ? braces[1].split(',').map(x => x.trim()).filter(Boolean) : [];
    const lead = m[1].replace(/,?\s*\{[\s\S]*\}/, '').trim();
    const localOf = (x: string) => x.split(/\s+as\s+/).pop()!.replace(/^type\s+/, '').trim();
    const keep = named.filter(x => !idle(localOf(x)));
    const first = lead && !idle(localOf(lead)) ? lead : '';
    if (keep.length === named.length && first === lead) continue;
    const list = [first, keep.length ? `{ ${keep.join(', ')} }` : ''].filter(Boolean).join(', ');
    const line = list ? m[0].replace(m[1], () => list) : '';
    next = next.slice(0, m.index) + line + next.slice(m.index + m[0].length);
  }
  // Wording is counted from the top of the file, so an import may only go when that count stays the same.
  return next !== content && indexFile({ path, content: next }).length === indexFile({ path, content }).length ? next : content;
}

/** Copy, move or remove one part. Throws 'source changed' when that part is no longer there. */
export function changeBlock(path: string, content: string, start: number, end: number, op: BlockOp): BlockResult {
  const was = outline(path, content);
  const group = was.groups.find(g => g.items.some(i => i.start === start && i.end === end));
  if (!group) throw new Error('source changed');
  const { items, kind } = group;
  const index = items.findIndex(i => i.start === start);
  const text = content.slice(start, end);
  const lead = /\s*$/.exec(content.slice(0, start))![0];
  let next = content;
  let renames: BlockResult['renames'] = [];
  if (op === 'up' || op === 'down') {
    const other = items[index + (op === 'up' ? -1 : 1)];
    if (!other) throw new Error('nothing to swap with');
    const [a, b] = op === 'up' ? [other, items[index]] : [items[index], other];
    next = content.slice(0, a.start) + content.slice(b.start, b.end) + content.slice(a.end, b.start) + content.slice(a.start, a.end) + content.slice(b.end);
  } else if (op === 'copy') {
    const fresh = freshCopy(text, kind, content, items.map(i => content.slice(i.start, i.end)));
    renames = fresh.renames;
    const gap = kind === 'item' ? ',' + (lead || ' ') : kind === 'text' ? (items[index].tag === 'li' ? '\n' : '\n\n') : /\n/.test(lead) ? lead.slice(lead.lastIndexOf('\n')) : '';
    next = content.slice(0, end) + gap + fresh.text + content.slice(end);
  } else if (kind === 'item') {
    if (index < items.length - 1) next = content.slice(0, start) + content.slice(items[index + 1].start);
    else if (index) next = content.slice(0, items[index - 1].end) + content.slice(end);
    else next = content.slice(0, start) + content.slice(end).replace(/^\s*,/, '');
  } else {
    next = content.slice(0, /\n/.test(lead) ? start - lead.length : start) + content.slice(end);
    if (kind === 'text' && start === lead.length) next = next.trimStart();
  }
  // The same number of parts has to come back out, so a change can never break the file it is in.
  const now = outline(path, next);
  const step = op === 'copy' ? 1 : op === 'remove' ? -1 : 0;
  const total = (o: Outline) => o.groups.reduce((n, g) => n + g.items.length, 0);
  const inside = was.groups.reduce((n, g) => n + g.items.filter(i => i.start >= start && i.end <= end && !(i.start === start && i.end === end && g !== group)).length, 0);
  if (kind !== 'text' && total(now) !== total(was) + step * inside) throw new Error('This part cannot be changed on its own.');
  return { content: op === 'remove' ? dropImports(path, next, text) : next, renames };
}
