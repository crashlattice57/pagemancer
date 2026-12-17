import assert from 'node:assert/strict';
import test from 'node:test';
import { inlineImageSource, LiveEditor, type LiveHost } from '../src/admin/editor/live-editor.ts';
import { indexFile } from '../src/engine/live-index.ts';

test('an inlined image needs one description and a public address on that exact tag', () => {
  const index = (content: string, path = 'src/Page.vue') => indexFile({ path, content });
  const tag = '<img alt="Pine trees" class="wide" src="/img/pines.svg" />';
  const entries = index('<img src="/other.png">' + tag);
  assert.equal(entries[inlineImageSource(entries, 'Pine trees')!].text, '/img/pines.svg');
  assert.equal(inlineImageSource([...entries, ...index(tag, 'src/Other.svelte')], 'Pine trees'), null);
  for (const html of [
    tag + tag,
    '<img alt="Pine trees"><img src="/other.png">',
    '<img alt="Pine trees" :src="photo">',
    '<img alt="Pine trees" src="//other.test/photo.png">',
    '<img alt="Pine trees" src="/first.png" src="/second.png">',
  ]) assert.equal(inlineImageSource(index(html), 'Pine trees'), null);
  assert.equal(inlineImageSource(index(tag), ''), null);
});

test('changing a live link updates the mounted frame and clears the previous selection', (t) => {
  const win = Object.assign(new EventTarget(), { location: { hash: '' }, setInterval });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  t.after(() => Reflect.deleteProperty(globalThis, 'window'));
  const frame = Object.assign(new EventTarget(), { src: '/' });
  let cleared = 0;
  const editor = new LiveEditor(frame as unknown as HTMLIFrameElement, {
    onPick(p) { assert.equal(p, null); cleared++; },
  } as LiveHost);
  t.after(() => editor.destroy());
  const navigate = (hash: string) => {
    win.location.hash = hash;
    win.dispatchEvent(new Event('hashchange'));
  };
  navigate('#/live/%2Fvisit');
  assert.equal(frame.src, '/visit');
  for (const hash of ['#/history', '#/live/%2F%2Fother.test', '#/live/%ZZ']) navigate(hash);
  assert.equal(cleared, 1);
  editor.destroy();
  navigate('#/live/%2Fparks');
  assert.equal(frame.src, '/visit');
});

/** A frame and a window, as far as opening a page needs them. */
function mounted(t: { after(fn: () => void): void }, host: Partial<LiveHost> = {}, view?: { location: Record<string, string> }) {
  const ticks: (() => void)[] = [];
  const win = Object.assign(new EventTarget(), { location: { hash: '' }, setInterval: (fn: () => void) => (ticks.push(fn), 0), setTimeout: () => 0 });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: win });
  const frame = Object.assign(new EventTarget(), { src: '', contentWindow: view });
  const editor = new LiveEditor(frame as unknown as HTMLIFrameElement, { onPick() {}, ...host } as LiveHost);
  t.after(() => {
    editor.destroy();
    Reflect.deleteProperty(globalThis, 'window');
  });
  return { editor, frame, win, tick: () => ticks.forEach((fn) => fn()) };
}

test('the editing frame only ever opens an address on this site', (t) => {
  const { editor, frame } = mounted(t);
  for (const bad of ['javascript:alert(1)', '//evil.example', '/\\evil.example', 'data:text/html,x', 'https://evil.example/', ' /x', '/\t/evil.example', '/\n/evil.example', '']) {
    frame.src = 'unset';
    editor.open(bad);
    assert.equal(frame.src, '/', `${JSON.stringify(bad)} opens the home page`);
  }
  for (const good of ['/', '/visit', '/parks/zion?tab=1', '/a b']) {
    editor.open(good);
    assert.equal(frame.src, good);
  }
});

test('a page that is not published yet cannot point the frame somewhere else either', (t) => {
  const asked: string[] = [];
  const { editor, frame } = mounted(t, { frameFor: (to) => (asked.push(to), to === '/new' ? 'javascript:alert(1)' : '/copied-from') });
  editor.open('/new');
  assert.equal(frame.src, '/');
  editor.open('/other');
  assert.equal(frame.src, '/copied-from');
  editor.open('javascript:alert(2)');
  assert.deepEqual(asked, ['/new', '/other', '/'], 'what is asked about is already an address on this site');
});

test('an empty frame is never read as a page called "Blank"', (t) => {
  const seen: string[] = [];
  // What a browser reports for a frame that has not loaded anything yet.
  const view = { location: { protocol: 'about:', pathname: 'blank', search: '', href: 'about:blank' } };
  const { editor, tick } = mounted(t, { onLocation: (u) => seen.push(u) }, view);
  editor.open('/visit');
  tick();
  assert.deepEqual(seen, [], 'nothing is named until the page is there');
  view.location = { protocol: 'http:', pathname: '/visit', search: '?tab=1', href: 'http://site.test/visit?tab=1' };
  tick();
  assert.deepEqual(seen, ['/visit?tab=1']);
});

test('a page chosen for editing is opened after the site\'s files are brought up to date, and only the last one chosen', async (t) => {
  const answers: (() => void)[] = [];
  const asked: string[] = [];
  const was = new Map(['location', 'fetch', 'localStorage'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  define('location', { href: 'http://site.test/pagemancer/', origin: 'http://site.test', host: 'site.test' });
  define('localStorage', { getItem: () => null });
  define('fetch', (url: string) => new Promise((ok) => {
    asked.push(url);
    answers.push(() => ok(new Response('{}')));
  }));
  t.after(() => was.forEach((d, k) => (d ? Object.defineProperty(globalThis, k, d) : Reflect.deleteProperty(globalThis, k))));
  let syncing: () => Promise<void> | null = () => null;
  const { editor, frame, win } = mounted(t, { before: () => syncing() });
  const api = await import('../src/admin/api.ts');
  syncing = api.syncing;

  editor.open('/straight-from-an-address');
  assert.equal(frame.src, '/straight-from-an-address', 'nothing to wait for');

  const pressed = api.syncOnPress();
  editor.open('/visit');
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(asked, ['/pagemancer/api/sync']);
  assert.equal(frame.src, '/straight-from-an-address', 'the old page is not read again meanwhile');
  win.location.hash = '#/live/%2Fparks';
  win.dispatchEvent(new Event('hashchange'));
  answers[0]();
  await pressed;
  await new Promise((r) => setTimeout(r));
  assert.equal(frame.src, '/parks', 'the page chosen last');
  assert.equal(api.syncing(), null);

  // Closed while it waits: the frame is left alone.
  const now = Date.now;
  t.after(() => (Date.now = now));
  Date.now = () => now() + 10_001;
  const second = api.syncOnPress();
  editor.open('/late');
  editor.destroy();
  await new Promise((r) => setTimeout(r));
  answers[1]();
  await second;
  await new Promise((r) => setTimeout(r));
  assert.equal(frame.src, '/parks');
});

test('a link to the editor names a page on this site or the home page, whatever it holds', async () => {
  const { pageFromHash } = await import('../src/admin/editor/live-editor.ts');
  assert.equal(pageFromHash('#/live/%2Fvisit%3Ftab%3D1'), '/visit?tab=1');
  assert.equal(pageFromHash('/live/%2Fparks'), '/parks');
  for (const bad of ['#/live/javascript%3Aalert(1)', '#/live/javascript:alert(1)', '#/live/%2F%2Fevil.example', '#/live/%2F%5Cevil.example', '#/live/data%3Atext%2Fhtml%2Cx', '#/live/%ZZ', '#/live/']) {
    assert.equal(pageFromHash(bad), '/', bad);
  }
});
