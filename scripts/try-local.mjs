// The first thing a new person does, done for real: `npx pagemancer` in a site folder, one heading changed in a browser, one publish.
//
//   npm run build && npm run try:local
//
// The packed package is served by a small npm registry on this computer, so the command is exactly the one in the guides
// and nothing is downloaded from npm but the sample site's own packages and the browser driver. It needs Google Chrome.
// PAGEMANCER_CHROME names another browser to use. PAGEMANCER_TRY names another command, such as "npx https://pagemancer.com/get".
// PAGEMANCER_SHOTS names a folder for pictures of each step.
import assert from 'node:assert/strict';
import { exec, execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { npm } from './npx-archive.mjs';

const windows = process.platform === 'win32';
const root = process.cwd();
const scratch = realpathSync.native(mkdtempSync(join(tmpdir(), 'pagemancer-try-')));
const TRY = process.env.PAGEMANCER_TRY || 'npx pagemancer';
const SHOTS = process.env.PAGEMANCER_SHOTS;
const WAS = 'Geysers, granite and sandstone';
const sleep = ms => new Promise(done => setTimeout(done, ms));
const step = text => console.log('  ' + text);

async function until(what, why, within = 60_000) {
  for (const end = Date.now() + within; ; await sleep(100)) {
    const got = await what();
    if (got) return got;
    if (Date.now() > end) assert.fail(typeof why === 'function' ? why() : why);
  }
}

/** A registry that knows one package: the one packed from this checkout. */
async function registry() {
  const [made] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', scratch], root));
  const archive = readFileSync(join(scratch, made.filename));
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const server = createServer((req, res) => {
    const at = `http://127.0.0.1:${server.address().port}`;
    if (req.url === '/pagemancer') {
      const dist = { tarball: `${at}/pagemancer/-/${made.filename}`, integrity: 'sha512-' + createHash('sha512').update(archive).digest('base64') };
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ name: 'pagemancer', 'dist-tags': { latest: pkg.version }, versions: { [pkg.version]: { ...pkg, dist } } }));
    } else if (req.url === `/pagemancer/-/${made.filename}`) res.writeHead(200, { 'content-type': 'application/octet-stream' }).end(archive);
    else res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  server.unref();
  return `http://127.0.0.1:${server.address().port}/`;
}

// A person's own terminal: a home folder with a Git name in it, and nothing left over from the npm that started this script.
const home = join(scratch, 'home');
mkdirSync(home);
writeFileSync(join(home, '.gitconfig'), '[user]\n\tname = Jane Doe\n\temail = jane@example.com\n');
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:npm_|SITE_ADMIN|GIT_|GITHUB_TOKEN$|INIT_CWD$)/i.test(k)));
Object.assign(env, { HOME: home, USERPROFILE: home, npm_config_cache: join(scratch, 'cache'), npm_config_update_notifier: 'false', npm_config_yes: 'true', ASTRO_TELEMETRY_DISABLED: '1' });
if (!process.env.PAGEMANCER_TRY) env.npm_config_registry = await registry();

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ps = value => `'${value.replaceAll("'", "''")}'`;

/** Type the command in a terminal of its own. */
async function start(dir) {
  const log = join(scratch, `terminal-${Date.now()}.log`);
  writeFileSync(log, '');
  let pid;
  if (windows) {
    // A new console, as when somebody opens Command Prompt, so that Ctrl+C can be pressed in it below.
    const line = `/d /s /c "${TRY} > "${log}" 2>&1"`;
    pid = Number(powershell(`(Start-Process cmd.exe -ArgumentList ${ps(line)} -WorkingDirectory ${ps(dir)} -WindowStyle Hidden -PassThru).Id`));
  } else pid = spawn('sh', ['-c', `${TRY} > '${log}' 2>&1`], { cwd: dir, env, detached: true, stdio: 'ignore' }).pid;
  const said = () => readFileSync(log, 'utf8');
  const text = await until(() => /Ctrl\+C to stop/.test(said()) && said(), () => 'The editor never started:\n' + said(), 240_000);
  const admin = /Editor\s+(http:\S+)/.exec(text)[1];
  const site = /Running\s+(http:\/\/\S+)/.exec(text)?.[1];
  running = { pid, admin, site, text };
  return running;
}

function powershell(script) {
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

/** Press Ctrl+C in that terminal. */
function interrupt(pid) {
  if (!windows) return process.kill(-pid, 'SIGINT');
  powershell(`$k = Add-Type -Name K -Namespace W -PassThru -MemberDefinition '
[DllImport("kernel32.dll")] public static extern bool FreeConsole();
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool AttachConsole(uint pid);
[DllImport("kernel32.dll")] public static extern bool SetConsoleCtrlHandler(IntPtr handler, bool add);
[DllImport("kernel32.dll", SetLastError=true)] public static extern bool GenerateConsoleCtrlEvent(uint kind, uint group);'
[void]$k::FreeConsole()
if (-not $k::AttachConsole(${pid})) { exit 3 }
[void]$k::SetConsoleCtrlHandler([IntPtr]::Zero, $true)
if (-not $k::GenerateConsoleCtrlEvent(0, 0)) { exit 4 }
Start-Sleep -Milliseconds 300`);
}

const answers = url => fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
let running;

/** Ctrl+C, then both the editor and the site it started have to be gone. */
async function stop() {
  const { pid, admin, site } = running;
  interrupt(pid);
  await until(async () => !(await answers(admin)), 'The editor went on after Ctrl+C', 20_000);
  if (site) await until(async () => !(await answers(site)), 'The site went on after Ctrl+C', 20_000);
  end();
}

/** Close the terminal itself. On Windows, npx.cmd is still asking "Terminate batch job (Y/N)?" there. */
function end() {
  if (!running) return;
  if (windows) spawnSync('taskkill', ['/pid', String(running.pid), '/t', '/f'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-running.pid, 'SIGKILL');
    } catch {
      /* it has ended */
    }
  }
  running = undefined;
}

async function driver() {
  const folder = join(scratch, 'driver');
  mkdirSync(folder);
  writeFileSync(join(folder, 'package.json'), '{"private":true}');
  npm(['install', '--ignore-scripts', '--no-fund', '--no-audit', 'playwright-core@1.66.1'], folder);
  const { chromium } = createRequire(join(folder, 'package.json'))('playwright-core');
  return chromium.launch(process.env.PAGEMANCER_CHROME ? { executablePath: process.env.PAGEMANCER_CHROME } : { channel: 'chrome' });
}

const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };
let shot = 0;
async function picture(page, name) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, `${String(++shot).padStart(2, '0')}-${name}.png`) });
}

/** The editor goes to its first screen by itself after a sign-in. Anything opened before that is left again. */
async function signedIn(page) {
  await page.waitForURL(url => !/^#\/(?:setup|welcome)\//.test(url.hash));
  await page.locator('nav.nav:visible, nav.tabbar:visible').first().waitFor();
}

/** Click the heading on the page, type another one, and publish it. */
async function change(page, admin, source, now) {
  await page.goto(admin + '#/pages');
  await page.goto(admin + (source ? '#/live/%2F' : '#/edit/index.html'));
  const heading = page.frameLocator('iframe.ed-frame').locator('h1').first();
  await heading.waitFor({ timeout: 90_000 });
  await page.waitForTimeout(2500);
  await heading.click();
  await page.waitForTimeout(500);
  if (source) {
    await page.locator('.live-pop textarea').fill(now);
    await page.waitForTimeout(1000);
    await page.getByRole('button', { name: 'Done' }).first().click();
  } else {
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
    await page.keyboard.type(now);
    await page.waitForTimeout(1200);
  }
  await picture(page, 'changed');
  await page.getByRole('button', { name: /Publish/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^Publish/ }).last().click();
  await dialog.getByText('Saved as a Git commit in this folder').waitFor({ timeout: 60_000 });
  await picture(page, 'published');
}

/** The newest commit has to be one line of one file by the person, and nothing else in the file may have moved. */
function check(dir, file, before, now, commits) {
  assert.equal(Number(git(dir, 'rev-list', '--count', 'HEAD')), commits, 'commits in the folder');
  const lines = git(dir, 'show', '--numstat', '--format=', 'HEAD').split('\n');
  assert.deepEqual(lines, [`1\t1\t${file}`], 'one line of one file');
  assert.equal(git(dir, 'log', '-1', '--format=%an <%ae>|%(trailers:key=Site-Admin,separator=%x2C)'), 'Jane Doe <jane@example.com>|Site-Admin: jane@example.com');
  assert.equal(readFileSync(join(dir, file), 'utf8'), before.replace(WAS, now), 'the rest of the file, line endings included');
  assert.equal(git(dir, 'status', '--porcelain', '--', file), '', 'nothing left to commit');
}

const SITES = {
  /** A folder somebody made by hand: no Git history yet, and a space in its name. */
  'plain HTML, a new folder': { file: 'index.html', make: dir => plain(dir, text => text.replaceAll('\r\n', '\n')), commits: 0 },
  /** The same site with the line endings Windows editors write, already in Git. */
  'plain HTML with Windows line endings, in Git': { file: 'index.html', make: dir => (plain(dir, text => text.replace(/\r?\n/g, '\r\n')), save(dir)), commits: 1 },
  Astro: {
    file: 'src/pages/index.astro', source: true, commits: 1,
    make(dir) {
      cpSync('fixtures/astro', dir, { recursive: true, filter: from => !/[\\/](?:node_modules|dist|\.astro)$/.test(from) });
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      // The sample's own script sets a variable the way only Unix shells read. Astro's starters have it like this.
      pkg.scripts = { dev: 'astro dev', build: 'astro build' };
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n');
      save(dir);
      npm(['ci', '--no-fund', '--no-audit'], dir);
    },
  },
};

function plain(dir, endings) {
  cpSync('fixtures/static-html/site', dir, { recursive: true, filter: from => !/[\\/](?:api|vercel\.json)$/.test(from) });
  for (const name of ['index.html', 'parks.html', 'visit.html']) writeFileSync(join(dir, name), endings(readFileSync(join(dir, name), 'utf8')));
}

function save(dir) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'The site as it is today');
}

const only = process.argv[2];
let browser;
try {
  browser = await driver();
  let n = 0;
  for (const [name, site] of Object.entries(SITES)) {
    if (only && !name.toLowerCase().includes(only.toLowerCase())) continue;
    console.log(`\n${name}`);
    const dir = join(scratch, `My site ${++n}`);
    site.make(dir);
    const before = readFileSync(join(dir, site.file), 'utf8');

    let { admin, text } = await start(dir);
    step(`"${TRY}" opened the editor at ${admin}`);
    const link = /http:\S+#\/setup\/\S+/.exec(text)?.[0];
    assert.ok(link, text);
    let page = await browser.newPage({ viewport: DESKTOP });
    await page.goto(link);
    await page.getByRole('button', { name: 'Create account' }).waitFor();
    assert.equal(await page.locator('form input:visible').count(), 1, 'fields on the first screen');
    await picture(page, 'first-screen');
    await page.locator('input[type=password]').fill('the-first-one-1');
    await page.getByRole('button', { name: 'Create account' }).click();
    await signedIn(page);
    step('one password field, and the account is made');

    await change(page, admin, site.source, 'Parks of the west');
    // A folder without a history gets one commit with the site as it was, and then the publish.
    const commits = (site.commits || 1) + 1;
    check(dir, site.file, before, 'Parks of the west', commits);
    step('one heading changed and published: one commit, one line, the Site-Admin line, line endings as they were');

    const undone = await page.evaluate(async ([api, id]) => (await fetch(api, { method: 'POST', headers: { 'x-site-admin': '1' }, body: JSON.stringify({ id }) })).status, [admin + '/api/revert', git(dir, 'rev-parse', 'HEAD')]);
    assert.equal(undone, 200, 'Undo');
    assert.equal(readFileSync(join(dir, site.file), 'utf8'), before, 'after Undo the file is what it was, to the byte');
    step('Undo put the file back to the byte');
    await page.close();
    await stop();
    step('Ctrl+C stopped the editor' + (site.source ? ' and the site' : ''));

    ({ admin, text } = await start(dir));
    assert.doesNotMatch(text, /#\/setup\//);
    const reset = /run this and open the link it prints: (.+)/.exec(text)?.[1].trim();
    assert.equal(reset, 'npx pagemancer reset jane@example.com' + (admin.includes(':4700/') ? '' : ` --url ${new URL(admin).origin}`));
    const command = reset.replace('npx pagemancer', TRY);
    // Not waited for in one go: npx may ask the registry in this very process.
    const answer = await promisify(exec)(command, { cwd: dir, env, timeout: 120_000 });
    const welcome = /http:\S+#\/welcome\/\S+/.exec(answer.stdout)?.[0];
    assert.ok(welcome, answer.stdout + answer.stderr);
    page = await browser.newPage({ viewport: PHONE });
    await page.goto(welcome);
    await page.getByText('Choose a new password').first().waitFor();
    await page.locator('input[type=password]').fill('the-second-one-2');
    await page.getByRole('button', { name: 'Save and sign in' }).click();
    await signedIn(page);
    step(`second start asks to sign in, and "${command}" gave a new password`);
    await change(page, admin, site.source, 'Three parks');
    check(dir, site.file, before, 'Three parks', commits + 2);
    step('a second publish, at phone width: one commit, one line');
    await page.close();
    await stop();
  }
  console.log(`\nThe local try works on ${process.platform}: ${n} site${n === 1 ? '' : 's'}, Node ${process.version}, ${git(scratch, '--version')}`);
} finally {
  if (running) console.error(running.text);
  await browser?.close();
  end();
  if (existsSync(scratch)) rmSync(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
