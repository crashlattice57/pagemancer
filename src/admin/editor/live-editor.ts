/**
 * Click-to-edit for sites built from code (Next.js, Vite + React, Astro, Vue, Svelte ...).
 * The real page runs inside the frame. Every piece of text on it is matched to the exact spot
 * in the site's code it came from, and an edit is written back to that spot.
 */
import { matchPage } from '../../engine/live-match.ts';
import type { PagePosts } from '../../engine/posts.ts';
import type { PageText, SourceEntry } from '../../engine/live-types.ts';
import type { Around } from '../../engine/template-words.ts';
import { locate, perform, type PartStep, type Pin, type Pins } from './parts.ts';
import { stillPage, worthReading, type StillPage } from './motion.ts';
import { THINGS } from '../dials.ts';

export interface Piece {
  /** The text node or (for alt, placeholder, link address ...) the element that carries this text. */
  node: Text | Element;
  attr?: string;
  /** What the code says, before any unpublished change. */
  original: string;
  /** Index into the entries, or null when the text is not written in the site's files. */
  entry: number | null;
  candidates: number[];
  /** What this editor last put on the page in its place, exactly as written. */
  showing?: string;
  /** Spaces the page had around the text. */
  lead: string;
  trail: string;
  /** The page wraps this text in punctuation that is not part of the wording in the code. */
  wrapped?: boolean;
  /** 'title' and 'description' are the page's name and summary for Google, which are not on the page itself. */
  meta?: 'title' | 'description';
}

export interface Picked {
  piece: Piece | null;
  /** Position inside the frame. */
  rect: { top: number; left: number; width: number; height: number };
  kind: 'text' | 'image';
  image?: HTMLImageElement;
  /** The picture's address as the site gave it, before any replacement. */
  imageSrc?: string;
  /** The link around the picked thing, when it has one. */
  link?: HTMLAnchorElement;
}

export interface LiveHost {
  entries(): SourceEntry[];
  /** Unpublished text for an entry, if it has one. */
  editedText(entry: number): string | undefined;
  /** New wording for text that was published a moment ago and that the page has not caught up with. */
  alias(text: string): string | undefined;
  /** Code files that make the page being shown, to settle wording that appears in several files. */
  preferFiles(): string[];
  /** Static pages that cannot own the selected text on the current page. */
  excludeFiles?(): Set<string>;
  /** The post being shown, and the other posts whose identical words belong to their own pages. */
  posts?(): PagePosts;
  /** Where to load a picture from when its file has an unpublished replacement. */
  pictureFor(src: string): string | undefined;
  onPick(p: Picked | null): void;
  onLocation(url: string): void;
  onScan(): void;
  hasComponent?(id: string): boolean;
  openComponent?(id: string): void;
  onComponentReady?(): void;
  /** Parts copied, moved or removed and not published yet, oldest first. */
  steps?(): PartStep[];
  /** The entries as they were before those steps. */
  entriesBefore?(): SourceEntry[];
  /** Which entry this is, counted inside its own file. */
  place?(entry: number, before?: boolean): { file: string; ord: number } | null;
  entryFor?(file: string, ord: number): number | undefined;
  /** The address to load for a page that does not exist on the site yet. */
  frameFor?(url: string): string;
  /** What has to finish before a page is loaded, or null. It never fails. */
  before?(): Promise<void> | null;
  /** A page is in the frame and ready to be worked on. Called once for each page that loads. */
  onDocument?(doc: Document): void;
  /** While the design controls are open: the thing on the page that was tapped. */
  onTap?(el: Element): void;
}

const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'IFRAME', 'CODE', 'PRE', 'SVG', 'svg']);
const ATTRS = ['alt', 'placeholder', 'title', 'aria-label'];
const WRAP = /^([\s,.;:!?·•|/\\()[\]{}"'\u2018\u2019\u201c\u201d\u2013\u2014*#+-]*)([\s\S]*?)([\s,.;:!?·•|/\\()[\]{}"'\u2018\u2019\u201c\u201d\u2013\u2014*+-]*)$/;
const spaces = (t: string) => ({ lead: /^\s*/.exec(t)![0], trail: /\s*$/.exec(t)![0] });

// Vite can turn a public image into a data URL. Only pair it with a literal
// source on the very same tag as a unique description.
export function inlineImageSource(entries: SourceEntry[], alt: string): number | null {
  if (!alt.trim()) return null;
  const descriptions = entries.filter(e => e.attr === 'alt' && e.text === alt);
  if (descriptions.length !== 1) return null;
  const description = descriptions[0];
  if (description.imageStart === undefined) return null;
  const sources = entries.flatMap((e, i) =>
    e.file === description.file && e.imageStart === description.imageStart && e.attr === 'src' ? [i] : []);
  return sources.length === 1 && /^\/(?!\/)/.test(entries[sources[0]].text) ? sources[0] : null;
}

/**
 * An address on this site, as the editing frame may open it: it starts with exactly one "/".
 * Anything else ("javascript:", "data:", "//other.site", "/\\other.site") is not an address here.
 * Tabs and line breaks are refused too, because a browser drops them and "/<tab>/other.site" becomes another site.
 */
export function isSitePath(url: unknown): url is string {
  return typeof url === 'string' && /^\/(?![\\/])/.test(url) && !/[\u0000-\u001f]/.test(url);
}

/** The address to open for whatever was asked for: itself when it is on this site, the home page when it is not. */
export function sitePath(url: unknown): string {
  return isSitePath(url) ? url : '/';
}

/** The page a "#/live/..." link asks for. A link that does not name an address on this site opens the home page. */
export function pageFromHash(hash: string): string {
  try {
    return sitePath(decodeURIComponent(hash.replace(/^#?\/live\//, '')));
  } catch {
    return '/';
  }
}

export class LiveEditor {
  mode: 'edit' | 'browse' = 'edit';
  pieces: Piece[] = [];
  private byNode = new Map<Node, Piece[]>();
  private cleanup: (() => void)[] = [];
  private box: HTMLElement | null = null;
  private pickBox: HTMLElement | null = null;
  private timer = 0;
  private lastUrl = '';
  private scanTimer = 0;
  private own = false;
  private picked: Picked | null = null;
  private sources = new WeakMap<HTMLImageElement, string>();
  private chosen = new WeakMap<Node, number>();
  private swapped = new WeakSet<HTMLImageElement>();
  private editStyle: HTMLStyleElement | null = null;
  private settle = 0;
  private attached: Document | null = null;
  private opening = 0;
  /** Goes up with every page that is asked for, so one that had to wait never replaces a later one. */
  private turn = 0;
  private pins: Pins = new Map();
  private made: { clones: Element[]; hidden: Element[] } = { clones: [], hidden: [] };
  /** How many of the waiting steps are on the page now. */
  private done = 0;
  private settled = false;
  private tries = 0;
  private partBoxes: HTMLElement[] = [];
  /** The page's name and summary, when the code spells them out. */
  meta: { title: Piece | null; description: Piece | null } = { title: null, description: null };

  constructor(
    private frame: HTMLIFrameElement,
    private host: LiveHost,
  ) {
    const onLoad = () => this.attach();
    frame.addEventListener('load', onLoad);
    this.cleanup.push(() => frame.removeEventListener('load', onLoad));
    // The live screen stays mounted when a different editor link opens in this tab.
    const onHash = () => {
      const hash = window.location.hash;
      if (!hash.startsWith('#/live/')) return;
      let path: string;
      try {
        path = decodeURIComponent(hash.slice(7)) || '/';
      } catch {
        return;
      }
      if (!isSitePath(path) || path === this.lastUrl) return;
      this.pick(null);
      this.open(path);
    };
    window.addEventListener('hashchange', onHash);
    this.cleanup.push(() => window.removeEventListener('hashchange', onHash));
    // Sites that change pages without loading (most React sites) never fire "load" again.
    this.timer = window.setInterval(() => this.watchLocation(), 400);
  }

  open(url: string): void {
    const turn = ++this.turn;
    const wait = this.host.before?.();
    if (!wait) return this.load(url);
    void wait.then(() => {
      if (turn === this.turn) this.load(url);
    });
  }

  private load(url: string): void {
    const previous = this.doc;
    // The address can come straight from a link someone was sent, so it is checked here, where every way in ends.
    const to = sitePath(url);
    this.frame.src = sitePath(this.host.frameFor?.(to) ?? to);
    // Start on DOM readiness instead of waiting for analytics and all images.
    clearInterval(this.opening);
    const until = Date.now() + 15000;
    this.opening = window.setInterval(() => {
      if (Date.now() > until) clearInterval(this.opening);
      const doc = this.doc;
      if (doc && doc !== previous && doc.readyState !== 'loading' && doc.body && doc.URL !== 'about:blank') this.attach();
    }, 60);
  }

  destroy(): void {
    this.turn++;
    clearInterval(this.timer);
    clearInterval(this.opening);
    clearTimeout(this.scanTimer);
    this.detach();
    this.cleanup.forEach((f) => f());
    this.cleanup = [];
  }

  private get doc(): Document | null {
    try {
      return this.frame.contentDocument;
    } catch {
      return null;
    }
  }

  /** The page in the frame, for the design controls that try values on it. Null while nothing is loaded. */
  get page(): Document | null {
    const d = this.doc;
    return d && d === this.attached ? d : null;
  }

  /**
   * Say that the page's motion is being held still, or has been let go. While it is held, changes the
   * page makes to itself no longer set off a fresh reading unless they bring in something new.
   */
  setStill(on: boolean): void {
    if (on === !!this.still) return;
    this.still = on ? stillPage() : null;
    // Whatever was passed over while it was held is read now.
    if (!on) this.rescanSoon(0);
  }

  /**
   * Say that the design controls are open, or closed again. While they are open a tap on the page
   * is handed to the host as the thing that was tapped, and never starts a change to the words.
   */
  setDesign(on: boolean): void {
    if (on === this.design) return;
    this.design = on;
    this.marked = null;
    this.hovered = null;
    this.place(this.box, null);
    this.place(this.pickBox, null);
    if (on && this.picked) {
      this.picked = null;
      this.host.onPick(null);
    }
    this.setMode(this.mode);
  }

  /** Outline the thing the design controls are about, with its name, or nothing. */
  mark(el: Element | null, label = ''): void {
    if (!this.design) return;
    if (el) this.boxes();
    this.marked = el;
    this.pickBox?.setAttribute('data-sa-label', label);
    this.place(this.pickBox, el, 'design');
  }

  private design = false;
  private marked: Element | null = null;

  private watchLocation(): void {
    const w = this.frame.contentWindow;
    if (!w) return;
    let href = '';
    try {
      // An empty frame is at "about:blank", whose path reads "blank". That is not a page of the site.
      if (w.location.protocol === 'about:') return;
      href = w.location.pathname + w.location.search;
    } catch {
      return;
    }
    if (href && href !== this.lastUrl) {
      const first = !this.lastUrl;
      this.lastUrl = href;
      if (!first) this.forget();
      this.host.onLocation(href);
      if (!first) this.rescanSoon(250);
    }
  }

  private still: StillPage | null = null;
  private detachDoc: (() => void)[] = [];

  private detach(): void {
    this.detachDoc.forEach((f) => f());
    this.detachDoc = [];
    this.box = null;
    this.pickBox = null;
    this.partBoxes = [];
  }

  private attach(): void {
    const d = this.doc;
    if (d?.URL === 'about:blank') return;
    clearInterval(this.opening);
    if (d && d === this.attached) return;
    this.detach();
    this.attached = d;
    this.pins = new Map();
    this.made = { clones: [], hidden: [] };
    this.done = this.tries = 0;
    this.settled = false;
    if (!d || !d.body) return;
    const style = d.createElement('style');
    style.setAttribute('data-sa-ui', '');
    style.textContent = `
      [data-sa-box]{position:absolute;z-index:2147483646;pointer-events:none;border-radius:4px;box-sizing:border-box;display:none}
      [data-sa-box="hover"]{outline:1.5px dashed #3b82f6;outline-offset:3px;background:rgba(59,130,246,.06)}
      [data-sa-box="pick"]{outline:2px solid #2563eb;outline-offset:3px}
      [data-sa-box="part"]{outline:2px solid #7c3aed;outline-offset:6px;background:rgba(124,58,237,.05);border-radius:8px}
      [data-sa-box="none"]{outline:1.5px dashed #9ca3af;outline-offset:3px}
      [data-sa-box="design-hover"]{outline:1.5px dashed #e24d8b;outline-offset:3px;background:rgba(226,77,139,.05)}
      [data-sa-box="design"]{outline:2px solid #e24d8b;outline-offset:3px}
      [data-sa-box="design"][data-sa-label]:not([data-sa-label=""])::before{content:attr(data-sa-label);position:absolute;left:-5px;bottom:calc(100% + 5px);padding:3px 7px;border-radius:5px;background:#e24d8b;color:#fff;font:600 11px/1.3 system-ui,-apple-system,"Segoe UI",sans-serif;letter-spacing:0;white-space:nowrap}
      astro-dev-toolbar,nextjs-portal,vite-plugin-checker-error-overlay{display:none!important}
    `;
    d.head.appendChild(style);
    // Only this editor's own elements are ever marked. The site's elements are left exactly as the site made them,
    // so a page that is still starting up (React, Vue and the rest) finds what it expects.
    const edit = d.createElement('style');
    edit.setAttribute('data-sa-ui', '');
    edit.textContent = '*{cursor:default!important}';
    d.head.appendChild(edit);
    this.editStyle = edit;
    const on = (type: string, fn: (e: any) => void, target: EventTarget = d) => {
      target.addEventListener(type, fn, true);
      this.detachDoc.push(() => target.removeEventListener(type, fn, true));
    };
    on('pagemancer:ready', () => this.host.onComponentReady?.());
    // Remote pointers often deliver several updates per frame. Measure just the last one.
    let hoverFrame = 0;
    let pointer: MouseEvent | null = null;
    const stopHover = () => {
      cancelAnimationFrame(hoverFrame);
      hoverFrame = 0;
      pointer = null;
      this.hovered = null;
      this.place(this.box, null);
    };
    on('mousemove', (e: MouseEvent) => {
      pointer = e;
      if (!hoverFrame) hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        if (pointer) this.onMove(pointer);
      });
    });
    on('mouseleave', stopHover);
    this.detachDoc.push(stopHover);
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'auxclick', 'dblclick']) on(t, (e: Event) => this.onPointer(e));
    on('scroll', () => this.refreshBoxes(), this.frame.contentWindow!);
    on('resize', () => this.refreshBoxes(), this.frame.contentWindow!);
    const mo = new MutationObserver((records) => {
      if (this.own) return;
      if (!this.still) return this.rescanSoon(350);
      // A page held still is only read again for content that is new to it, not for a marquee or letters being shuffled.
      const wait = worthReading(records, this.still);
      if (wait !== null) this.rescanSoon(wait);
    });
    mo.observe(d.body, { childList: true, subtree: true, characterData: true });
    this.detachDoc.push(() => mo.disconnect());
    this.detachDoc.push(() => {
      style.remove();
      edit.remove();
      this.editStyle = null;
      this.box?.remove();
      this.pickBox?.remove();
    });
    this.setMode(this.mode);
    if (this.still) this.still = stillPage();
    this.host.onDocument?.(d);
    this.lastUrl = '';
    this.watchLocation();
    // Give the page a moment to finish starting up before reading it, then read it once more when it has settled.
    this.rescanSoon(0);
    this.detachDoc.push(() => clearTimeout(this.settle));
    this.settle = window.setTimeout(() => {
      this.settled = true;
      this.scan();
    }, 1300);
  }

  private boxes(): void {
    const d = this.doc;
    if (!d || !d.body || (this.box && this.box.isConnected)) return;
    const mk = (kind: string) => {
      const el = d.createElement('div');
      el.setAttribute('data-sa-box', kind);
      el.setAttribute('data-sa-ui', '');
      d.body.appendChild(el);
      return el;
    };
    this.box?.remove();
    this.pickBox?.remove();
    this.box = mk('hover');
    this.pickBox = mk('pick');
  }

  setMode(mode: 'edit' | 'browse'): void {
    this.mode = mode;
    const d = this.doc;
    if (!d) return;
    if (this.editStyle) {
      this.editStyle.media = mode === 'edit' || this.design ? 'all' : 'not all';
      // A different pointer for a different kind of tap.
      const cursor = this.design ? '*{cursor:crosshair!important}' : '*{cursor:default!important}';
      if (this.editStyle.textContent !== cursor) this.editStyle.textContent = cursor;
    }
    if (mode !== 'edit') {
      this.place(this.box, null);
      this.pick(null);
    }
  }

  rescanSoon(ms = 300): void {
    clearTimeout(this.scanTimer);
    this.scanTimer = window.setTimeout(() => this.scan(), ms);
  }

  /** Take every shown step off the page again and forget which piece stands for which entry. */
  private forget(): void {
    for (const el of this.made.clones) el.remove();
    for (const el of this.made.hidden) {
      el.removeAttribute('data-sa-gone');
      (el as HTMLElement).style.removeProperty('display');
    }
    this.made = { clones: [], hidden: [] };
    this.pins = new Map();
    this.done = 0;
  }

  /** Positions in the code were read again. Only pieces changed by a waiting step keep their place. */
  unpin(): void {
    if (!this.host.steps?.().length) this.pins = new Map();
  }

  /** Note the entry behind every matched piece, so it can be followed while parts move. */
  private pinAll(before = false): void {
    for (const p of this.pieces) {
      if (p.entry === null || !p.node.isConnected) continue;
      const at = this.host.place?.(p.entry, before);
      if (!at) continue;
      const list = this.pins.get(p.node) ?? new Map<string, Pin>();
      if (!list.has(p.attr || '')) list.set(p.attr || '', { ...at, text: p.original, lead: p.lead, trail: p.trail, wrapped: p.wrapped });
      this.pins.set(p.node, list);
    }
  }

  /** Put one step on the page. False when this page does not show that part. */
  step(step: PartStep): boolean {
    const d = this.doc;
    if (!d?.body) return false;
    if (!this.host.steps?.().length) {
      // Earlier steps were published or cancelled out, so what the page shows now is the starting point.
      this.done = 0;
      this.made = { clones: [], hidden: [] };
    }
    this.pinAll();
    this.own = true;
    const shown = perform(this.pins, step, d.body, this.made);
    this.done++;
    setTimeout(() => (this.own = false), 0);
    return shown;
  }

  /** The elements a part made on this page. */
  partRoots(file: string, block: PartStep['block']): Element[] {
    const d = this.doc;
    if (!d?.body) return [];
    this.pinAll();
    return locate(this.pins, { file, block }, d.body).flatMap((r) => r.roots);
  }

  /** Outline a part, or nothing. */
  outline(roots: Element[]): void {
    const d = this.doc;
    if (!d?.body) return;
    this.partBoxes.forEach((b) => b.remove());
    this.own = true;
    this.partBoxes = roots.slice(0, 40).map((el) => {
      const box = d.createElement('div');
      box.setAttribute('data-sa-box', 'part');
      box.setAttribute('data-sa-ui', '');
      d.body.appendChild(box);
      this.place(box, el);
      return box;
    });
    setTimeout(() => (this.own = false), 0);
  }

  /** A piece further out on the page, used to find the section around something that came from a list. */
  outer(from: Element, skip: Element[]): { entry: number; el: Element }[] {
    const out: { entry: number; el: Element }[] = [];
    const seen = new Set<string>();
    for (let el = from.parentElement; el && el !== this.doc?.body; el = el.parentElement) {
      const hit = this.pieces.find((p) => {
        if (p.entry === null || p.meta || p.attr || !el!.contains(p.node) || skip.some((s) => s.contains(p.node))) return false;
        const at = this.host.place?.(p.entry);
        return !!at && /\.(?:[cm]?[jt]sx?|astro|vue|svelte)$/i.test(at.file) && !seen.has(at.file + at.ord) && !!seen.add(at.file + at.ord);
      });
      if (hit) out.push({ entry: hit.entry!, el });
      if (out.length === 3) break;
    }
    return out;
  }

  /** Read every piece of text on the page and find where each one lives in the code. */
  scan(): void {
    const d = this.doc;
    if (!d || !d.body || this.attached !== d) return;
    const steps = this.host.steps?.() ?? [];
    if (steps.length) {
      // The site's own start-up would undo changes made before it has finished.
      if (!this.settled) return;
      const lost = this.made.clones.some((el) => !el.isConnected) || this.made.hidden.some((el) => !el.isConnected);
      if ((lost || this.done > steps.length) && this.tries < 5) {
        this.tries++;
        this.forget();
      }
      if (this.done < steps.length) {
        if (!this.done) {
          this.read(this.host.entriesBefore?.() ?? [], true);
          this.pinAll(true);
        }
        for (const s of steps.slice(this.done)) {
          this.own = true;
          perform(this.pins, s, d.body, this.made);
          this.done++;
        }
      }
    }
    this.read(this.host.entries());
    this.host.onScan();
  }

  private read(entries: SourceEntry[], before = false): void {
    const d = this.doc!;
    const found: { node: Text | Element; attr?: string; shown: string; meta?: 'title' | 'description' }[] = [];
    const title = d.querySelector('head > title');
    if (title && title.firstChild && title.firstChild.nodeType === 3 && title.textContent!.trim()) found.push({ node: title.firstChild as Text, shown: title.textContent!, meta: 'title' });
    const desc = d.querySelector('head > meta[name="description"]');
    if (desc && (desc.getAttribute('content') || '').trim()) found.push({ node: desc, attr: 'content', shown: desc.getAttribute('content')!, meta: 'description' });
    const walk = (el: Element) => {
      const id = el.getAttribute('data-pagemancer-component');
      if (id && this.host.hasComponent?.(id) && el.tagName !== 'IMG') {
        // Keep image replacement available inside site-managed components.
        for (const image of el.querySelectorAll('img')) walk(image);
        return;
      }
      if (SKIP.has(el.tagName) || el.hasAttribute('data-sa-ui') || el.hasAttribute('data-sa-gone')) return;
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (v && v.trim()) found.push({ node: el, attr: a, shown: v });
      }
      if (el.tagName === 'A' && el.getAttribute('href')) found.push({ node: el, attr: 'href', shown: el.getAttribute('href')! });
      if (el.tagName === 'IMG') {
        const img = el as HTMLImageElement;
        const src = img.getAttribute('src') || '';
        // Remember the address the site gave the picture before any replacement was shown in its place.
        if (!this.sources.has(img) || !this.swapped.has(img)) this.sources.set(img, img.currentSrc || src);
        if (src) found.push({ node: el, attr: 'src', shown: src });
      }
      for (const c of Array.from(el.childNodes)) {
        if (c.nodeType === 3) {
          if ((c as Text).data.trim()) found.push({ node: c as Text, shown: (c as Text).data });
        } else if (c.nodeType === 1) walk(c as Element);
      }
    };
    walk(d.body);

    // Text this editor changed on the page is matched by what the code says, not by what is showing.
    const known = this.byNode;
    const olds = found.map((f) => (known.get(f.node) || []).find((p) => p.attr === f.attr && p.showing !== undefined && p.showing === f.shown));
    const texts: PageText[] = found.map((f, i) => {
      const text = olds[i] ? olds[i]!.original : f.shown;
      if (f.meta === 'description') return { text, kind: 'attr', attr: 'description' };
      return f.attr ? { text, kind: 'attr', attr: f.attr } : { text, kind: 'text' };
    });
    const opts = { preferFiles: this.host.preferFiles(), excludeFiles: this.host.excludeFiles?.(), posts: this.host.posts?.() };
    let res = matchPage(texts, entries, opts);
    const aliased = new Set<number>();
    // Pieces followed through a part change say which entry they are. Their words do not have to match.
    const pinned = new Map<number, Pin>();
    if (!before) found.forEach((f, i) => {
      const pin = this.pins.get(f.node)?.get(f.attr || '');
      const entry = pin && this.host.entryFor?.(pin.file, pin.ord);
      if (!pin || entry === undefined) return;
      pinned.set(i, pin);
      res[i] = { entry, candidates: [] };
      texts[i] = { ...texts[i], text: entries[entry].text };
    });
    res.forEach((r, i) => {
      if (r.entry !== null || r.candidates.length || olds[i] || before) return;
      const to = this.host.alias(texts[i].text);
      if (to === undefined) return;
      texts[i] = { ...texts[i], text: to };
      aliased.add(i);
    });
    if (aliased.size) {
      const again = matchPage(texts, entries, opts);
      res = again.map((r, i) => (pinned.has(i) ? res[i] : r));
    }
    // Words the page wraps in punctuation (a comma and a space before a company name, a quote in quote marks) are matched without it.
    const wraps = new Map<number, { lead: string; trail: string }>();
    res.forEach((r, i) => {
      if (r.entry !== null || r.candidates.length || olds[i] || found[i].attr || found[i].meta) return;
      const m = WRAP.exec(texts[i].text);
      if (!m || !m[2] || m[2].length < 4 || (!m[1].trim() && !m[3].trim())) return;
      texts[i] = { ...texts[i], text: m[2] };
      wraps.set(i, { lead: m[1], trail: m[3] });
    });
    if (wraps.size) {
      const again = matchPage(texts, entries, opts);
      for (const i of wraps.keys()) {
        if (again[i].entry !== null || again[i].candidates.length) res[i] = again[i];
        else {
          texts[i] = { ...texts[i], text: found[i].shown };
          wraps.delete(i);
        }
      }
    }

    found.forEach((f, i) => {
      if (f.attr !== 'src' || res[i].entry !== null || !/^data:image\//i.test(texts[i].text)) return;
      const img = f.node as HTMLImageElement;
      const alt = known.get(img)?.find(p => p.attr === 'alt' && p.showing === img.alt)?.original ?? img.alt;
      const entry = inlineImageSource(entries, alt);
      if (entry !== null && !opts.excludeFiles?.has(entries[entry].file)) res[i] = { entry, candidates: [] };
    });

    this.byNode = new Map();
    this.meta = { title: null, description: null };
    this.own = true;
    this.pieces = found.map((f, i) => {
      const old = olds[i];
      const pin = pinned.get(i);
      const sp = pin ? pin : old ? { lead: old.lead, trail: old.trail } : wraps.get(i) || spaces(f.shown);
      let { entry, candidates } = res[i];
      const picked = f.attr ? undefined : this.chosen.get(f.node);
      if (entry === null && picked !== undefined && candidates.includes(picked)) {
        entry = picked;
        candidates = [];
      }
      const piece: Piece = { node: f.node, attr: f.attr, original: texts[i].text, entry, candidates, showing: old?.showing, lead: sp.lead, trail: sp.trail, wrapped: pin ? pin.wrapped : old ? old.wrapped : wraps.has(i), meta: f.meta };
      this.byNode.set(f.node, [...(this.byNode.get(f.node) || []), piece]);
      if (f.meta) this.meta[f.meta] = piece;
      const edited = piece.entry !== null ? this.host.editedText(piece.entry) : undefined;
      if (before) return piece;
      if (edited !== undefined) this.write(piece, edited);
      else if (pin) {
        // A fresh copy can say something new ("Zion copy"), and an earlier edit is now what the file says.
        if (pin.text !== piece.original || old) this.write(piece, piece.original);
        pin.text = piece.original;
      }
      else if (old || aliased.has(i)) {
        // The change was published or taken back: show what the code says now.
        this.write(piece, piece.original);
        if (!aliased.has(i)) piece.showing = undefined;
      }
      return piece;
    });
    if (!before) for (const img of Array.from(d.images)) {
      const to = this.host.pictureFor(this.sources.get(img) || img.currentSrc || img.src);
      if (to && img.getAttribute('src') !== to) {
        this.swapped.add(img);
        img.removeAttribute('srcset');
        img.setAttribute('src', to);
      }
    }
    setTimeout(() => (this.own = false), 0);
    if (!before) this.refreshBoxes();
  }

  private write(p: Piece, text: string): void {
    let value = text;
    if (p.attr === 'src') {
      const img = p.node as HTMLImageElement;
      value = this.host.pictureFor(text) || text;
      if (img.getAttribute('src') !== value) {
        this.swapped.add(img);
        img.removeAttribute('srcset');
        img.setAttribute('src', value);
      }
    } else if (p.attr) {
      if ((p.node as Element).getAttribute(p.attr) !== value) (p.node as Element).setAttribute(p.attr, value);
    } else {
      value = p.wrapped ? p.lead + text.trim() + p.trail : (p.lead && !/^\s/.test(text) ? ' ' : '') + text + (p.trail && !/\s$/.test(text) ? ' ' : '');
      if ((p.node as Text).data !== value) (p.node as Text).data = value;
    }
    p.showing = value;
  }

  /** Put text on the page without saving it (while typing). Every spot that shows the same piece of code follows. */
  show(entry: number, text: string): void {
    this.own = true;
    for (const p of this.pieces) if (p.entry === entry) this.write(p, text);
    setTimeout(() => (this.own = false), 0);
    this.refreshBoxes();
  }

  private pieceAt(e: MouseEvent): { piece: Piece | null; image?: HTMLImageElement; el: Element } | null {
    const d = this.doc!;
    const el = d.elementFromPoint(e.clientX, e.clientY);
    if (!el || el.hasAttribute('data-sa-ui')) return null;
    if (el.tagName === 'IMG') {
      const alt = (this.byNode.get(el) || []).find((p) => p.attr === 'alt') || null;
      return { piece: alt, image: el as HTMLImageElement, el };
    }
    // The exact text under the pointer.
    let node: Node | null = null;
    const anyDoc = d as any;
    if (anyDoc.caretPositionFromPoint) node = anyDoc.caretPositionFromPoint(e.clientX, e.clientY)?.offsetNode || null;
    else if (anyDoc.caretRangeFromPoint) node = anyDoc.caretRangeFromPoint(e.clientX, e.clientY)?.startContainer || null;
    if (node && node.nodeType === 3) {
      const p = (this.byNode.get(node) || []).find((x) => !x.meta);
      if (p && this.near(node as Text, e)) return { piece: p, el };
    }
    // Otherwise the first text directly inside the element (buttons, short labels).
    for (const c of Array.from(el.childNodes)) {
      const p = c.nodeType === 3 ? (this.byNode.get(c) || []).find((x) => !x.meta) : undefined;
      if (p) return { piece: p, el };
    }
    const ph = (this.byNode.get(el) || []).find((p) => p.attr === 'placeholder');
    if (ph) return { piece: ph, el };
    return null;
  }

  private near(node: Text, e: MouseEvent): boolean {
    const r = this.rectOf(node);
    if (!r) return false;
    const w = this.frame.contentWindow!;
    const x = e.clientX + w.scrollX;
    const y = e.clientY + w.scrollY;
    return x >= r.left - 8 && x <= r.left + r.width + 8 && y >= r.top - 6 && y <= r.top + r.height + 6;
  }

  /** Position in the page (not the window), so boxes stay put while scrolling. */
  private rectOf(node: Node): { top: number; left: number; width: number; height: number } | null {
    const d = this.doc;
    const w = this.frame.contentWindow;
    if (!d || !w || !node.isConnected) return null;
    let r: DOMRect;
    if (node.nodeType === 3) {
      const range = d.createRange();
      range.selectNodeContents(node);
      r = range.getBoundingClientRect();
    } else r = (node as Element).getBoundingClientRect();
    if (!r.width && !r.height) return null;
    return { top: r.top + w.scrollY, left: r.left + w.scrollX, width: r.width, height: r.height };
  }

  private place(box: HTMLElement | null, node: Node | null, kind?: string): void {
    if (!box) return;
    const r = node ? this.rectOf(node) : null;
    if (!r) {
      box.style.display = 'none';
      return;
    }
    if (kind) box.setAttribute('data-sa-box', kind);
    box.style.display = 'block';
    box.style.top = `${r.top}px`;
    box.style.left = `${r.left}px`;
    box.style.width = `${r.width}px`;
    box.style.height = `${r.height}px`;
  }

  private hovered: Node | null = null;

  private onMove(e: MouseEvent): void {
    if (this.design) {
      const t = e.target as Element | null;
      const thing = t?.closest && !t.closest('[data-sa-ui]') ? t.closest(THINGS) ?? t : null;
      if (thing === this.hovered && (!thing || this.box?.style.display === 'block')) return;
      this.boxes();
      this.hovered = thing;
      this.place(this.box, thing === this.marked ? null : thing, 'design-hover');
      return;
    }
    if (this.mode !== 'edit') return;
    this.boxes();
    const group = (e.target as Element | null)?.closest?.<HTMLElement>('[data-pagemancer-component]');
    if (group && (e.target as Element)?.tagName !== 'IMG' && this.host.hasComponent?.(group.dataset.pagemancerComponent!)) {
      // Moving inside the same component changes nothing on screen.
      if (this.hovered === group && this.box?.style.display === 'block') return;
      this.hovered = group;
      this.place(this.box, group, 'hover');
      return;
    }
    const hit = this.pieceAt(e);
    const node = hit ? hit.image || (hit.piece ? (hit.piece.attr ? hit.el : hit.piece.node) : null) : null;
    const can = !!hit && (!!hit.image || (hit.piece !== null && (hit.piece.entry !== null || hit.piece.candidates.length > 0)));
    const kind = can ? 'hover' : 'none';
    if (node === this.hovered && (!node || (this.box?.style.display === 'block' && this.box.getAttribute('data-sa-box') === kind))) return;
    this.hovered = node;
    this.place(this.box, node, kind);
  }

  private onPointer(e: Event): void {
    if (this.design) {
      const at = e.target as Element | null;
      if (!at?.closest || at.closest('[data-sa-ui]')) return;
      // Nothing on the page reacts, and no words are picked: the tap is about how the thing looks.
      e.preventDefault();
      e.stopPropagation();
      if (e.type !== 'click') return;
      this.place(this.box, null);
      this.host.onTap?.(at.closest(THINGS) ?? at);
      return;
    }
    if (this.mode !== 'edit') return;
    const t = e.target as Element | null;
    if (t && t.closest && t.closest('[data-sa-ui]')) return;
    // In edit mode nothing on the page reacts: no links followed, no menus, no forms sent.
    e.preventDefault();
    e.stopPropagation();
    if (e.type !== 'click') return;
    const id = t?.closest?.('[data-pagemancer-component]')?.getAttribute('data-pagemancer-component');
    if (id && t?.tagName !== 'IMG' && this.host.hasComponent?.(id)) {
      this.pick(null);
      this.host.openComponent?.(id);
      return;
    }
    const hit = this.pieceAt(e as MouseEvent);
    if (!hit || (!hit.piece && !hit.image)) {
      this.pick(null);
      return;
    }
    const node = hit.image || (hit.piece!.attr ? hit.el : hit.piece!.node);
    const rect = this.rectOf(node);
    if (!rect) return;
    this.pick({ piece: hit.piece, rect, kind: hit.image ? 'image' : 'text', image: hit.image, imageSrc: hit.image ? this.sources.get(hit.image) || hit.image.currentSrc || hit.image.src : undefined, link: (hit.el.closest('a[href]') as HTMLAnchorElement) || undefined });
  }

  pick(p: Picked | null): void {
    if (p) this.boxes();
    this.picked = p;
    if (this.design && !p) return this.host.onPick(p);
    this.place(this.pickBox, p ? p.image || (p.piece ? (p.piece.attr ? (p.piece.node as Element) : p.piece.node) : null) : null, 'pick');
    this.host.onPick(p);
  }

  /** What is picked now. */
  current(): Picked | null {
    return this.picked;
  }

  private refreshBoxes(): void {
    if (this.hovered) this.place(this.box, this.hovered);
    const p = this.picked;
    if (p) this.place(this.pickBox, p.image || (p.piece ? p.piece.node : null));
    else if (this.marked) this.place(this.pickBox, this.marked);
  }

  /** Where a picked thing is on screen, relative to the frame's top left corner. */
  screenRect(p: Picked): { top: number; left: number; width: number; height: number } {
    const w = this.frame.contentWindow!;
    const node = p.image || (p.piece ? p.piece.node : null);
    const r = (node && this.rectOf(node)) || p.rect;
    return { top: r.top - w.scrollY, left: r.left - w.scrollX, width: r.width, height: r.height };
  }

  /** Follow a link while staying in edit mode. */
  go(url: string): void {
    const w = this.frame.contentWindow;
    let same = false;
    try {
      same = new URL(url, location.href).origin === location.origin;
    } catch {
      /* not an address */
    }
    if (w && same) w.location.href = url;
  }

  reload(): void {
    const w = this.frame.contentWindow;
    if (w) w.location.reload();
  }

  /** The elements around a piece, nearest first, to tell which template wrote it. */
  around(p: Piece): Around[] {
    const out: Around[] = [];
    for (let el = p.attr ? (p.node as Element) : p.node.parentElement; el && el !== this.doc?.body && out.length < 12; el = el.parentElement) {
      const has = (name: string) => el!.getAttribute(name) ?? undefined;
      out.push({ tag: el.tagName.toLowerCase(), class: has('class'), id: has('id'), href: has('href') });
    }
    return out;
  }

  /** The piece for one attribute of an element (a picture's description or address, a link's address). */
  attrPiece(el: Element, attr: string): Piece | null {
    return (this.byNode.get(el) || []).find((p) => p.attr === attr) || null;
  }

  /** How much of the page's wording can be changed here. */
  stats(): { total: number; editable: number } {
    const text = this.pieces.filter((p) => !p.attr && !p.meta);
    return { total: text.length, editable: text.filter((p) => p.entry !== null || p.candidates.length > 0).length };
  }

  /** The wording on this page that cannot be changed here. */
  fixed(): string[] {
    return this.pieces.filter((p) => !p.attr && !p.meta && p.entry === null && !p.candidates.length).map((p) => p.original.trim());
  }

  /** Settle a piece of wording that appears in several places in the code. */
  choose(p: Piece, entry: number): void {
    p.entry = entry;
    p.candidates = [];
    this.chosen.set(p.node, entry);
  }
}
