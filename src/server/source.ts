/** Reads the code a framework site is built from and keeps an index of its wording. */
import { buildIndex, indexFile, isIndexable } from '../engine/live-index.ts';
import { buildImpact, type ImpactMap } from '../engine/impact.ts';
import { safeRelative } from './config.ts';
import { isServerFile } from './guard.ts';
import { ELEVENTY_CONFIGS, eleventyFolders, eleventyPages, eleventyReads, usesEleventy, type EleventyFolders, type EleventyPages } from '../engine/eleventy.ts';
import type { SourceEntry, SourceFile } from '../engine/live-types.ts';
import { templateWords } from '../engine/template-words.ts';
import { writeEntries } from '../engine/live-write.ts';
import { blockSite } from '../engine/block-site.ts';
import { routerPages } from '../engine/page-copy.ts';
import { collectionRoutes, routesFromFiles } from '../engine/routes.ts';
import type { SourceReader } from './app.ts';
import { readText, tryText } from './text.ts';
import type { FileEntry, Storage } from './types.ts';

const BIGGEST = 1_500_000;

export function createSourceReader(storage: Storage, dirs?: string[]): SourceReader {
  let cached: { key: string; entries: SourceEntry[]; impact: ImpactMap; files: SourceFile[]; made?: EleventyPages; eleventy?: { files: SourceFile[]; site: EleventyFolders }; router?: boolean } | null = null;
  let listed = 0;
  const inDirs = (p: string) => {
    // The static admin can live next to the site's own source files.
    if (!safeRelative(p) || /^(?:(?:public|static|(?:src\/)?app)\/)?(?:site-admin|pagemancer|pagemancer-vendor)\//.test(p)) return false;
    if (/^(?:(?:src\/)?(?:app|pages)\/api\/|site-admin\.config\.json$)/.test(p) || isServerFile(p)) return false;
    return !dirs || !dirs.length || dirs.some((d) => p === d || p.startsWith(d.replace(/\/+$/, '') + '/'));
  };

  const text = async (path: string) => {
    const f = await storage.read(path).catch(() => null);
    return f ? tryText(f.bytes) ?? '' : '';
  };

  async function readAll(files: FileEntry[]): Promise<SourceFile[]> {
    await storage.warm?.(files.map((f) => f.path)).catch(() => undefined);
    const out: SourceFile[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (;;) {
          const i = next++;
          if (i >= files.length) return;
          const f = await storage.read(files[i].path);
          // One file in an older text format is left out. It must not stop every other page from opening.
          const content = f ? tryText(f.bytes) : null;
          if (content !== null) out.push({ path: files[i].path, content });
        }
      }),
    );
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** The settings of an Eleventy site, or null for any other site. Its folders have no fixed names, so they are looked up. */
  async function eleventy(files: FileEntry[]) {
    // The names cost nothing to rule out, except the one with a dot: a folder on disk is listed without such files.
    const there = new Set(files.map((f) => f.path));
    if (!there.has('package.json') && !ELEVENTY_CONFIGS.some((f) => there.has(f))) return null;
    const pkg = await text('package.json');
    if (!usesEleventy(pkg, ELEVENTY_CONFIGS.some((f) => there.has(f)))) return null;
    let config = '';
    for (const name of ELEVENTY_CONFIGS) if ((name.startsWith('.') || there.has(name)) && (config = await text(name))) break;
    return { said: [config, pkg, await text('.eleventyignore')], reads: files.filter((f) => eleventyReads(f.path) && f.size < BIGGEST) };
  }

  return {
    async index() {
      const [head, files] = await Promise.all([storage.head(), storage.list()]);
      const wanted = files.filter((f) => isIndexable(f.path) && inDirs(f.path) && f.size < BIGGEST);
      const eleven = await eleventy(files);
      const key = JSON.stringify([head, ...[...wanted, ...(eleven?.reads || [])].map(f => [f.path, f.sha]), ...(eleven?.said || [])]);
      listed = Date.now();
      if (cached && cached.key === key) return { head, entries: cached.entries, impact: cached.impact, ...(cached.eleventy ? { templates: true } : {}) };
      const out = await readAll(wanted);
      let made: EleventyPages | undefined;
      let templates: { files: SourceFile[]; site: EleventyFolders } | undefined;
      if (eleven) {
        const read = new Map(out.map((f) => [f.path, f]));
        const more = await readAll(eleven.reads.filter((f) => !read.has(f.path)));
        const [config, pkg, ignore] = eleven.said;
        templates = { files: [...eleven.reads.flatMap((f) => read.get(f.path) || []), ...more], site: eleventyFolders(config, pkg) };
        made = eleventyPages(templates.files, templates.site, ignore);
      }
      const imports = new Map<string, string[]>();
      const entries = buildIndex(out, imports);
      // A single-page app whose own code lists its pages, as React Router does. Its home page file sits at the top.
      const router = !made && out.some((f) => f.path === 'index.html') && routerPages(blockSite(out), out).size > 0;
      const impact = buildImpact(out, imports, made, router);
      cached = { key, entries, impact, files: out, made, eleventy: templates, router };
      return { head, entries, impact, ...(templates ? { templates: true } : {}) };
    },
    async files(recent?: boolean) {
      if (!recent || !cached || Date.now() - listed > 30_000) await this.index();
      return cached!.files;
    },
    pages() {
      return cached?.made && new Map(cached.made.routes.map((r) => [r.url, r.file]));
    },
    async words(spot) {
      if (!cached || Date.now() - listed > 30_000) await this.index();
      return cached?.eleventy ? templateWords(cached.eleventy.files, cached.made!.routes, cached.eleventy.site, spot) : {};
    },
    async read(path) {
      const f = await storage.read(path);
      return f ? { content: readText(f.bytes), sha: f.sha } : null;
    },
    canWrite(path) {
      return isIndexable(path) && inDirs(path);
    },
    reads(path) {
      return inDirs(path);
    },
    async apply(path, edits, from) {
      const f = await storage.read(path);
      if (!f && from === undefined) return null;
      const base = f ? readText(f.bytes) : '';
      const start = from ?? base;
      const byStart = new Map(indexFile({ path, content: start }).map((e) => [e.start, e]));
      const list = edits.map((e) => {
        const entry = byStart.get(e.start);
        if (!entry || entry.end !== e.end || (e.was !== undefined && entry.text !== e.was)) throw new Error('source changed');
        return { entry, newText: e.newText };
      });
      return { base, sha: f ? f.sha : null, content: writeEntries(start, list) };
    },
    async diff(path, content, from) {
      const f = await storage.read(path);
      if (!f && from === undefined) return null;
      const base = f ? readText(f.bytes) : '';
      const sha = f ? f.sha : null;
      const a = indexFile({ path, content: from ?? base });
      const b = indexFile({ path, content });
      // Wording changes keep the same pieces in the same order. Anything else cannot be paired up.
      if (a.length !== b.length || a.some((e, i) => e.kind !== b[i].kind || e.attr !== b[i].attr)) return { base, sha, edits: null };
      const edits = a.flatMap((e, i) => (e.text === b[i].text ? [] : [{ start: e.start, end: e.end, newText: b[i].text }]));
      return { base, sha, edits };
    },
    async routes() {
      const files = await storage.list();
      const paths = files.map((f) => f.path);
      // An Eleventy site names its folders itself. An index that cannot be read leaves the names to go by, as below.
      const index = await this.index().catch(() => null);
      const made = index ? cached?.made : undefined;
      const out = made ? [...made.routes] : routesFromFiles(paths, !!index && !!cached?.router);
      // Posts an Astro template makes from a content folder have no page file of their own.
      for (const r of made ? [] : collectionRoutes(paths)) if (!out.some((o) => o.url === r.url)) out.push(r);
      // Sites that decide their pages in code (React Router and the like) still link to them: follow those links.
      const seen = new Set(out.map((r) => r.url));
      try {
        const { entries } = index ?? (await this.index());
        const files = await this.files!();
        for (const [url, file] of routerPages(blockSite(files), files)) {
          const known = out.find((r) => r.url === url);
          if (!known) out.push({ url, file });
          else if (known.file === 'index.html') known.file = file;
          seen.add(url);
        }
        for (const e of entries as SourceEntry[]) {
          if (e.attr !== 'to' && e.attr !== 'href' && e.attr !== 'path') continue;
          if (!/^\/[A-Za-z0-9\-_/]*$/.test(e.text) || e.text.length > 80) continue;
          const url = e.text.replace(/\/+$/, '') || '/';
          if (seen.has(url) || /^\/(api|pagemancer|site-admin|_next|assets)(\/|$)/.test(url)) continue;
          seen.add(url);
          out.push({ url, file: '' });
        }
      } catch {
        /* the pages found from the files are enough */
      }
      // Sign-in screens and back-office pages of the site itself are not pages visitors read.
      const pages = out.filter((r) => !/^\/(admin|api|pagemancer|site-admin|dashboard|login|logout|auth|account)(\/|$)/.test(r.url));
      return pages.sort((a, b) => (a.url === '/' ? -1 : b.url === '/' ? 1 : a.url.localeCompare(b.url)));
    },
  };
}
