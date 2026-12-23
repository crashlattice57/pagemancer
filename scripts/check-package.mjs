// Exercise the archive an npm user will receive. No publishing or registry access.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import { promisify } from 'node:util';
import { npm as run, npxArchive } from './npx-archive.mjs';

/** The addresses GitHub gives the headings of a Markdown file. */
function headings(markdown) {
  const seen = new Map();
  return new Set([...markdown.matchAll(/^#{1,6} +(.+?) *#*$/gm)].map(([, text]) => {
    const slug = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').toLowerCase().replace(/[^\p{L}\p{N}_\- ]/gu, '').trim().replaceAll(' ', '-');
    const n = seen.get(slug) ?? 0;
    seen.set(slug, n + 1);
    return n ? `${slug}-${n}` : slug;
  }));
}

/** Every relative link in these Markdown files that has no file, or no heading, to land on. */
function brokenLinks(pages, files, read) {
  // Sample code can hold text that looks like a link or a heading.
  const text = file => read(file).replace(/\r\n/g, '\n').replace(/^ *(```|~~~)[^]*?^ *\1 *$/gm, '');
  const broken = [];
  for (const page of pages) {
    const prose = text(page).replace(/`[^`\n]*`/g, '');
    for (const m of prose.matchAll(/\]\(\s*<?([^)\s>]+)|^ *\[[^\]]+\]: *<?([^\s>]+)|\b(?:href|src)="([^"]+)"/gm)) {
      const link = m[1] ?? m[2] ?? m[3];
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(link)) continue;
      const [path, anchor] = link.split('#');
      const target = path ? posix.join(posix.dirname(page), decodeURIComponent(path)) : page;
      if (!files.has(target) || (anchor && !headings(text(target)).has(anchor))) broken.push(`${page}: ${link}`);
    }
  }
  return broken;
}

const scratch = mkdtempSync(join(tmpdir(), 'pagemancer-archive-'));
const root = process.cwd();
const npm = (args, cwd = root) => run(args, cwd);

/** `npx <address>` has to run what the address serves now, also for someone whose npm kept an older copy. */
async function checkNpx(archive, version) {
  const says = text => (_, folder) => writeFileSync(join(folder, 'dist/cli.mjs'), `#!/usr/bin/env node\nconsole.log(${JSON.stringify(text)})\n`);
  const [first, current, next] = ['first', 'current', 'next'].map(name => join(scratch, `npx-${name}.tgz`));
  // Releases up to 0.8.4 were served under the plain name.
  npxArchive(archive, first, (pkg, folder) => {
    says('first')(pkg, folder);
    Object.assign(pkg, { name: 'pagemancer', version: '0.8.3', bin: { pagemancer: 'dist/cli.mjs', 'site-admin': 'dist/cli.mjs' } });
  });
  npxArchive(archive, current);
  npxArchive(archive, next, (pkg, folder) => {
    says('next')(pkg, folder);
    Object.assign(pkg, { name: 'pagemancer-99-0-0', version: '99.0.0', bin: { 'pagemancer-99-0-0': 'dist/cli.mjs' } });
  });
  let served;
  const server = createServer((req, res) => {
    if (req.url === '/get') res.writeHead(302, { location: '/file.tgz', 'cache-control': 'no-cache' }).end();
    else res.writeHead(200, { 'content-type': 'application/octet-stream', 'cache-control': 'no-cache' }).end(readFileSync(served));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const get = async (file, cache) => {
    served = file;
    const { stdout } = await promisify(execFile)(process.execPath, [process.env.npm_execpath, 'exec', '--yes', '--', `http://127.0.0.1:${server.address().port}/get`, '--version'],
      { cwd: folderFor(cache), env: { ...process.env, npm_config_cache: join(scratch, cache), npm_config_update_notifier: 'false', npm_config_allow_remote: 'all' } });
    return stdout.trim();
  };
  const folderFor = name => {
    const folder = join(scratch, name + '-site');
    mkdirSync(folder, { recursive: true });
    return folder;
  };
  try {
    assert.equal(await get(first, 'kept'), 'first');
    assert((await get(current, 'kept')).startsWith(version + ' ('), 'npx ran the older copy it kept');
    assert.equal(await get(next, 'kept'), 'next');
    assert((await get(current, 'empty')).startsWith(version + ' ('), 'npx did not run on an empty cache');
  } finally {
    server.close();
  }
}

try {
  const [pkg] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', scratch]));
  const files = new Set(pkg.files.map(f => f.path));
  for (const path of ['LICENSE', 'README.md', 'CONTRIBUTING.md', 'dist/THIRD_PARTY_NOTICES.txt',
    'docs/modules.md', 'docs/setup.md', 'docs/shared-content.md', 'docs/discovery.md', 'docs/status.md']) {
    assert(files.has(path), 'Missing from the archive: ' + path);
  }
  for (const file of files) {
    assert(/^(?:dist\/|docs\/|LICENSE$|package.json$|README.md$|CONTRIBUTING.md$)/.test(file), file);
    assert(!/(?:^|\/)\.|\.(?:map|log|tgz)$|node_modules/.test(file), file);
  }
  writeFileSync(join(scratch, 'package.json'), '{"name":"pagemancer-package-check","private":true,"type":"module"}');
  npm(['install', '--offline', '--ignore-scripts', '--no-fund', '--no-audit', './' + pkg.filename], scratch);
  const installed = join(scratch, 'node_modules/pagemancer');
  const broken = brokenLinks([...files].filter(f => f.endsWith('.md')), files, f => readFileSync(join(installed, f), 'utf8'));
  assert.deepEqual(broken, [], 'Links that lead nowhere in the archive');
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8'));
  const imports = [];
  for (const [name, entry] of Object.entries(manifest.exports)) {
    assert(existsSync(join(installed, entry.default)) && existsSync(join(installed, entry.types)), name);
    imports.push('import * as mod' + imports.length + ' from ' + JSON.stringify('pagemancer' + name.slice(1)) + ';');
  }
  const consumer = imports.join('\n') + '\n' + imports.map((_, i) =>
    'if (!Object.keys(mod' + i + ').length) throw Error("Empty export");').join('\n');
  writeFileSync(join(scratch, 'consumer.mts'), consumer);
  execFileSync(process.execPath, ['--input-type=module', '-e', consumer], { cwd: scratch, stdio: 'inherit' });
  execFileSync(process.execPath, [resolve('node_modules/typescript/bin/tsc'), '--noEmit', '--strict',
    '--module', 'nodenext', '--target', 'es2022', '--types', 'node', '--typeRoots', resolve('node_modules/@types'),
    'consumer.mts'], { cwd: scratch, stdio: 'inherit' });
  // The installed command is a script for cmd on Windows, which can't be started as a program. Node runs the same file there.
  const [cli, ...entry] = process.platform === 'win32'
    ? [process.execPath, join(installed, manifest.bin.pagemancer)] : [join(scratch, 'node_modules/.bin/pagemancer')];
  const inspect = (folder, command, ...flags) => JSON.parse(execFileSync(cli, [...entry, command, folder, '--json', ...flags],
    { cwd: scratch, encoding: 'utf8' }));
  for (const [site, framework] of Object.entries({ 'static-html': 'html', 'next-app': 'next', astro: 'astro',
    'vite-react': 'vite', 'vite-vue': 'vite', sveltekit: 'sveltekit' })) {
    const check = inspect(join(root, 'fixtures', site), 'doctor');
    assert.equal(check.framework, framework);
    assert.deepEqual(check.created, []);
    assert.deepEqual(check.blockers, []);
  }
  const folder = join(scratch, 'parks');
  // Keep the samples and checkout unchanged throughout the install test.
  const { cpSync } = await import('node:fs');
  cpSync(join(root, 'fixtures/static-html/site'), folder, { recursive: true });
  assert(inspect(folder, 'setup', '--yes').created.includes('site-admin.config.json'));
  const repeat = inspect(folder, 'setup', '--yes');
  assert.deepEqual(repeat.created, []);
  assert.equal(repeat.basePath, '/pagemancer');
  assert(repeat.nextSteps.some(step => step.includes('pagemancer verify --url')));
  await checkNpx(join(scratch, pkg.filename), manifest.version);
  console.log(`Verified ${pkg.filename} • ${files.size} files • ${imports.length} entry points and types • 6 sample sites • repeat install • npx takes the newest release`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
