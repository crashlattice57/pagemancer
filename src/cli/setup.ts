/** Build and review an installation plan without changing the site. */
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILT_PAGES, builtPages, detect, type Detected } from './detect.ts';
import { self } from './self.ts';
import { packagesInstalled, readSettingsFile, workspaceSites } from './site.ts';
import { checkOrigin, inspectSiteFiles, siteOrigin } from './compatibility.ts';

export const DEFAULT_ADMIN_PATH = '/pagemancer';
const SETTINGS = 'site-admin.config.json';
export type SetupMode = 'next' | 'function' | 'standalone';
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
  files: { path: string; action: 'create' | 'change' | 'keep' }[];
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

type File = { path: string; body: string; existing: boolean; was?: string };
// Keep config and bundle contents out of JSON and logs, and never accept a caller-supplied write path.
const pending = new WeakMap<SetupPlan, { dir: string; files: File[]; token: string }>();
// Plans for a folder where no site was found. No answer to a setup question can change that.
const noSite = new WeakSet<SetupPlan>();

/** True when the folder holds no site this tool can work with, so there is nothing to ask about. */
export function siteMissing(plan: SetupPlan): boolean {
  return noSite.has(plan);
}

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

class RoutingConflict extends Error {}

/** The admin as a function on the site's own host, with its settings in the one file the host runs. */
function hostFiles(dir: string, host: Detected['host'], site: Detected, basePath: string, pkg: Record<string, any>, config: object): { path: string; body: string; update?: boolean }[] {
  const at = (path: string) => (site.kind === 'html' && site.root !== '.' && host === 'vercel' && !existsSync(join(dir, 'vercel.json')) ? site.root + '/' : '') + path;
  const name = host === 'vercel' ? 'vercel' : 'web';
  const installed = !!pkg.dependencies?.pagemancer;
  const bundle = () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const file = [join(here, name + '.mjs'), resolve(here, '../../dist', name + '.mjs')].find(p => existsSync(p));
    if (!file) throw new Error('Build Pagemancer with npm run build before setting it up for this host.');
    return readFileSync(file, 'utf8');
  };
  const intro = `// The ${basePath} page of this site. The settings below are the ones this page uses.\n`;
  const settings = `const settings = ${JSON.stringify(config, null, 2)};\n`;
  if (host === 'vercel') {
    const fn = at('api/site-admin.mjs');
    const vercelFile = at('vercel.json');
    const current = existsSync(join(dir, vercelFile)) ? json(join(dir, vercelFile)) : {};
    const rules = [
      { source: basePath, destination: '/api/site-admin' },
      { source: basePath + '/:path*', destination: '/api/site-admin?__path=:path*' },
    ];
    const have = Array.isArray(current.rewrites) ? current.rewrites as { source?: string; destination?: string }[] : [];
    // Never lose a custom routing table or leave half of the editor unreachable.
    if (current.rewrites !== undefined && !Array.isArray(current.rewrites)) {
      throw new RoutingConflict('Check the rewrites in ' + vercelFile + '. Pagemancer needs a list of routes.');
    }
    const missing = rules.filter(rule => {
      const matches = have.filter(r => r?.source === rule.source);
      if (matches.length > 1 || matches.some(r => r.destination !== rule.destination ||
          Object.keys(r).some(k => k !== 'source' && k !== 'destination'))) {
        throw new RoutingConflict(vercelFile + ' already routes ' + rule.source + ' elsewhere. Review that route before setup.');
      }
      return !matches.length;
    });
    return [
      ...(installed ? [] : [{ path: at('api/_site-admin.mjs'), body: bundle() }]),
      { path: fn, body: intro + `import { vercel } from '${installed ? 'pagemancer/vercel' : './_site-admin.mjs'}';\n\n${settings}\nexport default vercel(settings);\n` },
      ...(!missing.length ? [] : [{ path: vercelFile, body: JSON.stringify({ ...current, rewrites: [...missing, ...have] }, null, 2) + '\n', update: true }]),
    ];
  }
  if (host === 'netlify') {
    const toml = existsSync(join(dir, 'netlify.toml')) ? readFileSync(join(dir, 'netlify.toml'), 'utf8') : '';
    const folder = (/^\s*(?:functions|directory)\s*=\s*["']([\w./-]+)["']/m.exec(toml)?.[1] || 'netlify/functions').replace(/^\.?\/+|\/+$/g, '');
    const fn = folder + '/site-admin.mjs';
    return [
      ...(installed ? [] : [{ path: folder + '/_site-admin.mjs', body: bundle() }]),
      { path: fn, body: intro + `import { web } from '${installed ? 'pagemancer/web' : './_site-admin.mjs'}';\n\n${settings}\nexport default web(settings);\nexport const config = { path: ['${basePath}', '${basePath}/*'] };\n` },
    ];
  }
  const fn = 'functions' + basePath + '.js';
  return [
    ...(installed ? [] : [{ path: 'pagemancer-vendor/web.mjs', body: bundle() }]),
    { path: fn, body: intro + `import { web } from '${installed ? 'pagemancer/web' : '../pagemancer-vendor/web.mjs'}';\n\n${settings}\nexport const onRequest = ({ request, env }) => web(settings, env)(request);\n` },
    { path: 'functions' + basePath + '/[[path]].js', body: `export { onRequest } from '..${basePath}.js';\n` },
  ];
}

/** The address for a plan that is ready to install. Kept out of the plan itself, which may end up in a log. */
export function tokenPage(plan: SetupPlan): string {
  return pending.get(plan)?.token || '';
}

/** Where a token that can save to this one repository is made. GitHub fills the form in from the address. */
function tokenLink(repo: string, siteName: string): string {
  const q = new URLSearchParams({
    name: ('Pagemancer ' + siteName).slice(0, 40), description: 'Saves edits made in Pagemancer to ' + repo,
    target_name: repo.split('/')[0], expires_in: '366', contents: 'write',
  });
  return 'https://github.com/settings/personal-access-tokens/new?' + q;
}

export async function planSetup(folder: string, options: SetupOptions = {}): Promise<SetupPlan> {
  const dir = realpathSync(folder);
  if (!statSync(dir).isDirectory()) throw new Error('Choose a site folder.');
  const path = safeTarget(dir, SETTINGS);
  const saved: Record<string, any> | undefined = existsSync(path) ? readSettingsFile(path) : undefined;
  const pkg = existsSync(join(dir, 'package.json')) ? json(join(dir, 'package.json')) : {};
  const site = detect(dir);
  const host = options.host || site.host;
  const fileChecks = inspectSiteFiles(dir);
  const app = ['app', 'src/app'].find(p => statSync(join(dir, p), { throwIfNoEntry: false })?.isDirectory());
  const appRouter = site.framework === 'next' && app && !fileChecks.staticExport && !fileChecks.basePath;
  const root = gitRoot(dir);
  const hosted = host === 'vercel' || host === 'netlify' || host === 'cloudflare';
  // Hosts run a function beside a site that is built to plain files. Frameworks with their own server bring their own routes.
  const canFunction = hosted && ['html', 'vite', 'astro', 'gatsby', 'eleventy'].includes(site.framework);
  const mode = options.mode || (appRouter ? 'next' : canFunction && options.storage !== 'local' && (options.repo || saved?.storage?.repo || (site.repo && root === dir)) && (saved?.storage?.type ?? 'github') === 'github' ? 'function' : 'standalone');
  const storage = options.storage ?? saved?.storage?.type ?? (hosted && mode !== 'standalone' ? 'github' : 'local');
  if (!['local', 'github'].includes(storage)) throw new Error('Choose local or github for storage.');
  if (!['next', 'function', 'standalone'].includes(mode)) throw new Error('Choose next, function or standalone for the installation.');
  if (!['vercel', 'netlify', 'cloudflare', 'server', 'unknown'].includes(host)) throw new Error('Choose server, vercel, netlify, cloudflare or unknown for the host.');
  // Existing settings without an explicit path predate the new installation default.
  const basePath = saved ? saved.basePath || '/site-admin' : DEFAULT_ADMIN_PATH;
  if (typeof basePath !== 'string' || !/^\/[\w-]+(?:\/[\w-]+)*$/.test(basePath) || (mode !== 'standalone' && basePath.includes('/', 1))) {
    throw new Error('Check the admin path in ' + SETTINGS + '. For this setup use a single path such as /pagemancer.');
  }
  const plan: SetupPlan = {
    basePath,
    framework: site.framework, label: site.label, host, mode, storage,
    git: site.repo ? 'github' : root ? 'local' : 'missing',
    files: [], blockers: [], warnings: [], missingEnv: [], nextSteps: [],
  };
  const { blockers, warnings, nextSteps } = plan;
  if (site.framework === 'other') {
    const inside = workspaceSites(dir);
    blockers.push(inside.length ? 'This folder holds several projects. Run this inside the one with your website, for example: ' + inside.join(', ')
      : 'Could not find a site here. Choose the folder with package.json or your HTML pages.');
    noSite.add(plan);
  }
  if (site.kind === 'source' && !site.sourceDirs.length) {
    blockers.push('No page sources found. Choose the project folder that holds your pages.');
    noSite.add(plan);
  }
  if (site.kind === 'source') {
    const manager = String(pkg.packageManager || '').split('@')[0];
    const command = ['bun','pnpm','yarn','npm'].includes(manager) ? manager :
      existsSync(join(dir,'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir,'yarn.lock')) ? 'yarn' :
      ['bun.lock','bun.lockb'].some(f => existsSync(join(dir,f))) ? 'bun' : 'npm';
    if (!packagesInstalled(dir))
      warnings.push('Before opening the local preview, run "' + command + ' install" in this project. To edit a copy without installing packages, open https://pagemancer.com/file/.');
    if (!['dev','develop','start'].some(name => typeof pkg.scripts?.[name] === 'string'))
      warnings.push('There’s no startup command for a local preview. Start the site separately and add --proxy with its address.');
  }
  if (builtPages(dir, site, saved)) warnings.push(BUILT_PAGES);
  if (site.framework === 'next' && !appRouter) {
    warnings.push('This Next.js project uses a static export, a base path or the Pages Router. Use a standalone preview or the static shell and hub.');
  }
  if (mode === 'next' && !appRouter) blockers.push('The built-in Next.js route needs the App Router and a server at the root of the site. Choose standalone instead.');
  if (mode === 'function' && !canFunction) blockers.push('A function works on Vercel, Netlify or Cloudflare, for HTML, Vite, Astro, Gatsby and Eleventy sites. Choose standalone instead.');
  if (mode !== 'standalone' && hosted && storage === 'local') blockers.push('The host rebuilds the site from Git. Choose GitHub storage or a standalone local preview.');
  if (mode === 'standalone' && hosted) warnings.push('This sets up a standalone preview. To put the editor on ' + host + ', run setup from the top of the site\'s own GitHub repository, or follow docs/install.md.');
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
    if (mode !== 'standalone' && saved?.state?.type === 'file') blockers.push('Use branch storage for sign-ins on a site that saves to GitHub.');
    plan.missingEnv = ['SITE_ADMIN_GITHUB_TOKEN', 'SITE_ADMIN_SECRET', 'SITE_ADMIN_SETUP_CODE'].filter(name => !process.env[name]?.trim());
    nextSteps.push('Keep the repository private. Sign-ins are kept on their own branch there.');
    nextSteps.push('Make a GitHub token that can read and write Contents, limited to this repository.');
    nextSteps.push('Add SITE_ADMIN_GITHUB_TOKEN, SITE_ADMIN_SECRET and SITE_ADMIN_SETUP_CODE to the environment variables on your host.' +
      (host === 'cloudflare' ? ' Turn on the nodejs_compat compatibility flag there too.' : ''));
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
    warnings.push('Live headers were not checked. Run ' + self() + ' doctor --url with the site address before deployment.');
  }
  // Config matches can be scoped to other pages. An explicit live check is stronger evidence.
  (mode === 'next' && !origin ? blockers : warnings).push(...fileChecks.issues);

  const files: File[] = [];
  const add = (path: string, body: string, route = false, update = false) => {
    const target = safeTarget(dir, path);
    const existing = existsSync(target);
    if (existing) {
      const current = statSync(target).isFile() ? readFileSync(target, 'utf8') : null;
      // A formatter may have changed the quotes or line endings in an existing route.
      const normalized = (code: string) => code.trim().replace(/\r\n/g, '\n').replace(/"/g, "'");
      if (route && current && normalized(current) === normalized(body)) body = current;
      if (update && current !== null && current !== body) {
        plan.files.push({ path, action: 'change' });
        files.push({ path, body, existing, was: current });
        return;
      }
      if (current !== body) {
        blockers.push(path + ' already exists with different contents. Review it before continuing.');
        return;
      }
    }
    plan.files.push({ path, action: existing ? 'keep' : 'create' });
    files.push({ path, body, existing });
  };
  const config = settingsFor(site, storage, origin);
  if (mode !== 'function' || saved) add(SETTINGS, saved ? readFileSync(path, 'utf8') : JSON.stringify(config, null, 2) + '\n');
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
    if (storage === 'local') nextSteps.push('Run ' + self() + ' code from the project folder to get the first sign-in code.');
    nextSteps.push(hosted ? 'Commit the new files and push. When the host has built the site, open ' + basePath + ' on it and create the owner account with the setup code.'
      : 'Start Next.js, open ' + basePath + ' and create the owner account.');
  } else if (mode === 'function' && canFunction) {
    const taken = ['', 'public', 'static', site.root].map(f => join(dir, f, basePath.slice(1))).some(p => existsSync(p));
    if (taken) blockers.push('The site already uses ' + basePath + '. Check its files before installing Pagemancer.');
    try {
      for (const file of hostFiles(dir, host, site, basePath, pkg, saved || config)) add(file.path, file.body, false, file.update);
    } catch (e) {
      if (!(e instanceof RoutingConflict)) throw e;
      blockers.push(e.message);
    }
    nextSteps.push('Commit the new files and push. When the host has built the site, open ' + basePath + ' on it and create the owner account with the setup code.');
  } else {
    nextSteps.push('Run ' + self() + ' in the project folder. It starts the site and opens the editor.');
  }
  nextSteps.push('After deploying and setting up the owner, run ' + self() + ' verify --url ' + (origin || 'https://your-site.example') +
    (basePath === DEFAULT_ADMIN_PATH ? '' : ' --path ' + basePath) + ' to check the sign-in page.');
  if (mode !== 'standalone') {
    nextSteps.push('Open People, choose Invite someone and select Editor. Share the one-time sign-in link privately.');
    nextSteps.push('Before handing over the site, try a small edit on a preview. Check the result, then open History and choose Undo.');
  }
  if (!blockers.length) pending.set(plan, { dir, files, token: storage === 'github' ? tokenLink(site.repo, site.siteName) : '' });
  return plan;
}

/** Refuse stale plans and use exclusive creation so an existing site file can never be overwritten. */
export function applySetup(plan: SetupPlan): string[] {
  const job = pending.get(plan);
  if (!job || plan.blockers.length) throw new Error('Run setup again and fix the items listed before installing.');
  pending.delete(plan);
  const { files, dir } = job;
  for (const file of files) {
    const { path, existing, body } = file;
    const target = safeTarget(dir, path);
    if (existsSync(target) !== existing || (existing && readFileSync(target, 'utf8') !== (file.was ?? body))) {
      throw new Error(path + ' changed during setup. Run setup again to review the new plan.');
    }
  }
  const made: File[] = [];
  try {
    for (const file of files) {
      if (file.existing && file.was === undefined) continue;
      const path = safeTarget(dir, file.path);
      if (file.was !== undefined) {
        writeFileSync(path, file.body);
        made.push(file);
        continue;
      }
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, file.body, { flag: 'wx' });
      made.push(file);
    }
  } catch (err) {
    for (const file of made.reverse()) {
      const target = safeTarget(dir, file.path);
      if (readFileSync(target, 'utf8') !== file.body) continue;
      if (file.was !== undefined) writeFileSync(target, file.was);
      else unlinkSync(target);
    }
    throw err;
  }
  return made.map(file => file.path);
}
