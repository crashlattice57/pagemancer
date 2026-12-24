/** The command that runs this tool again, the way it was started. */
import { sep } from 'node:path';

export const DOWNLOAD = 'https://pagemancer.com/get';

export function self(file = process.argv[1] || ''): string {
  // The download from pagemancer.com has its version in the name (scripts/npx-archive.mjs). The copy from npm has the plain one.
  if (file.includes(sep + '_npx' + sep)) return /[\\/]pagemancer-\d/.test(file) ? 'npx ' + DOWNLOAD : 'npx pagemancer';
  if (file.includes(sep + 'node_modules' + sep)) return 'npx pagemancer';
  return 'pagemancer';
}
