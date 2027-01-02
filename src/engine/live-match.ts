import { normalize } from './live-normalize.ts';
import type { MatchResult, PageText, SourceEntry } from './live-types.ts';
import type { PagePosts } from './posts.ts';

interface Anchor {
  position: number;
  source: SourceEntry;
}

function prefer(ids: number[], predicate: (id: number) => boolean): number[] {
  const matches = ids.filter(predicate);
  return matches.length ? matches : ids;
}

function candidatesFor(node: PageText, ids: number[], entries: SourceEntry[]) {
  if (node.kind === 'text') {
    return ids.filter(id => entries[id].attr !== 'href' && entries[id].attr !== 'src');
  }
  const attrs = ids.filter(id => entries[id].kind !== 'jsx-text' && entries[id].kind !== 'markup-text');
  return node.attr ? prefer(attrs, id => entries[id].attr === node.attr) : attrs;
}

function nearAnchors(ids: number[], entries: SourceEntry[], position: number, repeats: number, prev?: Anchor, next?: Anchor) {
  if (!prev && !next) return ids;
  ids = prefer(ids, id => entries[id].file === prev?.source.file || entries[id].file === next?.source.file);
  if (prev && next && prev.source.file === next.source.file) {
    ids = prefer(ids, id => entries[id].start > prev.source.start && entries[id].start < next.source.start);
  }
  if (ids.length === 1) return ids;

  // With only a following anchor, leave the last offsets for the remaining copies.
  if (next && repeats > 1 && ids.every(id => entries[id].file === next.source.file)) {
    const before = ids.filter(id => entries[id].start < next.source.start);
    if (before.length >= repeats) {
      before.sort((a, b) => entries[a].start - entries[b].start);
      const first = prev?.source.file === next.source.file ? 0 : before.length - repeats;
      return [before[first]];
    }
  }

  let nearest = Infinity;
  let shortest = Infinity;
  const best: number[] = [];
  for (const id of ids) {
    const { file, start } = entries[id];
    let distance = Infinity;
    let gap = Infinity;
    if (prev && file === prev.source.file && start > prev.source.start) {
      distance = position - prev.position;
      gap = start - prev.source.start;
    }
    if (next && file === next.source.file && start < next.source.start && next.position - position < distance) {
      distance = next.position - position;
      gap = next.source.start - start;
    }
    if (distance < nearest || (distance === nearest && gap < shortest)) {
      nearest = distance;
      shortest = gap;
      best.length = 0;
    }
    if (distance === nearest && gap === shortest) best.push(id);
  }
  return best;
}

export function matchPage(nodes: PageText[], entries: SourceEntry[], opts?: { preferFiles?: string[]; excludeFiles?: Set<string>; posts?: PagePosts; /** For somebody who may change wording only. What only an owner may change is still found, and then not offered. */ wordsOnly?: boolean }): MatchResult[] {
  const byText = new Map<string, number[]>();
  entries.forEach(({ norm, file, part, kind }, index) => {
    // One stretch of a `text with ${something} in it` is never all that a page says in one place, and a number by itself could be any number.
    if (opts?.excludeFiles?.has(file) || (part && kind === 'template') || kind === 'number') return;
    const ids = byText.get(norm);
    if (ids) ids.push(index);
    else byText.set(norm, [index]);
  });
  const posts = opts?.posts;
  const choices = nodes.map(node => {
    const ids = candidatesFor(node, byText.get(normalize(node.text)) ?? [], entries);
    if (!posts || ids.length < 2) return ids;
    // Posts often repeat each other. On a post's page, its own file holds the words, not another post's.
    if (ids.some(id => entries[id].file === posts.own)) return ids.filter(id => !posts.others.has(entries[id].file));
    // Nor does the text of a post belong here when a file that is no post says the same.
    if (ids.every(id => posts.others.has(entries[id].file))) return ids;
    return ids.filter(id => entries[id].header || !posts.apart.has(entries[id].file));
  });
  const taken = new Set<number>();
  const after: (Anchor | undefined)[] = [];
  const repeats: number[] = [];
  let next: Anchor | undefined;
  for (let position = nodes.length - 1; position >= 0; position--) {
    after[position] = next;
    const ids = choices[position];
    const following = choices[position + 1];
    repeats[position] = ids.length > 1 && ids.length === following?.length && ids.every((id, i) => id === following[i])
      ? 1 + repeats[position + 1] : 1;
    if (ids.length === 1) {
      taken.add(ids[0]);
      next = { position, source: entries[ids[0]] };
    }
  }

  const preferred = new Set(opts?.preferFiles);
  let previous: Anchor | undefined;
  return choices.map((ids, position) => {
    if (ids.length > 1) {
      // A page and a shared component can say the same thing. Do not choose one
      // from proximity alone when the user is editing the rendered site.
      if (opts?.excludeFiles && ids.some(i => entries[i].file !== entries[ids[0]].file)) {
        return { entry: null, candidates: ids };
      }
      ids = prefer(ids, id => !taken.has(id));
      ids = nearAnchors(ids, entries, position, repeats[position], previous, after[position]);
      if (ids.length > 1) ids = prefer(ids, id => preferred.has(entries[id].file));
    }
    if (ids.length !== 1) return { entry: null, candidates: ids };
    const entry = ids[0];
    taken.add(entry);
    previous = { position, source: entries[entry] };
    return { entry, candidates: [] };
  });
}
