/**
 * Pairs the wording on a page with the wording in the files. `matchPage` finds what is the same to the
 * letter. This adds what a site does to its own words on the way to the page: punctuation around them,
 * curly quotes, capitals, one sentence cut up by a link, and a name or number filled in beside them.
 */
import { matchPage } from './live-match.ts';
import { normalize } from './live-normalize.ts';
import type { MatchResult, PageText, SourceEntry } from './live-types.ts';

type Options = Parameters<typeof matchPage>[2];

/** One piece of wording on the page, and where it sits. */
export interface PlacedText extends PageText {
  run?: number;
  /** Words this editor already put there itself, or a part it is following. Left as they are. */
  settled?: boolean;
}

export type Segment = string | number;

export interface PageMatch {
  /** What to look each piece up by: the words in the files when the page shows them differently. */
  texts: PageText[];
  results: MatchResult[];
  /** What the page shows around the words of the file, by piece. */
  around: Map<number, { lead: string; trail: string; /** How the page writes a number. */ number?: string }>;
  /** Pieces with something filled in: what the site puts there as text, and the words of the files as entries, in order. */
  filled: Map<number, Segment[]>;
  /** One sentence in the files that the page shows as several pieces: the first piece, then all of them. */
  joined: Map<number, number[]>;
}

const WRAP = /^([\s,.;:!?·•|/\\()[\]{}"'\u2018\u2019\u201c\u201d\u2013\u2014*#+-]*)([\s\S]*?)([\s,.;:!?·•|/\\()[\]{}"'\u2018\u2019\u201c\u201d\u2013\u2014*+-]*)$/;
const LETTERS = /\p{L}{2,}/u;
/** Stands in for a piece that must not be paired with anything. */
const NOTHING = '\u0000';

const same: Record<string, string> = { '\u2018': "'", '\u2019': "'", '\u201a': "'", '\u201b': "'", '\u2032': "'", '\u201c': '"', '\u201d': '"', '\u201e': '"', '\u201f': '"', '\u2033': '"', '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2014': '-', '\u2212': '-' };

/** The characters that make two spellings of the same words alike, each with its place in the text. */
function signs(text: string): { key: string; at: number[] } {
  let key = '';
  const at: number[] = [];
  const add = (c: string, i: number) => {
    key += c;
    for (let n = 0; n < c.length; n++) at.push(i);
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/[\s\u00ad\u200b-\u200d\u2060\ufeff]/.test(c)) continue;
    if (c === '\u2026') add('...', i);
    else {
      const to = same[c] ?? c;
      // "--" in the file is one dash on the page.
      if (to === '-' && key.endsWith('-') && at[at.length - 1] === i - 1) at[at.length - 1] = i;
      else add(to, i);
    }
  }
  return { key, at };
}

/** The same words, whatever the spacing, the shape of the quotes or the length of the dashes. */
export const alike = (text: string): string => signs(text).key.normalize('NFC');

/**
 * New words for a sentence the page shows in several pieces. Only the pieces the change touches get
 * different words, so a link in the middle stays a link. `shown` is what the page had for `original`.
 */
export function spread(original: string, shown: string[], text: string, depth: number[] = []): string[] {
  // Words published a moment ago, on a page that was made before them.
  if (alike(original) !== alike(shown.join(''))) original = shown.join('');
  let from = 0;
  const most = Math.min(original.length, text.length);
  while (from < most && original[from] === text[from]) from++;
  let back = 0;
  while (back < most - from && original[original.length - 1 - back] === text[text.length - 1 - back]) back++;
  if (from === original.length - back && text.length > original.length) {
    // "We connect" to "We can connect" reads as "an c" added inside a word. Say it was "can ", added before it.
    let at = from;
    const added = text.length - original.length;
    while (at > 0 && /\S/.test(original[at - 1]) && original[at - 1] === text[at + added - 1]) at--;
    if (!at || /\s/.test(original[at - 1])) {
      back += from - at;
      from = at;
    }
  }
  const to = original.length - back;
  if (from === to && original.length === text.length) return [...shown];
  // Where each piece begins and ends in the original.
  const marks = signs(original).at;
  const ends: number[] = [];
  let seen = 0;
  shown.forEach((piece, i) => {
    seen += signs(piece).at.length;
    const last = seen ? marks[Math.min(seen, marks.length) - 1] + 1 : 0;
    const next = marks[seen] ?? original.length;
    ends.push(i === shown.length - 1 ? original.length : /\s$/.test(piece) ? next : last);
  });
  const grown = text.length - original.length;
  const move = (p: number, i: number) => {
    if (p < from || (p === from && from < to)) return p;
    if (p > to || (p === to && from < to)) return p + grown;
    if (from < to) return to + grown;
    // Words added exactly between two pieces go to the plainer one, not into the link.
    return (depth[i] ?? 0) <= (depth[i + 1] ?? 0) ? p + grown : p;
  };
  let start = 0;
  let placed = 0;
  return shown.map((piece, i) => {
    const end = ends[i];
    const stop = i === shown.length - 1 ? text.length : Math.max(placed, move(end, i));
    const now = text.slice(placed, stop);
    const same = now === original.slice(start, end);
    start = end;
    placed = stop;
    return same ? piece : now;
  });
}

/** Everything that can be told from the entries alone, kept for as long as they are the same list. */
interface Lookup {
  byKey: Map<string, number[]>;
  longest: number;
  /** Stretches of wording with something filled in beside them, by their first word. */
  parts: Map<string, number[]>;
  /** Prices, counts and years, by what they are. */
  numbers: Map<number, number[]>;
}
const lookups = new WeakMap<SourceEntry[], Lookup>();

const firstWord = (text: string) => /[\p{L}\p{N}]+/u.exec(text)?.[0].toLowerCase() ?? '';

function lookup(entries: SourceEntry[]): Lookup {
  let made = lookups.get(entries);
  if (made) return made;
  made = { byKey: new Map(), longest: 0, parts: new Map(), numbers: new Map() };
  entries.forEach((e, i) => {
    if (e.part && LETTERS.test(e.norm)) {
      const word = firstWord(e.norm);
      if (word) made!.parts.set(word, [...(made!.parts.get(word) ?? []), i]);
    }
    if (e.attr === 'href' || e.attr === 'src' || isPiece(e)) return;
    if (e.kind === 'number') {
      if (e.within) made!.numbers.set(Number(e.text), [...(made!.numbers.get(Number(e.text)) ?? []), i]);
      return;
    }
    const key = alike(e.text);
    if (key.length < 2) return;
    const ids = made!.byKey.get(key);
    if (ids) ids.push(i);
    else made!.byKey.set(key, [i]);
    made!.longest = Math.max(made!.longest, key.length);
  });
  lookups.set(entries, made);
  return made;
}

/** One stretch of a `text with ${something} in it`. It is never a whole piece of wording by itself. */
export const isPiece = (e: SourceEntry): boolean => !!e.part && e.kind === 'template';

export function matchWords(page: PlacedText[], entries: SourceEntry[], options?: Options, alias?: (text: string) => string | undefined): PageMatch {
  const texts: PageText[] = page.map(({ text, kind, attr }) => (attr ? { text, kind, attr } : { text, kind }));
  const around: PageMatch['around'] = new Map();
  const filledIn: PageMatch['filled'] = new Map();
  const joined: PageMatch['joined'] = new Map();
  let results = matchPage(texts, entries, options);
  const open = (i: number) => results[i].entry === null && !results[i].candidates.length && !page[i].settled;

  // New wording that was published a moment ago, on a page that still shows the old.
  if (alias) {
    let any = false;
    page.forEach((_, i) => {
      const to = open(i) ? alias(texts[i].text) : undefined;
      if (to === undefined) return;
      texts[i] = { ...texts[i], text: to };
      any = true;
    });
    if (any) results = matchPage(texts, entries, options);
  }

  /** Try other words for some pieces. What finds nothing goes back to what the page says. */
  const retry = (tries: Map<number, string>) => {
    if (!tries.size) return new Set<number>();
    const was = new Map([...tries.keys()].map((i) => [i, texts[i]]));
    for (const [i, text] of tries) texts[i] = { ...texts[i], text };
    const again = matchPage(texts, entries, options);
    const good = new Set<number>();
    for (const i of tries.keys()) {
      if (again[i].entry !== null || again[i].candidates.length) {
        results[i] = again[i];
        good.add(i);
      } else texts[i] = was.get(i)!;
    }
    return good;
  };
  const words = (i: number) => page[i].kind === 'text' || page[i].attr !== 'href' && page[i].attr !== 'src';
  const plain = (i: number) => page[i].kind === 'text';

  // The same words with curly quotes, a longer dash, an invisible space, or set in capitals by the site's code.
  const { byKey, longest, parts, numbers } = lookup(entries);
  const usable = (id: number) => !options?.excludeFiles?.has(entries[id].file);
  const spelling = (text: string, whole = true): string | undefined => {
    const key = alike(text);
    const ids = (byKey.get(key) ?? []).filter(usable);
    const norms = new Set(ids.map((id) => entries[id].norm));
    if (norms.size === 1) return entries[ids[0]].text;
    if (ids.length || !whole || text !== text.toUpperCase() || !LETTERS.test(text)) return undefined;
    // A single lower case word can be a name the code goes by, so only real wording counts.
    const upper = upperCase(entries).get(key)?.filter((id) => usable(id) && /\p{Lu}|\s/u.test(entries[id].norm)) ?? [];
    return new Set(upper.map((id) => entries[id].norm)).size === 1 ? entries[upper[0]].text : undefined;
  };
  const respelled = new Map<number, string>();
  page.forEach((p, i) => {
    if (!open(i) || !words(i)) return;
    const to = spelling(p.text);
    if (to !== undefined && normalize(to) !== normalize(texts[i].text)) respelled.set(i, to);
  });
  retry(respelled);

  // One sentence in the files, cut into pieces by a link, bold words or an animation.
  for (let i = 0; i < page.length; i++) {
    if (!plain(i) || page[i].run === undefined || page[i].settled) continue;
    const row: number[] = [];
    for (let j = i; j < page.length && row.length < 400; j++) {
      if (!plain(j)) continue;
      if (page[j].run !== page[i].run || page[j].settled) break;
      row.push(j);
    }
    for (let s = 0; s < row.length - 1; s++) {
      let key = '';
      let raw = '';
      let some = false;
      let best = 0;
      let text = '';
      for (let e = s; e < row.length; e++) {
        key += alike(page[row[e]].text);
        raw += page[row[e]].text;
        if (key.length > longest && !alias) break;
        some ||= open(row[e]);
        if (e === s || !some || key.length < 4) continue;
        const ids = (byKey.get(key) ?? []).filter(usable);
        let to = ids.length && new Set(ids.map((id) => entries[id].norm)).size === 1 ? entries[ids[0]].text : undefined;
        if (to === undefined && alias) to = alias(raw);
        if (to !== undefined) {
          best = e;
          text = to;
        }
      }
      if (!best) continue;
      const pieces = row.slice(s, best + 1);
      const was = pieces.map((p) => texts[p]);
      pieces.forEach((p, n) => (texts[p] = { kind: 'text', text: n ? NOTHING : text }));
      const again = matchPage(texts, entries, options);
      const first = again[pieces[0]];
      if (first.entry === null && !first.candidates.length) {
        pieces.forEach((p, n) => (texts[p] = was[n]));
        continue;
      }
      results[pieces[0]] = first;
      for (const p of pieces.slice(1)) results[p] = { entry: null, candidates: [] };
      joined.set(pieces[0], pieces);
      s = best;
    }
    i = Math.max(i, row[row.length - 1] ?? i);
  }
  const held = new Set([...joined.values()].flat());

  // Words the page wraps in punctuation (a comma and a space before a company name, a quote in quote marks) are matched without it.
  const wraps = new Map<number, string>();
  page.forEach((p, i) => {
    if (!open(i) || !plain(i) || held.has(i)) return;
    const m = WRAP.exec(p.text);
    if (!m || !m[2] || m[2].length < 4 || (!m[1].trim() && !m[3].trim())) return;
    wraps.set(i, spelling(m[2], false) ?? m[2]);
    around.set(i, { lead: m[1], trail: m[3] });
  });
  const wrapped = retry(wraps);
  for (const i of wraps.keys()) if (!wrapped.has(i)) around.delete(i);

  // Words with a name, a number or a year filled in beside them. Those around it can be changed, that can't.
  page.forEach((p, i) => {
    if (!open(i) || !plain(i) || held.has(i) || !parts.size) return;
    const spots = stretches(p.text, entries, parts, usable);
    if (!spots.length) return;
    texts[i] = { kind: 'text', text: entries[spots[0].id].text };
    results[i] = { entry: spots[0].id, candidates: [] };
    const list: Segment[] = [];
    let at = 0;
    for (const { id, from, to } of spots) {
      if (from > at) list.push(p.text.slice(at, from));
      list.push(id);
      at = to;
    }
    if (at < p.text.length) list.push(p.text.slice(at));
    filledIn.set(i, list);
  });

  // A price or a count. The same number can be anywhere, so it is only taken from the record the words beside it are in.
  const used = new Set<number>();
  if (numbers.size) page.forEach((p, i) => {
    if (!open(i) || !plain(i) || held.has(i)) return;
    const m = /^(\D{0,12}?)(\d[\d,]*(?:\.\d+)?)(\D{0,12})$/.exec(p.text);
    const ids = m ? (numbers.get(Number(m[2].replace(/,/g, ''))) ?? []).filter((id) => usable(id) && !used.has(id)) : [];
    if (!m || !ids.length) return;
    for (const j of nearby(page, i)) {
      const beside = results[j].entry;
      if (beside === null) continue;
      const e = entries[beside];
      const same = ids.filter((id) => entries[id].file === e.file && entries[id].within![0] <= e.start && e.end <= entries[id].within![1]);
      if (!same.length) continue;
      if (same.length > 1) return;
      used.add(same[0]);
      results[i] = { entry: same[0], candidates: [] };
      texts[i] = { kind: 'text', text: entries[same[0]].text };
      around.set(i, { lead: m[1], trail: m[3], number: m[2] });
      return;
    }
  });
  return { texts, results, around, filled: filledIn, joined };
}

/** The pieces of text around one, nearest first. */
function* nearby(page: PlacedText[], i: number): Generator<number> {
  for (let n = 1; n <= 12; n++) {
    if (page[i - n]) yield i - n;
    if (page[i + n]) yield i + n;
  }
}

const capitals = new WeakMap<SourceEntry[], Map<string, number[]>>();
function upperCase(entries: SourceEntry[]): Map<string, number[]> {
  let made = capitals.get(entries);
  if (made) return made;
  made = new Map();
  for (const [key, ids] of lookup(entries).byKey) {
    const up = key.toUpperCase();
    if (up !== key) made.set(up, [...(made.get(up) ?? []), ...ids]);
  }
  capitals.set(entries, made);
  return made;
}

/** Find the stretches of one filled-in text on the page: all of them from the same spot in one file, in order. */
function stretches(text: string, entries: SourceEntry[], parts: Map<string, number[]>, usable: (id: number) => boolean) {
  const found: { id: number; from: number; to: number }[] = [];
  for (const m of text.matchAll(/[\p{L}\p{N}]+/gu)) {
    for (const id of parts.get(m[0].toLowerCase()) ?? []) {
      if (!usable(id)) continue;
      const wanted = entries[id].norm;
      const head = wanted.indexOf(/[\p{L}\p{N}]+/u.exec(wanted)![0]);
      // Compare with every run of spaces as one space, and keep the place in the real text.
      let from = m.index - head;
      if (from < 0 || text.slice(from, m.index) !== wanted.slice(0, head)) continue;
      let at = from;
      let n = 0;
      while (n < wanted.length && at < text.length) {
        if (wanted[n] === ' ' && /\s/.test(text[at])) {
          while (/\s/.test(text[at] ?? '')) at++;
          n++;
        } else if (text[at] === wanted[n]) {
          at++;
          n++;
        } else break;
      }
      if (n < wanted.length) continue;
      const edge = (a = '', b = '') => /[\p{L}\p{N}]/u.test(a) && /[\p{L}\p{N}]/u.test(b);
      if (edge(text[from - 1], text[from]) || edge(text[at - 1], text[at])) continue;
      // The side that says nothing is filled in there has to be the edge of the text.
      if (!entries[id].part!.includes('<') && text.slice(0, from).trim()) continue;
      if (!entries[id].part!.includes('>') && text.slice(at).trim()) continue;
      if (!text.slice(0, from).trim() && !text.slice(at).trim()) continue;
      found.push({ id, from, to: at });
    }
  }
  if (!found.length) return [];
  // All from one place: the sentence whose stretches cover the most of the text.
  const groups = new Map<string, typeof found>();
  for (const f of found) {
    const key = entries[f.id].file + '\n' + (entries[f.id].whole ?? entries[f.id].start);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const score = (g: typeof found) => g.reduce((n, f) => n + f.to - f.from, 0);
  const ranked = [...groups.values()].map((g) => {
    const sorted = g.sort((a, b) => entries[a.id].start - entries[b.id].start || a.from - b.from);
    const kept: typeof found = [];
    for (const f of sorted) if (!kept.length || (f.from >= kept[kept.length - 1].to && f.id !== kept[kept.length - 1].id)) kept.push(f);
    return kept;
  }).sort((a, b) => score(b) - score(a));
  // Two places that fit equally well: nothing here says which one it is.
  if (ranked[1] && score(ranked[1]) === score(ranked[0])) return [];
  // A short word in a long text is more likely chance than the same sentence.
  return score(ranked[0]) >= 4 && score(ranked[0]) * 3 >= text.trim().length ? ranked[0] : [];
}
