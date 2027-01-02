/**
 * A page small enough to build in a test: elements that can be searched, and stylesheets as a
 * browser hands them over. Only what the design controls read is here.
 */

interface Compound {
  tag?: string;
  ids: string[];
  classes: string[];
  attrs: { name: string; op?: string; value?: string }[];
  root?: boolean;
  is: string[];
  not: string[];
  never?: boolean;
}

const unescape = (s: string): string => s.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16))).replace(/\\([\s\S])/g, '$1');

function splitTop(text: string, by: RegExp): { parts: string[]; seps: string[] } {
  const parts: string[] = [];
  const seps: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i++;
    else if (c === '"' || c === "'") i = text.indexOf(c, i + 1);
    else if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (!depth && by.test(c)) {
      let j = i;
      let sep = '';
      while (j < text.length && /[\s>,]/.test(text[j])) sep += text[j++];
      if (from < i) {
        parts.push(text.slice(from, i));
        seps.push(sep.trim() || ' ');
      }
      from = j;
      i = j - 1;
    }
  }
  if (from < text.length) parts.push(text.slice(from));
  return { parts, seps };
}

function compound(text: string): Compound {
  const c: Compound = { ids: [], classes: [], attrs: [], is: [], not: [] };
  let rest = text;
  const tag = /^(\*|[a-zA-Z][\w-]*)/.exec(rest);
  if (tag) {
    if (tag[1] !== '*') c.tag = tag[1].toLowerCase();
    rest = rest.slice(tag[0].length);
  }
  while (rest) {
    let m = /^([.#])((?:\\[0-9a-f]{1,6}\s?|\\[\s\S]|[\w-])+)/i.exec(rest);
    if (m) {
      (m[1] === '.' ? c.classes : c.ids).push(unescape(m[2]));
      rest = rest.slice(m[0].length);
      continue;
    }
    m = /^\[([\w-]+)(?:([*~^$]?=)["']?([^"'\]]*)["']?)?\]/.exec(rest);
    if (m) {
      c.attrs.push({ name: m[1], op: m[2], value: m[3] });
      rest = rest.slice(m[0].length);
      continue;
    }
    m = /^:(is|where|not)\(/.exec(rest);
    if (m) {
      let depth = 1;
      let i = m[0].length;
      for (; i < rest.length && depth; i++) depth += rest[i] === '(' ? 1 : rest[i] === ')' ? -1 : 0;
      (m[1] === 'not' ? c.not : c.is).push(rest.slice(m[0].length, i - 1));
      rest = rest.slice(i);
      continue;
    }
    if (rest.startsWith(':root')) {
      c.root = true;
      rest = rest.slice(5);
      continue;
    }
    // Anything else (":hover", "::before") matches nothing here, as on a page nobody is touching.
    if (!/^::?[\w-]+(\([^)]*\))?/.test(rest)) throw new SyntaxError(`not a selector: ${text}`);
    c.never = true;
    rest = rest.replace(/^::?[\w-]+(\([^)]*\))?/, '');
  }
  return c;
}

export class FakeElement {
  nodeType = 1;
  children: FakeElement[] = [];
  parentElement: FakeElement | null = null;
  textContent = '';
  private attrs = new Map<string, string>();

  constructor(public localName: string, attrs: Record<string, string> = {}, kids: FakeElement[] = []) {
    for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
    for (const kid of kids) this.appendChild(kid);
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }

  get tagName(): string {
    return this.localName.toUpperCase();
  }

  get isConnected(): boolean {
    let top: FakeElement = this;
    while (top.parentElement) top = top.parentElement;
    return top.localName === 'html';
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  appendChild<T extends FakeElement>(kid: T): T {
    kid.remove();
    kid.parentElement = this;
    this.children.push(kid);
    return kid;
  }

  remove(): void {
    const at = this.parentElement?.children.indexOf(this) ?? -1;
    if (at >= 0) this.parentElement!.children.splice(at, 1);
    this.parentElement = null;
  }

  private all(): FakeElement[] {
    return this.children.flatMap((kid) => [kid, ...kid.all()]);
  }

  getElementsByTagName(_: '*'): FakeElement[] {
    return this.all();
  }

  private fits(c: Compound): boolean {
    if (c.never) return false;
    if (c.tag && c.tag !== this.localName) return false;
    if (c.root && this.parentElement) return false;
    const classes = (this.attrs.get('class') ?? '').split(/\s+/);
    if (!c.classes.every((name) => classes.includes(name))) return false;
    if (!c.ids.every((id) => id === this.id)) return false;
    for (const a of c.attrs) {
      const have = this.attrs.get(a.name);
      if (have === undefined) return false;
      if (a.op === '=' && have !== a.value) return false;
      if (a.op === '*=' && !have.includes(a.value!)) return false;
    }
    return c.is.every((list) => this.matches(list)) && !c.not.some((list) => list === '*' || this.matches(list));
  }

  matches(selector: string): boolean {
    return splitTop(selector, /,/).parts.some((one) => {
      const { parts, seps } = splitTop(one.trim(), /[\s>]/);
      const compounds = parts.map(compound);
      const from = (el: FakeElement, i: number): boolean => {
        if (!el.fits(compounds[i])) return false;
        if (i === 0) return true;
        if (seps[i - 1] === '>') return !!el.parentElement && from(el.parentElement, i - 1);
        for (let up = el.parentElement; up; up = up.parentElement) if (from(up, i - 1)) return true;
        return false;
      };
      return from(this, compounds.length - 1);
    });
  }

  closest(selector: string): FakeElement | null {
    for (let at: FakeElement | null = this; at; at = at.parentElement) if (at.matches(selector)) return at;
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.all().filter((el) => el.matches(selector));
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

export const el = (tag: string, attrs: Record<string, string> = {}, kids: FakeElement[] = []): FakeElement => new FakeElement(tag, attrs, kids);

/** A style rule as a browser lists it. */
export const rule = (selectorText: string, cssText: string, nested: unknown[] = []) => ({ type: 1, selectorText, style: { cssText }, cssRules: nested });
export const media = (mediaText: string, cssRules: unknown[]) => ({ type: 4, media: { mediaText }, cssRules });
export const layer = (name: string, cssRules: unknown[]) => ({ type: 0, name, cssRules });
export const keyframes = (name: string, frames: string[]) => ({ type: 7, name, cssRules: frames.map((cssText) => ({ keyText: '100%', style: { cssText } })) });
export const sheet = (cssRules: unknown[], more: Record<string, unknown> = {}) => ({ cssRules, media: { mediaText: '' }, ownerNode: null, disabled: false, ...more });
/** A stylesheet from another site: a browser will not show its rules. */
export const locked = () => ({
  media: { mediaText: '' },
  ownerNode: null,
  get cssRules(): never {
    throw new Error('SecurityError');
  },
});

export interface FakePage {
  doc: Document;
  html: FakeElement;
  head: FakeElement;
  body: FakeElement;
  styleSheets: unknown[];
  /** Media conditions that hold. Everything else does not. */
  holds: Set<string>;
  searches: string[];
  /** What the browser would say a property of an element comes to. Set by the test. */
  computed: (el: FakeElement, drawn: string | null, prop: string) => string;
}

export function page(body: FakeElement[], styleSheets: unknown[] = [], htmlAttrs: Record<string, string> = {}): FakePage {
  const head = el('head');
  const bodyEl = el('body', {}, body);
  const html = el('html', htmlAttrs, [head, bodyEl]);
  const holds = new Set<string>(['screen', '(min-width: 768px)']);
  const searches: string[] = [];
  const fake = { computed: (_el: FakeElement, _drawn: string | null, _prop: string): string => '' };
  const within = (selector: string) => [html, ...html.getElementsByTagName('*')].filter((e) => e.matches(selector));
  const doc = {
    documentElement: html,
    head,
    body: bodyEl,
    styleSheets,
    defaultView: {
      matchMedia: (text: string) => ({ matches: holds.has(text) }),
      performance,
      getComputedStyle: (e: FakeElement, drawn?: string | null) => ({
        get content() {
          return drawn ? fake.computed(e, drawn, 'content') : 'normal';
        },
        getPropertyValue: (prop: string) => fake.computed(e, drawn ?? null, prop),
      }),
    },
    createElement: (tag: string) => el(tag),
    getElementsByTagName: () => [html, ...html.getElementsByTagName('*')],
    querySelectorAll: within,
    querySelector: (selector: string) => {
      searches.push(selector);
      return within(selector)[0] ?? null;
    },
  };
  return {
    doc: doc as unknown as Document,
    html,
    head,
    body: bodyEl,
    styleSheets,
    holds,
    searches,
    get computed() {
      return fake.computed;
    },
    set computed(fn) {
      fake.computed = fn;
    },
  };
}
