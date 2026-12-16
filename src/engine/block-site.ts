import { importedNames, type BlockSite } from './blocks.ts';
import { pathIndex, targets } from './impact.ts';
import type { SourceFile } from './live-types.ts';

/** Answers the questions the block finder asks about a whole site, from files already read. */
export function blockSite(files: SourceFile[], prefer?: string[], changed?: Map<string, string>): BlockSite {
  const text = new Map(files.map(f => [f.path, changed?.get(f.path) ?? f.content]));
  const paths = pathIndex([...text.keys()]);
  const links = new Map<string, string[]>();
  const resolve = (from: string, spec: string) => [...targets(from, spec, paths)];
  const linksOf = (file: string) => {
    if (!links.has(file)) {
      const specs = new Set(importedNames(text.get(file) ?? '').values());
      links.set(file, [...new Set([...specs].flatMap(s => resolve(file, s)))].filter(f => f !== file));
    }
    return links.get(file)!;
  };
  let users: Map<string, string[]> | undefined;
  return {
    prefer,
    read: file => text.get(file),
    resolve,
    closure(file) {
      const out = new Set([file]);
      for (const f of out) for (const next of linksOf(f)) out.add(next);
      return out;
    },
    usedBy(file) {
      if (!users) {
        users = new Map();
        for (const f of text.keys()) for (const to of linksOf(f)) users.set(to, [...(users.get(to) || []), f]);
      }
      return users.get(file) || [];
    },
  };
}
