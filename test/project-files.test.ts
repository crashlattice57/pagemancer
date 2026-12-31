import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, unzipSync, strToU8 } from 'fflate';
import { fromZip, fromFolder, loadPage, pack } from '../src/admin/files/archive.ts';
import { exportPage } from '../src/admin/files/document.ts';

const html = strToU8('\uFEFF<h1>A heading</h1>\r\n');
const folder = {
  'site/index.html': html,
  'site/style.css': strToU8('body{}'),
  'site/pic.jpg': new Uint8Array([3, 9, 1]),
};
for (const level of [0, 6] as const)
  test('website ZIP exact backup and selective changes, compression ' + level, async () => {
    const site = await fromZip(zipSync({ ...folder, 'site/.env': html, 'site/.git/config': html }, { level }));
    assert.equal(site.ignored, 2);
    assert.equal(site.kind, 'HTML');
    assert.deepEqual(site.photos, ['site/pic.jpg']);
    assert.deepEqual({ ...unzipSync(pack(site, new Map())) }, folder);
    const page = await loadPage(site, site.pages[0]);
    const updated = strToU8(exportPage(page, ['Changed']));
    const edited = pack(site, new Map([['site/index.html', updated]]));
    assert.deepEqual({ ...unzipSync(edited) }, { ...folder, 'site/index.html': strToU8('\uFEFF<h1>Changed</h1>\r\n') });
    assert.deepEqual({ ...unzipSync(pack(site, new Map())) }, folder);
  });
test('folder import preserves nested files and detects page types', async () => {
  const file = Object.assign(new File([html.slice()], 'index.astro'), {
    webkitRelativePath: 'example/src/pages/index.astro',
  });
  const site = await fromFolder([file]);
  assert.deepEqual(site.pages, ['src/pages/index.astro']);
  assert.equal(site.kind, 'Astro');
});
test('corruption, duplicate paths, unsupported files and unsafe paths stop import', async () => {
  for (const path of [
    '../x',
    '/x',
    'a\\b',
    'a/../b',
    'NUL',
    'a/.',
    'constructor',
    'site/INDEX.HTML',
    'site/index.html/sub',
  ]) {
    await assert.rejects(fromZip(zipSync({ ...folder, [path]: html })));
  }
  await assert.rejects(fromZip(zipSync({ 'test.css': html })), /No editable/);
  await assert.rejects(fromZip(new Uint8Array(2)), /damaged/);
  const corrupt = zipSync(folder, { level: 0 });
  corrupt[48] ^= 42;
  await assert.rejects(fromZip(corrupt), /damaged/);
});
test('bounds apply before decompressing untrusted content', async () => {
  const data = zipSync({ 'index.html': html });
  const view = new DataView(data.buffer);
  const central = view.getUint32(data.length - 6, true);
  view.setUint32(central + 24, 80 * 1024 * 1024, true);
  await assert.rejects(fromZip(data), /smaller/);
  view.setUint32(central + 24, 1, true);
  await assert.rejects(fromZip(data), /damaged/);
  view.setUint32(central + 24, html.length, true);
  view.setUint32(central + 38, 0xa0000000, true);
  await assert.rejects(fromZip(data), /damaged/);
});
