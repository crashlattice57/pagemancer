/** A forgotten password on your own computer: the screen and the terminal name the command that fixes it. */
import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { isValidElement, toChildArray } from 'preact';
import { resetFor, word } from '../src/admin/reset-command.ts';
import { folderWord } from '../src/cli/start.ts';

Object.assign(globalThis, { window: globalThis, location: { href: 'http://localhost:4700/pagemancer', origin: 'http://localhost:4700', hash: '' } });
const { ResetHelpView } = await import('../src/admin/screens/reset-help.tsx');

const windows = process.platform === 'win32';
const GIVEN = process.env.PAGEMANCER_CLI || 'src/cli/main.ts';
const ENTRY = [...(GIVEN.endsWith('.ts') ? ['--import', import.meta.resolve('tsx')] : []), resolve(GIVEN)];

/** The words on the screen, and what Copy puts on the clipboard. */
function screen(reset: { command: string; email: string }, typed = '') {
  let words = '';
  let copied = '';
  const walk = (node: unknown): void => {
    for (const c of toChildArray(node as never)) {
      if (!isValidElement(c)) words += String(c);
      else {
        const props = c.props as Record<string, any>;
        if (props.onClick) props.onClick();
        walk(props.children);
        if (c.type === 'p' || c.type === 'code') words += '\n';
      }
    }
  };
  walk(ResetHelpView({ reset, typed, copied: false, onCopy: (c) => (copied = c) }));
  return { words, copied };
}

test('the screen shows the command for the account there is, whatever was typed', () => {
  const s = screen({ command: 'npx pagemancer reset <email>', email: 'jane@example.com' }, 'jnae@example.com');
  assert.equal(s.copied, 'npx pagemancer reset jane@example.com');
  assert.match(s.words, /Leave the editor running\. Open a second terminal in your site folder and run:\nnpx pagemancer reset jane@example\.com\n/);
  assert.match(s.words, /Then open the link it prints to choose a new password\./);
  assert.doesNotMatch(s.words, /site owner|Use the email/);
});

test('with several accounts the email that was typed goes into the command, once it is one', () => {
  const reset = { command: 'npx pagemancer reset <email> --url http://localhost:4701', email: '' };
  assert.equal(screen(reset, ' ann@example.org ').copied, 'npx pagemancer reset ann@example.org --url http://localhost:4701');
  for (const typed of ['', 'ann', 'ann@example']) {
    const s = screen(reset, typed);
    assert.equal(s.copied, 'npx pagemancer reset you@example.com --url http://localhost:4701');
    assert.match(s.words, /Use the email you signed up with\. Then open the link/);
  }
});

test('nothing in an email or a folder name is read by the terminal as something else', () => {
  assert.equal(word('/home/jane/my-site'), '/home/jane/my-site');
  assert.equal(word('/home/jane/my site'), "'/home/jane/my site'");
  assert.equal(folderWord('/home/jane/my site', false), "'/home/jane/my site'");
  assert.equal(folderWord('C:\\Users\\jane\\my-site', true), 'C:\\Users\\jane\\my-site');
  assert.equal(folderWord('C:\\Users\\Jane Doe\\my site', true), '"C:\\Users\\Jane Doe\\my site"');
  assert.equal(resetFor('reset <email>', '$(id)@example.com'), "reset '$(id)@example.com'");
  assert.equal(resetFor('reset <email>', "o'neil$&@example.com"), "reset 'o'\\''neil$&@example.com'");
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(ok => probe.listen(0, '127.0.0.1', ok));
  const port = (probe.address() as { port: number }).port;
  await new Promise(ok => probe.close(ok));
  return port;
}

/** A site folder and what is needed to run the command line on it. Accounts go to a home folder of its own. */
function folder(t: test.TestContext, settings?: Record<string, unknown>) {
  const dir = mkdtempSync(join(tmpdir(), 'pm-reset-'));
  const home = mkdtempSync(join(tmpdir(), 'pm-home-'));
  t.after(() => [dir, home].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  writeFileSync(join(dir, 'index.html'), '<html><title>Three Parks</title><body><h1>Three Parks</h1></body></html>');
  if (settings) writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify(settings));
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
  for (const k of ['SITE_ADMIN_DATA_DIR', 'SITE_ADMIN_SECRET', 'SITE_ADMIN_SETUP_CODE', 'SITE_ADMIN_GITHUB_TOKEN', 'GITHUB_TOKEN']) delete env[k];
  return { dir, env };
}

/** Start the editor in the folder itself, the way a person does, and wait until it is ready. */
async function open(t: test.TestContext, at: ReturnType<typeof folder>, port: number, args: string[] = [], cmd: string[] = []) {
  const cli: ChildProcess = spawn(process.execPath, [...ENTRY, ...cmd, ...args, '--no-open', '--port', String(port)].filter(a => !cmd.length || a !== '--no-open'), { cwd: at.dir, env: at.env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  cli.stdout!.on('data', c => (out += c));
  cli.stderr!.on('data', c => (out += c));
  const ended = new Promise(ok => cli.on('exit', ok));
  const stop = async () => {
    cli.kill(windows ? 'SIGKILL' : 'SIGINT');
    await ended;
  };
  t.after(() => cli.kill('SIGKILL'));
  for (const end = Date.now() + 120_000; !/Ctrl\+C|is running/.test(out); await new Promise(r => setTimeout(r, 50))) {
    if (cli.exitCode !== null || Date.now() > end) assert.fail('the editor never started: ' + out);
  }
  const api = (op: string, body?: unknown) => fetch(`http://127.0.0.1:${port}/pagemancer/api/${op}`, body === undefined ? {} : { method: 'POST', headers: { 'x-site-admin': '1' }, body: JSON.stringify(body) });
  return { out: () => out, stop, api };
}

const boot = async (e: Awaited<ReturnType<typeof open>>) => (await e.api('boot')).json() as Promise<any>;

/** The same request under another name, as from another computer. */
const bootAs = (port: number, host: string) => new Promise<any>((ok, bad) => {
  httpGet({ host: '127.0.0.1', port, path: '/pagemancer/api/boot', headers: { host } }, (res) => {
    let text = '';
    res.on('data', c => (text += c));
    res.on('end', () => ok(JSON.parse(text)));
  }).on('error', bad);
});

/** Run the command the way it is shown, without the name of the program. */
function reset(at: ReturnType<typeof folder>, command: string) {
  const words = command.replace(/^(?:npx )?pagemancer /, '').split(' ');
  return spawnSync(process.execPath, [...ENTRY, ...words], { cwd: at.dir, env: at.env, encoding: 'utf8' });
}

for (const [what, settings] of [
  ['without settings', undefined],
  ['whose live site keeps its accounts on GitHub', { siteName: 'Three Parks', liveUrl: 'https://parks.example.invalid', basePath: '/pagemancer', storage: { type: 'github', repo: 'jane/parks' }, state: { type: 'branch' } }],
  ['whose settings name a folder for the accounts', { siteName: 'Three Parks', basePath: '/pagemancer', state: { type: 'file', dir: '.accounts' } }],
] as const) {
  test(`the command that is shown gives a new password while the editor runs, in a folder ${what}`, async t => {
    const at = folder(t, settings as Record<string, unknown> | undefined);
    const port = await freePort();
    const first = await open(t, at, port);
    const code = /#\/setup\/(\w+)/.exec(first.out())![1];
    assert.equal((await boot(first)).reset, undefined, 'there is no password to forget yet');
    assert.doesNotMatch(first.out(), /Forgot/);
    assert.equal((await first.api('setup', { code, name: 'Jane Doe', email: 'jane@example.com', password: 'the-first-one-1' })).status, 200);
    await first.stop();

    const again = await open(t, at, port);
    const line = /Sign in with the account you made before\.\nForgot your password\? In a second terminal, in this folder, run this and open the link it prints: (.+)\n/.exec(again.out());
    assert.ok(line, again.out());
    const answer = await boot(again);
    assert.equal(answer.reset.email, 'jane@example.com');
    assert.equal(resetFor(answer.reset.command, answer.reset.email), line[1], 'the screen and the terminal show the same command');

    const made = reset(at, line[1]);
    assert.equal(made.status, 0, made.stderr);
    const link = new RegExp(`^http://localhost:${port}/pagemancer/#/welcome/(\\S+)$`, 'm').exec(made.stdout);
    assert.ok(link, made.stdout);
    assert.equal((await again.api('link', { token: link[1], password: 'the-second-one-2' })).status, 200);
    assert.equal((await again.api('login', { email: 'jane@example.com', password: 'the-first-one-1' })).status, 401);
    assert.equal((await again.api('login', { email: 'jane@example.com', password: 'the-second-one-2' })).status, 200);

    // Under any other name than this computer's own, the email and the command stay here.
    for (const host of ['parks.example.com', '192.168.1.4:4700']) assert.equal((await bootAs(port, host)).reset, undefined, host);
    await again.stop();
  });
}

test('with several accounts, and when other computers can reach the editor, no email is given away', async t => {
  const at = folder(t);
  const port = await freePort();
  const first = await open(t, at, port);
  const code = /#\/setup\/(\w+)/.exec(first.out())![1];
  assert.equal((await first.api('setup', { code, name: 'Jane Doe', email: 'jane@example.com', password: 'the-first-one-1' })).status, 200);
  await first.stop();

  const shared = await open(t, at, port, ['--host', '0.0.0.0']);
  assert.equal((await boot(shared)).reset.email, '');
  await shared.stop();

  assert.equal(reset(at, 'pagemancer invite ann@example.org').status, 0);
  const two = await open(t, at, port, [at.dir]);
  assert.equal((await boot(two)).reset.email, '');
  // Started with a folder, the command names it, so it works from anywhere.
  assert.ok(two.out().includes(`Forgot your password? In a second terminal, run this and open the link it prints: ${(await boot(two)).reset.command} ${folderWord(at.dir)}\n`), two.out());
  await two.stop();
});

test('a site run with serve says nothing new, and reset goes by its settings as before', async t => {
  const at = folder(t, { siteName: 'Three Parks', basePath: '/pagemancer', state: { type: 'file', dir: '.accounts' } });
  const port = await freePort();
  const code = reset(at, 'pagemancer code').stdout.trim();
  const live = await open(t, at, port, ['--serve-site'], ['serve']);
  assert.equal((await live.api('setup', { code, name: 'Jane Doe', email: 'jane@example.com', password: 'the-first-one-1' })).status, 200);
  const answer = await boot(live);
  assert.deepEqual([answer.local, answer.reset], [undefined, undefined]);
  const made = reset(at, `pagemancer reset jane@example.com --url http://localhost:${port}`);
  const token = /#\/welcome\/(\S+)/.exec(made.stdout)?.[1];
  assert.ok(token, made.stderr);
  assert.equal((await live.api('link', { token, password: 'the-second-one-2' })).status, 200);
  await live.stop();
});
