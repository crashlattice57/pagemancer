// Run the built editor without external services, a browser profile or real user files.
import { createRequire } from 'node:module';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { zipSync, unzipSync } from 'fflate';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PAGEMANCER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch({ channel: 'chrome' });
const temp = mkdtempSync(join(tmpdir(), 'pm-browser-'));
const pages = ['index.html', 'visit.html', 'parks.html'];
const parts = Object.fromEntries(
  pages.map((p) => [
    p,
    new Uint8Array(
      Buffer.from(readFileSync('fixtures/static-html/site/' + p, 'utf8').replaceAll('valley.svg', 'valley.webp')),
    ),
  ]),
);
parts['css/style.css'] = new Uint8Array(
  Buffer.from(
    '@import "https://outside.invalid/missing"; body.demo{background-image:url("https://outside.invalid/pic");color:rgb(6,7,8)!important}' +
      readFileSync('fixtures/static-html/site/css/style.css', 'utf8'),
  ),
);
parts['index.html'] = new Uint8Array(
  Buffer.from(
    Buffer.from(parts['index.html']).toString().replace('<body>', '<body class="demo" style="padding-top:11px">'),
  ),
);
parts['index.html'] = new Uint8Array(
  Buffer.concat([
    parts['index.html'],
    Buffer.from('<script>throw Error("Do not run")</script><img src="https://outside.invalid/test">'),
  ]),
);
mkdirSync(join(temp, 'css'));
parts['images/valley.webp'] = new Uint8Array(readFileSync('website/static/art/sky.webp'));
mkdirSync(join(temp, 'images'));
for (const [key, part] of Object.entries(parts)) writeFileSync(join(temp, key), part);
const other = new Uint8Array(readFileSync('website/static/art/islands.webp'));
const failures = [];
try {
  for (const width of [390, 768, 1440]) {
    const page = await browser.newPage({ offline: true, viewport: { width, height: 870 }, acceptDownloads: true });
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => failures.push(e.message));
    page.on('request', (r) => {
      if (/^https?:/.test(r.url())) failures.push('unexpected network request');
    });
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const file = async (button, files) => {
      const [fc] = await Promise.all([page.waitForEvent('filechooser'), button.click()]);
      await fc.setFiles(files);
    };
    const save = async (label) => {
      const [down] = await Promise.all([page.waitForEvent('download'), btn(label).click()]);
      return { ...unzipSync(readFileSync(await down.path())) };
    };
    const inspect = async (name) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' overflow');
      if (process.env.PAGEMANCER_SHOTS)
        await page.screenshot({ path: resolve(process.env.PAGEMANCER_SHOTS, width + '-' + name + '.png') });
      if (!(await page.evaluate(() => !!window.axe)))
        await page.evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
      const problems = await page.evaluate(async () =>
        (
          await window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
          })
        ).violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      );
      if (problems.length) failures.push({ width, name, problems });
    };
    const start = performance.now();
    await page.goto(pathToFileURL('website/out/file/index.html').href);
    await btn('Open ZIP').waitFor();
    const ready = performance.now();
    await inspect('start');
    if (width === 390) {
      await file(btn('Open ZIP'), { name: 'bad.zip', mimeType: 'application/zip', buffer: Buffer.from('invalid') });
      await page.getByRole('alert').waitFor();
    }
    const opened = performance.now();
    if (width === 768) await file(btn('Open website folder'), temp);
    else
      await file(btn('Open ZIP'), {
        name: 'site.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(zipSync(parts)),
      });
    const heading = page.getByRole('button', { name: /Geysers, granite and sandstone/ });
    await heading.first().waitFor();
    console.log(width, 'load ms', Math.round(ready - start), 'import ms', Math.round(performance.now() - opened));
    await inspect('project');
    await page.getByLabel('Find words across pages').fill('Geysers');
    await heading.first().click();
    await page.getByLabel('New wording').fill('A guide to the parks');
    await inspect('edit');
    await btn('Apply edit').click();
    assert.equal(await page.getByLabel('Find words across pages').inputValue(), '');
    await page.getByText('Edit applied.').waitFor();
    await btn('Undo').click();
    await btn('Redo').click();
    await btn('Preview page').click();
    const preview = page.frameLocator('iframe');
    await preview.getByText('A guide to the parks').waitFor();
    assert.equal(await preview.locator('script, a[href], img[src^="http"]').count(), 0);
    assert.ok(
      await preview
        .locator('img')
        .first()
        .evaluate((el) => el.src.startsWith('data:image/webp')),
    );
    assert.equal(
      await preview.locator('body').evaluate((el) => getComputedStyle(el).backgroundColor),
      'rgb(250, 247, 237)',
    );
    assert.deepEqual(
      await preview
        .locator('body')
        .evaluate((el) => [
          getComputedStyle(el).color,
          getComputedStyle(el).paddingTop,
          getComputedStyle(el).backgroundImage,
        ]),
      ['rgb(6, 7, 8)', '11px', 'none'],
    );
    await btn('Back to editing').click();
    await page.getByLabel('Find words across pages').fill('Before you go');
    await btn('visit.html').click();
    await page.getByRole('button', { name: /Before you go/ }).waitFor();
    await btn('Pictures').click();
    await file(page.getByRole('button', { name: /Replace picture/ }), resolve('website/static/art/islands.webp'));
    await btn('Review & save (2)').click();
    await page.getByText(/keeps its old description/).waitFor();
    await inspect('review');
    await btn('Prepare hosting update').click();
    const currentZip = (data) =>
      file(btn('Check current ZIP'), {
        name: 'current.zip',
        mimeType: 'application/zip',
        buffer: Buffer.from(zipSync(data)),
      });
    await currentZip({ ...parts, 'index.html': new Uint8Array([48]) });
    await page.getByRole('alert').waitFor();
    assert.equal(await btn('Download update files').count(), 0);
    await currentZip({ ...parts, 'private.csv': new Uint8Array([12, 13]) });
    await page.getByText(/The files match/).waitFor();
    assert.equal(await btn('Download update files').isEnabled(), false);
    const restore = await save('Download restore files');
    assert.deepEqual(restore, { 'index.html': parts['index.html'], 'images/valley.webp': parts['images/valley.webp'] });
    await page.getByRole('checkbox').check();
    await inspect('hosting');
    const patch = await save('Download update files');
    assert.deepEqual(Object.keys(patch).sort(), ['images/valley.webp', 'index.html']);
    assert.deepEqual({ ...parts, ...patch, ...restore }, parts);
    await btn('Back to review').click();
    const original = await save('Download original backup');
    assert.deepEqual(original, parts);
    const result = await save('Download edited website');
    assert.deepEqual(result, {
      ...parts,
      'index.html': new Uint8Array(
        Buffer.from(
          Buffer.from(parts['index.html']).toString().replace('Geysers, granite and sandstone', 'A guide to the parks'),
        ),
      ),
      'images/valley.webp': other,
    });
    assert.deepEqual({ ...parts, ...patch }, result);
    await btn('Close site').click();
    await btn('Open ZIP').waitFor();
    await page.close();
  }
  assert.deepEqual(failures, []);
  console.log(
    'PASS 3 widths, 15 automated accessibility scans, changed files only, stale site rejected, restore, undo/redo, selective changes, exact backup and zero HTTP requests.',
  );
} finally {
  await browser.close();
  rmSync(temp, { recursive: true, force: true });
}
