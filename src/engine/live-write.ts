import { indexFile } from './live-index.ts';
import type { SourceEntry } from './live-types.ts';

type Edit = { entry: SourceEntry; newText: string };

function escapeEntities(value: string): string {
  return value.replace(/&(?=(?:#(?:x[\da-f]+|\d+)|[a-z][a-z\d]*);)/gi, '&amp;');
}

function escapeAttribute(value: string, quote: SourceEntry['quote']): string {
  return quote === "'" ? value.replaceAll("'", '&apos;') : value.replaceAll('"', '&quot;');
}

function jsxText(raw: string, value: string): string {
  const before = raw.slice(0, raw.length - raw.trimStart().length);
  const after = raw.slice(raw.trimEnd().length);
  const escaped = escapeEntities(value)
    .replaceAll('{', '&#123;').replaceAll('}', '&#125;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replace(/^ +| +$/g, spaces => "{' '}".repeat(spaces.length));
  return before + escaped + after;
}

function jsString(text: string, quote: string): string {
  const escaped = text.replaceAll('\\', '\\\\').replaceAll(quote, '\\' + quote)
    .replaceAll('\r', '\\r').replaceAll('\n', '\\n');
  return quote === '`' ? escaped.replaceAll('$' + '{', '\\$' + '{') : escaped;
}

function markdown(content: string, { entry, newText: typed }: Edit): string {
  const { start, end, quote, attr } = entry;
  // A piece of prose is one line. A line break inside it could start a list, a heading or a line of code.
  const newText = quote === '"' ? typed : typed.replace(/\s*[\r\n]+\s*/g, ' ');
  if (quote === '"') return JSON.stringify(newText).slice(1, -1);
  if (quote === "'") return newText.replaceAll("'", "''");
  if (quote === '`') {
    const ticks = content.slice(0, start).match(/`+$/)?.[0] ?? '`';
    // Backslashes do not escape backticks in a code span. Extend both delimiters.
    const longest = newText.match(/`+/g)?.reduce((n, span) => Math.max(n, span.length), 0) ?? 0;
    const extra = '`'.repeat(Math.max(0, longest + 1 - ticks.length));
    const pad = newText.startsWith('`') || newText.endsWith('`') ? ' ' : '';
    return extra + pad + newText + pad + extra;
  }
  const line = content.slice(content.lastIndexOf('\n', start - 1) + 1, start);
  if (attr && line.trim() === attr + ':') {
    return /^(?:\s|[!&*#>{}[\]|'"%@`]|true$|false$|null$|~$|[-+]?\d+(?:\.\d+)?$)|:\s|\s#|\s$|[\r\n]/i.test(newText)
      ? JSON.stringify(newText) : newText;
  }

  const raw = content.slice(start, end);
  const url = attr === 'href' || attr === 'src';
  const escaped = newText.replace(/[\\*_`[\]<>~|()]/g, (char, i: number) => {
    if (char === '\\') return /[\\*_`[\]<>~|()]/.test(newText[i + 1] ?? '') ? '\\\\' : char;
    if (char === '(' || char === ')') return url ? '\\' + char : char;
    if (char === '~' && newText[i + 1] !== '~') return char;
    if (raw[i] === char && entry.text[i] === char && raw[i - 1] !== '\\') return char;
    return '\\' + char;
  });
  const result = escapeEntities(escaped);
  if (!/\.mdx$/i.test(entry.file)) return result;
  // A line that opens with one of these words is read as code.
  return (line.trim() ? result : result.replace(/^(?:import|export)\b/, word => `&#${word.charCodeAt(0)};${word.slice(1)}`))
    .replaceAll('{', '&#123;').replaceAll('}', '&#125;');
}

function replacement(content: string, edit: Edit): string {
  const { entry, newText } = edit;
  const { start, end, quote } = entry;
  if (newText === entry.text) return content.slice(start, end);
  switch (entry.kind) {
    case 'jsx-text':
      return jsxText(content.slice(start, end), newText);
    case 'jsx-attr':
      return escapeAttribute(escapeEntities(newText), quote);
    case 'string':
    case 'template':
      return jsString(newText, quote!);
    case 'json-string':
      return JSON.stringify(newText).slice(1, -1);
    case 'markup-text':
      return newText.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('{', '&#123;').replaceAll('}', '&#125;');
    case 'markup-attr':
      return escapeAttribute(/\.svelte$/i.test(entry.file)
        // Svelte reads braces inside quotes as code.
        ? newText.replaceAll('&', '&amp;').replaceAll('{', '&#123;').replaceAll('}', '&#125;')
        : newText.replaceAll('&', '&amp;'), quote);
    case 'md-text':
      return markdown(content, edit);
    case 'yaml-text': {
      const text = newText.replace(/\s*[\r\n]+\s*/g, ' ').trim();
      if (entry.block) return text;
      if (quote === '"') return JSON.stringify(text).slice(1, -1);
      if (quote === "'") return text.replaceAll("'", "''");
      return /^(?:\s|[!&*#>{}[\]|'"%@`-]|true$|false$|null$|~$|[-+]?\d+(?:\.\d+)?$)|:\s|\s#|\s$/i.test(text) ? JSON.stringify(text) : text;
    }
  }
}

export function writeEntry(content: string, entry: SourceEntry, newText: string): string {
  return writeEntries(content, [{ entry, newText }]);
}

export function writeEntries(content: string, edits: Edit[]): string {
  if (!edits.length) return content;
  const sorted = [...edits].sort((a, b) => b.entry.start - a.entry.start);
  const path = sorted[0].entry.file;
  const current = new Map(indexFile({ path, content }).map(entry => [entry.start, entry]));
  const chunks: string[] = [];
  let boundary = content.length;
  for (const edit of sorted) {
    const { file, start, end, text, kind, quote } = edit.entry;
    if (end > content.length) throw new Error('source changed');
    if (end > boundary || start === boundary && chunks.length) throw new Error('overlapping edits');
    const found = current.get(start);
    if (file !== path || !found || found.end !== end || found.kind !== kind ||
        found.quote !== quote || found.text !== text) throw new Error('source changed');
    chunks.push(content.slice(end, boundary), replacement(content, edit));
    boundary = start;
  }
  chunks.push(content.slice(0, boundary));
  return chunks.reverse().join('');
}
