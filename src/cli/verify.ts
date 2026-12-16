import { DEFAULT_ADMIN_PATH } from './setup.ts';
import { siteOrigin } from './compatibility.ts';

export interface DeploymentCheck {
  address: string;
  version: string;
  siteName: string;
}

/** Check the deployed editor without using credentials or submitting any form. */
export async function verifyDeployment(origin: string, base = DEFAULT_ADMIN_PATH, fetcher: typeof fetch = fetch): Promise<DeploymentCheck> {
  const site = siteOrigin(origin);
  if (!/^\/[\w-]+(?:\/[\w-]+)*$/.test(base)) throw new Error('Use the admin path, such as /pagemancer.');
  const address = site + base;
  const signal = AbortSignal.timeout(20_000);
  async function get(path: string, type: RegExp, status = 200) {
    let target = site + path;
    for (let attempt = 0; attempt < 3; attempt++) {
      let response: Response;
      try {
        response = await fetcher(target, { redirect: 'manual', credentials: 'omit', cache: 'no-store', signal });
      } catch {
        throw new Error(`Could not reach ${path} on ${site}.`);
      }
      if (response.status >= 300 && response.status < 400 && response.headers.has('location')) {
        await response.body?.cancel();
        const to = new URL(response.headers.get('location')!, target);
        if (to.origin !== site || to.username || to.password || to.hash || to.search !== new URL(target).search ||
            to.pathname.replace(/\/$/, '') !== new URL(target).pathname.replace(/\/$/, '')) {
          throw new Error(`${path} redirects elsewhere. Check the routing and use the final site address.`);
        }
        target = to.href;
        continue;
      }
      if (response.status !== status || !type.test(response.headers.get('content-type') || '')) {
        await response.body?.cancel();
        if (status === 401) throw new Error('Private site data must require sign-in. Check the admin API.');
        throw new Error(`${path} returned HTTP ${response.status} or the wrong content type. Check that the admin is deployed on ${site}.`);
      }
      return response;
    }
    throw new Error(`Too many redirects at ${path}.`);
  }

  const html = await (await get(base, /^text\/html\b/i)).text();
  const match = html.match(/window\.__SA__=(\{[^<]*?\});<\/script>/);
  if (!match || !html.includes('id="app"')) throw new Error(`${address} did not serve the Pagemancer sign-in page.`);
  let shell: { base?: string; api?: string; v?: string } | null;
  try { shell = JSON.parse(match[1]); }
  catch { throw new Error('The sign-in page has invalid settings. Check the installed build.'); }
  if (shell?.base !== base || shell.api !== base + '/api') {
    throw new Error('Verify the configured admin path and API host. This check requires an API on the same origin.');
  }
  const api = /^application\/json\b/i;
  const response = await get(base + '/api/boot', api);
  const boot = await response.json().catch(() => null);
  if (boot?.user !== null || !boot.siteName || !boot.version || boot.version !== shell.v) {
    throw new Error('The public sign-in screen and the admin server disagree. Check the release and caches.');
  }
  if (boot.needsSetup !== false) throw new Error('Finish setting up the first owner before sharing the sign-in address.');
  const version = encodeURIComponent(boot.version);
  const assets = [
    ['app.js', /^(application|text)\/(java|ecma)script\b/i],
    ['app.css', /^text\/css\b/i],
  ] as const;
  for (const [file, mime] of assets) {
    const path = base + '/assets/' + file + '?v=' + version;
    if (!html.includes(path)) throw new Error('The sign-in page is missing ' + file + '.');
    const text = await (await get(path, mime)).text();
    if (!text.trim() || /^\s*</.test(text)) throw new Error('The browser could not load ' + file + '.');
  }
  const locked = await get(base + '/api/site', api, 401);
  await locked.body?.cancel();
  return { address, version: boot.version, siteName: boot.siteName };
}
