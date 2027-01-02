/**
 * The design dials of one editing frame, run without a browser: which dials a page gets, what a
 * change does to the page at once and to the unpublished work a moment later, and what a tap finds.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { themeVariables, type ThemeVariable } from '../src/engine/theme.ts';
import { el, page, rule, sheet, type FakePage } from './fake-page.ts';

// ---------------------------------------------------------------- a browser, as far as the admin needs one

const store = new Map<string, string>();
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
define('window', globalThis);
(globalThis as unknown as { __SA__: unknown }).__SA__ = { base: '/pagemancer', api: '/pagemancer/api' };
define('location', { host: 'site.test', href: 'http://site.test/pagemancer/', origin: 'http://site.test', hash: '' });
define('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
define('indexedDB', {
  open: () => {
    const r: { error?: unknown; onerror?: () => void } = {};
    queueMicrotask(() => {
      r.error = new Error('no database here');
      r.onerror?.();
    });
    return r;
  },
});

const { DesignSession } = await import('../src/admin/design-session.ts');
const { draftWithValue } = await import('../src/admin/theme-store.ts');
type Draft = import('../src/admin/store.ts').Draft;
type DesignHost = import('../src/admin/design-session.ts').DesignHost;

const CSS = `:root {
  --brand: #153d35;
  --accent: #924024;
  --radius: 1rem;
  --motion-time: 300ms;
  --lift: 0 2px 8px rgba(0, 0, 0, .2);
  --heading-font: Georgia, serif;
}
.button { background: var(--brand) }
`;
const PAGE = '<!doctype html><html><head><style>:root { --ink: #222222; }</style></head><body><h1>Old Faithful</h1></body></html>';

/** Everything the session asks of the world outside, kept where the test can see it. */
function world() {
  const w = {
    css: CSS,
    drafts: {} as Record<string, Draft>,
    thrown: 0,
    saved: [] as string[],
    said: [] as string[],
    refuse: '',
    offline: false,
    time: 10_000,
  };
  const host: DesignHost = {
    load: async () => {
      if (w.offline) throw new Error('offline');
      return { head: 'abc', variables: [...themeVariables({ path: 'src/style.css', content: w.css }), ...themeVariables({ path: 'index.html', content: PAGE })] };
    },
    save: async (v, value) => {
      if (w.refuse) return w.refuse;
      w.saved.push(`${v.name}=${value}`);
      const draft = draftWithValue({ path: v.file, content: w.css, sha: 'sha' }, w.drafts[v.file], v, value);
      const next = { ...w.drafts, [v.file]: draft };
      if (draft.content === draft.baseContent) delete next[v.file];
      w.drafts = next;
      return null;
    },
    drafts: () => w.drafts,
    discards: () => w.thrown,
    say: (text) => void w.said.push(text),
    named: (word) => (word === 'tomato' ? '#ff6347' : null),
    now: () => w.time,
  };
  return { w, host };
}

/** A page with a heading and a button, and a browser that works each property out from the value a variable was last given. */
function parks(): { p: FakePage; button: Element; tried: () => string; pageHas: Record<string, string> } {
  const button = el('a', { class: 'button' });
  const p = page(
    [el('h1'), button],
    [
      sheet([
        rule(':root', '--brand: #153d35; --accent: #924024; --radius: 1rem; --motion-time: 300ms; --lift: 0 2px 8px rgba(0, 0, 0, .2); --heading-font: Georgia, serif;'),
        rule('h1', 'font-family: var(--heading-font); box-shadow: var(--lift);'),
        rule('.button', 'background: var(--brand); border-radius: var(--radius); transition: background var(--motion-time);'),
        rule('.button:hover', 'background: var(--accent);'),
      ]),
    ],
  );
  /** What the site itself has for a value, as it would after a publish reached the page. */
  const pageHas: Record<string, string> = {};
  const ours = () => p.head.children.filter((e) => e.hasAttribute('data-sa-ui') && !(e as unknown as { disabled?: boolean }).disabled);
  const tried = () => ours().filter((e) => e.hasAttribute('data-sa-theme')).map((e) => e.textContent).join('');
  const last = (name: string): string => {
    const found = [...ours().map((e) => e.textContent).join('').matchAll(new RegExp(name + ':\\s*([^!}]+)', 'g'))].pop();
    return found ? found[1].trim() : pageHas[name] ?? 'own';
  };
  p.computed = (e, drawn, prop) => {
    if (drawn) return prop === 'content' ? 'none' : '';
    if (prop.startsWith('--')) return last(prop);
    if (e.localName === 'a' && prop === 'background') return last('--brand');
    if (e.localName === 'a' && prop === 'border-radius') return last('--radius');
    if (e.localName === 'h1' && prop === 'font-family') return last('--heading-font');
    if (e.localName === 'h1' && prop === 'box-shadow') return last('--lift');
    return '';
  };
  return { p, button: button as unknown as Element, tried, pageHas };
}

async function opened() {
  const { w, host } = world();
  const s = new DesignSession(host);
  const site = parks();
  await s.load();
  s.attach(site.p.doc);
  s.setOpen(true);
  s.readPage();
  const dial = (name: string): ThemeVariable => s.dials.find((d) => d.name === name)!.variable;
  return { w, s, ...site, dial };
}

test('a page gets a dial for each design value it shows that a dial can be made for', async () => {
  const { s } = await opened();
  assert.equal(s.state, 'ready');
  // A value in a page's own style block is changed through that page, so only the stylesheet's are here.
  assert.deepEqual([...new Set(s.variables.map((v) => v.file))], ['src/style.css']);
  // No dial for the color the button only has while it is pointed at, for a shadow, or for a font
  // with nothing else on the page to turn it to.
  assert.deepEqual(s.dials.map((d) => `${d.tab}: ${d.name} (${d.control})`), ['colors: Brand (color)', 'buttons: Corners (range)', 'motion: Motion time (range)']);
  assert.equal(s.pageRead, true);
  s.destroy();
});

test('a change shows on the page at once and is kept a moment later', async () => {
  const { w, s, tried, dial } = await opened();
  const brand = dial('Brand');
  let told = 0;
  s.subscribe(() => told++);
  assert.equal(s.change(brand, ' #224466 '), null);
  // On the page before anything is saved, with the page's own easing off while it is dragged.
  assert.equal(tried(), '*,*::before,*::after{transition:none!important}\n:root{--brand: #224466 !important}');
  assert.deepEqual([s.valueOf(brand), s.changed(brand), w.saved.length, told], ['#224466', true, 0, 1]);
  // Dragged on before the first value was kept: only where it ended up is saved.
  s.change(brand, '#335577');
  await s.flush();
  assert.deepEqual(w.saved, ['--brand=#335577']);
  assert.equal(tried(), ':root{--brand: #335577 !important}');
  assert.deepEqual([s.valueOf(brand), s.changed(brand)], ['#335577', true]);
  // A value that could carry more than a value is turned down with a sentence, and the page keeps what it had.
  assert.match(s.change(brand, 'red; } body { display: none') ?? '', /\w/);
  assert.equal(tried(), ':root{--brand: #335577 !important}');
  s.destroy();
});

test('the page can be seen as it is published, and a dial can be put back', async () => {
  const { w, s, tried, dial } = await opened();
  const brand = dial('Brand');
  const radius = dial('Corners');
  s.change(brand, '#335577', true);
  s.change(radius, '0.5rem', true);
  await s.flush();
  s.before(true);
  assert.deepEqual([tried(), s.showing], ['', 'before']);
  // What the dials hold is not lost while the published page is looked at.
  assert.equal(s.valueOf(brand), '#335577');
  s.before(false);
  assert.equal(tried(), ':root{--brand: #335577 !important}\n:root{--radius: 0.5rem !important}');
  s.reset(brand);
  await s.flush();
  assert.deepEqual([s.valueOf(brand), s.changed(brand), s.changed(radius)], ['#153d35', false, true]);
  assert.equal(tried(), ':root{--radius: 0.5rem !important}');
  assert.equal(w.saved.at(-1), '--brand=#153d35');
  s.reset(radius);
  await s.flush();
  assert.deepEqual([Object.keys(w.drafts).length, tried()], [0, '']);
  s.destroy();
});

test('a published value stays on the page until the site itself shows it', async () => {
  const { w, s, tried, pageHas, dial } = await opened();
  s.change(dial('Corners'), '0.5rem', true);
  await s.flush();
  // Published: the unpublished work is gone, and the files now hold the value.
  w.drafts = {};
  s.sync();
  assert.equal(tried(), ':root{--radius: 0.5rem !important}');
  w.css = CSS.replace('--radius: 1rem', '--radius: 0.5rem');
  await s.load();
  assert.equal(s.variables.find((v) => v.name === '--radius')!.value, '0.5rem');
  // The page in the frame has not caught up yet, so the value is still laid over it.
  s.settle();
  assert.equal(tried(), ':root{--radius: 0.5rem !important}');
  pageHas['--radius'] = '.5rem';
  s.settle();
  assert.equal(tried(), '');
  s.destroy();
});

test('unpublished work thrown away elsewhere leaves the page as published', async () => {
  const { w, s, tried, dial } = await opened();
  const brand = dial('Brand');
  s.change(brand, '#335577', true);
  await s.flush();
  w.drafts = {};
  w.thrown++;
  s.sync();
  assert.deepEqual([tried(), s.changed(brand), s.valueOf(brand)], ['', false, '#153d35']);
  s.destroy();
});

test('a change that could not be kept is said, and the page goes back', async () => {
  const { w, s, tried, dial } = await opened();
  w.refuse = 'This file has other unpublished changes in the way. Publish or discard them, then make the change once more.';
  s.change(dial('Brand'), '#335577', true);
  await s.flush();
  assert.deepEqual(w.said, [w.refuse]);
  assert.deepEqual([tried(), s.changed(dial('Brand'))], ['', false]);
  s.destroy();
});

test('a tap on the page finds the dials that change the thing, and says what it is', async () => {
  const { s, button, p } = await opened();
  const tap = s.tap(button);
  assert.equal(tap.label, 'Button');
  assert.deepEqual(tap.ids.map((id) => s.dials.find((d) => d.id === id)!.name), ['Brand', 'Corners', 'Motion time']);
  assert.equal(tap.tab, 'colors');
  // The same thing tapped twice is two taps, so the strip answers both.
  assert.equal(s.tap(button).turn, tap.turn + 1);
  const heading = s.tap(p.body.querySelector('h1')! as unknown as Element);
  assert.deepEqual([heading.label, heading.ids, heading.tab], ['Heading', [], null]);
  s.untap();
  assert.equal(s.tapped, null);
  // Another page arrives in the frame: what was tapped belonged to the one before.
  s.tap(button);
  s.attach(parks().p.doc);
  assert.deepEqual([s.tapped, s.dials.length, s.pageRead], [null, 0, false]);
  s.destroy();
});

test('a site with nothing to adjust, and one whose design could not be read', async () => {
  const bare = world();
  bare.w.css = 'h1 { color: #153d35 }';
  const none = new DesignSession(bare.host);
  await none.load();
  assert.deepEqual([none.state, none.variables.length], ['ready', 0]);
  none.destroy();
  const down = world();
  down.w.offline = true;
  const failed = new DesignSession(down.host);
  await failed.load();
  assert.equal(failed.state, 'failed');
  // Trying again once the connection is back reads it.
  down.w.offline = false;
  await failed.load();
  assert.deepEqual([failed.state, failed.variables.length > 0], ['ready', true]);
  failed.destroy();
});

test('the note for the history says a design change for what it is', async () => {
  const { describe } = await import('../src/admin/publish.ts');
  assert.equal(describe(['src/style.css'], [], 0), 'Change the design');
  assert.equal(describe(['index.html', 'src/style.css'], [], 0), 'Edit the home page, change the design');
  // Wording alone reads as it always has.
  assert.equal(describe(['index.html'], [], 0), 'Edit the home page');
});
