/** Reads the design values of a site (its colors, fonts, sizes and timing) from its own stylesheets. */
import { isThemeFile, themeVariables, type ThemeVariable } from '../engine/theme.ts';
import { tryText } from './text.ts';
import type { Storage } from './types.ts';

export interface ThemeReader {
  /** Every design value the site declares for all of its pages, with the commit they were read at. */
  list(): Promise<{ head: string; variables: ThemeVariable[] }>;
  /** True for a stylesheet or a plain page among the site's own files, where design values are looked for. */
  has(path: string): boolean;
}

/** `within` says which files belong to the site itself, as opposed to the editor, a build or a package. */
export function createThemeReader(storage: Storage, within: (path: string) => boolean): ThemeReader {
  /** What each version of a file holds, so a publish only means reading the files it changed. */
  const known = new Map<string, ThemeVariable[]>();
  const has = (path: string, bytes = 0) => isThemeFile(path, bytes) && within(path);
  return {
    has: (path) => has(path),
    async list() {
      const [head, files] = await Promise.all([storage.head(), storage.list()]);
      const wanted = files.filter((f) => has(f.path, f.size)).sort((a, b) => a.path.localeCompare(b.path));
      const fresh = wanted.filter((f) => !known.has(f.path + '\n' + f.sha));
      if (fresh.length) await storage.warm?.(fresh.map((f) => f.path)).catch(() => undefined);
      let next = 0;
      await Promise.all(
        Array.from({ length: 8 }, async () => {
          for (;;) {
            const f = fresh[next++];
            if (!f) return;
            const read = await storage.read(f.path).catch(() => null);
            // A file in an older text format, or one that went away meanwhile, has nothing to offer. The others still do.
            const content = read ? tryText(read.bytes) : null;
            known.set(f.path + '\n' + (read?.sha ?? f.sha), content === null ? [] : themeVariables({ path: f.path, content }));
          }
        }),
      );
      if (known.size > 4000) for (const key of [...known.keys()].slice(0, known.size - 2000)) known.delete(key);
      return { head, variables: wanted.flatMap((f) => known.get(f.path + '\n' + f.sha) ?? []) };
    },
  };
}
