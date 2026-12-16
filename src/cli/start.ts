/** One command from a site folder to the open editor. Writes nothing to the site until somebody publishes. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { join, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { CONFIG_FILE, readConfig, startServer } from '../adapters/node.ts';
import { detect } from './detect.ts';
import { self } from './self.ts';
import { settingsFor } from './setup.ts';

type Flags = Record<string, string | boolean>;
const ALLOWED = ['port', 'host', 'proxy', 'open', 'no-open'];
const PATIENCE = 120_000;

/** True when something answers at this address, whatever it says. */
export function answers(url: string, timeout = 2000): Promise<boolean> {
  return new Promise((done) => {
    const req = (url.startsWith('https:') ? https : http).get(url, { timeout }, (res) => {
      res.resume();
      done(true);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => done(false));
  });
}

/** Whether the server on this port was started from inside this folder. null when this computer will not say. */
function ownServer(dir: string, url: string): boolean | null {
  if (process.platform === 'win32') return null;
  try {
    const ask = (args: string[]) => execFileSync('lsof', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    const pids = ask(['-nP', '-t', `-iTCP:${new URL(url).port || 80}`, '-sTCP:LISTEN']).trim().split(/\s+/).filter(Boolean);
    if (!pids.length) return null;
    const folders = ask(['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')]).split('\n').filter((l) => l.startsWith('n')).map((l) => l.slice(1));
    const top = realpathSync(dir);
    return folders.length ? folders.some((f) => f === top || f.startsWith(top + sep)) : null;
  } catch {
    return null;
  }
}

/** The address a dev server prints when it is ready, such as "Local: http://localhost:5173/". */
export function addressIn(line: string): { url: string; sure: boolean } | null {
  const text = stripVTControlCharacters(line);
  const m = /\bhttps?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(:\d+)?/i.exec(text);
  if (!m) return null;
  return { url: m[0].replace(/0\.0\.0\.0|\[::\]/, 'localhost'), sure: /\blocal\b/i.test(text.slice(0, m.index)) };
}

/** How this project starts its own dev server. */
export function devCommand(dir: string): { cmd: string; args: string[]; script: string } | null {
  let scripts: Record<string, unknown> = {};
  let manager = '';
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    scripts = pkg.scripts || {};
    manager = String(pkg.packageManager || '').split('@')[0];
  } catch {
    return null;
  }
  const script = ['dev', 'develop', 'start'].find((s) => typeof scripts[s] === 'string');
  if (!script) return null;
  if (!['npm', 'pnpm', 'yarn', 'bun'].includes(manager)) {
    manager = existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : existsSync(join(dir, 'bun.lock')) || existsSync(join(dir, 'bun.lockb')) ? 'bun' : 'npm';
  }
  return { cmd: manager, args: ['run', script], script };
}

function stop(child: ChildProcess): void {
  if (!child.pid || child.exitCode !== null) return;
  try {
    // The package manager starts the real server as its own child, so end the whole group.
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    /* already gone */
  }
}

/** Start the site and wait until it answers. */
async function startSite(dir: string, fallback: string, run: { cmd: string; args: string[] }): Promise<{ url: string; child: ChildProcess }> {
  const windows = process.platform === 'win32';
  const child = spawn(run.cmd, run.args, {
    cwd: dir, shell: windows, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
    // Astro leaves its server running on its own when a coding agent starts it. Here it has to stop with the editor.
    env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '0', ASTRO_DEV_BACKGROUND: process.env.ASTRO_DEV_BACKGROUND || '0' },
  });
  const said: string[] = [];
  let found = '';
  let guess = '';
  let over = '';
  for (const stream of [child.stdout!, child.stderr!]) {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop()!.slice(-4000);
      for (const line of [...lines, rest]) {
        const a = addressIn(line);
        if (a?.sure) found ||= a.url;
        else if (a) guess ||= a.url;
      }
      said.push(...lines.filter((l) => l.trim()));
      said.splice(0, said.length - 20);
    });
  }
  child.on('error', (e) => (over = e.message));
  child.on('exit', (code) => (over ||= `It stopped with code ${code ?? 'unknown'}.`));
  const ended = (why: string) => new Error(`The site did not start with "${run.cmd} ${run.args.join(' ')}". ${why}${said.length ? '\n\n' + said.map((l) => '  ' + stripVTControlCharacters(l)).join('\n') : ''}`);
  const until = Date.now() + PATIENCE;
  for (let turn = 0; Date.now() < until; turn++) {
    if (over) throw ended(over);
    // Prefer the line that says "Local". After a moment, any address it printed, then the usual one.
    const url = found || (turn > 8 ? guess || fallback : '');
    if (url && (await answers(url))) return { url, child };
    await new Promise((r) => setTimeout(r, 300));
  }
  stop(child);
  throw ended('It did not answer within two minutes.');
}

function openBrowser(url: string): boolean {
  if (!process.stdout.isTTY || process.env.CI || process.env.SSH_CONNECTION) return false;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]];
  const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true });
  child.on('error', () => undefined);
  child.unref();
  return true;
}

function git(dir: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : '';
  }
}

export async function runStart(args: string[], flags: Flags): Promise<void> {
  if (args.length > 1) throw new Error('Choose one site folder.');
  const unknown = Object.keys(flags).find((f) => !ALLOWED.includes(f));
  if (unknown) throw new Error(`Unknown option --${unknown}. Run pagemancer help to see the choices.`);
  const dir = resolve(args[0] || '.');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error('That folder does not exist.');
  if (git(dir, ['--version']) === null) throw new Error('Pagemancer keeps the history of your site with Git. Install Git from https://git-scm.com, then run this again.');

  const site = detect(dir);
  const raw = readConfig(dir);
  const saved = existsSync(join(dir, CONFIG_FILE));
  const kind = saved ? (raw.kind === 'source' ? 'source' : 'html') : site.kind;
  if (!saved && (site.framework === 'other' || (kind === 'source' && !site.sourceDirs.length))) {
    throw new Error('No website found in this folder. Run this in the folder that holds your package.json or your HTML pages.');
  }
  // Here the files in this folder are edited, also when the live site saves to GitHub.
  const overrides: Record<string, unknown> = saved ? { storage: { type: 'local' }, state: { type: 'file' } } : settingsFor(site, 'local', '');

  console.log(`\nPagemancer\n\n  Site      ${site.label}${saved ? `, with the settings in ${CONFIG_FILE}` : ''}`);
  let proxy = typeof flags.proxy === 'string' ? flags.proxy.replace(/\/+$/, '') : '';
  if (proxy && !/^https?:\/\/[^/]+$/.test(proxy)) throw new Error('Give --proxy the address of your running site, such as http://localhost:3000.');
  let child: ChildProcess | undefined;
  if (proxy) {
    if (!(await answers(proxy))) throw new Error(`Nothing answers at ${proxy}. Start the site first.`);
  } else if (kind === 'source') {
    const busy = await answers(site.dev);
    const own = busy ? ownServer(dir, site.dev) : false;
    if (own !== false) {
      proxy = site.dev;
      console.log(`  Running   ${proxy}, already started${own ? '' : '. If that is another site, stop it and run this again'}`);
    } else {
      const run = devCommand(dir);
      if (!run) throw new Error('This project has no "dev" or "start" script. Start the site yourself, then add --proxy with its address.');
      if (!existsSync(join(dir, 'node_modules')) && !existsSync(join(dir, '.pnp.cjs'))) throw new Error(`The site's own packages are not installed yet. Run "${run.cmd} install" here, then run this again.`);
      console.log(`  Starting  ${run.cmd} ${run.args.join(' ')}`);
      try {
        ({ url: proxy, child } = await startSite(dir, site.dev, run));
      } catch (e) {
        throw busy ? new Error(`${(e as Error).message}\n\nAnother site is already using ${site.dev}. Stop it, then run this again.`) : e;
      }
      console.log(`  Running   ${proxy}`);
    }
  }
  const end = () => child && stop(child);
  process.on('exit', end);
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => process.exit(0));
  child?.on('exit', () => {
    console.error('\nThe site stopped, so the editor stopped too.');
    process.exit(1);
  });

  const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
  const fixed = typeof flags.port === 'string' ? Number(flags.port) : 0;
  if (flags.port !== undefined && !(Number.isInteger(fixed) && fixed > 0 && fixed < 65536)) throw new Error('Give --port a number, such as 4700.');
  let port = fixed || 4700;
  let started: Awaited<ReturnType<typeof startServer>> | undefined;
  while (!started) {
    try {
      started = await startServer({ dir, port, host, serveSite: kind === 'html' && !proxy, proxy: proxy || undefined, overrides });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      if (fixed || port >= 4720) throw new Error(`Port ${port} is in use. Choose another with --port.`);
      port += 1;
    }
  }
  const { loaded } = started;
  const address = `http://${host === '127.0.0.1' || host === '0.0.0.0' ? 'localhost' : host}:${port}${loaded.config.basePath}`;
  const first = !(await loaded.app.auth.users()).length;
  // What follows # stays in the browser. It is never sent over the network or written to a log.
  const who = new URLSearchParams({ name: git(dir, ['config', 'user.name']) || '', email: git(dir, ['config', 'user.email']) || '' });
  const link = first ? `${address}#/setup/${encodeURIComponent(loaded.env.setupCode)}?${who}` : address;
  const opened = flags['no-open'] !== true && openBrowser(link);
  console.log(`  Editor    ${address}\n`);
  if (first) console.log(`${opened ? 'Your browser is opening. If it does not, open' : 'Open'} this link to choose your password:\n\n  ${link}\n`);
  else console.log(`${opened ? 'Your browser is opening.' : 'Open the address above.'} Sign in with the account you made before.\n`);
  console.log(`${git(dir, ['rev-parse', '--show-toplevel']) ? '' : 'This folder has no Git history yet, so Pagemancer starts one.\n'}Nothing on your site changes until you press Publish, and nothing leaves this computer.\nTo put the editor on your live site, run: ${self()} setup\nPress Ctrl+C to stop.`);
}
