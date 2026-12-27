// Put the newest GitHub release on npm, then wait until npm shows it. The last step of every release.
//
//   npm run npm:publish   uploads pagemancer-<version>.tgz from the newest GitHub release. Needs PAGEMANCER_NPM_TOKEN.
//   npm run npm:check     only compares. Needs nothing.
//
// Both exit with 1 and say what is wrong when npm is not on the same version with the same file.
// Both also stop when macOS has not passed the full check for that release, see check-systems.mjs.
// npm gets the very file GitHub serves, so nothing is built here.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { setDefaultResultOrder } from 'node:dns';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { checkSystems } from './check-systems.mjs';

const TOKEN = 'PAGEMANCER_NPM_TOKEN';
const RELEASES = 'https://github.com/crashlattice57/pagemancer/releases';
const REGISTRY = 'https://registry.npmjs.org/';
const WAIT_MINUTES = 20; // npm checks an upload before it shows it. The first one took 6 minutes.

// The token only works from one IPv4 address, and npm answers on IPv6 too.
setDefaultResultOrder('ipv4first');

const isNewer = (a, b) => {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
};

async function get(url, options) {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000), ...options });
  if (res.status >= 400) throw new Error(`${url} answered ${res.status}`);
  return res;
}

async function onNpm() {
  const pkg = await (await get(REGISTRY + 'pagemancer', { headers: { 'cache-control': 'no-cache' } })).json();
  return { latest: pkg['dist-tags'].latest, integrity: version => pkg.versions[version]?.dist.integrity };
}

async function newestVersion() {
  const res = await get(RELEASES + '/latest', { method: 'HEAD', redirect: 'manual' });
  const version = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') || '')?.[1];
  if (!version) throw new Error('GitHub did not name its newest release');
  return version;
}

async function newestRelease() {
  // For a moment after a release GitHub still names the one before it. This folder knows which one it should be.
  const here = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  let version = await newestVersion();
  for (let i = 0; i < 12 && isNewer(here, version); i++) {
    await wait(10_000);
    version = await newestVersion();
  }
  if (isNewer(here, version)) throw new Error(`this folder is on ${here}, but the newest release on GitHub is ${version}. Make the GitHub release first`);
  const file = Buffer.from(await (await get(`${RELEASES}/download/v${version}/pagemancer-${version}.tgz`)).arrayBuffer());
  return { version, file, integrity: 'sha512-' + createHash('sha512').update(file).digest('base64') };
}

function upload({ version, file }) {
  const scratch = mkdtempSync(join(tmpdir(), 'pagemancer-npm-'));
  try {
    const archive = join(scratch, `pagemancer-${version}.tgz`);
    writeFileSync(archive, file);
    const inside = JSON.parse(execFileSync('tar', ['-xzOf', archive, 'package/package.json'], { encoding: 'utf8' }));
    if (inside.name !== 'pagemancer' || inside.version !== version) throw new Error(`the file on GitHub holds ${inside.name} ${inside.version}`);
    // npm fills in the token itself. The file only names the variable.
    const settings = join(scratch, 'npmrc');
    writeFileSync(settings, `//registry.npmjs.org/:_authToken=\${${TOKEN}}\n`);
    // Under `npm run -s` npm would hide its own reason for a refusal, so the level is set here.
    const args = ['publish', archive, '--ignore-scripts', '--access', 'public', '--tag', 'latest', '--registry', REGISTRY, '--loglevel', 'notice', '--userconfig', settings];
    const env = { ...process.env, NODE_OPTIONS: '--dns-result-order=ipv4first' };
    if (spawnSync('npm', args, { cwd: scratch, stdio: 'inherit', env }).status !== 0) {
      throw new Error(`npm did not take ${version}. Its reason is above. GitHub has the release and npm does not`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function run(checkOnly, release) {
  let npm = await onNpm();
  if (!npm.integrity(release.version) && !checkOnly) {
    if (!process.env[TOKEN]) throw new Error(`${TOKEN} is not set`);
    if (!isNewer(release.version, npm.latest)) throw new Error(`npm is already on ${npm.latest}, which is newer than ${release.version} on GitHub`);
    upload(release);
    console.log(`npm took ${release.version}. Waiting until it shows. Don't publish it again.`);
    for (const end = Date.now() + WAIT_MINUTES * 60_000; npm.latest !== release.version && Date.now() < end;) {
      await wait(15_000);
      npm = await onNpm().catch(() => npm);
    }
    if (npm.latest !== release.version) throw new Error(`npm took ${release.version} but still shows ${npm.latest} after ${WAIT_MINUTES} minutes. Run npm run npm:check later, and don't publish it again`);
  }
  if (npm.latest !== release.version) throw new Error(`GitHub has ${release.version} and npm has ${npm.latest}`);
  if (npm.integrity(release.version) !== release.integrity) throw new Error(`${release.version} on npm is not the same file as on GitHub`);
  console.log(`npm and GitHub both have ${release.version}, the same file.`);
}

let problem = 'NPM IS NOT IN STEP';
try {
  const release = await newestRelease();
  problem = 'MACOS IS NOT CHECKED';
  await checkSystems(release.version, `v${release.version}`);
  problem = 'NPM IS NOT IN STEP';
  await run(process.argv.includes('--check'), release);
} catch (error) {
  console.error(`${problem}: ${error.message}.`);
  process.exit(1);
}
