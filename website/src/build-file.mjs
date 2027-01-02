import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

// The online and downloaded copies are the same file. No analytics, scripts from a CDN or remote assets.
export async function buildFile(root, out, mark) {
  const file = p => readFileSync(join(root,p), 'utf8');
  const data = (p,type) => 'data:' + type + ';base64,' + readFileSync(join(root,p)).toString('base64');
  const css = file('src/file.css').replace('@HAT@', data('static/art/hat-340.webp','image/webp'))
    .replace('@INTER@', data('static/fonts/inter.woff2','font/woff2')).replace('@GRENZE@', data('src/grenze-file.woff2','font/woff2'))
    // Only the logo and the heading use this font, so the page carries just their letters.
    .replace('@CAPITALS@', data('src/grenze-file-capitals.woff2','font/woff2'));
  const result = await build({
    absWorkingDir: resolve(root, '..'), entryPoints: ['src/admin/files/app.tsx'], write: false, bundle: true, minify: true,
    jsx:'automatic', jsxImportSource:'preact', platform:'browser', format:'iife', target:'es2022', metafile:true,
    define:{ SAMPLE: JSON.stringify(file('../fixtures/static-html/site/index.html')), SAMPLE_CSS: JSON.stringify(file('../fixtures/static-html/site/css/style.css')),
      SAMPLE_PICTURE: JSON.stringify(data('../fixtures/static-html/site/images/valley.svg','image/svg+xml')), 'process.env.NODE_ENV':'"production"' },
  });
  const js = result.outputFiles[0].text.replace(/\r\n/g,'\n');
  if (/<\/script/i.test(js)) throw new Error('The file editor bundle must be safe to embed in HTML.');
  const digest = createHash('sha256').update(js).digest('base64');
  const packages = new Set(Object.keys(result.metafile.inputs).map(f=>f.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean));
  const licenses = ['../LICENSE','../src/admin/fonts/LICENSE-Inter.txt','static/fonts/LICENSE-Grenze-Gotisch.txt',
    ...[...packages].sort().map(name => '../node_modules/'+name+'/LICENSE')].map(p=>file(p)).join('\n\n')
    .replaceAll('&','&amp;').replaceAll('<','&lt;');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'">
<meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="data:,"><title>Edit your website | Pagemancer</title><meta name="description" content="Open your website’s folder or ZIP, change the words and pictures and download the edited copy. Your files stay on your device.">
<style>${css}</style></head><body>
<header><div class="brand">${mark} Pagemancer<small>On this device</small></div></header>
<div id="app"></div><noscript>Open this file in a browser with JavaScript enabled to edit your page.</noscript>
<footer><a href="https://pagemancer.com" target="_blank" rel="noreferrer">Pagemancer</a><a href="https://mooreiq.ai" target="_blank" rel="noreferrer">Powered by Moore IQ</a>
<details><summary>Licenses</summary><pre>${licenses}</pre></details></footer>
<script>${js}</script></body></html>`;
  mkdirSync(join(out,'file'),{recursive:true});
  writeFileSync(join(out,'file/index.html'),html);
}
