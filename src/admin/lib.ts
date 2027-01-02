/** Facts worked out from the list of pages: where files are used, and what needs attention. */
import { changedWords, plainText } from '../engine/merge.ts';
import type { PageInfo, Site } from './api.ts';

/**
 * Where links to the site's own pages start. An editor that runs on a developer's own computer
 * links to the site on that computer, never to a saved address of the live one.
 */
/** Whether this person may change a page's title, summary and other Google and sharing settings. The site refuses them from anyone else. */
export function seoAllowed(boot: { user?: { role?: string } | null; editor: { seo: boolean } } | null | undefined): boolean {
  return !!boot && (boot.user?.role === 'owner' || boot.editor.seo);
}

export function siteBase(boot: { local?: boolean; liveUrl?: string }): string {
  return boot.local ? '' : boot.liveUrl || '';
}

/** What to say above the list of pages about the ones that are missing from it because they are not saved as UTF-8. */
export function unreadableSaid(files: string[]): string {
  const names = files.join(', ');
  return files.length === 1
    ? `1 page can't be edited here because it isn't saved as UTF-8: ${names}. Save it as UTF-8 and it will appear.`
    : `${files.length} pages can't be edited here because they aren't saved as UTF-8: ${names}. Save them as UTF-8 and they will appear.`;
}

export function pageName(p: PageInfo): string {
  return p.h1 || p.title || p.path;
}

/** Turn an address written in a page into a path inside the site folder. null for outside addresses. */
export function resolveRef(pagePath: string, ref: string): string | null {
  const r = (ref || '').trim();
  if (!r || /^(#|mailto:|tel:|sms:|javascript:|data:|blob:)/i.test(r)) return null;
  try {
    const u = new URL(r, `https://site.invalid/${pagePath}`);
    if (u.host !== 'site.invalid') return null;
    return decodeURIComponent(u.pathname.replace(/^\/+/, ''));
  } catch {
    return null;
  }
}

/** Which pages use each file. Keys are file paths. */
export function mediaUsage(site: Site): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (file: string | null, page: string) => {
    if (!file) return;
    const list = out.get(file) || [];
    if (!list.includes(page)) list.push(page);
    out.set(file, list);
  };
  for (const p of site.pages) {
    for (const im of p.images) add(resolveRef(p.path, im.src), p.path);
    for (const l of p.links) add(resolveRef(p.path, l), p.path);
    if (p.ogImage) add(resolveRef(p.path, p.ogImage), p.path);
  }
  return out;
}

export type IssueKind = 'no-title' | 'long-title' | 'no-description' | 'long-description' | 'no-alt' | 'broken-link' | 'broken-image' | 'no-social-image';

export interface Issue {
  page: string;
  kind: IssueKind;
  text: string;
  /** How many times it happens on the page. */
  count: number;
}

export const ISSUE_LABEL: Record<IssueKind, string> = {
  'no-title': 'No page title',
  'long-title': 'Title is too long for Google',
  'no-description': 'No description for Google',
  'long-description': 'Description is too long',
  'no-alt': 'Images without a description',
  'broken-link': 'Links that go nowhere',
  'broken-image': 'Images that are missing',
  'no-social-image': 'No image for sharing',
};

export function findIssues(site: Site, basePath = '/pagemancer'): Issue[] {
  const out: Issue[] = [];
  const pagePaths = new Set(site.pages.map((p) => p.path));
  const files = new Set(site.media.map((m) => m.path));
  const isPage = (path: string): boolean => {
    const clean = path.replace(/\/+$/, '');
    return pagePaths.has(path) || pagePaths.has(`${clean}.html`) || pagePaths.has(clean ? `${clean}/index.html` : 'index.html') || (path === '' && pagePaths.has('index.html'));
  };
  for (const p of site.pages) {
    if (p.noindex) continue;
    if (!p.title) out.push({ page: p.path, kind: 'no-title', text: 'Add a title so Google and browser tabs show a name.', count: 1 });
    else if (p.title.length > 65) out.push({ page: p.path, kind: 'long-title', text: `The title is ${p.title.length} characters. Google cuts it off after about 60.`, count: 1 });
    if (!p.description) out.push({ page: p.path, kind: 'no-description', text: 'Add one or two sentences that Google can show under the title.', count: 1 });
    else if (p.description.length > 170) out.push({ page: p.path, kind: 'long-description', text: `The description is ${p.description.length} characters. Google cuts it off after about 160.`, count: 1 });
    const noAlt = p.images.filter((i) => i.alt === null).length;
    if (noAlt) out.push({ page: p.path, kind: 'no-alt', text: `${noAlt} image${noAlt === 1 ? ' has' : 's have'} no description for screen readers and Google.`, count: noAlt });
    let brokenLinks = 0;
    for (const l of p.links) {
      const path = resolveRef(p.path, l.split('#')[0].split('?')[0]);
      if (path === null) continue;
      if (path.startsWith('api/') || `/${path}`.startsWith(basePath)) continue;
      const looksLikePage = !/\.[a-z0-9]{2,5}$/i.test(path) || /\.html?$/i.test(path);
      if (looksLikePage ? !isPage(path) : /\.(png|jpe?g|webp|gif|avif|svg|pdf)$/i.test(path) && !files.has(path)) brokenLinks++;
    }
    if (brokenLinks) out.push({ page: p.path, kind: 'broken-link', text: `${brokenLinks} link${brokenLinks === 1 ? ' points' : 's point'} to a page or file that does not exist.`, count: brokenLinks });
    let brokenImages = 0;
    for (const im of p.images) {
      const path = resolveRef(p.path, im.src);
      if (path !== null && /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(path) && !files.has(path)) brokenImages++;
    }
    if (brokenImages) out.push({ page: p.path, kind: 'broken-image', text: `${brokenImages} image${brokenImages === 1 ? ' is' : 's are'} missing from the site's files.`, count: brokenImages });
  }
  return out;
}

/** A readable name for an address on the site: "/" is the home page, "/about-us" is "About us". */
export function pageTitle(url: string): string {
  const path = url.split(/[?#]/)[0].replace(/\/+$/, '');
  if (!path) return 'Home page';
  let last = path.split('/').pop() || '';
  try {
    last = decodeURIComponent(last);
  } catch {
    /* shown as it is */
  }
  const words = last.replace(/\.(html?|php)$/i, '').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : path;
}

/** The name of a page: what it calls itself when the site says so, or else a name made from its address. */
export function routeTitle(url: string, routes?: readonly { url: string; title?: string }[]): string {
  const path = url.split(/[?#]/)[0].replace(/\/+$/, '') || '/';
  return routes?.find((r) => r.url === path)?.title || pageTitle(url);
}

/** A readable name for a code file: "components/Hero.tsx" is "Hero", "app/about/page.tsx" is "About page". */
export function fileLabel(path: string): string {
  const parts = path.split('/');
  const file = parts.pop() || path;
  let stem = file.replace(/\.[a-z0-9]+$/i, '');
  if (/[\[\]$]/.test(path)) {
    const section = parts.filter(p => !/^(src|app|pages|routes|content|\(.*\))$/.test(p) && !/[\[\]$]/.test(p)).pop();
    return section ? `${pageTitle(section)} template` : 'Shared template';
  }
  if (/^(page|index|layout|\+page|\+layout|route)$/i.test(stem)) {
    const folder = parts.filter((p) => !/^(src|app|pages|routes|content|\(.*\))$/.test(p)).pop();
    const kind = /layout/i.test(stem) ? 'Shared layout' : 'page';
    if (kind === 'Shared layout') return folder ? `${pageTitle(folder)} layout` : 'Shared layout';
    return folder ? `${pageTitle(folder)} page` : 'Home page';
  }
  stem = stem.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').trim();
  return stem ? stem[0].toUpperCase() + stem.slice(1) : file;
}

/**
 * The file in the site's code behind a picture address the page uses. Handles plain public files,
 * names with a build stamp in them ("hero-4f2a9c.jpg") and addresses that pass through an image resizer.
 */
export function resolveAsset(src: string, media: string[]): string | null {
  if (!src || /^(data|blob):/i.test(src)) return null;
  let u: URL;
  try {
    u = new URL(src, location.origin);
  } catch {
    return null;
  }
  const inner = u.searchParams.get('url') || u.searchParams.get('href');
  if (inner && /\/(_next\/image|_image|_vercel\/image|_ipx)/.test(u.pathname)) return resolveAsset(inner, media);
  let path = u.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* used as it is */
  }
  if (path.length < 2) return null;
  const exact = media.filter((m) => `/${m}`.endsWith(path) || path.endsWith(`/${m}`));
  if (exact.length) return exact.sort((a, b) => a.length - b.length)[0];
  const base = path.split('/').pop() || '';
  const plain = base.replace(/[.-][A-Za-z0-9_-]{6,}(?=\.[a-z0-9]+$)/, '');
  if (plain === base) return null;
  const byName = media.filter((m) => m.split('/').pop() === plain);
  return byName.length === 1 ? byName[0] : null;
}

/** The address visitors use for a file kept in the site's public folder. null for files the build has to process. */
export function publicAddress(path: string): string | null {
  const m = /(?:^|\/)(?:public|static)\/(.+)$/.exec(path);
  return m ? `/${m[1]}` : null;
}

const TAG_NAMES: Record<string, string> = { h1: 'Main heading', h2: 'Heading', h3: 'Heading', h4: 'Small heading', h5: 'Small heading', h6: 'Small heading', p: 'Paragraph', a: 'Link', button: 'Button', li: 'List item', label: 'Label', blockquote: 'Quote', figcaption: 'Caption', th: 'Table heading', td: 'Table cell', title: 'Page name', summary: 'Heading', option: 'Choice' };

/** Where a piece of text lives, in words a person who does not read code can use. */
export function whereLabel(hint: string | undefined, file: string, attr?: string): string {
  const part = fileLabel(file);
  // The words that describe a picture sit in the same file as the text beside it, so they get a name of their own.
  if (attr === 'alt') return `Picture description · ${part}`;
  if (!hint) return part;
  const tag = TAG_NAMES[hint.toLowerCase()];
  if (tag) return `${tag} · ${part}`;
  if (/^[a-z][a-z0-9-]*$/.test(hint)) return part;
  const name = hint.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return name.toLowerCase() === part.toLowerCase() ? part : `${name} · ${part}`;
}

/** Tidy one piece of a code line for showing to a person. */
function nice(seg: string): string {
  const signs: Record<string, string> = { '#123': '{', '#125': '}', lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
  const t = seg.trim().replace(/^(#{1,6}|[-*+>]|\d+\.)\s+/, '').replace(/&(#123|#125|lt|gt|quot|apos|amp);/g, (_, name: string) => signs[name]);
  return /^[^\s]+\.(png|jpe?g|webp|gif|avif|svg)$/i.test(t) ? `Picture: ${t.split('/').pop()}` : t;
}

/**
 * What changed between two versions of a line of code, in words. The line is cut at its quotes and
 * tags so only the wording that changed is shown, never the code around it.
 */
export function codeWords(before: string, after: string): { was: string; now: string } {
  const a = before.split(/["'`<>]/);
  const b = after.split(/["'`<>]/);
  const was: string[] = [];
  const now: string[] = [];
  if (a.length === b.length) {
    a.forEach((seg, i) => {
      if (seg === b[i]) return;
      // Words that end where a value in braces starts, such as a space written as {" "}, do not show the brace.
      const bare = (t: string) => t.replace(/^\s*\}/, '').replace(/\{\s*$/, '');
      const w = changedWords(nice(bare(seg)), nice(bare(b[i])));
      was.push(w.was);
      now.push(w.now);
    });
  }
  if (!was.length) {
    const w = changedWords(nice(plainText(before)), nice(plainText(after)));
    was.push(w.was);
    now.push(w.now);
  }
  return { was: was.join('\n'), now: now.join('\n') };
}

/** Files whose wording the admin can show and change. */
export function isWordingFile(path: string): boolean {
  return /\.(?:[jt]sx?|[mc]js|json|astro|vue|svelte|html?|mdx?|mdoc|markdown|ya?ml)$/i.test(path);
}
