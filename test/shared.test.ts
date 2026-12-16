import assert from 'node:assert/strict';
import test from 'node:test';
import { patchLandmark, sharedEdits } from '../src/engine/shared.ts';

const footer = (prefix: string, tagline: string, extra = '') => `<footer class="f">
    <p>${tagline}</p>
    <a href="${prefix}index.html">Home</a>
    <a href="${prefix}about.html">About</a>${extra}
  </footer>`;

test('shared: a wording change reaches a page whose links differ', () => {
  const edits = sharedEdits(footer('', 'Old line'), footer('', 'New line'));
  const deep = `<body>\n  <main>x</main>\n  ${footer('../', 'Old line')}\n</body>`;
  const out = patchLandmark(deep, 'footer', edits);
  assert.equal(out, `<body>\n  <main>x</main>\n  ${footer('../', 'New line')}\n</body>`);
});

test('shared: an added line lands next to its neighbour', () => {
  const before = footer('', 'Line');
  const after = before.replace('<p>Line</p>\n', '<p>Line</p>\n    <p>Second</p>\n');
  const deep = `<div>${footer('../', 'Line')}</div>`;
  const out = patchLandmark(deep, 'footer', sharedEdits(before, after));
  assert.ok(out && out.includes('<p>Line</p>\n    <p>Second</p>\n    <a href="../index.html">'));
});

test('shared: refuses when the line is not there or is there twice', () => {
  const edits = sharedEdits(footer('', 'Old line'), footer('', 'New line'));
  assert.equal(patchLandmark(`<footer>\n<p>Different</p>\n</footer>`, 'footer', edits), null);
  assert.equal(patchLandmark(`<footer>\n<p>Old line</p>\n<p>Old line</p>\n</footer>`, 'footer', edits), null);
  assert.equal(patchLandmark(`<p>Old line</p>`, 'footer', edits), null);
  assert.equal(patchLandmark(`<footer>\n<p>Old line</p>\n</footer><footer>\n<p>Old line</p>\n</footer>`, 'footer', edits), null);
});

test('shared: a change to a link line does not touch pages with other paths', () => {
  const before = footer('', 'Line');
  const after = before.replace('>About<', '>About us<');
  assert.equal(patchLandmark(`<div>${footer('../', 'Line')}</div>`, 'footer', sharedEdits(before, after)), null);
});
