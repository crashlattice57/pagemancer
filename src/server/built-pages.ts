/**
 * The pages an Eleventy site has made on this computer. The finished site also holds pages that no single file
 * makes, such as one for each tag, and pages with an address that only the site's own code knows.
 */
import { promises as fs, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { builtAddress, ELEVENTY_CONFIGS, eleventyFolders, htmlNames, usesEleventy } from '../engine/eleventy.ts';
import type { RouteProvider } from './modules.ts';

const MOST = 10_000;
/** One run of Eleventy writes its files within moments of each other. */
const SAME_RUN = 5000;
/** A page larger than this is not read for its name. */
const LONGEST = 2_000_000;

function read(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

/** The settings file and package.json of an Eleventy site, or null for another kind of site. */
export function eleventySettings(dir: string): { config: string; pkg: string; ignore: string } | null {
  let config = '';
  for (const name of ELEVENTY_CONFIGS) if ((config = read(join(dir, name)))) break;
  const pkg = read(join(dir, 'package.json'));
  return usesEleventy(pkg, !!config) ? { config, pkg, ignore: read(join(dir, '.eleventyignore')) } : null;
}

async function htmlFiles(top: string): Promise<{ path: string; time: number }[]> {
  const out: { path: string; time: number }[] = [];
  const queue = [top];
  for (const at of queue) {
    for (const d of await fs.readdir(at, { withFileTypes: true }).catch(() => [])) {
      if (d.name.startsWith('.') || d.name === 'node_modules') continue;
      const p = join(at, d.name);
      if (d.isDirectory()) queue.push(p);
      else if (d.isFile() && /\.html$/i.test(d.name) && out.length < MOST) {
        const st = await fs.stat(p).catch(() => null);
        if (st) out.push({ path: relative(top, p).split(sep).join('/'), time: st.mtimeMs });
      }
    }
  }
  return out;
}

type Names = ReturnType<typeof htmlNames>;

/** Reads what finished pages call themselves. A page that has not changed since is not read again. */
function namesOf() {
  const kept = new Map<string, { time: number; names: Names }>();
  return async (pages: { at: string; time: number }[]): Promise<Map<string, Names>> => {
    const out = new Map<string, Names>();
    const queue = [...pages];
    await Promise.all(Array.from({ length: 16 }, async () => {
      for (let page = queue.pop(); page; page = queue.pop()) {
        const { at, time } = page;
        let had = kept.get(at);
        if (had?.time !== time) {
          const st = await fs.stat(at).catch(() => null);
          const html = st && st.size <= LONGEST ? await fs.readFile(at, 'utf8').catch(() => '') : '';
          kept.set(at, (had = { time, names: htmlNames(html) }));
        }
        out.set(at, had.names);
      }
    }));
    return out;
  };
}

/** Adds the finished pages to the ones known from the site's own files, and names the ones whose file does not say. */
export function builtPagesOf(dir: string): RouteProvider {
  /** Every address seen with a file of its own. When that file goes, the page it left behind is not a page any more. */
  const had = new Set<string>();
  const readNames = namesOf();
  return async (known) => {
    const settings = eleventySettings(dir);
    const output = settings && eleventyFolders(settings.config, settings.pkg).output;
    const top = output ? resolve(dir, output) : '';
    if (!top.startsWith(resolve(dir) + sep)) return [];
    const now = new Set(known.filter((r) => r.file).map((r) => r.url));
    for (const url of now) had.add(url);
    const pages = (await htmlFiles(top)).map(({ path, time }) => ({ url: builtAddress(encodeURI(path)), at: join(top, path), time }));
    // Eleventy never clears this folder. What is older than the pages of today's site is from a page that is gone.
    const times = pages.filter((p) => p.url && now.has(p.url)).map((p) => p.time);
    const current = times.length ? times.reduce((a, b) => Math.min(a, b)) : 0;
    const named = new Set(known.filter((r) => r.title).map((r) => r.url));
    const wanted = pages.filter(({ url, time }) => url && !(time < current - SAME_RUN) && (now.has(url) ? !named.has(url) : !had.has(url)));
    const names = await readNames([...wanted, ...pages.filter((p) => p.url === '/')]);
    // Words the home page has too, such as the name of the site at the top of every page, do not tell pages apart.
    const home = names.get(pages.find((p) => p.url === '/')?.at ?? '');
    return wanted.map(({ url, at }) => {
      const { heading, title } = names.get(at)!;
      const name = url === '/' ? '' : [heading, title].find((n) => n && n !== home?.heading && n !== home?.title);
      return { url: url!, file: '', ...(name ? { title: name } : {}) };
    });
  };
}
