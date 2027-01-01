/** Find the words of one field in the rest of an opened site.
 * Only the same words in the same kind of element count as the same. Words inside a longer sentence are reported
 * and left alone, also when a link or bold text in that sentence holds exactly those words.
 */
import { afterTag, decodeHtml } from '../../engine/live-index.ts';
import { decode, type Document } from './document.ts';
import { loadPage, type Site } from './archive.ts';
import type { Docs } from './steps.ts';

export type Place = { path: string; index: number };
export type Repeats = { same: Place[]; other: Place[] };
type Element = { tag: string; start: number; end: number; parent?: Element; own: string };
type Spot = { type: string; sentence?: string };

export const squash = (s: string) => s.replace(/\s+/g, ' ').trim();
const wordy = /[\p{L}\p{N}]/u;
const inline = /^(?:a|abbr|b|bdi|bdo|cite|code|data|del|dfn|em|font|i|ins|kbd|label|mark|q|s|small|span|strong|sub|sup|time|u|var|[A-Z].*)$/;
const empty = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;

/** True when `text` has these words as they are, not as part of other words. */
export function holds(text: string, words: string): boolean {
  const all = squash(text);
  const part = squash(words);
  if (!part) return false;
  for (let at = all.indexOf(part); at >= 0; at = all.indexOf(part, at + 1)) {
    const before = [...all.slice(0, at)].pop() || '';
    const after = [...all.slice(at + part.length)][0] || '';
    const first = [...part][0];
    const last = [...part].pop()!;
    if (!(wordy.test(first) && wordy.test(before)) && !(wordy.test(last) && wordy.test(after))) return true;
  }
  return false;
}

function elements(content: string): Element[] {
  const list: Element[] = [];
  let open: Element | undefined;
  for (let i = 0; i < content.length; ) {
    if (content[i] !== '<' || !/[a-z!/]/i.test(content[i + 1] || '')) {
      const from = i++;
      while (i < content.length && content[i] !== '<') i++;
      if (open) open.own += content.slice(from, i);
      continue;
    }
    const end = Math.max(i + 1, afterTag(content, i));
    const [, closing, name] = /^<(\/?)([\w:.-]+)/.exec(content.slice(i, i + 120)) || [];
    const tag = name === name?.toUpperCase() ? name?.toLowerCase() : name;
    if (tag && closing) {
      let match = open;
      while (match && match.tag !== tag) match = match.parent;
      if (match) {
        for (let e = open; e !== match; e = e!.parent) e!.end = i;
        match.end = i;
        open = match.parent;
      }
    } else if (tag && !empty.test(tag) && !/^(?:script|style)$/.test(tag) && content[end - 2] !== '/') {
      open = { tag, start: end, end: content.length, parent: open, own: '' };
      list.push(open);
    }
    i = end;
  }
  return list;
}

const marker = /^\s*(#{1,6}|[-+*]|\d+[.)]|>)\s+/;
function paragraph(content: string, at: number) {
  const lines = content.split('\n');
  let row = 0;
  for (let n = 0; row < lines.length - 1 && n + lines[row].length < at; row++) n += lines[row].length + 1;
  const title = (s: string) => /^\s*#{1,6}\s/.test(s);
  let from = row;
  let to = row;
  while (from > 0 && !marker.test(lines[from]) && lines[from - 1].trim() && !title(lines[from - 1])) from--;
  while (!title(lines[to]) && lines[to + 1]?.trim() && !marker.test(lines[to + 1])) to++;
  const text = lines.slice(from, to + 1).join('\n');
  const mark = marker.exec(text)?.[1] || '';
  const start = lines.slice(0, from).reduce((n, line) => n + line.length + 1, 0);
  return { type: /^\d/.test(mark) ? '1' : mark, text: squash(text.replace(marker, '')), start };
}

const trees = new WeakMap<Document, Element[]>();
const spots = new WeakMap<Document, Map<number, Spot>>();
function spot(doc: Document, index: number): Spot {
  const known = spots.get(doc) || new Map<number, Spot>();
  spots.set(doc, known);
  if (!known.has(index)) known.set(index, locate(doc, index));
  return known.get(index)!;
}
function locate(doc: Document, index: number): Spot {
  const { content, entries } = doc.source!;
  const entry = entries[index];
  if (entry.attr) return { type: entry.kind + ' ' + (entry.hint || '').toLowerCase() + ' ' + entry.attr };
  const words = squash(entry.text);
  if (entry.kind === 'md-text') {
    const { type, text, start } = paragraph(content, entry.start);
    return { type: 'md ' + type, ...(text === words ? {} : { sentence: entry.start - start + '\n' + text }) };
  }
  if (!trees.has(doc)) trees.set(doc, elements(content));
  const inner = trees.get(doc)!.filter((e) => e.start <= entry.start && entry.end <= e.end).pop();
  if (!inner) return { type: entry.kind, sentence: 'file ' + doc.fingerprint + ' ' + index };
  // A link or bold text with other words around it belongs to that sentence.
  let whole = inner;
  for (let e = inner; inline.test(e.tag) && e.parent; e = e.parent) if (wordy.test(e.parent.own)) whole = e.parent;
  const inside = entries.flatMap((e, i) => (!e.attr && e.start >= whole.start && e.end <= whole.end ? [i] : []));
  const type = entry.kind + ' ' + inner.tag;
  if (whole === inner && inside.length === 1 && !inner.own.includes('{')) return { type };
  const around = inside.map((i) => squash(entries[i].text));
  return { type, sentence: [whole.tag, inside.indexOf(index), squash(decodeHtml(whole.own)), ...around].join('\n') };
}

/** Read the pages that may hold any of these words. Pages already in `docs` are skipped. */
export async function pagesWith(site: Site, words: string[], docs: Docs, active: () => boolean): Promise<Docs> {
  const found: Docs = new Map();
  // Skip the slow part for a page that can't match. Numbered character codes could spell anything, so read those.
  const hints = words.map((w) => (w.match(/[a-z0-9]+/gi) || []).sort((a, b) => b.length - a.length)[0] || '');
  let tick = performance.now();
  for (const path of site.pages) {
    if (!active()) break;
    if (docs.has(path)) continue;
    try {
      const raw = decode(site.files.get(path)!.slice().buffer);
      if (raw.includes('&#') || hints.some((h) => raw.includes(h))) {
        const doc = await loadPage(site, path);
        if (doc.values.some((v) => words.some((w) => holds(v, w)))) found.set(path, doc);
      }
    } catch {
      /* A page can have no editable text. */
    }
    if (performance.now() - tick > 35) {
      await new Promise((done) => setTimeout(done, 0));
      tick = performance.now();
    }
  }
  return found;
}

/** Where else are the words this field had? `now` is its new wording, if it has one already. */
export function repeats(
  pages: string[],
  docs: Docs,
  current: Map<string, string[]>,
  field: Place,
  was: string,
  now?: string,
): Repeats {
  const result: Repeats = { same: [], other: [] };
  const words = squash(was);
  const mine = spot(docs.get(field.path)!, field.index);
  for (const path of pages) {
    const doc = docs.get(path);
    if (!doc) continue;
    (current.get(path) || doc.values).forEach((value, index) => {
      if ((path === field.path && index === field.index) || !holds(value, words)) return;
      const text = squash(value);
      if (now !== undefined && text === squash(now)) return;
      const there = text === words ? spot(doc, index) : undefined;
      const match = there && there.type === mine.type && there.sentence === mine.sentence;
      result[match ? 'same' : 'other'].push({ path, index });
    });
  }
  return result;
}
