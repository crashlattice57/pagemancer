/** The page the admin starts from brings its own tab icon, so a browser has no reason to ask the site for one. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { markSvg } from '../src/admin/brand.ts';
import { shellHtml } from '../src/server/app.ts';
import { normalizeConfig } from '../src/server/config.ts';

test('the admin page declares its own tab icon in its head, as a picture carried in the page itself', () => {
  const shell = shellHtml(normalizeConfig({ siteName: 'Three Parks', basePath: '/edit' }), 'v1');
  const head = shell.slice(0, shell.indexOf('</head>'));
  const icon = /<link rel="icon" type="image\/svg\+xml" href="([^"]+)">/.exec(head)?.[1];
  assert.ok(icon, 'a browser that finds an icon in the head never asks for /favicon.ico');
  assert.ok(icon.startsWith('data:image/svg+xml,'), 'nothing is fetched for it');
  assert.equal(decodeURIComponent(icon.slice('data:image/svg+xml,'.length)), markSvg(), 'the wizard hat mark');
  assert.ok(!/favicon\.ico/.test(shell));
});
