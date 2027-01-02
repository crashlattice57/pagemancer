/**
 * Bringing a moving page to rest, so a person can click the things on it, and letting it go again.
 *
 * Nothing is added to the page and none of its elements are marked. Motion the browser runs itself is
 * moved to where it would end up and kept there, and motion that never ends is stopped where it is.
 * Each thing that is touched is written down first, so letting go puts it back exactly.
 *
 * Sites drive motion in more ways than one, so each way has its own part below: what the browser
 * animates, GSAP and its scroll reveals, smooth scrolling, and loops a script keeps running itself.
 * The last one is the catch-all: it also stops an animation library that cannot be reached by name.
 */

type Undo = () => void;

/** What GSAP gives every tween and timeline. Only what is used here. */
interface GsapAnimation {
  paused(value?: boolean): boolean & GsapAnimation;
  pause(): GsapAnimation;
  resume(): GsapAnimation;
  reversed?(value?: boolean): boolean & GsapAnimation;
  repeat?(): number;
  totalDuration(): number;
  totalProgress(value?: number, quiet?: boolean): number & GsapAnimation;
  totalTime(value?: number, quiet?: boolean): number & GsapAnimation;
  startTime(value?: number): number & GsapAnimation;
  timeScale(value?: number): number & GsapAnimation;
  getChildren?(nested: boolean, tweens: boolean, timelines: boolean): GsapAnimation[];
  scrollTrigger?: unknown;
}

interface GsapTrigger {
  enabled?: boolean;
  animation?: GsapAnimation;
  pin?: unknown;
  vars?: { scrub?: unknown; pin?: unknown };
  enable(reset?: boolean, refresh?: boolean): void;
  disable(reset?: boolean, allowAnimation?: boolean): void;
  scrubDuration?(seconds: number): void;
}

interface Gsap {
  globalTimeline?: GsapAnimation;
  core?: { globals?(): Record<string, unknown> };
}

interface ScrollTriggers {
  getAll(): GsapTrigger[];
  refresh?(): void;
}

interface SmoothScroll {
  options?: Record<string, unknown>;
  reset?(): void;
  stop?(): void;
  start?(): void;
}

type PageWindow = Window & {
  gsap?: Gsap;
  ScrollTrigger?: ScrollTriggers;
  ScrollSmoother?: { get?(): { smooth(seconds?: number): number } | undefined };
  lenis?: unknown;
  __lenis?: unknown;
};

/** How many frames in a row a script may ask for the next one before it counts as a loop that never ends. */
const LOOP = 3;
/** Longer than any motion a person waits for. GSAP gives motion that repeats for ever a length far beyond this. */
const ENDLESS = 1e8;
/** How often a held page is looked at again, for motion that started since. */
const LOOK_AGAIN = 400;
/** How long a held page keeps moving after it was scrolled, so what scrolls into view can finish arriving. */
const AFTER_SCROLL = 1200;
/** How long a page that loads while holding is on may take to come in. */
const ARRIVAL = 2500;

const quietly = (fn: () => void): void => {
  try {
    fn();
  } catch {
    /* one part of a page that will not hold still must not stop the rest from being held */
  }
};

/**
 * Call `found` with what the browser is animating now, and again whenever something new starts.
 * Motion a script starts directly reports nothing, so the page is also looked at on a timer.
 */
function watchAnimations(doc: Document, found: (list: Animation[]) => void): Undo {
  const all = () => quietly(() => found(typeof doc.getAnimations === 'function' ? doc.getAnimations() : []));
  const started = (e: Event) => {
    const el = e.target as Element | null;
    if (el && typeof el.getAnimations === 'function') quietly(() => found(el.getAnimations({ subtree: true })));
  };
  const types = ['animationstart', 'transitionrun', 'transitionstart'];
  // Before the page's own scripts hear of it.
  const early = { capture: true };
  for (const type of types) doc.addEventListener(type, started, early);
  const timer = setInterval(all, LOOK_AGAIN);
  all();
  return () => {
    clearInterval(timer);
    for (const type of types) doc.removeEventListener(type, started, early);
  };
}

/** What the browser animates itself: CSS animations, CSS transitions and the ones a script made through the browser. */
function holdAnimations(doc: Document): { look: Undo; release: Undo } {
  const kept = new Map<Animation, number | null>();
  const settle = (list: Animation[]) => {
    for (const a of list) {
      if (kept.has(a)) continue;
      quietly(() => {
        if (a.playState !== 'running') return;
        // Motion tied to how far the page is scrolled stands still whenever the page does.
        if (a.timeline && a.timeline !== doc.timeline) return;
        const at = a.currentTime as number | null;
        const end = a.effect?.getComputedTiming().endTime as number | undefined;
        a.pause();
        // Kept at its end rather than finished, so the browser still counts it as this element's own and drops it when the site does.
        a.currentTime = typeof end === 'number' && Number.isFinite(end) ? (a.playbackRate < 0 ? 0 : end) : at;
        kept.set(a, at);
      });
    }
  };
  const stop = watchAnimations(doc, settle);
  return {
    look: () => quietly(() => settle(doc.getAnimations())),
    release: () => {
      stop();
      for (const [a, at] of kept) {
        quietly(() => {
          // Anything but "paused" means the site took it away or started it over meanwhile. That is the site's to decide.
          if (a.playState !== 'paused') return;
          if (at !== null) a.currentTime = at;
          a.play();
        });
      }
      kept.clear();
    },
  };
}

/** The old scrolling text element, and drawings that move by their own markup. */
function holdMarkup(doc: Document): { look: Undo; release: Undo } {
  const undo: Undo[] = [];
  const seen = new WeakSet<Element>();
  const look = () => {
    for (const el of Array.from(doc.querySelectorAll('marquee, svg'))) {
      if (seen.has(el)) continue;
      seen.add(el);
      quietly(() => {
        if (el.localName === 'marquee') {
          const m = el as Element & { stop?(): void; start?(): void };
          if (typeof m.stop !== 'function' || typeof m.start !== 'function') return;
          m.stop();
          undo.push(() => m.start!());
          return;
        }
        const svg = el as SVGSVGElement;
        if (svg.ownerSVGElement || typeof svg.pauseAnimations !== 'function' || svg.animationsPaused()) return;
        svg.pauseAnimations();
        undo.push(() => svg.unpauseAnimations());
      });
    }
  };
  quietly(look);
  return { look, release: () => undo.splice(0).reverse().forEach(quietly) };
}

/**
 * GSAP, on a site where it can be reached: one that loads it with a script tag, or puts it on the
 * window itself. Its one clock is stopped, which stops everything that never ends. Motion that does
 * end is moved to its end first, or a page caught while it fades in would stay half there. Content
 * that waits for a scroll before it shows is shown, and no longer listens to the scroll until release.
 *
 * A site that builds GSAP into its own bundles keeps it to itself, and nothing here can reach it.
 * Such a page is brought to rest by `holdFrames` instead.
 */
function holdGsap(win: PageWindow): { look: Undo; release: Undo } {
  const undo: Undo[] = [];
  const seen = new WeakSet<object>();
  let clock: GsapAnimation | undefined;
  let triggers: ScrollTriggers | undefined;
  let touchedTriggers = false;

  const look = () => {
    const gsap = win.gsap;
    const root = gsap?.globalTimeline;
    if (!root || typeof root.pause !== 'function' || typeof root.paused !== 'function') return;
    if (!clock) {
      clock = root;
      if (!root.paused()) {
        root.pause();
        undo.push(() => root.resume());
      }
    }
    quietly(() => {
      const found = win.ScrollTrigger ?? (gsap!.core?.globals?.().ScrollTrigger as ScrollTriggers | undefined);
      if (found && typeof found.getAll === 'function') triggers = found;
    });
    quietly(() => {
      const smooth = (win.ScrollSmoother ?? (gsap!.core?.globals?.().ScrollSmoother as PageWindow['ScrollSmoother']))?.get?.();
      if (!smooth || seen.has(smooth) || typeof smooth.smooth !== 'function') return;
      seen.add(smooth);
      // Its easing runs on the stopped clock. Without it the page follows the scroll at once.
      const was = smooth.smooth();
      if (was > 0) {
        smooth.smooth(0);
        undo.push(() => smooth.smooth(was));
      }
    });
    for (const st of triggers?.getAll() ?? []) {
      if (seen.has(st)) continue;
      seen.add(st);
      quietly(() => {
        const a = st.animation;
        if (st.enabled === false) return;
        if (!a || st.pin || st.vars?.pin) {
          // A part that is held in place while the page scrolls past keeps following the scroll, without the easing that needs the clock.
          const ease = st.vars?.scrub;
          if (a && typeof ease === 'number' && ease > 0 && typeof st.scrubDuration === 'function') {
            st.scrubDuration(0);
            undo.push(() => st.scrubDuration!(ease));
          }
          return;
        }
        seen.add(a);
        const was = { at: a.totalProgress(), paused: a.paused(), reversed: a.reversed?.() };
        // Events stay quiet: what the site does when its reveal has played is still to come, after release.
        st.disable(false, true);
        a.pause();
        a.totalProgress(1, true);
        touchedTriggers = true;
        undo.push(() => {
          a.totalProgress(was.at, true);
          if (was.reversed !== undefined) a.reversed?.(was.reversed);
          a.paused(was.paused);
          st.enable(false, false);
        });
      });
    }
    for (const a of root.getChildren?.(false, true, true) ?? []) {
      if (seen.has(a)) continue;
      seen.add(a);
      quietly(() => {
        // Waiting for a scroll, stopped by the site, or already over: nothing to do.
        if (a.scrollTrigger || a.paused() || a.totalProgress() >= 1) return;
        if (a.repeat?.() === -1 || !(a.totalDuration() < ENDLESS)) return;
        const was = { at: a.totalTime(), start: a.startTime() };
        a.totalProgress(1, true);
        undo.push(() => {
          a.totalTime(was.at, true);
          // Where it sits on the clock, so one that had not started yet still waits out the rest of its delay.
          a.startTime(was.start);
        });
      });
    }
  };
  quietly(look);
  return {
    look,
    release: () => {
      undo.splice(0).reverse().forEach(quietly);
      // The places where reveals begin were measured before anything was moved to its end.
      if (touchedTriggers) quietly(() => triggers?.refresh?.());
      clock = undefined;
    },
  };
}

/** A smooth scrolling script the page made reachable: Lenis, and anything that is shaped like it. */
function smoothScrollers(win: PageWindow): SmoothScroll[] {
  const out: SmoothScroll[] = [];
  for (const name of ['lenis', '__lenis'] as const) {
    quietly(() => {
      const found = win[name] as SmoothScroll | undefined;
      // Lenis also leaves a plain note about its version under the same name. That is not the scroller.
      if (found && typeof found === 'object' && typeof found.stop === 'function' && typeof found.start === 'function' && !out.includes(found)) out.push(found);
    });
  }
  return out;
}

/**
 * Smooth scrolling. The wheel and touch are kept from the page's own scripts, so the browser scrolls
 * the page itself: that works whether or not the script can be reached. One that can be reached is
 * also stopped mid-glide and told not to ease, in a way that leaves the page free to scroll.
 */
function holdScroll(win: PageWindow): { look: Undo; release: Undo } {
  const undo: Undo[] = [];
  const seen = new WeakSet<object>();
  const aside = (e: Event) => e.stopImmediatePropagation();
  const types = ['wheel', 'touchstart', 'touchmove', 'touchend'];
  for (const type of types) win.addEventListener(type, aside, { capture: true, passive: true });
  undo.push(() => types.forEach((type) => win.removeEventListener(type, aside, { capture: true })));
  const look = () => {
    for (const scroller of smoothScrollers(win)) {
      if (seen.has(scroller)) continue;
      seen.add(scroller);
      quietly(() => {
        const o = scroller.options;
        // Its own "stop" would lock the page: it turns the wheel away and clips the page. Switching the easing off does not.
        if (o && typeof o === 'object') {
          for (const key of ['smoothWheel', 'syncTouch', 'smoothTouch']) {
            if (o[key] !== true) continue;
            o[key] = false;
            undo.push(() => (o[key] = true));
          }
        }
        scroller.reset?.();
      });
    }
  };
  quietly(look);
  return { look, release: () => undo.splice(0).reverse().forEach(quietly) };
}

export interface HeldFrames {
  /** Let the waiting loops run for this many milliseconds, then hold them again. */
  breathe(ms: number): void;
  release(): void;
}

/**
 * Loops a script keeps going by asking for the next frame from inside the last one: a marquee, a
 * canvas, a cursor trail, and the one clock an animation library such as GSAP runs everything on.
 * A few frames in a row are let through, because plenty of code asks for two to show something once.
 * After that the request waits here until release, which is what a browser does with a tab nobody
 * is looking at, so pages already cope with it.
 *
 * This is the part that works on a site whose animation library cannot be reached from outside,
 * which is every site that is built into bundles.
 */
export function holdFrames(win: Window, clock: () => number = Date.now): HeldFrames {
  const real = win.requestAnimationFrame;
  const cancel = win.cancelAnimationFrame;
  if (typeof real !== 'function') return { breathe: () => undefined, release: () => undefined };
  let depth = 0;
  let id = 0;
  let openUntil = 0;
  const waiting = new Map<number, { fn: FrameRequestCallback; depth: number }>();
  /** A request that waited and was let go again is known to the page by the number it was given while waiting. */
  const moved = new Map<number, number>();
  const run = (fn: FrameRequestCallback, mine: number, was?: number): number => {
    const given = real.call(win, (time) => {
      if (was !== undefined) moved.delete(was);
      const before = depth;
      depth = mine;
      try {
        fn(time);
      } finally {
        depth = before;
      }
    });
    if (was !== undefined) moved.set(was, given);
    return given;
  };
  const ask = (fn: FrameRequestCallback): number => {
    const mine = depth + 1;
    if (mine > LOOP && clock() >= openUntil) {
      waiting.set(--id, { fn, depth: mine });
      return id;
    }
    return run(fn, mine);
  };
  const drop = (n: number): void => {
    if (n >= 0) return void cancel.call(win, n);
    if (waiting.delete(n)) return;
    const given = moved.get(n);
    moved.delete(n);
    if (given !== undefined) cancel.call(win, given);
  };
  win.requestAnimationFrame = ask;
  win.cancelAnimationFrame = drop;
  return {
    breathe(ms) {
      openUntil = Math.max(openUntil, clock() + ms);
      const due = [...waiting];
      waiting.clear();
      // Each keeps its place in its loop, so it is held again once the time is up.
      for (const [was, w] of due) run(w.fn, w.depth, was);
    },
    release() {
      // A script that put its own in place meanwhile keeps it.
      if (win.requestAnimationFrame === ask) win.requestAnimationFrame = real;
      if (win.cancelAnimationFrame === drop) win.cancelAnimationFrame = cancel;
      const due = [...waiting];
      waiting.clear();
      for (const [was, w] of due) run(w.fn, 0, was);
    },
  };
}

export interface Held {
  /** Take in motion that started since the page was held. Done on a timer too. */
  look(): void;
  /** Let everything go again, exactly as it was. */
  release(): void;
}

/**
 * Bring the motion on a page to rest. Call `release` on what is returned to let it go again.
 *
 * `settle` is how long a page that has only just arrived may keep moving first, so that it finishes
 * coming in instead of being caught half way.
 */
export function holdStill(doc: Document, settle = 0): Held {
  const win = doc.defaultView as PageWindow | null;
  if (!win) return { look: () => undefined, release: () => undefined };
  // GSAP first: a reveal moved to its end may start a CSS transition, which the part after it then settles.
  const parts = [holdGsap(win), holdScroll(win), holdMarkup(doc), holdAnimations(doc)];
  const frames = holdFrames(win);
  if (settle > 0) frames.breathe(settle);
  // Content that comes in as it is scrolled to has to be able to come in, or it could never be clicked.
  // So the page moves while it is being scrolled and for a moment after, and is still the rest of the time.
  const scrolled = () => frames.breathe(AFTER_SCROLL);
  const early = { capture: true, passive: true };
  win.addEventListener('scroll', scrolled, early);
  const look = () => parts.forEach((p) => quietly(p.look));
  const timer = setInterval(look, LOOK_AGAIN);
  let over = false;
  return {
    look,
    release: () => {
      if (over) return;
      over = true;
      clearInterval(timer);
      win.removeEventListener('scroll', scrolled, early);
      quietly(frames.release);
      [...parts].reverse().forEach((p) => quietly(p.release));
    },
  };
}

/**
 * Play the page's motion faster or slower, to try out a speed before anything is saved. 1 is the
 * site's own speed, 2 twice as fast, 0.5 half. Call what is returned to go back.
 */
export function setSpeed(doc: Document, rate: number): Undo {
  const win = doc.defaultView as PageWindow | null;
  const by = Math.min(10, Math.max(0.1, Number.isFinite(rate) ? rate : 1));
  const was = new Map<Animation, number>();
  const stop = watchAnimations(doc, (list) => {
    for (const a of list) {
      if (was.has(a)) continue;
      quietly(() => {
        was.set(a, a.playbackRate);
        a.updatePlaybackRate(a.playbackRate * by);
      });
    }
  });
  let clock: GsapAnimation | undefined;
  let scale = 1;
  quietly(() => {
    clock = win?.gsap?.globalTimeline;
    if (!clock || typeof clock.timeScale !== 'function') return (clock = undefined);
    scale = clock.timeScale();
    clock.timeScale(scale * by);
  });
  return () => {
    stop();
    for (const [a, old] of was) quietly(() => a.updatePlaybackRate(old));
    was.clear();
    quietly(() => clock?.timeScale(scale));
    clock = undefined;
  };
}

/**
 * Holding still and the speed for one editing frame. Pages come and go in the frame, and what was
 * asked for stays: give each new page to `attach` and it is held, or slowed, like the one before.
 */
export class PageMotion {
  private doc: Document | null = null;
  private held: Held | null = null;
  private slow: Undo | null = null;
  private wanted = { still: false, rate: 1 };

  /** Call with the frame's document each time a page is there. The same page twice changes nothing. */
  attach(doc: Document | null): void {
    if (doc === this.doc) return;
    // The page before is gone, and its motion with it. Letting go of it stops the watching that went with holding it.
    const held = this.held;
    const slow = this.slow;
    this.held = this.slow = null;
    if (held) quietly(() => held.release());
    if (slow) quietly(slow);
    this.doc = doc;
    if (!doc) return;
    if (this.wanted.still) this.held = holdStill(doc, ARRIVAL);
    if (this.wanted.rate !== 1) this.slow = setSpeed(doc, this.wanted.rate);
  }

  get holding(): boolean {
    return this.wanted.still;
  }

  get rate(): number {
    return this.wanted.rate;
  }

  hold(): void {
    this.wanted.still = true;
    if (this.doc && !this.held) this.held = holdStill(this.doc);
  }

  release(): void {
    this.wanted.still = false;
    this.held?.release();
    this.held = null;
  }

  /** 1 goes back to the site's own speed. */
  speed(rate: number): void {
    this.slow?.();
    this.slow = null;
    this.wanted.rate = Number.isFinite(rate) && rate > 0 ? rate : 1;
    if (this.doc && this.wanted.rate !== 1) this.slow = setSpeed(this.doc, this.wanted.rate);
  }

  resetSpeed(): void {
    this.speed(1);
  }
}

/** What a held page is remembered by, so its own reshuffling is told from new content. */
export interface StillPage {
  seen: WeakSet<Node>;
  /** When the reading that was last asked for happens. */
  due: number;
  /** When the one after it may happen at the earliest, and how long to leave after that one. */
  earliest: number;
  wait: number;
}

const FIRST_WAIT = 2000;
const LONGEST_WAIT = 30_000;

export const stillPage = (): StillPage => ({ seen: new WeakSet(), due: 0, earliest: 0, wait: FIRST_WAIT });

/**
 * While a page is held still, decide whether a change to it is worth reading the page again. A marquee
 * moves the same elements round and round, and a script that splits a heading into letters or scrambles
 * them only rewrites text it already has: neither is. An element that was never there before is, so a
 * part that loads late can still be clicked. Even then the waits grow longer, so a script that keeps
 * making new elements cannot keep the editor busy.
 *
 * Returns how many milliseconds to wait before reading the page, or null for "do not read it".
 */
export function worthReading(
  records: Iterable<{ type: string; addedNodes: ArrayLike<Node>; removedNodes?: ArrayLike<Node> }>,
  page: StillPage,
  now = Date.now(),
): number | null {
  const list = Array.from(records);
  // What is taken out was on the page. A marquee puts the same elements back at the other end in the same breath.
  for (const r of list) for (const node of Array.from(r.removedNodes ?? [])) page.seen.add(node);
  let fresh = false;
  for (const r of list) {
    if (r.type !== 'childList') continue;
    for (const node of Array.from(r.addedNodes)) {
      if (page.seen.has(node)) continue;
      page.seen.add(node);
      // New text on its own is a script rewriting what it has. A new element may hold words nobody has read yet.
      if (node.nodeType === 1) fresh = true;
    }
  }
  if (!fresh) return null;
  // A reading is already on its way, and it will see this too.
  if (now < page.due) return null;
  // A page that has been quiet for a while starts over with short waits.
  if (now - page.earliest > LONGEST_WAIT) page.wait = FIRST_WAIT;
  const delay = Math.max(350, page.earliest - now);
  page.due = now + delay;
  page.earliest = page.due + page.wait;
  page.wait = Math.min(page.wait * 2, LONGEST_WAIT);
  return delay;
}
