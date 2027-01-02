/**
 * Design dials without a page: what a dial is called, which tab it sits on, and how its value is
 * read, moved and written back in the form the site already uses. A hex color stays hex, three bare
 * numbers stay three bare numbers, rem stays rem.
 */
import { themeChanges, themeVariables, type ThemeGroup, type ThemeKind, type ThemeVariable } from '../engine/theme.ts';

export type DialTab = 'colors' | 'type' | 'space' | 'buttons' | 'motion';

export const TABS: { id: DialTab; label: string }[] = [
  { id: 'colors', label: 'Colors' },
  { id: 'type', label: 'Type' },
  { id: 'space', label: 'Space' },
  { id: 'buttons', label: 'Buttons' },
  { id: 'motion', label: 'Motion' },
];

/** The tab a design value sits on, or null for one that gets no dial in this version. */
export function tabOf(v: { kind: ThemeKind; group: ThemeGroup }): DialTab | null {
  if (v.kind === 'shadow' || v.kind === 'other') return null;
  if (v.group === 'colors') return 'colors';
  if (v.group === 'type') return 'type';
  if (v.group === 'spacing') return 'space';
  if (v.group === 'buttons') return 'buttons';
  if (v.group === 'motion') return 'motion';
  if (v.kind === 'color') return 'colors';
  if (v.kind === 'font') return 'type';
  if (v.kind === 'time' || v.kind === 'easing') return 'motion';
  // A size with no clearer home, such as the width of the page.
  return v.kind === 'length' ? 'space' : null;
}

/* ---------- names ---------- */

const WHOLE: [RegExp, string][] = [
  [/^(?:bg|background|page-bg|body-bg|page-background|body-background)$/, 'Background'],
  [/^(?:fg|foreground|text|ink|body-text|text-color|body-color|text-base)$/, 'Text'],
  [/^(?:radius|rounded|corner|corners|roundness|border-radius)$/, 'Corners'],
  [/^(?:font-heading|heading-font|font-headings|font-display|display-font|font-headline|headline-font|font-title|title-font)$/, 'Heading font'],
  [/^(?:font-body|body-font|font-base|base-font|font-sans|font-text|text-font|font|font-family)$/, 'Body font'],
  [/^(?:font-mono|mono-font|font-code|code-font)$/, 'Code font'],
  [/^(?:space|spacing|gap|gutter)$/, 'Spacing'],
  [/^(?:ease|easing|timing|transition-timing|ease-default)$/, 'Movement'],
];

/** Two words that read as one thing, joined before the name is cut at its dashes. */
const PAIRS: [RegExp, string][] = [
  [/font-size|text-size/g, 'textsize'],
  [/line-height|leading/g, 'linespacing'],
  [/letter-spacing|tracking/g, 'letterspacing'],
  [/font-weight/g, 'textweight'],
  [/border-radius/g, 'radius'],
  [/border-width/g, 'borderwidth'],
  [/max-width|maxwidth/g, 'widest'],
];

const WORDS: Record<string, string> = {
  bg: 'background', fg: 'text', foreground: 'text', btn: 'button', cta: 'button', nav: 'menu',
  xs: 'extra small', sm: 'small', md: 'medium', lg: 'large', xl: 'extra large',
  radius: 'corners', rounded: 'corners', corner: 'corners', roundness: 'corners',
  dur: 'time', duration: 'time', ease: 'movement', easing: 'movement', timing: 'movement',
  txt: 'text', hdr: 'header', ftr: 'footer', img: 'picture', space: 'spacing', gap: 'spacing',
  destructive: 'danger', popover: 'pop-up', ring: 'focus ring', input: 'form field',
  textsize: 'text size', linespacing: 'line spacing', letterspacing: 'letter spacing', textweight: 'text weight',
  borderwidth: 'border width', widest: 'widest width', mono: 'code', col: '', color: '', colour: '', clr: '',
  // How a color happens to be written is not part of its name.
  rgb: '', rgba: '', hsl: '', hsla: '', hex: '', oklch: '',
};

/** What a value is a kind of. It goes last in a name: "Large corners", not "Corners large". */
const NOUNS = new Set(['corners', 'time', 'spacing', 'font', 'text', 'background', 'border', 'movement', 'text size', 'line spacing', 'letter spacing', 'text weight', 'border width']);

/**
 * A plain name for a design value, made from the name the site gave it: "--brand" is "Brand",
 * "--radius" is "Corners", "--primary-foreground" is "Text on primary".
 */
export function dialName(name: string): string {
  let bare = name.replace(/^--/, '').replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().replace(/_+/g, '-');
  bare = bare.replace(/^(?:color|colour|clr|theme|site|global|tw)-(?=.)/, '');
  for (const [re, said] of WHOLE) if (re.test(bare)) return said;
  for (const [re, one] of PAIRS) bare = bare.replace(re, one);
  let parts = bare.split('-').filter(Boolean);
  // What shadcn calls the foreground of something is the text that sits on it.
  if (parts.length > 1 && /^(?:fg|foreground)$/.test(parts[parts.length - 1])) {
    return cap(`text on ${parts.slice(0, -1).map(word).filter(Boolean).join(' ')}`);
  }
  parts = parts.map(word).filter(Boolean);
  if (!parts.length) return cap(bare.replace(/-/g, ' ')) || 'Value';
  // The kind of thing goes last, unless what follows it is only a number: "Spacing 4".
  if (parts.length > 1 && NOUNS.has(parts[0]) && !parts.slice(1).every((p) => /^\d+$/.test(p))) parts = [...parts.slice(1), parts[0]];
  return cap(parts.join(' '));
}

const word = (p: string): string => (p in WORDS ? WORDS[p] : /^\d+xl$/.test(p) ? `${p.slice(0, -2)}x large` : p);
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** The name with what it is, for a list of changes: "Brand color", "Heading font", "Corners". */
export function changeName(v: { name: string; kind: ThemeKind }): string {
  const name = dialName(v.name);
  if (v.kind === 'color' && !/colou?r/i.test(name)) return `${name} color`;
  if (v.kind === 'font' && !/font/i.test(name)) return `${name} font`;
  return name;
}

/** What a person would call the thing they tapped on the page. */
export function thingName(tag: string, cls = '', role = '', type = ''): string {
  const t = tag.toLowerCase();
  if (t === 'button' || role === 'button' || /(?:^|[\s_-])(?:btn|button|cta)(?:$|[\s_-])/i.test(cls) || (t === 'input' && /^(?:submit|button|reset)$/i.test(type))) return 'Button';
  if (t === 'a') return 'Link';
  if (/^h[1-6]$/.test(t)) return 'Heading';
  if (t === 'img' || t === 'picture' || t === 'svg' || t === 'video' || t === 'figure' || t === 'canvas') return 'Picture';
  if (t === 'input' || t === 'textarea' || t === 'select') return 'Form field';
  if (t === 'nav') return 'Menu';
  if (t === 'header') return 'Top of the page';
  if (t === 'footer') return 'Bottom of the page';
  if (t === 'li') return 'List item';
  if (/^(?:p|span|strong|em|b|i|small|label|blockquote|figcaption|dd|dt|td|th)$/.test(t)) return 'Text';
  if (t === 'article' || /(?:^|[\s_-])(?:card|tile|panel)(?:$|[\s_-])/i.test(cls)) return 'Card';
  if (t === 'body' || t === 'html' || t === 'main') return 'Page';
  return 'Section';
}

/** The elements a tap is taken to mean: the button around a word, not the word. */
export const THINGS = 'a, button, [role="button"], input, select, textarea, h1, h2, h3, h4, h5, h6, img, picture, svg, video, figure, li, p, blockquote, label, article, nav, header, footer, section, main';

/* ---------- numbers ---------- */

/** A number written short: no zeros at the end, and never "-0". */
export function num(n: number, places: number): string {
  const s = n.toFixed(places);
  const cut = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
  return Number(cut) === 0 ? '0' : cut;
}

/** The nearest of 1, 2 and 5 times a power of ten. */
function nice(x: number): number {
  if (!(x > 0)) return 1;
  const power = Math.pow(10, Math.floor(Math.log10(x)));
  const lead = x / power;
  return (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10) * power;
}

const places = (step: number): number => Math.min(4, (String(step).split('.')[1] ?? '').length);
const snap = (n: number, step: number): number => Number((Math.round(n / step) * step).toFixed(places(step) + 2));

/* ---------- sliders for sizes, numbers and times ---------- */

export interface Range {
  min: number;
  max: number;
  step: number;
  /** Where the published value sits. It can be outside the slider when it stands for "as round as it goes". */
  value: number;
  /** The value for a place on the slider, written the way the site writes it. */
  write(at: number): string;
  /** The place on the slider for a value written by `write`, or by the site. */
  read(value: string): number;
}

const SIZE = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i;
const STEP: Record<string, number> = { px: 1, pt: 1, '%': 1, rem: 0.05, em: 0.05, ch: 0.5, ex: 0.5 };
/** How far a slider reaches when the published value is nothing, or next to nothing. */
const REACH: Record<string, number> = { px: 24, pt: 18, '%': 20, rem: 1.5, em: 1.5, ch: 20, ex: 20 };
const NOT_A_SIZE = /(?:^|-)(?:z|zindex|index|order|layer|breakpoint|screen)(?:-|$)/i;
const SHAPE = /(?:^|-)(?:radius|rounded|corner|corners|roundness)(?:-|$)/i;
const TEXT_SIZE = /(?:^|-)(?:font|text|leading|tracking|letter|line|heading|headline|title)(?:-|$)/i;

/**
 * A slider for a size, a number or a time, with a range that makes sense around the published
 * value. Null when the value is not one plain number, such as a sum or several sizes in a row.
 */
export function rangeFor(v: Pick<ThemeVariable, 'name' | 'value' | 'kind'>): Range | null {
  if (v.kind !== 'length' && v.kind !== 'number' && v.kind !== 'time') return null;
  const m = SIZE.exec(v.value.trim());
  if (!m || NOT_A_SIZE.test(v.name.replace(/^--/, ''))) return null;
  const n = Number(m[1]);
  let unit = m[2].toLowerCase();
  const name = v.name.replace(/^--/, '').toLowerCase();
  // ".7rem" stays written without its zero.
  const bare = /^-?\./.test(m[1]);
  let min = 0;
  let max = 1;
  let step = 0.05;
  /** Past the end of the slider the published value is written back as it was. */
  let top: string | undefined;
  if (v.kind === 'time') {
    if (unit !== 'ms' && unit !== 's') return null;
    step = unit === 'ms' ? (n > 0 && n < 50 ? 5 : 10) : n > 0 && n < 0.1 ? 0.01 : 0.05;
    max = Math.max(n * 3, unit === 'ms' ? 600 : 0.6);
  } else if (v.kind === 'length') {
    // Nothing needs no unit, and anything more than nothing does.
    if (!unit) {
      if (n !== 0) return null;
      unit = 'px';
    }
    const view = /^[sld]?v(?:w|h|min|max|i|b)$|^cq/.test(unit);
    const base = STEP[unit] ?? (view ? 0.5 : undefined);
    const reach = REACH[unit] ?? (view ? 10 : undefined);
    if (base === undefined || reach === undefined) return null;
    step = base === 0.05 && Math.abs(n) > 0 && Math.abs(n) < 0.2 ? 0.01 : base;
    const round = (unit === 'px' && n > 64) || ((unit === 'rem' || unit === 'em') && n > 4) || (unit === '%' && n >= 50);
    if (SHAPE.test(name) && round) {
      // A corner this round is as round as it goes. The slider covers what can be told apart.
      max = unit === '%' ? 50 : reach * 2;
      if (n > max) top = v.value.trim();
    } else if (n < 0) {
      min = n * 2.5;
      max = Math.max(-n, reach * 0.2);
    } else if (TEXT_SIZE.test(name) && n > 0) {
      min = n * 0.5;
      max = n * 2;
    } else max = Math.max(n * 2.5, reach);
  } else {
    if (unit) return null;
    if (/weight/.test(name) && n >= 100 && n <= 1000) {
      min = 100;
      max = 900;
      step = n % 100 === 0 ? 100 : n % 50 === 0 ? 50 : 10;
    } else if (/opacity|alpha/.test(name) && n >= 0 && n <= 1) {
      max = 1;
    } else if (/line|leading/.test(name) && n >= 0.8 && n <= 3) {
      min = 0.8;
      max = 2.6;
    } else if (n > 0) {
      max = n * 2.5;
      step = nice(n / 20);
    } else if (n < 0) {
      min = n * 2.5;
      max = -n;
      step = nice(-n / 20);
    }
  }
  min = snap(min, step);
  max = Math.max(snap(max, step), snap(min + step, step));
  const digits = places(step);
  const said = (at: number): string => {
    let text = num(at, digits);
    if (bare) text = text.replace(/^(-?)0\./, '$1.');
    return text + (v.kind === 'number' || (at === 0 && !m[2]) ? '' : unit);
  };
  return {
    min,
    max,
    step,
    value: n,
    write: (at) => (top !== undefined && at >= max ? top : said(Math.min(max, Math.max(min, snap(at, step))))),
    read: (value) => {
      const now = SIZE.exec(value.trim());
      const at = now ? Number(now[1]) : n;
      return Math.min(max, Math.max(min, at));
    },
  };
}

/* ---------- colors ---------- */

type Three = [number, number, number];

export function rgbToHsl([r, g, b]: Three): Three {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d < 1e-9) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s * 100, l * 100];
}

export function hslToRgb([h, s, l]: Three): Three {
  const sat = s / 100;
  const light = l / 100;
  const c = (1 - Math.abs(2 * light - 1)) * sat;
  const hue = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hue % 2) - 1));
  const m = light - c / 2;
  const [r, g, b] = hue < 1 ? [c, x, 0] : hue < 2 ? [x, c, 0] : hue < 3 ? [0, c, x] : hue < 4 ? [0, x, c] : hue < 5 ? [x, 0, c] : [c, 0, x];
  return [r + m, g + m, b + m];
}

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const fromLinear = (c: number): number => (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055);
const clamp01 = (c: number): number => Math.min(1, Math.max(0, c));

/** Lightness 0 to 100, strength, and hue in degrees, in the Oklch way of writing a color. */
export function rgbToOklch(rgb: Three): Three {
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  let H = (Math.atan2(B, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L * 100, C, C < 1e-5 ? 0 : H];
}

export function oklchToRgb([L, C, H]: Three): Three {
  const a = C * Math.cos((H * Math.PI) / 180);
  const b = C * Math.sin((H * Math.PI) / 180);
  const light = L / 100;
  const l = Math.pow(light + 0.3963377774 * a + 0.2158037573 * b, 3);
  const m = Math.pow(light - 0.1055613458 * a - 0.0638541728 * b, 3);
  const s = Math.pow(light - 0.0894841775 * a - 1.291485548 * b, 3);
  return [
    clamp01(fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s)),
    clamp01(fromLinear(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s)),
    clamp01(fromLinear(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)),
  ];
}

interface Written {
  /** rgb() and the three bare numbers of it share a way of writing, and so do hsl() and its bare numbers. */
  form: 'hex' | 'rgb' | 'hsl' | 'oklch';
  /** The three numbers as the form counts them. hex and rgb: 0 to 1 each. hsl: degrees, percent, percent. oklch: lightness 0 to 100, strength, degrees. */
  at: Three;
  write(at: Three): string;
}

/** Degrees brought inside one turn. A number already inside it is left to the last digit. */
const turn = (deg: number): number => (deg >= 0 && deg <= 360 ? deg : ((deg % 360) + 360) % 360);

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** The three numbers of a color written with brackets or bare, and how they were set apart. */
function threeOf(body: string): { args: string[]; sep: string; alpha: string | null; commas: boolean } | null {
  if (/[()]/.test(body)) return null;
  const comma = /\s*,\s*/.exec(body);
  let args: string[];
  let alpha: string | null = null;
  if (comma) {
    args = body.split(',').map((a) => a.trim());
    if (args.length === 4) alpha = args.pop()!;
  } else {
    const [main, after, more] = body.split('/');
    if (more !== undefined) return null;
    args = main.trim().split(/\s+/);
    if (after !== undefined) alpha = after.trim();
  }
  if (args.length !== 3 || args.some((a) => !/^-?(?:\d+\.?\d*|\.\d+)(?:%|deg)?$/i.test(a))) return null;
  if (alpha !== null && !/^(?:\d+\.?\d*|\.\d+)%?$/.test(alpha)) return null;
  return { args, sep: comma ? comma[0] : ' ', alpha, commas: !!comma };
}

function read(value: string, parts?: 'hsl' | 'rgb'): Written | null {
  const text = value.trim();
  const hex = HEX.exec(text);
  if (hex && !parts) {
    const h = hex[1];
    const long = h.length <= 4 ? [...h].map((c) => c + c).join('') : h;
    const at = [0, 2, 4].map((i) => parseInt(long.slice(i, i + 2), 16) / 255) as Three;
    const upper = /[A-F]/.test(h) && !/[a-f]/.test(h);
    const two = (c: number) => Math.round(clamp01(c) * 255).toString(16).padStart(2, '0');
    return { form: 'hex', at, write: (now) => '#' + ((s: string) => (upper ? s.toUpperCase() : s))(now.map(two).join('') + long.slice(6)) };
  }
  const call = /^([a-z]+)\(\s*([\s\S]*?)\s*\)$/i.exec(text);
  const name = parts ?? call?.[1].toLowerCase().replace(/a$/, '');
  const inner = parts ? threeOf(text) : call ? threeOf(call[2]) : null;
  if (!inner || !name || (parts && call)) return null;
  const { args, sep, alpha, commas } = inner;
  const pct = args.map((a) => a.endsWith('%'));
  const n = args.map((a) => parseFloat(a));
  const wrap = (three: string[]): string => {
    const body = three.join(sep) + (alpha === null ? '' : commas ? sep + alpha : ' / ' + alpha);
    return parts ? body : `${call![1]}(${body})`;
  };
  if (name === 'rgb') {
    if (pct.some((p) => p !== pct[0]) || args.some((a) => /deg$/i.test(a))) return null;
    const whole = !pct[0] && args.every((a) => /^\d+$/.test(a));
    return {
      form: 'rgb',
      at: n.map((x) => clamp01(x / (pct[0] ? 100 : 255))) as Three,
      write: (now) => wrap(now.map((c) => (pct[0] ? num(clamp01(c) * 100, 1) + '%' : num(clamp01(c) * 255, whole ? 0 : 1)))),
    };
  }
  if (name === 'hsl') {
    if (pct[0] || /deg$/i.test(args[1]) || /deg$/i.test(args[2])) return null;
    const deg = /deg$/i.test(args[0]) ? args[0].slice(-3) : '';
    return {
      form: 'hsl',
      at: [turn(n[0]), n[1], n[2]],
      write: (now) => wrap([num(now[0], 1) + deg, num(now[1], 1) + (pct[1] ? '%' : ''), num(now[2], 1) + (pct[2] ? '%' : '')]),
    };
  }
  if (name === 'oklch' && !parts) {
    if (pct[2] || /deg$/i.test(args[0]) || /deg$/i.test(args[1])) return null;
    const deg = /deg$/i.test(args[2]) ? args[2].slice(-3) : '';
    return {
      form: 'oklch',
      at: [pct[0] ? n[0] : n[0] * 100, pct[1] ? (n[1] / 100) * 0.4 : n[1], turn(n[2])],
      write: (now) => wrap([pct[0] ? num(now[0], 1) + '%' : num(now[0] / 100, 3), pct[1] ? num((now[1] / 0.4) * 100, 1) + '%' : num(now[1], 3), num(now[2], 1) + deg]),
    };
  }
  return null;
}

const toRgb = (w: Pick<Written, 'form' | 'at'>): Three => (w.form === 'hsl' ? hslToRgb(w.at) : w.form === 'oklch' ? oklchToRgb(w.at) : w.at);

export interface ColorDial {
  /** The three sliders: the color itself in degrees, how strong it is, how light it is. */
  at: Three;
  max: Three;
  step: Three;
  /** The color for three slider places, written the way the site writes this one. */
  write(at: Three): string;
  /** The same color in a form every browser can draw. */
  show(at: Three): string;
  /** The slider places for a color typed in any of the forms, or null when it is not a color this dial can take. */
  take(typed: string): Three | null;
}

/**
 * The sliders for a color. Null for a color written in a way there are no sliders for here, such as
 * one made from another value. `named` turns a color word such as "tomato" into its hex form.
 */
export function colorDial(value: string, parts?: 'hsl' | 'rgb', named?: (word: string) => string | null): ColorDial | null {
  let written = read(value, parts);
  // A color word has no form to keep, so it is written as hex from then on.
  if (!written && !parts && named && /^[a-z]+$/i.test(value.trim())) {
    const hex = named(value.trim());
    written = hex ? read(hex) : null;
  }
  if (!written) return null;
  const home = written;
  const oklch = home.form === 'oklch';
  /** From the form's own three numbers to the sliders, and back. */
  const toSliders = (w: Pick<Written, 'form' | 'at'>): Three => {
    if (oklch) {
      const [l, c, h] = w.form === 'oklch' ? w.at : rgbToOklch(toRgb(w));
      return [h, c, l];
    }
    return w.form === 'hsl' ? w.at : rgbToHsl(toRgb(w));
  };
  const fromSliders = (at: Three): Three => (oklch ? [at[2], at[1], at[0]] : home.form === 'hsl' ? at : hslToRgb(at));
  return {
    at: toSliders(home),
    max: oklch ? [360, 0.4, 100] : [360, 100, 100],
    step: oklch ? [0.5, 0.002, 0.5] : [1, 0.5, 0.5],
    write: (at) => home.write(fromSliders(at)),
    show: (at) => (oklch ? `oklch(${num(at[2], 2)}% ${num(at[1], 4)} ${num(at[0], 2)})` : `hsl(${num(at[0], 2)} ${num(at[1], 2)}% ${num(at[2], 2)}%)`),
    take: (typed) => {
      const other = read(typed, parts) ?? (parts ? null : (() => {
        const hex = named && /^[a-z]+$/i.test(typed.trim()) ? named(typed.trim()) : null;
        return hex ? read(hex) : null;
      })());
      return other ? toSliders(other) : null;
    },
  };
}

/* ---------- fonts and kinds of movement ---------- */

/** The font names in a list of fonts, in order, without their quotes. */
export function fontFamilies(stack: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const c of stack) {
    if (quote) {
      if (c === quote) quote = '';
      else cur += c;
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === ')') {
      depth += c === '(' ? 1 : -1;
      cur += c;
    }
    else if (c === ',' && !depth) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out.filter(Boolean);
}

const PLAIN_FONTS: Record<string, string> = {
  'system-ui': 'System', 'ui-sans-serif': 'System', '-apple-system': 'System', blinkmacsystemfont: 'System',
  'ui-serif': 'System serif', 'ui-monospace': 'System fixed-width', 'ui-rounded': 'System rounded',
  serif: 'Serif', 'sans-serif': 'Sans serif', monospace: 'Fixed-width', cursive: 'Handwriting', fantasy: 'Decorative',
};

/** What to call a list of fonts: its first font, by the name a person knows it by. */
export function fontLabel(stack: string): string {
  const first = fontFamilies(stack).find((f) => !/^var\(/i.test(f)) ?? '';
  const plain = PLAIN_FONTS[first.toLowerCase()];
  if (plain) return plain;
  // Next.js gives its fonts names like "__Inter_5c2d1e".
  const built = /^__(.+?)_[0-9a-f]{4,}$/i.exec(first);
  return (built ? built[1].replace(/_/g, ' ') : first).trim() || 'Font';
}

/** A font name that only exists in one build of the site, so it cannot be written into the site's files. */
export const builtFont = (stack: string): boolean => fontFamilies(stack).some((f) => /^__.+_[0-9a-f]{4,}$/i.test(f));

export interface Choice {
  label: string;
  value: string;
}

/** The kinds of movement offered, by what a person sees. */
export const MOVEMENTS: Choice[] = [
  { label: 'Steady', value: 'linear' },
  { label: 'Gentle', value: 'ease' },
  { label: 'Slow start', value: 'ease-in' },
  { label: 'Slow finish', value: 'ease-out' },
  { label: 'Slow start and finish', value: 'ease-in-out' },
];

/** The choices for a kind of movement: the plain ones, and the site's own when it is none of them. */
export function movementChoices(published: string): Choice[] {
  const own = published.trim();
  return MOVEMENTS.some((m) => m.value === own.toLowerCase()) ? MOVEMENTS : [{ label: 'As published', value: own }, ...MOVEMENTS];
}

/* ---------- a design change, as a person reads it ---------- */

/** One design value that changed: what it is called, what it was and what it is now. */
export interface DesignChange {
  name: string;
  was: string;
  now: string;
  /** For a color: each value as the browser can draw it, for the small dot beside it. */
  wasColor?: string;
  nowColor?: string;
  /** Where the value starts in the older version of the file. */
  start: number;
}

/** A color as the browser can draw it. Three bare numbers are not one by themselves. */
function drawn(value: string, parts?: 'hsl' | 'rgb'): string | undefined {
  const dial = colorDial(value, parts);
  return dial ? dial.show(dial.at) : /^[a-z]+$/i.test(value) ? value : undefined;
}

/**
 * What changed between two versions of a stylesheet, as design values: "Brand color", with the old
 * and the new value. Null when something other than design values changed, or nothing did.
 */
export function designChanges(path: string, before: string, after: string): DesignChange[] | null {
  let edits: ReturnType<typeof themeChanges>;
  try {
    edits = themeChanges(path, before, after);
  } catch {
    return null;
  }
  if (!edits?.length) return null;
  const known = new Map(themeVariables({ path, content: before }).map((v) => [v.start, v]));
  return edits.map((e) => {
    const v = known.get(e.variable.start);
    const color = v?.kind === 'color';
    return {
      name: (v ? changeName(v) : dialName(e.variable.name)) + (v?.scope === 'dark' ? ', dark' : ''),
      was: e.variable.value,
      now: e.value,
      wasColor: color ? drawn(e.variable.value, v?.parts) : undefined,
      nowColor: color ? drawn(e.value, v?.parts) : undefined,
      start: e.variable.start,
    };
  });
}
