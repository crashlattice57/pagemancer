/**
 * Adds a page to a site built from code by copying one that is already there, and takes a page away.
 * Covers file-based routes, Markdown posts, and the route lists of React Router and Vue Router.
 */
import { parse, type ParserPlugin } from '@babel/parser';
import { VISITOR_KEYS, type Node } from '@babel/types';
import { importedNames, type BlockSite } from './blocks.ts';
import { frontmatter, indexFile } from './live-index.ts';
import { writeEntries } from './live-write.ts';
import type { SourceFile } from './live-types.ts';
import { routesFromFiles } from './routes.ts';

/** A message meant for the person using the editor. */
export class PageError extends Error {}

export interface PageSource {
  kind: 'route' | 'post' | 'list';
  /** The file that holds the page. */
  file: string;
  /** Where a copy has to live: "/" for anywhere, "/blog/" for a post. */
  prefix: string;
}

export interface CopiedPage {
  /** The new page's own file. */
  main: string;
  /** Address of the page it was copied from. */
  from: string;
  to: string;
  /** Files the new page stands in for while it is being edited: old path -> new path. */
  stands: Record<string, string>;
  files: { path: string; content: string; isNew: boolean }[];
  /** The copy before its name was changed, to match against the page it came from. */
  plain: string;
  title: string;
  day: string;
}

interface Found extends PageSource { named?: boolean; router?: { file: string; node: [number, number]; path: [number, number]; text: string; name: string; uses: [number, number][] } }

const CODE = /\.[cm]?[jt]sx?$/i;
const POST = /\.(?:mdx?|mdoc|markdown)$/i;
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);
const trimUrl = (url: string) => url.split(/[?#]/)[0].replace(/\/+$/, '') || '/';

export function relativeTo(dir: string, path: string): string {
  const a = dir.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  while (a.length && b.length > 1 && a[0] === b[0]) {
    a.shift();
    b.shift();
  }
  return (a.length ? '../'.repeat(a.length) : './') + b.join('/');
}

/** Keep every "./x" and "../x" in a file pointing at the same thing after the file moves to another folder. */
function moveImports(content: string, from: string, to: string): string {
  const [a, b] = [dirOf(from), dirOf(to)];
  if (a === b) return content;
  return content.replace(/(\bfrom\s*|\bimport\s*\(?\s*|\brequire\(\s*|^layout:\s*|\]\(\s*)((["']?)(\.{1,2}\/[^"'\s)]*)\3)/gm, (all, lead: string, _s, q: string, spec: string) => {
    const parts = a.split('/').filter(Boolean);
    for (const p of spec.split('/')) {
      if (p === '..') parts.pop();
      else if (p && p !== '.') parts.push(p);
    }
    if (!q && !/layout|\]/.test(lead)) return all;
    return `${lead}${q}${relativeTo(b, parts.join('/'))}${q}`;
  });
}

function eachNode(node: Node, visit: (n: Node) => void): void {
  visit(node);
  for (const key of VISITOR_KEYS[node.type] || []) {
    const child = (node as unknown as Record<string, Node | (Node | null)[] | null>)[key];
    if (Array.isArray(child)) child.forEach(c => c && eachNode(c, visit));
    else if (child) eachNode(child, visit);
  }
}

function program(content: string): Node | null {
  try {
    return parse(content, { sourceType: 'module', plugins: ['jsx', 'typescript', 'decorators-legacy', 'importAttributes' as ParserPlugin] }).program;
  } catch {
    return null;
  }
}

/** The files SvelteKit loads for a page from the folder it is in: +page.server.ts and +page.ts. A copy or a delete takes these along and no other file. */
export function besidePage(page: string, paths: Iterable<string>, match = isBeside): string[] {
  const dir = /^(.*\/)\+page[^/]*\.(?:svelte|md|svx)$/.exec(page)?.[1];
  if (!dir) return [];
  return [...new Set(paths)].filter(p => p.startsWith(dir) && match(p.slice(dir.length)));
}

/** True for the name of a file that runs for the SvelteKit page beside it: one of exactly four names. */
export function isBeside(name: string): boolean {
  return /^\+page(?:\.server)?\.[jt]s$/.test(name);
}

/** True for a name that may hold code for the page beside it, whatever it ends in. Only for turning an editor away: nothing is copied or deleted by this. */
export function maybeBeside(name: string): boolean {
  return /^\+page(?:\.server\.[^/]+|\.[jt]s)$/i.test(name);
}

/** True when a page's own file also answers requests on the server: it exports a loader or an action. */
export function runsOnServer(path: string, content: string): boolean {
  if (!CODE.test(path)) return false;
  const root = program(content);
  // Code this cannot read is judged by its words alone.
  if (root?.type !== 'Program') return /\bexport\b[\s\S]*\b(?:loader|action)\b/.test(content);
  const names = new Set<string>();
  for (const n of root.body) {
    // Everything another file exports may include one.
    if (n.type === 'ExportAllDeclaration' && n.exportKind !== 'type') return true;
    if (n.type !== 'ExportNamedDeclaration' || n.exportKind === 'type') continue;
    for (const s of n.specifiers) names.add(s.exported.type === 'StringLiteral' ? s.exported.value : s.exported.name);
    const d = n.declaration;
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) eachNode(v.id as Node, x => x.type === 'Identifier' && names.add(x.name));
    else if ((d?.type === 'FunctionDeclaration' || d?.type === 'ClassDeclaration') && d.id) names.add(d.id.name);
  }
  return names.has('loader') || names.has('action');
}

/** A page named in a list of routes: <Route path="/about" element={<About />} /> or { path: '/about', component: About }. */
function readRouters(site: BlockSite, files: SourceFile[]): Map<string, Found[]> {
  const all = new Map<string, Found[]>();
  for (const f of files) {
    if (!CODE.test(f.path) || !/\bpath\b/.test(f.content) || !/[Rr]oute/.test(f.content)) continue;
    const root = program(f.content);
    if (!root) continue;
    const names = importedNames(f.content);
    eachNode(root, n => {
      let path: Node | null | undefined;
      let page: Node | null | undefined;
      if (n.type === 'JSXElement' && n.openingElement.name.type === 'JSXIdentifier' && n.openingElement.name.name === 'Route') {
        for (const a of n.openingElement.attributes) {
          if (a.type !== 'JSXAttribute') continue;
          if (a.name.name === 'path') path = a.value?.type === 'JSXExpressionContainer' ? a.value.expression : a.value;
          if (/^(?:element|component|Component)$/.test(String(a.name.name))) page = a.value;
        }
        if (n.children.some(c => c.type === 'JSXElement')) page = path === undefined ? undefined : page ?? n;
      } else if (n.type === 'ObjectExpression') {
        for (const p of n.properties) {
          if (p.type !== 'ObjectProperty') continue;
          const key = p.key.type === 'Identifier' ? p.key.name : p.key.type === 'StringLiteral' ? p.key.value : '';
          if (key === 'path') path = p.value;
          if (/^(?:element|component|Component)$/.test(key)) page = p.value;
          if (key === 'children') return;
        }
      }
      if (path?.type !== 'StringLiteral' || !page || /[:*]/.test(path.value)) return;
      const url = trimUrl('/' + path.value.replace(/^\/+/, ''));
      // The component named inside, when only one of them is a file of its own.
      const uses = new Map<string, [number, number][]>();
      eachNode(page, x => {
        if ((x.type !== 'JSXIdentifier' && x.type !== 'Identifier') || !names.has(x.name)) return;
        if (!site.resolve(f.path, names.get(x.name)!).length) return;
        uses.set(x.name, [...(uses.get(x.name) || []), [x.start!, x.end!]]);
      });
      // <Layout><About /></Layout>: the innermost one is the page.
      const last = [...uses].sort((p, q) => Math.max(...q[1].map(r => r[0])) - Math.max(...p[1].map(r => r[0])));
      const inner = uses.size > 1 ? [...uses].filter(([, r]) => r.length === 1) : last;
      const pick = inner.length ? inner.sort((p, q) => q[1][0][0] - p[1][0][0])[0] : last[0];
      if (!pick) return;
      const target = site.resolve(f.path, names.get(pick[0])!)[0];
      // <><Hero /><Services /><Contact /></>: a page made of sections right here. None of them is the page, and each may be on others too.
      if (beside(page, pick[1][0], x => uses.has(x)) && !namedAsPage(target, url)) return;
      all.set(url, [...(all.get(url) || []), { kind: 'list', file: target, prefix: '/', router: { file: f.path, node: [n.start!, n.end!], path: [path.start! + 1, path.end! - 1], text: path.value, name: pick[0], uses: pick[1] } }]);
    });
  }
  return all;
}

/** True when another of these components stands next to the one at this spot, and not around it. */
function beside(page: Node, at: [number, number], known: (name: string) => boolean): boolean {
  let found = false;
  eachNode(page, x => {
    if (x.type !== 'JSXElement' || x.openingElement.name.type !== 'JSXIdentifier' || !known(x.openingElement.name.name)) return;
    if (x.start! > at[0] || x.end! < at[1]) found = true;
  });
  return found;
}

/** True when a file is called a page: by its folder, by its own name, or by the address. */
function namedAsPage(file: string, url: string): boolean {
  const stem = file.split('/').pop()!.replace(/\.[^.]+$/, '').toLowerCase();
  return /(?:^|\/)(?:pages|views|screens|routes)\//i.test(file) || /page$/.test(stem) || stem === (url.split('/').pop() || 'home').replace(/-/g, '').toLowerCase();
}

/** Address -> file, for every page that a route list names exactly once. */
export function routerPages(site: BlockSite, files: SourceFile[]): Map<string, string> {
  return new Map([...readRouters(site, files)].filter(([, hits]) => hits.length === 1).map(([url, hits]) => [url, hits[0].file]));
}

function find(site: BlockSite, files: SourceFile[], address: string): Found | null {
  const url = trimUrl(address);
  const above = url.slice(0, url.lastIndexOf('/') + 1);
  const own = site.pages?.get(url);
  if (own) return POST.test(own) && files.some(f => f.path === own) ? { kind: 'post', file: own, prefix: above, named: true } : null;
  const route = site.pages ? undefined : routesFromFiles(files.map(f => f.path)).find(r => r.url === url);
  if (route && route.file !== 'index.html') return { kind: POST.test(route.file) ? 'post' : 'route', file: route.file, prefix: '/' };
  const listed = readRouters(site, files).get(url);
  if (listed?.length === 1) return listed[0];
  const slug = url.split('/').pop()!;
  if (!slug) return null;
  // A file known to make another page is not this one, however alike the two addresses end.
  const taken = new Set(site.pages?.values());
  const posts = files.filter(f => POST.test(f.path) && !taken.has(f.path) && (f.path.replace(/\.[^.]+$/, '').replace(/\/index$/, '').split('/').pop() === slug
    || new RegExp(`^slug:\\s*["']?/?(?:[\\w-]+/)*${slug.replace(/[^\w-]/g, '\\$&')}["']?\\s*$`, 'm').test(frontmatter(f.content)?.[1] || '')));
  return posts.length === 1 ? { kind: 'post', file: posts[0].path, prefix: above, named: !!site.pages } : null;
}

export function pageSource(site: BlockSite, files: SourceFile[], url: string): PageSource | null {
  const f = find(site, files, url);
  return f && { kind: f.kind, file: f.file, prefix: f.prefix };
}

/** The file for a post beside the one it starts from, named the way that one is. */
function newPostFile(file: string, from: string, slug: string, today: string): string {
  const dir = dirOf(file);
  const name = file.slice(dir.length);
  const stem = name.slice(0, name.lastIndexOf('.'));
  const ext = name.slice(stem.length);
  const last = from.split('/').pop();
  // blog/first/index.md and blog/first/first.md both keep a post in a folder of its own.
  if ((stem === 'index' || stem === last) && last && dir.endsWith(`/${last}/`)) return `${dir.slice(0, -last.length - 1)}${slug}/${stem === 'index' ? stem : slug}${ext}`;
  // 2026-01-31-first.md is shown at /first.
  return dir + (stem !== last && /^\d{4}-\d{2}-\d{2}-/.test(stem) ? today + '-' : '') + slug + ext;
}

/** The file a new address gets, following the way the copied page's own file is named. */
function newRouteFile(file: string, to: string): string {
  const parts = to.split('/').filter(Boolean);
  let m: RegExpExecArray | null;
  if ((m = /^((?:src\/)?app\/|src\/routes\/)(.*?)\/?((?:\+)?page\.[^/]+)$/.exec(file))) {
    const groups: string[] = [];
    for (const s of m[2].split('/')) {
      if (!/^\(.*\)$/.test(s)) break;
      groups.push(s);
    }
    return m[1] + [...groups, ...parts, m[3]].join('/');
  }
  if ((m = /^app\/routes\/(.+)\.([^./]+)$/.exec(file))) {
    const lead = /^(_[\w-]+\.)(?!index)/.exec(m[1])?.[1] ?? '';
    return `app/routes/${lead}${parts.join('.')}.${m[2]}`;
  }
  if ((m = /^((?:src\/|app\/)?pages\/)(.+)\.([^./]+)$/.exec(file))) {
    return /.\/index$/.test(m[2]) ? `${m[1]}${parts.join('/')}/index.${m[3]}` : `${m[1]}${parts.join('/')}.${m[3]}`;
  }
  throw new PageError('This page cannot be used as a starting point. Choose another one.');
}

const SPLIT = /\s+[|·•–—-]\s+/;

/** Give the copy its own name where the page spells its name out: for Google, and as the main heading. */
function rename(path: string, content: string, title: string): string {
  const entries = indexFile({ path, content });
  const edits = new Map<number, { entry: (typeof entries)[number]; newText: string }>();
  const put = (entry: (typeof entries)[number] | undefined, text: string) => entry && edits.set(entry.start, { entry, newText: text });
  if (POST.test(path)) {
    const head = frontmatter(content);
    const limit = head?.index === 0 ? head[0].length : 0;
    const t = entries.find(e => e.start < limit && e.attr === 'title');
    put(t, title);
    const h = /^#\s+\S.*$/m.exec(content.slice(limit));
    if (h) put(entries.find(e => e.start >= limit + h.index && e.end <= limit + h.index + h[0].length), title);
  } else {
    const t = entries.find(e => e.attr === 'title' && /metadata/i.test(e.hint || ''));
    const tag = /<title\b[^>]*>([\s\S]*?)<\/title>/.exec(content);
    const named = t || (tag && entries.find(e => e.start >= tag.index && e.end <= tag.index + tag[0].length));
    if (named) {
      const brand = named.text.split(SPLIT);
      const sep = SPLIT.exec(named.text)?.[0] ?? '';
      put(named, brand.length > 1 ? title + sep + brand.slice(1).join(sep) : title);
    }
    const h = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(content);
    const inside = h ? entries.filter(e => e.start >= h.index && e.end <= h.index + h[0].length && !/^(?:href|to|src)$/.test(e.attr || '')) : [];
    if (inside.length === 1) put(inside[0], title);
    // <h1>{heading}</h1>, with the words kept in a constant above.
    const held = h && /^\s*\{\s*(\w+)\s*\}\s*$/.exec(h[1]);
    const kept = held && new RegExp(`\\b(?:const|let)\\s+${held[1]}\\s*=\\s*(?=["'\`])`).exec(content);
    if (kept) {
      const at = kept.index + kept[0].length;
      put(entries.find(e => e.start >= at && e.start <= at + 1), title);
    }
    // <Layout title="…"> around the page, which is where many sites name it. Without a heading of its own, only the outermost tag counts.
    const wrap = h
      ? /<[A-Z][\w.]*\s[^<>]*?\btitle=(?:\{\s*)?["'`]/.exec(content.slice(0, h.index))
      : /(?:\breturn\s*\(?|=>\s*\(?|^---[^\S\n]*\n)\s*(?:<>\s*)?<[A-Z][\w.]*\s[^<>]*?\btitle=(?:\{\s*)?["'`]/m.exec(content);
    if (wrap) {
      const at = wrap.index + wrap[0].length;
      put(entries.find(e => e.start >= at - 1 && e.start <= at), title);
    }
  }
  return writeEntries(content, [...edits.values()]);
}

function pascal(text: string): string {
  const name = text.replace(/[^A-Za-z0-9]+(.)?/g, (_, c: string) => (c || '').toUpperCase());
  return (/^[A-Za-z]/.test(name) ? name[0].toUpperCase() + name.slice(1) : 'Page' + name);
}

export function copyPage(site: BlockSite, files: SourceFile[], from: string, to: string, title: string, today = new Date().toISOString().slice(0, 10)): CopiedPage {
  const url = trimUrl(to);
  if (!/^(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)+$/.test(url)) throw new PageError('Use small letters, numbers and dashes in the address.');
  if (/^\/(?:api|admin|pagemancer|site-admin)(?:\/|$)/.test(url)) throw new PageError('That address is set aside for something else. Choose another one.');
  const src = find(site, files, from);
  if (!src) throw new PageError('This page is put together by the site\'s code, so it cannot be copied here. Choose another one, or ask for a change.');
  if (find(site, files, url)) throw new PageError('A page with that address already exists. Change the address.');
  const content = site.read(src.file)!;
  const has = (path: string) => files.some(f => f.path === path);
  const oldUrl = trimUrl(from);
  const ownAddress = (text: string) => text.replace(/((?:canonical|\burl)["']?\s*[:=]\s*\{?\s*["'`](?:https?:\/\/[^/"'`]+)?)(\/[^"'`]*)(["'`])/g,
    (all, a: string, p: string, q: string) => (oldUrl !== '/' && trimUrl(p) === oldUrl ? a + url + q : all));
  const out: CopiedPage = { main: '', from: oldUrl, to: url, stands: {}, files: [], plain: '', title: title.trim(), day: today };

  if (src.router) {
    const r = src.router;
    const router = site.read(r.file)!;
    const ext = src.file.slice(src.file.lastIndexOf('.'));
    const stem = src.file.slice(src.file.lastIndexOf('/') + 1, -ext.length);
    const names = importedNames(router);
    const spec = names.get(r.name)!;
    if (stem === 'index' || spec.replace(/\.\w+$/, '').split('/').pop() !== stem) throw new PageError('This page is set up in a way that cannot be copied here. Choose another one, or ask for a change.');
    let name = pascal(url.split('/').pop()!);
    const free = (n: string) => !new RegExp(`\\b${n}\\b`).test(router) && !has(dirOf(src.file) + n + ext);
    for (let i = 2, base = name + 'Page'; !free(name); i++) name = i === 2 ? base : base + (i - 1);
    const path = dirOf(src.file) + name + ext;
    const fresh = spec.slice(0, spec.lastIndexOf('/') + 1) + name + (/\.\w+$/.exec(spec)?.[0] ?? '');
    const lines = router.split('\n');
    const q = spec.replace(/[^\w]/g, '\\$&');
    const at = lines.findIndex(l => new RegExp(`["']${q}["']`).test(l) && new RegExp(`\\b${r.name}\\b`).test(l));
    if (at < 0) throw new PageError('This page is set up in a way that cannot be copied here. Choose another one, or ask for a change.');
    let line: string;
    if (/^\s*import\b/.test(lines[at])) {
      const given = new RegExp(`\\{[^}]*?(?:\\b([\\w$]+)\\s+as\\s+)?\\b${r.name}\\b[^}]*\\}`).exec(lines[at]);
      const end = /;\s*$/.test(lines[at]) ? ';' : '';
      const mark = lines[at].includes(`"${spec}"`) ? '"' : "'";
      line = `import ${given ? `{ ${given[1] || r.name} as ${name} }` : name} from ${mark}${fresh}${mark}${end}`;
    } else line = lines[at].replace(new RegExp(`\\b${r.name}\\b`), name).replace(spec, fresh);
    const item = router.slice(...r.node);
    let copy = item;
    const spots = [...r.uses.map(([a, b]) => ({ a, b, text: name })), { a: r.path[0], b: r.path[1], text: r.text.startsWith('/') ? url : url.slice(1) }].sort((x, y) => y.a - x.a);
    for (const s of spots) copy = copy.slice(0, s.a - r.node[0]) + s.text + copy.slice(s.b - r.node[0]);
    const lead = /\s*$/.exec(router.slice(0, r.node[0]))![0];
    const gap = item.startsWith('{') ? ',' + (lead || ' ') : lead || '\n';
    const withRoute = router.slice(0, r.node[1]) + gap + copy + router.slice(r.node[1]);
    const done = withRoute.split('\n');
    done.splice(at + 1, 0, line);
    const next = done.join('\n');
    if (!program(next)) throw new PageError('This page is set up in a way that cannot be copied here. Choose another one, or ask for a change.');
    out.main = path;
    out.plain = ownAddress(content);
    out.files.push({ path: r.file, content: next, isNew: false });
  } else if (src.kind === 'post' && (src.named || src.prefix !== '/')) {
    // A header written as code can name the address in any way, and two pages cannot share one.
    if (src.named && !frontmatter(content) && /^\uFEFF?---[a-z]+[ \t]*\r?\n(?:(?!---).*\r?\n)*?.*\bpermalink\b/i.test(content)) throw new PageError('This page is set up in a way that cannot be copied here. Choose another one, or ask for a change.');
    if (!url.startsWith(src.prefix) || url.slice(src.prefix.length).includes('/')) throw new PageError(`The address has to start with ${src.prefix}.`);
    const slug = url.slice(src.prefix.length);
    out.main = src.named ? newPostFile(src.file, oldUrl, slug, today) : /\/index\.[^/]+$/.test(src.file)
      ? `${src.file.split('/').slice(0, -2).join('/')}/${slug}/${src.file.split('/').pop()}`
      : `${dirOf(src.file)}${slug}${src.file.slice(src.file.lastIndexOf('.'))}`;
    out.plain = moveImports(content, src.file, out.main);
  } else {
    out.main = newRouteFile(src.file, url);
    out.plain = ownAddress(moveImports(content, src.file, out.main));
    // SvelteKit keeps what a page loads in a file beside it.
    const beside = besidePage(src.file, files.map(f => f.path));
    for (const f of files) {
      if (!beside.includes(f.path)) continue;
      const path = dirOf(out.main) + f.path.slice(dirOf(src.file).length);
      out.files.push({ path, content: moveImports(f.content, f.path, path), isNew: true });
    }
  }
  if (POST.test(src.file)) {
    const head = frontmatter(out.plain);
    if (head?.index === 0) {
      const slug = url.split('/').pop()!;
      const fresh = head[0]
        .replace(/^((?:date|pubDate|publishDate|publishedAt|published):\s*)(["']?)\d{4}-\d{2}-\d{2}[^"'\n\r]*\2/gm, (_, k: string, q: string) => `${k}${q}${today}${q}`)
        // An address the post gives itself. Two pages with the same one would stop the site from building.
        .replace(/^(permalink:[ \t]*)(["']?)([^"'\n\r{]*?)\2[ \t]*$/m, (all, k: string, q: string, at: string) => (src.named && trimUrl(at.replace(/^(?!\/)/, '/').replace(/\/index\.html$/, '/')) === oldUrl
          ? k + q + url + (/\/index\.html$/.exec(at)?.[0] ?? (at.endsWith('/') ? '/' : '')) + q : all))
        .replace(/^(slug:\s*["']?)(\/?(?:[\w-]+\/)*)[\w-]+(["']?)/m, (_, a: string, p: string, q: string) => a + p + slug + q)
        .replace(/^(?:updated|updatedAt|updatedDate|lastmod):.*\r?\n/gm, '');
      out.plain = fresh + out.plain.slice(head[0].length);
    }
  }
  if (has(out.main)) throw new PageError('A page with that address already exists. Change the address.');
  out.stands[src.file] = out.main;
  out.files.unshift({ path: out.main, content: rename(out.main, out.plain, title.trim()), isNew: true });
  return out;
}

/** Everything that has to change for a page to be gone. Files shared with other pages are left alone. */
export function removePage(site: BlockSite, files: SourceFile[], url: string): { path: string; content?: string; delete?: boolean }[] {
  if (trimUrl(url) === '/') throw new PageError('The home page cannot be deleted.');
  const src = find(site, files, url);
  if (!src) throw new PageError('This page is put together by the site\'s code, so it cannot be deleted here. Ask for a change instead.');
  if (!src.router) {
    return [src.file, ...besidePage(src.file, files.map(f => f.path))].map(path => ({ path, delete: true }));
  }
  const r = src.router;
  const router = site.read(r.file)!;
  const lead = /\s*$/.exec(router.slice(0, r.node[0]))![0];
  let next = router.slice(0, r.node[0] - lead.length) + router.slice(r.node[1]);
  if (router[r.node[0]] === '{') next = router.slice(0, r.node[0] - lead.length) + router.slice(r.node[1]).replace(/^\s*,/, '');
  // An import nobody uses any more can stop a strict build.
  const left = next.match(new RegExp(`\\b${r.name}\\b`, 'g'))?.length ?? 0;
  const spec = importedNames(router).get(r.name)!;
  const mentions = spec.split(/\W/).filter(x => x === r.name).length;
  if (left <= 1 + mentions) {
    next = next.replace(new RegExp(`^[ \\t]*(?:import\\s+(?:\\{\\s*)?${r.name}(?:\\s*\\})?\\s+from|const\\s+${r.name}\\s*=)[^\\n]*\\n`, 'm'), '');
  }
  if (!program(next)) throw new PageError('This page is set up in a way that cannot be deleted here. Ask for a change instead.');
  const users = site.usedBy(src.file).filter(f => f !== r.file);
  return [{ path: r.file, content: next }, ...(users.length || new RegExp(`["']${spec.replace(/[^\w]/g, '\\$&')}["']`).test(next) ? [] : [{ path: src.file, delete: true }])];
}
