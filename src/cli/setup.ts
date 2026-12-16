/** Build and review an installation plan without changing the site. */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { detect, type Detected } from './detect.ts';
import { checkOrigin, inspectSiteFiles, siteOrigin } from './compatibility.ts';

export const DEFAULT_ADMIN_PATH = '/pagemancer';
const SETTINGS = 'site-admin.config.json';
export type SetupMode = 'next' | 'standalone';
export type SetupStorage = 'local' | 'github';
export interface SetupOptions {
  /** Check only this explicit address. The wizard never follows a URL it finds in the project. */
  url?: string;
  mode?: SetupMode;
  storage?: SetupStorage;
  host?: Detected['host'];
  repo?: string;
  branch?: string;
}

export interface SetupPlan {
  basePath: string;
  framework: Detected['framework'];
  label: string;
  host: Detected['host'];
  mode: SetupMode;
  storage: SetupStorage;
  git: 'missing' | 'local' | 'github';
  files: { path: string; action: 'create' | 'keep' }[];
  blockers: string[];
  warnings: string[];
  missingEnv: string[];
  nextSteps: string[];
}

export function settingsFor(site: Detected, storage: SetupStorage, liveUrl: string) {
  return {
    basePath: DEFAULT_ADMIN_PATH,
    siteName: site.siteName || 'Website',
    ...(site.kind === 'source' ? { kind: 'source', sourceDirs: site.sourceDirs } : { root: site.root }),
    mediaDir: site.mediaDir,
    cleanUrls: site.cleanUrls,
    liveUrl,
    ...(storage === 'github'
      ? { storage: { type: 'github', repo: site.repo, branch: site.branch }, state: { type: 'branch' } }
      : { storage: { type: 'local' } }),
    ...(site.collections.length ? { collections: site.collections } : {}),
    ...(site.exclude.length ? { exclude: site.exclude } : {}),
  };
}

type File = { path: string; body: string; existing: boolean };
// Keep config and bundle contents out of JSON and logs, and never accept a caller-supplied write path.
const pending = new WeakMap<SetupPlan, { dir: string; files: File[] }>();

function safeTarget(dir: string, path: string): string {
  if (realpathSync(dir) !== dir) throw new Error('The installation folder moved. Run setup again.');
  let target = dir;
  for (const part of path.split('/')) {
    target = join(target, part);
    const entry = lstatSync(target, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) throw new Error('Refusing to install through a symbolic link in ' + path + '.');
  }
  return target;
}

function json(path: string): Record<string, any> {
  try {
    const obj = JSON.parse(readFileSync(path, 'utf8'));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch { /* Do not echo the input, which may contain secrets. */ }
  throw new Error('Check the JSON in ' + path.split(/[\\/]/).pop() + ' and try again.');
}

function gitRoot(dir: string) {
  try {
    return realpathSync(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim());
  } catch { return ''; }
}

function nextFiles(dir: string, app: string, basePath: string, pkg: Record<string, any>): { path: string; body: string }[] {
  const files: { path: string; body: string }[] = [];
  const up = app === 'app' ? '../../../' : '../../../../';
  const ts = existsSync(join(dir, 'tsconfig.json')) || existsSync(join(dir, app, 'layout.tsx'));
  let entry = 'pagemancer/next';
  if (!pkg.dependencies?.pagemancer) {
    // A copy of the bundled adapter works before the package is on npm, including on offline hosts.
    const here = dirname(fileURLToPath(import.meta.url));
    const dist = existsSync(join(here, 'next.mjs')) ? here : resolve(here, '../../dist');
    const bundle = join(dist, 'next.mjs');
    if (!existsSync(bundle)) throw new Error('Build Pagemancer with npm run build before installing the Next.js route.');
    entry = up + 'pagemancer-vendor/next.mjs';
    files.push({ path: 'pagemancer-vendor/next.mjs', body: readFileSync(bundle, 'utf8') });
    if (ts) files.push({
      path: 'pagemancer-vendor/next.d.mts',
      body: "type Handler = (req: Request) => Promise<Response>;\nexport declare function next(config: Record<string, unknown>): Record<'GET' | 'POST' | 'PATCH' | 'DELETE' | 'OPTIONS', Handler>;\n",
    });
    for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
      const path = resolve(dist, name === 'LICENSE' ? '..' : '.', name);
      if (existsSync(path)) files.push({ path: 'pagemancer-vendor/' + name, body: readFileSync(path, 'utf8') });
    }
  }
  files.push({
    path: app + basePath + '/[[...path]]/route.' + (ts ? 'ts' : 'js'),
    body: [
      "import { next } from '" + entry + "';",
      "import config from '" + up + SETTINGS + "';",
      '',
      'export const { GET, POST, PATCH, DELETE, OPTIONS } = next(config);',
      "export const dynamic = 'force-dynamic';",
      '',
    ].join('\n'),
  });
  return files;
}

export async function planSetup(folder: string, options: SetupOptions = {}): Promise<SetupPlan> {
  const dir = realpathSync(folder);
  if (!statSync(dir).isDirectory()) throw new Error('Choose a site folder.');
  const path = safeTarget(dir, SETTINGS);
  const saved = existsSync(path) ? json(path) : undefined;
  const pkg = existsSync(join(dir, 'package.json')) ? json(join(dir, 'package.json')) : {};
  const site = detect(dir);
  const host = options.host || site.host;
  const fileChecks = inspectSiteFiles(dir);
  const app = ['app', 'src/app'].find(p => statSync(join(dir, p), { throwIfNoEntry: false })?.isDirectory());
  const appRouter = site.framework === 'next' && app && !fileChecks.staticExport && !fileChecks.basePath;
  const mode = options.mode || (appRouter ? 'next' : 'standalone');
  const hosted = host === 'vercel' || host === 'netlify' || host === 'cloudflare';
  const storage = options.storage ?? saved?.storage?.type ?? (hosted && mode === 'next' ? 'github' : 'local');
  if (!['local', 'github'].includes(storage)) throw new Error('Choose local or github for storage.');
  if (!['next', 'standalone'].includes(mode)) throw new Error('Choose next or standalone for the installation.');
  if (!['vercel', 'netlify', 'cloudflare', 'server', 'unknown'].includes(host)) throw new Error('Choose server, vercel, netlify, cloudflare or unknown for the host.');
  const root = gitRoot(dir);
  // Existing settings without an explicit path predate the new installation default.
  const basePath = saved ? saved.basePath || '/site-admin' : DEFAULT_ADMIN_PATH;
  if (typeof basePath !== 'string' || !/^\/[\w-]+(?:\/[\w-]+)*$/.test(basePath) || (mode === 'next' && basePath.includes('/', 1))) {
    throw new Error('Check the admin path in ' + SETTINGS + '. For Next.js setup use a single path such as /pagemancer.');
  }
  const plan: SetupPlan = {
    basePath,
    framework: site.framework, label: site.label, host, mode, storage,
    git: site.repo ? 'github' : root ? 'local' : 'missing',
    files: [], blockers: [], warnings: [], missingEnv: [], nextSteps: [],
  };
  const { blockers, warnings, nextSteps } = plan;
  if (site.framework === 'other') blockers.push('Could not find a site here. Choose the folder with package.json or your HTML pages.');
  if (site.kind === 'source' && !site.sourceDirs.length) blockers.push('No page sources found. Choose the project folder that holds your pages.');
  if (site.framework === 'next' && !appRouter) {
    warnings.push('This Next.js project uses a static export, a base path or the Pages Router. Use a standalone preview or the static shell and hub.');
  }
  if (mode === 'next' && !appRouter) blockers.push('The built-in Next.js route needs the App Router and a server at the root of the site. Choose standalone instead.');
  if (mode === 'next' && hosted && storage === 'local') blockers.push('The host rebuilds the site from Git. Choose GitHub storage or a standalone local preview.');
  if (mode === 'standalone' && hosted) warnings.push('This sets up a standalone preview. For deployment, follow the host instructions in docs/install.md.');
  if (host === 'unknown') warnings.push('Could not identify the host. Confirm it with --host before you deploy.');
  if (saved) {
    if ((saved.storage?.type ?? 'local') !== storage ||
        (options.repo && saved.storage?.repo !== options.repo) ||
        (options.branch && saved.storage?.branch !== options.branch) ||
        (saved.kind === 'source') !== (site.kind === 'source')) {
      blockers.push('The requested setup differs from ' + SETTINGS + '. Review that file first. Setup never replaces it.');
    }
    if (saved.state?.type === 'branch' && storage !== 'github') blockers.push('Branch sign-in storage needs GitHub storage.');
  }
  if (!root && storage === 'local') warnings.push('No Git repository found. Start one here and save the current site before publishing edits.');
  if (root && root !== dir) {
    (storage === 'github' ? blockers : warnings).push('This folder is inside a larger Git repository. Check the repository root before saving changes.');
  }
  if (storage === 'github') {
    site.repo = options.repo || saved?.storage?.repo || site.repo;
    site.branch = options.branch || saved?.storage?.branch || site.branch;
    if (!/^[\w.-]+\/[\w.-]+$/.test(site.repo)) blockers.push('Give a GitHub repository with --repo owner/name.');
    if (!/^[\w./-]+$/.test(site.branch) || site.branch === 'HEAD' || /(?:\.\.|\/\/|^[-/]|[/.]$|\.lock$)/.test(site.branch)) {
      blockers.push('Choose a valid Git branch with --branch.');
    }
    if (site.branch === (saved?.state?.branch || 'site-admin-state')) blockers.push('Use a different branch for sign-ins and site changes.');
    if (mode === 'next' && saved?.state?.type === 'file') blockers.push('Use branch storage for sign-ins on the GitHub-backed Next.js route.');
    plan.missingEnv = ['SITE_ADMIN_GITHUB_TOKEN', 'SITE_ADMIN_SECRET', 'SITE_ADMIN_SETUP_CODE'].filter(name => !process.env[name]?.trim());
    nextSteps.push('Keep the repository private. Set SITE_ADMIN_GITHUB_TOKEN, SITE_ADMIN_SECRET and SITE_ADMIN_SETUP_CODE in the host environment.');
    nextSteps.push('Limit the token to this repository. Check the publishing branch before opening the editor.');
  } else if (options.repo || options.branch) {
    blockers.push('Use --storage github with --repo or --branch.');
  } else if (mode === 'next') {
    warnings.push('Local edits need a writable Git checkout. A production build needs to rebuild after a publish.');
  }

  const origin = options.url ? siteOrigin(options.url) : '';
  if (origin) {
    const message = await checkOrigin(origin);
    if (message) blockers.push(message);
  } else {
    warnings.push('Live headers were not checked. Run pagemancer doctor --url with the site address before deployment.');
  }
  // Config matches can be scoped to other pages. An explicit live check is stronger evidence.
  (mode === 'next' && !origin ? blockers : warnings).push(...fileChecks.issues);

  const files: File[] = [];
  const add = (path: string, body: string, route = false) => {
    const target = safeTarget(dir, path);
    const existing = existsSync(target);
    if (existing) {
      const current = statSync(target).isFile() ? readFileSync(target, 'utf8') : null;
      // A formatter may have changed the quotes or line endings in an existing route.
      const normalized = (code: string) => code.trim().replace(/\r\n/g, '\n').replace(/"/g, "'");
      if (route && current && normalized(current) === normalized(body)) body = current;
      if (current !== body) {
        blockers.push(path + ' already exists with different contents. Review it before continuing.');
        return;
      }
    }
    plan.files.push({ path, action: existing ? 'keep' : 'create' });
    files.push({ path, body, existing });
  };
  add(SETTINGS, saved ? readFileSync(path, 'utf8') : JSON.stringify(settingsFor(site, storage, origin), null, 2) + '\n');
  if (mode === 'next' && appRouter) {
    const next = nextFiles(dir, app!, basePath, pkg);
    const route = next[next.length - 1].path;
    const occupied = ['public' + basePath, ...['pages', 'src/pages'].flatMap(folder =>
      ['', '.tsx', '.jsx', '.js', '.ts', '.mdx'].map(ext => folder + basePath + ext))];
    if (occupied.some(p => existsSync(join(dir, p))) ||
        (existsSync(join(dir, app, basePath.slice(1))) && !existsSync(join(dir, route)))) {
      blockers.push('The site already uses ' + basePath + '. Check its routes before installing Pagemancer.');
    }
    for (const file of next) add(file.path, file.body, file.path === route);
    if (storage === 'local') nextSteps.push('Run pagemancer code from the project folder to get the first sign-in code.');
    nextSteps.push('Start Next.js, open ' + basePath + ' and create the owner account.');
  } else {
    if (site.kind === 'source') nextSteps.push('Start your site, then run pagemancer serve . --proxy ' + site.dev + ' in the project folder.');
    else nextSteps.push('In the project folder, run pagemancer serve . --serve-site.');
    nextSteps.push('Open http://localhost:4700' + basePath + ' and create the owner account.');
  }
  nextSteps.push('After deploying and setting up the owner, run pagemancer verify --url ' + (origin || 'https://your-site.example') +
    (basePath === DEFAULT_ADMIN_PATH ? '' : ' --path ' + basePath) + ' to check the sign-in page.');
  if (!blockers.length) pending.set(plan, { dir, files });
  return plan;
}

/** Refuse stale plans and use exclusive creation so an existing site file can never be overwritten. */
export function applySetup(plan: SetupPlan): string[] {
  const job = pending.get(plan);
  if (!job || plan.blockers.length) throw new Error('Run setup again and fix the items listed before installing.');
  pending.delete(plan);
  const { files, dir } = job;
  for (const { path, existing, body } of files) {
    const target = safeTarget(dir, path);
    if (existsSync(target) !== existing || (existing && readFileSync(target, 'utf8') !== body)) {
      throw new Error(path + ' changed during setup. Run setup again to review the new plan.');
    }
  }
  const made: File[] = [];
  try {
    for (const file of files) {
      if (file.existing) continue;
      const path = safeTarget(dir, file.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.body, { flag: 'wx' });
      made.push(file);
    }
  } catch (err) {
    for (const file of made.reverse()) {
      const target = safeTarget(dir, file.path);
      if (readFileSync(target, 'utf8') === file.body) unlinkSync(target);
    }
    throw err;
  }
  return made.map(file => file.path);
}
