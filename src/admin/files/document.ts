/** Browser-only use of the same source reader and exact writer as the installed editor.
 * A wording sheet never supplies source, markup, a path to write, or edit offsets.
 * A recipient rebuilds the allowed list from their own original before previewing any edit.
 */
import { indexFile } from '../../engine/live-index.ts';
import { writeEntries } from '../../engine/live-write.ts';
import type { SourceEntry } from '../../engine/live-types.ts';

export const EXTENSIONS = '.html,.htm,.jsx,.tsx,.astro,.svelte,.vue,.md,.markdown,.mdx';
export const SHEET = '.pagemancer';
export const LIMIT = 1_500_000;
const MAX_WORDS = 3000;
const MAX_FIELD = 12000;
const badChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
export interface Line { label: string; text: string }
export interface Document {
  name: string;
  fingerprint: string;
  lines: Line[];
  values: string[];
  source?: { content: string; entries: SourceEntry[] };
}

const labels: Record<string, string> = {
  alt: 'Image description', title: 'Title', placeholder: 'Field hint', 'aria-label': 'Accessible label',
  h1: 'Main heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading',
  a: 'Link text', button: 'Button', p: 'Paragraph', li: 'List item', blockquote: 'Quote',
};
function labelOf(content: string, e: SourceEntry) {
  if (e.attr) return labels[e.attr] || 'Text';
  if (e.kind === 'md-text') return /(?:^|\n)#{1,6} +$/.test(content.slice(Math.max(0, e.start - 10), e.start)) ? 'Heading' : 'Text';
  const tag = e.hint || content.slice(Math.max(0, e.start - 256), e.start).match(/<([\w-]+)[^<>]*>\s*$/)?.[1];
  const tagName = tag?.toLowerCase() || '';
  return Object.hasOwn(labels, tagName) ? labels[tagName] : 'Text';
}
function allowed(e: SourceEntry) {
  if (e.outside || e.header || !e.text.trim() || e.text.length > MAX_FIELD || badChars.test(e.text)) return false;
  if (e.kind === 'markup-attr' || e.kind === 'jsx-attr') return /^(alt|title|placeholder|aria-label)$/.test(e.attr || '');
  return e.kind === 'jsx-text' || e.kind === 'markup-text' || (e.kind === 'md-text' && !e.attr && !e.quote);
}
function validName(name: string) {
  return name.length <= 240 && !badChars.test(name) && !/[\\/\r\n]/.test(name) &&
    EXTENSIONS.split(',').some(ext => name.toLowerCase().endsWith(ext));
}
function validText(s: unknown): s is string {
  return typeof s === 'string' && s.length <= MAX_FIELD && !!s.trim() && !badChars.test(s);
}
export function decode(data: ArrayBuffer): string {
  // Keep UTF-8 BOM and CRLF exactly as supplied.
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data); }
  catch { throw Error('Choose a UTF-8 text file. This file uses another format.'); }
}
export async function openSource(name: string, content: string): Promise<Document> {
  if (!validName(name)) throw Error('Choose a page file or a Pagemancer wording sheet.');
  const bytes = new TextEncoder().encode(content);
  if (bytes.length > LIMIT || content.includes('\0')) throw Error('Choose a UTF-8 page file up to 1.5 MB.');
  const entries = indexFile({ path: name, content }).filter(allowed);
  if (!entries.length) throw Error('We couldn’t find editable wording here. Try a page with the words in the markup or Markdown. This editor skips scripts and data lists.');
  if (entries.length > MAX_WORDS) throw Error('This page has too many text fields. Choose a smaller file.');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  const lines = entries.map(e => ({ label: labelOf(content, e), text: e.text }));
  return { name, fingerprint, lines, values: lines.map(l => l.text), source: { content, entries } };
}

export function readSheet(raw: string): Document {
  const invalid = 'This wording sheet is incomplete or damaged. Ask for another copy.';
  let obj;
  try { obj = JSON.parse(raw); } catch { throw Error(invalid); }
  if (!obj || obj.format !== 'pagemancer-words-1' || typeof obj.name !== 'string' || !validName(obj.name) ||
      typeof obj.fingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(obj.fingerprint) ||
      !Array.isArray(obj.lines) || !obj.lines.length || obj.lines.length > MAX_WORDS ||
      !Array.isArray(obj.values) || obj.values.length !== obj.lines.length || !obj.values.every(validText)) throw Error(invalid);
  const lines = obj.lines.map((line: Line) => {
    if (!line || !validText(line.text) || typeof line.label !== 'string' || ![...Object.values(labels), 'Text'].includes(line.label)) throw Error(invalid);
    return { label: line.label, text: line.text };
  });
  return { name: obj.name, fingerprint: obj.fingerprint, lines, values: obj.values };
}
export function writeSheet(doc: Document, values: string[]): string {
  const result = JSON.stringify({ format: 'pagemancer-words-1', name: doc.name, fingerprint: doc.fingerprint, lines: doc.lines, values });
  if (new TextEncoder().encode(result).length > LIMIT * 4) throw Error('This wording sheet is too large. Shorten your edits and try again.');
  readSheet(result);
  return result;
}
export function applySheet(original: Document, sheet: Document): Document {
  if (!original.source || original.fingerprint !== sheet.fingerprint || original.name !== sheet.name ||
      original.lines.length !== sheet.lines.length || original.lines.some((l, i) => l.text !== sheet.lines[i].text || l.label !== sheet.lines[i].label)) {
    throw Error('This sheet belongs to a different file or an older version. Open the exact original or start with a fresh sheet.');
  }
  return { ...original, values: [...sheet.values] };
}
export function exportPage(doc: Document, values: string[]): string {
  if (!doc.source || values.length !== doc.lines.length || !values.every(validText)) throw Error('Open the original page and check each change first.');
  const { content, entries } = doc.source;
  const edits = entries.flatMap((entry, i) => entry.text === values[i] ? [] : [{ entry, newText: values[i] }]);
  for (const { entry, newText } of edits) {
    if (entry.kind === 'md-text' && (/[\r\n]/.test(newText) ||
        /^(?:#{1,6}\s|[-+*>]\s|\d+[.)]\s|---|===|~~~|`{3}|<|import\s|export\s)/.test(newText))) {
      throw Error('Keep Markdown edits on one line and leave out formatting at the start.');
    }
  }
  // Leave the source untouched if the writer can't reproduce the requested text at the same locations.
  const updated = writeEntries(content, edits);
  const next = indexFile({ path: doc.name, content: updated }).filter(allowed);
  if (next.length !== entries.length || next.some((e,i) => e.kind !== entries[i].kind || e.attr !== entries[i].attr ||
      e.text !== values[i])) throw Error('One of these edits changes the page structure. Use plain text and keep each field on one line.');
  return updated;
}
