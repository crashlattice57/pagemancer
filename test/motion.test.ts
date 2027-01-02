import assert from 'node:assert/strict';
import test from 'node:test';
import { holdFrames, holdStill, PageMotion, setSpeed, stillPage, worthReading } from '../src/admin/editor/motion.ts';

/** One thing the browser is animating, as far as holding it needs. */
function animation(over: { end?: number; at?: number | null; state?: string; rate?: number; timeline?: unknown } = {}) {
  const a = {
    playState: over.state ?? 'running',
    currentTime: over.at === undefined ? 100 : over.at,
    playbackRate: over.rate ?? 1,
    timeline: over.timeline,
    effect: { getComputedTiming: () => ({ endTime: over.end ?? 1000 }) },
    calls: [] as string[],
    pause() {
      a.playState = 'paused';
      a.calls.push('pause');
    },
    play() {
      a.playState = 'running';
      a.calls.push('play');
    },
    finish() {
      a.calls.push('finish');
    },
    updatePlaybackRate(rate: number) {
      a.playbackRate = rate;
    },
  };
  return a;
}

type Listener = { type: string; fn: (e: Event) => void; options: unknown };

function fakeWindow(more: Record<string, unknown> = {}) {
  const listeners: Listener[] = [];
  const frames: { id: number; fn: FrameRequestCallback }[] = [];
  let asked = 0;
  const win = {
    listeners,
    frames,
    addEventListener(type: string, fn: (e: Event) => void, options: unknown) {
      listeners.push({ type, fn, options });
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      const at = listeners.findIndex((l) => l.type === type && l.fn === fn);
      if (at >= 0) listeners.splice(at, 1);
    },
    requestAnimationFrame(fn: FrameRequestCallback) {
      frames.push({ id: ++asked, fn });
      return asked;
    },
    cancelAnimationFrame(id: number) {
      const at = frames.findIndex((f) => f.id === id);
      if (at >= 0) frames.splice(at, 1);
    },
    /** Let the browser draw one frame. */
    draw() {
      for (const f of frames.splice(0)) f.fn(0);
    },
    ...more,
  };
  return win;
}

function fakeDocument(win: object, animations: unknown[] = [], markup: unknown[] = []) {
  const timeline = {};
  const doc = Object.assign(new EventTarget(), {
    timeline,
    defaultView: win,
    getAnimations: () => animations,
    querySelectorAll: () => markup,
  });
  return doc;
}
const asDoc = (doc: object) => doc as unknown as Document;

/** A GSAP tween or timeline, as far as holding it needs. */
function tween(over: { at?: number; length?: number; start?: number; paused?: boolean; reversed?: boolean; repeat?: number; scrollTrigger?: unknown; children?: unknown[] } = {}) {
  const length = over.length ?? 1;
  const state = { at: over.at ?? 0.25, start: over.start ?? 2, paused: over.paused ?? false, reversed: over.reversed ?? false, scale: 1 };
  const t: Record<string, any> = {
    state,
    scrollTrigger: over.scrollTrigger,
    paused: (v?: boolean) => (v === undefined ? state.paused : ((state.paused = v), t)),
    pause: () => ((state.paused = true), t),
    resume: () => ((state.paused = false), t),
    reversed: (v?: boolean) => (v === undefined ? state.reversed : ((state.reversed = v), t)),
    repeat: () => over.repeat ?? 0,
    totalDuration: () => (over.repeat === -1 ? 1e12 : length),
    totalProgress: (v?: number) => (v === undefined ? state.at : ((state.at = v), (state.start = -99), t)),
    totalTime: (v?: number) => (v === undefined ? state.at * length : ((state.at = v / length), t)),
    startTime: (v?: number) => (v === undefined ? state.start : ((state.start = v), t)),
    timeScale: (v?: number) => (v === undefined ? state.scale : ((state.scale = v), t)),
    getChildren: () => over.children ?? [],
  };
  return t;
}

function trigger(over: { animation?: unknown; pin?: unknown; scrub?: unknown; enabled?: boolean } = {}) {
  const calls: unknown[][] = [];
  return {
    calls,
    enabled: over.enabled ?? true,
    animation: over.animation,
    pin: over.pin,
    vars: { scrub: over.scrub },
    enable(reset?: boolean, refresh?: boolean) {
      calls.push(['enable', reset, refresh]);
    },
    disable(reset?: boolean, allowAnimation?: boolean) {
      calls.push(['disable', reset, allowAnimation]);
    },
    scrubDuration(seconds: number) {
      calls.push(['scrub', seconds]);
    },
  };
}

test('what the browser animates is moved to where it ends, and put back exactly', () => {
  const fade = animation({ at: 100, end: 1000 });
  const backwards = animation({ at: 700, end: 1000, rate: -1 });
  const spinner = animation({ at: 4321, end: Infinity });
  const stopped = animation({ state: 'paused', at: 50 });
  const done = animation({ state: 'finished', at: 1000 });
  const scrolled = animation({ timeline: { source: 'the page' } });
  const doc = fakeDocument(fakeWindow(), [fade, backwards, spinner, stopped, done, scrolled]);
  const held = holdStill(asDoc(doc));
  // Shown as it will be when it is over: nothing is left half faded in.
  assert.deepEqual([fade.playState, fade.currentTime], ['paused', 1000]);
  assert.deepEqual([backwards.playState, backwards.currentTime], ['paused', 0]);
  // Motion that never ends stops where it is.
  assert.deepEqual([spinner.playState, spinner.currentTime], ['paused', 4321]);
  // What the site stopped itself, what is over and what follows the scroll are left alone.
  for (const a of [stopped, done, scrolled]) assert.deepEqual(a.calls, []);
  assert.deepEqual(fade.calls, ['pause']);
  held.release();
  assert.deepEqual([fade.playState, fade.currentTime], ['running', 100]);
  assert.deepEqual([backwards.playState, backwards.currentTime], ['running', 700]);
  assert.deepEqual([spinner.playState, spinner.currentTime], ['running', 4321]);
  assert.deepEqual([stopped.playState, stopped.currentTime, done.playState], ['paused', 50, 'finished']);
  // Letting go twice does nothing more.
  held.release();
  assert.deepEqual(fade.calls, ['pause', 'play']);
});

test('motion that starts while the page is held is held too, and what the site took away stays away', () => {
  const list = [animation({ at: 10 })];
  const doc = fakeDocument(fakeWindow(), list);
  const held = holdStill(asDoc(doc));
  const late = animation({ at: 0, end: 300 });
  list.push(late);
  doc.dispatchEvent(new Event('transitionrun'));
  assert.deepEqual([late.playState, late.currentTime], ['paused', 300]);
  const later = animation({ at: 5, end: Infinity });
  list.push(later);
  held.look();
  assert.equal(later.playState, 'paused');
  // The site removed this one while the page was held. It is not started again.
  list[0].playState = 'idle';
  held.release();
  assert.deepEqual(list[0].calls, ['pause']);
  assert.deepEqual([late.playState, late.currentTime, later.playState], ['running', 0, 'running']);
  // After release nothing is listened for.
  const after = animation();
  list.push(after);
  doc.dispatchEvent(new Event('animationstart'));
  assert.deepEqual(after.calls, []);
});

test('GSAP: the clock stops, what was on its way arrives, reveals show, and all of it is put back', () => {
  const entrance = tween({ at: 0.25, length: 2, start: 2 });
  const waiting = tween({ at: 0, length: 1, start: 7 });
  const marquee = tween({ at: 0.5, repeat: -1 });
  const sitePaused = tween({ at: 0.1, paused: true });
  const over = tween({ at: 1 });
  const reveal = tween({ at: 0, paused: true });
  const revealTrigger = trigger({ animation: reveal });
  reveal.scrollTrigger = revealTrigger;
  const pinned = tween({ at: 0.4 });
  const pinnedTrigger = trigger({ animation: pinned, pin: {}, scrub: 0.8 });
  pinned.scrollTrigger = pinnedTrigger;
  const off = trigger({ animation: tween({ at: 0 }), enabled: false });
  const marker = trigger();
  const children = [entrance, waiting, marquee, sitePaused, over, reveal, pinned];
  const root = tween({ children });
  let refreshed = 0;
  const win = fakeWindow({ gsap: { globalTimeline: root }, ScrollTrigger: { getAll: () => [revealTrigger, pinnedTrigger, off, marker], refresh: () => refreshed++ } });
  const held = holdStill(asDoc(fakeDocument(win)));

  assert.equal(root.state.paused, true);
  assert.equal(entrance.state.at, 1);
  assert.equal(waiting.state.at, 1);
  // Endless, stopped by the site, or already over: only the stopped clock touches them.
  assert.deepEqual([marquee.state.at, sitePaused.state.at, over.state.start], [0.5, 0.1, 2]);
  // Content that waits for a scroll is shown, and stops listening to the scroll without being reset.
  assert.deepEqual([reveal.state.at, reveal.state.paused], [1, true]);
  assert.deepEqual(revealTrigger.calls, [['disable', false, true]]);
  // A part held in place while the page scrolls keeps following the scroll, without easing that needs the clock.
  assert.deepEqual(pinnedTrigger.calls, [['scrub', 0]]);
  assert.equal(pinned.state.at, 0.4);
  assert.deepEqual([off.calls, marker.calls], [[], []]);

  // A tween the site makes while the page is held would sit at its start, unseen. It is taken in.
  const late = tween({ at: 0, start: 9 });
  children.push(late);
  held.look();
  assert.equal(late.state.at, 1);

  held.release();
  assert.equal(root.state.paused, false);
  assert.deepEqual([entrance.state.at, entrance.state.start], [0.25, 2]);
  assert.deepEqual([waiting.state.at, waiting.state.start], [0, 7]);
  assert.deepEqual([late.state.at, late.state.start], [0, 9]);
  assert.deepEqual([reveal.state.at, reveal.state.paused], [0, true]);
  assert.deepEqual(revealTrigger.calls, [['disable', false, true], ['enable', false, false]]);
  assert.deepEqual(pinnedTrigger.calls, [['scrub', 0], ['scrub', 0.8]]);
  assert.equal(refreshed, 1);
});

test('GSAP: a clock the site stopped itself stays stopped, and ScrollTrigger is found when it is not on the window', () => {
  const reveal = tween({ at: 0.3, reversed: true });
  const st = trigger({ animation: reveal });
  const root = tween({ paused: true });
  const win = fakeWindow({ gsap: { globalTimeline: root, core: { globals: () => ({ ScrollTrigger: { getAll: () => [st] } }) } } });
  const held = holdStill(asDoc(fakeDocument(win)));
  assert.equal(reveal.state.at, 1);
  held.release();
  assert.equal(root.state.paused, true);
  assert.deepEqual([reveal.state.at, reveal.state.reversed, reveal.state.paused], [0.3, true, false]);
});

test('smooth scrolling lets go of the wheel and never locks the page', () => {
  let stops = 0;
  let resets = 0;
  const lenis = { options: { smoothWheel: true, syncTouch: false, lerp: 0.1 }, stop: () => stops++, start() {}, reset: () => resets++ };
  // Lenis leaves a note about its version under the name a site would use for the scroller itself.
  const win = fakeWindow({ lenis: { version: '1.3.32' }, __lenis: lenis });
  const held = holdStill(asDoc(fakeDocument(win)));
  assert.deepEqual(lenis.options, { smoothWheel: false, syncTouch: false, lerp: 0.1 });
  // Its own "stop" keeps the wheel from scrolling the page at all. It is never used.
  assert.equal(stops, 0);
  assert.equal(resets, 1);
  // The wheel and touch are taken before the page's scripts see them, and nothing cancels them, so the browser scrolls.
  const taken = win.listeners.filter((l) => l.type !== 'scroll');
  assert.deepEqual(taken.map((l) => l.type), ['wheel', 'touchstart', 'touchmove', 'touchend']);
  for (const l of taken) assert.deepEqual(l.options, { capture: true, passive: true });
  let kept = 0;
  let cancelled = 0;
  taken[0].fn({ stopImmediatePropagation: () => kept++, preventDefault: () => cancelled++ } as unknown as Event);
  assert.deepEqual([kept, cancelled], [1, 0]);
  held.release();
  assert.deepEqual(lenis.options, { smoothWheel: true, syncTouch: false, lerp: 0.1 });
  assert.deepEqual(win.listeners, []);
});

test('a loop that keeps asking for the next frame waits until release, and a single request does not', () => {
  const win = fakeWindow();
  let turns = 0;
  const loop = () => {
    turns++;
    win.requestAnimationFrame(loop);
  };
  win.requestAnimationFrame(loop);
  win.draw();
  assert.equal(turns, 1);
  const { release } = holdFrames(win as unknown as Window);
  // The request made before holding still runs, and a few more after it.
  for (let i = 0; i < 10; i++) win.draw();
  assert.equal(turns, 5);
  // Code that asks for one frame, or two in a row to show something, is not held up.
  let once = 0;
  win.requestAnimationFrame(() => win.requestAnimationFrame(() => once++));
  win.draw();
  win.draw();
  assert.equal(once, 1);
  // A waiting request can still be called off by the page.
  let never = 0;
  const deep = (left: number) => {
    if (left) return void win.requestAnimationFrame(() => deep(left - 1));
    win.cancelAnimationFrame(win.requestAnimationFrame(() => never++));
  };
  deep(3);
  for (let i = 0; i < 5; i++) win.draw();
  release();
  for (let i = 0; i < 3; i++) win.draw();
  assert.equal(never, 0);
  // The loop carries on from where it was.
  assert.equal(turns, 8);
});

test('a held page moves while it is scrolled and for a moment after, then is still again', () => {
  const win = fakeWindow();
  let time = 1000;
  let turns = 0;
  const loop = () => {
    turns++;
    win.requestAnimationFrame(loop);
  };
  const frames = holdFrames(win as unknown as Window, () => time);
  win.requestAnimationFrame(loop);
  for (let i = 0; i < 10; i++) win.draw();
  assert.equal(turns, 3);
  // Scrolled: what comes into view gets the time to arrive.
  frames.breathe(1200);
  for (let i = 0; i < 10; i++) {
    time += 100;
    win.draw();
  }
  assert.equal(turns, 13);
  time += 300;
  for (let i = 0; i < 10; i++) win.draw();
  // The time is up: the turn already asked for runs, and the loop is held at the one after it, not three turns later.
  assert.equal(turns, 14);
  // A request that waited, was let go and is then called off by the page never runs.
  let never = 0;
  const deep = (left: number): number => (left ? win.requestAnimationFrame(() => (waitingId = deep(left - 1))) : win.requestAnimationFrame(() => never++));
  let waitingId = deep(3);
  for (let i = 0; i < 4; i++) win.draw();
  assert.ok(waitingId < 0);
  frames.breathe(50);
  win.cancelAnimationFrame(waitingId);
  win.draw();
  assert.equal(never, 0);
  frames.release();
});

test('holding a page listens for scrolling, and a page that has just arrived may finish coming in', () => {
  const win = fakeWindow();
  let turns = 0;
  const loop = () => {
    turns++;
    win.requestAnimationFrame(loop);
  };
  const held = holdStill(asDoc(fakeDocument(win)), 60_000);
  win.requestAnimationFrame(loop);
  for (let i = 0; i < 10; i++) win.draw();
  assert.equal(turns, 10);
  held.release();
  assert.deepEqual(win.listeners, []);

  turns = 0;
  const again = holdStill(asDoc(fakeDocument(win)));
  for (let i = 0; i < 10; i++) win.draw();
  assert.equal(turns, 4);
  (win.listeners as Listener[]).find((l) => l.type === 'scroll')!.fn(new Event('scroll'));
  for (let i = 0; i < 10; i++) win.draw();
  assert.equal(turns, 14);
  again.release();
  assert.deepEqual(win.listeners, []);
});

test('old scrolling text and drawings that move by their own markup are stopped and started again', () => {
  const calls: string[] = [];
  const marquee = { localName: 'marquee', stop: () => calls.push('stop'), start: () => calls.push('start') };
  let paused = false;
  const svg = { localName: 'svg', ownerSVGElement: null, animationsPaused: () => paused, pauseAnimations: () => (paused = true), unpauseAnimations: () => (paused = false) };
  const inner = { localName: 'svg', ownerSVGElement: svg, animationsPaused: () => false, pauseAnimations: () => calls.push('inner') };
  const held = holdStill(asDoc(fakeDocument(fakeWindow(), [], [marquee, svg, inner])));
  assert.deepEqual([calls, paused], [['stop'], true]);
  held.look();
  assert.deepEqual(calls, ['stop']);
  held.release();
  assert.deepEqual([calls, paused], [['stop', 'start'], false]);
});

test('one part of a page that will not be held does not stop the rest', () => {
  const fade = animation();
  const broken = animation();
  broken.pause = () => {
    throw new Error('no');
  };
  const root = tween();
  root.pause = () => {
    throw new Error('no');
  };
  const held = holdStill(asDoc(fakeDocument(fakeWindow({ gsap: { globalTimeline: root } }), [broken, fade])));
  assert.equal(fade.playState, 'paused');
  held.release();
  assert.equal(fade.playState, 'running');
});

test('the speed of the page is tried and put back', () => {
  const fade = animation({ rate: 1 });
  const slowOne = animation({ rate: 0.5 });
  const list = [fade, slowOne];
  const root = tween();
  root.state.scale = 0.5;
  const doc = fakeDocument(fakeWindow({ gsap: { globalTimeline: root } }), list);
  const back = setSpeed(asDoc(doc), 2);
  assert.deepEqual([fade.playbackRate, slowOne.playbackRate, root.state.scale], [2, 1, 1]);
  // Motion that starts later plays at the tried speed as well.
  const late = animation({ rate: 1 });
  list.push(late);
  doc.dispatchEvent(new Event('animationstart'));
  assert.equal(late.playbackRate, 2);
  back();
  assert.deepEqual([fade.playbackRate, slowOne.playbackRate, late.playbackRate, root.state.scale], [1, 0.5, 1, 0.5]);
  // Kept within what a person can still follow.
  const fast = setSpeed(asDoc(doc), 1000);
  assert.equal(fade.playbackRate, 10);
  fast();
  const odd = setSpeed(asDoc(doc), Number.NaN);
  assert.equal(fade.playbackRate, 1);
  odd();
});

test('holding and speed carry over to the next page in the frame', () => {
  const motion = new PageMotion();
  motion.hold();
  motion.speed(0.5);
  assert.deepEqual([motion.holding, motion.rate], [true, 0.5]);
  const first = animation({ end: Infinity });
  const firstDoc = fakeDocument(fakeWindow(), [first]);
  motion.attach(asDoc(firstDoc));
  motion.attach(asDoc(firstDoc));
  assert.deepEqual([first.playState, first.calls], ['paused', ['pause']]);
  const second = animation({ end: Infinity });
  motion.attach(asDoc(fakeDocument(fakeWindow(), [second])));
  assert.equal(second.playState, 'paused');
  motion.release();
  assert.deepEqual([second.playState, second.playbackRate], ['running', 0.5]);
  motion.hold();
  motion.hold();
  assert.deepEqual(second.calls, ['pause', 'play', 'pause']);
  motion.release();
  motion.resetSpeed();
  assert.deepEqual([second.playState, second.playbackRate, motion.rate, motion.holding], ['running', 1, 1, false]);
  motion.hold();
  motion.attach(null);
  motion.release();
});

test('a held page is only read again for content that is new to it', () => {
  const node = (nodeType: number) => ({ nodeType }) as unknown as Node;
  const record = (added: Node[], removed: Node[] = [], type = 'childList') => ({ type, addedNodes: added, removedNodes: removed });
  const page = stillPage();
  // A marquee takes its first item out and puts it back at the end, over and over.
  const items = [node(1), node(1), node(1)];
  for (let turn = 0; turn < 6; turn++) assert.equal(worthReading([record([], [items[turn % 3]]), record([items[turn % 3]])], page, 1000 + turn), null);
  // A heading split into letters, or scrambled: text is rewritten and swapped, nothing new to read.
  assert.equal(worthReading([record([], [], 'characterData')], page, 2000), null);
  assert.equal(worthReading([record([node(3), node(3)], [node(3)])], page, 2000), null);
  // A part that loads late is read, after the usual short wait.
  assert.equal(worthReading([record([node(1)])], page, 10_000), 350);
  // More of it before that reading happens: the reading on its way will see it.
  assert.equal(worthReading([record([node(1)])], page, 10_100), null);
  // A script that keeps making new elements gets a reading less and less often.
  assert.equal(worthReading([record([node(1)])], page, 10_400), 1950);
  assert.equal(worthReading([record([node(1)])], page, 12_400), 3950);
  assert.equal(worthReading([record([node(1)])], page, 16_400), 7950);
  // After a long quiet the waits are short again.
  assert.equal(worthReading([record([node(1)])], page, 10_000_000), 350);
  assert.equal(worthReading([record([node(1)])], page, 10_000_400), 1950);
});
