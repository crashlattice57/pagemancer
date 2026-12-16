import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { addressIn, devCommand } from '../src/cli/start.ts';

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
  const cli = spawn(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), dir, '--no-open', '--port', '59874'], { env: { ...process.env, SITE_ADMIN_DATA_DIR: data } });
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
  const r = spawnSync(process.execPath, ['--import', 'tsx', resolve('src/cli/main.ts'), dir], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /No website found/);
});
