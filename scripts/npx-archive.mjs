// The archive that `npx https://pagemancer.com/get` downloads: the same package under a name that holds its version.
//
// npx keeps what it downloaded from an address and uses it again for as long as the package there has the same name.
// It never compares versions for an address. With the version in the name, a new release is a package npx does not have yet.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/** Runs the npm that started this script. */
export const npm = (args, cwd = process.cwd()) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' });

export const npxName = version => 'pagemancer-' + version.replaceAll('.', '-');

/** Writes `out` from the packed release `archive`. `change` may adjust the unpacked files first. */
export function npxArchive(archive, out, change = () => {}) {
  const scratch = mkdtempSync(join(tmpdir(), 'pagemancer-npx-'));
  try {
    writeFileSync(join(scratch, 'package.json'), '{"private":true}');
    npm(['install', '--offline', '--ignore-scripts', '--no-fund', '--no-audit', resolve(archive)], scratch);
    const folder = join(scratch, 'node_modules/pagemancer');
    const file = join(folder, 'package.json');
    const pkg = JSON.parse(readFileSync(file, 'utf8'));
    pkg.name = npxName(pkg.version);
    // One command with a name of its own, so it never runs the copy an older release left beside it.
    pkg.bin = { [pkg.name]: pkg.bin.pagemancer };
    change(pkg, folder);
    writeFileSync(file, JSON.stringify(pkg, null, 2) + '\n');
    const [made] = JSON.parse(npm(['pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', scratch], folder));
    renameSync(join(scratch, made.filename), out);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
