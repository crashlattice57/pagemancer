/**
 * Trying a design value on the page before it is saved, and working out which design values this
 * page shows at all.
 *
 * A site's design values are variables its own stylesheet declares ("--brand: #123456"). Trying one
 * sets that variable inside the editing frame, in one style element this editor owns, and nothing on
 * the site is touched. Which values a page shows is read from the stylesheets the browser already
 * holds: a value counts when a rule that uses it applies to something on the page. No element's
 * finished styles are read for that, so it stays quick on a page with thousands of elements.
 */
import { themeValueProblem, type ThemeVariable } from '../../engine/theme.ts';

/** What a preview needs to know about a variable. A whole ThemeVariable fits. */
export type Previewed = Pick<ThemeVariable, 'name' | 'file' | 'start' | 'where' | 'kind' | 'parts'>;

const DARK_MEDIA = /^@media\s*\(\s*prefers-color-scheme\s*:\s*dark\s*\)\s*/i;
const keyOf = (v: Pick<ThemeVariable, 'file' | 'start'>): string => v.file + '\n' + v.start;

/** The rule that sets one variable where the site itself declares it. */
function previewRule(v: Previewed, value: string): string {
  // Marked important so it wins over the site's own value wherever that is written. It is one variable, in the frame only.
  const set = `{${v.name}: ${value} !important}`;
  if (/^@theme\b/i.test(v.where)) return ':root, :host' + set;
  const media = DARK_MEDIA.exec(v.where);
  if (media) return `@media (prefers-color-scheme: dark){${v.where.slice(media[0].length) || ':root'}${set}}`;
  return v.where + set;
}

/** Design values being tried in one editing frame. Pages come and go in the frame and the values stay. */
export class ThemePreview {
  private doc: Document | null = null;
  private style: HTMLStyleElement | null = null;
  private tried = new Map<string, { variable: Previewed; value: string }>();

  /**
   * Call with the frame's document each time a page is there, and again after the editor reads the
   * page. The values being tried are put back if the page is new or has dropped them.
   */
  attach(doc: Document | null): void {
    if (doc !== this.doc) this.style = null;
    this.doc = doc;
    this.show();
  }

  /**
   * Show a value on the page. Returns null when it is showing, or a sentence for the person when the
   * value cannot be used. A value that cannot be used is never put on the page.
   */
  set(variable: Previewed, value: string): string | null {
    const typed = value.trim();
    const problem = themeValueProblem(variable, typed);
    if (problem) return problem;
    this.tried.set(keyOf(variable), { variable, value: typed });
    this.show();
    return null;
  }

  /** Go back to the site's own value for one variable. */
  reset(variable: Pick<ThemeVariable, 'file' | 'start'>): void {
    if (this.tried.delete(keyOf(variable))) this.show();
  }

  /** Go back to the site's own values everywhere. */
  clear(): void {
    this.tried.clear();
    this.show();
  }

  /** The value being tried for a variable, if there is one. */
  value(variable: Pick<ThemeVariable, 'file' | 'start'>): string | undefined {
    return this.tried.get(keyOf(variable))?.value;
  }

  /** Everything being tried, in the order it was first changed. */
  values(): { variable: Previewed; value: string }[] {
    return [...this.tried.values()];
  }

  private show(): void {
    const doc = this.doc;
    if (!doc || !doc.head) return;
    const css = [...this.tried.values()].map((t) => previewRule(t.variable, t.value)).join('\n');
    if (!css) {
      (this.style ?? doc.head.querySelector('style[data-sa-theme]'))?.remove();
      this.style = null;
      return;
    }
    // One left behind by an earlier visit to this same page is taken up again.
    if (!this.style) this.style = doc.head.querySelector<HTMLStyleElement>('style[data-sa-theme]');
    if (!this.style || !this.style.isConnected) {
      this.style?.remove();
      const style = doc.createElement('style');
      // The same mark as the editor's other elements, so reading the page skips it.
      style.setAttribute('data-sa-ui', '');
      style.setAttribute('data-sa-theme', '');
      doc.head.appendChild(style);
      this.style = style;
    }
    if (this.style.textContent !== css) this.style.textContent = css;
  }
}

/* ---------- which design values this page shows ---------- */

/** One rule of the page's stylesheets that uses variables, kept for asking about a single element. */
interface UseRule {
  /** The selector with everything taken off that depends on what a person is doing: pointing, pressing, typing. */
  selector: string;
  /** Variables used by any property. */
  names: string[];
  /** Variables used by properties that pass down to what is inside: text color, fonts. */
  inherited: string[];
  /** Variables used by a background, which shows through what sits on top of it. */
  behind: string[];
  /** Variables used by an ordinary property, and the variables this rule builds out of others. */
  plain: string[];
  built: [string, string[]][];
  /** Each ordinary property that uses variables, with the variables it uses. */
  uses: [string, string[]][];
  /** The rule applies to the top of the page: the html element or the body. */
  top: boolean;
}

export interface ThemeUse {
  /** Variables that change something on the page as it stands. */
  used: Set<string>;
  /** Variables that only show while something is pointed at, pressed or typed in. */
  onState: Set<string>;
  /**
   * Variables whose page-wide value reaches nothing here, because a part of the page sets its own
   * value of the same name for everything that uses it. Changing the page-wide value changes nothing.
   */
  overruled: Set<string>;
  /** Stylesheets that could not be read because they come from another site. What they use is unknown. */
  unread: number;
  /** How long the reading took, in milliseconds. */
  ms: number;
  /** How many style rules were looked at, and how many times the page was searched for a match. */
  rules: number;
  searches: number;
  /** For `variablesFor`. */
  byRule: UseRule[];
  /** For each variable, the variables its own value is built from. */
  from: Map<string, Set<string>>;
  /** Elements that use a variable in a style written on the element itself. */
  written: Map<string, Element[]>;
}

const VAR = /var\(\s*(--[^\s,)]+)/g;

function varNames(value: string): string[] {
  if (!value.includes('var(')) return [];
  const out: string[] = [];
  VAR.lastIndex = 0;
  for (let m = VAR.exec(value); m; m = VAR.exec(value)) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

/** Split "a: b; c: d" as a browser writes it out, leaving text in quotes and brackets whole. */
export function declarations(text: string): [string, string][] {
  const out: [string, string][] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  let colon = -1;
  const push = (end: number) => {
    if (colon > from) {
      const prop = text.slice(from, colon).trim();
      // A custom property keeps its capitals. Every other name reads the same in any case.
      out.push([prop.startsWith('--') ? prop : prop.toLowerCase(), text.slice(colon + 1, end).trim()]);
    }
    from = end + 1;
    colon = -1;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ':' && colon < 0 && depth === 0) colon = i;
    else if (c === ';' && depth === 0) push(i);
  }
  push(text.length);
  return out;
}

/** Split a selector list at its top-level commas. */
function selectorParts(list: string): string[] {
  if (!list.includes(',')) return [list.trim()];
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = '';
    } else if (c === '\\') i++;
    else if (c === '"' || c === "'") quote = c;
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === ',' && depth === 0) {
      out.push(list.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(list.slice(from).trim());
  return out.filter(Boolean);
}

// Parts of an element the browser draws itself. A search of the page never finds them, so they are taken off and the element they belong to is searched for.
const DRAWN = /(\\?)(?:::[\w-]+(?:\([^()]*\))?|:(?:before|after|first-line|first-letter)(?![\w-]))/gi;
// What a person is doing, or what a form field holds right now, rather than what the page is.
const STATE = /(\\?):(?:hover|focus-visible|focus-within|focus|active|visited|target|checked|indeterminate|placeholder-shown|autofill|user-invalid|user-valid|invalid|valid|open|popover-open|fullscreen|disabled|enabled|required|optional|read-only|read-write)(?![\w-])/gi;
const SHOWN_ON_USE = /::(?:-moz-)?(?:selection|backdrop|target-text|highlight|spelling-error|grammar-error|search-text)/i;
// A class name can hold a colon of its own, written "\:". That one is part of the name and stays.
const without = (selector: string, what: RegExp): string => selector.replace(what, (all: string, escaped: string) => (escaped ? all : ''));

/** Make what is left after taking pieces off a selector a whole selector again. */
function mend(selector: string): string {
  let s = selector.trim().replace(/\s+/g, ' ');
  if (!s) return '*';
  if (/^[>+~]/.test(s)) s = '* ' + s;
  if (/[>+~]$/.test(s)) s += ' *';
  return s.replace(/([>+~]) (?=[>+~])/g, '$1 * ');
}

/** The selector as it is searched for: first as written, then without what a person is doing. */
export function searchable(selector: string): { plain: string; loose: string } {
  // Drawn only while a person selects text or opens something over the page: nothing on the page as it stands.
  if (SHOWN_ON_USE.test(selector)) return { plain: ':not(*)', loose: mend(without(without(selector, DRAWN), STATE)) };
  const plain = mend(without(selector, DRAWN));
  const loose = without(plain, STATE);
  return { plain, loose: loose === plain ? plain : mend(loose) };
}

const unescape = (name: string): string =>
  name.includes('\\')
    ? name.replace(/\\(?:([0-9a-f]{1,6})\s?|([\s\S]))/gi, (_, hex: string | undefined, ch: string) => {
        if (!hex) return ch;
        try {
          return String.fromCodePoint(parseInt(hex, 16));
        } catch {
          return '';
        }
      })
    : name;

const NAME = String.raw`(?:\\[0-9a-fA-F]{1,6}\s?|\\[\s\S]|[\w-]|[^\x00-\x7f])+`;
const MARKED = new RegExp(String.raw`([.#])(${NAME})`, 'g');
const TAG = new RegExp(String.raw`(?:^|[\s>+~])([a-zA-Z][\w-]*)`, 'g');

/**
 * The classes, ids and tag names one selector cannot match without: ".card > h2.title" needs
 * ".card", "h2" and ".title". Anything inside brackets is left out, because ":not(.x)" needs no
 * ".x" and ":is(.a, .b)" needs only one of them.
 */
export function needs(selector: string): string[] {
  let flat = '';
  let depth = 0;
  for (let i = 0; i < selector.length; i++) {
    const c = selector[i];
    if (c === '\\') {
      if (!depth) flat += c + (selector[i + 1] ?? '');
      i++;
    } else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (!depth) flat += c;
  }
  const out: string[] = [];
  MARKED.lastIndex = 0;
  for (let m = MARKED.exec(flat); m; m = MARKED.exec(flat)) out.push(m[1] + unescape(m[2]));
  const bare = flat.replace(MARKED, '').replace(/::?[\w-]+/g, '');
  TAG.lastIndex = 0;
  for (let m = TAG.exec(bare); m; m = TAG.exec(bare)) out.push(m[1].toLowerCase());
  return out;
}

const ONE_CLASS = /^\.[\w-]+$/;
/** Stylesheets hardly change while a person works, so what a selector comes to is worked out once. */
const selectors = new Map<string, { plain: string; loose: string; needs: string[] }>();

function readSelector(raw: string): { plain: string; loose: string; needs: string[] } {
  let read = selectors.get(raw);
  if (read) return read;
  // A single class is by far the most common rule of a utility stylesheet.
  if (ONE_CLASS.test(raw)) read = { plain: raw, loose: raw, needs: [raw] };
  else {
    const { plain, loose } = searchable(raw);
    read = { plain, loose, needs: needs(loose) };
  }
  if (selectors.size > 50_000) selectors.clear();
  selectors.set(raw, read);
  return read;
}

/** Every class, id and tag name on the page, read in one pass. */
function present(doc: Document): Set<string> {
  const here = new Set<string>();
  const lists = new Set<string>();
  const all = doc.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const el = all[i];
    here.add(el.localName.toLowerCase());
    if (el.id) here.add('#' + el.id);
    const classes = el.getAttribute('class');
    if (!classes || lists.has(classes)) continue;
    lists.add(classes);
    for (const c of classes.split(/\s+/)) if (c) here.add('.' + c);
  }
  return here;
}

const PASSES_DOWN = /^(?:color$|font|line-height|letter-spacing|word-spacing|text-|list-style|fill|stroke|caret-color|visibility|white-space|tab-size|quotes|direction|writing-mode)/;
const BEHIND = /^background/;

const now = (doc: Document): number => (doc.defaultView?.performance ?? globalThis.performance).now();

/** 0: nothing on the page. 1: only while something is pointed at, pressed or typed in. 2: as the page stands. */
type Shows = 0 | 1 | 2;

/** One selector of a list that this page has the classes, ids and tags for. */
interface Part {
  plain: string;
  loose: string;
  level?: Shows;
  /** Whether it applies to the html element or the body. */
  top?: boolean;
}

/** A variable being given a value: "--name:" at the start of a rule or after a ";". */
const DECLARED = /(?:^|;)\s*(--[^\s:;]+)\s*:/g;

/**
 * Read which variables change something on the page that is showing. Pass the names that matter (the
 * site's design values) to get only those back.
 */
export function themeUse(doc: Document, wanted?: Iterable<string>): ThemeUse {
  const started = now(doc);
  const win = doc.defaultView;
  const here = present(doc);
  const use: ThemeUse = { used: new Set(), onState: new Set(), overruled: new Set(), unread: 0, ms: 0, rules: 0, searches: 0, byRule: [], from: new Map(), written: new Map() };
  /** Which variables a variable's own value is built from, and how surely the rule that says so applies. */
  const edges = new Map<string, Map<string, Shows>>();
  const direct = new Map<string, Shows>();
  const moving: { name: string; names: string[] }[] = [];
  const movers: { list: Part[]; text: string }[] = [];
  const media = new Map<string, boolean>();

  const applies = (condition: string | undefined): boolean => {
    const text = condition?.trim();
    if (!text || text === 'all') return true;
    let yes = media.get(text);
    if (yes === undefined) {
      try {
        yes = win?.matchMedia ? win.matchMedia(text).matches : true;
      } catch {
        yes = true;
      }
      media.set(text, yes);
    }
    return yes;
  };

  const found = (selector: string): boolean => {
    use.searches++;
    try {
      return !!doc.querySelector(selector);
    } catch {
      // A selector this browser cannot read applies to nothing in it.
      return false;
    }
  };

  const parts = new Map<string, Part | null>();
  /** The selectors of a rule that could apply to this page. Most rules of a utility stylesheet have none, and are done with here. */
  const partsOf = (selector: string): Part[] => {
    const out: Part[] = [];
    for (const raw of selectorParts(selector)) {
      let part = parts.get(raw);
      if (part === undefined) {
        const read = readSelector(raw);
        part = read.needs.every((n) => here.has(n)) ? { plain: read.plain, loose: read.loose } : null;
        parts.set(raw, part);
      }
      if (part) out.push(part);
    }
    return out;
  };
  /** Whether a rule with these selectors applies to anything on the page. */
  const levelOf = (list: Part[]): Shows => {
    let level: Shows = 0;
    for (const part of list) {
      if (part.level === undefined) part.level = found(part.plain) ? 2 : part.loose !== part.plain && found(part.loose) ? 1 : 0;
      if (part.level > level) level = part.level;
      if (level === 2) break;
    }
    return level;
  };

  const atTop = (part: Part): boolean => {
    if (part.top === undefined) {
      try {
        part.top = doc.documentElement.matches(part.loose) || !!doc.body?.matches(part.loose);
      } catch {
        part.top = false;
      }
    }
    return part.top;
  };
  /** For each variable, the selectors below the top of the page that give it a value of their own. */
  const narrower = new Map<string, Set<string>>();
  const declares = (list: Part[], text: string): void => {
    const below = list.filter((p) => !atTop(p));
    if (!below.length) return;
    DECLARED.lastIndex = 0;
    for (let m = DECLARED.exec(text); m; m = DECLARED.exec(text)) {
      let at = narrower.get(m[1]);
      if (!at) narrower.set(m[1], (at = new Set()));
      for (const p of below) at.add(p.loose);
    }
  };

  const take = (list: Part[], text: string): void => {
    const own: string[] = [];
    const inherited: string[] = [];
    const behind: string[] = [];
    const used: string[] = [];
    const uses: [string, string[]][] = [];
    const built: [string, string[]][] = [];
    for (const [prop, value] of declarations(text)) {
      const names = varNames(value);
      if (!names.length) continue;
      if (prop.startsWith('--')) built.push([prop, names]);
      else {
        used.push(...names);
        uses.push([prop, names]);
      }
      for (const n of names) {
        if (!own.includes(n)) own.push(n);
        if (PASSES_DOWN.test(prop) && !inherited.includes(n)) inherited.push(n);
        if (BEHIND.test(prop) && !behind.includes(n)) behind.push(n);
      }
    }
    if (!own.length) return;
    use.byRule.push({ selector: list.map((p) => p.loose).join(', '), names: own, inherited, behind, plain: used, built, uses, top: list.some(atTop) });
    // Thousands of rules use the same few variables. Once those are known to show, a rule that uses nothing else is not searched for.
    const news = used.some((n) => (direct.get(n) ?? 0) < 2) || built.some(([name, names]) => names.some((n) => (edges.get(name)?.get(n) ?? 0) < 2));
    if (!news) return;
    const level = levelOf(list);
    if (!level) return;
    for (const n of used) if ((direct.get(n) ?? 0) < level) direct.set(n, level);
    for (const [name, names] of built) {
      let to = edges.get(name);
      if (!to) edges.set(name, (to = new Map()));
      for (const n of names) if ((to.get(n) ?? 0) < level) to.set(n, level);
    }
  };

  const walk = (rules: CSSRuleList | undefined, outer: string | null): void => {
    if (!rules) return;
    for (let i = 0; i < rules.length; i++) {
      const rule = rules[i] as CSSRule & {
        selectorText?: string;
        style?: CSSStyleDeclaration;
        cssRules?: CSSRuleList;
        media?: MediaList;
        conditionText?: string;
        styleSheet?: CSSStyleSheet;
        name?: string;
      };
      if (typeof rule.selectorText === 'string' && rule.style) {
        use.rules++;
        // A rule written inside another names the outer one with "&", or sits inside it.
        const selector = outer === null ? rule.selectorText : selectorParts(rule.selectorText).map((s) => (s.includes('&') ? s.replaceAll('&', `:is(${outer})`) : `:is(${outer}) ${s}`)).join(', ');
        const list = partsOf(selector);
        // Nothing on the page for it: its values are never read, which is most of the work saved, and nothing written inside it can apply either.
        if (!list.length) continue;
        const text = rule.style.cssText;
        if (text.includes('var(')) take(list, text);
        if (text.includes('--')) declares(list, text);
        if (text.includes('animation')) movers.push({ list, text });
        if (rule.cssRules?.length) walk(rule.cssRules, selector);
        continue;
      }
      // Values written straight inside a screen size that sits inside a rule belong to that rule.
      if (rule.style && outer !== null && !rule.cssRules) {
        const text = rule.style.cssText;
        if (text.includes('var(')) take(partsOf(outer), text);
        if (text.includes('--')) declares(partsOf(outer), text);
        continue;
      }
      if (rule.type === 7 || (typeof rule.name === 'string' && 'findRule' in rule)) {
        const names: string[] = [];
        const frames = rule.cssRules;
        for (let k = 0; frames && k < frames.length; k++) {
          const text = (frames[k] as CSSKeyframeRule).style?.cssText ?? '';
          for (const n of varNames(text)) if (!names.includes(n)) names.push(n);
        }
        if (names.length && rule.name) moving.push({ name: rule.name, names });
        continue;
      }
      if (rule.styleSheet) {
        if (applies(rule.media?.mediaText)) sheet(rule.styleSheet);
        continue;
      }
      if (!rule.cssRules) continue;
      // A screen size or a feature test that does not hold now shows nothing now.
      if (rule.media && !applies(rule.media.mediaText)) continue;
      if (rule.type === 12 && rule.conditionText && win?.CSS?.supports && !win.CSS.supports(rule.conditionText)) continue;
      walk(rule.cssRules, outer);
    }
  };

  const seen = new Set<unknown>();
  const sheet = (s: CSSStyleSheet | null | undefined): void => {
    if (!s || seen.has(s) || s.disabled) return;
    seen.add(s);
    const owner = s.ownerNode as Element | null;
    // The editor's own styles, the tried values among them, say nothing about the site.
    if (owner?.hasAttribute?.('data-sa-ui')) return;
    if (!applies(s.media?.mediaText)) return;
    let rules: CSSRuleList;
    try {
      rules = s.cssRules;
    } catch {
      use.unread++;
      return;
    }
    walk(rules, null);
  };

  const sheets = doc.styleSheets;
  for (let i = 0; i < sheets.length; i++) sheet(sheets[i]);
  for (const s of (doc as Document & { adoptedStyleSheets?: CSSStyleSheet[] }).adoptedStyleSheets ?? []) sheet(s);

  // Styles written on the element itself.
  let inline: ArrayLike<Element> = [];
  try {
    inline = doc.querySelectorAll('[style*="var("], [fill*="var("], [stroke*="var("]');
  } catch {
    /* nothing to add */
  }
  const written = use.written;
  const writes = (n: string, el: Element): void => {
    direct.set(n, 2);
    const list = written.get(n);
    if (list) list.push(el);
    else written.set(n, [el]);
  };
  for (let i = 0; i < inline.length; i++) {
    const el = inline[i];
    for (const attr of ['fill', 'stroke']) for (const n of varNames(el.getAttribute(attr) ?? '')) writes(n, el);
    for (const [prop, value] of declarations(el.getAttribute('style') ?? '')) {
      const names = varNames(value);
      if (!prop.startsWith('--')) for (const n of names) writes(n, el);
      else {
        let to = edges.get(prop);
        if (!to) edges.set(prop, (to = new Map()));
        for (const n of names) to.set(n, 2);
      }
    }
  }

  // Motion that is described once and named where it is used.
  for (const motion of moving) {
    let level: Shows = 0;
    for (const m of movers) {
      if (level === 2 || !m.text.includes(motion.name)) continue;
      const l = levelOf(m.list);
      if (!l) continue;
      if (l > level) level = l;
      // The element that runs the motion is where its variables are used.
      use.byRule.push({ selector: m.list.map((p) => p.loose).join(', '), names: motion.names, inherited: [], behind: [], plain: motion.names, built: [], uses: [], top: m.list.some(atTop) });
    }
    if (level) for (const n of motion.names) if ((direct.get(n) ?? 0) < level) direct.set(n, level);
  }

  // A variable shows when something uses it, or when it is part of a variable that shows.
  const spread = (least: Shows): Set<string> => {
    const out = new Set<string>();
    const queue: string[] = [];
    for (const [n, level] of direct) if (level >= least) queue.push(n);
    while (queue.length) {
      const n = queue.pop()!;
      if (out.has(n)) continue;
      out.add(n);
      for (const [part, level] of edges.get(n) ?? []) if (level >= least && !out.has(part)) queue.push(part);
    }
    return out;
  };
  use.used = spread(2);
  const spreadTo = spread(1);
  for (const n of spreadTo) if (!use.used.has(n)) use.onState.add(n);
  for (const [name, to] of edges) use.from.set(name, new Set(to.keys()));
  const keep = wanted ? new Set(wanted) : null;
  if (keep) for (const set of [use.used, use.onState]) for (const n of set) if (!keep.has(n)) set.delete(n);

  // A part of the page can give a variable a value of its own. When everything that uses the variable
  // sits inside such a part, the page-wide value is never the one that shows.
  const shows = (n: string): boolean => spreadTo.has(n);
  const matched = new Map<string, ArrayLike<Element>>();
  const all = (selector: string): ArrayLike<Element> => {
    let list = matched.get(selector);
    if (!list) {
      try {
        list = doc.querySelectorAll(selector);
      } catch {
        list = [];
      }
      matched.set(selector, list);
    }
    return list;
  };
  const reach = new Map<string, boolean>();
  const reaches = (name: string): boolean => {
    const at = narrower.get(name);
    if (!at) return true;
    const known = reach.get(name);
    if (known !== undefined) return known;
    // Two variables built from each other: taken as reaching, which errs on the side of offering a control.
    reach.set(name, true);
    const inside = [...at].join(', ');
    const outside = (els: ArrayLike<Element>): boolean => {
      for (let i = 0; i < els.length; i++) {
        try {
          if (!els[i].closest(inside)) return true;
        } catch {
          return true;
        }
      }
      return false;
    };
    let yes = outside(written.get(name) ?? []);
    for (let i = 0; !yes && i < use.byRule.length; i++) {
      const site = use.byRule[i];
      if (!site.names.includes(name)) continue;
      const into = site.built.filter(([made, names]) => names.includes(name) && shows(made)).map(([made]) => made);
      if (!site.plain.includes(name) && !into.length) continue;
      if (!outside(all(site.selector))) continue;
      // Built into another variable at the top of the page: it is that variable's page-wide value that has to reach something.
      yes = site.plain.includes(name) || into.some((made) => !site.top || reaches(made));
    }
    reach.set(name, yes);
    return yes;
  };
  for (const set of [use.used, use.onState]) for (const n of set) if (narrower.has(n) && !reaches(n)) use.overruled.add(n);
  use.ms = Math.round((now(doc) - started) * 10) / 10;
  return use;
}

export interface ElementVariables {
  /** Used by rules that apply to the element itself. */
  own: string[];
  /** Passed down from what it sits inside: text color, fonts. */
  inherited: string[];
  /** Backgrounds of what it sits inside, which show behind it. */
  behind: string[];
}

/**
 * The variables that affect one element, from a reading of the page made by `themeUse`. Names of
 * variables the site builds out of others are followed down to the ones they are built from, so a
 * button that uses "--btn-bg" also lists the "--brand" that "--btn-bg" is made of.
 */
export function variablesFor(el: Element, use: ThemeUse): ElementVariables {
  const out: ElementVariables = { own: [], inherited: [], behind: [] };
  const taken = new Set<string>();
  const add = (list: string[], names: string[]): void => {
    const queue = [...names].reverse();
    while (queue.length) {
      const n = queue.pop()!;
      if (taken.has(n)) continue;
      taken.add(n);
      list.push(n);
      for (const part of use.from.get(n) ?? []) queue.push(part);
    }
  };
  const matches = (node: Element, selector: string): boolean => {
    try {
      return node.matches(selector);
    } catch {
      return false;
    }
  };
  const written = (node: Element): string[] => {
    const style = node.getAttribute('style') ?? '';
    return style.includes('var(') ? varNames(style) : [];
  };
  add(out.own, written(el));
  for (const rule of use.byRule) if (matches(el, rule.selector)) add(out.own, rule.names);
  const around = use.byRule.filter((r) => r.inherited.length || r.behind.length);
  for (let up = el.parentElement; up; up = up.parentElement) {
    for (const rule of around) {
      if (!matches(up, rule.selector)) continue;
      add(out.inherited, rule.inherited);
      add(out.behind, rule.behind);
    }
  }
  return out;
}

/* ---------- which design values get a control on this page ---------- */

export interface Dial {
  variable: ThemeVariable;
  /** True when the change only shows while something is pointed at, pressed or typed in. */
  onState: boolean;
  /** Set by `confirmDials` when the page was seen to change with this variable. */
  proven?: boolean;
}

/** Whether the place a variable is declared in is in force on this page right now. */
function inForce(doc: Document, where: string): { yes: boolean; wholePage: boolean } {
  if (/^@theme\b/i.test(where)) return { yes: true, wholePage: true };
  let selector = where;
  const media = DARK_MEDIA.exec(where);
  if (media) {
    let dark = false;
    try {
      dark = !!doc.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches;
    } catch {
      /* treated as light */
    }
    if (!dark) return { yes: false, wholePage: false };
    selector = where.slice(media[0].length) || ':root';
  }
  try {
    const top = [doc.documentElement, doc.body].some((el) => el?.matches(selector));
    return { yes: top || !!doc.querySelector(selector), wholePage: top };
  } catch {
    return { yes: false, wholePage: false };
  }
}

/**
 * The design values that get a control on the page that is showing: the ones this page uses, declared
 * in a place that is in force here, and not overruled by another declaration or by a part of the
 * page that sets its own value for everything that uses it. A site whose styles
 * are written out value by value has none, and gets none.
 */
export function pageDials(doc: Document, variables: ThemeVariable[], use: ThemeUse): Dial[] {
  const live = variables
    .filter((v) => !v.shadowed && !use.overruled.has(v.name) && (use.used.has(v.name) || use.onState.has(v.name)))
    .map((v) => ({ v, at: inForce(doc, v.where) }))
    .filter((x) => x.at.yes);
  // While the whole page is in its dark version, the light value of the same name changes nothing on it.
  const darkNow = new Set(live.filter((x) => x.v.scope === 'dark' && x.at.wholePage).map((x) => x.v.name));
  return live
    .filter((x) => x.v.scope === 'dark' || !darkNow.has(x.v.name))
    .map((x) => ({ variable: x.v, onState: !use.used.has(x.v.name) }));
}

/* ---------- seeing for certain that a control changes the page ---------- */

/** A value of the same kind that is certainly another one. Null when no such value can be made up. */
function otherValue(v: ThemeVariable): string | null {
  switch (v.kind) {
    case 'color':
      return v.parts === 'hsl' ? '317 83% 47%' : v.parts === 'rgb' ? '219 20 173' : 'rgb(219, 20, 173)';
    case 'length':
      return '7.31px';
    case 'number':
      return String(Math.round(((parseFloat(v.value) || 1) * 0.61 + 0.07) * 1000) / 1000);
    case 'font':
      return 'Courier, monospace';
    case 'time':
      return '4321ms';
    case 'easing':
      return 'steps(7, end)';
    case 'shadow':
      return '7px 9px 11px rgb(219, 20, 173)';
    default:
      return null;
  }
}

const longhands = new Map<string, string[]>();
/** The single properties a short form such as "border" stands for. Asked of the browser, once for each. */
function partsOfProperty(doc: Document, prop: string): string[] {
  let list = longhands.get(prop);
  if (!list) {
    list = [];
    try {
      const style = doc.createElement('div').style;
      style.setProperty(prop, 'inherit');
      for (let i = 0; i < style.length; i++) list.push(style[i]);
    } catch {
      /* the property itself is read */
    }
    if (!list.length) list = [prop];
    longhands.set(prop, list);
  }
  return list;
}

/**
 * Whether a change to this property can be seen at all. The color of an outline, a border or an
 * underline that is not drawn changes nothing a person could point at.
 */
function canShow(style: CSSStyleDeclaration, prop: string): boolean {
  const line = prop.startsWith('outline-')
    ? 'outline-style'
    : prop === 'text-decoration-color'
      ? 'text-decoration-line'
      : prop === 'column-rule-color'
        ? 'column-rule-style'
        : /^border(?:-.+)?-color$/.test(prop)
          ? prop.replace(/color$/, 'style')
          : '';
  if (!line) return true;
  try {
    return style.getPropertyValue(line) !== 'none';
  } catch {
    return true;
  }
}

/** How many elements of one rule are looked at. A rule shows the same on all of them, give or take another rule that wins. */
const SEEN_OF_EACH = 3;
/** How many rules are looked at for each variable in the first round. One that shows a change is enough. */
const FIRST_RULES = 5;
const NO_EASING = '*,*::before,*::after{transition:none!important}';

/**
 * Make sure of the controls `pageDials` offers. A rule that uses a variable can apply to an element
 * and still lose to another rule, and then the variable changes nothing. So each variable is given
 * another value for an instant, and the elements its rules apply to are asked whether anything
 * about them changed. Nothing is drawn in between, so the person sees no flicker.
 *
 * All variables are tried at once first. One whose only change could just as well come from another
 * variable tried in the same breath, or that showed no change in the first few rules and has more,
 * is then tried once more, apart from the ones it could be mistaken for.
 *
 * Returns the controls that were seen to change the page, marked `proven`, and after them the ones
 * that could not be tried: a value only shown while something is pointed at, or of a kind no second
 * value can be made up for. Controls that were tried and changed nothing are left out.
 *
 * Only the elements the rules apply to are read, a handful for each rule, never the whole page.
 */
export function confirmDials(doc: Document, dials: Dial[], use: ThemeUse): Dial[] {
  const win = doc.defaultView;
  if (!win || !doc.head || !dials.length) return dials;
  // Variables built from a variable show wherever they are used.
  const madeFrom = new Map<string, string[]>();
  for (const [made, parts] of use.from) for (const part of parts) madeFrom.set(part, [...(madeFrom.get(part) ?? []), made]);
  const family = (name: string): Set<string> => {
    const out = new Set<string>();
    const queue = [name];
    while (queue.length) {
      const n = queue.pop()!;
      if (out.has(n)) continue;
      out.add(n);
      queue.push(...(madeFrom.get(n) ?? []));
    }
    return out;
  };
  const matched = new Map<string, Element[]>();
  const some = (selector: string): Element[] => {
    let list = matched.get(selector);
    if (!list) {
      list = [];
      try {
        const all = doc.querySelectorAll(selector);
        for (let i = 0; i < all.length && i < SEEN_OF_EACH; i++) list.push(all[i]);
      } catch {
        /* applies to nothing */
      }
      matched.set(selector, list);
    }
    return list;
  };
  const styles = new Map<Element, (CSSStyleDeclaration | null)[]>();
  const styleOf = (el: Element, drawn: number): CSSStyleDeclaration | null => {
    let list = styles.get(el);
    if (!list) styles.set(el, (list = []));
    if (list[drawn] === undefined) {
      const style = win.getComputedStyle(el, [null, '::before', '::after'][drawn]);
      // A part the browser is not drawing has nothing to show.
      list[drawn] = drawn && (!style.content || style.content === 'none' || style.content === 'normal') ? null : style;
    }
    return list[drawn];
  };

  /** One thing to ask the browser: a property of an element, with the variables the rule builds that property from. */
  interface Read {
    style: CSSStyleDeclaration;
    prop: string;
    names: string[];
    was?: string;
  }
  /** One place a variable is used: the elements, and the properties to ask about. */
  interface Place {
    elements: () => Element[];
    props: [string, string[]][];
  }
  interface Trial {
    dial: number;
    name: string;
    rule: string;
    places: Place[];
    reads: Read[];
    taken: number;
    state: 'proven' | 'unsure' | 'still';
  }
  const trials: Trial[] = [];
  const trusted = new Set<number>();
  dials.forEach((d, at) => {
    const other = d.onState ? null : otherValue(d.variable);
    if (other === null || themeValueProblem(d.variable, other)) return;
    const names = family(d.variable.name);
    const places: Place[] = [];
    for (const site of use.byRule) {
      const props = site.uses.filter(([, used]) => used.some((n) => names.has(n)));
      // Motion described elsewhere: what it changes is not known from the rule that runs it, so it is taken on trust.
      // So is the timing of easing, which is switched off while the page is asked.
      if (!site.uses.length && site.plain.some((n) => names.has(n))) trusted.add(at);
      if (props.some(([prop]) => prop.startsWith('transition'))) trusted.add(at);
      if (props.length) places.push({ elements: () => some(site.selector), props });
    }
    for (const n of names) {
      for (const el of (use.written.get(n) ?? []).slice(0, SEEN_OF_EACH)) {
        const props = declarations(el.getAttribute('style') ?? '').filter(([, value]) => value.includes(n)).map(([prop, value]): [string, string[]] => [prop, varNames(value)]);
        places.push({ elements: () => [el], props: [...props, ['fill', [n]], ['stroke', [n]]] });
      }
    }
    trials.push({ dial: at, name: d.variable.name, rule: previewRule(d.variable, other), places, reads: [], taken: 0, state: 'still' });
  });
  if (!trials.length) return dials;

  const value = (r: Read): string => {
    try {
      return r.style.getPropertyValue(r.prop);
    } catch {
      return '';
    }
  };
  /** Add the next places of a trial to what is asked, and note what each comes to before anything is changed. */
  const take = (t: Trial, upTo: number): void => {
    for (; t.taken < t.places.length && t.taken < upTo; t.taken++) {
      const place = t.places[t.taken];
      for (const el of place.elements()) {
        for (let drawn = 0; drawn < 3; drawn++) {
          const style = styleOf(el, drawn);
          if (!style) continue;
          for (const [prop, names] of place.props) {
            for (const one of partsOfProperty(doc, prop)) {
              const read: Read = { style, prop: one, names };
              read.was = value(read);
              t.reads.push(read);
            }
          }
        }
      }
    }
  };
  const together = new Set(trials.map((t) => t.name));
  const probe = doc.createElement('style');
  probe.setAttribute('data-sa-ui', '');
  try {
    // What everything comes to now is noted before anything is added: the browser has that ready, and
    // each change from here on makes it work through the whole page again, which is the slow part.
    for (const t of trials) take(t, FIRST_RULES);
    // Easing is switched off for the instant, or every value would still read as the old one.
    probe.textContent = NO_EASING + trials.map((t) => t.rule).join('');
    doc.head.appendChild(probe);
    for (const t of trials) {
      for (const r of t.reads) {
        if (value(r) === r.was || !canShow(r.style, r.prop)) continue;
        // A property built from two of the variables being tried does not say which of them moved it.
        if (r.names.every((n) => n === t.name || !together.has(n))) {
          t.state = 'proven';
          break;
        }
        t.state = 'unsure';
      }
    }
    // Second look, for the ones that are not settled: as many at a time as cannot be mistaken for each other.
    let open = trials.filter((t) => t.state === 'unsure' || (t.state === 'still' && t.taken < t.places.length));
    const mixes = (a: Trial, b: Trial): boolean => a.places.some((p) => p.props.some(([, names]) => names.includes(b.name)));
    while (open.length) {
      const round: Trial[] = [];
      for (const t of open) if (!round.some((u) => mixes(t, u) || mixes(u, t))) round.push(t);
      open = open.filter((t) => !round.includes(t));
      if (round.some((t) => t.taken < t.places.length)) {
        probe.textContent = NO_EASING;
        for (const t of round) take(t, Infinity);
      }
      probe.textContent = NO_EASING + round.map((t) => t.rule).join('');
      for (const t of round) t.state = t.reads.some((r) => value(r) !== r.was && canShow(r.style, r.prop)) ? 'proven' : 'still';
    }
    // The values go back first, and the page is asked once more, before easing is allowed again. Otherwise it would ease back in view.
    probe.textContent = NO_EASING;
    void win.getComputedStyle(doc.documentElement).getPropertyValue('color');
  } finally {
    probe.remove();
  }
  const state = new Map(trials.map((t) => [t.dial, t.state]));
  const proven: Dial[] = [];
  const untried: Dial[] = [];
  dials.forEach((d, at) => {
    if (!state.has(at)) untried.push(d);
    else if (state.get(at) === 'proven' || trusted.has(at)) proven.push({ ...d, proven: true });
  });
  return [...proven, ...untried];
}
