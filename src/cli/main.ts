/** Command line: preview and run the admin, set a site up, check it, and invite people. */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { createHub } from '../adapters/hub.ts';
import { sendResponse, toRequest } from '../adapters/http.ts';
import { shellHtml } from '../server/app.ts';
import { normalizeConfig } from '../server/config.ts';
import { CONFIG_FILE, loadSite, startServer } from '../adapters/node.ts';
import { SourceDoc, ID_ATTR, isTextBlock } from '../engine/source.ts';
import { ASSETS, VERSION } from '../server/assets.gen.ts';
import { detect } from './detect.ts';
import { DEFAULT_ADMIN_PATH, settingsFor } from './setup.ts';
import { ON_THIS_COMPUTER, answers, listensOn, networkWarning, runStart, startedHere } from './start.ts';
import { newerRelease } from './newer.ts';
import { self } from './self.ts';
import { runWizard } from './wizard.ts';
import { verifyDeployment } from './verify.ts';
import { checkOptions, listenProblem, nodeTooOld, noSiteMessage, portFrom, proxyFrom, readSettings, readSettingsFile, siteFolder } from './site.ts';
import pkg from '../../package.json' with { type: 'json' };

const INTRO = 'pagemancer: a /pagemancer page for any website\n';

/** The lines of help for each command, in the order they are listed. */
const HELP: Record<string, string> = {
  start: `  pagemancer [folder]                       Open the editor for the site in this folder
  pagemancer start [folder]                 The same, with the command spelled out
      --port 4700  --no-open          Choose the port, or keep the browser closed
      --host 127.0.0.1                Choose the address the editor listens on
      --proxy http://localhost:3000   Use a site that is already running
      --no-published-with             Leave the line "Published-with: Pagemancer" out of the commits`,
  setup: `  pagemancer setup [folder]                 Put the editor on your live site
      --mode next|function|standalone    Add a Next.js route, a function on your host, or run a separate server
      --host server|vercel|netlify|cloudflare    Confirm where the site runs
      --storage local|github         Save in this checkout or on GitHub
      --repo owner/name  --branch main          Choose where GitHub publishes
      --yes                          Create the listed files without prompts
      --dry-run                      Review the plan without writing files`,
  verify: `  pagemancer verify --url https://example.com    Check the deployed sign-in and private API
      --path /edit                   Check a custom admin path
      --json                         Print the result for a script`,
  doctor: `  pagemancer doctor [folder]                Check compatibility without changing files
      --url https://example.com      Check live preview headers with setup or doctor. Doctor also opens the
                                     pages, and says how much of each can be changed and why the rest can't.
                                     The address can be your site on this computer, such as http://localhost:3000
      --pages 30                     How many pages doctor opens: a number, all or none
      --json                         Print the plan for a script`,
  init: `  pagemancer init [folder]                  Look at the site and set the admin up for it
      --url https://example.com       The site's address     --branch main   The branch the host publishes
      --force                         Write the settings again when they are already there`,
  shell: `  pagemancer shell [folder] --hub https://admin.example.com/pagemancer [--out folder]
                                      Write the admin files for a static site`,
  hub: `  pagemancer hub <folder>                   Run the admin for several sites
      --port 4700  --host 127.0.0.1`,
  serve: `  pagemancer serve [folder]                 Run the admin
      --serve-site                    Also serve the site's own files (preview, or as the only server)
      --proxy http://localhost:3000   Pass visitors on to a running site or dev server
      --port 4700  --host 127.0.0.1
      --live-url https://example.com  The site's public address, used for links and previews
      --root site                     The folder that holds the pages, for HTML sites
      --no-published-with             Leave the line "Published-with: Pagemancer" out of the commits`,
  check: `  pagemancer check [folder]                 Check that every page can be edited without changing anything else`,
  invite: `  pagemancer invite <email> [folder]        Make a sign-in link for someone
      --url https://example.com       The site's address     --owner   Give them full rights
      --name "Ada Park"               The name shown for them in the admin`,
  reset: `  pagemancer reset <email> [folder]         Make a link that lets someone choose a new password
      --url https://example.com       The site's address`,
  code: `  pagemancer code [folder]                  Show the one-time code for making the first account`,
  help: `  pagemancer help [command]                 Show every command, or the options of one`,
  version: `  pagemancer version                        Show which version this is, and if a newer one is out`,
};

const COMMANDS = new Set(Object.keys(HELP));

function helpFor(command?: string): string {
  const intro = command ? '' : INTRO + '\n';
  // Doctor takes the choices of setup too, so its help shows both.
  const lines = !command ? Object.values(HELP).join('\n') : command === 'doctor' ? HELP.doctor + '\n' + HELP.setup.split('\n').slice(1, 5).join('\n') : HELP[command];
  // Each command is shown the way it has to be typed. npx never puts the bare name on the PATH.
  return intro + lines.replace(/^  pagemancer(?= )/gm, '  ' + self()) + '\n';
}

function readJson(file: string): Record<string, any> {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

function parse(argv: string[]): { args: string[]; flags: Record<string, string | boolean> } {
  const args: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      if (eq > 0) flags[a.slice(2, eq)] = a.slice(eq + 1);
      else if (argv[i + 1] && !argv[i + 1].startsWith('--') && !['serve-site', 'owner', 'force', 'help', 'yes', 'dry-run', 'json', 'open', 'no-open', 'no-published-with'].includes(a.slice(2))) flags[a.slice(2)] = argv[++i];
      else flags[a.slice(2)] = true;
    } else args.push(a);
  }
  return { args, flags };
}

function htmlFiles(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    if (f === 'node_modules' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) htmlFiles(p, out);
    else if (/\.html?$/i.test(f)) out.push(p);
  }
  return out;
}

function defaults(dir: string) {
  return existsSync(join(dir, CONFIG_FILE)) ? {} : { basePath: DEFAULT_ADMIN_PATH };
}

/** The admin for a site folder, after checking that the folder holds a site and its settings file is sound. */
function loadFolder(folder?: string) {
  const dir = siteFolder(folder, { needSite: true });
  readSettings(dir);
  return loadSite(dir, defaults(dir));
}

function emailFrom(given: string | undefined, missing: string): string {
  if (!given) throw new Error(missing);
  if (!/^[^\s@]+@[^\s@]+$/.test(given)) throw new Error(`"${given}" is not an email address. Give the email address first, then the site folder.`);
  return given;
}

async function main(): Promise<void> {
  const old = nodeTooOld(process.versions.node);
  if (old) {
    console.error(old);
    process.exitCode = 1;
    return;
  }
  const argv = process.argv.slice(2);
  // With no command, or with only a folder, open the editor.
  const folder = !!argv[0] && !COMMANDS.has(argv[0]) && !/^-/.test(argv[0]) && !!statSync(argv[0], { throwIfNoEntry: false })?.isDirectory();
  const bare = !argv.length || folder || (/^--/.test(argv[0]) && !['--help', '--version'].includes(argv[0]));
  const [cmd, ...rest] = bare ? ['start', ...argv] : argv;
  const { args, flags } = parse(rest);
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') {
    if (args[0] && !COMMANDS.has(args[0])) throw new Error(`"${args[0]}" is not a command. Run ${self()} help to see the commands.`);
    console.log(helpFor(args[0]));
    return;
  }
  if (cmd === 'version' || cmd === '--version') {
    console.log(`${pkg.version} (${VERSION})`);
    // A script that reads the version gets that one line and makes no request.
    const newer = process.stdout.isTTY ? await newerRelease(pkg.version) : '';
    if (newer) console.log(newer);
    return;
  }
  if (!COMMANDS.has(cmd)) throw new Error(`"${cmd}" is not a command or a folder here. Run ${self()} help to see the commands.`);
  if (flags.help) {
    console.log(helpFor(cmd));
    return;
  }

  if (cmd === 'start') {
    await runStart(args, flags);
    return;
  }

  if (cmd === 'verify') {
    if (args.length || typeof flags.url !== 'string' || Object.keys(flags).some(k => !['url', 'path', 'json'].includes(k)) ||
        (flags.path !== undefined && typeof flags.path !== 'string')) {
      throw new Error(`Use ${self()} verify --url with the site address. Optional flags are --path and --json.`);
    }
    const result = await verifyDeployment(flags.url, flags.path);
    console.log(flags.json ? JSON.stringify(result) : `Sign-in available at ${result.address} for ${result.siteName}. Private pages require sign-in.`);
    return;
  }

  if (cmd === 'setup' || cmd === 'doctor') {
    process.exitCode = await runWizard(cmd, args, flags);
    return;
  }
  checkOptions(cmd, args, flags);

  if (cmd === 'init') {
    const dir = siteFolder(args[0]);
    const target = join(dir, CONFIG_FILE);
    if (existsSync(target) && !flags.force) {
      console.log(`${CONFIG_FILE} is already there. Use --force to write it again.`);
      return;
    }
    const d = detect(dir);
    // Nothing is written for a folder this tool cannot tell a site from.
    if (d.framework === 'other') throw new Error(noSiteMessage(dir));
    if (typeof flags.branch === 'string') d.branch = flags.branch;
    const serverless = d.host === 'vercel' || d.host === 'netlify' || d.host === 'cloudflare';
    const config = settingsFor(d, serverless && d.repo ? 'github' : 'local', typeof flags.url === 'string' ? flags.url : '');
    // A static site on Vercel keeps its settings in the one file Vercel runs. Everything else gets a settings file.
    const inFunction = d.host === 'vercel' && d.framework !== 'next';
    if (!inFunction) writeFileSync(target, JSON.stringify(config, null, 2) + '\n');
    console.log(`Found: ${d.label}${d.kind === 'html' ? ` in "${d.root}"` : ''}.${inFunction ? '' : ` Wrote ${CONFIG_FILE}.`}`);
    if (inFunction) {
      const siteRoot = join(dir, d.kind === 'html' && d.root !== '.' ? d.root : '.');
      const fnDir = join(siteRoot, 'api');
      const fn = join(fnDir, 'site-admin.mjs');
      if (!existsSync(fn) || flags.force) {
        mkdirSync(fnDir, { recursive: true });
        // Without the package installed in the site, the admin travels with it as one file.
        const bundle = fileURLToPath(new URL('./vercel.mjs', import.meta.url));
        const installed = 'pagemancer' in { ...(readJson(join(dir, 'package.json')).dependencies || {}), ...(readJson(join(siteRoot, 'package.json')).dependencies || {}) };
        const carried = !installed && existsSync(bundle);
        if (carried) copyFileSync(bundle, join(fnDir, '_site-admin.mjs'));
        writeFileSync(
          fn,
          `// The /pagemancer page of this site. The settings below are the ones this page uses.\nimport { vercel } from '${carried ? './_site-admin.mjs' : 'pagemancer/vercel'}';\n\nexport default vercel(${JSON.stringify(config, null, 2)});\n`,
        );
        console.log(`Wrote ${relative(dir, fn)}${carried ? ` and ${relative(dir, join(fnDir, '_site-admin.mjs'))}` : ''}.`);
      }
      const vercelFile = join(siteRoot, 'vercel.json');
      const v = readJson(vercelFile);
      const rules = [
        { source: config.basePath, destination: '/api/site-admin' },
        { source: config.basePath + '/:path*', destination: '/api/site-admin?__path=:path*' },
      ];
      const have = Array.isArray(v.rewrites) ? (v.rewrites as { source: string }[]) : [];
      if (!have.some((r) => r.source === config.basePath)) {
        v.rewrites = [...rules, ...have];
        writeFileSync(vercelFile, JSON.stringify(v, null, 2) + '\n');
        console.log(`Added /pagemancer to ${relative(dir, vercelFile)}.`);
      }
      console.log(`\nNext steps on Vercel:\n  1. In the Vercel project settings add SITE_ADMIN_SECRET (any long random text), SITE_ADMIN_SETUP_CODE (a code you choose)\n     and SITE_ADMIN_GITHUB_TOKEN (a GitHub token that can read and write ${d.repo || 'the repository'}).\n  2. Deploy, open /pagemancer and make the first account with the setup code.`);
    } else if (d.framework === 'next') {
      console.log(`\nNext steps:\n  1. Create app/pagemancer/[[...path]]/route.ts:\n       import { next } from 'pagemancer/next';\n       import config from '../../../${CONFIG_FILE}';\n       export const { GET, POST, PATCH, DELETE, OPTIONS } = next(config);\n       export const dynamic = 'force-dynamic';\n  2. Open /pagemancer on the running site.`);
    } else if (d.kind === 'source') {
      console.log(`\nNext steps:\n  1. Start the site as usual (${d.dev}).\n  2. Run: ${self()} serve --proxy ${d.dev}\n  3. Open http://localhost:4700/pagemancer`);
    } else {
      console.log(`\nNext steps:\n  Try it now:   ${self()} serve --serve-site   then open http://localhost:4700/pagemancer\n  On a server:  keep "${self()} serve" running and send /pagemancer and its subpaths to it.\n                Caddy:  @editor path /pagemancer /pagemancer/*\n                        reverse_proxy @editor 127.0.0.1:4700\n                nginx:  location ~ ^/pagemancer(/|$) { proxy_pass http://127.0.0.1:4700; proxy_set_header Host $host; proxy_set_header X-Forwarded-Proto $scheme; }`);
    }
    return;
  }

  if (cmd === 'shell') {
    const dir = siteFolder(args[0], { needSite: true });
    const hub = typeof flags.hub === 'string' ? flags.hub.replace(/\/+$/, '') : '';
    if (!/^https?:\/\/[^/?#@]+\/(?:pagemancer|site-admin)$/.test(hub)) throw new Error('Give the hub address with --hub, including /pagemancer.');
    const api = hub + '/api';
    const basePath = new URL(hub).pathname;
    const raw = readSettings(dir) || {};
    const detected = detect(dir);
    const source = (raw.kind ?? (raw.root === undefined ? detected.kind : 'html')) === 'source';
    const root = source ? ['public', 'static'].find((p) => statSync(join(dir, p), { throwIfNoEntry: false })?.isDirectory()) || '.' : String(raw.root ?? detected.root);
    const out = join(typeof flags.out === 'string' ? resolve(flags.out) : resolve(dir, root), basePath.slice(1));
    mkdirSync(join(out, 'assets'), { recursive: true });
    writeFileSync(join(out, 'index.html'), shellHtml(normalizeConfig({ ...raw, basePath }), VERSION, api));
    for (const name of ['app.js', 'app.css']) writeFileSync(join(out, 'assets', name), ASSETS[name].body);
    console.log(`Commit the three files in ${out} and publish the site.\nOn the hub, add the site's address to origins. The hub adds it to allowedOrigins for you.`);
    return;
  }

  if (cmd === 'hub') {
    if (!args[0]) throw new Error('Give the folder with the site settings.');
    const folder = siteFolder(args[0]);
    const port = portFrom(flags.port, 4700);
    const host = String(flags.host || '127.0.0.1');
    const sites = readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => {
      const { origins, ...config } = readSettingsFile(join(folder, name), { hub: true });
      if (!Array.isArray(origins)) throw new Error(`Check ${name} and add the site addresses to origins.`);
      return { origins: origins as string[], config };
    });
    if (!sites.length) throw new Error('Add a JSON file for each site in this folder.');
    const hub = createHub(sites);
    const server = createServer(async (req, res) => {
      try {
        await sendResponse(res, await hub.fetch(await toRequest(req)));
      } catch {
        if (!res.headersSent) res.writeHead(500);
        res.end('The hub could not answer this request.');
      }
    });
    server.on('error', (e) => {
      const known = listenProblem(e, port, host);
      console.error(known === e ? 'The hub could not start. Check the address and port.' : known.message);
      process.exitCode = 1;
    });
    server.listen(port, host, () => {
      console.log(`The hub is running at http://${host}:${port}`);
      const open = networkWarning(listensOn(server));
      if (open) console.log(open);
    });
    return;
  }

  if (cmd === 'serve') {
    let port = portFrom(flags.port, 0);
    if (!port) {
      // A host that picks the port says so in PORT.
      const fromHost = process.env.PORT;
      port = fromHost ? Number(fromHost) : 4700;
      if (!(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error('PORT is set to something that is not a port number. Give --port a number, such as 4700.');
    }
    const host = String(flags.host || '127.0.0.1');
    const proxy = proxyFrom(flags.proxy);
    const dir = siteFolder(args[0], { needSite: true });
    const saved = readSettings(dir);
    const overrides: Record<string, unknown> = defaults(dir);
    if (flags['no-published-with']) overrides.git = { ...(saved?.git as object), publishedWith: false };
    if (typeof flags['live-url'] === 'string') overrides.liveUrl = flags['live-url'];
    if (typeof flags.root === 'string') overrides.root = flags.root;
    const { server, loaded } = await startServer({ dir, port, host, serveSite: !!flags['serve-site'], proxy: proxy || undefined, overrides }).catch((e) => {
      throw listenProblem(e, port, host);
    });
    const users = await loaded.app.auth.users();
    console.log(`Site admin for "${loaded.config.siteName}" is running: http://${host === '0.0.0.0' ? 'localhost' : host}:${port}${loaded.config.basePath}`);
    const open = networkWarning(listensOn(server));
    if (open) console.log(open);
    if (!users.length) console.log(`No account yet. Open the address above and use this setup code: ${loaded.env.setupCode}`);
    // A server may start the admin before the site, so this is said and not enforced.
    if (proxy && !(await answers(proxy))) console.error(`Nothing answers at ${proxy} yet. Pages will show once the site is running there.`);
    return;
  }

  if (cmd === 'code') {
    const loaded = loadFolder(args[0]);
    console.log(loaded.env.setupCode);
    return;
  }

  if (cmd === 'invite') {
    const email = emailFrom(args[0], 'Give the email address of the person to invite.');
    const loaded = loadFolder(args[1]);
    const { token } = await loaded.app.auth.invite(email, typeof flags.name === 'string' ? flags.name : '', flags.owner ? 'owner' : 'editor');
    const origin = String(flags.url || loaded.config.liveUrl || 'http://localhost:4700').replace(/\/+$/, '');
    console.log(`Send this link to ${email}. It works once and lasts 3 days:\n${origin}${loaded.config.basePath}/#/welcome/${token}`);
    return;
  }

  if (cmd === 'reset') {
    const email = emailFrom(args[0], 'Give the email address of the person who needs a new password.').toLowerCase();
    // An editor started here with the plain command has accounts of its own when the settings keep them somewhere else.
    const dir = siteFolder(args[1], { needSite: true });
    const { basePath } = normalizeConfig({ ...readSettings(dir), ...defaults(dir) });
    const here = typeof flags.url === 'string' && (await startedHere(flags.url.replace(/\/+$/, '') + basePath));
    const loaded = here ? loadSite(dir, { ...defaults(dir), ...ON_THIS_COMPUTER }) : loadFolder(args[1]);
    const user = (await loaded.app.auth.users()).find((u) => u.email.toLowerCase() === email);
    if (!user) throw new Error(`Nobody with the address ${email} has access to this site.`);
    const token = await loaded.app.auth.newLink(user.id);
    const origin = String(flags.url || loaded.config.liveUrl || 'http://localhost:4700').replace(/\/+$/, '');
    console.log(`Send this link to ${email}. It lets them choose a new password, works once and lasts 3 days:\n${origin}${loaded.config.basePath}/#/welcome/${token}`);
    return;
  }

  if (cmd === 'check') {
    const dir = siteFolder(args[0], { needSite: true });
    const d = detect(dir);
    const saved = readSettings(dir);
    const root = saved ? resolve(dir, String(saved.root || '.')) : resolve(dir, d.root);
    const files = htmlFiles(root);
    if (!files.length) {
      console.log(`No HTML pages in ${root}. For a site built from code, run "${self()} serve --proxy <address of the running site>".`);
      return;
    }
    let bad = 0;
    let blocks = 0;
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const doc = new SourceDoc(src);
      const stripped = doc.annotated().replace(new RegExp(` ${ID_ATTR}="\\d+"`, 'g'), '');
      const editable = doc.elements().filter((e) => isTextBlock(doc, e));
      blocks += editable.length;
      // The copy made for the editor leaves out a byte order mark at the start of the file. The file itself keeps it.
      let ok = stripped === (src.charCodeAt(0) === 0xfeff ? src.slice(1) : src);
      for (const b of editable) {
        if (!ok) break;
        const copy = new SourceDoc(src);
        const n = copy.elementAt(b.start);
        if (!n) continue;
        copy.setInner(n.id, copy.inner(n));
        if (copy.text !== src) ok = false;
      }
      if (!ok) {
        bad++;
        console.log(`  needs a look  ${relative(dir, file)}`);
      }
    }
    console.log(`${files.length - bad} of ${files.length} pages can be edited exactly, with ${blocks} pieces of text to click on.`);
    if (bad) process.exitCode = 1;
    return;
  }
}

/** What to print for a failure: the sentence written for it, never a stack. */
function explain(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  const message = err?.message || String(e);
  // An error straight from the system, such as a file that cannot be read, has no sentence of its own.
  if (typeof err?.errno !== 'number' || typeof err.code !== 'string') return message;
  if (err.code === 'EACCES' || err.code === 'EPERM') return `This account is not allowed to use ${err.path || 'a file this needs'}. Check who owns it and what they may do with it.`;
  if (err.code === 'ENOSPC') return 'The disk is full. Free some space, then run this again.';
  return `That did not work: ${message}`;
}

main().catch((e) => {
  console.error(explain(e));
  if (process.env.PAGEMANCER_DEBUG) console.error(e);
  process.exit(1);
});
