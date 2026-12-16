/**
 * Carries a change made in a header, menu or footer over to other pages whose copy of that
 * block is not character-for-character the same (deeper pages often differ only in link paths).
 */
import { diffLines, splitLines } from './merge.ts';

export interface SharedEdit {
  old: string[];
  next: string[];
}

/** The line-level edits that turn one version of a block into the next. */
export function sharedEdits(before: string, after: string): SharedEdit[] {
  const a = splitLines(before);
  const b = splitLines(after);
  return diffLines(a, b).map((h) => {
    let { aStart, aEnd, bStart, bEnd } = h;
    // Something was only added: take a neighbouring line along so the spot can be found elsewhere.
    if (aStart === aEnd) {
      if (aStart > 0) {
        aStart--;
        bStart--;
      } else if (aEnd < a.length) {
        aEnd++;
        bEnd++;
      }
    }
    return { old: a.slice(aStart, aEnd), next: b.slice(bStart, bEnd) };
  });
}

/**
 * Apply the edits inside the one <tag> block of another page. Returns the new page, or null
 * when the page has no such block, has several, or any edit does not fit exactly once.
 */
export function patchLandmark(content: string, tag: string, edits: SharedEdit[]): string | null {
  if (!edits.length) return null;
  const found = [...content.matchAll(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?</${tag}\\s*>`, 'gi'))];
  if (found.length !== 1) return null;
  const start = found[0].index!;
  const region = found[0][0];
  const lines = splitLines(region);
  for (const e of edits) {
    const want = e.old.map((l) => l.trim());
    if (!want.some(Boolean)) return null;
    const hits: number[] = [];
    for (let i = 0; i + want.length <= lines.length; i++) {
      if (want.every((w, k) => lines[i + k].trim() === w)) hits.push(i);
    }
    if (hits.length !== 1) return null;
    const at = hits[0];
    const here = /^[ \t]*/.exec(lines[at])![0];
    const there = /^[ \t]*/.exec(e.old[0] || '')![0];
    const next = e.next.map((l) => (l.startsWith(there) ? here + l.slice(there.length) : l));
    // The last line of a block has no line break; keep whatever the target had.
    const lastOld = lines[at + want.length - 1];
    if (next.length) {
      const body = next[next.length - 1].replace(/\r?\n$/, '');
      const ending = /\r?\n$/.exec(lastOld)?.[0] || '';
      next[next.length - 1] = body + ending;
    }
    lines.splice(at, want.length, ...next);
  }
  const out = content.slice(0, start) + lines.join('') + content.slice(start + region.length);
  return out === content ? null : out;
}
