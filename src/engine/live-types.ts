/**
 * Contracts for "live" editing: sites built with a framework (Next.js, Vite + React, Astro, Vue,
 * Svelte, Markdown content), where the page in the browser is built from source files. We index every
 * piece of human-readable text in the source, match what is on the page to an index entry, and write
 * an edit back into the exact spot in the source file.
 */

export type EntryKind =
  | 'jsx-text' // text between JSX tags
  | 'string' // '...' or "..." literal in JS or TS
  | 'template' // `...` literal with no ${} parts
  | 'jsx-attr' // attribute value written as a plain string: alt="..."
  | 'markup-text' // text between tags in .astro, .vue, .svelte, .html
  | 'markup-attr' // quoted attribute value in those files
  | 'json-string' // string value in a .json file
  | 'md-text' // a run of text in Markdown or MDX prose
  | 'number' // a price, a count or a year written as a number: price: 24.99
  | 'yaml-text'; // a list item or a line of a text block in YAML (front matter or a data file)

export interface SourceEntry {
  /** Path relative to the repository root, forward slashes. */
  file: string;
  /** Range of the editable region in the file. For quoted strings this is inside the quotes. */
  start: number;
  end: number;
  kind: EntryKind;
  /** The value as a browser would show it (escapes decoded, JSX whitespace rules applied). */
  text: string;
  /** `text` prepared for matching: Unicode NFC, every run of whitespace turned into one space, trimmed. */
  norm: string;
  quote?: '"' | "'" | '`';
  /** What is around a string in a Vue template: the quotes of :label="'Park guide'", or the braces of {{ 'Park guide' }}. */
  inside?: '"' | "'" | '{';
  /** A line inside a YAML text block, which is written back as it is with no quoting. */
  block?: boolean;
  /** Attribute or property name when the string is the value of one (alt, href, title, label ...). */
  attr?: string;
  /** Nearest enclosing component, function or tag, for showing a person where the text lives. */
  hint?: string;
  /** The value belongs to a script, an embed, a form address or similar, which only an owner may change. */
  outside?: boolean;
  /** A value in the settings block at the top of a Markdown file, which lists of posts show too. */
  header?: boolean;
  /** Something is filled in right before these words ('<'), right after them ('>'), or both, as in "Hello {name}, welcome". */
  part?: '<' | '>' | '<>';
  /** With `part`: where the sentence begins that these words are one stretch of. */
  whole?: number;
  /** For a number: where the record it belongs to begins and ends, as in { name: 'Honey', price: 24.99 }. */
  within?: [number, number];
  /** For a number: the same value is in its record more than once, so the page can't tell which one it shows. 'price' when another one can be a price too. */
  twin?: boolean | 'price';
  /** Opening offset shared by attributes of one literal image tag. */
  imageStart?: number;
}

/** What an editor may not change: code, and numbers, which decide what people pay and what a limit is as often as they are shown. */
export const ownerOnly = (e: SourceEntry): boolean => !!e.outside || e.kind === 'number';

export interface SourceFile {
  path: string;
  content: string;
}

/** One piece of text found on the rendered page, in document order. */
export interface PageText {
  text: string;
  kind: 'text' | 'attr';
  /** For kind 'attr': the attribute name (alt, title, placeholder, href, aria-label). */
  attr?: string;
}

export interface MatchResult {
  /** Index into the entries array, or null when the text is not in the source or cannot be pinned down. */
  entry: number | null;
  /** Every entry whose text matches, when there is more than one and none could be chosen. */
  candidates: number[];
}
