/** The command that runs this tool again, the way it was started. */
import { sep } from 'node:path';

export function self(file = process.argv[1] || ''): string {
  // Also when it was started with `npx https://pagemancer.com/get`: npm 12 refuses web addresses, and npm has the same release.
  if (file.includes(sep + 'node_modules' + sep)) return 'npx pagemancer';
  return 'pagemancer';
}
