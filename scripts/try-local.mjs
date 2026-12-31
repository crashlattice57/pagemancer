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
const MADE_WITH = 'Pagemancer ' + JSON.parse(readFileSync('package.json', 'utf8')).version;
const madeWith = dir => git(dir, 'log', '-1', '--format=%(trailers:key=Published-with,valueonly,separator=%x2C)');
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
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:npm_|SITE_ADMIN|CLAUDE|AI_AGENT$|GIT_|GITHUB_TOKEN$|INIT_CWD$)/i.test(k)));
Object.assign(env, { HOME: home, USERPROFILE: home, npm_config_cache: join(scratch, 'cache'), npm_config_update_notifier: 'false', npm_config_yes: 'true', ASTRO_TELEMETRY_DISABLED: '1', NEXT_TELEMETRY_DISABLED: '1' });
if (!process.env.PAGEMANCER_TRY) env.npm_config_registry = await registry();

const git = (dir, ...args) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ps = value => `'${value.replaceAll("'", "''")}'`;

/** Type the command in a terminal of its own. */
async function start(dir) {
  const before = new Set(programs().map(p => p.pid));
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
  running = { pid, admin, site, text, before };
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

/** Every program running on this computer. */
function programs() {
  if (windows) {
    const list = powershell("ConvertTo-Json -Compress @(Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine)");
    return JSON.parse(list).map(p => ({ pid: p.ProcessId, parent: p.ParentProcessId, name: p.Name, command: p.CommandLine || p.Name }));
  }
  return execFileSync('ps', ['-A', '-o', 'pid=,ppid=,state=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n').flatMap(line => {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
    return m && !m[3].startsWith('Z') ? [{ pid: Number(m[1]), parent: Number(m[2]), name: m[4].split(' ')[0], command: m[4] }] : [];
  });
}

/**
 * What a terminal started, whoever its parent is by now. On Windows that is also every Node.js that was not there before,
 * because nothing else starts one while this runs. The terminal itself is left out.
 */
function started(terminal, before) {
  const all = programs().filter(p => !before.has(p.pid));
  const mine = new Set([terminal]);
  for (let size = 0; size !== mine.size; ) {
    size = mine.size;
    for (const p of all) if (mine.has(p.parent)) mine.add(p.pid);
  }
  return all.filter(p => p.pid !== terminal && p.name !== 'conhost.exe' && (mine.has(p.pid) || (windows && p.name === 'node.exe')));
}

const answers = url => fetch(url, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false);
let running;

/** Ctrl+C, then the editor, the site and every program they started have to be gone. */
async function stop() {
  const { pid, admin, site, before } = running;
  const ours = started(pid, before);
  // The editor, and beside it at least the server of a site that has one.
  const nodes = ours.filter(p => /\bnode(?:\.exe)?\b|next-server/i.test(p.command)).length;
  assert.ok(nodes >= (site ? 2 : 1), 'Node.js programs this terminal started: ' + nodes);
  interrupt(pid);
  await until(async () => !(await answers(admin)), 'The editor went on after Ctrl+C', 20_000);
  if (site) await until(async () => !(await answers(site)), 'The site went on after Ctrl+C', 20_000);
  // The numbers of ended programs are used again, so the command has to be the same one too.
  const left = () => programs().filter(p => ours.some(s => s.pid === p.pid && s.command === p.command));
  await until(() => !left().length, () => 'Still running after Ctrl+C:\n' + left().map(p => `${p.pid} ${p.command}`).join('\n'), 20_000);
  end();
  return `${ours.length} programs, ${nodes} of them Node.js`;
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
async function change(page, siteDir, { source, component }, now, owner = true) {
  await page.getByRole('button', { name: 'Edit the home page', exact: true }).first().click();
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
  await dialog.getByText('Only on this computer.', { exact: true }).waitFor();
  // Words in a component may be on other pages too, so the review asks for a tick first.
  if (component) await dialog.getByRole('checkbox', { name: /Apply the shared changes/ }).check();
  await dialog.getByRole('button', { name: /^Publish/ }).last().click();
  await dialog.getByText('Saved as a Git commit in this folder').waitFor({ timeout: 60_000 }).catch(async error => {
    await picture(page, 'not-published');
    throw new Error('The publish did not finish. The window says:\n' + (await dialog.allInnerTexts()).join('\n'), { cause: error });
  });
  // The first publish in a folder without setup also says that a hosted version is coming. The link is looked at, never opened.
  await dialog.getByText('Saved on this computer', { exact: true }).waitFor();
  const handoff = dialog.locator('summary').filter({ hasText: 'manage your website' });
  await handoff.click();
  assert.equal(await dialog.locator('details code').innerText(), git(siteDir, 'rev-parse', 'HEAD'));
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth), 'publish dialog fits the screen');
  await handoff.click();
  if (!owner) {
    assert.equal(await dialog.getByRole('link', { name: 'Get one email when it opens' }).count(), 0);
    return;
  }
  await dialog.getByText('npx pagemancer setup').waitFor();
  assert.equal(await dialog.getByRole('link', { name: 'Get one email when it opens' }).getAttribute('href'), 'https://pagemancer.com/?from=local-publish#hosted');
  // And a note on GitHub that says it worked. Also only looked at.
  const note = new URL(await dialog.getByRole('link', { name: 'Tell us it worked' }).getAttribute('href'));
  assert.equal(note.origin + note.pathname, 'https://github.com/crashlattice57/pagemancer/issues/new');
  assert.match(note.searchParams.get('title'), /^It worked: [\w. ]+ on (macOS|Windows|Linux)$/);
  assert.doesNotMatch(note.href, /jane|example\.com|My(%20|\+| )site|localhost/i);
  await picture(page, 'published');
}

/** The newest commit has to be one line of one file by the person, and nothing else in the file may have moved. */
function check(dir, file, before, now, commits) {
  assert.equal(Number(git(dir, 'rev-list', '--count', 'HEAD')), commits, 'commits in the folder:\n' + git(dir, 'log', '--stat', '--format=%h %an: %B'));
  const lines = git(dir, 'show', '--numstat', '--format=', 'HEAD').split('\n');
  assert.deepEqual(lines, [`1\t1\t${file}`], 'one line of one file');
  assert.equal(git(dir, 'log', '-1', '--format=%an <%ae>|%(trailers:key=Site-Admin,separator=%x2C)'), 'Jane Doe <jane@example.com>|Site-Admin: jane@example.com');
  assert.equal(madeWith(dir), MADE_WITH);
  assert.equal(readFileSync(join(dir, file), 'utf8'), before.replace(WAS, now), 'the rest of the file, line endings included');
  assert.equal(git(dir, 'status', '--porcelain', '--', file), '', 'nothing left to commit');
}

async function undo(page) {
  await page.getByRole('button', { name: 'History and undo' }).click();
  const latest = page.locator('article.item').first();
  await latest.getByRole('button', { name: 'See what changed' }).click();
  await latest.locator('.now').first().waitFor();
  await latest.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
}

const SITES = {
  /** A folder somebody made by hand: no Git history yet, and a space in its name. */
  'plain HTML, a new folder': { file: 'index.html', make: dir => plain(dir, text => text.replaceAll('\r\n', '\n')), commits: 0 },
  /** The same site with the line endings Windows editors write, already in Git. */
  'plain HTML with Windows line endings, in Git': { file: 'index.html', make: dir => (plain(dir, text => text.replace(/\r?\n/g, '\r\n')), save(dir)), commits: 1 },
  Astro: {
    file: 'src/pages/index.astro', source: true, commits: 1,
    // The sample's own script sets a variable the way only Unix shells read. Astro's starters have it like this.
    make: dir => project(dir, 'astro', { dev: 'astro dev', build: 'astro build' }),
  },
  /** The scripts and settings a new Next.js project has, the heading in a component, and the line endings a clone gets from Git for Windows. */
  'Next.js': {
    file: 'components/Hero.tsx', source: true, component: true, commits: 1,
    make: dir => project(dir, 'next-app', { dev: 'next dev', build: 'next build', start: 'next start' }, () => {
      rmSync(join(dir, 'next.config.mjs'));
      writeFileSync(join(dir, 'next.config.ts'), 'import type { NextConfig } from "next";\n\nconst nextConfig: NextConfig = {};\n\nexport default nextConfig;\n');
      const page = join(dir, 'app/page.tsx');
      const heading = `<h1>${WAS}</h1>`;
      const text = readFileSync(page, 'utf8');
      assert.ok(text.includes(heading));
      writeFileSync(page, ('import Hero from "../components/Hero";\n' + text.replace(heading, '<Hero />')).replaceAll('\n', '\r\n'));
      writeFileSync(join(dir, 'components/Hero.tsx'), `export default function Hero() {\n  return (\n    <header>\n      ${heading}\n    </header>\n  );\n}\n`.replaceAll('\n', '\r\n'));
    }),
  },
  'Vite with React': { file: 'src/Home.tsx', source: true, commits: 1, make: dir => project(dir, 'vite-react') },
};

function plain(dir, endings) {
  cpSync('fixtures/static-html/site', dir, { recursive: true, filter: from => !/[\\/](?:api|vercel\.json)$/.test(from) });
  for (const name of ['index.html', 'parks.html', 'visit.html']) writeFileSync(join(dir, name), endings(readFileSync(join(dir, name), 'utf8')));
}

/** A copy of a sample site with its packages, saved in Git. */
function project(dir, sample, scripts, edit) {
  cpSync(join('fixtures', sample), dir, { recursive: true, filter: from => !/[\\/](?:node_modules|dist|\.astro|\.next|next-env\.d\.ts)$/.test(from) });
  if (scripts) {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...pkg, scripts }, null, 2) + '\n');
  }
  edit?.();
  save(dir);
  npm(['ci', '--no-fund', '--no-audit'], dir);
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

    await change(page, dir, site, 'Parks of the west');
    // A folder without a history gets one commit with the site as it was, and then the publish.
    const commits = (site.commits || 1) + 1;
    check(dir, site.file, before, 'Parks of the west', commits);
    step('one heading changed and published: one commit, one line, the Site-Admin line, line endings as they were');

    await undo(page);
    await until(() => git(dir, 'rev-list', '--count', 'HEAD') === String(commits + 1), () => 'Undo did not add a commit');
    assert.equal(madeWith(dir), MADE_WITH, 'the Undo commit names Pagemancer too');
    assert.equal(readFileSync(join(dir, site.file), 'utf8'), before, 'after Undo the file is what it was, to the byte');
    step('Undo put the file back to the byte');
    await page.close();
    const ended = await stop();
    step('Ctrl+C stopped the editor' + (site.source ? ' and the site' : '') + `, and nothing they started is left (${ended})`);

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
    await change(page, dir, site, 'Three parks');
    check(dir, site.file, before, 'Three parks', commits + 2);
    step('a second publish, at phone width: one commit, one line');
    if (!site.commits) {
      await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click();
      await page.setViewportSize(DESKTOP);
      await page.goto(admin + '#/');
      await page.getByRole('link', { name: 'People', exact: true }).click();
      await page.getByRole('button', { name: 'Invite someone' }).click();
      await page.getByLabel('Name', { exact: true }).fill('Park editor');
      await page.getByLabel('Email', { exact: true }).fill('park-editor@example.org');
      await page.getByRole('button', { name: 'Create invitation link' }).click();
      const invite = await page.getByLabel('Sign-in link', { exact: true }).filter({visible:true}).and(page.locator('input')).inputValue();
      const guest = await browser.newPage({ viewport: PHONE });
      await guest.goto(invite);
      await guest.locator('input[autocomplete=name]').fill('Park editor');
      await guest.locator('input[type=password]').fill('a-temporary-password');
      await guest.getByRole('button', { name: 'Finish and open the admin' }).click();
      await signedIn(guest);
      assert.equal(await guest.locator('a[href="#/people"]').count(), 0);
      await change(guest, dir, site, 'Western national parks', false);
      assert.equal(git(dir, 'log', '-1', '--format=%ae'), 'park-editor@example.org');
      assert.equal(readFileSync(join(dir, site.file), 'utf8'), before.replace(WAS, 'Western national parks'));
      await undo(guest);
      assert.equal(readFileSync(join(dir, site.file), 'utf8'), before.replace(WAS, 'Three parks'));
      await guest.close();
      step('an invited editor in a fresh phone browser published and undid their own edit');
    }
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
