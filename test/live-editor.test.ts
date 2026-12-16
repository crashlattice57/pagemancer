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
