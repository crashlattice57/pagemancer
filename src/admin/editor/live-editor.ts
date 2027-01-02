/**
 * Click-to-edit for sites built from code (Next.js, Vite + React, Astro, Vue, Svelte ...).
 * The real page runs inside the frame. Every piece of text on it is matched to the exact spot
 * in the site's code it came from, and an edit is written back to that spot.
 */
import { matchPage } from '../../engine/live-match.ts';
import { findPlaces, matchWords, placesOf, spread, type Place, type PlacedText, type Segment } from '../../engine/page-match.ts';
import { normalize } from '../../engine/live-normalize.ts';
import { readPage, type PagePiece } from '../../engine/page-read.ts';
import { numberLike } from '../../engine/plain-number.ts';
import type { PagePosts } from '../../engine/posts.ts';
import type { SourceEntry } from '../../engine/live-types.ts';
import type { Around } from '../../engine/template-words.ts';
import { locate, perform, type PartStep, type Pin, type Pins } from './parts.ts';
import { TAPPABLE, clickAfterTap, noHover } from './taps.ts';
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
  /** A number, the way the page first wrote it. */
  number?: string;
  /** One sentence in the code that the page shows in several pieces, because some of it is a link or bold: every piece, and what it said. */
  joined?: { nodes: Text[]; shown: string[]; depth: number[]; showing?: string[] };
  /** It is in the files, and this person may not change it. */
  ownerOnly?: boolean;
  /** Something is filled in beside the words: the whole text in order, as what is filled in and as entries. */
  filled?: Segment[];
  /** Where those entries, or the number, are in the files, to find them again when the files are read again. */
  places?: Place[];
  /** The same, from before the piece was followed through a change of parts. */
  held?: Pick<Piece, 'filled' | 'places'>;
  /** 'title' and 'description' are the page's name and summary for Google, which are not on the page itself. */
  meta?: 'title' | 'description';
}

export interface Picked {
  piece: Piece | null;
  /** Position inside the frame. */
  rect: { top: number; left: number; width: number; height: number };
  /** 'other' is a thing the editor does not look inside: a page from elsewhere, a drawing, a code sample. */
  kind: 'text' | 'image' | 'other';
  image?: HTMLImageElement;
  other?: { el: Element; what: 'embed' | 'page' | 'drawing' | 'code'; from?: string };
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
  /** Everything published in the last half hour, oldest first: what it said and what it says now. */
  renamed?(): { from: string; to: string }[];
  /** Code files that make the page being shown, to settle wording that appears in several files. */
  preferFiles(): string[];
  /** Static pages that cannot own the selected text on the current page. */
  excludeFiles?(): Set<string>;
  /** The person can change wording and nothing that only an owner may. */
  wordsOnly?(): boolean;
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

/** Keeps an emptied piece of a sentence on the page, where the next reading can find it again. */
const EMPTY = '\u200b';
/** A page shown inside this one would keep every click for itself, and nothing would happen here. */
const EDITING = '*{cursor:default!important}iframe{pointer-events:none!important}';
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
    edit.textContent = EDITING + TAPPABLE;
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
      if (noHover(d.defaultView)) return;
      pointer = e;
      if (!hoverFrame) hoverFrame = requestAnimationFrame(() => {
        hoverFrame = 0;
        if (pointer) this.onMove(pointer);
      });
    });
    on('mouseleave', stopHover);
    this.detachDoc.push(stopHover);
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'auxclick', 'dblclick']) on(t, (e: Event) => this.onPointer(e));
    this.detachDoc.push(clickAfterTap(d, () => this.mode === 'edit' || this.design));
    // At the end of a page, the line over it steps aside. Nothing could be scrolled out from under it there.
    const end = () => {
      const w = this.frame.contentWindow;
      const tall = d.scrollingElement?.scrollHeight ?? 0;
      if (w) this.frame.parentElement?.toggleAttribute('data-end', tall > w.innerHeight + 120 && w.scrollY + w.innerHeight > tall - 60);
    };
    end();
    on('scroll', () => { this.refreshBoxes(); end(); }, this.frame.contentWindow!);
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
      const cursor = (this.design ? '*{cursor:crosshair!important}' : EDITING) + TAPPABLE;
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
      const beside = p.filled ? this.beside(p, p.entry) : p;
      const pin: Pin = { ...at, text: p.original, lead: beside.lead, trail: beside.trail, wrapped: p.filled ? true : p.wrapped, number: p.number, loose: !!p.filled || p.number !== undefined };
      if (!list.has(p.attr || '')) list.set(p.attr || '', p.joined ? { ...pin, join: { at: 0, shown: p.joined.shown } } : pin);
      this.pins.set(p.node, list);
      p.joined?.nodes.forEach((node, i) => {
        if (i && !this.pins.has(node)) this.pins.set(node, new Map([['', { ...pin, join: { at: i, shown: p.joined!.shown } }]]));
      });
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
    for (const img of Array.from(d.images)) {
      // Remember the address the site gave the picture before any replacement was shown in its place.
      if (!this.sources.has(img) || !this.swapped.has(img)) this.sources.set(img, img.currentSrc || img.getAttribute('src') || '');
    }
    const found = readPage(d, (el) => {
      const id = el.getAttribute('data-pagemancer-component');
      return !!id && !!this.host.hasComponent?.(id) && el.tagName !== 'IMG';
    }) as (PagePiece & { node: Text | Element })[];
    const index = new Map(found.flatMap((f, i) => (f.attr ? [] : [[f.node as Node, i] as const])));

    // Text this editor changed on the page is matched by what the code says, not by what is showing.
    const known = this.byNode;
    const olds = found.map((f) => (known.get(f.node) || []).find((p) => p.attr === f.attr && !p.joined && p.showing !== undefined && p.showing === f.shown));
    // Sentences in several pieces, kept together from the last reading or through a change of parts.
    const groups = new Map<number, { at: number[]; shown: string[]; old?: Piece; pin?: Pin }>();
    const later = new Set<number>();
    const keep = (at: number[], shown: string[], from: { old?: Piece; pin?: Pin }) => {
      groups.set(at[0], { at, shown, ...from });
      at.slice(1).forEach((i) => later.add(i));
    };
    // Pieces followed through a part change say which entry they are. Their words do not have to match.
    const pinned = new Map<number, Pin>();
    if (!before) found.forEach((f, i) => {
      const pin = this.pins.get(f.node)?.get(f.attr || '');
      if (!pin || later.has(i) || (pin.loose && !this.host.steps?.().length) || this.host.entryFor?.(pin.file, pin.ord) === undefined) return;
      if (pin.join) {
        if (pin.join.at) return;
        const at = [i];
        for (let j = i + 1; j < found.length && at.length < pin.join.shown.length; j++) {
          if (found[j].attr) continue;
          const next = this.pins.get(found[j].node)?.get('');
          if (next?.join?.at !== at.length || next.file !== pin.file || next.ord !== pin.ord) break;
          at.push(j);
        }
        if (at.length !== pin.join.shown.length) return;
        keep(at, pin.join.shown, { pin });
      }
      pinned.set(i, pin);
    });
    const filled = new Map<number, Segment[]>();
    const numbers = new Map<number, number>();
    olds.forEach((p, i) => {
      const held = p?.places ? p : p?.held;
      if (!held || pinned.has(i)) return;
      const again = findPlaces(entries, held.places!);
      // Published or changed since: what the page shows now is read as new.
      if (!again) olds[i] = undefined;
      else if (held.filled) filled.set(i, held.filled.map((s) => (typeof s === 'string' ? s : again.shift()!)));
      else numbers.set(i, again[0]);
    });
    for (const p of new Set([...known.values()].flat())) {
      const at = p.joined?.showing ? p.joined.nodes.map((n) => index.get(n) ?? -1) : [];
      if (at.length && at.every((i, n) => i >= 0 && !later.has(i) && !groups.has(i) && found[i].shown === p.joined!.showing![n])) keep(at, p.joined!.shown, { old: p });
    }
    const has = (text: string) => matchPage([{ text, kind: 'text' }], entries)[0];
    const page: PlacedText[] = found.map((f, i) => {
      if (later.has(i)) return { text: '\u0000', kind: 'text', settled: true };
      const was = groups.get(i)?.old;
      if (was) {
        const hit = has(was.original);
        const gone = hit.entry === null && !hit.candidates.length;
        return { text: (gone && this.host.alias(was.original)) || was.original, kind: 'text', settled: true };
      }
      const old = olds[i];
      // A price keeps its currency sign, which says it is a price to the numbers beside it.
      const text = old ? (old.number !== undefined ? old.lead + old.original + old.trail : old.original) : f.shown;
      const settled = !!olds[i] || pinned.has(i) || !!f.meta || before;
      if (f.meta === 'description') return { text, kind: 'attr', attr: 'description', settled };
      return f.attr ? { text, kind: 'attr', attr: f.attr, settled } : { text, kind: 'text', run: f.run, settled, known: pinned.has(i) ? this.host.entryFor!(pinned.get(i)!.file, pinned.get(i)!.ord) : undefined };
    });
    const opts = { preferFiles: this.host.preferFiles(), excludeFiles: this.host.excludeFiles?.(), posts: this.host.posts?.(), wordsOnly: this.host.wordsOnly?.() };
    const match = matchWords(page, entries, opts, before ? undefined : (text) => this.host.alias(text), before ? undefined : this.host.renamed?.());
    const { texts, results: res, around: wraps } = match;
    for (const [i, pin] of pinned) {
      const entry = this.host.entryFor!(pin.file, pin.ord)!;
      res[i] = { entry, candidates: [] };
      texts[i] = { ...texts[i], text: entries[entry].text };
    }
    for (const [i, entry] of numbers) {
      res[i] = { entry, candidates: [] };
      texts[i] = { kind: 'text', text: entries[entry].text };
    }
    for (const [i, list] of match.filled) filled.set(i, list);
    for (const [i, list] of filled) {
      const ids = list.filter((s): s is number => typeof s === 'number');
      const was = olds[i]?.entry;
      const entry = (typeof was === 'number' && olds[i]!.filled?.includes(was) ? list[olds[i]!.filled!.indexOf(was)] : ids[0]) as number;
      res[i] = { entry, candidates: [] };
      texts[i] = { kind: 'text', text: entries[entry].text };
    }
    for (const at of match.joined.values()) keep(at, at.map((i) => found[i].shown), {});
    const aliased = new Set(page.flatMap((p, i) => (olds[i] || groups.has(i) || filled.has(i) || p.settled || normalize(p.text) === normalize(texts[i].text) || wraps.has(i) || this.host.alias(p.text) === undefined ? [] : [i])));
    for (const i of match.behind) aliased.add(i);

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
    this.pieces = found.flatMap((f, i) => {
      if (later.has(i)) return [];
      const group = groups.get(i);
      const old = olds[i] ?? group?.old;
      const pin = pinned.get(i);
      const sp = pin ? pin : old ? { lead: old.lead, trail: old.trail } : group ? { lead: '', trail: '' } : wraps.get(i) || spaces(f.shown);
      let { entry, candidates } = res[i];
      const picked = f.attr ? undefined : this.chosen.get(f.node);
      if (entry === null && picked !== undefined && candidates.includes(picked)) {
        entry = picked;
        candidates = [];
      }
      const piece: Piece = { node: f.node, attr: f.attr, original: texts[i].text, entry, candidates, showing: old?.showing, lead: sp.lead, trail: sp.trail, wrapped: pin ? pin.wrapped : old ? old.wrapped : wraps.has(i), number: pin ? pin.number : old ? old.number : wraps.get(i)?.number, meta: f.meta };
      if (match.owner.has(i)) piece.ownerOnly = true;
      if (group) piece.joined = { nodes: group.at.map((n) => found[n].node as Text), shown: group.shown, depth: group.at.map((n) => found[n].depth), showing: group.old?.joined?.showing };
      if (filled.has(i) && !pin) {
        piece.filled = filled.get(i);
        piece.places = placesOf(entries, piece.filled!.filter((s): s is number => typeof s === 'number'));
      } else if (piece.number !== undefined && piece.entry !== null && !pin) piece.places = placesOf(entries, [piece.entry]);
      else if (pin?.loose && old) piece.held = old.places ? { filled: old.filled, places: old.places } : old.held;
      for (const node of piece.joined?.nodes ?? [f.node]) this.byNode.set(node, [...(this.byNode.get(node) || []), piece]);
      if (f.meta) this.meta[f.meta] = piece;
      const edited = piece.entry !== null ? this.host.editedText(piece.entry) : undefined;
      if (before) return piece;
      const beside = piece.filled?.some((s) => typeof s === 'number' && this.host.editedText(s) !== undefined);
      if (edited !== undefined || beside) this.write(piece, edited ?? piece.original);
      else if (pin) {
        // A fresh copy can say something new ("Zion copy"), and an earlier edit is now what the file says.
        if (pin.text !== piece.original || old) this.write(piece, piece.original);
        pin.text = piece.original;
      }
      else if (old || aliased.has(i)) {
        // The change was published or taken back: show what the code says now.
        this.write(piece, piece.original);
        if (!aliased.has(i)) {
          piece.showing = undefined;
          if (piece.joined) piece.joined.showing = undefined;
        }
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

  /** What the page shows before and after one stretch of a filled-in text, with every unpublished change in it. */
  private beside(p: Piece, entry: number): { lead: string; trail: string } {
    const entries = this.host.entries();
    const say = (s: Segment) => (typeof s === 'string' ? s : (this.host.editedText(s) ?? entries[s]?.text ?? '').trim());
    const at = p.filled!.indexOf(entry);
    return { lead: p.filled!.slice(0, at).map(say).join(''), trail: p.filled!.slice(at + 1).map(say).join('') };
  }

  private write(p: Piece, text: string): void {
    let value = text;
    if (p.joined) {
      const { nodes, shown, depth } = p.joined;
      p.joined.showing = spread(p.original, shown, text, depth).map((t) => t || EMPTY);
      nodes.forEach((node, i) => {
        if (node.data !== p.joined!.showing![i]) node.data = p.joined!.showing![i];
      });
      value = p.joined.showing[0];
    } else if (p.filled && p.entry !== null) {
      const { lead, trail } = this.beside(p, p.entry);
      value = lead + text.trim() + trail;
      if ((p.node as Text).data !== value) (p.node as Text).data = value;
    } else if (p.attr === 'src') {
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
      value = p.wrapped ? p.lead + (p.number ? numberLike(p.number, text) : text.trim()) + p.trail : (p.lead && !/^\s/.test(text) ? ' ' : '') + text + (p.trail && !/\s$/.test(text) ? ' ' : '');
      if ((p.node as Text).data !== value) (p.node as Text).data = value;
    }
    p.showing = value;
  }

  /** Put text on the page without saving it (while typing). Every spot that shows the same piece of code follows. */
  show(entry: number, text: string): void {
    this.own = true;
    for (const p of this.pieces) {
      if (p.filled?.includes(entry)) this.focus(p, entry);
      if (p.entry === entry) this.write(p, text);
    }
    setTimeout(() => (this.own = false), 0);
    this.refreshBoxes();
  }

  /** Work on this stretch of a text with something filled in. */
  private focus(p: Piece, entry: number): void {
    p.entry = entry;
    p.original = this.host.entries()[entry]?.text ?? p.original;
  }

  /** Choose the stretch of a filled-in text that was clicked, or the one nearest to it. */
  private stretchAt(p: Piece, offset: number): void {
    let at = 0;
    let best = -1;
    let near = Infinity;
    for (const s of p.filled!) {
      const words = typeof s === 'string' ? s : (this.host.editedText(s) ?? this.host.entries()[s]?.text ?? '').trim();
      const away = offset < at ? at - offset : Math.max(0, offset - at - words.length);
      if (typeof s === 'number' && away < near) {
        near = away;
        best = s;
      }
      at += words.length;
    }
    if (best >= 0) this.focus(p, best);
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
    let offset = 0;
    const anyDoc = d as any;
    if (anyDoc.caretPositionFromPoint) {
      const at = anyDoc.caretPositionFromPoint(e.clientX, e.clientY);
      node = at?.offsetNode || null;
      offset = at?.offset ?? 0;
    } else if (anyDoc.caretRangeFromPoint) {
      const at = anyDoc.caretRangeFromPoint(e.clientX, e.clientY);
      node = at?.startContainer || null;
      offset = at?.startOffset ?? 0;
    }
    if (node && node.nodeType === 3) {
      const p = (this.byNode.get(node) || []).find((x) => !x.meta);
      if (p && this.near(node as Text, e)) {
        if (p.filled && e.type === 'click') this.stretchAt(p, offset);
        return { piece: p, el };
      }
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

  /** Something on the page that is shown but not read: what it is, and whose. */
  private otherAt(e: MouseEvent): Picked['other'] | undefined {
    const d = this.doc!;
    for (const frame of Array.from(d.querySelectorAll('iframe'))) {
      const r = frame.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom || r.width < 20 || r.height < 20) continue;
      try {
        const at = new URL(frame.src || 'about:blank', d.baseURI);
        if (at.origin === location.origin) return { el: frame, what: 'page', from: at.pathname };
        return { el: frame, what: 'embed', from: /^https?:$/.test(at.protocol) ? at.hostname.replace(/^www\./, '') : undefined };
      } catch {
        return { el: frame, what: 'embed' };
      }
    }
    const el = d.elementFromPoint(e.clientX, e.clientY);
    const code = el?.closest('pre, code');
    if (code?.textContent?.trim()) return { el: code, what: 'code' };
    const drawing = el?.closest('svg, canvas');
    // A small drawing is an icon. Only one with words of its own is worth a word.
    if (drawing && (drawing.querySelector('text')?.textContent?.trim() || (drawing.tagName === 'CANVAS' && drawing.clientWidth > 200))) return { el: drawing, what: 'drawing' };
    return undefined;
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
      // A sentence in several pieces is outlined as the one sentence it is.
      const all = (this.byNode.get(node) || []).find((p) => p.joined)?.joined!.nodes;
      if (all?.every((n) => n.isConnected)) {
        range.setStart(all[0], 0);
        range.setEnd(all[all.length - 1], all[all.length - 1].data.length);
      }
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
    const other = this.otherAt(e as MouseEvent);
    const onWords = !!hit && (!!hit.image || (!!hit.piece && (!!hit.piece.attr || this.near(hit.piece.node as Text, e as MouseEvent))));
    if (!hit || (!hit.piece && !hit.image) || (other && !onWords)) {
      const at = other && this.rectOf(other.el);
      this.pick(at ? { piece: null, rect: at, kind: 'other', other } : null);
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
    this.place(this.pickBox, p ? p.image || p.other?.el || (p.piece ? (p.piece.attr ? (p.piece.node as Element) : p.piece.node) : null) : null, 'pick');
    this.host.onPick(p);
  }

  /** What is picked now. */
  current(): Picked | null {
    return this.picked;
  }

  private refreshBoxes(): void {
    if (this.hovered) this.place(this.box, this.hovered);
    const p = this.picked;
    if (p) this.place(this.pickBox, p.image || p.other?.el || (p.piece ? p.piece.node : null));
    else if (this.marked) this.place(this.pickBox, this.marked);
  }

  /** Where a picked thing is on screen, relative to the frame's top left corner. */
  screenRect(p: Picked): { top: number; left: number; width: number; height: number } {
    const w = this.frame.contentWindow!;
    const node = p.image || p.other?.el || (p.piece ? p.piece.node : null);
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

  /** How much of the page's wording can be changed here. `everyone` leaves out what only an owner can change. */
  stats(everyone = false): { total: number; editable: number } {
    const text = this.pieces.filter((p) => !p.attr && !p.meta && !(everyone && p.ownerOnly));
    return { total: text.length, editable: text.filter((p) => p.entry !== null || p.candidates.length > 0).length };
  }

  /** Everything in the site's files that was found on this page. */
  used(): Set<number> {
    return new Set(this.pieces.flatMap((p) => [...(p.entry === null ? [] : [p.entry]), ...(p.filled?.filter((s): s is number => typeof s === 'number') ?? []), ...p.candidates]));
  }

  /** The wording on this page that nobody can change here. */
  fixed(): string[] {
    return this.pieces.filter((p) => !p.attr && !p.meta && p.entry === null && !p.candidates.length && !p.ownerOnly).map((p) => p.original.trim());
  }

  /** The pieces that wording is in, for a list of them. */
  fixedPieces(): Piece[] {
    return this.pieces.filter((p) => !p.attr && !p.meta && p.entry === null && !p.candidates.length);
  }

  /** What the site answered when this page was loaded. Nothing is known after the page changed its own address. */
  status(): number | undefined {
    const w = this.frame.contentWindow;
    try {
      const nav = w?.performance.getEntriesByType('navigation')[0] as (PerformanceNavigationTiming & { responseStatus?: number }) | undefined;
      return nav?.responseStatus && new URL(nav.name).pathname === w!.location.pathname ? nav.responseStatus : undefined;
    } catch {
      return undefined;
    }
  }

  /** Bring a piece into view and open it, as if it was clicked. */
  reveal(p: Piece): void {
    const el = p.node.nodeType === 3 ? p.node.parentElement : (p.node as Element);
    if (!el?.isConnected) return;
    el.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior });
    const rect = this.rectOf(p.node);
    this.pick(rect ? { piece: p, rect, kind: 'text', link: (el.closest('a[href]') as HTMLAnchorElement) || undefined } : null);
  }

  /** Settle a piece of wording that appears in several places in the code. */
  choose(p: Piece, entry: number): void {
    p.entry = entry;
    p.candidates = [];
    this.chosen.set(p.node, entry);
  }
}
