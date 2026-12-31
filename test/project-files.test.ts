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

test('source pages win over generated copies, including large build trees', async () => {
  const generated = Object.fromEntries(Array.from({ length: 2501 }, (_, i) => ['sample/dist/' + i + '.js', html]));
  const site = await fromZip(
    zipSync(
      {
        ...generated,
        'sample/dist/index.html': html,
        'sample/src/pages/index.astro': html,
        'sample/.next/routes.js': html,
      },
      { level: 0 },
    ),
  );
  assert.deepEqual(site.pages, ['sample/src/pages/index.astro']);
  assert.equal(site.generatedCount, 2503);
  assert.equal(site.originalFolderIsBuild, false);
  assert.deepEqual(Object.keys(unzipSync(pack(site, new Map()))), site.pages);
  const standalone = await fromZip(zipSync({ 'dist/index.html': html, 'README.md': html }));
  assert.equal(standalone.originalFolderIsBuild, true);
  assert.equal(standalone.generatedCount, 0);
  const folder = await fromFolder([
    Object.assign(new File([html.slice()], 'index.html'), { webkitRelativePath: 'dist/index.html' }),
  ]);
  assert.equal(folder.originalFolderIsBuild, true);
});

test('nested routes with build folder names survive both downloads', async () => {
  for (const prefix of ['', 'example/']) {
    const source = {
      [prefix + 'src/pages/index.astro']: html,
      [prefix + 'src/pages/build/index.astro']: html,
      [prefix + 'src/content/out/help.md']: strToU8('# Keep this page'),
      [prefix + 'images/dist/icon.png']: new Uint8Array([4, 3, 2, 1]),
    };
    const site = await fromZip(zipSync({ ...source, [prefix + 'dist/index.html']: html }));
    const key = prefix + 'src/pages/build/index.astro';
    assert.ok(site.pages.includes(key));
    assert.equal(site.generatedCount, 1);
    assert.deepEqual({ ...unzipSync(pack(site, new Map())) }, source);
    const edited = strToU8(exportPage(await loadPage(site, key), ['Build a trail']));
    assert.deepEqual({ ...unzipSync(pack(site, new Map([[key, edited]]))) }, { ...source, [key]: edited });
  }
  const picked = await fromFolder(
    ['demo/pages/build/index.html', 'demo/pages/out/index.html'].map((path) =>
      Object.assign(new File([html.slice()], 'index.html'), { webkitRelativePath: path }),
    ),
  );
  assert.equal(picked.pages.length, 2);
  assert.equal(picked.generatedCount, 0);
});

import { delivery, hostingPaths, webRoot } from '../src/admin/files/delivery.ts';

test('hosting ZIP uses the public root, includes only changes and saves exact restore bytes', async () => {
  const original = await fromZip(
    zipSync({ ...folder, 'site/records.csv': strToU8('private'), 'site/.env.local': strToU8('private') }),
  );
  const latest = await fromZip(
    zipSync({ 'index.html': html, 'pic.jpg': folder['site/pic.jpg'], 'note.txt': strToU8('other work') }),
  );
  const edit = strToU8('<h1>Updated</h1>');
  const image = new Uint8Array([5, 4, 3]);
  const files = new Map([
    ['site/index.html', edit],
    ['site/pic.jpg', image],
  ]);
  const result = delivery(original, files, latest);
  assert.deepEqual({ ...unzipSync(result.update) }, { 'index.html': edit, 'pic.jpg': image });
  assert.deepEqual({ ...unzipSync(result.restore) }, { 'index.html': html, 'pic.jpg': folder['site/pic.jpg'] });
  assert.throws(() => hostingPaths(original, new Map([['site/records.csv', html]])), /original project/);
});

test('hosting updates stop on a changed home page, missing picture, hidden folder or project needing a build', async () => {
  const original = await fromZip(zipSync({ ...folder, 'site/.private/draft.html': html }));
  const edits = new Map([['site/pic.jpg', html]]);
  const moved = await fromZip(zipSync({ ...folder, 'site/index.html': strToU8('new') }));
  assert.throws(() => delivery(original, edits, moved), /doesn’t match/);
  const missing = await fromZip(zipSync({ 'index.html': html }));
  assert.throws(() => delivery(original, edits, missing), /missing/);
  assert.throws(() => hostingPaths(original, new Map([['site/.private/draft.html', html]])), /original project/);
  for (const extra of ['site/app/page.tsx', 'site/package.json', 'site/index.php']) {
    const app = await fromZip(zipSync({ ...folder, [extra]: html }));
    assert.equal(webRoot(app), undefined);
    assert.throws(() => delivery(original, edits, app), /server code or a build step/);
    assert.throws(() => hostingPaths(app, edits), /plain HTML/);
  }
});
