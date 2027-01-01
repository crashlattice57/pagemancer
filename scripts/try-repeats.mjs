// Change a footer and a menu link on every page of a small site, in Chrome, at phone and desktop width.
// Opens the built page from disk. Set PAGEMANCER_FILE_URL to check a page that is already online.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { strToU8, unzipSync, zipSync } from 'fflate';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PAGEMANCER_PLAYWRIGHT || 'playwright-core');
const address = process.env.PAGEMANCER_FILE_URL || pathToFileURL('website/out/file/index.html').href;
const browser = await chromium.launch({ channel: 'chrome' });
const old = 'Ridgeway Bakery, 12 Main Street';
const fresh = 'Ridgeway Bakery, 40 Oak Avenue';
const html = (title, body) =>
  '<!doctype html>\r\n<html lang="en"><head><title>' + title + ' | Ridgeway</title><link rel="stylesheet" href="style.css"></head>\n<body>\n<nav><a href="index.html">Home</a> <a href="about.html">About</a> <a href="contact.html">Contact</a></nav>\n' +
  body + '\n<footer><p>' + old + '</p></footer>\n</body></html>\n';
const site = {
  'index.html': strToU8(html('Home', '<h1>Fresh bread every morning</h1><img src="bread.webp" alt="Bread">')),
  'about.html': strToU8(html('Family', '<h1>Who we are</h1><p>Find us at ' + old + ', next to the park.</p>')),
  'contact.html': strToU8(html('Write to us', '<h1>Say hello</h1>')),
  'style.css': strToU8('body{font-family:Georgia}footer{color:#555}'),
  'bread.webp': new Uint8Array(readFileSync('website/static/art/sky.webp')),
};
const swap = (from, to) =>
  Object.fromEntries(
    Object.entries(site).map(([p, b]) => [p, p.endsWith('.html') ? strToU8(Buffer.from(b).toString().replace(from, to)) : b]),
  );
const footer = swap('<p>' + old + '</p>', '<p>' + fresh + '</p>');
const problems = [];
try {
  const walk = async (width) => {
    const page = await browser.newPage({ viewport: { width, height: 844 }, acceptDownloads: true });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()));
    page.on('request', (r) => /^https?:/.test(r.url()) && r.url() !== address && problems.push(r.url()));
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const row = (name) => page.locator('.word', { hasText: name });
    const zip = async (data, name = 'site.zip', label = 'Open ZIP') => {
      const [picker] = await Promise.all([page.waitForEvent('filechooser'), btn(label).click()]);
      await picker.setFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) });
    };
    const save = async (label) => {
      const [file] = await Promise.all([page.waitForEvent('download'), btn(label).click()]);
      return readFileSync(await file.path());
    };
    const look = async (name) => {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), name + ' scrolls sideways');
      if (process.env.PAGEMANCER_SHOTS)
        await page.screenshot({ path: resolve(process.env.PAGEMANCER_SHOTS, width + '-' + name + '.png') });
      if (!process.env.PAGEMANCER_FILE_URL) {
        if (!(await page.evaluate(() => !!window.axe)))
          await page.evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'));
        const found = await page.evaluate(async () =>
          (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations.map((v) => v.id),
        );
        if (found.length) problems.push(name + ' ' + found);
      }
    };
    const review = async (count) => {
      await btn('Review & save (' + count + ')').click();
      return page.locator('.change small').allTextContents();
    };

    await page.goto(address);
    await zip(zipSync(site));
    await row(old).click();
    await page.getByText('These words are also on 2 other pages: about.html, contact.html.').waitFor();
    await look('field');
    await page.getByLabel('New wording').fill(fresh);
    await btn('Apply edit').click();
    await page.getByText('These words are also on 2 other pages: about.html, contact.html.').waitFor();
    assert.ok(await btn('Change them too').evaluate((b) => {
      const r = b.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight;
    }), 'the button is on the screen without scrolling');
    await look('offer');
    await btn('Change them too').click();
    await page.getByText('Changed on 3 pages. Undo takes it all back.').waitFor();
    await page.getByText('Other text with the old words stays as it is (1)').click();
    await page.getByText('Find us at ' + old + ', next to the park.').waitFor();
    await look('changed');
    assert.deepEqual(await review(3), ['index.html', 'about.html', 'contact.html']);
    await look('review');
    assert.deepEqual({ ...unzipSync(await save('Download edited website')) }, footer);

    await btn('Undo').click();
    await btn('Review & save (0)').or(btn('Keep editing')).first().waitFor();
    assert.equal(await page.locator('.change').count(), 0);
    await page.getByText('Edit undone on 3 pages.').waitFor();
    assert.deepEqual({ ...unzipSync(await save('Download original backup')) }, site);
    await btn('Redo').click();
    assert.equal(await page.locator('.change').count(), 3);
    await page.locator('.change', { hasText: 'contact.html' }).getByRole('button', { name: 'Revert' }).click();
    assert.equal(await page.locator('.change').count(), 2);
    assert.deepEqual({ ...unzipSync(await save('Download edited website')) }, { ...footer, 'contact.html': site['contact.html'] });
    await btn('Undo').click();
    await btn('Undo').click();
    await btn('Keep editing').click();

    await page.locator('.word[data-label="Link text"]', { hasText: 'About' }).click();
    await page.getByLabel('New wording').fill('Our story');
    await btn('Apply edit').click();
    await btn('Change them too').click();
    assert.deepEqual(await review(3), ['index.html', 'about.html', 'contact.html']);
    assert.deepEqual({ ...unzipSync(await save('Download edited website')) }, swap('>About<', '>Our story<'));
    await btn('Close site').click();

    // One file and the sample have no other pages, so nothing is offered.
    await zip(site['index.html'], 'index.html', 'Open a file');
    await page.getByText(old).click();
    await page.getByLabel('New wording').fill(fresh);
    await btn('Apply edit').click();
    await btn('Review (1)').click();
    assert.deepEqual(new Uint8Array(await save('Download edited page')), footer['index.html']);
    await btn('Close file').click();
    await btn('Try a sample page').click();
    await page.getByText('Geysers, granite and sandstone').first().click();
    await page.getByLabel('New wording').fill('Parks');
    await btn('Apply edit').click();
    await btn('Review (1)').waitFor();
    await look('sample');
    page.once('dialog', (d) => d.accept());
    await btn('Close file').click();

    // A large site answers while it is being read.
    const many = Object.fromEntries(
      Array.from({ length: 400 }, (_, i) => ['p' + i + '.html', strToU8(html('Page ' + i, '<p>Text about bread.</p>'.repeat(150)))]),
    );
    await zip(zipSync(many));
    await page.getByLabel('Find words across pages').fill(old);
    await row(old).click();
    await page.getByLabel('New wording').fill(fresh);
    const from = Date.now();
    await btn('Apply edit').click();
    await btn('Change them too').click({ timeout: 30000 });
    await btn('Review & save (400)').waitFor({ timeout: 30000 });
    console.log(width, '400 pages changed in', Date.now() - from, 'ms');
    await look('large');
    await page.close();
  };
  await Promise.all([390, 1280].map(walk));
  assert.deepEqual(problems, []);
  console.log('PASS at 390 and 1280: one tap for the footer and the menu, exact files, one undo, one file and the sample.');
} finally {
  await browser.close();
}
