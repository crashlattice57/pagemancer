// Make the three files every GitHub release needs, in release/. Run it with `npm run pack:release`.
// It stops when macOS has not passed the full check for this version.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { npm, npxArchive } from './npx-archive.mjs';

const out = join(process.cwd(), 'release');
rmSync(out, { recursive: true, force: true });
try { execFileSync(process.execPath, [join('scripts', 'check-systems.mjs')], { stdio: 'inherit' }); } catch { process.exit(1); }
mkdirSync(out);
npm(['run', 'build']);
const [pkg] = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', out]));
// The versioned file is the one to install. pagemancer.com/get redirects to pagemancer-npx.tgz of the latest release.
copyFileSync(join(out, pkg.filename), join(out, 'pagemancer.tgz'));
npxArchive(join(out, pkg.filename), join(out, 'pagemancer-npx.tgz'));
console.log(`release/${pkg.filename}\nrelease/pagemancer.tgz\nrelease/pagemancer-npx.tgz`);
