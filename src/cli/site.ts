/** Checks every command shares: the folder it was given, the settings file in it, and the options it accepts. */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { nearest, validateConfig } from '../server/config.ts';
import { detect } from './detect.ts';
import { self } from './self.ts';

export const SETTINGS_FILE = 'site-admin.config.json';
export const NO_SITE = 'No website found in this folder. Run this in the folder that holds your package.json or your HTML pages.';
export const BAD_PORT = 'Give --port a number, such as 4700.';
export const BAD_PROXY = 'Give --proxy the address of your running site, such as http://localhost:3000.';

export type Flags = Record<string, string | boolean>;

function isDir(path: string): boolean {
  return !!statSync(path, { throwIfNoEntry: false })?.isDirectory();
}

/** The oldest Node.js this runs on. The same number is in package.json under engines. */
export const NODE_FLOOR = 20;

/** The sentence for a Node.js that is too old, or nothing when it is new enough. */
export function nodeTooOld(version: string): string {
  return Number(version.split('.')[0]) >= NODE_FLOOR ? '' : `Pagemancer needs Node.js ${NODE_FLOOR} or newer. This is ${version}.`;
}

/** Folders of a workspace that hold a site, as written from its top folder. */
export function workspaceSites(dir: string, limit = 5): string[] {
  const patterns: string[] = [];
  try {
    const w = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).workspaces;
    const list = Array.isArray(w) ? w : Array.isArray(w?.packages) ? w.packages : [];
    patterns.push(...list.filter((p: unknown): p is string => typeof p === 'string'));
  } catch {
    /* no package.json, or one that cannot be read: not a workspace by this sign */
  }
  try {
    let inList = false;
    for (const line of readFileSync(join(dir, 'pnpm-workspace.yaml'), 'utf8').split(/\r?\n/)) {
      if (/^packages\s*:/.test(line)) inList = true;
      else if (/^\S/.test(line)) inList = false;
      else if (inList) {
        const m = /^\s*-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line);
        if (m) patterns.push(m[1]);
      }
    }
  } catch {
    /* no pnpm workspace file */
  }
  const folders = new Set<string>();
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) continue;
    const clean = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
    const star = clean.indexOf('*');
    if (star < 0) folders.add(clean);
    else {
      // "apps/*" and "packages/**" both name the folders directly inside.
      const parent = clean.slice(0, star).replace(/\/+$/, '');
      try {
        for (const name of readdirSync(join(dir, parent)).sort()) {
          if (!name.startsWith('.') && name !== 'node_modules') folders.add(parent ? `${parent}/${name}` : name);
        }
      } catch {
        /* the pattern names a folder that is not there */
      }
    }
  }
  const found: string[] = [];
  for (const folder of folders) {
    if (found.length >= limit) break;
    if (isDir(join(dir, folder)) && detect(join(dir, folder)).framework !== 'other') found.push(folder);
  }
  return found;
}

/** What to say when a folder holds no site: at the top of a workspace, name the folders that do. */
export function noSiteMessage(dir: string): string {
  const sites = workspaceSites(dir);
  return sites.length ? `This folder holds several projects. Run this inside the one with your website, for example: ${sites.join(', ')}` : NO_SITE;
}

/** The folder a command works in. It has to exist, and for most commands it has to hold a site. */
export function siteFolder(arg: string | undefined, o: { needSite?: boolean } = {}): string {
  const dir = resolve(arg || '.');
  if (!isDir(dir)) throw new Error(`There is no folder named ${arg || '.'} here.`);
  if (o.needSite && !existsSync(join(dir, SETTINGS_FILE)) && detect(dir).framework === 'other') throw new Error(noSiteMessage(dir));
  return dir;
}

/** Read and check a settings file. The text of the file is never repeated, because it can hold private addresses. */
export function readSettingsFile(path: string, o: { hub?: boolean } = {}): Record<string, unknown> {
  const name = path.split(/[\\/]/).pop()!;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    const line = /line (\d+)/.exec(e.message)?.[1];
    throw new Error(`${name} is not valid JSON${line ? `. Look near line ${line}` : ''}. Check it for a missing comma, quote or bracket. See docs/settings.md.`);
  }
  validateConfig(raw, name, o);
  return raw as Record<string, unknown>;
}

/** The checked settings of a site folder, or undefined when it has no settings file. */
export function readSettings(dir: string): Record<string, unknown> | undefined {
  const path = join(dir, SETTINGS_FILE);
  return existsSync(path) ? readSettingsFile(path) : undefined;
}

/** True when the project's packages are installed here or in a folder above it, as in a workspace. */
/** Whether this computer has the program, by the folders it looks for programs in. */
export function installed(cmd: string, env: NodeJS.ProcessEnv = process.env, windows = process.platform === 'win32'): boolean {
  const names = windows ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean).map((e) => cmd + e.toLowerCase()).concat(cmd) : [cmd];
  return (env.PATH || env.Path || '').split(delimiter).some((folder) => folder && names.some((n) => existsSync(join(folder, n))));
}

/**
 * The package manager a project uses: the one its package.json names, or the one its lock file belongs to.
 * A project can carry two lock files (Lovable ships one for Bun and one for npm). Then the first whose program is on this computer.
 */
export function packageManager(dir: string, named = '', has: (cmd: string) => boolean = installed): string {
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(named)) return named;
  const locks: [string, string[]][] = [['pnpm', ['pnpm-lock.yaml']], ['yarn', ['yarn.lock']], ['bun', ['bun.lock', 'bun.lockb']], ['npm', ['package-lock.json']]];
  const found = locks.filter(([, files]) => files.some((f) => existsSync(join(dir, f)))).map(([name]) => name);
  return found.find((name) => has(name)) || found[0] || 'npm';
}

export function packagesInstalled(dir: string): boolean {
  for (let at = resolve(dir); ; at = dirname(at)) {
    if (existsSync(join(at, 'node_modules')) || existsSync(join(at, '.pnp.cjs'))) return true;
    if (dirname(at) === at) return false;
  }
}

/** The options each command accepts: the ones that take a value, and the ones that are just switched on. */
export const OPTIONS: Record<string, { value: string[]; on: string[]; folders: number }> = {
  start: { value: ['port', 'host', 'proxy'], on: ['open', 'no-open', 'no-published-with'], folders: 1 },
  setup: { value: ['mode', 'storage', 'host', 'repo', 'branch', 'url'], on: ['yes', 'json', 'dry-run'], folders: 1 },
  doctor: { value: ['mode', 'storage', 'host', 'repo', 'branch', 'url', 'pages'], on: ['yes', 'json', 'dry-run'], folders: 1 },
  init: { value: ['url', 'branch'], on: ['force'], folders: 1 },
  shell: { value: ['hub', 'out'], on: [], folders: 1 },
  hub: { value: ['port', 'host'], on: [], folders: 1 },
  serve: { value: ['port', 'host', 'proxy', 'live-url', 'root'], on: ['serve-site', 'no-published-with'], folders: 1 },
  check: { value: [], on: [], folders: 1 },
  invite: { value: ['url', 'name'], on: ['owner'], folders: 2 },
  reset: { value: ['url'], on: [], folders: 2 },
  code: { value: [], on: [], folders: 1 },
};

/** Stop on an option the command does not have, naming it and the one it most resembles. */
export function checkOptions(command: string, args: string[], flags: Flags): void {
  const allowed = OPTIONS[command];
  if (!allowed) return;
  const all = [...allowed.value, ...allowed.on];
  for (const [name, given] of Object.entries(flags)) {
    if (name === 'help') continue;
    if (!all.includes(name)) {
      const close = nearest(name, all);
      throw new Error(`Unknown option --${name}.${close ? ` Did you mean --${close}?` : ''} Run ${self()} help ${command} to see the choices.`);
    }
    if (allowed.on.includes(name) && given !== true) throw new Error(`Use --${name} without a value.`);
    if (allowed.value.includes(name) && (typeof given !== 'string' || !given.trim())) throw new Error(`Provide a value for --${name}.`);
  }
  if (args.length > allowed.folders) {
    throw new Error(command === 'invite' || command === 'reset' ? 'Give one email address and one site folder.' : 'Choose one site folder.');
  }
}

/** A port typed on the command line, or the usual one. */
export function portFrom(given: string | boolean | undefined, usual: number): number {
  if (given === undefined) return usual;
  const port = typeof given === 'string' && given.trim() ? Number(given) : 0;
  if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(BAD_PORT);
  return port;
}

/** The address of a running site, as --proxy takes it. */
export function proxyFrom(given: string | boolean | undefined): string {
  if (given === undefined) return '';
  const proxy = typeof given === 'string' ? given.replace(/\/+$/, '') : '';
  if (!/^https?:\/\/[^/]+$/.test(proxy)) throw new Error(BAD_PROXY);
  return proxy;
}

/** Why a server could not open its port, in plain words. Anything else is passed on as it is. */
export function listenProblem(e: unknown, port: number, host: string): Error {
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'EADDRINUSE') return new Error(`Port ${port} is in use. Choose another with --port.`);
  if (code === 'EACCES') return new Error(`This computer does not let this account use port ${port}. Choose another with --port, such as 4700.`);
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND') return new Error(`This computer has no address ${host}. Check --host.`);
  return e instanceof Error ? e : new Error(String(e));
}
