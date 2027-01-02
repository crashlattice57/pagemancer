/**
 * The design dials of one editing frame, without anything drawn: which dials the page in the frame
 * gets, what each one shows now, and what becomes of a change.
 *
 * A change is shown on the page at once and kept as unpublished work a moment later. Unpublished
 * values stay on the page while pages come and go in the frame, and a value that was just published
 * stays on it until the site itself shows it.
 */
import { isStylesheet, themeValueProblem, type ThemeVariable } from '../engine/theme.ts';
import { ThemePreview, confirmDials, dialsFor, pageDials, shownAt, themeUse, type Dial, type ThemeUse } from './editor/theme-preview.ts';
import { PageMotion } from './editor/motion.ts';
import { builtFont, colorDial, dialName, fontFamilies, fontLabel, movementChoices, rangeFor, tabOf, thingName, type Choice, type DialTab } from './dials.ts';
import { getState, toast, type Draft } from './store.ts';
import { loadTheme, saveThemeValue, unpublishedValue, type ThemeList } from './theme-store.ts';

export interface PageDial {
  /** The same dial for as long as the site's files stay as they are. */
  id: string;
  variable: ThemeVariable;
  tab: DialTab;
  name: string;
  control: 'color' | 'range' | 'choice';
  /** For a choice: what can be picked. */
  choices?: Choice[];
}

export interface Tapped {
  /** What was tapped, as a person would call it: "Button". */
  label: string;
  /** The dials that change it, the ones that matter most to it first. */
  ids: string[];
  tab: DialTab | null;
  /** Goes up with every tap, so the same thing tapped twice is two taps. */
  turn: number;
}

/** What the session needs from outside, so it can be tried without a browser or a server. */
export interface DesignHost {
  load(): Promise<ThemeList>;
  save(variable: ThemeVariable, value: string): Promise<string | null>;
  drafts(): Record<string, Draft>;
  /** Goes up each time unpublished work is thrown away. */
  discards(): number;
  /** Say a sentence to the person, for a change that could not be kept. */
  say(text: string): void;
  /** A color word as hex, or null when it is not one. */
  named?(word: string): string | null;
  now?(): number;
}

const browserHost: DesignHost = {
  load: loadTheme,
  save: saveThemeValue,
  drafts: () => getState().drafts,
  discards: () => getState().discards,
  say: (text) => void toast(text, 'error'),
  named: (word) => {
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#000001';
      ctx.fillStyle = word;
      const got = String(ctx.fillStyle);
      return got !== '#000001' && /^#[0-9a-f]{6}$/i.test(got) ? got : null;
    } catch {
      return null;
    }
  },
};

const idOf = (v: Pick<ThemeVariable, 'file' | 'where' | 'name'>): string => `${v.file}\n${v.where}\n${v.name}`;
/** Two ways of writing one value, such as "0.3s" and ".3s", read as the same. */
const same = (a: string, b: string): boolean => {
  const flat = (s: string) => s.toLowerCase().replace(/\s+/g, '').replace(/(^|[^\d])0\./g, '$1.');
  return flat(a) === flat(b);
};

/** The value held for a dial, until its time is up. */
function stillHeld(held: Map<string, { value: string; until: number }>, id: string, time: number): string | undefined {
  const one = held.get(id);
  if (!one) return undefined;
  if (one.until > time) return one.value;
  held.delete(id);
  return undefined;
}

/** How long after typing or dragging stops a change is kept as unpublished work. */
const SAVE_AFTER = 350;
/** How long a value that left the unpublished work is still shown while the site's files are read again. */
const LEAVING = 8000;
/** How long a published value is shown on a page that has not caught up with it. */
const SETTLING = 6 * 60_000;
const FONT_PROBE = 'Handgloves & quartz 0123456789';

export class DesignSession {
  readonly preview = new ThemePreview();
  readonly motion = new PageMotion();
  /** 'reading' until the site's design values are known, 'failed' when they could not be read. */
  state: 'reading' | 'failed' | 'ready' = 'reading';
  /** Every design value the site has that a dial could be made for. */
  variables: ThemeVariable[] = [];
  /** The dials for the page in the frame. Empty until the page has been read. */
  dials: PageDial[] = [];
  /** True once the page in the frame has been read for its dials. */
  pageRead = false;
  tapped: Tapped | null = null;
  /** The page has motion that can be played again from its start. */
  canReplay = false;

  private doc: Document | null = null;
  private use: ThemeUse | null = null;
  private live: Dial[] = [];
  private byId = new Map<string, ThemeVariable>();
  private open = false;
  private showingBefore = false;
  /** Being dragged or typed, and not kept yet. */
  private pending = new Map<string, string>();
  /** Kept as unpublished work, as of the last look. */
  private kept = new Map<string, string>();
  private leaving = new Map<string, { value: string; until: number }>();
  private settling = new Map<string, { value: string; until: number }>();
  /** Dials put back to their published value a moment ago. Their leaving is not a publish. */
  private undone = new Map<string, number>();
  private seenDiscards = 0;
  private dirty = new Set<string>();
  private saving = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readTimer: ReturnType<typeof setTimeout> | undefined;
  private watch: ReturnType<typeof setInterval> | undefined;
  private loads = 0;
  private turn = 0;
  /** How many elements the page had when its dials were worked out. */
  private count = 0;
  private listeners = new Set<() => void>();
  private gone = false;

  constructor(private host: DesignHost = browserHost) {
    this.seenDiscards = host.discards();
  }

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  /** Be told when anything a screen would show has changed. */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private tell(): void {
    for (const fn of [...this.listeners]) fn();
  }

  destroy(): void {
    this.gone = true;
    clearTimeout(this.saveTimer);
    clearTimeout(this.readTimer);
    clearInterval(this.watch);
    this.listeners.clear();
    this.motion.attach(null);
    this.preview.clear();
    this.preview.attach(null);
  }

  /** Read the site's design values, again after every publish and every change to the site's files. */
  async load(): Promise<void> {
    const turn = ++this.loads;
    if (!this.variables.length && this.state !== 'reading') {
      this.state = 'reading';
      this.tell();
    }
    let list: ThemeList;
    try {
      list = await this.host.load();
    } catch {
      if (turn !== this.loads || this.gone) return;
      if (!this.variables.length) this.state = 'failed';
      this.tell();
      return;
    }
    if (turn !== this.loads || this.gone) return;
    // A value in a page's own style block is changed through that page, so it gets no dial here.
    this.variables = list.variables.filter((v) => isStylesheet(v.file));
    this.byId = new Map(this.variables.filter((v) => !v.shadowed).map((v) => [idOf(v), v]));
    this.state = 'ready';
    // What left the unpublished work a moment ago was published if the files now hold it.
    for (const [id, { value }] of this.leaving) if (this.byId.get(id)?.value === value) this.settling.set(id, { value, until: this.now() + SETTLING });
    this.leaving.clear();
    // Places in the files have moved, so everything on the page is laid out again from these.
    this.preview.clear();
    this.sync();
    this.readSoon(0);
    this.tell();
  }

  /** Give each page that arrives in the frame. */
  attach(doc: Document | null): void {
    this.doc = doc;
    this.use = null;
    this.live = [];
    this.dials = [];
    this.pageRead = false;
    this.tapped = null;
    this.preview.attach(doc);
    this.motion.attach(doc);
    this.sync();
    this.readSoon(450);
    this.tell();
  }

  /** The page changed under the same document, as on a site that changes pages without loading. */
  moved(): void {
    this.tapped = null;
    this.dials = [];
    this.pageRead = false;
    this.preview.attach(this.doc);
    this.readSoon(450);
    this.tell();
  }

  /** The page was read again for its words. When it has grown or shrunk a good deal since the dials were worked out, they are worked out again. */
  noticed(): void {
    const doc = this.doc;
    if (!this.open || !this.pageRead || !doc) return;
    const count = doc.getElementsByTagName('*').length;
    if (Math.abs(count - this.count) > Math.max(12, this.count * 0.08)) this.readSoon(700);
  }

  /** A color word such as "tomato" as hex, or null. */
  named = (word: string): string | null => this.host.named?.(word) ?? null;

  /** The dials are on screen, or put away. They are only worked out while they are. */
  setOpen(on: boolean): void {
    if (on === this.open) return;
    this.open = on;
    if (on) this.readSoon(0);
    else {
      this.tapped = null;
      this.before(false);
      void this.flush();
    }
    this.tell();
  }

  /* ---------- values ---------- */

  /** What a dial shows now: what is being tried, else what is kept, else what is published. */
  valueOf(v: ThemeVariable): string {
    const id = idOf(v);
    return this.pending.get(id) ?? this.kept.get(id) ?? this.leaving.get(id)?.value ?? v.value;
  }

  /** Whether a dial differs from what is published. */
  changed(v: ThemeVariable): boolean {
    const id = idOf(v);
    return (this.pending.get(id) ?? this.kept.get(id) ?? v.value) !== v.value;
  }

  /**
   * Lay the unpublished values over the page again. Call after every change to the unpublished
   * work, wherever it was made.
   */
  sync(): void {
    const now = new Map<string, string>();
    const drafts = this.host.drafts();
    if (Object.keys(drafts).length) {
      for (const [id, v] of this.byId) {
        const value = unpublishedValue(v, drafts);
        if (value !== undefined) now.set(id, value);
      }
    }
    const time = this.now();
    const thrown = this.host.discards() !== this.seenDiscards;
    this.seenDiscards = this.host.discards();
    for (const [id, value] of this.kept) {
      if (now.has(id) || this.pending.has(id) || thrown || (this.undone.get(id) ?? 0) > time - 3000) continue;
      // Gone without being thrown away or put back: it was published, or is about to turn out so.
      if (this.byId.get(id)?.value === value) this.settling.set(id, { value, until: time + SETTLING });
      else this.leaving.set(id, { value, until: time + LEAVING });
    }
    if (thrown) {
      this.leaving.clear();
      this.pending.clear();
      this.dirty.clear();
    }
    this.kept = now;
    this.show();
    this.watchSoon();
  }

  private show(): void {
    const time = this.now();
    for (const [id, v] of this.byId) {
      const shown = this.showingBefore
        ? undefined
        : this.pending.get(id) ?? this.kept.get(id) ?? stillHeld(this.leaving, id, time) ?? stillHeld(this.settling, id, time);
      if (shown === undefined || this.preview.set(v, shown) !== null) this.preview.reset(v);
    }
  }

  /**
   * Try a value on the page, and keep it as unpublished work once the dragging or typing stops.
   * Returns null when the page shows it, or a sentence for the person when the value cannot be used.
   */
  change(v: ThemeVariable, value: string, done = false): string | null {
    const typed = value.trim();
    const id = idOf(v);
    const problem = this.preview.set(v, typed);
    if (problem) return problem;
    this.pending.set(id, typed);
    this.dirty.add(id);
    // While it is dragged the page follows on every frame. A time or a kind of movement is the page's easing itself, so that stays on.
    this.preview.follow(!done && v.kind !== 'time' && v.kind !== 'easing');
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.flush(), done ? 0 : SAVE_AFTER);
    this.tell();
    return null;
  }

  /** Put a dial back to what is published. */
  reset(v: ThemeVariable): void {
    this.undone.set(idOf(v), this.now());
    this.change(v, v.value, true);
  }

  /** Keep everything that is still waiting, now. */
  async flush(): Promise<void> {
    clearTimeout(this.saveTimer);
    this.preview.follow(false);
    if (this.saving) return;
    this.saving = true;
    try {
      while (this.dirty.size) {
        const id = this.dirty.values().next().value as string;
        this.dirty.delete(id);
        const v = this.byId.get(id);
        const value = this.pending.get(id);
        if (!v || value === undefined) continue;
        const problem = value === v.value && !this.kept.has(id) && !unpublishedValue(v, this.host.drafts()) ? null : await this.host.save(v, value);
        if (this.gone) return;
        if (problem) {
          // Not kept, so the page goes back to what is kept.
          if (this.pending.get(id) === value) this.pending.delete(id);
          this.host.say(problem);
          continue;
        }
        // Dragged on while it was being kept: the newer value is kept on the next turn.
        if (this.pending.get(id) !== value) continue;
        if (value === v.value) this.undone.set(id, this.now());
        this.pending.delete(id);
        if (value === v.value) this.kept.delete(id);
        else this.kept.set(id, value);
      }
    } finally {
      this.saving = false;
    }
    if (this.gone) return;
    this.sync();
    this.tell();
  }

  /** Show the page as it is published, or with the changes again. */
  before(on: boolean): void {
    if (on === this.showingBefore) return;
    this.showingBefore = on;
    this.show();
    this.tell();
  }

  get showing(): 'before' | 'after' {
    return this.showingBefore ? 'before' : 'after';
  }

  /* ---------- a published value the page has not caught up with ---------- */

  private watchSoon(): void {
    const waiting = this.leaving.size + this.settling.size > 0;
    if (!waiting) {
      clearInterval(this.watch);
      this.watch = undefined;
    } else if (!this.watch && !this.gone) this.watch = setInterval(() => this.settle(), 1500);
  }

  /** Let go of each published value the page now shows by itself. */
  settle(): void {
    const doc = this.doc;
    const time = this.now();
    for (const [id, one] of this.leaving) if (one.until <= time) this.leaving.delete(id);
    for (const [id, one] of this.settling) {
      const v = this.byId.get(id);
      if (!v || one.until <= time || (doc && same(this.pageValue(doc, v) ?? '', one.value))) this.settling.delete(id);
    }
    this.show();
    this.watchSoon();
  }

  /** What the page itself has for a value, with nothing of ours over it. */
  private pageValue(doc: Document, v: ThemeVariable): string | null {
    const ours = doc.head?.querySelector<HTMLStyleElement>('style[data-sa-theme]') ?? null;
    try {
      if (ours) ours.disabled = true;
      const selector = /^@/.test(v.where) ? '' : v.where;
      let el: Element | null = null;
      try {
        el = selector ? doc.querySelector(selector) : null;
      } catch {
        el = null;
      }
      return doc.defaultView?.getComputedStyle(el ?? doc.documentElement).getPropertyValue(v.name).trim() ?? null;
    } catch {
      return null;
    } finally {
      if (ours) ours.disabled = false;
    }
  }

  /* ---------- the dials of the page in the frame ---------- */

  private readSoon(ms: number): void {
    clearTimeout(this.readTimer);
    if (!this.open || this.gone) return;
    this.readTimer = setTimeout(() => this.readPage(), ms);
  }

  /** Work out the dials for the page in the frame. Each one is seen to change the page before it is offered. */
  readPage(): void {
    const doc = this.doc;
    if (!this.open || this.state !== 'ready' || !doc?.body) return;
    // Not in the middle of a drag, and not while the page is showing something other than its changes.
    if (this.pending.size || this.showingBefore) return this.readSoon(600);
    let use: ThemeUse;
    let live: Dial[];
    try {
      use = themeUse(doc, this.variables.map((v) => v.name));
      live = confirmDials(doc, pageDials(doc, this.variables, use), use).filter((d) => !d.onState && !d.variable.alias);
    } catch {
      return;
    }
    this.use = use;
    this.live = live;
    const fonts = live.some((d) => d.variable.kind === 'font') ? this.pageFonts(doc) : { lists: [], faces: [] };
    const made: PageDial[] = [];
    const names = new Map<string, number>();
    for (const { variable } of live) {
      const tab = tabOf(variable);
      if (!tab) continue;
      let control: PageDial['control'];
      let choices: Choice[] | undefined;
      if (variable.kind === 'color') {
        if (!colorDial(variable.value, variable.parts, this.named)) continue;
        control = 'color';
      } else if (variable.kind === 'font') {
        choices = this.fontChoices(doc, variable, fonts);
        if (choices.length < 2) continue;
        control = 'choice';
      } else if (variable.kind === 'easing') {
        choices = movementChoices(variable.value);
        control = 'choice';
      } else {
        if (!rangeFor(variable)) continue;
        control = 'range';
      }
      // Two values that come to the same plain name are told apart by a number.
      let name = dialName(variable.name);
      const seen = names.get(tab + name) ?? 0;
      names.set(tab + name, seen + 1);
      if (seen) name = `${name} ${seen + 1}`;
      made.push({ id: idOf(variable), variable, tab, name, control, choices });
    }
    this.dials = made;
    this.pageRead = true;
    this.count = doc.getElementsByTagName('*').length;
    try {
      this.canReplay = (doc.getAnimations?.() ?? []).some((a) => replayable(a));
    } catch {
      this.canReplay = false;
    }
    if (this.tapped) this.tapped = { ...this.tapped, ids: this.tapped.ids.filter((id) => made.some((d) => d.id === id)) };
    this.tell();
  }

  /** The fonts this page already uses: whole lists as its styles write them, and the fonts it brings in files of its own. */
  private pageFonts(doc: Document): { lists: string[]; faces: string[] } {
    const lists: string[] = [];
    const add = (stack: string | undefined | null): void => {
      const s = (stack ?? '').trim();
      // A name that only exists in one build of the site cannot be written into its files.
      if (s && !builtFont(s) && !lists.includes(s) && themeValueProblem({ name: '--font', kind: 'font' }, s) === null) lists.push(s);
    };
    for (const v of this.variables) if (v.kind === 'font' && !v.shadowed && !v.alias) add(v.value);
    const view = doc.defaultView;
    for (const selector of ['body', 'h1', 'h2', 'h3', 'p', 'a', 'button', 'nav', 'blockquote', 'figcaption']) {
      try {
        const el = doc.querySelector(selector);
        if (el && view) add(view.getComputedStyle(el).fontFamily);
      } catch {
        /* the next one */
      }
    }
    const faces: string[] = [];
    try {
      for (const face of doc.fonts ?? []) {
        const family = face.family.replace(/^["']|["']$/g, '');
        if (face.status === 'loaded' && family && !builtFont(family) && /^[\w .-]+$/.test(family) && !faces.includes(family)) faces.push(family);
      }
    } catch {
      /* no fonts of its own */
    }
    return { lists, faces };
  }

  /** The fonts one dial can be turned to: the published one first, then every other that looks different on this page. */
  private fontChoices(doc: Document, v: ThemeVariable, fonts: { lists: string[]; faces: string[] }): Choice[] {
    const current = this.valueOf(v);
    // The published and the current one always stay a choice.
    const must = current !== v.value ? [v.value, current] : [v.value];
    // A font from the page's own files is written with the published list's last resort behind it.
    const last = fontFamilies(v.value).pop() ?? '';
    const resort = /^(?:serif|sans-serif|monospace|cursive|system-ui)$/i.test(last) ? last : 'sans-serif';
    const stacks = [...must, ...fonts.lists, ...fonts.faces.map((family) => `"${family}", ${resort}`)];
    const looks = this.looks(doc, stacks);
    const out: Choice[] = [];
    const seen = new Set<string>();
    stacks.forEach((value, i) => {
      const label = fontLabel(value);
      // Another is only offered when it looks different from every one before it.
      if (out.some((c) => c.value === value) || (i >= must.length && (seen.has(looks[i]) || out.some((c) => c.label === label)))) return;
      seen.add(looks[i]);
      out.push({ label, value });
    });
    return out;
  }

  /** What each list of fonts looks like on this page, as the room a line of text takes in it. */
  private looks(doc: Document, stacks: string[]): string[] {
    try {
      const probe = doc.createElement('span');
      probe.setAttribute('data-sa-ui', '');
      probe.setAttribute('aria-hidden', 'true');
      probe.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;white-space:nowrap;font-size:64px;font-weight:400;font-style:normal;letter-spacing:0';
      probe.textContent = FONT_PROBE;
      doc.body.appendChild(probe);
      try {
        return stacks.map((stack, i) => {
          probe.style.fontFamily = '';
          probe.style.fontFamily = stack;
          return probe.style.fontFamily ? `${probe.offsetWidth}x${probe.offsetHeight}` : `none${i}`;
        });
      } finally {
        probe.remove();
      }
    } catch {
      return stacks.map((_, i) => `unknown${i}`);
    }
  }

  /* ---------- tap to jump ---------- */

  /** Something on the page was tapped: find the dials that change it. */
  tap(el: Element): Tapped {
    const label = thingName(el.tagName, el.getAttribute('class') ?? '', el.getAttribute('role') ?? '', el.getAttribute('type') ?? '');
    let ids: string[] = [];
    const doc = this.doc;
    if (doc && this.use) {
      try {
        const names = dialsFor(doc, el, this.live, this.use).map((d) => idOf(d.variable));
        ids = names.filter((id) => this.dials.some((d) => d.id === id));
      } catch {
        ids = [];
      }
    }
    const first = this.dials.find((d) => d.id === ids[0]);
    this.tapped = { label, ids, tab: first?.tab ?? null, turn: ++this.turn };
    this.tell();
    return this.tapped;
  }

  /**
   * Bring something a dial changes into view, when nothing it changes is in view now. Returns true
   * when the page was moved, so a person who picks a dial always has something to watch.
   */
  reveal(v: ThemeVariable): boolean {
    const doc = this.doc;
    const dial = this.live.find((d) => idOf(d.variable) === idOf(v));
    const view = doc?.defaultView;
    if (!doc || !view || !dial || !this.use) return false;
    try {
      const drawn = shownAt(doc, dial, this.use)
        .map((el) => ({ el, box: el.getBoundingClientRect() }))
        .filter((x) => x.box.width > 0 && x.box.height > 0);
      if (!drawn.length || drawn.some((x) => x.box.bottom > 0 && x.box.top < view.innerHeight && x.box.right > 0 && x.box.left < view.innerWidth)) return false;
      const calm = view.matchMedia?.('(prefers-reduced-motion: reduce)').matches || this.motion.holding;
      drawn[0].el.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
      return true;
    } catch {
      return false;
    }
  }

  /** Forget what was tapped. */
  untap(): void {
    if (!this.tapped) return;
    this.tapped = null;
    this.tell();
  }

  /** Play the page's own motion again from its start, so a new time or kind of movement can be seen. */
  replay(): void {
    try {
      for (const a of this.doc?.getAnimations?.() ?? []) {
        if (!replayable(a)) continue;
        a.currentTime = 0;
        a.play();
      }
    } catch {
      /* nothing to play */
    }
  }
}

/** Motion written in the site's styles that runs once, which is the kind that can be played again. */
function replayable(a: Animation): boolean {
  try {
    const timing = a.effect?.getComputedTiming?.();
    const endless = timing?.iterations === Infinity;
    const scrolled = !!a.timeline && a.timeline !== (a.effect as KeyframeEffect | null)?.target?.ownerDocument?.timeline;
    return 'animationName' in a && !endless && !scrolled;
  } catch {
    return false;
  }
}
