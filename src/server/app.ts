/**
 * The whole admin as one function: Request in, Response out. It runs the same way inside a
 * plain Node server, a serverless function, or a Next.js route.
 */
import { Auth, type AuthProvider, passwordProblem, publicUser, safeEqual, sha256, token as newToken, validEmail } from './auth.ts';
import { classifyPath, isImagePath, isMediaPath, matcher, pageUrl, safeRelative } from './config.ts';
import { addsRisk, codeProblem, DESIGN_OWNER, movesSections, onlyTheme, pageSettings, svgProblem, themeProblem } from './guard.ts';
import { pageMeta, type PageMeta } from './pages.ts';
import { sectionOrder } from '../engine/section-order.ts';
import { componentValues, type EditableComponent } from '../engine/components.ts';
import { blockSite } from '../engine/block-site.ts';
import { blocksAt, changeBlock, type BlockOp, type BlockSite } from '../engine/blocks.ts';
import { indexFile } from '../engine/live-index.ts';
import type { SourceFile } from '../engine/live-types.ts';
import { writeEntries } from '../engine/live-write.ts';
import { readHead, writeHead } from '../engine/head.ts';
import { besidePage, copyPage, isBeside, maybeBeside, PageError, pageSource, removePage, runsOnServer } from '../engine/page-copy.ts';
import { SourceDoc } from '../engine/source.ts';
import { HttpError, ownerError } from './errors.ts';
import { Limiter, waitMessage, Window, type Limit } from './limit.ts';
import type { Spot, TemplateWords } from '../engine/template-words.ts';
import { discoverRoutes, type RouteProvider } from './modules.ts';
import type { PageCounts, PageReport } from '../engine/why.ts';
import { readText, tryText } from './text.ts';
import { createThemeReader } from './theme.ts';
import { markSvg } from '../admin/brand.ts';
import { sameComputer } from '../admin/setup-link.ts';
import type { About, Change, ChangeRequest, Env, NotSent, Role, SiteConfig, StateStore, Storage, User } from './types.ts';
import { addRedirectLine, addVercelRedirect, forwardPage, updateSitemap, type SitemapOps } from './upkeep.ts';

export interface AppDeps {
  config: SiteConfig;
  storage: Storage;
  state: StateStore;
  env: Env;
  auth?: AuthProvider;
  /** Built admin files: name -> content. */
  assets: Record<string, { body: string | Uint8Array; type: string }>;
  /** Build id used to bust browser caches. */
  version: string;
  /** Origins (https://example.com) allowed to call the API from a statically hosted admin page. */
  allowedOrigins?: string[];
  /** Reads framework source files for live editing. Present only when the site is built from source. */
  source?: SourceReader;
  routes?: readonly RouteProvider[];
  components?: readonly EditableComponent[];
  fetch?: typeof fetch;
  /** The editor runs on somebody's own computer, started by the plain command. Nothing here is live, and nothing may leave for the live site. */
  local?: boolean;
  /** Only with `local`: the folder has no settings file, so setup has not been run there. */
  fresh?: boolean;
  /** Only with `fresh`: what the owner may put in a note that says it worked. */
  about?: About;
  /** Only with `local`: the command that makes a link for a new password. `named` when nobody but this computer can reach the editor, so the account may be named. */
  reset?: { command: string; named: boolean };
}

/** Access to the files a framework site is built from (everything in the repository, not only pages). */
export interface SourceReader {
  /** `templates` says the site has templates whose words are not among the entries. `words` can name the one some words are in. */
  index(): Promise<{ head: string; entries: unknown[]; impact?: import('../engine/impact.ts').ImpactMap; templates?: boolean }>;
  read(path: string): Promise<{ content: string; sha: string } | null>;
  /** Check that a write is allowed, returning a reason when it is not. */
  canWrite(path: string): boolean;
  /** True for any file in the folders this reader reads, whatever it holds. Stylesheets are found with it. Without it, the site's design values cannot be changed. */
  reads?(path: string): boolean;
  /** The file with some of its pieces of text replaced. Throws 'source changed' when a piece is no longer where it was. */
  apply(path: string, edits: { start: number; end: number; newText: string; was?: string }[], from?: string): Promise<{ base: string; sha: string | null; content: string } | null>;
  /** Which pieces of text differ between the saved file and another version of it. null edits: more than wording differs. */
  diff(path: string, content: string, from?: string): Promise<{ base: string; sha: string | null; edits: { start: number; end: number; newText: string }[] | null } | null>;
  routes(): Promise<{ url: string; file: string; title?: string }[]>;
  /** Every file the index reads, with its content. Without it, parts and pages cannot be copied, moved or removed. */
  files?(recent?: boolean): Promise<SourceFile[]>;
  /** Address -> file, when the site's own settings say which file makes each page. Read together with `files`. */
  pages?(): ReadonlyMap<string, string> | undefined;
  /** The template that words on a page come from, when the reader can tell. */
  words?(spot: Spot): Promise<TemplateWords>;
  /** Why words on a page can't be changed. `all` also names files only an owner should hear about. */
  explain?(texts: string[], counts: PageCounts, all: boolean): Promise<PageReport>;
}

/** One change to a part of a page, with the wording changed before it. Replayed here to check an editor's publish. */
export interface BlockStep {
  texts: [number, string][];
  at: [number, number];
  op: BlockOp;
}

interface PageCopy {
  from: string;
  to: string;
  title: string;
  /** The date a copied post was given. */
  day?: string;
}

interface PublishBody {
  message: string;
  changes: Change[];
  copyOf?: Record<string, string>;
  moved?: { from: string; to: string }[];
  /** New pages in this publish, so the server can make the same copy and compare. */
  pages?: PageCopy[];
  steps?: Record<string, BlockStep[]>;
}

export function replayBlocks(path: string, content: string, steps: BlockStep[]): string {
  for (const s of steps) {
    const entries = indexFile({ path, content });
    content = writeEntries(content, s.texts.map(([i, newText]) => {
      if (!entries[i]) throw new Error('source changed');
      return { entry: entries[i], newText };
    }));
    content = changeBlock(path, content, s.at[0], s.at[1], s.op).content;
  }
  return content;
}

const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const MAX_MEDIA_BYTES = 20 * 1024 * 1024;
const MAX_BODY_BYTES = 60 * 1024 * 1024;
/** Nobody has signed in yet, so all that is expected is a small form. */
const MAX_OPEN_BODY_BYTES = 16 * 1024;
const SETUP_TRIES: Limit = ['setup', 20];
/** How often one address may ask, within a minute, before anybody has signed in. A whole office can share an address. */
const BOOTS = 240;
const SETUPS = 30;
/** How long it is remembered that the site has an owner. */
const OWNER_KNOWN = 30_000;
/** What the live check waits for and reads at most. */
const LIVE_WAIT = 10_000;
const LIVE_BYTES = 2 * 1024 * 1024;
/** How many times a page that moved is followed to its new address. */
const LIVE_STEPS = 5;
const SERVER_PAGE = 'This page runs code on the server, so only an owner can copy it. Start from another page, or ask an owner.';
const NO_STRUCTURE = 'You do not have permission to move sections.';

const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  pdf: 'application/pdf',
  mp3: 'audio/mpeg',
  mp4: 'video/mp4',
  webm: 'video/webm',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  woff: 'font/woff',
  woff2: 'font/woff2',
};

export function contentType(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
  return TYPES[ext] || 'application/octet-stream';
}

export interface SiteAdmin {
  fetch(request: Request): Promise<Response>;
  auth: AuthProvider;
  config: SiteConfig;
}

export function createSiteAdmin(deps: AppDeps): SiteAdmin {
  const { config: cfg, storage, state, env } = deps;
  const auth: AuthProvider = deps.auth ?? new Auth(state, env.secret);
  const sessionAge = auth.maxAge ?? Auth.maxAge;
  /** Each site gets its own cookie name, so two sites on one host (different ports or folders) never sign each other out. */
  const COOKIE = `sa_${sha256(`${env.secret}:cookie`).slice(0, 10)}`;
  const base = cfg.basePath;
  const components = new Map<string, EditableComponent>();
  const ids = new Set<string>();
  for (const spec of deps.components ?? []) {
    if (!/^[a-z][a-z0-9-]*$/.test(spec.id) || ids.has(spec.id) || components.has(spec.file) ||
        !safeRelative(spec.file) || !spec.file.endsWith('.json') || !deps.source?.canWrite(spec.file)) {
      throw new Error('Give each component a unique ID and a writable JSON file.');
    }
    if (!spec.fields.length || new Set(spec.fields.map(f => f.key)).size !== spec.fields.length ||
        spec.fields.some(f => !f.key || !f.label || (f.type === 'select' && !f.options?.length))) {
      throw new Error('Check the field names and choices for ' + spec.label + '.');
    }
    const order = spec.fields.find(f => f.type === 'order');
    if (order) {
      const ids = order.options?.map(item => item.value) ?? [];
      if (spec.fields.length !== 1 || order.key !== 'order' || !sectionOrder(ids.join(','), ids)) {
        throw new Error('A layout needs one order field with distinct section IDs.');
      }
    }
    components.set(spec.file, spec);
    ids.add(spec.id);
  }
  const limiter = new Limiter(state);
  const metaCache = new Map<string, PageMeta>();
  const isPage = matcher(cfg.pages);
  const isExcluded = matcher(cfg.exclude);
  /** The editor's own files can sit among the site's. They are never part of its design. */
  const own = (p: string) => [cfg.basePath.slice(1), 'site-admin', 'pagemancer'].some((d) => p.startsWith(d + '/'));
  // Design values live in the site's stylesheets, and in the style blocks of plain pages.
  const theme = createThemeReader(storage, (p) => {
    if (!safeRelative(p) || isExcluded(p) || own(p)) return false;
    if (/\.html?$/i.test(p)) return classifyPath(cfg, p) === 'page';
    return deps.source ? !!deps.source.reads?.(p) : true;
  });
  /** A stylesheet whose design values an owner may change. Pages with a style block are published as pages. */
  const isStyles = (p: string) => /\.css$/i.test(p) && theme.has(p);
  const doFetch = deps.fetch || fetch;
  const boots = new Window(BOOTS);
  const setups = new Window(SETUPS);

  // ------------------------------------------------------------ helpers

  function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(data), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers },
    });
  }

  function isHttps(req: Request): boolean {
    return (req.headers.get('x-forwarded-proto') || new URL(req.url).protocol.replace(':', '')) === 'https';
  }

  function cookieHeader(req: Request, value: string, maxAge: number, name = COOKIE): string {
    return `${name}=${value}; Path=${base}; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${isHttps(req) ? '; Secure' : ''}`;
  }

  function readCookie(req: Request): string | undefined {
    const bearer = req.headers.get('authorization');
    if (bearer && bearer.startsWith('Bearer ')) return bearer.slice(7).trim();
    return cookie(req, COOKIE);
  }

  function cookie(req: Request, name: string): string | undefined {
    for (const part of (req.headers.get('cookie') || '').split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return undefined;
  }

  /** A signed-in answer: the session cookie, and a note that this browser has been here before. */
  async function welcome(req: Request, u: User, data: Record<string, unknown>): Promise<Response> {
    const session = await auth.sessionFor(u);
    const res = json({ ...data, token: crossOrigin(req) ? session : undefined }, 200, { 'set-cookie': cookieHeader(req, session, sessionAge) });
    const known = auth.knownFor?.(u);
    if (known) res.headers.append('set-cookie', cookieHeader(req, known, 365 * 86400, `${COOKIE}_k`));
    return res;
  }

  function ip(req: Request): string {
    // The last address was added by the server in front of this one. Anything before it was sent by the visitor.
    return (req.headers.get('x-forwarded-for') || '').split(',').pop()!.trim() || req.headers.get('x-real-ip') || 'local';
  }

  function crossOrigin(req: Request): string | null {
    const origin = req.headers.get('origin');
    if (!origin) return null;
    const host = req.headers.get('x-forwarded-host') || req.headers.get('host') || new URL(req.url).host;
    // Same host counts as the site itself, whatever the scheme: a proxy that ends TLS may not say so.
    try {
      if (new URL(origin).host === host) return null;
    } catch {
      return origin;
    }
    return origin;
  }

  function corsHeaders(req: Request): Record<string, string> {
    const origin = crossOrigin(req);
    if (!origin || !(deps.allowedOrigins || []).includes(origin)) return {};
    return {
      'access-control-allow-origin': origin,
      'access-control-allow-headers': 'content-type, authorization, x-site-admin',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'access-control-max-age': '600',
      vary: 'Origin',
    };
  }

  async function body<T>(req: Request, max = MAX_BODY_BYTES): Promise<T> {
    const tooMuch = () => new HttpError(413, 'That is too much to send at once. Try fewer or smaller files.');
    if (Number(req.headers.get('content-length') || 0) > max) throw tooMuch();
    // The size in the header is only a claim, so count what arrives.
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = req.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) throw tooMuch();
      chunks.push(value);
    }
    let data: unknown;
    try {
      data = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    } catch {
      throw new HttpError(400, 'The request could not be read.');
    }
    if (!data || typeof data !== 'object') throw new HttpError(400, 'The request could not be read.');
    return data as T;
  }

  async function need(req: Request, role?: Role): Promise<User> {
    const u = await auth.verify(readCookie(req));
    if (!u) throw new HttpError(401, 'Please sign in again.');
    if (role === 'owner' && u.role !== 'owner') throw new HttpError(403, 'Only an owner can do that.');
    return u;
  }

  let ownerSeen = 0;
  let asking: Promise<boolean> | undefined;

  /** Whether the site has an owner yet. Remembered for a moment, so a stranger cannot make the server read the accounts over and over. */
  async function hasOwner(): Promise<boolean> {
    if (Date.now() - ownerSeen < OWNER_KNOWN) return true;
    const mine = (asking ??= auth.users().then((list) => list.length > 0).finally(() => (asking = undefined)));
    const yes = await mine;
    if (yes) ownerSeen = Date.now();
    return yes;
  }

  /** Called after every change to the accounts. */
  function accountsChanged(): void {
    ownerSeen = 0;
    asking = undefined;
  }

  function can(u: User, what: keyof SiteConfig['editor']): boolean {
    return u.role === 'owner' || cfg.editor[what];
  }

  function hook(event: string, data: Record<string, unknown>): void {
    // On somebody's own computer nothing is live, so the live site's host is told nothing.
    if (!cfg.webhook || deps.local) return;
    doFetch(cfg.webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event, site: cfg.siteName, at: new Date().toISOString(), ...data }),
    }).catch(() => undefined);
  }

  /**
   * The answer to anything that saved a change. A change that is saved here but has not reached the publishing branch
   * is still a success, and the answer says so. The host is told to rebuild only once the change is there to build from.
   */
  function committed(r: { commit?: string; notSent?: NotSent }, event: string, data: Record<string, unknown>, more: Record<string, unknown> = {}): Response {
    if (!r.notSent) hook(event, { ...data, commit: r.commit });
    return json({ commit: r.commit, ...more, ...(r.notSent ? { notSent: r.notSent } : {}) });
  }

  /** Bring in changes made elsewhere, for a page that is only opened. Never commits or pushes: a link on another site can make a signed-in person open one. */
  async function refresh(): Promise<void> {
    // A storage made by a site's own developer may have no refresh. Its sync may push, so it waits for a press.
    await storage.refresh?.().catch(() => undefined);
  }

  /** Bring in changes made elsewhere and send what is waiting. When that sent a change an earlier publish could not, the host hears of it now. */
  async function sync(): Promise<void> {
    const r = await storage.sync().catch(() => undefined);
    if (r && r.caughtUp) hook('publish', { by: '', message: 'Saved changes sent', files: [], commit: r.commit ?? (await storage.head().catch(() => '')) });
  }

  /** How a page is named in a message: by its title when it has one. */
  function named(content: unknown): string {
    let title = '';
    try {
      title = typeof content === 'string' ? pageMeta(content).title.slice(0, 80) : '';
    } catch {
      /* a page that cannot be read has no name to show */
    }
    return title ? `"${title}"` : 'this page';
  }

  function linkFor(req: Request, t: string): string {
    const origin = siteOrigin(req);
    return `${origin}${base}/#/welcome/${t}`;
  }

  function siteOrigin(req: Request): string {
    const caller = crossOrigin(req);
    if (caller && deps.allowedOrigins?.includes(caller)) return caller;
    return `${isHttps(req) ? 'https' : 'http'}://${req.headers.get('x-forwarded-host') || req.headers.get('host') || new URL(req.url).host}`;
  }

  async function metaFor(path: string, sha: string): Promise<PageMeta | null> {
    const hit = metaCache.get(sha);
    if (hit) return hit;
    const f = await storage.read(path);
    if (!f) return null;
    const m = pageMeta(readText(f.bytes));
    if (metaCache.size > 2000) metaCache.clear();
    metaCache.set(f.sha, m);
    return m;
  }

  function listable(path: string): boolean {
    return safeRelative(path) && !isExcluded(path);
  }

  // ------------------------------------------------------------ routes

  async function api(req: Request, path: string, url: URL): Promise<Response> {
    const m = req.method;
    const mutating = m !== 'GET' && m !== 'HEAD';
    if (mutating) {
      if (req.headers.get('x-site-admin') !== '1') throw new HttpError(400, "This request didn't come from the editor, so it was refused. Reload the editor and try again.");
      const origin = crossOrigin(req);
      if (origin && !(deps.allowedOrigins || []).includes(origin)) throw new HttpError(403, 'This address is not allowed to use the admin.');
    }

    // ---- before sign-in
    if (path === 'boot' && m === 'GET') {
      if (!boots.take(ip(req))) throw new HttpError(429, waitMessage(1));
      const owned = await hasOwner();
      const me = await auth.verify(readCookie(req));
      // Only for a page opened on the computer itself. Whoever opens the editor under another name gets neither the command nor the email.
      const reset = deps.local && owned && deps.reset && sameComputer(siteOrigin(req).replace(/^https?:\/\//, '').replace(/:\d+$/, '')) ? deps.reset : undefined;
      const people = reset?.named ? await auth.users() : [];
      return json({
        siteName: cfg.siteName,
        brand: cfg.brand,
        needsSetup: !owned,
        user: me ? publicUser(me) : null,
        editor: cfg.editor,
        parts: !!deps.source?.files,
        mode: deps.source ? 'source' : 'html',
        storage: storage.kind,
        version: deps.version,
        // On somebody's own computer every link opens the site there. The saved address is only for reading its sitemap and for addresses written into pages.
        ...(deps.local ? { local: true, liveUrl: siteOrigin(req), publicUrl: cfg.liveUrl, ...(deps.fresh ? { fresh: true, ...(deps.about && me?.role === 'owner' ? { about: deps.about } : {}) } : {}) } : { liveUrl: cfg.liveUrl }),
        ...(reset ? { reset: { command: reset.command, email: people.length === 1 ? people[0].email : '' } } : {}),
        sitemap: cfg.sitemap,
        cleanUrls: cfg.cleanUrls,
        mediaDir: cfg.mediaDir,
        collections: cfg.collections,
        blockInEditor: cfg.blockInEditor,
      });
    }
    if (path === 'setup' && m === 'POST') {
      if (!setups.take(ip(req))) throw new HttpError(429, waitMessage(1));
      const b = await body<{ code: string; email: string; name: string; password: string }>(req, MAX_OPEN_BODY_BYTES);
      if (await hasOwner()) throw new HttpError(409, 'This site already has an owner. Sign in instead.');
      const wait = await limiter.wait([SETUP_TRIES]);
      if (wait) throw new HttpError(429, waitMessage(wait));
      if (!env.setupCode || !safeEqual(sha256(String(b.code || '').trim()), sha256(env.setupCode.trim()))) {
        await limiter.miss([SETUP_TRIES]);
        throw new HttpError(403, 'That setup code is not right.');
      }
      if (!validEmail(b.email || '')) throw new HttpError(400, 'Enter a real email address.');
      const pp = passwordProblem(b.password);
      if (pp) throw new HttpError(400, pp);
      const u = await auth.createOwner(b.email.trim(), String(b.name || '').trim().slice(0, 80), b.password).finally(accountsChanged);
      return welcome(req, u, { user: publicUser(u) });
    }
    if (path === 'login' && m === 'POST') {
      const b = await body<{ email: string; password: string }>(req, MAX_OPEN_BODY_BYTES);
      const r = await auth.login(String(b.email || '').trim(), String(b.password || ''), ip(req), cookie(req, `${COOKIE}_k`));
      if (!r.user) throw new HttpError(401, r.error || 'That email and password do not match.');
      return welcome(req, r.user, { user: publicUser(r.user) });
    }
    if (path === 'logout' && m === 'POST') {
      const session = readCookie(req);
      if (session) await auth.logout?.(session);
      return json({ ok: true }, 200, { 'set-cookie': cookieHeader(req, '', 0) });
    }
    if (path === 'link' && m === 'GET') {
      const u = await auth.linkInfo(url.searchParams.get('token') || '');
      if (!u) throw new HttpError(404, 'This link has expired or was already used. Ask for a new one.');
      return json({ email: u.email, name: u.name, isNew: !u.hash });
    }
    if (path === 'link' && m === 'POST') {
      const b = await body<{ token: string; password: string; name?: string }>(req, MAX_OPEN_BODY_BYTES);
      const pp = passwordProblem(b.password);
      if (pp) throw new HttpError(400, pp);
      const u = await auth.useLink(String(b.token || ''), b.password, b.name ? String(b.name).trim().slice(0, 80) : undefined).finally(accountsChanged);
      if (!u) throw new HttpError(404, 'This link has expired or was already used. Ask for a new one.');
      return welcome(req, u, { user: publicUser(u) });
    }

    // ---- signed in
    const me = await need(req);

    if (path === 'password' && m === 'POST') {
      const b = await body<{ current: string; next: string }>(req);
      const pp = passwordProblem(b.next);
      if (pp) throw new HttpError(400, pp);
      const err = await auth.changePassword(me.id, String(b.current || ''), b.next);
      if (err) throw new HttpError(400, err);
      const fresh = (await auth.byId(me.id))!;
      return welcome(req, fresh, { ok: true });
    }
    if (path === 'profile' && m === 'POST') {
      const b = await body<{ name: string }>(req);
      await auth.updateUser(me.id, { name: String(b.name || '').trim().slice(0, 80) });
      return json({ ok: true });
    }

    // ---- people
    if (path === 'users' && m === 'GET') {
      await need(req, 'owner');
      return json({ users: (await auth.users()).map(publicUser) });
    }
    if (path === 'users' && m === 'POST') {
      await need(req, 'owner');
      const b = await body<{ email: string; name: string; role: Role }>(req);
      if (!validEmail(b.email || '')) throw new HttpError(400, 'Enter a real email address.');
      const role: Role = b.role === 'owner' ? 'owner' : 'editor';
      try {
        const r = await auth.invite(b.email.trim(), String(b.name || '').trim().slice(0, 80), role).finally(accountsChanged);
        const link = linkFor(req, r.token);
        hook('invite', { email: r.user.email, role, link, by: me.email });
        return json({ user: publicUser(r.user), link });
      } catch (e) {
        if (ownerError(e)) throw e;
        console.error('[site-admin]', e);
        throw new HttpError(500, 'The invite could not be made. Try again in a minute.');
      }
    }
    const userMatch = /^users\/([\w-]+)(\/link)?$/.exec(path);
    if (userMatch) {
      await need(req, 'owner');
      const id = userMatch[1];
      if (userMatch[2] && m === 'POST') {
        const t = await auth.newLink(id);
        if (!t) throw new HttpError(404, 'Account not found.');
        return json({ link: linkFor(req, t) });
      }
      if (m === 'PATCH') {
        const b = await body<{ name?: string; role?: Role }>(req);
        const err = await auth.updateUser(id, { name: b.name === undefined ? undefined : String(b.name).trim().slice(0, 80), role: b.role === 'owner' ? 'owner' : b.role === 'editor' ? 'editor' : undefined }).finally(accountsChanged);
        if (err) throw new HttpError(400, err);
        return json({ ok: true });
      }
      if (m === 'DELETE') {
        if (id === me.id) throw new HttpError(400, 'You cannot remove your own account.');
        const err = await auth.removeUser(id).finally(accountsChanged);
        if (err) throw new HttpError(400, err);
        return json({ ok: true });
      }
    }

    // ---- the site
    if (path === 'sync' && m === 'POST') {
      // On somebody's own computer nothing is committed until they publish or undo, so their unfinished work stays as it is.
      if (deps.local) {
        await refresh();
        return json({ ok: true });
      }
      // Keeps what was changed in the folder as a commit of its own, so History is complete, and sends what is waiting.
      await storage.snapshot?.();
      await sync();
      return json({ ok: true });
    }
    if (path === 'site' && m === 'GET') {
      await refresh();
      const [head, files] = await Promise.all([storage.head(), storage.list()]);
      const pages: Record<string, unknown>[] = [];
      const media: Record<string, unknown>[] = [];
      // A site built from code has no HTML files to edit: its pages are the addresses it serves.
      const pageFiles = deps.source ? [] : files.filter((f) => /\.html?$/i.test(f.path) && isPage(f.path) && listable(f.path));
      const unreadable: string[] = [];
      const metas = await mapLimit(pageFiles, 8, (f) => metaFor(f.path, f.sha).catch((e) => {
        // Only a page in an older text format is named. One the storage could not hand over may be fine in a minute.
        if (e instanceof HttpError && e.status === 422) unreadable.push(f.path);
        return null;
      }));
      const forwards: { from: string; to: string }[] = [];
      pageFiles.forEach((f, i) => {
        const meta = metas[i];
        if (!meta) return;
        // A page that only sends visitors on to a new address is not a page to edit.
        if (meta.forward && meta.words < 20) forwards.push({ from: pageUrl(cfg, f.path), to: meta.forward });
        else pages.push({ path: f.path, url: pageUrl(cfg, f.path), sha: f.sha, size: f.size, ...meta });
      });
      for (const f of files) {
        if (isMediaPath(f.path) && listable(f.path)) media.push({ path: f.path, sha: f.sha, size: f.size, image: isImagePath(f.path) });
      }
      const routes = deps.source ? await discoverRoutes(deps.source, deps.routes, base) : [];
      const layouts = [...components.values()].filter(component => component.fields[0].type === 'order');
      return json({ head, pages, unreadable: unreadable.sort(), media, routes, forwards, ...(layouts.length ? { layouts } : {}), hasSitemap: files.some((f) => /(^|\/)sitemap\.xml$/.test(f.path)), notSent: storage.notSent?.() ?? false });
    }
    if (path === 'file' && m === 'GET') {
      const p = url.searchParams.get('path') || '';
      const ref = url.searchParams.get('ref') || undefined;
      const wording = !!deps.source && safeRelative(p) && deps.source.canWrite(p);
      if (classifyPath(cfg, p) !== 'page' && !wording && !isStyles(p)) throw new HttpError(404, 'That page does not exist.');
      if (ref && !/^[0-9a-f]{7,40}\^?$/.test(ref)) throw new HttpError(400, "That saved version can't be found.");
      const f = await storage.read(p, ref);
      if (!f) throw new HttpError(404, 'That page does not exist.');
      return json({ path: p, sha: f.sha, content: readText(f.bytes) });
    }
    if (path === 'raw' && m === 'GET') {
      const p = url.searchParams.get('path') || '';
      if (classifyPath(cfg, p) !== 'media') throw new HttpError(404, 'File not found.');
      const f = await storage.read(p);
      if (!f) throw new HttpError(404, 'File not found.');
      return new Response(f.bytes as unknown as BodyInit, {
        headers: {
          'content-type': contentType(p),
          'cache-control': 'private, max-age=300',
          'x-content-type-options': 'nosniff',
          'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        },
      });
    }
    if (path === 'theme' && m === 'GET') {
      await refresh();
      return json(await theme.list());
    }
    if (path === 'publish' && m === 'POST') {
      const b = await body<PublishBody>(req);
      return publish(me, b);
    }
    if (path === 'history' && m === 'GET') {
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 30)));
      const skip = Math.max(0, Number(url.searchParams.get('skip') || 0));
      const p = url.searchParams.get('path') || undefined;
      if (p && !safeRelative(p)) throw new HttpError(400, "That file can't be opened here.");
      await refresh();
      const commits = await storage.history({ path: p, limit, skip });
      return json({ commits });
    }
    if (path === 'revert' && m === 'POST') {
      const b = await body<{ id: string }>(req);
      if (!/^[0-9a-f]{7,40}$/.test(b.id || '')) throw new HttpError(400, "That saved version can't be found.");
      if (me.role !== 'owner') {
        // Editors may only undo changes that touched pages and media, never code.
        // Git says what this very commit changed. An entry in the History list is made from text other people wrote.
        const files = (await storage.filesOf?.(b.id)) ?? [];
        if (!files.length || files.some((f) => !classifyPath(cfg, f.path))) throw new HttpError(403, 'Only an owner can undo that change.');
        // Undoing must not bring back a script or an embed an owner took out.
        for (const f of files) {
          if (classifyPath(cfg, f.path) !== 'page' || f.status === 'added') continue;
          const [now, old] = await Promise.all([storage.read(f.path), storage.read(f.path, b.id + '^')]);
          if (old && addsRisk(now ? readText(now.bytes) : '', readText(old.bytes))) throw new HttpError(403, 'Only an owner can undo that change.');
        }
      }
      const r = await storage.revert(b.id, { name: me.name || me.email, email: me.email });
      if (r.conflict) throw new HttpError(409, 'Later changes build on this one, so it cannot be undone on its own. Open the page and change it back by hand.');
      metaCache.clear();
      return committed(r, 'undo', { by: me.email });
    }
    if (path === 'live' && m === 'GET') {
      const p = url.searchParams.get('path') || '';
      if (classifyPath(cfg, p) !== 'page') throw new HttpError(404, 'That page does not exist.');
      return json(await liveCheck(req, p));
    }

    // ---- change requests
    if (path === 'requests' && m === 'GET') {
      return json({ requests: (await state.get<ChangeRequest[]>('requests')) || [] });
    }
    if (path === 'requests' && m === 'POST') {
      const b = await body<{ page: string; text: string }>(req);
      const text = String(b.text || '').trim().slice(0, 4000);
      if (!text) throw new HttpError(400, 'Describe the change you need.');
      const r: ChangeRequest = { id: newToken(8), from: me.email, page: String(b.page || '').slice(0, 300), text, createdAt: new Date().toISOString(), status: 'open' };
      await state.update<ChangeRequest[]>('requests', (cur) => [r, ...(cur || [])].slice(0, 500));
      hook('change-request', { from: me.email, page: r.page, text: r.text });
      return json({ request: r });
    }
    const reqMatch = /^requests\/([\w-]+)$/.exec(path);
    if (reqMatch && m === 'PATCH') {
      await need(req, 'owner');
      const b = await body<{ status: 'open' | 'done' }>(req);
      await state.update<ChangeRequest[]>('requests', (cur) => {
        const r = (cur || []).find((x) => x.id === reqMatch[1]);
        if (!r) return undefined;
        r.status = b.status === 'done' ? 'done' : 'open';
        return cur!;
      });
      return json({ ok: true });
    }

    // ---- framework source (live editing)
    if (deps.source) {
      if (path === 'source/index' && m === 'GET') {
        await refresh();
        const index = await deps.source.index();
        if (url.searchParams.get('scope') === '1') return json({ head: index.head, impact: index.impact });
        return json(components.size ? { ...index, components: [...components.values()] } : index);
      }
      if (path === 'source/routes' && m === 'GET') {
        return json({ routes: await discoverRoutes(deps.source, deps.routes, base) });
      }
      if (path === 'source/apply' && m === 'POST') {
        const b = await body<{ path: string; from?: string; edits: { start: number; end: number; newText: string; was?: string }[] }>(req);
        const p = String(b.path || '');
        if (!safeRelative(p) || !deps.source.canWrite(p)) throw new HttpError(404, 'File not found.');
        const edits = (Array.isArray(b.edits) ? b.edits : []).map((e) => ({ start: Number(e.start), end: Number(e.end), newText: String(e.newText ?? ''), was: typeof e.was === 'string' ? e.was : undefined }));
        if (edits.some((e) => !Number.isInteger(e.start) || !Number.isInteger(e.end) || e.newText.length > 20000)) throw new HttpError(400, 'That change could not be read.');
        try {
          const r = await deps.source.apply(p, edits, typeof b.from === 'string' ? b.from : undefined);
          if (!r) throw new HttpError(404, 'File not found.');
          return json(r);
        } catch (e) {
          if (ownerError(e)) throw e;
          if ((e as Error)?.message === 'not a number') throw new HttpError(400, 'This is a number in the site\'s files. Use digits only, like 24.99.');
          throw new HttpError(409, 'The site\'s code changed in that spot a moment ago. The page will reload so you can try again.', { stale: true });
        }
      }
      if (path === 'source/diff' && m === 'POST') {
        const b = await body<{ path: string; content: string; from?: string }>(req);
        const p = String(b.path || '');
        if (!safeRelative(p) || !deps.source.canWrite(p)) throw new HttpError(404, 'File not found.');
        const r = await deps.source.diff(p, String(b.content ?? ''), typeof b.from === 'string' ? b.from : undefined);
        if (!r) throw new HttpError(404, 'File not found.');
        return json(r);
      }
      if (path === 'source/words' && m === 'POST') {
        const b = await body<Partial<Spot>>(req);
        const short = (v: unknown, most = 300) => (typeof v === 'string' ? v.slice(0, most) : undefined);
        const around = (Array.isArray(b.around) ? b.around : []).slice(0, 12).map((e) => ({ tag: short(e?.tag, 60) || '', class: short(e?.class), id: short(e?.id), href: short(e?.href, 2000) }));
        return json((await deps.source.words?.({ text: short(b.text, 4000) || '', attr: short(b.attr, 40), url: short(b.url, 2000) || '/', around })) ?? {});
      }
      if (path === 'source/why' && m === 'POST') {
        const b = await body<{ texts?: unknown; total?: unknown; editable?: unknown; status?: unknown; url?: unknown; written?: unknown; unseen?: unknown; lost?: unknown }>(req);
        const texts = (Array.isArray(b.texts) ? b.texts : []).filter((t): t is string => typeof t === 'string').slice(0, 300).map((t) => t.slice(0, 2000));
        const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
        const lost = b.lost as { file?: unknown; says?: unknown } | undefined;
        const counts = { total: count(b.total), editable: count(b.editable), status: count(b.status) || undefined, url: typeof b.url === 'string' ? b.url.slice(0, 2000) : undefined, written: count(b.written), unseen: count(b.unseen), ...(typeof lost?.file === 'string' && typeof lost.says === 'string' ? { lost: { file: lost.file.slice(0, 300), says: lost.says.slice(0, 200) } } : {}) };
        return json((await deps.source.explain?.(texts, counts, me.role === 'owner')) ?? { reasons: [], page: null });
      }
      const parts = /^source\/(entries|blocks|block|page-source|page-copy|page-delete)$/.exec(path);
      if (parts && m === 'POST') return changeParts(me, parts[1], await body(req));
      if (path === 'source/file' && m === 'GET') {
        const p = url.searchParams.get('path') || '';
        if (!safeRelative(p) || !deps.source.canWrite(p)) throw new HttpError(404, 'File not found.');
        const f = await deps.source.read(p);
        if (!f) throw new HttpError(404, 'File not found.');
        return json({ path: p, ...f });
      }
    }

    throw new HttpError(404, 'Not found.');
  }

  let lastSite: { files: SourceFile[]; site: BlockSite } | undefined;

  /** The site's files with the sender's unpublished versions laid over them. */
  async function overlay(changed: unknown, recent = false): Promise<SourceFile[]> {
    const now = await deps.source!.files!(recent);
    if (!changed || typeof changed !== 'object' || !Object.keys(changed).length) return now;
    const files = new Map(now.map((f) => [f.path, f.content]));
    for (const [p, content] of Object.entries((changed && typeof changed === 'object' ? changed : {}) as Record<string, unknown>)) {
      if (typeof content === 'string' && content.length <= MAX_PAGE_BYTES && safeRelative(p) && deps.source!.canWrite(p)) files.set(p, content);
    }
    return [...files].map(([path, content]) => ({ path, content }));
  }

  async function changeParts(me: User, what: string, b: any): Promise<Response> {
    if (!deps.source?.files) throw new HttpError(404, 'Not found.');
    const p = String(b.path || '');
    // Looking around may use what was read a moment ago, with the one file in hand read again. Adding or deleting a page may not.
    const recent = !/^page-(?:copy|delete)$/.test(what);
    const changed: Record<string, unknown> = { ...(b.changed && typeof b.changed === 'object' ? b.changed : {}) };
    if (recent && p && changed[p] === undefined && safeRelative(p) && deps.source.canWrite(p)) changed[p] = (await deps.source.read(p))?.content;
    const files = await overlay(changed, recent);
    const same = lastSite && lastSite.files.length === files.length && files.every((f, i) => f.path === lastSite!.files[i].path && f.content === lastSite!.files[i].content);
    if (!same) lastSite = { files, site: blockSite(files) };
    const site = { ...lastSite!.site, pages: deps.source.pages?.(), prefer: Array.isArray(b.prefer) ? b.prefer.map(String) : undefined };
    try {
      if (what === 'entries' || what === 'block' || what === 'blocks') {
        const content = site.read(p);
        if (content === undefined || !deps.source.canWrite(p)) throw new HttpError(404, 'File not found.');
        if (what === 'entries') return json({ entries: indexFile({ path: p, content }) });
        if (what === 'blocks') {
          const list = can(me, 'structure') ? blocksAt(site, p, Number(b.entry)) : [];
          return json({ blocks: list.filter((x) => deps.source!.canWrite(x.file) && !components.has(x.file)) });
        }
        if (!can(me, 'structure')) throw new HttpError(403, NO_STRUCTURE);
        if (components.has(p) || !['copy', 'remove', 'up', 'down'].includes(b.op)) throw new HttpError(400, 'That change could not be read.');
        const f = await storage.read(p);
        const r = changeBlock(p, content, Number(b.start), Number(b.end), b.op);
        return json({ ...r, base: f ? readText(f.bytes) : '', sha: f ? f.sha : null, entries: indexFile({ path: p, content: r.content }) });
      }
      if (what === 'page-source') return json({ source: pageSource(site, files, String(b.url || '')) });
      if (what === 'page-copy') {
        if (!can(me, 'pages')) throw new HttpError(403, 'You do not have permission to add pages.');
        const title = String(b.title || '').trim().slice(0, 200);
        if (!title) throw new HttpError(400, 'Give the page a name.');
        const from = String(b.from || '');
        const page = copyPage(site, await withBeside(me, site, files, from, changed), from, String(b.to || ''), title);
        const beside = deps.source.canWrite(page.main) ? besidePage(page.main, page.files.map((f) => f.path)) : [];
        const out = [];
        for (const file of page.files) {
          if (!deps.source.canWrite(file.path) && !beside.includes(file.path)) throw new HttpError(403, 'A page cannot be added at that address.');
          const now = await storage.read(file.path);
          if (now && file.isNew) throw new HttpError(400, 'A page with that address already exists. Change the address.');
          out.push({ ...file, base: now ? readText(now.bytes) : '', sha: now ? now.sha : null });
        }
        return json({ page: { ...page, files: out } });
      }
      if (me.role !== 'owner') throw new HttpError(403, 'Only an owner can delete a page.');
      const url = String(b.url || '');
      const changes: Change[] = [];
      const gone = removePage(site, await withBeside(me, site, files, url), url);
      const beside = deps.source.canWrite(gone[0].path) ? besidePage(gone[0].path, gone.map((c) => c.path)) : [];
      for (const c of gone) {
        const now = await storage.read(c.path);
        if (!now || !(deps.source.canWrite(c.path) || beside.includes(c.path))) throw new HttpError(404, 'That page does not exist.');
        changes.push({ ...c, baseSha: now.sha });
      }
      const r = await storage.commit({ message: `Delete the page ${url}`, author: { name: me.name || me.email, email: me.email }, changes });
      if (r.conflicts?.length) throw new HttpError(409, 'The site changed a moment ago. Try again.');
      return committed(r, 'publish', { by: me.email, message: `Delete the page ${url}`, files: changes.map((c) => c.path) });
    } catch (e) {
      if (ownerError(e)) throw e;
      if (e instanceof PageError) throw new HttpError(400, e.message);
      const message = (e as Error).message;
      if (message === 'source changed' || message === 'nothing to swap with') throw new HttpError(409, 'The site\'s code changed in that spot a moment ago. The page will reload so you can try again.', { stale: true });
      throw new HttpError(400, 'This part cannot be changed here. Ask for a change instead.');
    }
  }

  /**
   * The files to copy or delete a page with: the ones that were read for their wording, and the ones SvelteKit runs beside
   * this page, which are left out there. Both ways to add a page come through here, so this is also where an editor is
   * turned away from a page that runs code on the server. `waiting` holds files that are not published yet.
   */
  async function withBeside(me: User, site: BlockSite, files: SourceFile[], url: string, waiting: Record<string, unknown> = {}): Promise<SourceFile[]> {
    const page = pageSource(site, files, url);
    if (!page) return files;
    const all = [...(await storage.list()).map((f) => f.path), ...Object.keys(waiting)];
    const beside = besidePage(page.file, all);
    // An editor is turned away by any file that may hold code for the page, a wider net than the files that are copied.
    if (me.role !== 'owner' && (besidePage(page.file, all, maybeBeside).length || runsOnServer(page.file, site.read(page.file) ?? ''))) throw new HttpError(403, SERVER_PAGE);
    const out = [...files];
    for (const path of beside) {
      if (files.some((f) => f.path === path)) continue;
      const held = waiting[path];
      const saved = typeof held === 'string' ? null : await storage.read(path);
      if (typeof held === 'string') out.push({ path, content: held });
      else if (saved) out.push({ path, content: readText(saved.bytes) });
    }
    return out;
  }

  /** What the code should look like once this publish's new pages and moved parts are in place. */
  async function expected(me: User, b: PublishBody): Promise<{ text: Map<string, string>; added: Set<string> }> {
    const text = new Map<string, string>();
    const added = new Set<string>();
    const pages = Array.isArray(b.pages) ? b.pages.slice(0, 50) : [];
    const steps = b.steps && typeof b.steps === 'object' ? Object.entries(b.steps) : [];
    if (!deps.source?.files || (!pages.length && !steps.length)) return { text, added };
    for (const g of pages) {
      const files = await overlay(Object.fromEntries(text));
      const site = { ...blockSite(files), pages: deps.source.pages?.() };
      const from = String(g.from || '');
      const page = copyPage(site, await withBeside(me, site, files, from, Object.fromEntries(text)), from, String(g.to || ''), String(g.title || 'New page').slice(0, 200), /^\d{4}-\d{2}-\d{2}$/.test(String(g.day)) ? g.day : undefined);
      for (const f of page.files) {
        // Steps are counted from the copy as it was before it got its own name.
        text.set(f.path, f.path === page.main ? page.plain : f.content);
        if (f.isNew) added.add(f.path);
      }
    }
    for (const [p, list] of steps) {
      if (!Array.isArray(list) || list.length > 500) continue;
      const now = text.get(p) ?? (await deps.source.read(p))?.content;
      if (now !== undefined) text.set(p, replayBlocks(p, now, list));
    }
    return { text, added };
  }

  async function publish(me: User, b: PublishBody): Promise<Response> {
    const changes = Array.isArray(b.changes) ? b.changes : [];
    if (!changes.length) throw new HttpError(400, 'There is nothing to publish.');
    if (changes.length > 400) throw new HttpError(400, 'That is too many files for one publish.');
    const seen = new Set<string>();
    const clean: Change[] = [];
    // A step that no longer fits means the code moved on. The base check below then asks for a merge.
    const plan = await expected(me, b).catch((e) => {
      if (e instanceof HttpError && e.status === 403) throw e;
      if (e instanceof PageError) throw new HttpError(400, e.message);
      return { text: new Map<string, string>(), added: new Set<string>() };
    });
    if (Array.isArray(b.pages) && b.pages.length && !can(me, 'pages')) throw new HttpError(403, 'You do not have permission to add pages.');
    for (const c of changes) {
      const p = String(c.path || '');
      if (seen.has(p)) throw new HttpError(400, 'The same file is listed twice.');
      seen.add(p);
      const sourceWrite = !!deps.source && deps.source.canWrite(p) && safeRelative(p) && !/\.html?$/i.test(p) && !isMediaPath(p);
      const kind = sourceWrite ? 'source' : classifyPath(cfg, p);
      // A file that runs for a new page is only written together with that page.
      if (plan.added.has(p) && isBeside(p.slice(p.lastIndexOf('/') + 1)) &&
          !changes.some((o) => !o.delete && typeof o.content === 'string' && plan.added.has(String(o.path)) && besidePage(String(o.path), [p]).length)) {
        throw new HttpError(400, 'The new page itself is missing from this publish. Throw away the new page and make the copy again.');
      }
      // The one way a file that runs on the server is written: an owner copies a page, and this is the copy, to the letter.
      if (!kind && me.role === 'owner' && !c.delete && plan.added.has(p) && isBeside(p.slice(p.lastIndexOf('/') + 1))) {
        if (c.content !== plan.text.get(p)) throw new HttpError(409, 'The page this one was copied from has changed since. Throw away the new page and make the copy again.');
        clean.push({ path: p, content: c.content, baseSha: null });
        continue;
      }
      const base = c.baseSha === undefined ? undefined : c.baseSha === null ? null : String(c.baseSha);
      // A stylesheet takes one kind of change: new values for the site's colors, fonts and sizes. Nobody may send it anything else.
      if (!kind && isStyles(p)) {
        if (me.role !== 'owner') throw new HttpError(403, DESIGN_OWNER);
        if (c.delete) throw new HttpError(403, 'Stylesheets cannot be deleted from the admin.');
        if (typeof c.content !== 'string') throw new HttpError(400, 'A design change is missing its content.');
        if (c.content.length > MAX_PAGE_BYTES) throw new HttpError(413, 'This stylesheet is too large.');
        const existing = await storage.read(p);
        if (!existing) throw new HttpError(403, 'New stylesheets cannot be created from the admin.');
        // An out of date base is turned away by the commit itself, which hands back the new version to combine with.
        const problem = base && base !== existing.sha ? null : themeProblem(p, readText(existing.bytes), c.content);
        if (problem) throw new HttpError(403, problem);
        clean.push({ path: p, content: c.content, baseSha: base });
        continue;
      }
      if (!kind) throw new HttpError(403, 'This file cannot be changed from the admin.');
      if (c.delete) {
        if (kind === 'page' && me.role !== 'owner') throw new HttpError(403, 'Only an owner can delete a page.');
        if (kind === 'source') throw new HttpError(403, 'Code files cannot be deleted from the admin.');
        if (kind === 'media' && !can(me, 'media')) throw new HttpError(403, 'You do not have permission to manage files.');
        clean.push({ path: p, delete: true, baseSha: base });
        continue;
      }
      if (kind === 'page' || kind === 'source') {
        if (typeof c.content !== 'string') throw new HttpError(400, 'A page change is missing its content.');
        if (c.content.length > MAX_PAGE_BYTES) throw new HttpError(413, 'This page is too large.');
        const component = components.get(p);
        if (component?.fields[0].type === 'order' && !can(me, 'structure')) {
          throw new HttpError(403, NO_STRUCTURE);
        }
        if (component && !componentValues(component, c.content)) {
          throw new HttpError(400, 'Check the fields in ' + component.label + ' before publishing.');
        }
        const existing = await storage.read(p);
        // Text is only written over text that can be read, whoever asks. A file in an older format stays as it is.
        if (existing) readText(existing.bytes);
        if (!existing && kind === 'source' && me.role !== 'owner' && isBeside(p.slice(p.lastIndexOf('/') + 1))) throw new HttpError(403, SERVER_PAGE);
        if (!existing && kind === 'source' && !plan.added.has(p)) throw new HttpError(403, 'New code files cannot be created from the admin.');
        if (!existing && !can(me, 'pages')) throw new HttpError(403, 'You do not have permission to add pages.');
        if (kind === 'page' && me.role !== 'owner') {
          let before = existing ? readText(existing.bytes) : '';
          if (!existing) {
            const from = b.copyOf && b.copyOf[p];
            const src = from && classifyPath(cfg, from) === 'page' ? await storage.read(from) : null;
            if (!src) throw new HttpError(403, 'A new page has to start as a copy of an existing page.');
            before = readText(src.bytes);
          }
          // A style block is the site's look. Said in its own words, before the wider check below refuses it as a risk.
          if (existing && onlyTheme(p, before, c.content)) throw new HttpError(403, DESIGN_OWNER);
          if (addsRisk(before, c.content)) {
            throw new HttpError(403, `The change to ${named(c.content)} adds a script, an embed or a form. Only an owner can publish that.`);
          }
          // An out of date page is turned away by the commit itself, which hands back the new version to combine with.
          if (!existing || !base || base === existing.sha) {
            if (!can(me, 'structure') && movesSections(before, c.content)) throw new HttpError(403, NO_STRUCTURE);
            if (!can(me, 'seo') && (existing ? pageSettings(before) !== pageSettings(c.content) : !startsLike(before, c.content))) {
              throw new HttpError(403, 'You do not have permission to change Google and sharing settings.');
            }
          }
        }
        if (kind === 'source' && me.role !== 'owner') {
          const before = existing ? readText(existing.bytes) : '';
          const planned = plan.text.get(p);
          const stale = !!existing && !!base && base !== existing.sha;
          const steps = b.steps?.[p]?.length;
          if (steps && !can(me, 'structure')) throw new HttpError(403, NO_STRUCTURE);
          // An out of date base is turned away by the commit itself, which hands back the new version to combine with.
          const problem = stale ? null : codeProblem(p, planned ?? before, c.content);
          if (problem) throw new HttpError(403, `The change to this page ${problem}. Only an owner can publish that.`);
        }
        clean.push({ path: p, content: c.content, baseSha: base });
      } else {
        if (!can(me, 'media')) throw new HttpError(403, 'You do not have permission to upload files.');
        if (typeof c.base64 !== 'string') throw new HttpError(400, 'An upload is missing its content.');
        if (c.base64.length * 0.75 > MAX_MEDIA_BYTES) throw new HttpError(413, 'This file is larger than 20 MB.');
        if (/\.svg$/i.test(p)) {
          const problem = svgProblem(Buffer.from(c.base64, 'base64'));
          if (problem) throw new HttpError(400, `${problem} It was not uploaded.`);
        }
        // Without a version the file has to be a new one. Replacing a picture takes the version of the one that was seen.
        clean.push({ path: p, base64: c.base64, baseSha: base ?? null });
      }
    }
    const also = deps.source ? [] : await upkeep(me, clean, Array.isArray(b.moved) ? b.moved : []);
    const message = String(b.message || '').trim().slice(0, 300) || 'Update the site';
    const r = await storage.commit({ message, author: { name: me.name || me.email, email: me.email }, changes: clean });
    if (r.conflicts && r.conflicts.length) {
      const out = [];
      for (const c of r.conflicts) {
        const f = await storage.read(c.path);
        const text = f && !isMediaPath(c.path) ? readText(f.bytes) : null;
        out.push({ path: c.path, sha: f ? f.sha : null, content: text });
      }
      return json({ error: 'Someone else changed these files while you were editing.', conflicts: out }, 409);
    }
    metaCache.clear();
    return committed(r, 'publish', { by: me.email, message, files: clean.map((c) => c.path) }, { also, live: r.live });
  }

  /**
   * The chores that belong to a publish on a site of plain pages. Adds its own file changes to the list:
   * a redirect when a page moved, and sitemap.xml kept true to the pages that exist.
   */
  async function upkeep(me: User, clean: Change[], moved: { from: string; to: string }[]): Promise<string[]> {
    const also: string[] = [];
    // A file here that is not UTF-8 is left alone: it is neither read nor rewritten.
    const text = tryText;
    const forwards = new Set<string>();
    if (moved.length) {
      if (me.role !== 'owner') throw new HttpError(403, 'Only an owner can change the address of a page.');
      if (moved.length > 50) throw new HttpError(400, 'That is too many pages to move at once.');
      const vercel = await storage.read('vercel.json');
      const lines = await storage.read('_redirects');
      const netlify = lines ? null : await storage.read('netlify.toml');
      const vercelWas = vercel ? text(vercel.bytes) : null;
      const linesWas = lines ? text(lines.bytes) : null;
      let vercelText = vercelWas;
      let linesText = lines ? linesWas : netlify ? '' : null;
      for (const mv of moved) {
        const from = String(mv.from || '');
        const to = String(mv.to || '');
        const gone = clean.find((c) => c.path === from && c.delete);
        const made = clean.find((c) => c.path === to && typeof c.content === 'string');
        if (classifyPath(cfg, from) !== 'page' || classifyPath(cfg, to) !== 'page' || !gone || !made) throw new HttpError(400, 'That page move is not complete. Try again.');
        const [a, z] = [pageUrl(cfg, from), pageUrl(cfg, to)];
        const next = vercelText !== null ? addVercelRedirect(vercelText, a, z) : null;
        if (next !== null) vercelText = next;
        else if (linesText !== null) linesText = addRedirectLine(linesText, a, z);
        else {
          // No redirect file on this host: the old address keeps a tiny page that sends visitors on.
          const title = (/<title[^>]*>([^<]*)<\/title>/i.exec(made.content || '') || [])[1] || 'This page has moved';
          delete gone.delete;
          gone.content = forwardPage(z, title.trim());
          forwards.add(from);
        }
      }
      if (vercel && vercelText !== null && vercelText !== vercelWas) {
        clean.push({ path: 'vercel.json', content: vercelText });
        also.push('vercel.json');
      }
      if (linesText !== null && linesText !== (lines ? linesWas : '')) {
        clean.push({ path: '_redirects', content: linesText });
        also.push('_redirects');
      }
    }
    const map = await storage.read('sitemap.xml');
    const was = map ? text(map.bytes) : null;
    if (was !== null) {
      const ops: SitemapOps = { add: [], remove: [], touch: [] };
      for (const c of clean) {
        if (classifyPath(cfg, c.path) !== 'page') continue;
        const address = pageUrl(cfg, c.path);
        if (c.delete || forwards.has(c.path)) {
          ops.remove.push(address);
          continue;
        }
        if (typeof c.content !== 'string') continue;
        const hidden = pageMeta(c.content).noindex;
        const before = await storage.read(c.path);
        const old = before ? text(before.bytes) : null;
        const wasHidden = before ? (old === null ? hidden : pageMeta(old).noindex) : true;
        if (hidden && !wasHidden) ops.remove.push(address);
        else if (!hidden && wasHidden) ops.add.push(address);
        else if (!hidden) ops.touch.push(address);
      }
      const now = updateSitemap(was, ops, cfg.liveUrl, new Date().toISOString().slice(0, 10));
      if (now !== was) {
        clean.push({ path: 'sitemap.xml', content: now });
        also.push('sitemap.xml');
      }
    }
    return also;
  }

  /** Is the published version of a page what visitors get right now? */
  async function liveCheck(req: Request, p: string): Promise<{ live: boolean; url: string; checked?: false }> {
    // Only an address from the settings is ever asked. One named by the request could point anywhere inside the host's network.
    const here = siteOrigin(req);
    const origin = cfg.liveUrl || deps.allowedOrigins?.find((o) => o === here);
    if (!origin || deps.local) return { live: false, checked: false, url: pageUrl(cfg, p) };
    const address = origin + pageUrl(cfg, p);
    const f = await storage.read(p);
    if (!f) return { live: false, url: address };
    try {
      // A page that sends the visitor on is followed one step at a time, and only to an address from the settings as well.
      const known = new Set([cfg.liveUrl && new URL(cfg.liveUrl).origin, ...(deps.allowedOrigins || [])]);
      const signal = AbortSignal.timeout(LIVE_WAIT);
      let next = `${address}${address.includes('?') ? '&' : '?'}sa=${Date.now()}`;
      let res: Response;
      for (let steps = 0; ; steps++) {
        res = await doFetch(next, { headers: { 'cache-control': 'no-cache', 'user-agent': 'site-admin live check' }, redirect: 'manual', signal });
        const to = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location');
        if (!to) break;
        await res.body?.cancel().catch(() => undefined);
        next = new URL(to, next).href;
        if (steps === LIVE_STEPS || !known.has(new URL(next).origin)) return { live: false, checked: false, url: address };
      }
      const text = await readUpTo(res, LIVE_BYTES);
      if (text === null) return { live: false, checked: false, url: address };
      const want = readText(f.bytes);
      return { live: res.ok && squash(text) === squash(want), url: address };
    } catch {
      return { live: false, url: address };
    }
  }

  // ------------------------------------------------------------ entry

  async function handle(req: Request): Promise<Response> {
    const url = new URL(req.url);
    let path = url.pathname;
    if (path !== base && !path.startsWith(base + '/')) return new Response('Not found', { status: 404 });
    path = path.slice(base.length).replace(/^\/+/, '');

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) });

    if (path.startsWith('api/')) {
      try {
        const res = await api(req, path.slice(4).replace(/\/+$/, ''), url);
        for (const [k, v] of Object.entries(corsHeaders(req))) res.headers.set(k, v);
        return res;
      } catch (e) {
        const known = ownerError(e);
        const status = known ? known.status : 500;
        const message = known ? known.message : 'Something went wrong on our side. Try again in a moment.';
        if (!(e instanceof HttpError)) console.error('[site-admin]', e);
        return json({ error: message, ...(known ? known.extra : {}) }, status, corsHeaders(req));
      }
    }
    if (path.startsWith('assets/')) {
      const a = deps.assets[path.slice(7)];
      if (!a) return new Response('Not found', { status: 404 });
      return new Response(a.body as BodyInit, {
        headers: { 'content-type': a.type, 'x-content-type-options': 'nosniff', 'cache-control': url.searchParams.has('v') ? 'public, max-age=31536000, immutable' : 'no-cache', ...corsHeaders(req) },
      });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 });
    return new Response(shellHtml(cfg, deps.version), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'SAMEORIGIN',
        'referrer-policy': 'same-origin',
      },
    });
  }

  return { fetch: handle, auth, config: cfg };
}

export function shellHtml(cfg: SiteConfig, version: string, api = cfg.basePath + '/api'): string {
  const base = cfg.basePath;
  const accent = cfg.brand.accent ? ` data-accent="${cfg.brand.accent}"` : '';
  // Ask who is signed in while the code is still downloading. An API on another server needs a token from the app first.
  const early = /^\/(?!\/)/.test(api) ? '\n<script>if(!window.__SA_FRAME__){window.__SA_BOOT__=fetch(__SA__.api+"/boot",{credentials:"same-origin"});__SA_BOOT__.catch(function(){})}</script>' : '';
  return `<!doctype html>
<html lang="en"${accent}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow">
<title>Pagemancer</title>
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,${encodeURIComponent(markSvg())}">
<script>if(location.search==="?frame=1"){window.__SA_FRAME__=1;document.documentElement.innerHTML="";addEventListener("message",function h(e){if(e.source!==parent||e.origin!==location.origin||!e.data||e.data.sa!=="render")return;removeEventListener("message",h);try{history.replaceState(null,"",e.data.url)}catch(_){}document.open();document.write(e.data.html);document.close()});parent.postMessage({sa:"frame-ready"},location.origin)}</script>
<script>window.__SA__=${JSON.stringify({ base, api, v: version })};</script>${early}
<link rel="modulepreload" href="${base}/assets/app.js?v=${version}">
<link rel="stylesheet" href="${base}/assets/app.css?v=${version}">
</head>
<body>
<div id="app"></div>
<script>if(!window.__SA_FRAME__){var s=document.createElement("script");s.type="module";s.src=${JSON.stringify(`${base}/assets/app.js?v=${version}`)};document.body.appendChild(s)}</script>
</body>
</html>`;
}

// -------------------------------------------------------------------- utils

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        out[i] = await fn(items[i]);
      }
    }),
  );
  return out;
}

/** The text of an answer, or null when it is longer than that. The rest is never read. */
async function readUpTo(res: Response, max: number): Promise<string | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** True when a new page has the settings of the page it was copied from, apart from a name of its own and a description left empty. */
function startsLike(from: string, page: string): boolean {
  const bare = (html: string) => {
    const doc = new SourceDoc(html);
    const head = readHead(doc);
    writeHead(doc, { title: 'New', ogTitle: '', description: '', ogDescription: '' });
    return { head, rest: pageSettings(doc.text) };
  };
  try {
    const [a, b] = [bare(from), bare(page)];
    return a.rest === b.rest && (['ogTitle', 'description', 'ogDescription'] as const).every((k) => !b.head[k] || b.head[k] === a.head[k]);
  } catch {
    // A page with no head of its own has no settings to fill in, so the two have to say the same.
    return pageSettings(from) === pageSettings(page);
  }
}

/** Compare two copies of a page while ignoring whitespace a host may add or strip. */
function squash(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}
