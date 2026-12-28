import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { newerRelease } from '../src/cli/newer.ts';
import { self } from '../src/cli/self.ts';
import { nodeTooOld, NODE_FLOOR, packagesInstalled, workspaceSites } from '../src/cli/site.ts';

// The command line as a person runs it. PAGEMANCER_CLI points these tests at another copy of it, built or source.
const GIVEN = process.env.PAGEMANCER_CLI || 'src/cli/main.ts';
const ENTRY = [...(GIVEN.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), resolve(GIVEN)];
const SETTINGS = 'site-admin.config.json';

function temp(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'pm-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A small HTML site, with its sign-ins kept in a folder of their own. */
function htmlSite(t: TestContext, settings?: string): { dir: string; data: string } {
  const dir = temp(t);
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  if (settings !== undefined) writeFileSync(join(dir, SETTINGS), settings);
  return { dir, data: temp(t) };
}

function cli(args: string[], o: { data?: string; cwd?: string; env?: Record<string, string> } = {}) {
  const r = spawnSync(process.execPath, [...ENTRY, ...args], {
    encoding: 'utf8', cwd: o.cwd, timeout: 120_000,
    env: { ...process.env, ...(o.data ? { SITE_ADMIN_DATA_DIR: o.data } : {}), ...o.env },
  });
  return { status: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}

/** No failure shows where in the program it happened. */
function plain(text: string) {
  assert.doesNotMatch(text, /^\s+at .+:\d+/m, text);
  assert.doesNotMatch(text, /node:internal|Error:/, text);
}

test('a mistyped command or folder gets one line, and help can show one command', () => {
  const wrong = cli(['sevre']);
  assert.equal(wrong.status, 1);
  assert.equal(wrong.err.trim(), '"sevre" is not a command or a folder here. Run pagemancer help to see the commands.');
  assert.equal(wrong.out, '');

  const all = cli(['help']);
  assert.equal(all.status, 0);
  for (const piece of ['pagemancer start [folder]', 'pagemancer help [command]', 'pagemancer version', '--host 127.0.0.1', '--force', '--live-url', '--root site', '--name', 'Print the result for a script']) {
    assert.ok(all.out.includes(piece), `help does not mention ${piece}`);
  }

  for (const args of [['help', 'serve'], ['serve', '--help']]) {
    const one = cli(args);
    assert.equal(one.status, 0);
    assert.match(one.out, /pagemancer serve \[folder\]/);
    assert.match(one.out, /--live-url/);
    assert.doesNotMatch(one.out, /pagemancer (setup|invite|hub)/);
  }
  const none = cli(['help', 'sevre']);
  assert.equal(none.status, 1);
  assert.match(none.err, /"sevre" is not a command\./);
});

test('started with npx, every command it names can be typed as shown', t => {
  const { dir } = htmlSite(t);
  const bin = join(temp(t), 'node_modules', '.bin');
  mkdirSync(bin, { recursive: true });
  const link = join(bin, GIVEN.endsWith('.ts') ? 'pagemancer.ts' : 'pagemancer.mjs');
  symlinkSync(ENTRY.at(-1)!, link);
  const npx = (...args: string[]) => {
    const r = spawnSync(process.execPath, [...ENTRY.slice(0, -1), link, ...args], { encoding: 'utf8', timeout: 120_000 });
    return r.stdout + r.stderr;
  };
  const bare = /(?<!npx |\/)\bpagemancer [[<a-z-]/;
  for (const args of [['help'], ['help', 'serve'], ['doctor', '--help'], ['sevre'], ['help', 'sevre'], ['serve', dir, '--prot', '1'], ['verify'], ['init', dir]]) {
    const said = npx(...args);
    assert.match(said, /npx pagemancer /, args.join(' '));
    assert.doesNotMatch(said, bare, args.join(' '));
  }
  assert.match(npx('help'), /^  npx pagemancer \[folder\] /m);
});

test('version shows the release number and the build', () => {
  const r = cli(['version']);
  const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
  assert.equal(r.status, 0);
  assert.match(r.out.trim(), /^\d+\.\d+\.\d+ \([0-9a-f]{10}\)$/);
  assert.ok(r.out.startsWith(version + ' ('), r.out);
});

test('version names a newer release and the command that gets it', async () => {
  const github = (tag: string) => (async () => new Response(null, { status: 302, headers: { location: 'https://github.com/crashlattice57/pagemancer/releases/tag/v' + tag } })) as typeof fetch;
  const npx = ['', 'home', '.npm', '_npx', '1a', 'node_modules', '.bin', 'pagemancer-0-8-5'].join(sep);
  const site = ['', 'site', 'node_modules', '.bin', 'pagemancer'].join(sep);
  assert.equal(await newerRelease('0.8.5', npx, github('0.8.10')), 'Version 0.8.10 is out. Get it with: npx pagemancer@latest');
  assert.equal(await newerRelease('0.8.5', site, github('0.9.0')), 'Version 0.9.0 is out. Get it with: npm install pagemancer@latest');
  assert.equal(await newerRelease('0.8.5', site, github('0.8.5')), '');
  assert.equal(await newerRelease('0.10.0', site, github('0.9.9')), '');
  assert.equal(await newerRelease('0.8.5', site, async () => { throw new Error('offline'); }), '');
});

test('the next command to run is one npm 12 accepts', () => {
  const run = (...path: string[]) => self(['', ...path].join(sep));
  assert.equal(run('home', '.npm', '_npx', '1a', 'node_modules', '.bin', 'pagemancer'), 'npx pagemancer');
  assert.equal(run('home', '.npm', '_npx', '1a', 'node_modules', '.bin', 'pagemancer-0-8-9'), 'npx pagemancer');
  assert.equal(run('site', 'node_modules', '.bin', 'pagemancer'), 'npx pagemancer');
  assert.equal(run('usr', 'local', 'bin', 'pagemancer'), 'pagemancer');
});

test('Node.js that is too old is named, and the floor matches the package', () => {
  assert.equal(nodeTooOld('18.20.8'), `Pagemancer needs Node.js ${NODE_FLOOR} or newer. This is 18.20.8.`);
  assert.equal(nodeTooOld(`${NODE_FLOOR}.0.0`), '');
  assert.equal(nodeTooOld('24.11.0'), '');
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).engines.node, `>=${NODE_FLOOR}`);
});

test('every command refuses a folder that is not there or holds no site', t => {
  const empty = temp(t);
  const data = temp(t);
  for (const args of [['serve', 'no-such-folder'], ['code', 'no-such-folder'], ['init', 'no-such-folder'], ['invite', 'ada@example.invalid', 'no-such-folder'],
    ['reset', 'ada@example.invalid', 'no-such-folder'], ['check', 'no-such-folder'], ['doctor', 'no-such-folder'], ['start', 'no-such-folder']]) {
    const r = cli(args, { data });
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.err.trim(), 'There is no folder named no-such-folder here.', args.join(' '));
    plain(r.all);
  }
  for (const args of [['serve', empty], ['code', empty], ['init', empty], ['invite', 'ada@example.invalid', empty], ['reset', 'ada@example.invalid', empty]]) {
    const r = cli(args, { data });
    assert.equal(r.status, 1, args.join(' '));
    assert.match(r.err, /^No website found in this folder\./, args.join(' '));
  }
  // Nothing was written for the folder without a site, and no sign-ins were started for it.
  assert.deepEqual(readdirSync(empty), []);
  assert.deepEqual(readdirSync(data), []);
});

test('check refuses a folder with no site in it, and still explains itself for a site built from code', t => {
  const empty = temp(t);
  const none = cli(['check', empty]);
  assert.equal(none.status, 1);
  assert.match(none.err, /^No website found in this folder\./);
  assert.equal(none.out, '');
  plain(none.all);
  assert.deepEqual(readdirSync(empty), []);

  const code = cli(['check', resolve('fixtures/next-app')]);
  assert.equal(code.status, 0);
  assert.match(code.out, /^No HTML pages in .+ For a site built from code, run "pagemancer serve --proxy <address of the running site>"\.\n$/);

  const pages = cli(['check', htmlSite(t).dir]);
  assert.equal(pages.status, 0);
  assert.match(pages.out, /^1 of 1 pages can be edited exactly, with \d+ pieces? of text to click on\.\n$/);
});

test('check passes a page that starts with a byte order mark', t => {
  const page = '<!doctype html><html><head><title>Three Parks</title></head><body><h1>Three Parks</h1><p>Open every day</p></body></html>\n';
  const { dir } = htmlSite(t);
  writeFileSync(join(dir, 'index.html'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(page)]));
  writeFileSync(join(dir, 'about.html'), page);
  const marked = cli(['check', dir]);
  assert.equal(marked.status, 0, marked.all);
  assert.doesNotMatch(marked.all, /needs a look/);
  assert.match(marked.out, /^2 of 2 pages can be edited exactly/m);
  // A page that really does not come back the same is still named.
  writeFileSync(join(dir, 'index.html'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(page.replace('<p>Open every day</p>', '<p>Open <b>every day</p>'))]));
  const before = cli(['check', dir]);
  writeFileSync(join(dir, 'index.html'), page.replace('<p>Open every day</p>', '<p>Open <b>every day</p>'));
  const same = cli(['check', dir]);
  assert.equal(before.status, same.status, 'the mark makes no difference to the result');
  assert.equal(before.out, same.out);
});

test('init writes settings for a site it recognises and the result passes its own check', t => {
  const { dir, data } = htmlSite(t);
  const made = cli(['init', dir], { data });
  assert.equal(made.status, 0, made.err);
  assert.equal(JSON.parse(readFileSync(join(dir, SETTINGS), 'utf8')).basePath, '/pagemancer');
  const code = cli(['code', dir], { data });
  assert.equal(code.status, 0, code.err);
  assert.match(code.out.trim(), /^[0-9a-f]{16}$/);
});

test('a slip in the settings file stops with the name of the setting', t => {
  const cases: [string, RegExp | string][] = [
    ['{"basPath":"/pagemancer"}', 'site-admin.config.json: "basPath" is not a setting. Did you mean "basePath"? See docs/settings.md.'],
    ['{"storage":{"type":"gitlab"}}', 'site-admin.config.json: "storage.type" must be "local" or "github". See docs/settings.md.'],
    ['{"frobnicate":true}', 'site-admin.config.json: "frobnicate" is not a setting. See docs/settings.md.'],
    ['{"cleanUrls":"yes"}', 'site-admin.config.json: "cleanUrls" must be true or false. See docs/settings.md.'],
    ['{"collections":[{"template":"x"}]}', /^site-admin\.config\.json: "collections\[0\]" must be a group with a "name"/],
    ['["basePath"]', /^site-admin\.config\.json: the settings must be one group between \{ and \}\. See docs\/settings\.md\.$/],
    ['{"basePath": "/pagemancer",}', /^site-admin\.config\.json is not valid JSON\..* See docs\/settings\.md\.$/],
  ];
  for (const [n, [body, want]] of cases.entries()) {
    const { dir, data } = htmlSite(t, body);
    // Every command that reads the file gives the same answer. The first two slips are tried on all of them.
    const commands = [['code', dir], ['serve', dir, '--port', '1'], ['check', dir], ['doctor', dir], ['start', dir, '--no-open'], ['invite', 'ada@example.invalid', dir]];
    for (const args of n < 2 || n === cases.length - 1 ? commands : commands.slice(0, 1)) {
      const r = cli(args, { data });
      assert.equal(r.status, 1, `${args[0]} with ${body}: ${r.all}`);
      if (typeof want === 'string') assert.equal(r.err.trim(), want, args[0]);
      else assert.match(r.err.trim(), want, args[0]);
      plain(r.all);
      // What the file holds is never repeated.
      assert.doesNotMatch(r.all, /Unexpected token|position \d+/, r.all);
    }
    assert.deepEqual(readdirSync(data), [], 'no sign-in data is made for settings that were refused');
  }
});

test('notes in the settings file and every documented setting are accepted', t => {
  const { dir, data } = htmlSite(t, JSON.stringify({
    $schema: './settings.schema.json', _comment: 'Kept by the studio',
    siteName: 'Three Parks', root: '.', pages: ['**/*.html'], exclude: ['footer.html'], collections: [{ name: 'Blog posts', dir: 'post', template: '' }],
    mediaDir: 'images', mediaExtraDirs: ['files'], cleanUrls: true, liveUrl: 'https://parks.example.invalid', sitemap: false, basePath: '/pagemancer',
    storage: { type: 'local', remote: 'origin', branch: 'main' }, state: { type: 'file' }, editor: { structure: false, pages: true, seo: true, media: true },
    brand: { name: 'Studio', url: 'https://studio.example.invalid', logo: '', accent: '#336699', supportEmail: 'help@studio.example.invalid' },
    blockInEditor: ['plausible.io'], webhook: '', allowedOrigins: ['https://www.parks.example.invalid'],
  }));
  const r = cli(['code', dir], { data });
  assert.equal(r.status, 0, r.err);
  assert.match(r.out.trim(), /^[0-9a-f]{16}$/);
});

test('an option a command does not have is named, with the one it resembles', t => {
  const { dir, data } = htmlSite(t);
  const cases: [string[], string][] = [
    [['serve', dir, '--prot', '4999'], 'Unknown option --prot. Did you mean --port? Run pagemancer help serve to see the choices.'],
    [['serve', dir, '--serve-sit'], 'Unknown option --serve-sit. Did you mean --serve-site? Run pagemancer help serve to see the choices.'],
    [['hub', dir, '--hots', '0.0.0.0'], 'Unknown option --hots. Did you mean --host? Run pagemancer help hub to see the choices.'],
    [['invite', 'ada@example.invalid', dir, '--owenr'], 'Unknown option --owenr. Did you mean --owner? Run pagemancer help invite to see the choices.'],
    [['reset', 'ada@example.invalid', dir, '--owner'], 'Unknown option --owner. Run pagemancer help reset to see the choices.'],
    [['code', dir, '--json'], 'Unknown option --json. Run pagemancer help code to see the choices.'],
    [['init', dir, '--froce'], 'Unknown option --froce. Did you mean --force? Run pagemancer help init to see the choices.'],
    [['check', dir, '--fix'], 'Unknown option --fix. Run pagemancer help check to see the choices.'],
    [['shell', dir, '--hubb', 'https://admin.example.invalid/pagemancer'], 'Unknown option --hubb. Did you mean --hub? Run pagemancer help shell to see the choices.'],
    [['setup', dir, '--storge', 'local'], 'Unknown option --storge. Did you mean --storage? Run pagemancer help setup to see the choices.'],
    [['start', dir, '--prot', '4999'], 'Unknown option --prot. Did you mean --port? Run pagemancer help start to see the choices.'],
    [['serve', dir, '--port', 'abc'], 'Give --port a number, such as 4700.'],
    [['hub', dir, '--port', 'abc'], 'Give --port a number, such as 4700.'],
    [['serve', dir, '--proxy', 'localhost:3000'], 'Give --proxy the address of your running site, such as http://localhost:3000.'],
    [['invite', dir], `"${dir}" is not an email address. Give the email address first, then the site folder.`],
    [['reset', 'ada-at-example', dir], '"ada-at-example" is not an email address. Give the email address first, then the site folder.'],
  ];
  for (const [args, want] of cases) {
    const r = cli(args, { data });
    assert.equal(r.status, 1, args.join(' ') + r.all);
    assert.equal(r.err.trim(), want, args.join(' '));
  }
  assert.equal(existsSync(join(dir, SETTINGS)), false);
  assert.deepEqual(readdirSync(data), []);
});

test('a busy port and a system error are said in plain words', async t => {
  const { dir, data } = htmlSite(t);
  const taken = createServer();
  await new Promise<void>(ok => taken.listen(0, '127.0.0.1', ok));
  t.after(() => taken.close());
  const port = (taken.address() as { port: number }).port;
  const busy = cli(['serve', dir, '--port', String(port)], { data });
  assert.equal(busy.status, 1);
  assert.equal(busy.err.trim(), `Port ${port} is in use. Choose another with --port.`);

  // The folder for sign-ins is a file, so the system refuses to make anything inside it.
  const file = join(temp(t), 'not-a-folder');
  writeFileSync(file, '');
  const broken = cli(['code', dir], { data: join(file, 'data') });
  assert.equal(broken.status, 1);
  assert.match(broken.err, /^That did not work: /);
  plain(broken.all);
  const debug = cli(['code', dir], { data: join(file, 'data'), env: { PAGEMANCER_DEBUG: '1' } });
  assert.match(debug.err, /^\s+at /m, 'the full error is there when asked for');
});

test('serve runs a site it was given, on the port it was given', async t => {
  const { dir, data } = htmlSite(t);
  const probe = createServer();
  await new Promise<void>(ok => probe.listen(0, '127.0.0.1', ok));
  const port = (probe.address() as { port: number }).port;
  await new Promise(ok => probe.close(ok));
  const child = spawn(process.execPath, [...ENTRY, 'serve', dir, '--serve-site', '--port', String(port)], { env: { ...process.env, SITE_ADMIN_DATA_DIR: data } });
  t.after(() => child.kill('SIGKILL'));
  let out = '';
  child.stdout.on('data', c => (out += c));
  child.stderr.on('data', c => (out += c));
  for (let i = 0; i < 600 && !/setup code/.test(out) && child.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
  assert.match(out, new RegExp(`is running: http://127\\.0\\.0\\.1:${port}/pagemancer`), out);
  assert.match(await (await fetch(`http://127.0.0.1:${port}/`)).text(), /Three Parks/);
});

test('a workspace names the folders that hold a site, and finds packages installed above', t => {
  const root = temp(t);
  const data = temp(t);
  writeFileSync(join(root, 'package.json'), '{"private":true,"workspaces":["apps/*","sites/*"]}');
  for (const [folder, pkg] of [['apps/web', '{"devDependencies":{"vite":"*"}}'], ['apps/api', '{"dependencies":{"express":"*"}}'], ['apps/docs', '{"dependencies":{"astro":"*"}}']]) {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'package.json'), pkg);
  }
  mkdirSync(join(root, 'sites/landing'), { recursive: true });
  writeFileSync(join(root, 'sites/landing/index.html'), '<html></html>');
  assert.deepEqual(workspaceSites(root), ['apps/docs', 'apps/web', 'sites/landing']);
  const want = 'This folder holds several projects. Run this inside the one with your website, for example: apps/docs, apps/web, sites/landing';
  for (const args of [['start', root, '--no-open'], ['serve', root], ['code', root], ['init', root]]) {
    const r = cli(args, { data });
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.err.trim(), want, args.join(' '));
  }
  const doctor = cli(['doctor', root], { data });
  assert.equal(doctor.status, 1);
  assert.ok(doctor.out.includes('Fix       ' + want), doctor.out);

  const pnpm = temp(t);
  writeFileSync(join(pnpm, 'pnpm-workspace.yaml'), "packages:\n  - 'sites/*'\n  - \"!sites/old\"\ncatalog:\n  - nothing\n");
  writeFileSync(join(pnpm, 'package.json'), '{"private":true}');
  mkdirSync(join(pnpm, 'sites/shop'), { recursive: true });
  writeFileSync(join(pnpm, 'sites/shop/package.json'), '{"dependencies":{"next":"*"}}');
  assert.deepEqual(workspaceSites(pnpm), ['sites/shop']);

  // Packages installed at the top of the workspace count for the site inside it.
  const scratch = temp(t);
  mkdirSync(join(scratch, 'apps/web'), { recursive: true });
  mkdirSync(join(scratch, 'node_modules'));
  assert.equal(packagesInstalled(join(scratch, 'apps/web')), true);
  writeFileSync(join(pnpm, '.pnp.cjs'), '');
  assert.equal(packagesInstalled(join(pnpm, 'sites/shop')), true);
});
