// Package an existing build without a network request. Run from the checkout with Node and zip.
import { cpSync, mkdirSync, mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const dir = mkdtempSync(join(tmpdir(), 'pagemancer-desktop-'));
try {
  const app = join(dir, 'Pagemancer');
  cpSync('scripts/desktop', app, { recursive: true });
  const win = join(app, 'Open Pagemancer.cmd');
  writeFileSync(win, readFileSync(win, 'utf8').replace(/\r?\n/g, '\r\n'));
  cpSync('website/out/file/index.html', join(app, 'Edit offline.html'));
  for (const f of ['LICENSE', 'dist/THIRD_PARTY_NOTICES.txt', 'dist/cli.mjs']) cpSync(f, join(app, f));
  for (const file of ['index.html', 'parks.html', 'visit.html', 'css', 'images']) {
    cpSync(join('fixtures/static-html/site', file), join(app, 'Three Parks', file), { recursive: true });
  }
  execFileSync('zip', ['-qr', 'desktop.zip', 'Pagemancer'], { cwd: dir });
  mkdirSync('release', { recursive: true });
  cpSync(join(dir, 'desktop.zip'), resolve('release/pagemancer-desktop-preview.zip'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
