/** One command from a site folder to the open editor. Writes nothing to the site until somebody publishes. */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import http, { type Server } from 'node:http';
import https from 'node:https';
import { join, resolve, sep } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { EMAIL, resetFor, word } from '../admin/reset-command.ts';
import { sameComputer } from '../admin/setup-link.ts';
import type { About } from '../server/types.ts';
import { CONFIG_FILE, startServer } from '../adapters/node.ts';
import { RELEASE } from '../server/trailers.ts';
import { BUILT_PAGES, builtPages, detect } from './detect.ts';
import { self } from './self.ts';
import { settingsFor } from './setup.ts';
import { checkOptions, installed, listenProblem, noSiteMessage, packageManager, packagesInstalled, portFrom, proxyFrom, readSettings, siteFolder, type Flags } from './site.ts';

const PATIENCE = 120_000;
/** How long the site's own server gets to stop when asked, before it is ended outright. */
const GRACE = 3000;

/** Here the files in the folder are edited and the accounts are kept on this computer, also when the live site keeps both on GitHub. */
export const ON_THIS_COMPUTER = { storage: { type: 'local' }, state: { type: 'file' } };

/** Whether the editor at this address was started by the plain command on this computer. Only an address on this computer is asked. */
export async function startedHere(admin: string): Promise<boolean> {
  if (!URL.canParse(admin) || !sameComputer(new URL(admin).hostname)) return false;
  try {
    const res = await fetch(`${admin}/api/boot`, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    return (await res.json() as { local?: unknown }).local === true;
  } catch {
    return false;
  }
}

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
    return folders.length ? folders.length === pids.length && folders.every((f) => f === top || f.startsWith(top + sep)) : null;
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
export function devCommand(dir: string, has: (cmd: string) => boolean = installed): { cmd: string; args: string[]; script: string } | null {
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
  return { cmd: packageManager(dir, manager, has), args: ['run', script], script };
}

/**
 * Signal the site's server and everything it started. The package manager starts the real server as its own
 * child, and may be gone itself by now, so on Unix the signal goes to the whole group by its id.
 * False when nothing is left to signal.
 */
function signalSite(child: ChildProcess, signal: 'SIGTERM' | 'SIGKILL' | 0): boolean {
  if (!child.pid) return false;
  try {
    if (process.platform === 'win32') {
      if (child.exitCode !== null || child.signalCode !== null) return false;
      if (signal !== 0) execFileSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' });
      return true;
    }
    process.kill(-child.pid, signal);
    return true;
  } catch {
    return false;
  }
}

/** Ask the site's server to stop, wait until its whole group has ended, and end it outright if it will not. */
export async function stopSite(child: ChildProcess, grace = GRACE): Promise<void> {
  const gone = async (within: number) => {
    for (const until = Date.now() + within; Date.now() < until; ) {
      if (!signalSite(child, 0)) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return !signalSite(child, 0);
  };
  if (!signalSite(child, 'SIGTERM') || (await gone(grace))) return;
  signalSite(child, 'SIGKILL');
  await gone(2000);
}

/** A folder as a terminal on this computer takes it. The terminals on Windows know only double quotes, and no folder has one in its name there. */
export const folderWord = (dir: string, windows = process.platform === 'win32'): string =>
  windows ? (/^[\w:\\/.-]+$/.test(dir) ? dir : `"${dir}"`) : word(dir);

/** Whether Windows finds this program. Its shell starts either way and answers in the language of the computer, so it is asked first. */
function onPath(cmd: string, cwd: string): boolean {
  try {
    execFileSync('where', [cmd], { cwd, stdio: 'ignore' });
    return true;
  } catch (e) {
    return (e as { status?: number | null }).status !== 1;
  }
}

/** The addresses of this computer itself, old style and new, that answer on the port of this address. */
async function loopbacks(url: string): Promise<string[]> {
  const { protocol, port } = new URL(url);
  const all = ['127.0.0.1', '[::1]'].map((host) => `${protocol}//${host}${port ? ':' + port : ''}`);
  const up = await Promise.all(all.map((u) => answers(u)));
  return all.filter((_, i) => up[i]);
}

/** Start the site and wait until it answers. */
async function startSite(dir: string, fallback: string, busy: boolean, run: { cmd: string; args: string[] }, started: (child: ChildProcess) => void): Promise<{ url: string; child: ChildProcess }> {
  const windows = process.platform === 'win32';
  const absent = () => new Error(`${run.cmd} is not installed. Install it, or start the site yourself and add --proxy with its address.`);
  if (windows && !onPath(run.cmd, dir)) throw absent();
  // Which of this computer's two own addresses already answer on the usual port, before the site is started.
  const before = busy ? await loopbacks(fallback) : [];
  // On Windows the package managers are scripts that only a shell can start. Both words come from a fixed list.
  const [cmd, args] = windows ? [[run.cmd, ...run.args].join(' '), []] : [run.cmd, run.args];
  const child = spawn(cmd, args, {
    cwd: dir, shell: windows, detached: !windows, stdio: ['ignore', 'pipe', 'pipe'],
    // Astro leaves its server running on its own when a coding agent starts it. Here it has to stop with the editor.
    env: { ...process.env, BROWSER: 'none', FORCE_COLOR: '0', ASTRO_DEV_BACKGROUND: process.env.ASTRO_DEV_BACKGROUND || '0' },
  });
  // Handed over at once, so the site is stopped with the editor even while it is still starting.
  started(child);
  const said: string[] = [];
  let found = '';
  let missing = false;
  let guess = '';
  let over = '';
  let same = false;
  for (const stream of [child.stdout!, child.stderr!]) {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split(/\r?\n/);
      rest = lines.pop()!.slice(-4000);
      for (const line of [...lines, rest]) {
        const a = addressIn(line);
        // A warning can mention the occupied port before printing the new one.
        if (a && busy && new URL(a.url).port === new URL(fallback).port) {
          same ||= a.sure;
          continue;
        }
        if (a?.sure) found ||= a.url;
        else if (a) guess ||= a.url;
      }
      said.push(...lines.filter((l) => l.trim()));
      said.splice(0, said.length - 20);
    });
  }
  child.on('error', (e) => {
    missing ||= (e as NodeJS.ErrnoException).code === 'ENOENT';
    over ||= 'It could not be started.';
  });
  child.on('exit', (code) => (over ||= `It stopped with code ${code ?? 'unknown'}.`));
  const ended = (why: string) => new Error(`The site did not start with "${run.cmd} ${run.args.join(' ')}". ${why}${said.length ? '\n\n' + said.map((l) => '  ' + stripVTControlCharacters(l)).join('\n') : ''}`);
  const until = Date.now() + PATIENCE;
  for (let turn = 0; Date.now() < until; turn++) {
    if (missing) throw absent();
    if (over) throw ended(over);
    // Prefer the line that says "Local". After a moment, any address it printed, then the usual one.
    const url = found || (turn > 8 ? guess || (busy ? '' : fallback) : '');
    if (url && (await answers(url))) return { url, child };
    // The site says it is on the usual port after all: the other program holds only one of this computer's two own addresses.
    if (!url && same && turn > 8) {
      const mine = (await loopbacks(fallback)).find((u) => !before.includes(u));
      if (mine) return { url: mine, child };
    }
    await new Promise((r) => setTimeout(r, 300));
  }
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

/** What to say when the address an editor listens on can be reached from other computers. Empty when only this one can. */
export function networkWarning(address: string): string {
  if (/^(?:::ffff:)?127\.|^::1$/i.test(address)) return '';
  return 'Check: anyone on this network can reach the editor, and sign-in is not encrypted. Put HTTPS in front of it for more than a quick test.';
}

/** The address a server really listens on, whatever name it was given. */
export function listensOn(server: Server): string {
  const at = server.address();
  return at && typeof at === 'object' ? at.address : '';
}

function git(dir: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : '';
  }
}

/** What the link "Tell us it worked" fills in. Only these four facts: nothing about the site, its folder or the person. */
export function about(framework: string, platform: string = process.platform, node: string = process.versions.node): About {
  const system = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[platform] || 'another system';
  return { version: RELEASE, framework, system, node: node.split('.')[0] };
}

export async function runStart(args: string[], flags: Flags): Promise<void> {
  checkOptions('start', args, flags);
  // Everything typed on the command line is checked before the site is started.
  const fixed = flags.port === undefined ? 0 : portFrom(flags.port, 0);
  const host = typeof flags.host === 'string' ? flags.host : '127.0.0.1';
  let proxy = proxyFrom(flags.proxy);
  const dir = siteFolder(args[0]);
  if (git(dir, ['--version']) === null) throw new Error('Pagemancer keeps the history of your site with Git. Install Git from https://git-scm.com, then run this again.');

  const site = detect(dir);
  const raw = readSettings(dir);
  const saved = !!raw;
  const kind = raw ? (raw.kind === 'source' ? 'source' : 'html') : site.kind;
  if (!saved && (site.framework === 'other' || (kind === 'source' && !site.sourceDirs.length))) throw new Error(noSiteMessage(dir));
  const overrides: Record<string, unknown> = saved ? { ...ON_THIS_COMPUTER } : settingsFor(site, 'local', '');
  // The live site's address and webhook in the settings are left alone while the editor runs here.
  overrides.local = true;
  // No settings file: this folder is being tried out, and nobody has run setup in it.
  overrides.fresh = !saved;
  overrides.about = about(site.label);
  if (flags['no-published-with']) overrides.git = { ...(raw?.git as object), publishedWith: false };

  console.log(`\nPagemancer\n\n  Site      ${site.label}${saved ? `, with the settings in ${CONFIG_FILE}` : ''}`);
  // The pages that are edited: the folder the settings name when there are settings, the one found otherwise.
  if (kind === 'html' && builtPages(dir, site, raw)) console.log(`  Check     ${BUILT_PAGES}`);

  // The site's server is stopped with the editor, however the editor ends: Ctrl+C, a failed start, or the site stopping first.
  let child: ChildProcess | undefined;
  let ending: Promise<void> | undefined;
  /** Set when the editor could not start and the site is being stopped because of that. */
  let failed = false;
  const shutdown = (code: number, say = ''): Promise<void> =>
    (ending ??= (async () => {
      if (say) console.error(say);
      if (child) await stopSite(child);
      process.exit(code);
    })());
  // Last resort, for an exit that did not go through shutdown. Nothing can be waited for here.
  process.on('exit', () => child && signalSite(child, 'SIGKILL'));
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => void shutdown(0));

  try {
    if (proxy) {
      if (!(await answers(proxy))) throw new Error(`Nothing answers at ${proxy}. Start the site first.`);
    } else if (kind === 'source') {
      const busy = await answers(site.dev);
      const own = busy ? ownServer(dir, site.dev) : false;
      if (own === true) {
        proxy = site.dev;
        console.log(`  Running   ${proxy}, already started`);
      } else {
        const run = devCommand(dir);
        if (!run) throw new Error('This project has no "dev" or "start" script. Start the site yourself, then add --proxy with its address.');
        if (!packagesInstalled(dir)) throw new Error(`The site's own packages are not installed yet. Run "${run.cmd} install" here, then run this again.`);
        console.log(`  Starting  ${run.cmd} ${run.args.join(' ')}`);
        try {
          ({ url: proxy } = await startSite(dir, site.dev, busy, run, (c) => (child = c)));
        } catch (e) {
          throw busy ? new Error(`${(e as Error).message}\n\nSomething already uses ${site.dev}. If that’s your site, run ${self()} --proxy ${site.dev}. Otherwise stop it and try again.`) : e;
        }
        console.log(`  Running   ${proxy}`);
      }
    }
    child?.on('exit', () => void (ending || failed || shutdown(1, '\nThe site stopped, so the editor stopped too.')));
    // The package manager may have ended in the moment between the site answering and this line.
    if (child && (child.exitCode !== null || child.signalCode !== null)) return await shutdown(1, '\nThe site stopped, so the editor stopped too.');

    let port = fixed || 4700;
    const name = host === '127.0.0.1' || host === '0.0.0.0' ? 'localhost' : host;
    let started: Awaited<ReturnType<typeof startServer>> | undefined;
    let reset = '';
    while (!started) {
      // The command goes by the usual address and by the settings, so it is told when this editor has another address or its own accounts.
      reset = `${self()} reset ${EMAIL}${saved || port !== 4700 ? ` --url http://${name}:${port}` : ''}`;
      overrides.reset = { command: reset, named: sameComputer(host) };
      try {
        started = await startServer({ dir, port, host, serveSite: kind === 'html' && !proxy, proxy: proxy || undefined, overrides });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw listenProblem(e, port, host);
        if (fixed || port >= 4720) throw listenProblem(e, port, host);
        port += 1;
      }
    }
    const { loaded } = started;
    const address = `http://${name}:${port}${loaded.config.basePath}`;
    const people = await loaded.app.auth.users();
    const first = !people.length;
    // What follows # stays in the browser. It is never sent over the network or written to a log.
    const who = new URLSearchParams({ name: git(dir, ['config', 'user.name']) || '', email: git(dir, ['config', 'user.email']) || '' });
    const link = first ? `${address}#/setup/${encodeURIComponent(loaded.env.setupCode)}?${who}` : address;
    const opened = flags['no-open'] !== true && openBrowser(link);
    console.log(`  Editor    ${address}\n`);
    const open = networkWarning(listensOn(started.server));
    if (open) console.log(`${open}\n`);
    if (first) console.log(`${opened ? 'Your browser is opening. If it does not, open' : 'Open'} this link to choose your password:\n\n  ${link}\n`);
    else console.log(`${opened ? 'Your browser is opening.' : 'Open the address above.'} Sign in with the account you made before.\nForgot your password? In a second terminal, ${args[0] ? '' : 'in this folder, '}run this and open the link it prints: ${(people.length === 1 ? resetFor(reset, people[0].email) : reset) + (args[0] ? ` ${folderWord(dir)}` : '')}\n`);
    console.log(`${git(dir, ['rev-parse', '--show-toplevel']) ? '' : 'This folder has no Git history yet, so Pagemancer starts one.\n'}Nothing on your site changes until you press Publish, and nothing leaves this computer.\nTo put the editor on your live site, run: ${self()} setup\nPress Ctrl+C to stop.`);
  } catch (e) {
    // A site that was started and then failed, or never answered, is not left running behind the error.
    // When the editor is already stopping (Ctrl+C while the site was starting), that is what ends this run, not the error.
    if (ending) return await ending;
    // Stopping the site here is on purpose. What went wrong is what the person is told, not that the site stopped.
    failed = true;
    if (child) await stopSite(child);
    throw e;
  }
}
