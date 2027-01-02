/**
 * What somebody with the editor role may publish. The browser is never trusted here: every file an editor
 * sends is compared with the saved one, and anything that could run code or pull in outside content is turned away.
 */
import { parse, parseFragment } from 'parse5';
import { indexFile } from '../engine/live-index.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { themeChanges, ThemeError } from '../engine/theme.ts';
import { INLINE_ATOMIC, INLINE_TEXT, isTextBlock, SourceDoc, type SNode } from '../engine/source.ts';

const squeeze = (s: string) => s.replace(/[\u0000-\u0020\u007f-\u00a0\u200b-\u200f\u2028\u2029\ufeff]/g, '');

/** An address that runs code instead of opening a page. */
export function unsafeAddress(value: string): boolean {
  return /^(?:javascript|vbscript|livescript):|^data:(?!image\/)/i.test(squeeze(value));
}

type Item = { nodeName: string; tagName?: string; attrs?: { name: string; value: string; prefix?: string }[]; childNodes?: Item[]; content?: Item; value?: string; data?: string };

const OUTSIDE = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'form', 'portal', 'style']);
const ADDRESS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'poster', 'background', 'to', 'from', 'by']);

/** A description of everything in some HTML that can run code, send a form or bring in outside content. */
export function risks(html: string): Set<string> {
  const out = new Set<string>();
  const inner = (n: Item): string => (n.childNodes || []).map((c) => c.value || '').join('');
  const walk = (n: Item): void => {
    if (n.nodeName === '#comment' && /^\s*#/.test(n.data || '')) out.add('include ' + n.data);
    const tag = (n.tagName || '').toLowerCase().replace(/^.*:/, '');
    if (tag) {
      const attrs = (n.attrs || []).map((a) => ({ name: (a.prefix ? a.prefix + ':' : '') + a.name.toLowerCase(), value: a.value }));
      const all = attrs.map((a) => `${a.name}=${a.value}`).sort().join('\n');
      const get = (name: string) => attrs.find((a) => a.name === name)?.value || '';
      if (OUTSIDE.has(tag)) {
        // Facts for search engines are data. They never run.
        const facts = tag === 'script' && get('type').trim().toLowerCase() === 'application/ld+json' && !attrs.some((a) => a.name === 'src') && isJson(inner(n));
        if (!facts) out.add(`${tag}\n${all}\n${tag === 'script' || tag === 'style' ? inner(n) : ''}`);
      }
      if (tag === 'meta' && get('http-equiv')) out.add(`meta\n${all}`);
      if (tag === 'link' && /stylesheet|import|preload|prefetch|manifest|preconnect/i.test(get('rel'))) out.add(`link\n${all}`);
      if (/^(?:animate\w*|set)$/.test(tag) && /^(?:xlink:)?href$|^on/i.test(get('attributename').trim())) out.add(`${tag}\n${all}`);
      for (const a of attrs) {
        // Handlers written for the browser, and the ones Alpine, Vue, Angular and htmx read from the page.
        if (/^(?:on|[@:#(\[*]|x-|v-|ng-|hx-|data-hx-)/.test(a.name) || a.name === 'srcdoc' || a.name === 'formaction' || a.name === 'ping') out.add(`${tag} ${a.name}=${a.value}`);
        else if (ADDRESS.has(a.name) && unsafeAddress(a.value)) out.add(`${tag} ${a.name}=${a.value}`);
      }
      if (tag === 'noscript') for (const r of risks(inner(n))) out.add(r);
    }
    for (const c of n.childNodes || []) walk(c);
    if (n.content) walk(n.content);
  };
  walk((/^\s*(?:<!doctype|<html|<head|<body)/i.test(html) ? parse(html) : parseFragment(html)) as unknown as Item);
  return out;
}

function isJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** True when a page holds something risky that the version before it did not. */
export function addsRisk(before: string, after: string): boolean {
  const had = risks(before);
  for (const r of risks(after)) if (!had.has(r)) return true;
  return false;
}

const same = (doc: SourceDoc, a: SNode, other: SourceDoc, b: SNode, name: string) => (doc.attr(a, name) ?? '') === (other.attr(b, name) ?? '');

/**
 * True when the parts of a page are not the ones it had, in the same order: something was moved, copied, added or
 * removed. Changing words inside a piece of text, and swapping a picture for another, leave the parts as they were.
 */
export function movesSections(before: string, after: string): boolean {
  const [was, now] = [new SourceDoc(before), new SourceDoc(after)];
  const parts = (list: SNode[]) => list.filter((n) => n.kind === 'el' && !n.inHead && n.tag !== 'head');
  const inline = (list: SNode[]): boolean => list.every((n) => n.kind !== 'el' || INLINE_ATOMIC.has(n.tag) || (INLINE_TEXT.has(n.tag) && inline(n.children)));
  const differ = (from: SNode[], to: SNode[]): boolean => {
    const [a, b] = [parts(from), parts(to)];
    if (a.length !== b.length) return true;
    if (a.some((n, i) => n.tag !== b[i].tag || !same(was, n, now, b[i], 'id') || !same(was, n, now, b[i], 'class'))) return true;
    // Two parts that look alike and changed places. Words typed over one another are not a move.
    const [old, fresh] = [a.map((n) => was.slice(n)), b.map((n) => now.slice(n))];
    const swapped = a.some((n, i) => old[i] !== fresh[i] && parts(n.children).length > 0 && !isTextBlock(was, n)
      && old.some((x, j) => j !== i && x === fresh[i] && fresh[j] !== x));
    if (swapped) return true;
    // Parts with only words in them moved when each holds exactly what another one held, all the way round. Cells of a table are typed into.
    const [held, holds] = [old, fresh].map((list) => list.map((s) => s.replace(/\s+/g, '')));
    const typed = a.map((n, i) => !['td', 'th'].includes(n.tag) && held[i] !== holds[i]);
    const where = new Map<string, number[]>();
    held.forEach((s, i) => typed[i] && where.set(s, [...(where.get(s) ?? []), i]));
    // 1 while a part is being followed, 2 once it is known to lead nowhere. Coming back to a 1 is a full round.
    const seen = new Uint8Array(a.length);
    const round = (i: number): boolean => {
      if (seen[i]) return seen[i] === 1;
      seen[i] = 1;
      for (const j of where.get(holds[i]) ?? []) if (round(j)) return true;
      seen[i] = 2;
      return false;
    };
    if (typed.some((t, i) => t && round(i))) return true;
    return a.some((n, i) => {
      // What is inside a piece of text is typing, as long as it is still text.
      if (isTextBlock(was, n)) return !inline(b[i].children);
      // The other sizes of a picture may be dropped when the picture is replaced. The picture itself stays, and nothing joins it.
      if (n.tag === 'picture') {
        const size = (c: SNode) => c.kind === 'el' && c.tag === 'source';
        const [sizes, rest] = [(list: SNode[]) => list.filter(size), (list: SNode[]) => list.filter((c) => !size(c))];
        return sizes(b[i].children).length > sizes(n.children).length || differ(rest(n.children), rest(b[i].children));
      }
      return differ(n.children, b[i].children);
    });
  };
  return differ(was.root, now.root);
}

/** Everything a page says to Google and to the sites it is shared on, to compare two versions of it. */
export function pageSettings(html: string): string {
  const doc = new SourceDoc(html);
  const out: string[] = [];
  const walk = (list: SNode[]) => {
    for (const n of list) {
      if (n.kind !== 'el') continue;
      const facts = n.tag === 'script' && (doc.attr(n, 'type') || '').trim().toLowerCase() === 'application/ld+json';
      if (n.tag === 'head') out.push(doc.inner(n));
      else if (n.inHead || facts || (!n.foreign && ['title', 'meta', 'link', 'base'].includes(n.tag))) out.push(doc.slice(n));
      else walk(n.children);
    }
  };
  walk(doc.root);
  return out.join('\n');
}

/** Files a host or a framework runs on the server by where they are or how they are named. They hold no wording. */
export function isServerFile(path: string): boolean {
  return /^(?:api|functions|netlify\/(?:edge-)?functions|supabase\/functions)\//i.test(path) || /(?:^|\/)(?:[^/]*\.server|\+server)\.[^/]+$/i.test(path);
}

/** Files that set up the site instead of holding its wording. */
export function isSetupFile(path: string): boolean {
  return isServerFile(path) || /(?:^|\/)(?:[^/]+\.config\.[^/]+|[^/]*rc\.(?:json|ya?ml|[cm]?js)|(?:docker-)?compose[^/]*\.ya?ml|middleware\.[^/]+|instrumentation[^/]*|(?:vercel|netlify|firebase|wrangler|turbo|nx|lerna|composer|deno|app|manifest|railway|fly|render|now|staticwebapp\.config)\.(?:json|ya?ml)|\.[^/]+)$/i.test(path) ||
    /(?:^|\/)(?:app|pages)\/(?:.*\/)?api\//i.test(path) || /(?:^|\/)route\.[cm]?[jt]s$/i.test(path);
}

const TEXT = new Set(['jsx-text', 'markup-text']);

const breaks = (raw: string) => raw.match(/\r\n?|\n/g)?.length ?? 0;
/** Where a link in Markdown goes from its words to its address. */
const links = (raw: string) => (raw.match(/\\[\s\S]|\]\(/g) ?? []).filter((m) => m === '](').length;

/** Why an editor may not change this piece of wording to that, or null when it is fine. */
function wordingProblem(entry: SourceEntry, text: string): string | null {
  if (entry.text === text) return null;
  if (entry.kind === 'number') return 'changes a price or another number';
  if (entry.outside) return 'changes a script, an embed or a form';
  // Text between tags is always shown as text. Anything else could end up in a link or be shown as HTML.
  if (TEXT.has(entry.kind) || (entry.kind === 'md-text' && !entry.attr)) return null;
  // Each stretch of a sentence is looked at by itself, so a tag begun in one could be finished in the next.
  if (entry.part && (entry.kind === 'template' || entry.kind === 'string') && /<(?:[a-z!/?]|\s*$)/i.test(text) && !/<(?:[a-z!/?]|\s*$)/i.test(entry.text)) return 'adds a script, an embed or a form';
  if (unsafeAddress(text) && !unsafeAddress(entry.text)) return 'adds a link that runs code';
  if (/<\/?[a-z!]/i.test(text) && (addsRisk(entry.text, text) || (/<\/(?:script|style)/i.test(text) && !/<\/(?:script|style)/i.test(entry.text)))) return 'adds a script, an embed or a form';
  // The address of a server the site's code talks to is not wording, even though it is written as text.
  const host = (s: string) => /^\s*(?:https?:|wss?:)?\/\/([^/?#]*)/i.exec(s)?.[1].toLowerCase();
  const server = /api|endpoint|webhook|server|backend|origin|base_?url|host|token|secret|key$/i;
  if (entry.kind !== 'jsx-attr' && entry.kind !== 'markup-attr' && host(entry.text) && host(text) !== host(entry.text) && server.test(entry.attr || entry.hint || '')) return 'changes a server address';
  return null;
}

/**
 * Compare a code file with the version an editor sends. Walks both side by side: everything outside the
 * wording has to be the same to the letter, and every piece of wording has to still be one piece of wording.
 * Returns what is wrong, or null when only wording changed.
 */
export function codeProblem(path: string, before: string, after: string): string | null {
  if (before === after) return null;
  const more = 'touches more than wording';
  if (isSetupFile(path)) return more;
  const old = indexFile({ path, content: before });
  const now = new Map(indexFile({ path, content: after }).map((e) => [e.start, e]));
  const prose = /\.(?:mdx?|mdoc|markdown|ya?ml)$/i.test(path);
  let from = 0;
  let at = 0;
  // Where each piece starts and ends in the saved file, with the space around it when that is free to change.
  const spans = old.map((e, i) => {
    let { start, end } = e;
    if (e.kind === 'markup-text') {
      while (start > (old[i - 1]?.end ?? 0) && /\s/.test(before[start - 1])) start--;
      while (/\s/.test(before[end] || '')) end++;
    }
    return { start, end };
  });
  for (const [i, e] of old.entries()) {
    const { start, end } = spans[i];
    if (start < from) return more;
    /** What has to follow this piece. */
    const next = before.slice(end, spans[i + 1]?.start);
    const gap = before.slice(from, start);
    if (!after.startsWith(gap, at)) return more;
    at += gap.length;
    from = end;

    // What the writer may put around a piece: spaces kept in JSX, quotes around a YAML value, longer code marks.
    const rest = after.slice(at, at + 200_000);
    let lead = '';
    if (e.kind === 'jsx-text') lead = /^\s*(?:\{' '\})+/.exec(rest)?.[0] || '';
    else if (e.kind === 'markup-text') lead = /^\s*/.exec(rest)![0];
    else if (prose && e.quote === '`') lead = /^[` ]*/.exec(rest)![0];
    else if (prose && !e.quote && !e.block && (e.attr || e.kind === 'yaml-text') && !now.has(at)) lead = /^"/.exec(rest)?.[0] || '';
    else if (prose && !e.quote && !e.attr && e.kind === 'md-text') {
      // A list or heading mark typed at the start of a line is still prose.
      lead = /^[ \t]*/.exec(rest)![0];
      if (!now.has(at + lead.length)) lead = /^[ \t]*(?:(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+)*/.exec(rest)![0];
    }

    const found = now.get(at + lead.length);
    if (found && found.kind === e.kind && found.attr === e.attr && found.block === e.block && (found.quote === e.quote || (lead === '"' && found.quote === '"'))) {
      const raw = after.slice(found.start, found.end);
      // Svelte reads braces inside a quoted attribute as code.
      if (/\.svelte$/i.test(path) && e.kind === 'markup-attr' && /[{}]/.test(raw) && raw !== before.slice(e.start, e.end)) return more;
      // The editor never adds a line or a link to a stretch of Markdown, and a line can turn the next one into something else.
      if (e.kind === 'md-text') {
        const was = before.slice(e.start, e.end);
        if (breaks(raw) > breaks(was) || (!e.attr && e.quote !== '`' && (links(raw) > links(was) || (/(?<!\\)<[!?]/.test(raw) && !/(?<!\\)<[!?]/.test(was))))) return more;
        if (e.quote === '`' && breaks(raw) && /<[a-z!/?]/i.test(raw) && !/<[a-z!/?]/i.test(was)) return more;
      }
      const problem = wordingProblem(e, found.text);
      if (problem) return problem;
      at = found.end;
      if (e.kind === 'jsx-text') {
        // Spaces the writer kept at the end, unless they were there before.
        let skip = 0;
        while (!after.startsWith(next, at + skip)) {
          const more = /^(?:\{' '\}|\s+)/.exec(after.slice(at + skip, at + skip + 2000))?.[0];
          if (!more) break;
          skip += more.length;
        }
        at += skip;
      }
      else if (e.kind === 'markup-text') at += /^\s*/.exec(after.slice(at))![0].length;
      else if (lead) {
        const tail = [...lead].reverse().join('');
        if (after.startsWith(tail, at)) at += tail.length;
        else if (/["`]/.test(lead)) return more;
      }
      if (prose && !e.quote && !e.attr && e.kind === 'md-text') {
        const spaces = /^[ \t]*/.exec(after.slice(at))![0].length;
        if (!/^[ \t]/.test(before.slice(end))) at += spaces;
      }
      continue;
    }
    // Nothing left, or a single character, which the index does not list. A number has to stay one.
    if (e.kind === 'number') return more;
    if (e.outside) return 'changes a script, an embed or a form';
    if (e.kind === 'jsx-text') at += /^\s*(?:\{' '\})*\s*/.exec(rest)![0].length;
    else if (e.kind === 'markup-text') at += lead.length;
    else if (e.quote && e.quote !== '`') at += /^[ \t]*[^\s\\"'`<>{}$]?[ \t]*/.exec(rest)![0].length;
    else if (e.quote === '`' && !prose) at += /^\s*[^\s\\"'`<>{}$]?\s*/.exec(rest)![0].length;
  }
  return after.slice(at) === before.slice(from) ? null : more;
}

/** Said to somebody with the editor role who tries to change the site's look. */
export const DESIGN_OWNER = "Only an owner can change the site's colors, fonts and spacing.";

/**
 * Compare a stylesheet, or a page with a style block, with the version somebody sends. Everything outside
 * the site's design values has to be the same to the letter, and each new value has to be one that can
 * never end its own line or bring in anything from outside the site.
 * Returns what is wrong as a whole sentence, or null when only design values changed.
 */
export function themeProblem(path: string, before: string, after: string): string | null {
  if (before === after) return null;
  try {
    return themeChanges(path, before, after) ? null : 'That change touches more of the stylesheet than its colors, fonts and sizes, so it was not published.';
  } catch (e) {
    if (e instanceof ThemeError) return e.message;
    throw e;
  }
}

/** True when a page differs from its saved version in nothing but the design values of its style blocks. */
export function onlyTheme(path: string, before: string, after: string): boolean {
  if (before === after) return false;
  try {
    return !!themeChanges(path, before, after)?.length;
  } catch (e) {
    // A design value changed into something it may not be is still only a change to the design.
    if (e instanceof ThemeError) return true;
    throw e;
  }
}

/** Reject SVG files that carry scripts. An SVG opened on its own runs them like a page would. */
export function svgProblem(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return 'This SVG is not saved as UTF-8 text.';
  }
  if (text.includes('\0') || /<\?xml[^>]*encoding\s*=\s*["'](?!utf-?8["'])/i.test(text)) return 'This SVG is not saved as UTF-8 text.';
  if (/<!ENTITY|<!DOCTYPE[^>]*\[|<\?xml-stylesheet/i.test(text)) return 'This SVG loads outside content.';
  if (/<\s*(?:[\w.-]+:)?(?:script|handler|listener)(?![\w.-])/i.test(text)) return 'This SVG contains a script.';
  if (/<\s*(?:[\w.-]+:)?(?:foreignObject|iframe|embed|object|audio|video|link|meta|base|form)(?![\w.-])/i.test(text)) return 'This SVG embeds outside content.';
  if (/[\s"'\/]on[a-z]+\s*=/i.test(text) || /attributeName\s*=\s*["']?\s*on/i.test(decode(text))) return 'This SVG contains event handlers.';
  const plain = squeeze(decode(text));
  if (/(?:javascript|vbscript|livescript):|data:(?:text\/(?:html|xml|javascript)|application\/(?:xhtml|xml|javascript))/i.test(plain)) return 'This SVG contains a script link.';
  return null;
}

/** Character references in attribute values, decoded twice in case one hides another. */
function decode(s: string): string {
  const once = (t: string) => t.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|colon|tab|newline|lt|gt|quot|apos));?/gi, (all, d, h, name) => {
    if (name) return ({ amp: '&', colon: ':', tab: '\t', newline: '\n', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[name.toLowerCase()];
    const n = d ? Number(d) : parseInt(h, 16);
    return n <= 0x10ffff ? String.fromCodePoint(n) : all;
  });
  return once(once(s));
}
