/**
 * The site's design values: the variables its own stylesheet declares for colors, fonts, corner
 * rounding, spacing and timing. Each one is found with the exact place of its value in the file, so
 * a change is a small splice into that spot and nothing around it moves.
 *
 * Only variables the whole site reads count: the ones on `:root`, `html` and `body`, the ones in a
 * Tailwind `@theme` block, and their dark versions. A site with no such variables has no design values here.
 */
import { SourceDoc } from './source.ts';
import type { SourceFile } from './live-types.ts';

export type ThemeKind = 'color' | 'length' | 'number' | 'font' | 'time' | 'easing' | 'shadow' | 'other';
export type ThemeGroup = 'colors' | 'type' | 'spacing' | 'buttons' | 'motion' | 'other';

export interface ThemeVariable {
  /** The name as the stylesheet writes it, with its two dashes: "--primary". */
  name: string;
  /** The value exactly as written, without the space around it and without a closing "!important". */
  value: string;
  /** Path relative to the repository root, forward slashes. */
  file: string;
  /** Range of the value in the file. */
  start: number;
  end: number;
  /** 'dark' for a value that only applies in the dark version of the site. */
  scope: 'base' | 'dark';
  /** The rule the value sits in, as the stylesheet names it: ":root", ".dark", "@theme inline", "@media (prefers-color-scheme: dark) :root". */
  where: string;
  kind: ThemeKind;
  /** A guess at where a person would look for it, from its name and its kind. */
  group: ThemeGroup;
  /**
   * A color written as the bare numbers that go inside hsl( ) or rgb( ), such as "222.2 84% 4.9%".
   * The site wraps them itself, so a new value has to be written the same way.
   */
  parts?: 'hsl' | 'rgb';
  /** The variable this one only points at: "--brand" for "var(--brand)" and for "hsl(var(--brand))". */
  alias?: string;
  /** Another value for the same name, later or stronger in the same file, wins over this one. Changing this one may change nothing. */
  shadowed?: true;
  /** The same name is also set somewhere narrower (one section, one screen size), where that value wins. */
  elsewhere?: true;
}

/** A new value that was turned away, with a sentence a site owner can read. */
export class ThemeError extends Error {}

const BIGGEST = 1_500_000;
const skipped = /(?:^|[\\/])(?:node_modules|\.next|dist|build|out|\.git|\.vercel|\.astro|coverage)[\\/]/i;

/** True for a file that may hold the site's design values: a stylesheet, or a plain HTML page with a style block. */
export function isThemeFile(path: string, bytes = 0): boolean {
  return /\.(?:css|html?)$/i.test(path) && !/\.min\.css$/i.test(path) && !skipped.test(path) && bytes <= BIGGEST;
}

/** True for a stylesheet, as opposed to a page that carries a style block. */
export function isStylesheet(path: string, bytes = 0): boolean {
  return /\.css$/i.test(path) && isThemeFile(path, bytes);
}

// ---------------------------------------------------------------- reading a stylesheet

/** Where a comment, a quoted piece of text or an unquoted url( ) that starts at `i` ends. `i` itself when none starts there. */
function skipOpaque(css: string, i: number, end: number): number {
  const c = css[i];
  if (c === '/' && css[i + 1] === '*') {
    const close = css.indexOf('*/', i + 2);
    return close < 0 || close + 2 > end ? end : close + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < end; j++) {
      if (css[j] === '\\') j++;
      else if (css[j] === c) return j + 1;
      // Text that is never closed ends with its line.
      else if (css[j] === '\n') return j;
    }
    return end;
  }
  if ((c === 'u' || c === 'U') && css[i + 3] === '(' && /^url$/i.test(css.slice(i, i + 3)) && !/[\w-]/.test(css[i - 1] ?? '')) {
    let j = i + 4;
    while (j < end && /\s/.test(css[j])) j++;
    // A quoted address is read as quoted text, one step further on.
    if (css[j] === '"' || css[j] === "'") return i;
    for (; j < end; j++) {
      if (css[j] === '\\') j++;
      else if (css[j] === ')') return j + 1;
    }
    return end;
  }
  return i;
}

/** The index of the `}` that closes the block opened at `open`, or `end` when it is never closed. */
function closing(css: string, open: number, end: number): number {
  let depth = 0;
  for (let i = open; i < end; i++) {
    const next = skipOpaque(css, i, end);
    if (next > i) {
      i = next - 1;
      continue;
    }
    if (css[i] === '{') depth++;
    else if (css[i] === '}' && --depth === 0) return i;
  }
  return end;
}

const plain = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\s+/g, ' ').trim();

/** Split on commas that are not inside brackets or quotes. */
function splitTop(text: string, by = ','): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const next = skipOpaque(text, i, text.length);
    if (next > i) {
      i = next - 1;
      continue;
    }
    const c = text[i];
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === by && depth <= 0) {
      out.push(text.slice(from, i));
      from = i + 1;
    }
  }
  out.push(text.slice(from));
  return out.map((s) => s.trim());
}

const ROOT = /^(?::root|html|body)$/i;
const DARK_MARK = String.raw`(?:\.dark|\.dark-mode|\.dark-theme|\.theme-dark|\[(?:data-(?:theme|mode|color-mode|color-scheme|bs-theme)|class~?)\s*=\s*["']?dark["']?\s*\])`;
const DARK = new RegExp(String.raw`^(?::root|html|body)?${DARK_MARK}(?: (?::root|body))?$`, 'i');
const DARK_WRAPPED = new RegExp(String.raw`^(?::root|html|body)?:(?:where|is)\(\s*${DARK_MARK}\s*(?:,[^)]*)?\)$`, 'i');
/** In a block that is only read in dark mode: the whole page, or the whole page unless it asked for the light version. */
const ROOT_IN_DARK = /^(?::root|html|body)(?::not\((?:\.light|\[[\w-]+\s*=\s*["']?light["']?\s*\])\))?$/i;

interface Place {
  /** 'rules' holds style rules, 'values' holds declarations. */
  holds: 'rules' | 'values';
  /** Inside "@media (prefers-color-scheme: dark)". */
  dark: boolean;
  /** Inside a block that only applies some of the time: a screen size, a feature test, a container. */
  narrow: boolean;
  layered: boolean;
  /** The at-rules around this place, for naming it. */
  around: string;
  /** Set for a rule whose variables are the site's design values. */
  theme?: { scope: 'base' | 'dark'; where: string; rank: number };
  /** The selectors of the style rule this place is inside, for a nested rule that starts with "&". */
  selectors?: string[];
}

interface Found extends ThemeVariable {
  rank: number;
  media: boolean;
}

/** How a list of selectors counts: the whole page, the whole page in its dark version, or something narrower. */
function scopeOf(selectors: string[], dark: boolean): { scope: 'base' | 'dark'; body: boolean; strong: boolean } | null {
  let base = false;
  let night = false;
  for (const s of selectors) {
    if (dark ? ROOT_IN_DARK.test(s) : false) night = true;
    else if (ROOT.test(s)) base = true;
    else if (DARK.test(s) || DARK_WRAPPED.test(s)) night = true;
  }
  if (!base && !night) return null;
  return { scope: night ? 'dark' : 'base', body: selectors.some((s) => /(?:^| )body/i.test(s)), strong: selectors.some((s) => /^:root/i.test(s) || /[.[]/.test(s)) };
}

function readCss(whole: string, from: number, to: number, file: string, out: Found[], narrowNames: Set<string>): void {
  const css = whole.slice(from, to);
  let order = 0;
  const walk = (start: number, end: number, at: Place): void => {
    let i = start;
    while (i < end) {
      const next = skipOpaque(css, i, end);
      if (next > i) {
        i = next;
        continue;
      }
      if (/[\s;}]/.test(css[i])) {
        i++;
        continue;
      }
      if (at.holds === 'values') {
        const named = /--[^\s:;{}()"'\/]+/y;
        named.lastIndex = i;
        const name = named.exec(css)?.[0];
        let colon = name ? i + name.length : -1;
        while (colon >= 0 && colon < end && /\s/.test(css[colon])) colon++;
        if (name && css[colon] === ':') {
          // A value runs to the next ";" that is not inside brackets, or to the end of its block.
          let depth = 0;
          let j = colon + 1;
          for (; j < end; j++) {
            const over = skipOpaque(css, j, end);
            if (over > j) {
              j = over - 1;
              continue;
            }
            const c = css[j];
            if (c === '(' || c === '[' || c === '{') depth++;
            else if (c === ')' || c === ']' || c === '}') depth--;
            else if (c === ';' && depth <= 0) break;
          }
          declared(name, colon + 1, j, at);
          i = j + 1;
          continue;
        }
      }
      // Anything else is a rule with a block, or one line that ends with ";".
      let depth = 0;
      let j = i;
      for (; j < end; j++) {
        const over = skipOpaque(css, j, end);
        if (over > j) {
          j = over - 1;
          continue;
        }
        const c = css[j];
        if (c === '(' || c === '[') depth++;
        else if (c === ')' || c === ']') depth--;
        else if ((c === ';' || c === '{') && depth <= 0) break;
      }
      if (j >= end || css[j] === ';') {
        i = j + 1;
        continue;
      }
      const close = closing(css, j, end);
      const inside = placeOf(plain(css.slice(i, j)), at);
      if (inside) walk(j + 1, close, inside);
      i = close + 1;
    }
  };

  const placeOf = (head: string, at: Place): Place | null => {
    if (head.startsWith('@')) {
      const word = /^@[\w-]+/.exec(head)![0].toLowerCase();
      if (word === '@layer') return { ...at, layered: true, theme: at.theme && { ...at.theme, rank: at.theme.rank & ~2 } };
      if (word === '@media' && /^@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)$/i.test(head)) {
        // Written inside ":root { }" it turns those values into the dark ones.
        const theme = at.theme?.scope === 'base' ? { ...at.theme, scope: 'dark' as const, where: head + ' ' + at.theme.where } : undefined;
        return { ...at, dark: true, around: at.around + head + ' ', theme, narrow: at.narrow || (at.holds === 'values' && !theme) };
      }
      // A screen size, a feature test or a container: what is inside only applies some of the time.
      if (/^@(?:media|supports|container|scope|starting-style|document)$/.test(word)) return { ...at, narrow: true, theme: undefined };
      if (word === '@theme') {
        if (at.narrow || at.holds !== 'rules') return null;
        return { ...at, holds: 'values', layered: true, theme: { scope: 'base', where: head, rank: 0 } };
      }
      // Keyframes, font files, print pages and the rest hold no design values of the site.
      return null;
    }
    let selectors = splitTop(head).map((s) => s.replace(/\s+/g, ' '));
    // A rule written inside another one names it with "&".
    if (at.selectors) selectors = selectors.flatMap((s) => at.selectors!.map((outer) => (s.includes('&') ? s.replaceAll('&', outer) : outer + ' ' + s)));
    const scope = at.narrow ? null : scopeOf(selectors, at.dark);
    const place: Place = { ...at, holds: 'values', selectors, theme: undefined };
    if (scope) {
      // Which of two values for one name wins: on the body before on the page, outside a layer before inside, a stronger name before a weaker.
      const rank = (scope.body ? 4 : 0) + (at.layered ? 0 : 2) + (scope.strong ? 1 : 0);
      place.theme = { scope: scope.scope, where: at.around + selectors.join(', '), rank };
    } else place.narrow = true;
    return place;
  };

  const declared = (name: string, valueStart: number, valueEnd: number, at: Place): void => {
    if (name.includes('*')) return;
    if (!at.theme) {
      narrowNames.add(name);
      return;
    }
    let a = valueStart;
    let b = valueEnd;
    // Space and notes around the value are not part of it.
    for (;;) {
      while (a < b && /\s/.test(css[a])) a++;
      if (css[a] === '/' && css[a + 1] === '*') {
        const close = css.indexOf('*/', a + 2);
        if (close < 0 || close + 2 > b) return;
        a = close + 2;
      } else break;
    }
    for (;;) {
      while (b > a && /\s/.test(css[b - 1])) b--;
      if (css[b - 1] === '/' && css[b - 2] === '*' && css.lastIndexOf('/*', b - 3) >= a) b = css.lastIndexOf('/*', b - 3);
      else break;
    }
    const important = /\s*!\s*important$/i.exec(css.slice(a, b));
    if (important) b -= important[0].length;
    const value = css.slice(a, b);
    // An empty value, and one with a note in the middle of it, are left to whoever wrote them.
    if (!value || value.includes('/*')) return;
    const kind = kindOf(value, name);
    out.push({
      name, value, file, start: from + a, end: from + b, scope: at.theme.scope, where: at.theme.where,
      kind: kind.kind, group: groupOf(name, kind.kind), ...(kind.parts ? { parts: kind.parts } : {}), ...(kind.alias ? { alias: kind.alias } : {}),
      rank: at.theme.rank * 1_000_000 + order++, media: at.dark,
    });
  };

  walk(0, css.length, { holds: 'rules', dark: false, narrow: false, layered: false, around: '' });
}

/** Every design value in one file, in the order they are written. */
export function themeVariables({ path, content }: SourceFile): ThemeVariable[] {
  if (!isThemeFile(path, content.length)) return [];
  const found: Found[] = [];
  const narrow = new Set<string>();
  try {
    if (/\.css$/i.test(path)) readCss(content, 0, content.length, path, found, narrow);
    // Most pages have no style block with a variable in it, and those are not read any further.
    else if (/<style[\s>]/i.test(content) && content.includes('--')) {
      const doc = new SourceDoc(content);
      for (const n of doc.findAll((x) => x.kind === 'el' && x.tag === 'style' && !x.foreign && x.safe && x.innerStart >= 0)) {
        const type = (doc.attr(n, 'type') ?? '').trim().toLowerCase();
        const media = (doc.attr(n, 'media') ?? '').trim().toLowerCase();
        if ((type && type !== 'text/css') || (media && media !== 'all' && media !== 'screen')) continue;
        readCss(content, n.innerStart, n.innerEnd, path, found, narrow);
      }
    }
  } catch {
    // A file that cannot be read has no design values to offer. The rest of the site still has its own.
    return [];
  }
  return finish(found, narrow);
}

/** Every design value in a set of files. */
export function readTheme(files: SourceFile[]): ThemeVariable[] {
  return files.flatMap((f) => themeVariables(f));
}

function finish(found: Found[], narrow: Set<string>): ThemeVariable[] {
  // An alias is the kind of thing it points at.
  const byName = (name: string, scope: string) => found.find((v) => v.name === name && v.scope === scope) ?? found.find((v) => v.name === name);
  for (const v of found) {
    let to = v;
    // Bare numbers for hsl( ) stay bare numbers only while every step on the way is a plain pointer.
    let bare = true;
    for (let hops = 0; to.alias && hops < 8; hops++) {
      const next = byName(to.alias, v.scope);
      if (!next || next === v) break;
      bare &&= /^var\(\s*--[\w-]+\s*\)$/i.test(to.value);
      to = next;
    }
    if (to !== v && v.kind === 'other') {
      v.kind = to.kind;
      if (to.parts && bare) v.parts = to.parts;
      v.group = groupOf(v.name, v.kind);
    }
  }
  // Of several values for one name, the strongest one is what the page shows.
  const best = new Map<string, number>();
  const key = (v: Found) => `${v.scope}\n${v.media ? 'media' : ''}\n${v.name}`;
  for (const v of found) best.set(key(v), Math.max(best.get(key(v)) ?? -1, v.rank));
  return found.sort((a, b) => a.start - b.start).map((v) => {
    const { rank, media, ...rest } = v;
    return { ...rest, ...(best.get(key(v)) !== rank ? { shadowed: true as const } : {}), ...(narrow.has(v.name) ? { elsewhere: true as const } : {}) };
  });
}

// ---------------------------------------------------------------- what a value is

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const UNIT = 'px|rem|em|%|vh|vw|vmin|vmax|svh|svw|lvh|lvw|dvh|dvw|ch|ex|cap|ic|lh|rlh|cqw|cqh|cqi|cqb|cqmin|cqmax|pt|pc|cm|mm|q|in';
const LENGTH = new RegExp(`^${NUM}(?:${UNIT})$`, 'i');
const NUMBER = new RegExp(`^${NUM}$`, 'i');
const TIME = new RegExp(`^${NUM}(?:ms|s)$`, 'i');
const HEX = /^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i;
const HSL_PARTS = new RegExp(String.raw`^${NUM}(?:deg|turn|rad|grad)?(?:\s+|\s*,\s*)${NUM}%(?:\s+|\s*,\s*)${NUM}%(?:\s*[/,]\s*${NUM}%?)?$`, 'i');
const RGB_PARTS = /^(\d{1,3})(?:\s+|\s*,\s*)(\d{1,3})(?:\s+|\s*,\s*)(\d{1,3})(?:\s*[/,]\s*(?:\d*\.?\d+%?))?$/;
const COLOR_CALLS = ['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color', 'color-mix', 'light-dark'];
const MATH_CALLS = ['calc', 'min', 'max', 'clamp', 'round'];
const EASING_CALLS = ['cubic-bezier', 'steps', 'linear'];
const EASING_WORDS = /^(?:ease|ease-in|ease-out|ease-in-out|linear|step-start|step-end)$/i;
const FONT_WORDS = /^(?:serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-serif|ui-sans-serif|ui-monospace|ui-rounded|emoji|math|fangsong)$/i;
const COLOR_WORDS = new Set(('transparent currentcolor aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan ' +
  'darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue ' +
  'firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey ' +
  'lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred ' +
  'midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon ' +
  'sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen').split(' '));

/** The name and the inside of a value that is one call and nothing else: "oklch(0.7 0.1 200)". */
function wholeCall(value: string): { name: string; inner: string } | null {
  const m = /^([a-z][\w-]*)\(/i.exec(value);
  if (!m || !value.endsWith(')')) return null;
  let depth = 0;
  for (let i = m[0].length - 1; i < value.length; i++) {
    const next = skipOpaque(value, i, value.length);
    if (next > i) {
      i = next - 1;
      continue;
    }
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && --depth === 0) return i === value.length - 1 ? { name: m[1].toLowerCase(), inner: value.slice(m[0].length, -1) } : null;
  }
  return null;
}

const HINT = {
  button: /(?:^|-)(?:btn|button|cta)(?:-|$)/i,
  motion: /(?:^|-)(?:duration|delay|ease|easing|transition|animation|animate|motion|speed|timing)(?:-|$)/i,
  type: /(?:^|-)(?:font|text|leading|tracking|letter|line-height|lineheight|heading|headline|title|weight|typeface|type|prose)(?:-|$)/i,
  shape: /(?:^|-)(?:radius|rounded|corner|roundness)(?:-|$)/i,
  size: /(?:^|-)(?:radius|rounded|space|spacing|gap|gutter|pad|padding|margin|inset|width|height|size|border|indent|offset)(?:-|$)/i,
  shadow: /(?:^|-)(?:shadow|elevation|glow)(?:-|$)/i,
  font: /(?:^|-)(?:font|typeface|family)(?:-|$)/i,
  notFont: /(?:^|-)(?:size|weight|style|feature|variation|stretch|smoothing)(?:-|$)/i,
  notSpace: /(?:^|-)(?:breakpoint|screen|z|zindex|layer|aspect|opacity|blur|border)(?:-|$)/i,
};

function isColor(value: string): { parts?: 'hsl' | 'rgb' } | null {
  if (HEX.test(value) || COLOR_WORDS.has(value.toLowerCase())) return {};
  const call = wholeCall(value);
  if (call && COLOR_CALLS.includes(call.name)) return {};
  if (HSL_PARTS.test(value)) return { parts: 'hsl' };
  const rgb = RGB_PARTS.exec(value);
  if (rgb && rgb.slice(1, 4).every((n) => Number(n) <= 255)) return { parts: 'rgb' };
  return null;
}

function isShadow(value: string, name: string): boolean {
  if (/^none$/i.test(value)) return HINT.shadow.test(name);
  return splitTop(value).every((layer) => {
    const words = splitTop(layer, ' ').filter(Boolean);
    const sizes = words.filter((w) => LENGTH.test(w) || w === '0' || MATH_CALLS.includes(wholeCall(w)?.name ?? '')).length;
    const rest = words.filter((w) => !(LENGTH.test(w) || w === '0' || MATH_CALLS.includes(wholeCall(w)?.name ?? '')) && !/^inset$/i.test(w));
    // Two sizes alone are as likely to be padding, so a shadow also needs its color or a name that says so.
    return sizes >= 2 && sizes <= 4 && rest.length <= 1 && rest.every((w) => !!isColor(w) || /^var\(/i.test(w)) && (rest.length === 1 || HINT.shadow.test(name));
  });
}

function isFont(value: string, name: string): boolean {
  const list = splitTop(value);
  if (!list.every((f) => /^(?:"[^"]*"|'[^']*'|[a-z_][\w-]*(?: +[a-z_][\w-]*)*|var\(\s*--[\w-]+\s*(?:,[^()]*)?\))$/i.test(f))) return false;
  if (list.some((f) => FONT_WORDS.test(f))) return true;
  // Without a family word at the end it could be any piece of text, so the name has to say it is a font.
  return HINT.font.test(name) && !HINT.notFont.test(name) && !/^(?:inherit|initial|unset|normal|none|auto)$/i.test(value);
}

/** What a value is, read from how it is written. The name only settles values that could be two things. */
export function kindOf(raw: string, name = ''): { kind: ThemeKind; parts?: 'hsl' | 'rgb'; alias?: string } {
  const value = raw.trim();
  const call = wholeCall(value);
  // Only a pointer at another variable, bare or wrapped the way shadcn does it: hsl(var(--primary)).
  const ref = /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]*)?\)$/i;
  const pointer = ref.exec(value) ?? (call && COLOR_CALLS.includes(call.name) ? ref.exec(call.inner.trim()) : null);
  if (pointer && wholeCall(pointer[0])) return call && call.name !== 'var' ? { kind: 'color', alias: pointer[1] } : { kind: 'other', alias: pointer[1] };
  const color = isColor(value);
  if (color) return { kind: 'color', ...color };
  if (TIME.test(value)) return { kind: 'time' };
  if (EASING_WORDS.test(value) || (call && EASING_CALLS.includes(call.name))) return { kind: 'easing' };
  if (LENGTH.test(value)) return { kind: 'length' };
  if (NUMBER.test(value)) return { kind: Number(value) === 0 && HINT.size.test(name) ? 'length' : 'number' };
  if (call && MATH_CALLS.includes(call.name)) {
    if (new RegExp(`\\d(?:ms|s)\\b`, 'i').test(call.inner) && !new RegExp(`\\d(?:${UNIT})(?![\\w%])`, 'i').test(call.inner)) return { kind: 'time' };
    return { kind: new RegExp(`\\d(?:${UNIT})(?![\\w%])`, 'i').test(call.inner) || HINT.size.test(name) ? 'length' : 'number' };
  }
  if (isShadow(value, name)) return { kind: 'shadow' };
  if (isFont(value, name)) return { kind: 'font' };
  return { kind: 'other' };
}

/** Where a person would look for a value: a guess from its name first, then from what it is. */
export function groupOf(name: string, kind: ThemeKind): ThemeGroup {
  if (HINT.button.test(name)) return 'buttons';
  if (kind === 'time' || kind === 'easing' || HINT.motion.test(name)) return 'motion';
  if (kind === 'color') return 'colors';
  if (kind === 'font' || HINT.type.test(name)) return 'type';
  // Corner rounding is what most sites use to shape their buttons and cards.
  if (HINT.shape.test(name)) return 'buttons';
  if (kind === 'length' && !HINT.notSpace.test(name)) return 'spacing';
  return 'other';
}

// ---------------------------------------------------------------- writing a value back

const SAID: Record<ThemeKind, string> = {
  color: 'That is not a color the site can use. Try one like #1a7f5a.',
  length: 'That is not a size the site can use. Try one like 12px or 0.75rem.',
  number: 'That is not a number the site can use. Try one like 1.5.',
  font: 'That is not a font the site can use. Try one like "Inter", sans-serif.',
  time: 'That is not a length of time the site can use. Try one like 200ms.',
  easing: 'That is not a kind of movement the site can use. Try ease-out.',
  shadow: 'That is not a shadow the site can use. Try one like 0 2px 8px rgb(0 0 0 / 0.15).',
  other: 'That value cannot be saved here.',
};
const UNSAFE = 'That value has something in it that a design value cannot hold, such as ; { } or a line break.';

const ALLOWED_CALLS: Record<Exclude<ThemeKind, 'other'>, string[]> = {
  color: [...COLOR_CALLS, ...MATH_CALLS, 'var'],
  length: [...MATH_CALLS, 'var'],
  number: [...MATH_CALLS, 'var'],
  time: ['calc', 'var'],
  easing: [...EASING_CALLS, 'var'],
  shadow: [...COLOR_CALLS, ...MATH_CALLS, 'var'],
  font: ['var'],
};

/** An address inside url( ) that stays on this site: "/fonts/a.woff2", "./a.png", "img/a.png". */
function sameSite(address: string): boolean {
  const a = address.trim().replace(/^(["'])([\s\S]*)\1$/, '$2');
  return !!a && !/[\u0000-\u0020\\"'()]/.test(a) && !/^\/[\/\\]/.test(a) && !/^[^/?#]*:/.test(a);
}

/**
 * Why a new value may not be written, as a sentence for the person who typed it, or null when it may.
 * A value can never end its own line in the stylesheet, start a new rule, or bring in anything from
 * outside the site, and it has to stay the kind of thing it was: a color stays a color, a time stays a time.
 */
export function themeValueProblem(variable: Pick<ThemeVariable, 'kind' | 'name' | 'parts'>, typed: string): string | null {
  const value = typed.trim();
  if (!value) return 'A design value cannot be left empty.';
  if (value.length > 300) return 'That value is too long.';
  if (/[;{}<>@\\!\u0000-\u001f\u007f\u2028\u2029]|\/\*|\*\//.test(value)) return UNSAFE;
  const squeezed = value.replace(/[\s\u00a0\u200b-\u200f\ufeff]/g, '').toLowerCase();
  if (/(?:javascript|vbscript|livescript|data):|expression\(|(?:^|[^a-z])(?:image-set|image|src|element|paint|cross-fade|attr|env)\(/.test(squeezed)) return UNSAFE;
  // Quoted text is a font name or a label. An address in quotes could be read as a file on another site.
  for (const m of value.matchAll(/"([^"]*)"|'([^']*)'/g)) if (/^\s*(?:[a-z][\w+.-]*:|\/\/)/i.test(m[1] ?? m[2])) return UNSAFE;
  // Brackets and quotes have to close, or the value would swallow what follows it.
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (c === '"' || c === "'") {
      const close = value.indexOf(c, i + 1);
      if (close < 0) return UNSAFE;
      i = close;
    } else if (c === '(' || c === '[') depth++;
    else if ((c === ')' || c === ']') && --depth < 0) return UNSAFE;
  }
  if (depth) return UNSAFE;
  const calls = [...value.replace(/"[^"]*"|'[^']*'/g, '""').matchAll(/([a-z_][\w-]*)\s*\(/gi)].map((m) => m[1].toLowerCase());
  const kind = variable.kind;
  if (kind === 'other') {
    // The one kind of value that may name a file, and then only a file of this site.
    for (const m of value.matchAll(/url\(\s*((?:"[^"]*"|'[^']*'|[^)]*))\)/gi)) if (!sameSite(m[1])) return 'Only a file on this site can be used there, with an address that starts with "/".';
    return null;
  }
  if (calls.some((c) => !ALLOWED_CALLS[kind].includes(c))) return SAID[kind];
  if (kind !== 'font' && !/^[\w\s.,%/()+*#-]+$/.test(value)) return SAID[kind];
  if (kind === 'font' && !/^[\w\s.,()"'-]+$/.test(value)) return SAID[kind];
  // What the variable already is settles a value that could be two things: "none" for a shadow, one bare word for a font.
  const now = kindOf(value, kind === 'shadow' ? '--shadow' : kind === 'font' ? '--font' : kind === 'length' ? '--size' : variable.name);
  // A pointer at another variable keeps being one, and may be changed into a plain value of the same kind.
  if (now.alias && /^var\(/i.test(value)) return null;
  // A size of nothing needs no unit.
  if (kind === 'length' && NUMBER.test(value) && Number(value) === 0) return null;
  // A sum can come out as a size or as a number, depending on the variables in it.
  if ((kind === 'length' || kind === 'number') && MATH_CALLS.includes(wholeCall(value)?.name ?? '') && (now.kind === 'length' || now.kind === 'number')) return null;
  if (now.kind !== kind) return SAID[kind];
  // Bare numbers the site wraps in hsl( ) or rgb( ) itself have to stay bare numbers of the same sort.
  if (kind === 'color' && (variable.parts ?? '') !== (now.parts ?? '')) {
    return variable.parts === 'hsl' ? 'This color is written as three numbers, like 222 84% 5%. Write the new one the same way.'
      : variable.parts === 'rgb' ? 'This color is written as three numbers, like 26 127 90. Write the new one the same way.' : SAID.color;
  }
  return null;
}

export interface ThemeEdit {
  variable: Pick<ThemeVariable, 'name' | 'file' | 'start' | 'end' | 'value'>;
  value: string;
}

/**
 * The file with some design values replaced. Throws 'source changed' when a value is no longer what
 * was recorded at that spot, and a ThemeError with a sentence when a new value may not be written.
 * Nothing but the values themselves is touched, and the result is read again to prove it.
 */
export function writeThemeValues(content: string, edits: ThemeEdit[]): string {
  if (!edits.length) return content;
  const path = edits[0].variable.file;
  const before = themeVariables({ path, content });
  const current = new Map(before.map((v, i) => [v.start, { v, i }]));
  const sorted = [...edits].sort((a, b) => b.variable.start - a.variable.start);
  const chunks: string[] = [];
  let boundary = content.length;
  /** The new value of each changed variable, by its place among the file's variables. */
  const wanted = new Map<number, string>();
  for (const { variable, value } of sorted) {
    const { file, start, end, name } = variable;
    if (end > content.length) throw new Error('source changed');
    if (end > boundary || (start === boundary && chunks.length)) throw new Error('overlapping edits');
    const found = current.get(start);
    if (file !== path || !found || found.v.end !== end || found.v.name !== name || found.v.value !== variable.value) throw new Error('source changed');
    const typed = value.trim();
    if (typed !== found.v.value) {
      const problem = themeValueProblem(found.v, typed);
      if (problem) throw new ThemeError(problem);
    }
    wanted.set(found.i, typed);
    chunks.push(content.slice(end, boundary), typed);
    boundary = start;
  }
  chunks.push(content.slice(0, boundary));
  const out = chunks.reverse().join('');
  // Read the result the way the site's pages will. Every value has to be where it was, and nothing may have appeared or gone.
  const after = themeVariables({ path, content: out });
  const ok = after.length === before.length && after.every((v, i) => {
    const was = before[i];
    return v.name === was.name && v.where === was.where && v.scope === was.scope && v.value === (wanted.get(i) ?? was.value);
  });
  if (!ok) throw new ThemeError(UNSAFE);
  return out;
}

/** The file with one design value replaced. */
export function writeThemeValue(content: string, variable: ThemeEdit['variable'], value: string): string {
  return writeThemeValues(content, [{ variable, value }]);
}

/**
 * Compare a file with another version of it. When nothing differs but design values, the changes are
 * returned. null means something else changed too, or a value was changed into something it may not be.
 * A ThemeError says which, when it is a value.
 */
export function themeChanges(path: string, before: string, after: string): ThemeEdit[] | null {
  if (before === after) return [];
  const was = themeVariables({ path, content: before });
  const now = themeVariables({ path, content: after });
  if (was.length !== now.length) return null;
  const edits: ThemeEdit[] = [];
  let a = 0;
  let b = 0;
  for (const [i, v] of was.entries()) {
    const n = now[i];
    // Everything between two values has to be the same to the letter.
    if (v.name !== n.name || before.slice(a, v.start) !== after.slice(b, n.start)) return null;
    if (v.value !== n.value) edits.push({ variable: v, value: n.value });
    a = v.end;
    b = n.end;
  }
  if (before.slice(a) !== after.slice(b)) return null;
  return writeThemeValues(before, edits) === after ? edits : null;
}
