import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, type IncomingMessage } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { asks, setupLink } from '../src/admin/setup-link.ts';
import { installed, packageManager } from '../src/cli/site.ts';
import { addressIn, devCommand, networkWarning } from '../src/cli/start.ts';

// The command line as a person runs it. PAGEMANCER_CLI points these tests at another copy of it, built or source.
const GIVEN = process.env.PAGEMANCER_CLI || 'src/cli/main.ts';
const ENTRY = [...(GIVEN.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), resolve(GIVEN)];

const windows = process.platform === 'win32';
// On Windows, kill() ends a program at once, so it never hears Ctrl+C. There the program is told over a message instead.
const LISTEN = ['--import', 'data:text/javascript,process.on("message",s=>process.emit(s));process.channel.unref()'];

/** Start the command line as a person would, in a way that Ctrl+C can be sent to it. */
function start(args: string[], env: Record<string, string>) {
  return spawn(process.execPath, [...(windows ? LISTEN : []), ...ENTRY, ...args], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe', ...(windows ? ['ipc' as const] : [])] });
}

/** Ctrl+C. */
function interrupt(cli: ChildProcess) {
  if (windows) cli.send('SIGINT');
  else cli.kill('SIGINT');
}

test('the address is found in what common dev servers print', () => {
  assert.deepEqual(addressIn('  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m'), { url: 'http://localhost:5173', sure: true });
  assert.deepEqual(addressIn('   - Local:        http://localhost:3001'), { url: 'http://localhost:3001', sure: true });
  assert.deepEqual(addressIn('Server at http://0.0.0.0:8080/'), { url: 'http://localhost:8080', sure: false });
  assert.equal(addressIn('  - Network:      http://192.168.1.4:3001'), null);
});

test('the project\'s own package manager and script start the site', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.equal(devCommand(dir), null);
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"dev":"vite"}}');
  assert.deepEqual(devCommand(dir), { cmd: 'npm', args: ['run', 'dev'], script: 'dev' });
  writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
  assert.equal(devCommand(dir)!.cmd, 'pnpm');
  writeFileSync(join(dir, 'package.json'), '{"packageManager":"evil; rm","scripts":{"start":"node ."}}');
  assert.deepEqual(devCommand(dir), { cmd: 'pnpm', args: ['run', 'start'], script: 'start' });
});

test('a project with two lock files starts with the package manager this computer has', t => {
  // What Lovable exports: a lock file for Bun and one for npm, and a README that says npm.
  const dir = mkdtempSync(join(tmpdir(), 'pm-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"dev":"vite"}}');
  writeFileSync(join(dir, 'bun.lockb'), '');
  writeFileSync(join(dir, 'package-lock.json'), '{}');
  assert.equal(devCommand(dir, (cmd) => cmd !== 'bun')!.cmd, 'npm', 'no Bun here, and the npm lock file is there too');
  assert.equal(devCommand(dir, () => true)!.cmd, 'bun', 'with Bun here it stays the first choice');
  // The real check, by the folders this computer looks for programs in.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), '');
  writeFileSync(join(bin, 'npm.cmd'), '');
  assert.equal(packageManager(dir, '', (cmd) => installed(cmd, { PATH: bin })), 'npm');
  const path = process.env.PATH;
  process.env.PATH = bin;
  try {
    assert.equal(devCommand(dir)!.cmd, 'npm', 'the plain call asks this computer the same way');
  } finally {
    process.env.PATH = path;
  }
  writeFileSync(join(bin, 'bun'), '');
  writeFileSync(join(bin, 'bun.exe'), '');
  assert.equal(packageManager(dir, '', (cmd) => installed(cmd, { PATH: bin })), 'bun');
  rmSync(join(dir, 'package-lock.json'));
  assert.equal(devCommand(dir, () => false)!.cmd, 'bun', 'the only lock file still decides, so the message can name what is missing');
  writeFileSync(join(dir, 'package.json'), '{"packageManager":"bun@1.2.0","scripts":{"dev":"vite"}}');
  writeFileSync(join(dir, 'package-lock.json'), '{}');
  assert.equal(devCommand(dir, () => false)!.cmd, 'bun', 'what package.json names is never second-guessed');
});

test('one command starts the site and the editor, writes nothing to the site, and stops both', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-start-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'src/a.tsx'), 'export default () => <p>Hello there</p>;');
  writeFileSync(join(dir, 'server.js'), "require('http').createServer((q,r)=>r.end('site here')).listen(0,'127.0.0.1',function(){console.log('Local: http://127.0.0.1:'+this.address().port+'/')})");
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"dev":"node server.js --port 59873"},"devDependencies":{"vite":"*"}}');
  const before = readdirSync(dir);
  const cli = start([dir, '--no-open', '--port', '59874'], { SITE_ADMIN_DATA_DIR: data });
  let out = '';
  cli.stdout!.on('data', c => (out += c));
  cli.stderr!.on('data', c => (out += c));
  const end = new Promise(done => cli.on('exit', done));
  t.after(() => cli.kill('SIGKILL'));
  for (let i = 0; i < 600 && !/Ctrl\+C/.test(out) && cli.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
  const code = /#\/setup\/(\w+)\?/.exec(out)?.[1];
  assert.ok(code, out);
  const site = /Running\s+(\S+)/.exec(out)![1];
  assert.equal(await (await fetch('http://127.0.0.1:59874/')).text(), 'site here');
  const made = await fetch('http://127.0.0.1:59874/pagemancer/api/setup', { method: 'POST', headers: { 'x-site-admin': '1' }, body: JSON.stringify({ code, name: 'A', email: 'a@example.invalid', password: 'long-enough-1' }) });
  assert.equal(made.status, 200);
  assert.deepEqual(readdirSync(dir), before);
  assert.equal(existsSync(join(dir, 'site-admin.config.json')), false);
  interrupt(cli);
  await end;
  await new Promise(r => setTimeout(r, 300));
  await assert.rejects(fetch(site));
});

test('a folder without a site gets a plain answer', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-start-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const r = spawnSync(process.execPath, [...ENTRY, dir], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No website found/);
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const pidIn = (file: string) => () => (existsSync(file) ? Number(readFileSync(file, 'utf8')) || 0 : 0);

/** A port nothing is using right now. */
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(ok => probe.listen(0, '127.0.0.1', ok));
  const port = (probe.address() as { port: number }).port;
  await new Promise(ok => probe.close(ok));
  return port;
}

/** A project whose "dev" script runs the given program in place of a real dev server. */
async function project(t: test.TestContext, program: string, pkg: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'pm-stop-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'src/a.tsx'), 'export default () => <p>Hello there</p>;');
  writeFileSync(join(dir, 'site.js'), program);
  // The port in the script is where the editor expects the site, and nothing answers there.
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: `node site.js --port ${await freePort()}` }, devDependencies: { vite: '*' }, ...pkg }));
  // Whatever a failed test leaves running is ended, so a failure never leaves a server behind.
  t.after(() => {
    for (const file of ['pid', 'leader']) {
      const pid = pidIn(join(dir, file))();
      const pgid = file === 'leader' ? pid : pid && groupOf(pid);
      try {
        if (windows && pid) process.kill(pid, 'SIGKILL');
        else if (pgid > 1) process.kill(-pgid, 'SIGKILL');
      } catch {
        /* nothing left */
      }
    }
  });
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  return { dir, data, port: await freePort() };
}

function run(t: test.TestContext, args: string[], env: Record<string, string>) {
  const cli = start(args, env);
  const state = { out: '', cli, done: new Promise<{ code: number | null; signal: string | null }>(ok => cli.on('exit', (code, signal) => ok({ code, signal }))) };
  cli.stdout!.on('data', c => (state.out += c));
  cli.stderr!.on('data', c => (state.out += c));
  t.after(() => cli.kill('SIGKILL'));
  return state;
}

/** Wait, without a fixed pause, until something is true. A loaded machine gets a full minute. */
async function until<T>(what: () => T | undefined | false | null | '', why: () => string, within = 60_000): Promise<T> {
  for (const end = Date.now() + within; ; await sleep(50)) {
    const got = what();
    if (got) return got;
    if (Date.now() > end) assert.fail(why());
  }
}

/** The process group a running process belongs to. Windows has no groups, so there it is the process itself. */
function groupOf(pid: number): number {
  if (windows) return pid;
  return Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
}

/** Every process still in a group, leaving out ones that have ended and only wait to be collected. */
function inGroup(pgid: number): string[] {
  if (windows) {
    try {
      process.kill(pgid, 0);
      return [String(pgid)];
    } catch {
      return [];
    }
  }
  return spawnSync('ps', ['-eo', 'pid=,pgid=,stat=,args='], { encoding: 'utf8' }).stdout.split('\n').filter(line => {
    const m = /^\s*\d+\s+(\d+)\s+(\S+)/.exec(line);
    return !!m && Number(m[1]) === pgid && !m[2].startsWith('Z');
  });
}

/** Passes once nothing of the group is left. */
async function assertGroupGone(pgid: number) {
  assert.ok(pgid > 1, 'the site was started in a group of its own');
  let left = inGroup(pgid);
  for (const end = Date.now() + 20_000; left.length && Date.now() < end; left = inGroup(pgid)) await sleep(100);
  assert.deepEqual(left, [], 'processes of the site were left running');
}

test('Ctrl+C while the site is still starting stops the site too', async t => {
  // Runs, but never opens an address, so the editor keeps waiting for it.
  const { dir, data, port } = await project(t, "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000);");
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  const pid = await until(pidIn(join(dir, 'pid')), () => 'the site was never started: ' + cli.out);
  const pgid = groupOf(pid);
  assert.doesNotMatch(cli.out, /Editor/, 'the site is not ready, so the editor has not started');
  interrupt(cli.cli);
  assert.deepEqual(await cli.done, { code: 0, signal: null }, cli.out);
  await assertGroupGone(pgid);
  assert.doesNotMatch(cli.out, /did not start/, 'stopping on purpose is not reported as a failure');
});

test('a server left behind by a package manager that has already ended is stopped', { skip: windows && 'Windows has no process groups, so a server whose starter has ended cannot be traced back to it' }, async t => {
  const { dir, data, port } = await project(t, "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000);");
  // Stands in for a package manager: starts the server in its own group, then ends while the server runs on.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\necho $$ > leader\n"${process.execPath}" site.js &\nwhile [ ! -s pid ]; do sleep 0.1; done\nexit 0\n`);
  chmodSync(join(bin, 'npm'), 0o755);
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data, PATH: bin + ':' + process.env.PATH });
  const { code } = await cli.done;
  const pgid = pidIn(join(dir, 'leader'))();
  const pid = pidIn(join(dir, 'pid'))();
  assert.ok(pid && pgid && pid !== pgid, 'the stand-in started a server of its own: ' + cli.out);
  assert.equal(code, 1, cli.out);
  assert.match(cli.out, /The site did not start with "npm run dev"\. It stopped with code 0\./);
  await assertGroupGone(pgid);
});

test('a site that ignores the request to stop is ended anyway', async t => {
  const { dir, data, port } = await project(t, "for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});\n"
    + "require('http').createServer((q, r) => r.end('site here')).listen(0, '127.0.0.1', function () { require('fs').writeFileSync('pid', String(process.pid)); console.log('Local: http://127.0.0.1:' + this.address().port + '/'); });");
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  const site = /Running\s+(\S+)/.exec(cli.out)?.[1];
  assert.ok(site, cli.out);
  assert.equal(await (await fetch(site)).text(), 'site here');
  const pgid = groupOf(pidIn(join(dir, 'pid'))());
  interrupt(cli.cli);
  assert.deepEqual(await cli.done, { code: 0, signal: null }, cli.out);
  await assertGroupGone(pgid);
  await assert.rejects(fetch(site));
});

test('an editor that cannot start after the site did says why, and stops the site', async t => {
  const { dir, data } = await project(t, "require('http').createServer((q, r) => r.end('site here')).listen(0, '127.0.0.1', function () { require('fs').writeFileSync('pid', String(process.pid)); console.log('Local: http://127.0.0.1:' + this.address().port + '/'); });");
  // The port asked for is taken by something else.
  const taken = createServer();
  await new Promise<void>(ok => taken.listen(0, '127.0.0.1', ok));
  t.after(() => taken.close());
  const port = (taken.address() as { port: number }).port;
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  const { code } = await cli.done;
  const pid = pidIn(join(dir, 'pid'))();
  assert.ok(pid, 'the site was started: ' + cli.out);
  assert.match(cli.out, /Running\s+http:/, cli.out);
  assert.equal(code, 1, cli.out);
  assert.ok(cli.out.trimEnd().endsWith(`Port ${port} is in use. Choose another with --port.`), cli.out);
  assert.doesNotMatch(cli.out, /The site stopped/, 'stopping the site on purpose is not what went wrong');
  assert.doesNotMatch(cli.out, /Editor /);
  await sleep(200);
  if (windows) assert.deepEqual(inGroup(pid), [], 'the site was left running');
  else assert.deepEqual(spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim().replace(/^Z.*/, ''), '', 'the site was left running');
});

test('--port is checked before the site is started', async t => {
  const { dir, data } = await project(t, "require('fs').writeFileSync('started', ''); require('http').createServer((q, r) => r.end('site here')).listen(0, '127.0.0.1', function () { console.log('Local: http://127.0.0.1:' + this.address().port + '/'); });");
  const r = spawnSync(process.execPath, [...ENTRY, dir, '--no-open', '--port', 'abc'], { encoding: 'utf8', env: { ...process.env, SITE_ADMIN_DATA_DIR: data }, timeout: 150_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim(), 'Give --port a number, such as 4700.');
  assert.equal(existsSync(join(dir, 'started')), false, 'the site was started before the mistake was reported');
});

test('a package manager that is not installed is named', async t => {
  const { dir, data, port } = await project(t, '', { packageManager: 'bun@1.2.0' });
  // Git is there, bun is not.
  let bin = join(dir, 'bin');
  mkdirSync(bin);
  if (windows) bin = [dirname(spawnSync('where', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]), join(process.env.SystemRoot!, 'System32')].join(delimiter);
  else symlinkSync(realpathSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()), join(bin, 'git'));
  const r = spawnSync(process.execPath, [...ENTRY, dir, '--no-open', '--port', String(port)], { encoding: 'utf8', env: { ...process.env, SITE_ADMIN_DATA_DIR: data, PATH: bin }, timeout: 150_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim(), 'bun is not installed. Install it, or start the site yourself and add --proxy with its address.');
});

test('pages that a build step writes get a warning, and the editor still opens', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-built-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist/index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
  const cli = run(t, [dir, '--no-open', '--port', String(await freePort())], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  assert.match(cli.out, /Check     These pages look like they are made by a build step\. Edits made here are replaced the next time the site is built\./);
  assert.match(cli.out, /Editor    http:\/\/localhost:\d+\/pagemancer/);
  interrupt(cli.cli);
  assert.deepEqual(await cli.done, { code: 0, signal: null });
});

test('a saved root that a build step writes still gets the warning, and the editor still opens', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-built-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist/index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
  writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify({ siteName: 'Three Parks', root: 'dist', basePath: '/pagemancer', storage: { type: 'local' } }));
  const cli = run(t, [dir, '--no-open', '--port', String(await freePort())], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  assert.match(cli.out, /with the settings in site-admin\.config\.json/);
  assert.match(cli.out, /Check     These pages look like they are made by a build step\. Edits made here are replaced the next time the site is built\./);
  assert.match(cli.out, /Editor    http:\/\/localhost:\d+\/pagemancer/);
  interrupt(cli.cli);
  assert.deepEqual(await cli.done, { code: 0, signal: null });
});

for (const [has, name, email] of [['a name and an email', 'Jane Doe', 'jane@example.com'], ['neither', '', '']]) {
  test(`with ${has} in Git, the link says so, and a publish is signed with the account made from it`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-who-'));
    const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
    t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
    const settings = join(data, 'gitconfig');
    writeFileSync(settings, name ? `[user]\n\tname = ${name}\n\temail = ${email}\n` : '');
    const before = '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>';
    writeFileSync(join(dir, 'index.html'), before);
    const port = await freePort();
    const env = { SITE_ADMIN_DATA_DIR: data, GIT_CONFIG_GLOBAL: settings, GIT_CONFIG_NOSYSTEM: '1' };
    const cli = run(t, [dir, '--no-open', '--port', String(port)], env);
    await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
    const link = setupLink(/#\/setup\/\S+/.exec(cli.out)?.[0] || '');
    assert.ok(link, cli.out);
    assert.deepEqual([link.name, link.email], [name, email]);
    assert.deepEqual(asks(link), name ? [] : ['name', 'email']);
    let cookie = '';
    const ask = async (method: string, op: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}/pagemancer/api/${op}`, { method, headers: { 'x-site-admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      cookie ||= (r.headers.get('set-cookie') || '').split(';')[0];
      const answer = await r.json() as any;
      assert.equal(r.status, 200, `${op}: ${JSON.stringify(answer)}`);
      return answer;
    };
    await ask('POST', 'setup', { ...link, name: link.name || 'Ann Lee', email: link.email || 'ann@example.org', password: 'long-enough-1' });
    const { sha } = await ask('GET', 'file?path=index.html');
    await ask('POST', 'publish', { message: 'Change words', changes: [{ path: 'index.html', content: before.replace('<h1>Three', '<h1>Four'), baseSha: sha }] });
    const last = spawnSync('git', ['log', '-1', '--format=%an <%ae>%n%(trailers:key=Site-Admin)'], { cwd: dir, encoding: 'utf8', env: { ...process.env, ...env } }).stdout.trim();
    const [n, e] = [name || 'Ann Lee', email || 'ann@example.org'];
    assert.equal(last, `${n} <${e}>\nSite-Admin: ${e}`);
    interrupt(cli.cli);
    assert.deepEqual(await cli.done, { code: 0, signal: null });
  });
}

/** Stands in for everything outside this computer and writes down what reaches it. */
async function outside(t: test.TestContext, answer: string) {
  const asked: string[] = [];
  const server = createHttpServer((q: IncomingMessage, r) => {
    asked.push(`${q.method} ${q.url}`);
    r.end(answer);
  });
  await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  return { asked, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

for (const kind of ['html', 'source']) {
  test(`a ${kind} site with a live address, GitHub and a webhook in its settings stays on this computer`, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-local-'));
    const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
    t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
    const live = await outside(t, '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
    const site = await outside(t, 'site here');
    const file = kind === 'html' ? 'index.html' : 'src/a.tsx';
    const before = kind === 'html' ? '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>' : 'export default () => <p>Three Parks</p>;\n';
    if (kind === 'source') {
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'package.json'), '{"devDependencies":{"vite":"*"}}');
    }
    writeFileSync(join(dir, file), before);
    const settings = JSON.stringify({ siteName: 'Three Parks', kind, ...(kind === 'source' ? { sourceDirs: ['src'] } : {}), basePath: '/pagemancer', liveUrl: live.url, webhook: live.url + '/rebuild',
      storage: { type: 'github', repo: 'three-parks/guide', branch: 'main', apiUrl: live.url } });
    writeFileSync(join(dir, 'site-admin.config.json'), settings);
    const port = await freePort();
    const cli = run(t, [dir, '--no-open', '--port', String(port), ...(kind === 'source' ? ['--proxy', site.url] : [])], { SITE_ADMIN_DATA_DIR: data });
    await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
    const code = /#\/setup\/(\w+)\?/.exec(cli.out)?.[1];
    assert.ok(code, cli.out);
    const home = `http://127.0.0.1:${port}`;
    let cookie = '';
    const ask = async (method: string, op: string, body?: unknown) => {
      const r = await fetch(`${home}/pagemancer/api/${op}`, { method, headers: { 'x-site-admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      cookie ||= (r.headers.get('set-cookie') || '').split(';')[0];
      const data = await r.json() as any;
      assert.equal(r.status, 200, `${op}: ${JSON.stringify(data)}`);
      return data;
    };
    await ask('POST', 'setup', { code, name: 'A', email: 'a@example.invalid', password: 'long-enough-1' });
    const boot = await ask('GET', 'boot');
    assert.equal(boot.local, true);
    assert.equal(boot.fresh, undefined, 'a site with settings is not somebody trying it out');
    assert.equal(boot.liveUrl, home, 'links open the site on this computer');
    assert.equal(boot.publicUrl, live.url, 'the saved address is only named for the sitemap and for addresses written into pages');
    const { sha } = await ask('GET', `file?path=${file}`);
    const done = await ask('POST', 'publish', { message: 'Change words', changes: [{ path: file, content: before.replace('>Three Parks</', '>Four Parks</'), baseSha: sha }] });
    assert.ok(done.commit);
    if (kind === 'html') assert.equal((await ask('GET', 'live?path=index.html')).checked, false);
    assert.ok((await ask('POST', 'users', { email: 'b@example.invalid', name: 'B', role: 'editor' })).link.startsWith(home + '/pagemancer/'));
    await ask('POST', 'requests', { page: '/', text: 'Please add a map' });
    await ask('POST', 'sync', {});
    await ask('GET', 'site');
    await ask('GET', 'history');
    await ask('POST', 'revert', { id: done.commit });
    assert.equal(readFileSync(join(dir, file), 'utf8'), before);
    await sleep(300);
    assert.deepEqual(live.asked, [], 'nothing left this computer');
    assert.equal(readFileSync(join(dir, 'site-admin.config.json'), 'utf8'), settings);
    interrupt(cli.cli);
    assert.deepEqual(await cli.done, { code: 0, signal: null });
  });
}

const OPEN = 'Check: anyone on this network can reach the editor, and sign-in is not encrypted. Put HTTPS in front of it for more than a quick test.';

test('an address other computers can reach is told apart from this computer', () => {
  for (const here of ['127.0.0.1', '127.8.9.1', '::1', '::ffff:127.0.0.1']) assert.equal(networkWarning(here), '', here);
  for (const open of ['0.0.0.0', '::', '192.168.1.4', 'fe80::1', 'fd00::1', '::ffff:10.0.0.4']) assert.equal(networkWarning(open), OPEN, open);
});

test('the start command, serve and hub all say when the network can reach the editor', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-open-'));
  const hub = mkdtempSync(join(tmpdir(), 'pm-hub-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, hub, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  writeFileSync(join(hub, 'parks.json'), JSON.stringify({ origins: ['https://parks.example.invalid'], storage: { type: 'local', dir } }));
  for (const [args, ready] of [[['start', dir, '--no-open'], /Ctrl\+C/], [['serve', dir], /setup code/], [['hub', hub], /hub is running/]] as [string[], RegExp][]) {
    for (const host of ['0.0.0.0', '127.0.0.1']) {
      const cli = run(t, [...args, '--port', String(await freePort()), '--host', host], { SITE_ADMIN_DATA_DIR: data });
      await until(() => ready.test(cli.out) || cli.cli.exitCode !== null, () => `${args[0]} never started: ${cli.out}`, 120_000);
      // The line may be printed right after the one waited for.
      if (host === '0.0.0.0') await until(() => cli.out.includes(OPEN), () => `${args[0]} gave no warning: ${cli.out}`, 5000);
      else assert.ok(!cli.out.includes('anyone on this network'), cli.out);
      cli.cli.kill('SIGKILL');
      await cli.done;
    }
  }
});

test('the site is found on its usual port when another program holds that port on the other address of this computer', async t => {
  // Another program listens on 127.0.0.1 only. The site starts on the same port at ::1, as Vite does for "localhost".
  const other = createHttpServer((_, res) => res.end('A different project'));
  await new Promise<void>(ok => other.listen(0, '127.0.0.1', ok));
  t.after(() => { other.close(); });
  const busy = (other.address() as { port: number }).port;
  const probe = createHttpServer();
  const free = await new Promise<boolean>(ok => probe.once('error', () => ok(false)).listen(busy, '::1', () => probe.close(() => ok(true))));
  if (!free) return t.skip('this computer has no ::1 address to start a site on');
  const { dir, data, port } = await project(t, `
    require('fs').writeFileSync('pid', String(process.pid));
    const port = Number(process.argv.at(-1));
    require('http').createServer((_,res)=>res.end('Current site')).listen(port,'::1',function(){
      console.log('  Local:   http://localhost:'+port+'/')
    });
  `, { scripts: { dev: 'node site.js --port ' + busy } });
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  await until(() => cli.out.includes('Ctrl+C to stop'), () => cli.out);
  assert.doesNotMatch(cli.out, /already started/);
  assert.match(cli.out, new RegExp('Running\\s+http://\\[::1\\]:' + busy));
  assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'Current site');
  interrupt(cli.cli);
  await cli.done;
});

test('a busy default port does not become a preview of another project', async t => {
  const other = createHttpServer((_, res) => res.end('A different project'));
  await new Promise<void>(ok => other.listen(0, '127.0.0.1', ok));
  t.after(() => { other.close(); });
  const busy = (other.address() as { port: number }).port;
  const { dir, data, port } = await project(t, `
    require('fs').writeFileSync('pid', String(process.pid));
    console.log('Local: http://127.0.0.1:' + busyPort() + ' is already taken');
    function busyPort() { return process.argv.at(-1); }
    setTimeout(() => require('http').createServer((_,res)=>res.end('Current site')).listen(0,'127.0.0.1',function(){
      console.log('Local: http://127.0.0.1:'+this.address().port+'/')
    }), 3300);
  `, { scripts: { dev: 'node site.js --port ' + busy } });
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  await until(() => cli.out.includes('Ctrl+C to stop'), () => cli.out);
  assert.doesNotMatch(cli.out, /already started/);
  assert.equal(await (await fetch('http://127.0.0.1:' + port)).text(), 'Current site');
  interrupt(cli.cli);
  await cli.done;
});
