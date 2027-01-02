/**
 * Why some words on a page can't be changed in the editor. Every answer names what was found in the
 * site's files, so a person, or the coding agent they ask, knows where to go.
 */
import { normalize } from './live-normalize.ts';
import { alike, isPiece } from './page-match.ts';
import type { SourceEntry, SourceFile } from './live-types.ts';

export type WhyKind =
  | 'pieces' // the site's code joins these words together from several places
  | 'part' // they are some of a longer text
  | 'changed' // the code changes how they are written on the way to the page
  | 'older' // the files say nearly the same, but not quite
  | 'folder' // they are in a folder the settings leave out
  | 'file' // they are in a kind of file the editor does not change
  | 'code' // they are in a file it reads, in a spot it leaves alone
  | 'number' // a number, a date or a sign
  | 'owner' // it can be changed, by an owner
  | 'none'; // nothing in the files says this

export interface Why {
  why: WhyKind;
  file?: string;
  line?: number;
  /** What the file says, when it is not the same as the page. */
  says?: string;
}

export type PageCause = 'missing' | 'copy' | 'older' | 'folder' | 'file' | 'pieces' | 'service' | 'unknown' | 'mixed';

/** What is going on with a page most of whose words can't be changed. */
export interface PageWhy {
  cause: PageCause;
  /** The folders or files most of the words are in. */
  places?: string[];
  /** Where the site keeps its words outside the files, as far as its own code says. */
  services?: string[];
  /** Wording that shows the files and the page differ. `apart`: two sentences, each found on one side only. */
  example?: { page: string; file: string; says: string; apart?: boolean };
}

export interface PageReport {
  reasons: Why[];
  page: PageWhy | null;
  /** Where the site keeps words outside its files, as far as its own code says. */
  services?: string[];
}

/** A file the editor does not read, and whether that is because of the settings. */
export interface UnreadFile extends SourceFile {
  setting: boolean;
}

const LETTERS = /\p{L}{2,}/u;
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}\\.?';
/** A date as a site writes one: "August 27, 2026", "27 Aug 2026", "Sep 2026". The files mostly hold it another way. */
const DATE = new RegExp(`^(?:[a-z]{3,9},? )?(?:${MONTH} \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?|\\d{1,2}\\.? ${MONTH}(?: \\d{4})?|${MONTH} \\d{4})$`, 'i');
/** What a page writes around a number it works out: "14 lb", "9:40 PM", "14 h to 17 h 30 min", "6:00 PM, Sun, Jan 3". */
const AROUND = new Set(('am pm h hr hrs hour hours m min mins minute minutes s sec secs second seconds day days week weeks month months year years yr yrs '
  + 'lb lbs oz kg g mg mi mile miles km cm mm ft in c f to and or noon midnight today tomorrow '
  + 'mon tue tues wed thu thur thurs fri sat sun monday tuesday wednesday thursday friday saturday sunday '
  + 'jan feb mar apr may jun jul aug sep sept oct nov dec january february march april june july august september october november december').split(' '));
const amount = (text: string) => /\p{N}/u.test(text) && (text.toLowerCase().replace(/\b([ap])\.m\b/g, '$1m').match(/\p{L}+/gu) ?? []).every((w) => AROUND.has(w));
const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const key = (text: string) => alike(text).toLowerCase();
const entryWords = new WeakMap<SourceEntry, string[]>();
const wordsIn = (e: SourceEntry): string[] => {
  let list = entryWords.get(e);
  if (!list) entryWords.set(e, (list = wordsOf(e.norm)));
  return list;
};

interface Stacks {
  /** Every wording in the files, one after the other, to search them all at once. */
  all: string;
  starts: number[];
  ids: number[];
  exact: Map<string, number>;
  byWord: Map<string, number[]>;
  /** How many entries use a word. Words that are everywhere say nothing. */
  uses: Map<string, number>;
}
const stacks = new WeakMap<SourceEntry[], Stacks>();

function stack(entries: SourceEntry[]): Stacks {
  let made = stacks.get(entries);
  if (made) return made;
  const parts: string[] = [];
  made = { all: '', starts: [], ids: [], exact: new Map(), byWord: new Map(), uses: new Map() };
  let at = 0;
  entries.forEach((e, i) => {
    if (e.attr === 'href' || e.attr === 'src' || (e.outside && isPiece(e)) || !LETTERS.test(e.norm)) return;
    const k = key(e.text);
    made!.starts.push(at);
    made!.ids.push(i);
    parts.push(k);
    at += k.length + 1;
    if (!made!.exact.has(k) && !isPiece(e)) made!.exact.set(k, i);
    for (const w of new Set(wordsIn(e))) {
      const list = made!.byWord.get(w);
      if (!list) made!.byWord.set(w, [i]);
      else if (list.length < 400) list.push(i);
      made!.uses.set(w, (made!.uses.get(w) ?? 0) + 1);
    }
  });
  made.all = parts.join('\n');
  stacks.set(entries, made);
  return made;
}

const keys = new WeakMap<SourceFile, string>();
const fileKey = (f: SourceFile): string => {
  let k = keys.get(f);
  if (k === undefined) keys.set(f, (k = key(f.content)));
  return k;
};

const fileWords = new WeakMap<SourceFile, Set<string>>();
const wordSet = (f: SourceFile): Set<string> => {
  let all = fileWords.get(f);
  if (!all) fileWords.set(f, (all = new Set(wordsOf(f.content))));
  return all;
};
const fileNumbers = new WeakMap<SourceFile, Set<string>>();
const numberSet = (f: SourceFile): Set<string> => {
  let all = fileNumbers.get(f);
  if (!all) fileNumbers.set(f, (all = new Set(f.content.match(/(?<![\d.])\d[\d.]*\d(?![\d.])/g) ?? [])));
  return all;
};
/** Whether a file says this. One or two words also turn up in notes and names in the code, so they have to stand alone there. */
const says = (f: SourceFile, k: string, words: string[]): boolean => {
  const all = fileKey(f);
  for (let i = all.indexOf(k); i >= 0; i = all.indexOf(k, i + 1)) {
    if (words.length > 2 || (/["'`>:]\s*$/.test(all.slice(Math.max(0, i - 12), i)) && /^\s*(?:["'`<]|$)/.test(all.slice(i + k.length, i + k.length + 12)))) return true;
  }
  return false;
};
/** The files that have all of these words somewhere. Searching every file for every text would take minutes on a large site. */
const filesWith = (files: SourceFile[], words: string[]): SourceFile[] => {
  // The longest word is the one the fewest files have.
  const all = [...new Set(words)].sort((a, b) => b.length - a.length);
  return files.filter((f) => { const has = wordSet(f); return all.every((w) => has.has(w)); });
};

/** Read through the files before they are asked about, a few at a time, so a server can answer others meanwhile. */
export async function readAhead(files: SourceFile[], rest: () => Promise<void>): Promise<void> {
  let since = Date.now();
  for (const f of files) {
    if (fileWords.has(f)) continue;
    wordSet(f);
    numberSet(f);
    if (Date.now() - since > 25) {
      await rest();
      since = Date.now();
    }
  }
}

/** Small letters, with every character keeping its place. */
const lower = (s: string) => {
  const all = s.toLowerCase();
  return all.length === s.length ? all : [...s].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join('');
};

const plainSign = (c: string) => (c === '\\' ? '' : c === '’' || c === '‘' ? "'" : c === '“' || c === '”' ? '"' : ' ');
const plains = new Map<string, { low: string; marks: [number, number][] }>();
/** A file with one kind of quote and single spaces, and where each part of it was. A pattern that allowed for both could take for ever. */
function plainly(content: string): { low: string; marks: [number, number][] } {
  const was = plains.get(content);
  if (was) return was;
  const marks: [number, number][] = [[0, 0]];
  let gone = 0;
  const plain = content.replace(/\s+|[\\’‘“”]/g, (c, i: number) => {
    const to = plainSign(c);
    if (to.length !== c.length) {
      gone += c.length - to.length;
      marks.push([i + c.length - gone, gone]);
    }
    return to;
  });
  if (plains.size > 30) plains.clear();
  const made = { low: lower(plain), marks };
  plains.set(content, made);
  return made;
}

/** The line some words are on, found by their first few words. */
export function lineOf(content: string, text: string): number | undefined {
  const words = normalize(text).split(' ');
  const { low, marks } = plainly(content);
  const tried = new Set<number>();
  for (const n of [words.length, 6, 3, 2, 1]) {
    if (n > words.length || tried.has(n)) continue;
    tried.add(n);
    const found = low.indexOf(lower(words.slice(0, n).join(' ').replace(/[\\’‘“”]/g, (c) => plainSign(c))));
    if (found < 0) continue;
    // The last place before it where the two texts drifted apart says how far.
    let from = 0;
    let to = marks.length - 1;
    while (from < to) {
      const mid = (from + to + 1) >> 1;
      if (marks[mid][0] <= found) from = mid;
      else to = mid - 1;
    }
    return content.slice(0, found + marks[from][1]).split('\n').length;
  }
}

/** What belongs to one page, set apart once and then asked many times. */
export interface PageOnly {
  paths: Set<string>;
  entries: SourceEntry[];
  files: SourceFile[];
}
export const pageOnly = (paths: Set<string>, entries: SourceEntry[], files: SourceFile[]): PageOnly => ({
  paths, entries: entries.filter((e) => paths.has(e.file)), files: files.filter((f) => paths.has(f.path)),
});

/**
 * What was found for each piece of wording. `made` holds the files this page is made from, when that is known: a word
 * or two are in many files by chance, and so are the pieces of a sentence, so those only count there.
 */
export function explainWords(texts: string[], entries: SourceEntry[], files: SourceFile[], unread: UnreadFile[] = [], made?: PageOnly): Why[] {
  // What this page's own files say comes before the same words anywhere else.
  const near = made && explainWords(texts, made.entries, made.files);
  const s = stack(entries);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const at = (id: number): Pick<Why, 'file' | 'line'> => {
    const e = entries[id];
    const content = byPath.get(e.file)?.content;
    return { file: e.file, ...(content === undefined ? {} : { line: content.slice(0, e.start).split('\n').length }) };
  };
  const cut = (text: string) => (text.length > 300 ? text.slice(0, 299) + '…' : text);
  const holds = (needle: string): number => {
    const found = s.all.indexOf(needle);
    if (found < 0) return -1;
    let low = 0;
    let high = s.starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (s.starts[mid] <= found) low = mid;
      else high = mid - 1;
    }
    return s.ids[low];
  };

  const one = (raw: string): Why => {
    const found = look(raw);
    const list = wordsOf(raw);
    const chance = made && found.why !== 'number' && found.file && !made.paths.has(found.file) && (found.why === 'pieces' || (list.length < 4 && raw.length < 32));
    return chance ? { why: 'none' } : found;
  };
  const look = (raw: string): Why => {
    const text = normalize(raw).slice(0, 2000);
    const k = key(text);
    if (!LETTERS.test(text)) {
      const digits = /\d[\d.,]*\d/.exec(text)?.[0].replace(/,/g, '');
      const homes = digits ? files.filter((f) => numberSet(f).has(digits)) : [];
      return homes.length === 1 ? { why: 'number', file: homes[0].path, line: lineOf(homes[0].content, digits!) } : { why: 'number' };
    }
    const exact = s.exact.get(k);
    if (exact === undefined && (DATE.test(text) || amount(text))) return { why: 'number' };
    if (exact !== undefined) return entries[exact].norm === text ? { why: 'code', ...at(exact) } : { why: 'changed', ...at(exact), says: cut(entries[exact].norm) };

    // Some of a longer text: cut off with dots, or one line of several.
    const short = /(?:…|\.\.\.)$/.test(text) ? key(text.replace(/\s*(?:…|\.\.\.)$/, '')) : k;
    const words = wordsOf(text);
    if (short.length >= 12 || words.length >= 3) {
      const id = holds(short);
      if (id >= 0) return { why: 'part', ...at(id), says: cut(entries[id].norm) };
    }

    const joined = pieces(text, entries, s);
    if (joined && joined.share >= 0.5) return { why: 'pieces', ...at(joined.id) };

    // In the files, but not where this editor changes words.
    if (k.length >= 6) {
      const own = filesWith(files, words).find((f) => says(f, k, words));
      const other = own ? [] : filesWith(unread, words).filter((f) => says(f, k, words));
      const out = other.find((f) => (f as UnreadFile).setting) ?? other[0];
      if (own) return { why: 'code', file: own.path, line: lineOf(own.content, text) };
      if (out) return { why: (out as UnreadFile).setting ? 'folder' : 'file', file: out.path, line: lineOf(out.content, text) };
    }

    const near = closest(words, entries, s);
    if (near >= 0) return { why: 'older', ...at(near), says: cut(entries[near].norm) };
    if (joined && joined.share >= 0.3) return { why: 'pieces', ...at(joined.id) };
    return { why: 'none' };
  };
  const seen = new Map<string, Why>();
  return texts.map((t, i) => {
    if (near && near[i].why !== 'none' && near[i].why !== 'older' && near[i].file) return near[i];
    if (!seen.has(t)) seen.set(t, one(t));
    return seen.get(t)!;
  });
}

/** The one file whose wording makes up the most of a text, and how much that is. */
function pieces(text: string, entries: SourceEntry[], s: Stacks): { id: number; share: number } | null {
  const mine = wordsOf(text);
  const have = new Set(mine);
  const padded = ' ' + mine.join(' ') + ' ';
  const total = padded.replace(/ /g, '').length;
  const fits = new Map<string, { id: number; words: string }[]>();
  const tried = new Set<number>();
  for (const w of have) {
    for (const id of s.byWord.get(w) ?? []) {
      if (tried.has(id)) continue;
      tried.add(id);
      const e = entries[id];
      // One word by itself is in many places. It only counts when the code fills something in beside it.
      const list = wordsIn(e);
      if (e.norm.length > text.length || (list.length < 2 && !e.part) || !list.every((x) => have.has(x)) || !/\p{L}{3,}/u.test(e.norm)) continue;
      if (padded.includes(' ' + list.join(' ') + ' ')) fits.set(e.file, [...(fits.get(e.file) ?? []), { id, words: list.join(' ') }]);
    }
  }
  let best: { id: number; share: number } | null = null;
  for (const list of fits.values()) {
    let rest = padded;
    let count = 0;
    list.sort((a, b) => b.words.length - a.words.length);
    for (const { words } of list) {
      const i = rest.indexOf(' ' + words + ' ');
      if (i < 0) continue;
      rest = rest.slice(0, i) + ' \n ' + rest.slice(i + words.length + 2);
      count += words.replace(/ /g, '').length;
    }
    const share = count / total;
    if (!best || share > best.share) best = { id: list[0].id, share };
  }
  return best;
}

/** The wording that shares the most words with a text, when it is clearly the same sentence in another version. */
function closest(words: string[], entries: SourceEntry[], s: Stacks): number {
  const mine = new Set(words);
  if (mine.size < 4) return -1;
  const score = new Map<number, number>();
  for (const w of [...mine].sort((a, b) => (s.uses.get(a) ?? 0) - (s.uses.get(b) ?? 0)).slice(0, 12)) for (const id of s.byWord.get(w) ?? []) score.set(id, (score.get(id) ?? 0) + 1);
  let best = -1;
  let top = 0.6;
  for (const [id] of [...score].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1]).slice(0, 40)) {
    // An address or a name in the code is not a sentence.
    if (!/\s/.test(entries[id].norm) || /\]\(|:\/\//.test(entries[id].norm)) continue;
    const theirs = new Set(wordsIn(entries[id]));
    const both = [...mine].filter((w) => theirs.has(w)).length;
    const alikeness = (2 * both) / (mine.size + theirs.size);
    if (alikeness > top) {
      top = alikeness;
      best = id;
    }
  }
  return best;
}

const SERVICES: [RegExp, string][] = [
  [/^(?:@sanity\/|next-sanity$|sanity$)/, 'Sanity'], [/^contentful$/, 'Contentful'], [/^@prismicio\//, 'Prismic'], [/strapi/, 'Strapi'],
  [/storyblok/, 'Storyblok'], [/^@supabase\//, 'Supabase'], [/^(?:firebase|firebase-admin|@firebase\/.*)$/, 'Firebase'], [/^airtable$/, 'Airtable'],
  [/^(?:@shopify\/(?!prettier|eslint|stylelint).*|shopify-buy)$/, 'Shopify'], [/^(?:wpapi|@wordpress\/.*)$/, 'WordPress'], [/^(?:@notionhq\/client|notion-client)$/, 'Notion'],
  [/^(?:payload|@payloadcms\/.*)$/, 'Payload'], [/^@directus\//, 'Directus'], [/^@tryghost\//, 'Ghost'], [/datocms/, 'DatoCMS'], [/^(?:@hygraph\/.*|graphcms.*)$/, 'Hygraph'],
  [/^@builder\.io\//, 'Builder.io'], [/^(?:mongoose|mongodb|pg|mysql2?|@prisma\/client|drizzle-orm|better-sqlite3|@libsql\/client|@neondatabase\/serverless|@planetscale\/database|convex)$/, 'a database'],
];

/** Where a project keeps wording outside its files, judged by what it is built with. */
export function wordServices(packageJson: string, files: SourceFile[] = []): string[] {
  let names: string[] = [];
  try {
    const pkg = JSON.parse(packageJson.replace(/^\ufeff/, ''));
    names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  } catch {
    /* no list to go by */
  }
  const found = new Set(names.flatMap((n) => SERVICES.filter(([r]) => r.test(n)).map(([, name]) => name)));
  if (files.some((f) => /\/wp-json\//.test(f.content))) found.add('WordPress');
  return [...found].sort((a, b) => Number(a === 'a database') - Number(b === 'a database')).slice(0, 3);
}

export interface PageCounts {
  total: number;
  editable: number;
  /** What the site answered with. */
  status?: number;
  url?: string;
  /** How many sentences the page's own files hold, how many of those are nowhere on the page, and one of them. */
  written?: number;
  unseen?: number;
  lost?: { file: string; says: string };
}

/** Sentences in the files only this page is made from, held against the wording that was found on the page. */
export function unseenWords(entries: SourceEntry[], own: Set<string>, used: Set<number>): Pick<PageCounts, 'written' | 'unseen' | 'lost'> {
  let written = 0;
  let unseen = 0;
  let lost: PageCounts['lost'];
  entries.forEach((e, id) => {
    // A post is looked at on its own. Wording in code can be a message that only shows at times, so only words between tags count.
    if (!own.has(e.file) || !['jsx-text', 'markup-text', 'md-text'].includes(e.kind) || e.attr || wordsOf(e.norm).length < 4) return;
    written++;
    if (used.has(id)) return;
    unseen++;
    if (!lost || (lost.says.length > 90 && e.norm.length < lost.says.length)) lost = { file: e.file, says: e.norm.slice(0, 200) };
  });
  return { written, unseen, lost };
}

/** True when so much of a page can't be changed that the page needs explaining, not each word. */
export const mostlyFixed = (total: number, editable: number): boolean => total >= 6 && total - editable >= 5 && (editable / total < 0.6 || (total - editable >= 40 && editable / total < 0.8));

export function explainPage(texts: string[], reasons: Why[], counts: PageCounts, services: string[] = [], copies: string[] = []): PageWhy | null {
  if (counts.status === 404 || counts.status === 410) return { cause: 'missing' };
  const said = reasons.flatMap((r, i) => (r.why === 'number' ? [] : [{ ...r, text: texts[i] }]));
  const old = said.filter((r) => r.why === 'older');
  // The files and the page are two versions of the same site. That is worth saying however much still matches by chance.
  const behind = old.length >= 4 && old.length >= said.length * 0.2;
  // Or the page was written anew: most of what its own files say is nowhere to be seen, and much of what is seen is in no file.
  const none = said.filter((r) => r.why === 'none');
  const rewritten = !!counts.lost && counts.unseen! >= 8 && counts.unseen! >= counts.written! * 0.6 && none.length + old.length >= 8 && none.length + old.length >= counts.total * 0.1;
  // Numbers, dates and times are meant to be filled in by the site. A page full of them has nothing wrong with it.
  const filled = reasons.length ? Math.round((counts.total - counts.editable) * (1 - said.length / reasons.length)) : 0;
  const low = mostlyFixed(counts.total - filled, counts.editable);
  if (!low && !behind && !rewritten) return null;
  if (!said.length) return { cause: 'mixed' };
  const share = (...kinds: WhyKind[]) => said.filter((r) => kinds.includes(r.why)).length / said.length;
  const most = (kind: WhyKind, name: (file: string) => string) => {
    const count = new Map<string, number>();
    for (const r of said) if (r.why === kind && r.file) count.set(name(r.file), (count.get(name(r.file)) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n]) => n);
  };
  // A finished page left beside the code that replaced it. The address shows the old one.
  if (copies.length > 1 && share('folder', 'file') >= 0.3) return { cause: 'copy', places: copies };
  if (share('folder') >= 0.4) return { cause: 'folder', places: most('folder', (f) => (f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : f)) };
  if (share('file') >= 0.4) return { cause: 'file', places: most('file', (f) => f) };
  if (!behind && rewritten) {
    const sample = none.find((r) => wordsOf(r.text).length >= 4) ?? old[0] ?? none[0];
    return { cause: 'older', example: { page: normalize(sample.text).slice(0, 200), ...counts.lost!, apart: true } };
  }
  if (behind || old.length >= 3 || share('older') >= 0.25) {
    const sample = [...old].sort((a, b) => a.text.length - b.text.length)[0];
    return { cause: 'older', example: { page: normalize(sample.text).slice(0, 200), file: sample.file!, says: sample.says! } };
  }
  if (share('pieces', 'part', 'changed', 'code') >= 0.5) return { cause: 'pieces', places: most('pieces', (f) => f) };
  if (share('none') >= 0.5) return services.length ? { cause: 'service', services } : { cause: 'unknown' };
  return { cause: 'mixed' };
}
