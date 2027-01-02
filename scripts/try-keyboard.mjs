// The editor in ordinary Safari on an iPhone simulator, typed in on the keyboard on its screen.
//
//   npm run build && npm run try:keyboard
//
// It needs a Mac with Xcode, XcodeGen and a running iPhone simulator (PAGEMANCER_SIMULATOR names it). Safari's own driver, which
// `npm run try:safari` uses, shows no keyboard. PAGEMANCER_SHOTS names a folder for the pictures.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { npm } from './npx-archive.mjs';

const WAS = 'Geysers, granite and sandstone';
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'pagemancer-keyboard-')));
const running = [];
const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Jane Doe', '-c', 'user.email=jane@example.com', ...args], { cwd: dir, encoding: 'utf8' }).trim();
const commit = dir => { git(dir, 'init', '-q', '-b', 'main'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'The site as it is today'); };

/** Start the editor on a folder, and give the link that makes the first account. */
async function start(dir, port) {
  // With no name in Git the form asks for one, so every kind of field is typed in.
  const env = { ...process.env, SITE_ADMIN_DATA_DIR: join(scratch, 'data-' + port), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const child = spawn(process.execPath, [resolve('dist/cli.mjs'), 'start', dir, '--port', String(port), '--no-open'], { cwd: dir, env, detached: true });
  running.push(child);
  let said = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', text => { said += text; });
  for (const end = Date.now() + 120_000; Date.now() < end; await new Promise(done => setTimeout(done, 250))) {
    const link = /http:\S+#\/setup\/\S+/.exec(said)?.[0];
    if (link) return link;
  }
  throw new Error('The editor never started\n' + said);
}

/** One commit, one line, and taking the typed words out again gives the page as it was. */
function published(dir, file, before, undo) {
  assert.deepEqual(git(dir, 'show', '--numstat', '--format=', 'HEAD').split('\n'), [`1\t1\t${file}`], 'one line of one file');
  const now = readFileSync(join(dir, file), 'utf8');
  const line = now.split('\n').find((text, i) => text !== before.split('\n')[i]);
  assert.match(line, /zion/i);
  assert.equal(now.replace(line, undo(line)), before, 'nothing but the typed words changed');
  console.log(`  ${file}: ${line.trim()}`);
}

let failed;
try {
  const react = join(scratch, 'react');
  cpSync('fixtures/vite-react', react, { recursive: true, filter: from => !/[\\/](?:node_modules|dist)$/.test(from) });
  for (const name of ['package.json', 'vite.config.ts']) writeFileSync(join(react, name), readFileSync(join(react, name), 'utf8').replaceAll('4721', '4783'));
  commit(react);
  npm(['ci', '--no-fund', '--no-audit'], react);
  const html = join(scratch, 'html');
  cpSync('fixtures/static-html/site', html, { recursive: true, filter: from => !/[\\/](?:api|vercel\.json)$/.test(from) });
  commit(html);
  const was = { react: readFileSync(join(react, 'src/Home.tsx'), 'utf8'), html: readFileSync(join(html, 'index.html'), 'utf8') };
  assert.ok(was.react.includes(WAS) && was.html.includes(WAS));
  const links = { react: await start(react, 4781), html: await start(html, 4782) };

  const kit = join(scratch, 'kit');
  cpSync('scripts/iphone', kit, { recursive: true });
  execFileSync('xcodegen', ['generate', '--quiet'], { cwd: kit, stdio: 'inherit' });
  // Safari takes its time the first time it opens.
  const phone = process.env.PAGEMANCER_SIMULATOR;
  spawnSync('xcrun', ['simctl', 'launch', phone, 'com.apple.mobilesafari'], { timeout: 180_000 });
  await new Promise(done => setTimeout(done, 30_000));
  const results = join(scratch, 'results.xcresult');
  const ran = spawnSync('xcodebuild', ['test', '-project', 'Keyboard.xcodeproj', '-scheme', 'Keyboard', '-destination', `platform=iOS Simulator,id=${phone}`, '-resultBundlePath', results, '-parallel-testing-enabled', 'NO'], {
    cwd: kit, encoding: 'utf8', maxBuffer: 1 << 28, env: { ...process.env, TEST_RUNNER_REACT_LINK: links.react, TEST_RUNNER_HTML_LINK: links.html },
  });
  // The one-time links are left out of what is shown.
  const said = (ran.stdout + ran.stderr).replace(/#\/setup\/[^\s"']+/g, '#/setup');
  console.log(said.split('\n').filter(line => /^PAGEMANCER |error:|Test Case .*(passed|failed)|\*\* TEST/.test(line)).join('\n'));
  const tree = said.indexOf('PAGEMANCER-TREE');
  if (tree >= 0) console.log(said.slice(tree, tree + 30_000));
  if (process.env.PAGEMANCER_SHOTS) spawnSync('xcrun', ['xcresulttool', 'export', 'attachments', '--path', results, '--output-path', process.env.PAGEMANCER_SHOTS], { stdio: 'inherit' });
  if (ran.status !== 0) { if (!/Test Case/.test(said)) console.log(said.slice(-6000)); throw new Error('The run on the iPhone failed'); }
  published(react, 'src/Home.tsx', was.react, line => line.replace(/zion park/i, WAS));
  // The finger may have put the cursor inside a word, so the spaces around the word are its own.
  published(html, 'index.html', was.html, line => line.replace(/ ?(?:&nbsp;|\u00a0)?zion(?:&nbsp;|\u00a0)? ?/i, ''));
  console.log("\nThe editor works with the iPhone's own keyboard.");
} catch (error) {
  failed = error;
  console.error(error);
} finally {
  for (const child of running) try { process.kill(-child.pid, 'SIGTERM'); } catch { /* it has ended */ }
  await new Promise(done => setTimeout(done, 1000));
  rmSync(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
}
process.exit(failed ? 1 : 0);
