// Browser check of the real file editor. Serve nothing. Open the built page from disk in two offline sessions.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)(process.env.PAGEMANCER_PLAYWRIGHT || 'playwright-core');
const browser = await chromium.launch(process.env.PAGEMANCER_CHROME ? { executablePath: process.env.PAGEMANCER_CHROME } : { channel: 'chrome' });
const errors = [];
const shots = process.env.PAGEMANCER_SHOTS;
const button = (p,name) => p.getByRole('button',{ name, exact:true });
const snap = async (page,name) => {
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),true);
  if (shots) await page.screenshot({ path: resolve(shots,name+'.png') });
};
async function session(width) {
  const page = await browser.newPage({viewport:{width,height:820},acceptDownloads:true,offline:true});
  page.setDefaultTimeout(10000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('request',r=>{if (/^https?:/.test(r.url())) errors.push(r.url());});
  page.on('console',m=>{if(m.type()==='error') errors.push(m.text());});
  await page.goto(pathToFileURL('website/out/file/index.html').href);
  await button(page,'Open a file').waitFor();
  return page;
}
async function choose(page, label, name, buffer) {
  const [picker] = await Promise.all([page.waitForEvent('filechooser'),button(page,label).click()]);
  await picker.setFiles({ name, mimeType:'application/octet-stream', buffer });
}
async function download(page,label) {
  const [file] = await Promise.all([page.waitForEvent('download'),button(page,label).click()]);
  return { name:file.suggestedFilename(), data:readFileSync(await file.path()) };
}
try {
  const publisher = await session(1280);
  const client = await session(390);
  await snap(publisher,'entry-desktop'); await snap(client,'entry-phone');
  const path = 'page.tsx';
  const input = readFileSync('fixtures/next-app/app/page.tsx');
  await choose(publisher,'Open a file',path,input);
  await publisher.getByText('Work with someone else').click();
  const words = await download(publisher,'Download wording sheet');
  assert.doesNotMatch(words.data.toString(), /import Link|<h1>|\/images\/valley\.svg/);
  await choose(client,'Open a file',words.name,words.data);
  const before = 'Geysers, granite and sandstone', after = 'Geysers and red rock';
  await client.getByLabel('Find wording').fill('Geysers');
  await client.getByText(before,{exact:true}).click();
  await client.getByRole('textbox',{ name:'New wording' }).fill(after);
  await button(client,'Apply edit').click();
  await button(client,'Undo').click();
  assert.ok(await client.getByText(before,{exact:true}).isVisible());
  await button(client,'Redo').click();
  await button(client,'Review (1)').click();
  await snap(client,'review-phone');
  const returned = await download(client,'Download updated sheet');
  await choose(publisher,'Review a returned sheet',returned.name,returned.data);
  await publisher.getByText(/The original file matches/).waitFor();
  await snap(publisher,'matched-desktop');
  const output = await download(publisher,'Download edited page');
  assert.equal(output.name,path);
  assert.deepEqual(output.data,Buffer.from(input.toString().replace(before, after)));
  await button(publisher,'Close file').click();
  assert.equal(await publisher.locator('input[type=file]').evaluateAll(els => els.reduce((n, el) => n + el.files.length, 0)),0);
  assert.equal(await publisher.getByText(after,{exact:true}).count(),0);
  await choose(publisher,'Open a file',returned.name,returned.data);
  await choose(publisher,'Match with original file',path,Buffer.concat([input,Buffer.from(' ')]));
  await publisher.getByText(/older version/).waitFor();
  assert.equal(await button(publisher,'Download edited page').count(),0);
  await choose(publisher,'Match with original file',path,input);
  await button(publisher,'Download edited page').waitFor();
  await button(publisher,'Close file').click();
  await button(publisher,'Try a sample page').click();
  await publisher.frameLocator('iframe').getByText(before,{exact:true}).click();
  await publisher.getByRole('textbox',{name:'New wording'}).fill(after);
  await button(publisher,'Apply edit').click();
  await button(publisher,'Review (1)').click();
  const sample = await download(publisher,'Download edited page');
  assert.equal(sample.data.toString(),readFileSync('fixtures/static-html/site/index.html','utf8').replace(before,after));
  assert.deepEqual(errors,[]);
  console.log('PASS offline desktop and phone: share, search, edit, undo, redo, review, return sheet, match, exact TSX and HTML downloads, stale source rejected, zero HTTP requests.');
} finally {await browser.close();}
