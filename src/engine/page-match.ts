/**
 * Pairs the wording on a page with the wording in the files. `matchPage` finds what is the same to the
 * letter. This adds what a site does to its own words on the way to the page: punctuation around them,
 * curly quotes, capitals, one sentence cut up by a link, and a name or number filled in beside them.
 */
import { matchPage } from './live-match.ts';
import { normalize } from './live-normalize.ts';
import { ownerOnly, type MatchResult, type PageText, type SourceEntry } from './live-types.ts';

type Options = Parameters<typeof matchPage>[2];

/** One piece of wording on the page, and where it sits. */
export interface PlacedText extends PageText {
  run?: number;
  /** Words this editor already put there itself, or a part it is following. Left as they are. */
  settled?: boolean;
  /** The entry of a part this editor is following. What stands beside it is read with that in mind. */
  known?: number;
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
  /** Pieces that still show what the files said before the last publish. */
  behind: Set<number>;
  /** With `wordsOnly`: pieces that are in the files, and that only an owner may change. */
  owner: Set<number>;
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

/** Whether two texts that are alike also have their spaces in the same places. Between two pieces the page may have lost one. */
function spacedAlike(shown: string[], text: string): boolean {
  const raw = shown.join('');
  const edges = new Set<number>();
  shown.reduce((at, s) => (edges.add(at + s.length), at + s.length), 0);
  const page = signs(raw).at;
  const file = signs(text).at;
  if (page.length !== file.length) return true;
  const gap = (s: string, a: number, b: number) => /\s/.test(s.slice(a + 1, b));
  for (let i = 1; i < page.length; i++) {
    const here = gap(raw, page[i - 1], page[i]);
    const there = gap(text, file[i - 1], file[i]);
    if (here === there) continue;
    let edge = false;
    for (let p = page[i - 1] + 1; p <= page[i] && !edge; p++) edge = edges.has(p);
    if (!edge || here) return false;
  }
  return true;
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
  /** The same stretches by the sentence they are in. */
  sentences: Map<string, number[]>;
  /** Prices, counts and years, by what they are. */
  numbers: Map<number, number[]>;
}
const lookups = new WeakMap<SourceEntry[], Lookup>();

const put = <K>(map: Map<K, number[]>, key: K, id: number) => {
  const list = map.get(key);
  if (list) list.push(id);
  else map.set(key, [id]);
};
const sentence = (e: SourceEntry) => e.file + '\n' + (e.whole ?? e.start);
const firstWord = (text: string) => /[\p{L}\p{N}]+/u.exec(text)?.[0].toLowerCase() ?? '';

function lookup(entries: SourceEntry[]): Lookup {
  let made = lookups.get(entries);
  if (made) return made;
  made = { byKey: new Map(), longest: 0, parts: new Map(), sentences: new Map(), numbers: new Map() };
  entries.forEach((e, i) => {
    if (e.part && LETTERS.test(e.norm)) {
      const word = firstWord(e.norm);
      if (word) put(made!.parts, word, i);
      // The lines of a text block are paragraphs of their own as often as not.
      if (word && !e.block) put(made!.sentences, sentence(e), i);
    }
    if (e.attr === 'href' || e.attr === 'src' || isPiece(e)) return;
    if (e.kind === 'number') {
      if (e.within) put(made!.numbers, Number(e.text), i);
      return;
    }
    const key = alike(e.text);
    if (key.length < 2) return;
    put(made!.byKey, key, i);
    made!.longest = Math.max(made!.longest, key.length);
  });
  lookups.set(entries, made);
  return made;
}

/** One stretch of a `text with ${something} in it`. It is never a whole piece of wording by itself. */
export const isPiece = (e: SourceEntry): boolean => !!e.part && e.kind === 'template';

/** Where a piece was in the files, well enough to find it again after they have changed. */
export type Place = Pick<SourceEntry, 'file' | 'kind' | 'text'> & {
  /** What it is in, which a change elsewhere in the file leaves alone. */
  in: string;
  /** Which one it is of the sentences in its file that say the same, and how many there are. */
  nth: number;
  of: number;
};

const places = new WeakMap<SourceEntry[], Map<string, number[]>>();
const placeKey = (e: Pick<Place, 'file' | 'kind' | 'text' | 'in'>) => [e.file, e.kind, e.text, e.in].join('\n');
const homes = new WeakMap<SourceEntry, string>();
/** What tells two pieces with the same text apart: the component they are in, or for a number its name and all the words of its record. */
function home(entries: SourceEntry[], id: number): string {
  const e = entries[id];
  if (e.kind !== 'number' || !e.within) return e.hint ?? '';
  let made = homes.get(e);
  if (made !== undefined) return made;
  const words: string[] = [];
  let n = id;
  while (n > 0 && id - n < 200 && entries[n - 1].file === e.file && entries[n - 1].start >= e.within[0]) n--;
  for (; n < entries.length && n - id < 200 && entries[n].file === e.file && entries[n].start < e.within[1]; n++) if (entries[n].kind !== 'number') words.push(entries[n].text);
  homes.set(e, (made = JSON.stringify([e.attr, words]).slice(0, 2000)));
  return made;
}

/** Every sentence in the files with all of these pieces. They are found together or not at all. */
function sentencesWith(entries: SourceEntry[], parts: Pick<Place, 'file' | 'kind' | 'text' | 'in'>[]): number[][] {
  let made = places.get(entries);
  if (!made) {
    places.set(entries, (made = new Map()));
    entries.forEach((e, i) => { if (e.part || e.kind === 'number') put(made!, placeKey({ ...e, in: home(entries, i) }), i); });
  }
  const [first, ...rest] = parts.map((p) => made!.get(placeKey(p)) ?? []);
  const bySentence = rest.map((list) => new Map(list.map((id) => [sentence(entries[id]), id])));
  return first.flatMap((id) => {
    const others = bySentence.map((map) => map.get(sentence(entries[id])));
    return others.includes(undefined) ? [] : [[id, ...(others as number[])]];
  });
}

/** Note where the pieces of one text are. */
export function placesOf(entries: SourceEntry[], ids: number[]): Place[] {
  const own = ids.map((id) => ({ file: entries[id].file, kind: entries[id].kind, text: entries[id].text, in: home(entries, id) }));
  const all = sentencesWith(entries, own);
  const nth = all.findIndex((list) => list[0] === ids[0]);
  return own.map((p) => ({ ...p, nth, of: all.length }));
}

/** The same pieces after the files were read again. Null when they are gone, or when it can't be told which ones they are. */
export function findPlaces(entries: SourceEntry[], was: Place[]): number[] | null {
  const all = sentencesWith(entries, was);
  // One more or one less of the same: what is left can be the other one.
  return all.length === was[0].of ? (all[was[0].nth] ?? null) : null;
}

/** New wording that was published a moment ago, oldest first. */
export type Renamed = { from: string; to: string }[];
const views = new WeakMap<SourceEntry[], { key: string; list: SourceEntry[][] }>();

/** The entries as they were before the last publishes, newest first. Each keeps its number, so a match still says which entry it is. */
function before(entries: SourceEntry[], renamed: Renamed): SourceEntry[][] {
  const last = renamed[renamed.length - 1];
  const key = [renamed.length, last.from, last.to].join('\n');
  const was = views.get(entries);
  if (was?.key === key) return was.list;
  const byTo = new Map<string, number[]>();
  renamed.forEach((r, i) => byTo.set(normalize(r.to), [...(byTo.get(normalize(r.to)) ?? []), i]));
  const list: SourceEntry[][] = [];
  const upTo = new Map<number, number>();
  for (let now = entries; list.length < 3; list.push(now)) {
    let some = false;
    const old = now.map((e, id) => {
      const i = byTo.get(e.norm)?.filter((n) => n < (upTo.get(id) ?? Infinity)).pop();
      if (i === undefined) return e;
      some = true;
      upTo.set(id, i);
      return { ...e, text: renamed[i].from, norm: normalize(renamed[i].from) };
    });
    if (!some) break;
    now = old;
  }
  views.set(entries, { key, list });
  return list;
}

export function matchWords(page: PlacedText[], entries: SourceEntry[], options?: Options, alias?: (text: string) => string | undefined, renamed?: Renamed): PageMatch {
  const now = matchOnce(page, entries, options, alias);
  if (!renamed?.length) return now;
  // A page that was made before the last publish still says it the old way.
  for (const old of before(entries, renamed)) {
    const held = new Set([...now.joined.values()].flat());
    const open = page.map((p, i) => !p.settled && now.results[i].entry === null && !now.results[i].candidates.length && !held.has(i) && !now.owner.has(i));
    if (!open.includes(true)) break;
    const then = matchOnce(page.map((p, i) => ({ ...p, known: undefined, settled: p.settled || !open[i] })), old, options);
    open.forEach((mine, i) => {
      const r = then.results[i];
      if (mine && then.owner.has(i)) now.owner.add(i);
      if (!mine || (r.entry === null && !r.candidates.length)) return;
      // Found with words that did not change: it would have been found the first time.
      const ids = [...(then.filled.get(i) ?? []).filter((s): s is number => typeof s === 'number'), ...(r.entry === null ? r.candidates : [r.entry])];
      if (!then.around.get(i)?.number && !ids.some((id) => old[id] !== entries[id])) return;
      now.results[i] = r;
      now.texts[i] = { ...then.texts[i], text: entries[ids[0]].text };
      for (const k of ['around', 'filled', 'joined'] as const) if (then[k].has(i)) (now[k] as Map<number, unknown>).set(i, then[k].get(i));
      now.behind.add(i);
    });
  }
  return now;
}

function matchOnce(page: PlacedText[], entries: SourceEntry[], options?: Options, alias?: (text: string) => string | undefined): PageMatch {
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
  const { byKey, longest, parts, sentences, numbers } = lookup(entries);
  const usable = (id: number) => !options?.excludeFiles?.has(entries[id].file);
  const spelling = (text: string, whole = true): string | undefined => {
    const key = alike(text);
    const ids = (byKey.get(key) ?? []).filter((id) => usable(id) && spacedAlike([text], entries[id].text));
    const norms = new Set(ids.map((id) => entries[id].norm));
    if (norms.size === 1) return entries[ids[0]].text;
    if (ids.length || !whole || text !== text.toUpperCase() || !LETTERS.test(text)) return undefined;
    // A single lower case word can be a name the code goes by, so only real wording counts.
    const upper = upperCase(entries).get(key)?.filter((id) => usable(id) && /\p{Lu}|\s/u.test(entries[id].norm) && spacedAlike([text], entries[id].text.toUpperCase())) ?? [];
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
        const shown = byKey.has(key) ? row.slice(s, e + 1).map((n) => page[n].text) : [];
        const ids = (byKey.get(key) ?? []).filter((id) => usable(id) && spacedAlike(shown, entries[id].text));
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
    const spots = stretches(p.text, entries, parts, sentences, usable);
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

  // A price or a count. The same number can be anywhere, so it is only taken from the record of the words it stands with.
  if (numbers.size) for (const [i, [id, m]] of pairNumbers(page, results, entries, usable, held, (i) => open(i) && plain(i) && !held.has(i))) {
    results[i] = { entry: id, candidates: [] };
    texts[i] = { kind: 'text', text: entries[id].text };
    around.set(i, { lead: m[1], trail: m[3], number: m[2] });
  }
  // Found first and left out after: leaving it out before would let the same words somewhere else stand in for it.
  const owner = new Set<number>();
  if (options?.wordsOnly) results.forEach((r, i) => {
    const ids = filledIn.get(i)?.filter((s): s is number => typeof s === 'number') ?? (r.entry === null ? [] : [r.entry]);
    if (!ids.some((id) => ownerOnly(entries[id]))) return;
    owner.add(i);
    results[i] = { entry: null, candidates: [] };
    texts[i] = page[i].attr ? { text: page[i].text, kind: page[i].kind, attr: page[i].attr } : { text: page[i].text, kind: page[i].kind };
    for (const map of [around, filledIn, joined]) map.delete(i);
  });
  return { texts, results, around, filled: filledIn, joined, behind: new Set(), owner };
}

const MONEY = /[$€£¥₹₽₩]|\b(?:usd|eur|gbp|cad|aud|nzd|chf|sek|nok|dkk|jpy|inr)\b/i;
/** Words that go with a price and say nothing else about the number. */
const PRICED = /^(?:usd|eur|gbp|cad|aud|nzd|chf|sek|nok|dkk|jpy|inr|from|per|mo|month|monthly|yr|year|yearly|week|day|night|hr|hour|each|person|only)$/i;
const nameWords = (e: SourceEntry): string[] => (e.attr ?? '').match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+/g) ?? [];
const stem = (w: string) => w.toLowerCase().replace(/(?:ies|y)$/, 'i').replace(/s$/, '');

/**
 * Whether a number on the page reads like the one in the file. A 3 can be a step, a cart or a count, so what is
 * written around it has to fit the name the file gives it, unless the number itself is hardly found by chance.
 */
function means(e: SourceEntry, m: RegExpExecArray, beside: string): boolean {
  const names = nameWords(e).map(stem);
  const around = (m[1] + ' ' + m[3]).match(/\p{L}{2,}/gu) ?? [];
  const priced = names.some((n) => /^(?:price|cost|amount|fee|rate|salari|value|total)$/.test(n));
  const named = (list: string[]) => list.some((w) => names.includes(stem(w)));
  const money = MONEY.test(m[1] + m[3]);
  const signs = (m[1] + m[3]).replace(/\p{L}/gu, '');
  const share = names.some((n) => /^(?:percent|percentage|discount|rate|value|number|stat|score)$/.test(n));
  // "100%" is not a price of 100, and "120°" is not a count.
  if (/[^\s.,:;()[\]{}+~±/|·•–—-]/.test(signs.replace(new RegExp(MONEY.source, 'gi'), '').replace(share ? /%/g : /(?!)/, '').replace(names.some((n) => /^(?:rating|score|star)$/.test(n)) ? /[★⭐\ufe0f]/g : /(?!)/, ''))) return false;
  // Money is a price, and a price is not "5 min read".
  if (around.length && !named(around) && !(priced && money && around.every((w) => PRICED.test(w)))) return false;
  if (money && !priced && !named(around)) return false;
  if (e.twin && (e.twin === 'price' || !(money && priced)) && !named(around)) return false;
  // "Deposit $20" is not a fee of 20, unless the page calls it one.
  if (names.some((n) => /^(?:fee|rate|salari)$/.test(n)) && !named(around) && !named(beside.match(/\p{L}{2,}/gu) ?? [])) return false;
  // { value: 63, label: 'National parks' } is there to be shown.
  if (names.some((x) => /^(?:value|number|stat)$/.test(x))) return true;
  const n = Number(e.text);
  const year = Number.isInteger(n) && n >= 1800 && n <= 2100;
  if (names.some((x) => /^(?:year|founded|since)$/.test(x))) return year;
  if (named(around) || named(beside.match(/\p{L}{2,}/gu) ?? []) || (!Number.isInteger(n)) || (n >= 100 && !year)) return true;
  if (priced) return money || MONEY.test(beside);
  if (names.some((x) => /^(?:percent|percentage|discount)$/.test(x))) return /%/.test(m[1] + m[3] + beside);
  return names.includes('rating') && /[★⭐]|\/\s*(?:5|10)\b/.test(m[1] + m[3] + beside);
}

const NUMBER = /^(\D{0,12}?)(\d[\d,]*(?:\.\d+)?)(\D{0,12})$/;

/** What the files call their numbers: "reviewCount" gives "review" and "count". */
const fieldNames = new WeakMap<SourceEntry[], Set<string>>();
function fieldWords(entries: SourceEntry[]): Set<string> {
  let made = fieldNames.get(entries);
  if (!made) fieldNames.set(entries, (made = new Set(entries.flatMap((e) => (e.kind === 'number' ? nameWords(e).map(stem) : [])))));
  return made;
}

/** The records that hold a number, by file, in the order they begin. */
const records = new WeakMap<SourceEntry[], Map<string, { from: number; to: number; ids: number[] }[]>>();
function recordsIn(entries: SourceEntry[], file: string) {
  let made = records.get(entries);
  if (!made) {
    records.set(entries, (made = new Map()));
    const seen = new Map<string, { ids: number[] }>();
    entries.forEach((e, id) => {
      if (e.kind !== 'number' || !e.within) return;
      const key = e.file + '\n' + e.within;
      const was = seen.get(key);
      if (was) return was.ids.push(id);
      const record = { from: e.within[0], to: e.within[1], ids: [id] };
      seen.set(key, record);
      const all = made!.get(e.file);
      if (all) all.push(record);
      else made!.set(e.file, [record]);
    });
    for (const all of made.values()) all.sort((a, b) => a.from - b.from);
  }
  return made.get(file) ?? [];
}

/**
 * Which record each number on the page belongs to. Cards say the name first or the number first, and a name can be as
 * near to the next card's number as to its own. A wrong guess changes the price of something else, so a number is only
 * taken from a name when nothing unknown stands between them, and when no other reading of the cards around it fits.
 */
function pairNumbers(page: PlacedText[], results: MatchResult[], entries: SourceEntry[], usable: (id: number) => boolean, held: Set<number>, free: (i: number) => boolean) {
  type Rec = ReturnType<typeof recordsIn>[number];
  const say = (i: number) => page[i].attr !== 'href' && page[i].attr !== 'src';
  const number = page.map((p) => (p.kind === 'text' ? NUMBER.exec(p.text) : null));
  const fields = fieldWords(entries);
  /** The record a piece is from. 'stop' is something that can be the name of a card the files don't hold. Null says nothing either way. */
  const of = page.map((p, i): Rec | 'stop' | null => {
    const id = p.known ?? results[i].entry;
    // "$29 per month" and "128 reviews" are numbers. "Week pass (7 days)" and "3 Day pass" can be names.
    const named = (p.text.match(/\p{L}+/gu) ?? []).some((w) => !PRICED.test(w) && !MONEY.test(w) && !(number[i] && fields.has(stem(w)))) || (!number[i] && /\p{N}/u.test(p.text));
    // The letters of an animated heading are one text, and the first of them stands for it.
    if (id === null && held.has(i)) return null;
    if (id === null) return say(i) && (results[i].candidates.length || named) ? 'stop' : null;
    if (!say(i) || entries[id].kind === 'number') return null;
    const all = recordsIn(entries, entries[id].file);
    // The last record that begins before these words, and the ones around it.
    let from = 0;
    let to = all.length;
    while (from < to) {
      const mid = (from + to) >> 1;
      if (all[mid].from <= entries[id].start) from = mid + 1;
      else to = mid;
    }
    for (let n = from - 1; n >= 0 && n > from - 200; n--) if (all[n].to >= entries[id].end) return all[n];
    // "Sold out" in the markup is part of a card. Anything out of the data can be the name of another one.
    return /^(?:jsx|markup)-/.test(entries[id].kind) || isPiece(entries[id]) ? null : 'stop';
  });
  const valueOf = (i: number) => Number(number[i]![2].replace(/,/g, ''));
  const holds = (r: Rec, value: number) => r.ids.some((id) => Number(entries[id].text) === value);
  /** The sign of a currency is in the same piece, or in one of its own just before: "$", "45". */
  const signed = (i: number) => MONEY.test(page[i].text) || (!!page[i - 1] && !/\d/.test(page[i - 1].text) && page[i - 1].text.trim().length <= 4 && MONEY.test(page[i - 1].text));
  /** A number with nothing said about it. It can be a size, which is a name too. */
  const bare = (i: number) => !!number[i] && !/\p{L}/u.test(page[i].text) && !signed(i);
  const money = (i: number) => !!number[i] && signed(i);
  const near = (i: number, by: 1 | -1): Rec | 'stop' | null => {
    let first: Rec | undefined;
    let size = false;
    let short = 0;
    let name = 0;
    const sizes: number[] = [];
    for (let n = 1; n <= (first ? 40 : 12) && page[i + n * by]; n++) {
      const at = i + n * by;
      const r = of[at];
      if (!first) {
        if (r === 'stop') return 'stop';
        if (r) {
          if (sizes.some((v) => !holds(r, v))) return 'stop';
          first = r;
          name = page[at].text.trim().length;
          size = /^\s*\d+\s*$/.test(page[at].text);
        } else if (bare(at)) sizes.push(valueOf(at));
      } else if (number[at] && !bare(at)) break;
      // Several names and then one price, as when people pick a size, or then all their prices, as in a table.
      else if ((size && bare(at)) || (r && r !== 'stop' && r !== first && (holds(r, valueOf(i)) || money(i - by) || money(i + by)))) return 'stop';
      else if (r === 'stop') {
        // "S", "M", "L": names too short to be looked up. One short word above a card is only a word.
        const long = page[at].text.trim().length;
        if (long > 4) break;
        if (long === 1 || name <= 4 || ++short > 1) return 'stop';
      }
    }
    return first ?? null;
  };
  const fits = (i: number, r: Rec | 'stop' | null): number | undefined => {
    if (!r || r === 'stop') return undefined;
    const value = valueOf(i);
    const same = r.ids.filter((id) => Number(entries[id].text) === value && usable(id));
    const beside = [page[i - 1], page[i + 1]].map((b) => (b && b.kind === 'text' && b.text.length <= 30 ? b.text : '')).join(' ');
    return same.length === 1 && means(entries[same[0]], number[i]!, beside) ? same[0] : undefined;
  };
  type Token = { i: number; before: Rec | 'stop' | null; after: Rec | 'stop' | null; first?: number; second?: number };
  // Cards that follow each other: every number between two names is beside both.
  const rows: Token[][] = [];
  let last: Token | undefined;
  page.forEach((_, i) => {
    if (!number[i] || (of[i] && of[i] !== 'stop') || results[i].entry !== null) return;
    const t: Token = { i, before: near(i, -1), after: near(i, 1) };
    t.first = fits(i, t.before);
    t.second = fits(i, t.after);
    const linked = last && t.before && t.before !== 'stop' && (t.before === last.after || t.before === last.before);
    if (linked) rows[rows.length - 1].push(t);
    else rows.push([t]);
    last = t;
  });
  // How the prices of the whole page are laid out, where only one reading fits.
  const votes = { first: 0, second: 0 };
  for (const t of rows.flat()) if (money(t.i) && (t.first === undefined) !== (t.second === undefined)) votes[t.first === undefined ? 'second' : 'first']++;
  const out = new Map<number, [number, RegExpExecArray]>();
  for (const row of rows) {
    // A stray number, as in "Cart 6", says nothing about how the cards are laid out. An amount of money does.
    const telling = row.find((t) => t.first !== undefined || t.second !== undefined || money(t.i));
    if (!telling) continue;
    const start = telling.before;
    const end = row[row.length - 1].after;
    const both = (t: Token) => t.first !== undefined && t.second !== undefined && t.first !== t.second;
    const only = (way: 'first' | 'second') => row.some((t) => t[way] !== undefined && t[way === 'first' ? 'second' : 'first'] === undefined);
    // Name first: the row begins with a name.
    const way = start && start !== 'stop' && !only('second') ? 'first'
      // Number first: nothing stands before the first number, and the row ends with a name.
      : !start && end && end !== 'stop' && !only('first') ? 'second' : null;
    if (!way) continue;
    if (money(telling.i) && votes[way] <= votes[way === 'first' ? 'second' : 'first'] && votes.first + votes.second) continue;
    // Two cards that cost the same, and one of the row shows no number: it can be either's.
    const found = row.filter((t) => t[way] !== undefined && !(way === 'first' && end && both(t)));
    for (const t of found) if (free(t.i) && found.filter((o) => o[way] === t[way]).length === 1) out.set(t.i, [t[way]!, number[t.i]!]);
  }
  return out;
}

const capitals = new WeakMap<SourceEntry[], Map<string, number[]>>();
function upperCase(entries: SourceEntry[]): Map<string, number[]> {
  let made = capitals.get(entries);
  if (made) return made;
  made = new Map();
  for (const [key, ids] of lookup(entries).byKey) {
    const up = key.toUpperCase();
    if (up !== key) for (const id of ids) put(made, up, id);
  }
  capitals.set(entries, made);
  return made;
}

/** Find the stretches of one filled-in text on the page: all of them from the same spot in one file, in order. */
function stretches(text: string, entries: SourceEntry[], parts: Map<string, number[]>, sentences: Map<string, number[]>, usable: (id: number) => boolean) {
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
    const key = sentence(entries[f.id]);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const score = (g: typeof found) => g.reduce((n, f) => n + f.to - f.from, 0);
  const ranked = [...groups].map(([key, g]) => {
    const sorted = g.sort((a, b) => entries[a.id].start - entries[b.id].start || a.from - b.from);
    const kept: typeof found = [];
    for (const f of sorted) if (!kept.length || (f.from >= kept[kept.length - 1].to && f.id !== kept[kept.length - 1].id)) kept.push(f);
    // "Hello world" is not "Hello ${name}, welcome back": everything the sentence always says has to be there.
    const all = sentences.get(key);
    if (all && !all.every((id) => kept.some((f) => f.id === id))) return [];
    // "${n} reviews" is "128 reviews". One word is too little to take "Google reviews" for it.
    const said = kept.flatMap((f) => entries[f.id].norm.match(/[\p{L}\p{N}]+/gu) ?? []).length;
    let at = 0;
    const rest = [...kept.map((f) => { const gap = text.slice(at, f.from); at = f.to; return gap; }), text.slice(at)].filter((t) => /[\p{L}\p{N}]/u.test(t));
    return said > 1 || rest.every((t) => /\d/.test(t)) ? kept : [];
  }).filter((g) => g.length).sort((a, b) => score(b) - score(a));
  if (!ranked.length) return [];
  // Two places that fit equally well: nothing here says which one it is.
  if (ranked[1] && score(ranked[1]) === score(ranked[0])) return [];
  // A short word in a long text is more likely chance than the same sentence.
  return score(ranked[0]) >= 4 && score(ranked[0]) * 3 >= text.trim().length ? ranked[0] : [];
}
