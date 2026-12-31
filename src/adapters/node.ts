/**
 * Runs the admin as its own small server. It can also serve the site's files itself (for a
 * preview, or as the site's only server), or pass visitors through to another server.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, promises as fs, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { contentType } from '../server/app.ts';
import { createAdmin, type SiteAdmin, type SiteModules } from '../core.ts';
import { normalizeConfig, validateConfig } from '../server/config.ts';
import { builtPagesOf, eleventySettings } from '../server/built-pages.ts';
import { createFileState } from '../server/state/file.ts';
import { createBranchState } from '../server/state/branch.ts';
import { createGitHubStorage } from '../server/storage/github.ts';
import { createLocalStorage } from '../server/storage/local.ts';
import type { Env, SiteConfig } from '../server/types.ts';

export const CONFIG_FILE = 'site-admin.config.json';

export interface Loaded {
  app: SiteAdmin;
  config: SiteConfig;
  /** Folder that holds the repository (where the config file is). */
  dir: string;
  /** Folder that holds the site's served files. */
  siteDir: string;
  dataDir: string;
  env: Env;
}

export function readConfig(dir: string): Record<string, unknown> {
  const p = join(dir, CONFIG_FILE);
  if (!existsSync(p)) return {};
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    // The parser's own words can repeat what the file holds, so they are left out.
    throw new Error(`${CONFIG_FILE} is not valid JSON. Check it for a missing comma, quote or bracket. See docs/settings.md.`);
  }
  // A site that starts the editor from its own code gets the same check as the command line gives.
  validateConfig(raw, CONFIG_FILE);
  return raw as Record<string, unknown>;
}

function slug(s: string): string {
  return s.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(-60) || 'site';
}

function secretFile(dataDir: string, name: string, make: () => string): string {
  const p = join(dataDir, name);
  if (existsSync(p)) return readFileSync(p, 'utf8').trim();
  const v = make();
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(p, v, { mode: 0o600 });
  return v;
}

/**
 * The code for making the first account, when the host did not set one. Versions before 0.8.2 made a shorter one.
 * A short one is replaced while nobody has an account. After that a code opens nothing, so the file is left as it is
 * and the admin gets a new one that is never written down.
 */
function setupCode(dataDir: string, accounts: string | null): string {
  const make = () => randomBytes(8).toString('hex');
  const code = secretFile(dataDir, 'setup-code', make);
  if (code.length >= 16) return code;
  const next = make();
  if (accounts && existsSync(accounts)) {
    try {
      const users: unknown = JSON.parse(readFileSync(accounts, 'utf8'));
      if (!Array.isArray(users) || users.length) return next;
    } catch {
      return next;
    }
  }
  writeFileSync(join(dataDir, 'setup-code'), next, { mode: 0o600 });
  return next;
}

/** Build the admin for a site folder from its config file and the environment. */
export function loadSite(dirIn: string, overrides: Record<string, unknown> = {}, e: NodeJS.ProcessEnv = process.env, modules: SiteModules = {}): Loaded {
  const dir = resolve(dirIn);
  const raw = { ...readConfig(dir), ...overrides };
  const config = normalizeConfig(raw);
  const siteDir = resolve(dir, config.root || '.');
  const dataDir = resolve(
    config.state.type === 'file' && config.state.dir ? resolve(dir, config.state.dir) : e.SITE_ADMIN_DATA_DIR || join(homedir(), '.site-admin', slug(dir)),
  );
  const env: Env = {
    secret: e.SITE_ADMIN_SECRET || secretFile(dataDir, 'secret', () => randomBytes(32).toString('hex')),
    setupCode: e.SITE_ADMIN_SETUP_CODE || setupCode(dataDir, modules.state || config.state.type === 'branch' ? null : join(dataDir, 'users.json')),
    githubToken: e.SITE_ADMIN_GITHUB_TOKEN || e.GITHUB_TOKEN || '',
  };
  const sourceMode = raw.kind === 'source' || !!modules.framework;
  const g = config.storage;
  let storage = modules.storage;
  let state = modules.state;
  if (g.type === 'github' && (!storage || (!state && config.state.type === 'branch')) && !env.githubToken) {
    throw new Error('Set SITE_ADMIN_GITHUB_TOKEN so the admin can save to GitHub.');
  }
  storage ??= g.type === 'github'
    ? createGitHubStorage({ repo: g.repo, branch: g.branch, root: sourceMode ? '' : config.root, token: env.githubToken, apiUrl: g.apiUrl, publishedWith: config.git.publishedWith })
    : createLocalStorage({ dir: sourceMode ? dir : siteDir, remote: g.remote, branch: g.branch, pushCodeUpdates: config.git.pushCodeUpdates, publishedWith: config.git.publishedWith, wholeProject: sourceMode });
  if (!state && config.state.type === 'branch') {
    if (g.type !== 'github') throw new Error('state.type "branch" needs GitHub storage.');
    state = createBranchState({ repo: g.repo, branch: config.state.branch || 'site-admin-state', token: env.githubToken, apiUrl: g.apiUrl });
  }
  state ??= createFileState(dataDir);
  // On this computer the finished pages of an Eleventy site are at hand, so none of them has to be guessed.
  const built = raw.kind === 'source' && !modules.framework && g.type === 'local' && eleventySettings(dir) ? [builtPagesOf(dir)] : [];
  const app = createAdmin(raw, env, { ...modules, storage, state, ...(built.length ? { routes: [...(modules.routes || []), ...built] } : {}) });
  return { app, config, dir, siteDir, dataDir, env };
}

export { toRequest, sendResponse } from './http.ts';
import { sendResponse, toRequest } from './http.ts';

const NEVER_SERVE = /(^|\/)(\.|node_modules\/|api\/|site-admin\.config\.json$|vercel\.json$|netlify\.toml$|package(-lock)?\.json$)/iu;
/** Windows opens the same file under other names: its short name, with dots or spaces added to the end, or with a colon and more behind it. */
const OTHER_NAME = /:|~\d|[. ](\/|$)/;

/** Whether visitors may have the file at this path, written with forward slashes. Letter case never matters: many disks ignore it. */
export function mayServe(rel: string, windows = sep === '\\'): boolean {
  return !rel.includes('\0') && !rel.split('/').includes('..') && !NEVER_SERVE.test(rel) && !(windows && OTHER_NAME.test(rel));
}

/** Find the file a visitor's address points to, following the usual static hosting rules. */
export async function resolveStatic(siteDir: string, pathname: string, cleanUrls: boolean): Promise<string | null> {
  let rel: string;
  try {
    // Windows takes a backslash for a slash, so it is read as one before anything is checked.
    rel = decodeURIComponent(pathname).replace(/\\/g, '/').replace(/^\/+/, '');
  } catch {
    return null;
  }
  if (!mayServe(rel)) return null;
  const tries = rel === '' || rel.endsWith('/') ? [`${rel}index.html`] : [rel, ...(cleanUrls ? [`${rel}.html`] : []), `${rel}/index.html`];
  for (const t of tries) {
    const p = resolve(siteDir, t);
    if (p !== siteDir && !p.startsWith(siteDir + sep)) continue;
    try {
      // A link inside the site must not show visitors a file from somewhere else on this machine.
      if (!(await fs.realpath(p)).startsWith((await fs.realpath(siteDir)) + sep)) continue;
      if ((await fs.stat(p)).isFile()) return p;
    } catch {
      /* try the next one */
    }
  }
  return null;
}

export interface ServeOptions {
  dir: string;
  port: number;
  host: string;
  /** Serve the site's own files to visitors as well. */
  serveSite: boolean;
  /** Pass every other request to this address (a dev server or the running site). */
  proxy?: string;
  overrides?: Record<string, unknown>;
  modules?: SiteModules;
}

export async function startServer(o: ServeOptions): Promise<{ server: http.Server; loaded: Loaded }> {
  const loaded = loadSite(o.dir, o.overrides, process.env, o.modules);
  const { app, config, siteDir } = loaded;
  const base = config.basePath;
  const server = http.createServer(async (req, res) => {
    try {
      const pathname = (req.url || '/').split('?')[0];
      if (pathname === base || pathname.startsWith(base + '/')) {
        await sendResponse(res, await app.fetch(await toRequest(req)));
        return;
      }
      if (o.proxy) {
        await proxy(req, res, o.proxy);
        return;
      }
      if (o.serveSite) {
        const file = await resolveStatic(siteDir, pathname, config.cleanUrls);
        if (file) {
          const data = await fs.readFile(file);
          res.writeHead(200, { 'content-type': contentType(file), 'cache-control': 'no-cache', 'content-length': data.length });
          res.end(req.method === 'HEAD' ? undefined : data);
          return;
        }
        const missing = await resolveStatic(siteDir, '/404.html', false);
        res.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
        res.end(missing ? await fs.readFile(missing) : 'Page not found');
        return;
      }
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    } catch (e) {
      console.error('[site-admin]', e);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('Something went wrong.');
    }
  });
  if (o.proxy) {
    // Live connections (a dev server pushing fresh code to the page) are passed straight through.
    const t = new URL(o.proxy);
    server.on('upgrade', (req, socket, head) => {
      const up = net.connect(Number(t.port) || 80, bare(t.hostname), () => {
        const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
        // The other server sees the request as its own, the way it would without this one in front.
        for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${/^host$/i.test(req.rawHeaders[i]) ? t.host : /^origin$/i.test(req.rawHeaders[i]) ? t.origin : req.rawHeaders[i + 1]}`);
        up.write(lines.join('\r\n') + '\r\n\r\n');
        if (head.length) up.write(head);
        socket.pipe(up);
        up.pipe(socket);
      });
      up.on('error', () => socket.destroy());
      socket.on('error', () => up.destroy());
    });
  }
  await new Promise<void>((ok, bad) => {
    server.once('error', bad);
    server.listen(o.port, o.host, ok);
  });
  return { server, loaded };
}

/** An address as a connection wants it: http://[::1]:5173 is written with brackets, and the computer is called ::1. */
const bare = (hostname: string): string => hostname.replace(/^\[|\]$/g, '');

function proxy(req: http.IncomingMessage, res: http.ServerResponse, target: string): Promise<void> {
  return new Promise((done) => {
    const t = new URL(target);
    const secure = t.protocol === 'https:';
    const up = (secure ? https : http).request(
      { host: bare(t.hostname), servername: secure ? t.hostname : undefined, port: t.port || (secure ? 443 : 80), path: req.url, method: req.method, headers: { ...req.headers, host: t.host, ...(req.headers.origin ? { origin: t.origin } : {}), 'x-forwarded-host': req.headers.host || t.host } },
      (r) => {
        const headers = { ...r.headers };
        // The page is shown inside the admin on this address, so rules written for the site's own address are dropped.
        delete headers['content-security-policy'];
        delete headers['x-frame-options'];
        delete headers['strict-transport-security'];
        if (typeof headers.location === 'string' && headers.location.startsWith(t.origin)) headers.location = headers.location.slice(t.origin.length) || '/';
        res.writeHead(r.statusCode || 502, headers);
        r.pipe(res);
        r.on('end', done);
      },
    );
    up.on('error', () => {
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' });
      res.end('The site is not answering.');
      done();
    });
    req.pipe(up);
  });
}
