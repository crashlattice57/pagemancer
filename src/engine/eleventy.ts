/**
 * Works out which addresses an Eleventy site serves, from what Eleventy itself goes by: the folders in its
 * settings file, the header of each template and the data files beside it. Nothing of the site is run.
 * An address the site's code puts together is left out, never guessed.
 */
import { parse } from '@babel/parser';
import { VISITOR_KEYS, type Node } from '@babel/types';
import { decodeHtml } from './live-index.ts';
import type { SourceFile } from './live-types.ts';
import type { Route } from './routes.ts';

/** The settings files Eleventy looks for, in its own order. */
export const ELEVENTY_CONFIGS = ['.eleventy.js', 'eleventy.config.js', 'eleventy.config.mjs', 'eleventy.config.cjs'];

export interface EleventyFolders {
  /** Folder with the pages, "" for the top of the project. null when the settings make it up in code. */
  input: string | null;
  /** Folder the finished site is written to. null when the settings make it up in code. */
  output: string | null;
  /** Folders with layouts, partials and data. No page is made from a file in these. */
  parts: string[];
  /** Endings of the files that become pages. */
  formats: string[];
  /** The name of a folder's data file, when it is not the name of the folder. */
  dataName: string;
  /** Files and folders left out by the settings. */
  ignores: string[];
  /** Addresses are changed by the settings, so only a page that names its own is known. */
  custom: boolean;
}

export interface EleventyPages {
  /** Every page with an address that is certain, and the file that makes it. */
  routes: Route[];
  /** Some page prints the whole text of other pages, as a one-page blog does. */
  listed: boolean;
}

/** An address that only running the site would tell. */
const CODE = Symbol('code');
type Link = string | false | typeof CODE | undefined;
interface Facts { link: Link; computed: Link; draft?: boolean; title?: string }

const KNOWN = ['liquid', 'md', 'njk', 'html', '11ty.js', '11ty.cjs', '11ty.mjs', 'webc', 'hbs', 'ejs', 'pug', 'haml', 'mustache'];
const DEFAULTS = ['liquid', 'md', 'njk', 'html', '11ty.js', '11ty.cjs', '11ty.mjs'];
export const TEMPLATE = new RegExp(`\\.(?:${KNOWN.map((k) => k.replace('.', '\\.')).join('|')})$`, 'i');
const DATA = /(?:\.11tydata\.[cm]?js|\.json|(?:^|\/)(?:permalink|eleventyComputed)\.[cm]?js)$/i;

const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
export const inside = (path: string, dir: string) => dir === '' || path === dir || path.startsWith(dir + '/');

/** "./src/", "src" and "content/../src" are the same folder. null when it is outside the project. */
function folder(...parts: string[]): string | null {
  const out: string[] = [];
  for (const part of parts.join('/').replace(/\\/g, '/').split('/')) {
    if (part === '..') {
      if (!out.length) return null;
      out.pop();
    } else if (part && part !== '.') out.push(part);
  }
  return out.join('/');
}

function program(code: string): Node | null {
  try {
    return parse(code, { sourceType: 'unambiguous', plugins: ['typescript'], errorRecovery: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true }).program;
  } catch {
    return null;
  }
}

function eachNode(node: Node, see: (n: Node) => void): void {
  see(node);
  for (const key of VISITOR_KEYS[node.type] || []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    for (const c of Array.isArray(child) ? child : [child]) if (c && typeof c === 'object') eachNode(c as Node, see);
  }
}

const keyOf = (n: Node): string => (n.type === 'Identifier' ? n.name : n.type === 'StringLiteral' ? n.value : '');

/** The value a piece of code always has, or undefined when it depends on something. */
function literal(node: Node | null | undefined, names?: Map<string, Node>, deep = 0): string | boolean | undefined {
  if (!node) return undefined;
  if (node.type === 'StringLiteral' || node.type === 'BooleanLiteral') return node.value;
  if (node.type === 'TemplateLiteral' && !node.expressions.length) return node.quasis[0].value.cooked ?? undefined;
  if (node.type === 'Identifier' && names?.has(node.name) && deep < 5) return literal(names.get(node.name), names, deep + 1);
  return undefined;
}

/** Reads the folders from the settings file and from the command in package.json, which wins as it does in Eleventy. */
export function eleventyFolders(config: string, packageJson = ''): EleventyFolders {
  const said: Record<string, string | null> = {};
  let formats = DEFAULTS;
  const more: string[] = [];
  const ignores: string[] = [];
  let dataName = '';
  let custom = false;
  const root = config ? program(config) : null;
  if (root) {
    const names = new Map<string, Node>();
    eachNode(root, (n) => {
      if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.init) names.set(n.id.name, n.init);
    });
    const text = (n: Node | null | undefined) => {
      const v = literal(n, names);
      return typeof v === 'string' ? v : null;
    };
    const list = (n: Node | null | undefined): string[] | null => {
      const v = n?.type === 'Identifier' ? names.get(n.name) : n;
      if (v?.type === 'ArrayExpression') {
        const all = v.elements.map((e) => text(e));
        return all.every((x) => x !== null) ? (all as string[]) : null;
      }
      return text(v)?.split(',').map((x) => x.trim()) ?? null;
    };
    const dirs = (n: Node | null | undefined) => {
      const v = n?.type === 'Identifier' ? names.get(n.name) : n;
      if (v?.type !== 'ObjectExpression') {
        said.input = said.output = null;
        return;
      }
      for (const p of v.properties) {
        if (p.type === 'ObjectProperty') said[keyOf(p.key)] = text(p.value);
        else said.input = said.output = null;
      }
    };
    eachNode(root, (n) => {
      if (n.type === 'ObjectProperty' && !n.computed) {
        const key = keyOf(n.key);
        // The group of folders, and not a setting of the same name for something else.
        if (key === 'dir' && (n.value.type !== 'ObjectExpression' || n.value.properties.some((p) => p.type === 'ObjectProperty' && /^(?:input|output|includes|data|layouts)$/.test(keyOf(p.key))))) {
          if (n.value.type === 'ObjectExpression' || n.value.type === 'Identifier') dirs(n.value);
        }
        if (key === 'templateFormats') formats = list(n.value) ?? formats;
      }
      if (n.type !== 'CallExpression' || n.callee.type !== 'MemberExpression') return;
      const [first] = n.arguments;
      switch (keyOf(n.callee.property)) {
        case 'setInputDirectory': said.input = text(first); break;
        case 'setOutputDirectory': said.output = text(first); break;
        case 'setIncludesDirectory': said.includes = text(first); break;
        case 'setLayoutsDirectory': said.layouts = text(first); break;
        case 'setDataDirectory': said.data = text(first); break;
        case 'setTemplateFormats': formats = list(first) ?? formats; break;
        case 'addTemplateFormats': more.push(...(list(first) ?? [])); break;
        case 'setDataFileBaseName': dataName = text(first) ?? ''; break;
        case 'addGlobalData': if (/^(?:permalink|eleventyComputed)\b/.test(text(first) ?? '')) custom = true; break;
        case 'addUrlTransform': custom = true; break;
        case 'add': {
          const on = n.callee.object;
          const path = on.type === 'MemberExpression' && keyOf(on.property) === 'ignores' ? text(first) : null;
          if (path) ignores.push(path);
        }
      }
    });
  } else if (config.trim()) said.input = said.output = null;

  try {
    const scripts = Object.entries((JSON.parse(packageJson).scripts || {}) as Record<string, unknown>)
      .filter((s): s is [string, string] => typeof s[1] === 'string' && /\beleventy\b/.test(s[1]))
      .sort(([a], [b]) => rank(a) - rank(b));
    for (const flag of ['input', 'output']) {
      const m = scripts.map(([, s]) => new RegExp(`--${flag}[= ]["']?([^\\s"']+)`).exec(s)).find(Boolean);
      if (m) said[flag] = m[1];
    }
  } catch {
    /* no package.json that can be read: the settings file is enough */
  }

  const input = said.input === null ? null : folder(said.input ?? '');
  const part = (name: string, usual: string) => (input === null || said[name] === null ? null : folder(input, said[name] ?? usual));
  return {
    input,
    output: said.output === null ? null : folder(said.output ?? '_site'),
    parts: [part('includes', '_includes'), part('data', '_data'), said.layouts === undefined ? null : part('layouts', '_layouts')].filter((d): d is string => !!d && d !== input),
    formats: [...new Set([...formats, ...more])].flatMap((f) => (f === '11ty.js' ? ['11ty.js', '11ty.cjs', '11ty.mjs'] : KNOWN.includes(f) ? [f] : [])),
    dataName, ignores, custom,
  };
}

/** The scripts the editor itself starts a site with come first. */
function rank(script: string): number {
  const at = ['dev', 'develop', 'start', 'serve', 'build'].indexOf(script);
  return at < 0 ? 9 : at;
}

/** True for the files that decide which pages there are: templates, layouts and data files. */
export function eleventyReads(path: string): boolean {
  if (/(?:^|\/)(?:node_modules\/|\.)/.test(path)) return false;
  if (TEMPLATE.test(path)) return true;
  return DATA.test(path) && !/(?:^|\/)(?:package|package-lock|tsconfig)\.json$/.test(path);
}

/** What a group of settings written as data says about the page's address. */
function plainFacts(data: Record<string, unknown>): Facts {
  const link = (v: unknown): Link => (v === undefined || v === null || v === '' ? undefined : typeof v === 'string' || v === false ? v : CODE);
  const computed = data.eleventyComputed;
  return {
    link: link(data.permalink),
    computed: computed && typeof computed === 'object' ? link((computed as Record<string, unknown>).permalink) : undefined,
    draft: typeof data.draft === 'boolean' ? data.draft : undefined,
    title: typeof data.title === 'string' ? data.title : undefined,
  };
}

/** The same for settings written as code. `header` says each constant is a setting, as in a "---js" header. */
function codeFacts(code: string, header: boolean): Facts {
  if (!/\b(?:permalink|draft|title)\b/.test(code)) return { link: undefined, computed: undefined };
  const root = program(/^\s*\{/.test(code) ? `(${code})` : code);
  if (!root || root.type !== 'Program') return { link: CODE, computed: undefined };
  const names = new Map<string, Node>();
  const settings = new Map<string, Node>();
  const take = (n: Node | null | undefined) => {
    const v = n?.type === 'Identifier' ? names.get(n.name) : n;
    if (v?.type !== 'ObjectExpression') return;
    for (const p of v.properties) if (p.type !== 'SpreadElement' && !p.computed) settings.set(keyOf(p.key), p.type === 'ObjectProperty' ? p.value : p);
  };
  for (const s of root.body) {
    const d = s.type === 'ExportNamedDeclaration' ? s.declaration : s;
    if (d?.type === 'VariableDeclaration') {
      for (const v of d.declarations) {
        if (v.id.type !== 'Identifier' || !v.init) continue;
        names.set(v.id.name, v.init);
        if (header) settings.set(v.id.name, v.init);
        // A template written in code keeps its settings in "data".
        else if (d !== s && v.id.name === 'data') take(v.init);
        else if (d !== s) settings.set(v.id.name, v.init);
      }
    } else if (header && d?.type === 'FunctionDeclaration' && d.id) settings.set(d.id.name, d);
    if (s.type === 'ExportDefaultDeclaration') take(s.declaration);
    if (s.type === 'ExpressionStatement') take(s.expression.type === 'AssignmentExpression' ? s.expression.right : s.expression);
  }
  const link = (n: Node | undefined): Link => {
    if (!n) return undefined;
    const v = literal(n, names);
    return v === undefined || v === true ? CODE : v || (v === false ? false : undefined);
  };
  const inner = settings.get('eleventyComputed');
  let computed: Link;
  if (inner?.type === 'ObjectExpression') {
    for (const p of inner.properties) if (p.type !== 'SpreadElement' && keyOf(p.key) === 'permalink') computed = link(p.type === 'ObjectProperty' ? p.value : p);
  }
  const draft = literal(settings.get('draft'), names);
  const title = literal(settings.get('title'), names);
  const facts: Facts = { link: link(settings.get('permalink')), computed, draft: typeof draft === 'boolean' ? draft : undefined, title: typeof title === 'string' ? title : undefined };
  if (facts.link === undefined && computed === undefined) {
    // Named somewhere this cannot follow, such as in what a function returns.
    eachNode(root, (n) => {
      if ((n.type === 'ObjectProperty' || n.type === 'ObjectMethod') && keyOf(n.key) === 'permalink') facts.link = CODE;
    });
  }
  return facts;
}

function yamlFacts(head: string): Facts {
  const lines = head.split(/\r?\n/);
  const value = (at: number, raw: string): Link => {
    if (/^[|>][+-]?\d*\s*(?:#.*)?$/.test(raw)) {
      const block: string[] = [];
      const deep = /^\s*/.exec(lines[at])![0].length;
      for (const line of lines.slice(at + 1)) {
        if (line.trim() && /^\s*/.exec(line)![0].length <= deep) break;
        block.push(line.trim());
      }
      return block.join(' ').trim() || undefined;
    }
    const quoted = /^(["'])(.*)\1\s*(?:#.*)?$/.exec(raw);
    const text = quoted ? quoted[2] : raw.replace(/(?:^|\s)#.*$/, '').trim();
    if (!quoted && text === 'false') return false;
    // Nothing after the colon: a group of settings follows below it, or there is nothing.
    if (!text) return /^\s+\S/.test(lines[at + 1] || '') ? CODE : undefined;
    return !quoted && /^(?:true|[{[&*!])/.test(text) && !text.startsWith('{{') && !text.startsWith('{%') ? CODE : text;
  };
  const facts: Facts = { link: undefined, computed: undefined };
  let group = '';
  lines.forEach((line, i) => {
    const m = /^(\s*)["']?([\w-]+)["']?\s*:(?:\s+(.*))?$/.exec(line);
    if (!m) return;
    if (!m[1]) group = m[2];
    if (!m[1] && m[2] === 'permalink') facts.link = value(i, (m[3] || '').trim());
    if (m[1] && m[2] === 'permalink' && group === 'eleventyComputed') facts.computed = value(i, (m[3] || '').trim());
    if (!m[1] && m[2] === 'title') {
      const raw = (m[3] || '').trim();
      const title = value(i, raw);
      if (typeof title === 'string' && !/^(?:null|~)$/.test(raw)) facts.title = raw.startsWith("'") ? title.replace(/''/g, "'") : raw.startsWith('"') ? title.replace(/\\(["\\/])/g, '$1') : title;
    }
    if (!m[1] && m[2] === 'draft' && /^(?:true|false)\b/.test(m[3] || '')) facts.draft = m[3].startsWith('true');
  });
  return facts;
}

/** The settings at the top of a template, how they are written, and what comes below them. */
export function splitTemplate(content: string): { kind: string; head?: string; body: string } {
  const m = /^\uFEFF?---([a-z0-9]*)[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/im.exec(content);
  return m && m.index === 0 ? { kind: m[1], head: m[2], body: content.slice(m[0].length) } : { kind: '', body: content };
}

/** What a template says at its top. */
function headerFacts(file: SourceFile): Facts {
  if (/\.11ty\.[cm]?js$/i.test(file.path)) return codeFacts(file.content, false);
  const { kind, head } = splitTemplate(file.content);
  if (head === undefined) return { link: undefined, computed: undefined };
  if (!kind || /^ya?ml$/i.test(kind)) return yamlFacts(head);
  if (/^(?:js|javascript|node)$/i.test(kind)) return codeFacts(head, true);
  return dataFacts(head, /^json$/i.test(kind));
}

function dataFacts(text: string, json: boolean): Facts {
  if (json) {
    try {
      const data: unknown = JSON.parse(text);
      if (data && typeof data === 'object') return plainFacts(data as Record<string, unknown>);
    } catch {
      /* not read: only its mention of an address counts */
    }
  }
  return { link: /\bpermalink\b/.test(text) ? CODE : undefined, computed: undefined };
}

/** Words as a reader sees them. "" when there are none, or when the site's code fills in a part of them. */
function plainWords(html: string): string {
  const text = decodeHtml(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<[a-z/!][^>]*>/gi, '')).replace(/\s+/g, ' ').trim();
  return /\{[{%#]|\$\{/.test(text) ? '' : text.slice(0, 200);
}

/** The main heading and the title of a page written as HTML. */
export function htmlNames(html: string): { heading: string; title: string } {
  const seen = html.replace(/<!--[\s\S]*?-->|<(script|style|svg|template)\b[\s\S]*?<\/\1\s*>/gi, '');
  const of = (tag: string) => plainWords(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}\\s*>`, 'i').exec(seen)?.[1] ?? '');
  return { heading: of('h1'), title: of('title') };
}

/** What a page calls itself in its own file: its title, or else the heading written in it. */
function ownName(file: SourceFile, own: Facts[]): string {
  const title = own.find((f) => f.title?.trim())?.title?.replace(/\s+/g, ' ').trim().slice(0, 200);
  if (title && !/\{[{%#]|\$\{/.test(title)) return title;
  if (/\.11ty\.[cm]?js$/i.test(file.path)) return '';
  const { body } = splitTemplate(file.content);
  if (/\.md$/i.test(file.path)) {
    const text = body.replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1.*$/gm, '').replace(/\{#[\s\S]*?#\}/g, '');
    const heading = /^ {0,3}#[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/m.exec(text)?.[1]
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/(\*\*|__|\*|`)(.+?)\1/g, '$2').replace(/[ \t]*\{[#.:][^{}]*\}$/, '');
    if (heading && plainWords(heading)) return plainWords(heading);
  }
  const { heading, title: named } = htmlNames(body);
  return heading || named;
}

/** Words that every way of turning a title into an address writes alike: no signs, accents or capitals inside a word. */
const PLAIN = /^(?:[A-Z]?[a-z0-9]+|[A-Z0-9]+)(?: +(?:[A-Z]?[a-z0-9]+|[A-Z0-9]+))*$/;

/** An address with the title and the two names Eleventy gives every file filled in. null when it needs more than that. */
function fill(link: string, slug: string, stem: string, title = ''): string | null {
  let sure = true;
  const out = link.replace(/\{\{-?\s*title\s*\|\s*slug(?:ify)?\s*-?\}\}/g, () => {
    if (!PLAIN.test(title.trim())) sure = false;
    return title.trim().toLowerCase().replace(/ +/g, '-');
  }).replace(/\{\{-?\s*page\.(fileSlug|filePathStem)\s*(\|\s*slug(?:ify)?\s*)?-?\}\}/g, (_, name: string, made?: string) => {
    const text = name === 'fileSlug' ? slug : stem;
    if (made && !/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(text)) sure = false;
    return text;
  });
  return sure && !/\{[{%#]|\$\{/.test(out) ? out : null;
}

/** The address of a file in the finished site. null when it is not a page people read. */
export function builtAddress(path: string): string | null {
  const url = ('/' + path).replace(/\/+/g, '/').replace(/\/index\.html$/i, '/').replace(/(.)\/$/, '$1');
  const last = url.slice(url.lastIndexOf('/') + 1);
  if (/^(?:404|500)(?:\.html)?$/.test(last)) return null;
  return /\.[a-z][a-z0-9]*$/i.test(last) && !/\.html$/i.test(last) ? null : url;
}

function ignoring(patterns: string[]): (path: string) => boolean {
  const rules = patterns.map((raw) => {
    const p = raw.trim().replace(/^\.?\//, '').replace(/\/$/, '');
    if (!/[*?]/.test(p)) return new RegExp(`^${p.replace(/[.+^${}()|[\]\\]/g, '\\$&')}(?:/|$)`);
    return new RegExp('^' + p.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/|\*\*|\*|\?/g, (s) => (s === '**/' ? '(?:.*/)?' : s === '**' ? '.*' : s === '*' ? '[^/]*' : '[^/]')) + '(?:/|$)');
  });
  return (path) => rules.some((r) => r.test(path));
}

/** The pages of a site, given every file `eleventyReads` names. `ignoreFile` is the text of .eleventyignore. */
export function eleventyPages(files: SourceFile[], site: EleventyFolders, ignoreFile = ''): EleventyPages {
  const { input, output, parts } = site;
  if (input === null) return { routes: [], listed: false };
  const byPath = new Map(files.map((f) => [f.path, f]));
  const ignored = ignoring([...site.ignores, ...ignoreFile.split(/\r?\n/).filter((l) => l.trim() && !/^\s*[#!]/.test(l))]);
  const formats = [...site.formats].sort((a, b) => b.length - a.length);
  const stemOf = (path: string) => {
    const end = formats.find((f) => path.toLowerCase().endsWith('.' + f));
    return end ? path.slice(0, -end.length - 1) : null;
  };
  const kept = new Map<string, Facts>();
  const facts = (path: string): Facts | null => {
    const file = byPath.get(path);
    if (!file) return null;
    if (!kept.has(path)) kept.set(path, TEMPLATE.test(path) ? headerFacts(file) : /\.json$/i.test(path) ? dataFacts(file.content, true) : codeFacts(file.content, false));
    return kept.get(path)!;
  };
  const beside = (base: string) => ['.11tydata.js', '.11tydata.mjs', '.11tydata.cjs', '.11tydata.json', '.json'].map((end) => facts(base + end)).filter((f): f is Facts => !!f);
  const inParts = (path: string) => parts.some((d) => inside(path, d));
  // An address set for every page at once, or by a layout, can belong to any page that does not set its own.
  const anywhere = site.custom || files.some((f) => inParts(f.path)
    && (TEMPLATE.test(f.path) ? [headerFacts(f)].some((x) => x.link !== undefined || x.computed !== undefined)
      : /(?:^|\/)(?:permalink|eleventyComputed)\.[\w.]+$/.test(f.path) && /\bpermalink\b/.test(f.path + f.content)));

  const routes = new Map<string, Route>();
  let listed = false;
  for (const file of files) {
    const { path, content } = file;
    const prints = /\.(?:templateContent|content)\b/.test(content) && (/\{[{%][^}]*[\w\])]\.(?:templateContent|content)\b/.test(content) || /\.11ty\.[cm]?js$/i.test(path));
    if (inParts(path)) {
      listed ||= prints && TEMPLATE.test(path);
      continue;
    }
    if (!inside(path, input) || (output && !inside(input, output) && inside(path, output)) || ignored(path)) continue;
    const whole = stemOf(path);
    if (whole === null || /(?:^|\/)(?:node_modules\/|\.)/.test(path) || ELEVENTY_CONFIGS.includes(path)) continue;
    const stem = input ? whole.slice(input.length + 1) : whole;

    // Nearest first: the template, its own data file, then the data file of each folder above it.
    const own = [facts(path)!, ...beside(whole)];
    const chain = [...own];
    for (let dir = dirOf(path).slice(0, -1); dir && inside(dir, input); dir = dirOf(dir).slice(0, -1)) {
      chain.push(...beside(`${dir}/${site.dataName || dir.split('/').pop()}`));
    }
    const first = <K extends keyof Facts>(key: K) => chain.find((f) => f[key] !== undefined)?.[key];
    const link = first('link');
    const computed = first('computed');
    const base = stem.split('/').pop()!;
    const undated = base.replace(/^.*?\d{4}-\d{2}-\d{2}-(?=.)/, '');
    const parent = stem.split('/').slice(-2, -1)[0] ?? '';
    let at: string | null;
    if (link !== undefined && computed !== undefined) at = null;
    else if (link === undefined && computed === undefined) {
      const dir = dirOf(stem);
      at = anywhere ? null : dir + (base === 'index' || base === parent ? '' : base + '/') + 'index.html';
    } else {
      const set = link ?? computed;
      if (set === false) continue;
      at = typeof set === 'string' ? fill(set, undated === 'index' ? parent.replace(/^.*?\d{4}-\d{2}-\d{2}-(?=.)/, '') : undated, '/' + dirOf(stem) + undated, first('title')) : null;
      if (at?.endsWith('/')) at += 'index.html';
      // Such as a list of redirects for the host.
      if (at !== null && !/\.\w+$/.test(at)) continue;
      // The settings can take the ending off such an address.
      if (at && site.custom && !/\/index\.html$/.test('/' + at)) at = null;
    }
    const url = at === null ? null : builtAddress(encodeURI(at));
    // A feed or a search file prints whole posts too, and no visitor edits those.
    if (prints && (at === null || url !== null)) listed = true;
    // A draft is on the developer's own computer only. The finished pages there say so.
    if (url !== null && !first('draft') && !routes.has(url)) {
      // The heading of a home page often says what is new. Its own title still counts.
      const title = ownName(url === '/' ? { path, content: '' } : file, own);
      routes.set(url, { url, file: path, ...(title ? { title } : {}) });
    }
  }
  return { routes: [...routes.values()].sort((a, b) => a.url.localeCompare(b.url)), listed };
}

/** True when package.json says this is an Eleventy site, and not another kind of site that also has it installed. */
export function usesEleventy(packageJson: string, hasConfig: boolean): boolean {
  try {
    const pkg = JSON.parse(packageJson);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    if (['next', 'astro', '@sveltejs/kit', 'nuxt', '@remix-run/react', '@react-router/dev', 'gatsby'].some((d) => d in deps)) return false;
    return hasConfig || '@11ty/eleventy' in deps;
  } catch {
    return hasConfig;
  }
}
