/** Looks at a project folder and works out what kind of site it is, so setup needs no questions. */
import { parse } from '@babel/parser';
import type { ObjectExpression } from '@babel/types';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { join } from 'node:path';
import { eleventyFolders, eleventyPages, eleventyReads } from '../engine/eleventy.ts';
import { eleventySettings } from '../server/built-pages.ts';

export interface Detected {
  /** What the site is built with, in plain words. */
  framework: 'html' | 'next' | 'astro' | 'vite' | 'sveltekit' | 'nuxt' | 'remix' | 'gatsby' | 'eleventy' | 'other';
  label: string;
  /** "html": pages are HTML files. "source": pages are built from code. */
  kind: 'html' | 'source';
  /** Folder that holds the pages (html) or "." (source). */
  root: string;
  sourceDirs: string[];
  mediaDir: string;
  cleanUrls: boolean;
  host: 'vercel' | 'netlify' | 'cloudflare' | 'server' | 'unknown';
  /** owner/name on GitHub when the folder has such a remote. */
  repo: string;
  branch: string;
  collections: { name: string; dir: string; template: string }[];
  exclude: string[];
  /** Address of the local dev server for source sites. */
  dev: string;
  siteName: string;
}

function has(dir: string, p: string): boolean {
  return existsSync(join(dir, p));
}

function json(dir: string, p: string): any {
  try {
    return JSON.parse(readFileSync(join(dir, p), 'utf8'));
  } catch {
    return null;
  }
}

function git(dir: string, args: string[]): string {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function firstDir(dir: string, names: string[]): string {
  for (const n of names) {
    try {
      if (statSync(join(dir, n)).isDirectory()) return n;
    } catch {
      /* next */
    }
  }
  return '';
}

function titleOf(file: string): string {
  try {
    const m = /<title[^>]*>([^<]+)<\/title>/i.exec(readFileSync(file, 'utf8'));
    if (!m) return '';
    return m[1].split(/\s[|·–-]\s/)[0].trim().slice(0, 60);
  } catch {
    return '';
  }
}

// Read a literal server.port without executing the project's configuration.
function vitePort(dir: string): number | undefined {
  for (const ext of ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts']) {
    const file = join(dir, 'vite.config.' + ext);
    if (!existsSync(file)) continue;
    try {
      const body = parse(readFileSync(file, 'utf8'), { sourceType: 'module', plugins: ['typescript'] }).program.body;
      const exp = body.find((node) => node.type === 'ExportDefaultDeclaration');
      const value = exp?.declaration;
      let config = value?.type === 'CallExpression' && value.callee.type === 'Identifier' && value.callee.name === 'defineConfig'
        ? value.arguments[0] : value;
      // defineConfig(({ mode }) => ({ ... })), as Lovable writes it: the object the function hands back.
      if (config?.type === 'ArrowFunctionExpression' || config?.type === 'FunctionExpression') {
        const body = config.body;
        config = body.type === 'BlockStatement' ? body.body.flatMap((s) => (s.type === 'ReturnStatement' && s.argument ? [s.argument] : [])).pop() : body;
      }
      if (config?.type !== 'ObjectExpression') return;
      const server = property(config, 'server');
      if (server?.type !== 'ObjectExpression') return;
      const port = property(server, 'port');
      if (port?.type === 'NumericLiteral' && Number.isInteger(port.value) && port.value > 0 && port.value <= 65535) return port.value;
    } catch {
      // Dynamic or unfamiliar configuration: keep the usual port.
    }
    return;
  }
}

function property(obj: ObjectExpression, key: string) {
  for (const prop of [...obj.properties].reverse()) {
    if (prop.type === 'SpreadElement' || prop.computed) return;
    if ((prop.key.type === 'Identifier' && prop.key.name === key) || (prop.key.type === 'StringLiteral' && prop.key.value === key)) {
      return prop.type === 'ObjectProperty' ? prop.value : undefined;
    }
  }
}

/** The places an Eleventy site keeps its wording: the usual folders, and the ones its own settings name. */
function eleventyDirs(dir: string): string[] {
  const usual = ['src', 'content', '_includes', '_data', 'pages', 'posts'];
  const { config, pkg, ignore } = eleventySettings(dir) ?? { config: '', pkg: '', ignore: '' };
  const site = eleventyFolders(config, pkg);
  if (site.input === null) return usual;
  if (site.input) return [...new Set([...usual, site.input, ...site.parts])].filter((d, _, all) => !all.some((o) => d.startsWith(o + '/') && has(dir, o)));
  // The pages sit at the top of the project, among files that are no part of the site: name the ones that make pages.
  const files: { path: string; content: string }[] = [];
  const queue = [''];
  for (const at of queue) {
    let here: Dirent[] = [];
    try {
      here = readdirSync(join(dir, at), { withFileTypes: true });
    } catch {
      /* a folder this account may not open */
    }
    for (const f of here) {
      const path = at + f.name;
      if (f.name.startsWith('.') || f.name === 'node_modules' || path === site.output || files.length >= 5000) continue;
      if (f.isDirectory()) queue.push(path + '/');
      else if (f.isFile() && eleventyReads(path) && statSync(join(dir, path)).size < 1_500_000) files.push({ path, content: readFileSync(join(dir, path), 'utf8') });
    }
  }
  const tops = eleventyPages(files, site, ignore).routes.map((r) => r.file.split('/')[0]);
  return [...new Set([...usual, ...site.parts, ...tops])];
}

export function detect(dir: string): Detected {
  const pkg = json(dir, 'package.json') || {};
  const deps: Record<string, string> = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const d = (name: string) => name in deps;
  const out: Detected = {
    framework: 'html',
    label: 'HTML pages',
    kind: 'html',
    root: '.',
    sourceDirs: [],
    mediaDir: 'images',
    cleanUrls: true,
    host: 'unknown',
    repo: '',
    // The branch the host publishes from: the repository's main one, not whichever is checked out right now.
    branch: git(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '') || git(dir, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main',
    dev: '',
    siteName: '',
    collections: [],
    exclude: [],
  };

  const remote = git(dir, ['remote', 'get-url', 'origin']);
  const gh = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote);
  if (gh) out.repo = gh[1];

  if (has(dir, 'vercel.json') || has(dir, '.vercel')) out.host = 'vercel';
  else if (has(dir, 'netlify.toml') || has(dir, '.netlify')) out.host = 'netlify';
  else if (has(dir, 'wrangler.toml') || has(dir, 'wrangler.jsonc') || has(dir, 'wrangler.json')) out.host = 'cloudflare';
  else if (has(dir, 'Dockerfile') || has(dir, 'Caddyfile') || has(dir, 'docker-compose.yml') || has(dir, 'nginx.conf')) out.host = 'server';

  const source = (framework: Detected['framework'], label: string, dirs: string[], dev: string) => {
    out.framework = framework;
    out.label = label;
    out.kind = 'source';
    out.sourceDirs = dirs.filter((x) => has(dir, x));
    out.mediaDir = firstDir(dir, ['public/images', 'public/img', 'public', 'static', 'src/assets']) || 'public';
    // A port named in the project's own start command wins over the framework's usual one.
    const script = String((pkg.scripts || {}).dev || (pkg.scripts || {}).start || '');
    const port = /(?:--port|-p)[ =](\d{2,5})/.exec(script) || /\bPORT=(\d{2,5})/.exec(script);
    const number = port?.[1] ?? (framework === 'vite' || framework === 'sveltekit' ? vitePort(dir) : undefined);
    out.dev = number ? dev.replace(/:\d+$/, `:${number}`) : dev;
  };
  if (d('next')) source('next', 'Next.js', ['app', 'src', 'pages', 'components', 'content', 'lib', 'data', 'messages'], 'http://localhost:3000');
  else if (d('astro')) source('astro', 'Astro', ['src', 'content'], 'http://localhost:4321');
  else if (d('@sveltejs/kit')) source('sveltekit', 'SvelteKit', ['src', 'content'], 'http://localhost:5173');
  else if (d('nuxt')) source('nuxt', 'Nuxt', ['app', 'pages', 'components', 'layouts', 'content', 'src'], 'http://localhost:3000');
  else if (d('@remix-run/react') || d('@react-router/dev')) source('remix', 'Remix', ['app', 'content'], 'http://localhost:5173');
  else if (d('gatsby')) source('gatsby', 'Gatsby', ['src', 'content'], 'http://localhost:8000');
  else if (d('@11ty/eleventy')) source('eleventy', 'Eleventy', eleventyDirs(dir), 'http://localhost:8080');
  else if (d('vite')) source('vite', d('react') ? 'Vite and React' : d('vue') ? 'Vite and Vue' : d('svelte') ? 'Vite and Svelte' : 'Vite', ['src', 'index.html', 'content'], 'http://localhost:5173');
  else {
    const root = ['.', 'site', 'public', 'www', 'docs', 'dist', 'build', 'src'].find((r) => has(dir, join(r, 'index.html')));
    if (root) out.root = root;
    else {
      // No home page at a usual place: take the folder that holds the most HTML files.
      let best = { dir: '.', n: 0 };
      for (const name of ['.', ...safeList(dir)]) {
        const n = safeList(join(dir, name)).filter((f) => f.endsWith('.html')).length;
        if (n > best.n) best = { dir: name, n };
      }
      out.root = best.dir;
      if (!best.n) {
        out.framework = 'other';
        out.label = 'a kind of site this tool does not recognise';
      }
    }
    const siteDir = join(dir, out.root);
    // The hosting setup may live beside the pages instead of at the top of the project.
    if (out.host === 'unknown' || out.host === 'server') {
      if (has(siteDir, 'vercel.json') || has(siteDir, '.vercel')) out.host = 'vercel';
      else if (has(siteDir, 'netlify.toml')) out.host = 'netlify';
    }
    out.mediaDir = firstDir(siteDir, ['images', 'img', 'assets/images', 'assets/img', 'media', 'uploads', 'assets']) || 'images';
    const v = json(dir, 'vercel.json') || json(siteDir, 'vercel.json');
    if (v && typeof v.cleanUrls === 'boolean') out.cleanUrls = v.cleanUrls;
    else {
      // Do the pages link to each other with or without ".html"?
      try {
        const home = readFileSync(join(siteDir, 'index.html'), 'utf8');
        const withExt = (home.match(/href="[^":#?]+\.html[#?"]/g) || []).length;
        const without = (home.match(/href="\/?[a-z0-9][a-z0-9/_-]*"/gi) || []).length;
        out.cleanUrls = without >= withExt;
      } catch {
        /* keep the default */
      }
    }
    out.siteName = titleOf(join(siteDir, 'index.html'));
    // Folders full of pages are usually posts or articles: offer them as a group that can grow.
    const NAMES: Record<string, string> = { post: 'Blog posts', posts: 'Blog posts', blog: 'Blog posts', articles: 'Articles', insights: 'Articles', news: 'News', events: 'Events', services: 'Services', projects: 'Projects', 'case-studies': 'Case studies', team: 'Team' };
    for (const name of safeList(siteDir)) {
      const pages = safeList(join(siteDir, name)).filter((f) => f.endsWith('.html') && f !== 'index.html');
      if (pages.length >= 3) out.collections.push({ name: NAMES[name.toLowerCase()] || name.replace(/[-_]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase()), dir: name, template: '' });
    }
    // Pieces of a page kept as their own file (a shared footer, a template) are not pages.
    for (const f of safeList(siteDir).filter((x) => x.endsWith('.html'))) {
      try {
        if (!/<html[\s>]/i.test(readFileSync(join(siteDir, f), 'utf8').slice(0, 4000))) out.exclude.push(f);
      } catch {
        /* unreadable: leave it */
      }
    }
  }
  if (!out.siteName) out.siteName = String(pkg.name || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  return out;
}

export const BUILT_PAGES = 'These pages look like they are made by a build step. Edits made here are replaced the next time the site is built.';

/**
 * True when the HTML pages found are most likely the output of a build: they sit in a folder that build tools
 * write to, and the project has a build script or a site generator's own file. A hand-written public/index.html
 * looks the same from here, so this is only ever a warning.
 */
export function builtOutput(dir: string, site: Detected): boolean {
  if (site.framework !== 'html' || !['public', 'dist', 'build', '_site', 'out'].includes(site.root)) return false;
  if (typeof json(dir, 'package.json')?.scripts?.build === 'string') return true;
  if (['hugo.toml', 'hugo.yaml', '_config.yml', '.eleventy.js'].some((f) => has(dir, f))) return true;
  if (has(dir, 'config.toml') && firstDir(dir, ['themes'])) return true;
  return safeList(dir).some((f) => f.startsWith('eleventy.config.'));
}

/**
 * The folder whose HTML pages are edited: the one the settings name when there are settings, written one way
 * ("./dist/" is "dist"), and the one found otherwise. null when the settings say the site is edited in its code.
 */
export function htmlRoot(site: Detected, saved?: Record<string, unknown> | null): string | null {
  if (!saved) return site.root;
  if (saved.kind === 'source') return null;
  return String(saved.root ?? '.').replace(/\\/g, '/').replace(/^(\.\/+)+|\/+$/g, '') || '.';
}

/** True when the pages that are edited look like the output of a build. The same answer for start, doctor and setup. */
export function builtPages(dir: string, site: Detected, saved?: Record<string, unknown> | null): boolean {
  if (!saved) return builtOutput(dir, site);
  const root = htmlRoot(site, saved);
  return root !== null && builtOutput(dir, { ...site, framework: 'html', root });
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => !f.startsWith('.') && f !== 'node_modules');
  } catch {
    return [];
  }
}
