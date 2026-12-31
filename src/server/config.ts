import type { SiteConfig } from './types.ts';

export const DEFAULT_BLOCKED = [
  'googletagmanager.com',
  'google-analytics.com',
  'connect.facebook.net',
  'static.hotjar.com',
  'clarity.ms',
  'plausible.io',
  'cdn.segment.com',
  'snap.licdn.com',
  'analytics.tiktok.com',
];

export function normalizeConfig(raw: Partial<SiteConfig> & Record<string, unknown>): SiteConfig {
  const brand = (raw.brand || {}) as Partial<SiteConfig['brand']>;
  const editor = (raw.editor || {}) as Partial<SiteConfig['editor']>;
  const git = (raw.git || {}) as Partial<SiteConfig['git']>;
  const root = cleanDir(String(raw.root ?? '.'));
  const cfg: SiteConfig = {
    siteName: String(raw.siteName || 'Website'),
    root,
    pages: arr(raw.pages, ['**/*.html']),
    exclude: arr(raw.exclude, []),
    mediaDir: cleanDir(String(raw.mediaDir ?? 'images')),
    mediaExtraDirs: arr(raw.mediaExtraDirs, []).map(cleanDir),
    cleanUrls: raw.cleanUrls !== false,
    liveUrl: String(raw.liveUrl || '').replace(/\/+$/, ''),
    sitemap: typeof raw.sitemap === 'string' ? raw.sitemap : raw.sitemap !== false,
    basePath: '/' + String(raw.basePath || 'site-admin').replace(/^\/+|\/+$/g, ''),
    storage: (raw.storage as SiteConfig['storage']) || { type: 'local' },
    // With GitHub storage the sign-ins live on a branch of the same repository unless the settings say otherwise.
    // A host without a disk always works this way, so an invite made on the command line has to land in the same place.
    state: (raw.state as SiteConfig['state']) || ((raw.storage as SiteConfig['storage'] | undefined)?.type === 'github' ? { type: 'branch' } : { type: 'file' }),
    brand: {
      name: String(brand.name || ''),
      url: String(brand.url || ''),
      logo: String(brand.logo || ''),
      accent: /^#[0-9a-f]{6}$/i.test(String(brand.accent || '')) ? String(brand.accent) : '',
      supportEmail: String(brand.supportEmail || ''),
    },
    editor: {
      structure: editor.structure !== false,
      pages: editor.pages !== false,
      seo: editor.seo !== false,
      media: editor.media !== false,
    },
    blockInEditor: arr(raw.blockInEditor, DEFAULT_BLOCKED),
    webhook: String(raw.webhook || ''),
    git: { pushCodeUpdates: git.pushCodeUpdates === true, publishedWith: git.publishedWith !== false },
    collections: Array.isArray(raw.collections)
      ? (raw.collections as any[]).map((c) => ({ name: String(c.name || c.dir), dir: cleanDir(String(c.dir || '')), template: String(c.template || '') }))
      : [],
  };
  if (cfg.storage.type === 'github') {
    if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.storage.repo || '')) throw new Error('storage.repo must look like "owner/name"');
    if (!cfg.storage.branch) cfg.storage.branch = 'main';
    if (cfg.state.type === 'branch' && (cfg.state.branch || 'site-admin-state') === cfg.storage.branch) {
      throw new Error('Keep sign-ins on a separate branch from the published site.');
    }
  }
  return cfg;
}

/** The closest of the known names when a typed one is a slip of up to two letters. */
export function nearest(word: string, known: readonly string[]): string | undefined {
  const a = word.toLowerCase();
  let best: string | undefined;
  let bestD = 3;
  for (const k of known) {
    const b = k.toLowerCase();
    if (Math.abs(a.length - b.length) > 2) continue;
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    if (row[b.length] < bestD) {
      bestD = row[b.length];
      best = k;
    }
  }
  return best;
}

type Check = 'string' | 'boolean' | 'strings' | 'boolean or string' | readonly string[];
const TOP: Record<string, Check | 'storage' | 'state' | 'editor' | 'brand' | 'git' | 'collections'> = {
  siteName: 'string', root: 'string', kind: ['source', 'html'], sourceDirs: 'strings', pages: 'strings', exclude: 'strings',
  collections: 'collections', mediaDir: 'string', mediaExtraDirs: 'strings', cleanUrls: 'boolean', liveUrl: 'string',
  sitemap: 'boolean or string', basePath: 'string', storage: 'storage', state: 'state', editor: 'editor', brand: 'brand',
  blockInEditor: 'strings', webhook: 'string', allowedOrigins: 'strings', git: 'git',
};
const HUB: Record<string, Check> = { origins: 'strings', tokenEnv: 'string', setupCodeEnv: 'string' };
const EDITOR: Record<string, Check> = { structure: 'boolean', pages: 'boolean', seo: 'boolean', media: 'boolean' };
const GIT: Record<string, Check> = { pushCodeUpdates: 'boolean', publishedWith: 'boolean' };
const BRAND: Record<string, Check> = { name: 'string', url: 'string', logo: 'string', accent: 'string', supportEmail: 'string' };

function plain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Check a settings file before it is used, so a slip stops with a sentence that names it instead of being ignored.
 * Storage and sign-in stores made in code are passed as modules, never named in this file.
 */
export function validateConfig(raw: unknown, file = 'site-admin.config.json', o: { hub?: boolean } = {}): void {
  const fail = (what: string): never => {
    throw new Error(`${file}: ${what} See docs/settings.md.`);
  };
  const oneOf = (list: readonly string[]) => list.map((x) => `"${x}"`).join(' or ');
  const value = (path: string, v: unknown, check: Check) => {
    if (check === 'string' && typeof v !== 'string') fail(`"${path}" must be text in quotes.`);
    if (check === 'boolean' && typeof v !== 'boolean') fail(`"${path}" must be true or false.`);
    if (check === 'boolean or string' && typeof v !== 'boolean' && typeof v !== 'string') fail(`"${path}" must be true, false or text in quotes.`);
    if (check === 'strings' && !(Array.isArray(v) && v.every((x) => typeof x === 'string'))) fail(`"${path}" must be a list of text values, such as ["one", "two"].`);
    if (Array.isArray(check) && !check.includes(v as string)) fail(`"${path}" must be ${oneOf(check)}.`);
  };
  const keys = (path: string, obj: Record<string, unknown>, known: Record<string, unknown>, each: (key: string, v: unknown) => void) => {
    for (const [key, v] of Object.entries(obj)) {
      // Notes and editor hints, such as "_comment" and "$schema".
      if (/^[_$]/.test(key)) continue;
      const name = path ? `${path}.${key}` : key;
      if (!(key in known)) {
        const close = nearest(key, Object.keys(known));
        fail(`"${name}" is not a setting.${close ? ` Did you mean "${path ? `${path}.${close}` : close}"?` : ''}`);
      }
      each(key, v);
    }
  };
  const group = (path: string, v: unknown, known: Record<string, Check>) => {
    if (!plain(v)) return fail(`"${path}" must be a group of settings between { and }.`);
    keys(path, v, known, (key, x) => value(`${path}.${key}`, x, known[key]));
  };
  if (!plain(raw)) return fail('the settings must be one group between { and }.');
  const top = o.hub ? { ...TOP, ...HUB } : TOP;
  keys('', raw, top, (key, v) => {
    const check = top[key];
    if (check === 'editor') group(key, v, EDITOR);
    else if (check === 'brand') group(key, v, BRAND);
    else if (check === 'git') group(key, v, GIT);
    else if (check === 'storage') {
      // A group with no type has always meant this checkout, so it still does.
      if (!plain(v) || (v.type !== undefined && v.type !== 'local' && v.type !== 'github')) return fail('"storage.type" must be "local" or "github".');
      if (v.type === 'github') {
        group(key, v, { type: 'string', repo: 'string', branch: 'string', apiUrl: 'string' });
        if (!/^[\w.-]+\/[\w.-]+$/.test(String(v.repo ?? ''))) fail('"storage.repo" must look like "owner/name".');
      } else group(key, v, { type: 'string', remote: 'string', branch: 'string', ...(o.hub ? { dir: 'string' } : {}) });
    } else if (check === 'state') {
      if (!plain(v) || (v.type !== undefined && v.type !== 'file' && v.type !== 'branch')) return fail('"state.type" must be "file" or "branch".');
      group(key, v, v.type === 'branch' ? { type: 'string', branch: 'string' } : { type: 'string', dir: 'string' });
    } else if (check === 'collections') {
      if (!Array.isArray(v)) return fail('"collections" must be a list, such as [{ "name": "Blog posts", "dir": "post" }].');
      v.forEach((c, i) => {
        // The folder stands in for a missing name, as it always has.
        if (!plain(c) || ![c.name, c.dir].some((x) => typeof x === 'string' && x.trim())) return fail(`"collections[${i}]" must be a group with a "name", such as { "name": "Blog posts", "dir": "post" }.`);
        for (const k of ['name', 'dir', 'template']) if (c[k] !== undefined) value(`collections[${i}].${k}`, c[k], 'string');
      });
    } else value(key, v, check);
  });
}

function arr(v: unknown, fallback: string[]): string[] {
  return Array.isArray(v) ? v.map(String) : fallback;
}

function cleanDir(d: string): string {
  const s = d.replace(/\\/g, '/').replace(/^\.?\/+|\/+$/g, '');
  return s === '' || s === '.' ? '' : s;
}

/** Turn a simple glob (** , * and ?) into a RegExp. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matcher(patterns: string[]): (path: string) => boolean {
  const res = patterns.map(globToRegExp);
  return (p) => res.some((r) => r.test(p));
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|svg|ico)$/i;
const FILE_EXT = /\.(png|jpe?g|webp|gif|avif|svg|ico|pdf|mp3|mp4|webm|wav|ogg|woff2?)$/i;

export function isImagePath(p: string): boolean {
  return IMAGE_EXT.test(p);
}

export function isMediaPath(p: string): boolean {
  return FILE_EXT.test(p);
}

/** A path people may write through the admin: a page, or a media file. Never code or config. */
export function classifyPath(cfg: SiteConfig, path: string): 'page' | 'media' | null {
  if (!safeRelative(path)) return null;
  const isExcluded = matcher(cfg.exclude);
  if (isExcluded(path)) return null;
  // The admin's own page can sit among the site's files. It is never a page to edit.
  if ([cfg.basePath.slice(1), 'site-admin', 'pagemancer'].some((d) => path.startsWith(d + '/'))) return null;
  if (/\.html?$/i.test(path)) return matcher(cfg.pages)(path) ? 'page' : null;
  if (isMediaPath(path)) return 'media';
  return null;
}

export function safeRelative(path: string): boolean {
  if (!path || path.length > 300) return false;
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  const parts = path.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..' || p.startsWith('.git'))) return false;
  if (parts.some((p) => p.startsWith('.'))) return false;
  return true;
}

/** The address a page is served on. */
export function pageUrl(cfg: SiteConfig, path: string): string {
  let p = '/' + path;
  if (/(^|\/)index\.html?$/i.test(path)) p = p.replace(/index\.html?$/i, '');
  else if (cfg.cleanUrls) p = p.replace(/\.html?$/i, '');
  return p;
}
