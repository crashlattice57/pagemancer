import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addressIn, devCommand } from '../src/cli/start.ts';

// The command line as a person runs it. PAGEMANCER_CLI points these tests at another copy of it, built or source.
const GIVEN = process.env.PAGEMANCER_CLI || 'src/cli/main.ts';
const ENTRY = [...(GIVEN.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), resolve(GIVEN)];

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

test('one command starts the site and the editor, writes nothing to the site, and stops both', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-start-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true })));
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'node_modules'));
  writeFileSync(join(dir, 'src/a.tsx'), 'export default () => <p>Hello there</p>;');
  writeFileSync(join(dir, 'server.js'), "require('http').createServer((q,r)=>r.end('site here')).listen(0,'127.0.0.1',function(){console.log('Local: http://127.0.0.1:'+this.address().port+'/')})");
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"dev":"node server.js --port 59873"},"devDependencies":{"vite":"*"}}');
  const before = readdirSync(dir);
  const cli = spawn(process.execPath, [...ENTRY, dir, '--no-open', '--port', '59874'], { env: { ...process.env, SITE_ADMIN_DATA_DIR: data } });
  let out = '';
  cli.stdout.on('data', c => (out += c));
  cli.stderr.on('data', c => (out += c));
  const end = new Promise(done => cli.on('exit', done));
  t.after(() => cli.kill('SIGKILL'));
  for (let i = 0; i < 200 && !/Ctrl\+C/.test(out) && cli.exitCode === null; i++) await new Promise(r => setTimeout(r, 100));
  const code = /#\/setup\/(\w+)\?/.exec(out)?.[1];
  assert.ok(code, out);
  const site = /Running\s+(\S+)/.exec(out)![1];
  assert.equal(await (await fetch('http://127.0.0.1:59874/')).text(), 'site here');
  const made = await fetch('http://127.0.0.1:59874/pagemancer/api/setup', { method: 'POST', headers: { 'x-site-admin': '1' }, body: JSON.stringify({ code, name: 'A', email: 'a@example.invalid', password: 'long-enough-1' }) });
  assert.equal(made.status, 200);
  assert.deepEqual(readdirSync(dir), before);
  assert.equal(existsSync(join(dir, 'site-admin.config.json')), false);
  cli.kill('SIGINT');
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

const unix = { skip: process.platform === 'win32' };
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
        if (pgid > 1) process.kill(-pgid, 'SIGKILL');
      } catch {
        /* nothing left */
      }
    }
  });
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true })));
  return { dir, data, port: await freePort() };
}

function run(t: test.TestContext, args: string[], env: Record<string, string>) {
  const cli = spawn(process.execPath, [...ENTRY, ...args], { env: { ...process.env, ...env } });
  const state = { out: '', cli, done: new Promise<{ code: number | null; signal: string | null }>(ok => cli.on('exit', (code, signal) => ok({ code, signal }))) };
  cli.stdout.on('data', c => (state.out += c));
  cli.stderr.on('data', c => (state.out += c));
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

/** The process group a running process belongs to. */
function groupOf(pid: number): number {
  return Number(spawnSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).stdout.trim());
}

/** Every process still in a group, leaving out ones that have ended and only wait to be collected. */
function inGroup(pgid: number): string[] {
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

test('Ctrl+C while the site is still starting stops the site too', unix, async t => {
  // Runs, but never opens an address, so the editor keeps waiting for it.
  const { dir, data, port } = await project(t, "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000);");
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  const pid = await until(pidIn(join(dir, 'pid')), () => 'the site was never started: ' + cli.out);
  const pgid = groupOf(pid);
  assert.doesNotMatch(cli.out, /Editor/, 'the site is not ready, so the editor has not started');
  cli.cli.kill('SIGINT');
  assert.deepEqual(await cli.done, { code: 0, signal: null }, cli.out);
  await assertGroupGone(pgid);
  assert.doesNotMatch(cli.out, /did not start/, 'stopping on purpose is not reported as a failure');
});

test('a server left behind by a package manager that has already ended is stopped', unix, async t => {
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

test('a site that ignores the request to stop is ended anyway', unix, async t => {
  const { dir, data, port } = await project(t, "for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(s, () => {});\n"
    + "require('http').createServer((q, r) => r.end('site here')).listen(0, '127.0.0.1', function () { require('fs').writeFileSync('pid', String(process.pid)); console.log('Local: http://127.0.0.1:' + this.address().port + '/'); });");
  const cli = run(t, [dir, '--no-open', '--port', String(port)], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  const site = /Running\s+(\S+)/.exec(cli.out)?.[1];
  assert.ok(site, cli.out);
  assert.equal(await (await fetch(site)).text(), 'site here');
  const pgid = groupOf(pidIn(join(dir, 'pid'))());
  cli.cli.kill('SIGINT');
  assert.deepEqual(await cli.done, { code: 0, signal: null }, cli.out);
  await assertGroupGone(pgid);
  await assert.rejects(fetch(site));
});

test('an editor that cannot start after the site did says why, and stops the site', unix, async t => {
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
  assert.deepEqual(spawnSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).stdout.trim().replace(/^Z.*/, ''), '', 'the site was left running');
});

test('--port is checked before the site is started', unix, async t => {
  const { dir, data } = await project(t, "require('fs').writeFileSync('started', ''); require('http').createServer((q, r) => r.end('site here')).listen(0, '127.0.0.1', function () { console.log('Local: http://127.0.0.1:' + this.address().port + '/'); });");
  const r = spawnSync(process.execPath, [...ENTRY, dir, '--no-open', '--port', 'abc'], { encoding: 'utf8', env: { ...process.env, SITE_ADMIN_DATA_DIR: data }, timeout: 150_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim(), 'Give --port a number, such as 4700.');
  assert.equal(existsSync(join(dir, 'started')), false, 'the site was started before the mistake was reported');
});

test('a package manager that is not installed is named', unix, async t => {
  const { dir, data, port } = await project(t, '', { packageManager: 'bun@1.2.0' });
  // Git is there, bun is not.
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  symlinkSync(realpathSync(spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim()), join(bin, 'git'));
  const r = spawnSync(process.execPath, [...ENTRY, dir, '--no-open', '--port', String(port)], { encoding: 'utf8', env: { ...process.env, SITE_ADMIN_DATA_DIR: data, PATH: bin }, timeout: 150_000 });
  assert.equal(r.status, 1, r.stderr);
  assert.equal(r.stderr.trim(), 'bun is not installed. Install it, or start the site yourself and add --proxy with its address.');
});

test('pages that a build step writes get a warning, and the editor still opens', unix, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-built-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true })));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist/index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
  const cli = run(t, [dir, '--no-open', '--port', String(await freePort())], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  assert.match(cli.out, /Check     These pages look like they are made by a build step\. Edits made here are replaced the next time the site is built\./);
  assert.match(cli.out, /Editor    http:\/\/localhost:\d+\/pagemancer/);
  cli.cli.kill('SIGINT');
  assert.deepEqual(await cli.done, { code: 0, signal: null });
});

test('a saved root that a build step writes still gets the warning, and the editor still opens', unix, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-built-'));
  const data = mkdtempSync(join(tmpdir(), 'pm-data-'));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true })));
  mkdirSync(join(dir, 'dist'));
  writeFileSync(join(dir, 'dist/index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  writeFileSync(join(dir, 'package.json'), '{"scripts":{"build":"make-the-site"}}');
  writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify({ siteName: 'Three Parks', root: 'dist', basePath: '/pagemancer', storage: { type: 'local' } }));
  const cli = run(t, [dir, '--no-open', '--port', String(await freePort())], { SITE_ADMIN_DATA_DIR: data });
  await until(() => /Ctrl\+C/.test(cli.out) || cli.cli.exitCode !== null, () => 'the editor never started: ' + cli.out, 120_000);
  assert.match(cli.out, /with the settings in site-admin\.config\.json/);
  assert.match(cli.out, /Check     These pages look like they are made by a build step\. Edits made here are replaced the next time the site is built\./);
  assert.match(cli.out, /Editor    http:\/\/localhost:\d+\/pagemancer/);
  cli.cli.kill('SIGINT');
  assert.deepEqual(await cli.done, { code: 0, signal: null });
});
