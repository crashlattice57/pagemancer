/**
 * Finds the Eleventy template that some words on a page come from. Such words can't be changed here yet, so the
 * most useful thing to say is which file they are in. Templates are read as text and never run. When more than one
 * file could be it, none is named.
 */
import { inside, splitTemplate, TEMPLATE, type EleventyFolders } from './eleventy.ts';
import { decodeHtml } from './live-index.ts';
import type { SourceFile } from './live-types.ts';
import type { Route } from './routes.ts';

/** An element of the page around the words, as the page or the template writes it. */
export interface Around {
  tag: string;
  class?: string;
  id?: string;
  href?: string;
}

export interface Spot {
  text: string;
  /** For words in an attribute: which one. The first element of `around` is then the one that has it. */
  attr?: string;
  /** Address of the page being shown. */
  url: string;
  /** The elements around the words, nearest first. */
  around: Around[];
}

/**
 * `placed` says the file only puts the words there, and gets them from somewhere else. `header` says they are in the
 * settings at its top.
 */
export interface TemplateWords {
  file?: string;
  header?: boolean;
  placed?: boolean;
}

// Template code is swapped for one character each, so a "<" or a quote inside it is never read as HTML.
const HOLE = '\uE000';
const OPEN = '\uE001';
const CLOSE = '\uE002';
const CODE = /[\uE000-\uE002]/;
const BLOCKS = /^(?:if|ifAsync|unless|for|case|ifchanged|asyncEach|asyncAll|tablerow|filter|call|macro|block)$/;
const LOADS = /^(?:include|extends|layout|import|from|render|section)$/;
const TESTS = /^(?:if|ifAsync|elif|elseif|elsif|unless|case|when|for|asyncEach|asyncAll|set|assign)$/;
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const WORDED = /^(?:alt|title|placeholder|aria-label)$/;

interface Chunk {
  /** Written words, and the marks that stand for template code between them. */
  parts: string[];
  attr?: string;
  around: Around[];
}
interface Template {
  chunks: Chunk[];
  /** Words handed to template code, as in {{ button("Read more") }}. */
  said: Set<string>;
  /** Values in the settings at the top. */
  header: Set<string>;
  /** Names of the layouts and partials it uses. */
  uses: string[];
}

/** Template code can add or drop spaces at every edge, so they never count. */
const tight = (text: string) => text.normalize('NFC').replace(/\s+/g, '');
const letters = (text: string) => (text.match(/[\p{L}\p{N}]/gu) || []).length;
const quoted = (code: string) => [...code.matchAll(/(\[\s*)?(?:"([^"\\]*)"|'([^'\\]*)')/g)].filter((m) => !m[1]).map((m) => m[2] ?? m[3]);

function headerValues(head: string): Set<string> {
  const out = new Set(quoted(head).map(tight));
  for (const m of head.matchAll(/^[ \t]*(?:- +)?(?:["']?[\w-]+["']?[ \t]*:[ \t]+)?([^\s"'[{|>&*!#].*?)[ \t]*$/gm)) out.add(tight(m[1]));
  out.delete('');
  return out;
}

/** Reading every template of a large site takes most of a second, and the files stay the same objects until one changes. */
const kept = new WeakMap<SourceFile, Template>();

function templateOf(file: SourceFile): Template {
  let t = kept.get(file);
  if (!t) kept.set(file, (t = readTemplate(file)));
  return t;
}

export function readTemplate({ path, content }: SourceFile): Template {
  const { head = '', body } = splitTemplate(content);
  const said = new Set<string>();
  const uses = [...head.matchAll(/\blayout["']?\s*[:=]\s*["']?([\w@./-]+)/g)].map((m) => m[1]);
  const masked = body
    .replace(/[\uE000-\uE002]/g, '')
    .replace(/\{#[\s\S]*?#\}|\{%-?\s*(comment|css|js)\b[\s\S]*?%\}[\s\S]*?\{%-?\s*end\1\s*-?%\}/g, '')
    // What a "set" or "capture" holds is shown somewhere else, if at all.
    .replace(/\{%-?\s*(?:set\s+[\w, ]+|capture\s+[^%]+?)-?%\}[\s\S]*?\{%-?\s*end(?:set|capture)\s*-?%\}/g, HOLE)
    .replace(/\{\{([\s\S]*?)\}\}|\{%-?\s*(\w+)?([\s\S]*?)%\}/g, (_, value: string | undefined, name = '', rest = '') => {
      if (value === undefined && LOADS.test(name)) uses.push(...quoted(rest));
      else if (value !== undefined || !TESTS.test(name)) for (const text of quoted(value ?? rest)) said.add(tight(text));
      return value !== undefined ? HOLE : name.startsWith('end') ? CLOSE : BLOCKS.test(name) ? OPEN : HOLE;
    })
    .replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, '');
  said.delete('');

  const chunks: Chunk[] = [];
  const stack: Around[] = [];
  const add = (raw: string, attr?: string) => {
    if (!raw.trim()) return;
    const parts = raw.split(/([\uE000-\uE002])/).map((p) => (CODE.test(p) ? p : tight(decodeHtml(p)))).filter(Boolean);
    if (parts.length) chunks.push({ parts, attr, around: [...stack].reverse() });
  };
  // In Markdown a line, or a part of one between its signs, is as much as can be compared.
  const text = (raw: string) => (/\.md$/i.test(path) ? raw.split(/\n|[*`[\]]|^[#>-]+/m) : [raw]).forEach((r) => add(r));
  let last = 0;
  for (const m of masked.matchAll(/<(\/?)([a-z][\w:-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    text(masked.slice(last, m.index));
    last = m.index + m[0].length;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.map((e) => e.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const el: Around = { tag };
    const worded: [string, string][] = [];
    for (const a of m[3].matchAll(/([\w:@.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      const name = a[1].toLowerCase();
      const value = a[2] ?? a[3] ?? a[4];
      if (name === 'class' || name === 'id' || name === 'href') el[name] = decodeHtml(value);
      else if (WORDED.test(name)) worded.push([name, value]);
    }
    stack.push(el);
    for (const [name, value] of worded) add(value, name);
    if (VOID.test(tag) || /\/\s*$/.test(m[3])) stack.pop();
  }
  text(masked.slice(last));
  return { chunks, said, header: headerValues(head), uses };
}

/** How many letters of `words` are written in the chunk, or -1 when they can't come from it. */
function written(parts: string[], words: string): number {
  const read = (all: boolean): number => {
    let at = 0;
    let depth = 0;
    let found = 0;
    // The start is fixed until template code has been passed.
    let loose = false;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (CODE.test(part)) {
        depth = part === OPEN ? depth + 1 : part === CLOSE ? Math.max(0, depth - 1) : depth;
        loose = true;
        continue;
      }
      const end = i === parts.length - 1;
      const to = end ? words.length - part.length : loose ? words.indexOf(part, at) : at;
      if (to >= at && words.startsWith(part, to) && (loose || to === at)) {
        if (depth && !all) continue;
        at = to + part.length;
        found += letters(part);
        loose = false;
      } else if (!depth) return -1;
      else loose = true;
    }
    return at === words.length || loose ? found : -1;
  };
  // Words inside an "if" may be on the page or not.
  return Math.max(read(true), read(false));
}

/** How well the elements around the words agree: -1 when they don't, higher when more of them is told apart. */
function agree(wrote: Around[], shown: Around[]): number {
  let score = 0;
  let frames = 0;
  for (let i = 0; i < wrote.length && i < shown.length; i++) {
    const a = wrote[i];
    const b = shown[i];
    if (/^(?:html|head|body)$/.test(a.tag)) break;
    if (a.tag !== b.tag) return -1;
    frames++;
    const has = new Set((b.class || '').split(/\s+/).filter(Boolean));
    if (a.class === undefined ? has.size : !CODE.test(a.class) && a.class.split(/\s+/).some((c) => c && !has.has(c))) return -1;
    if (a.class && !CODE.test(a.class)) score += 2;
    if (a.id && !CODE.test(a.id)) {
      if (a.id !== b.id) return -1;
      score += 2;
    }
    // A link can be written as the name of the template it leads to.
    if (a.href && !CODE.test(a.href) && !TEMPLATE.test(a.href)) {
      if (a.href !== b.href) return -1;
      score += 2;
    }
  }
  return frames > 1 || score ? score + frames : frames ? 0.5 : 0;
}

export function templateWords(files: SourceFile[], routes: readonly Route[], site: EleventyFolders, spot: Spot): TemplateWords {
  const words = tight(spot.text);
  if (site.input === null || !letters(words)) return {};
  const inParts = (path: string) => site.parts.some((d) => inside(path, d));
  const templates = new Map(files
    .filter(({ path }) => TEMPLATE.test(path) && !/\.11ty\.[cm]?js$/i.test(path) && !/(?:^|\/)(?:node_modules\/|\.)/.test(path)
      && (inParts(path) || (inside(path, site.input!) && !(site.output && !inside(site.input!, site.output) && inside(path, site.output)))))
    .map((f) => [f.path, templateOf(f)] as const));
  const page = routes.find((r) => r.url === spot.url)?.file;
  const others = new Set(routes.map((r) => r.file));

  // The layouts and partials this page is known to use.
  const used = new Set<string>();
  if (page && templates.has(page)) {
    const queue = [page];
    const load = (names: string[]) => {
      for (const name of names) for (const path of templates.keys()) {
        if (!used.has(path) && !queue.includes(path) && inParts(path) && (`/${path}`.endsWith(`/${name}`) || `/${path}`.replace(TEMPLATE, '').endsWith(`/${name}`))) queue.push(path);
      }
    };
    // Its own settings name the layout, or else those of the nearest folder that has one.
    const layoutIn = (code: string) => /\blayout["']?\s*[:=]\s*["']([\w@./-]+)/.exec(code)?.[1];
    if (!/\blayout["']?\s*[:=]/.test(splitTemplate(files.find((f) => f.path === page)!.content).head ?? '')) {
      const near = files.map(({ path, content }) => ({ dir: path.slice(0, path.lastIndexOf('/') + 1), path, layout: TEMPLATE.test(path) || inParts(path) ? undefined : layoutIn(content) }))
        .filter((f) => f.layout && page.startsWith(f.dir)).sort((a, b) => b.dir.length - a.dir.length)[0];
      if (near) load([near.layout!]);
    }
    for (const path of queue) {
      used.add(path);
      load(templates.get(path)!.uses);
    }
  }

  // Best first: the words and what is around them, a value in a template's settings, the words alone, a sentence that
  // template code fills in, and last a spot that holds nothing but template code.
  const hits: { file: string; rank: number; near: number }[] = [];
  for (const [file, t] of templates) {
    if (t.header.has(words)) hits.push({ file, rank: 3, near: 0 });
    if (!inParts(file) && file !== page && (page || others.has(file))) continue;
    if (t.said.has(words)) hits.push({ file, rank: 2, near: 0 });
    for (const { parts, attr, around } of t.chunks) {
      if (attr !== spot.attr) continue;
      const near = agree(around, spot.around);
      const count = written(parts, words);
      if (count < 0) continue;
      if (parts.length === 1 && !CODE.test(parts[0])) hits.push({ file, rank: near > 0 ? 4 : 2, near });
      else if (near < 0) continue;
      else if (count >= 4 || count * 2 >= letters(words)) hits.push({ file, rank: 1, near });
      else if (near >= 1) hits.push({ file, rank: 0, near });
    }
  }
  let best = hits;
  for (const by of [(h: (typeof hits)[number]) => h.rank, (h: (typeof hits)[number]) => (used.has(h.file) ? 1 : 0), (h: (typeof hits)[number]) => h.near]) {
    const top = best.reduce((n, h) => Math.max(n, by(h)), -Infinity);
    best = best.filter((h) => by(h) === top);
  }
  if (!best.length || best.some((h) => h.file !== best[0].file)) return {};
  const { file, rank } = best[0];
  return { file, ...(rank === 3 ? { header: true } : rank ? {} : { placed: true }) };
}
