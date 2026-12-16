/**
 * What somebody with the editor role may publish. The browser is never trusted here: every file an editor
 * sends is compared with the saved one, and anything that could run code or pull in outside content is turned away.
 */
import { parse, parseFragment } from 'parse5';
import { indexFile } from '../engine/live-index.ts';
import type { SourceEntry } from '../engine/live-types.ts';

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

/** Files that set up the site instead of holding its wording. */
export function isSetupFile(path: string): boolean {
  return /(?:^|\/)(?:[^/]+\.config\.[^/]+|[^/]*rc\.(?:json|ya?ml|[cm]?js)|(?:docker-)?compose[^/]*\.ya?ml|middleware\.[^/]+|instrumentation[^/]*|(?:vercel|netlify|firebase|wrangler|turbo|nx|lerna|composer|deno|app|manifest|railway|fly|render|now|staticwebapp\.config)\.(?:json|ya?ml)|\.[^/]+)$/i.test(path) ||
    /(?:^|\/)(?:app|pages)\/(?:.*\/)?api\//i.test(path) || /(?:^|\/)route\.[cm]?[jt]s$/i.test(path);
}

const TEXT = new Set(['jsx-text', 'markup-text']);

/** Why an editor may not change this piece of wording to that, or null when it is fine. */
function wordingProblem(entry: SourceEntry, text: string): string | null {
  if (entry.text === text) return null;
  if (entry.outside) return 'changes a script, an embed or a form';
  // Text between tags is always shown as text. Anything else could end up in a link or be shown as HTML.
  if (TEXT.has(entry.kind) || (entry.kind === 'md-text' && !entry.attr)) return null;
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
    // Nothing left, or a single character, which the index does not list.
    if (e.outside) return 'changes a script, an embed or a form';
    if (e.kind === 'jsx-text') at += /^\s*(?:\{' '\})*\s*/.exec(rest)![0].length;
    else if (e.kind === 'markup-text') at += lead.length;
    else if (e.quote && e.quote !== '`') at += /^[ \t]*[^\s\\"'`<>{}$]?[ \t]*/.exec(rest)![0].length;
    else if (e.quote === '`' && !prose) at += /^\s*[^\s\\"'`<>{}$]?\s*/.exec(rest)![0].length;
  }
  return after.slice(at) === before.slice(from) ? null : more;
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
