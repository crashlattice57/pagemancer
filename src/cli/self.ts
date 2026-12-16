/** The command that runs this tool again, the way it was started. */
import { sep } from 'node:path';

export const DOWNLOAD = 'https://pagemancer.com/get';

export function self(file = process.argv[1] || ''): string {
  // Run straight from the download, the plain name would ask a registry for it instead of using this copy.
  if (file.includes(sep + '_npx' + sep)) return 'npx ' + DOWNLOAD;
  if (file.includes(sep + 'node_modules' + sep)) return 'npx pagemancer';
  return 'pagemancer';
}
