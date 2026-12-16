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
