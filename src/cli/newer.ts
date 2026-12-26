/** Says when a newer release is out. Only `pagemancer version` asks, and only in a terminal. */
import { sep } from 'node:path';

const RELEASES = 'https://github.com/crashlattice57/pagemancer/releases';

/** True when release `a` came after release `b`. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** One line with the command that gets the newest release, or nothing when this is the newest or GitHub does not answer. */
export async function newerRelease(version: string, file = process.argv[1] || '', ask: typeof fetch = fetch): Promise<string> {
  try {
    // The address of the latest release redirects to its tag. Nothing about this copy or the site is sent.
    const res = await ask(RELEASES + '/latest', { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(2000) });
    const latest = /\/tag\/v(\d+\.\d+\.\d+)$/.exec(res.headers.get('location') || '')?.[1];
    if (!latest || !isNewer(latest, version)) return '';
    // Every release goes to npm as well (scripts/publish-npm.mjs). npm 12 refuses to install from a web address.
    const get = file.includes(sep + '_npx' + sep) ? 'npx pagemancer@latest' : 'npm install pagemancer@latest';
    return `Version ${latest} is out. Get it with: ${get}`;
  } catch {
    return '';
  }
}
