import { createHmac } from 'node:crypto';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { SiteAdmin, SiteModules } from '../core.ts';
import { sha256 } from '../server/auth.ts';
import { loadSite } from './node.ts';
import { fromConfig, type EnvVars, type Stores } from './serverless.ts';

export interface HubSite {
  origins: string[];
  config: Record<string, unknown>;
  stores?: Stores;
  modules?: SiteModules;
}

function buildSite({ origins, config, stores, modules }: HubSite, vars: EnvVars): SiteAdmin {
  const allowedOrigins = [...origins, ...(Array.isArray(config.allowedOrigins) ? config.allowedOrigins : [])];
  const exclude = [...(Array.isArray(config.exclude) ? config.exclude : []), ...['pagemancer', 'site-admin'].flatMap(path => [path + '/**', 'public/' + path + '/**', 'static/' + path + '/**'])];
  const raw = { ...config, allowedOrigins, exclude };
  const storage = config.storage as { type?: string; dir?: string; repo?: string } | undefined;
  const setupCode = vars[String(config.setupCodeEnv || 'SITE_ADMIN_SETUP_CODE')];
  if (!stores && storage?.type === 'local') {
    if (!storage.dir || !isAbsolute(storage.dir)) throw new Error('Give the full path to the site folder in storage.dir.');
    const dataDir = join(vars.SITE_ADMIN_DATA_DIR || join(homedir(), '.site-admin'), 'hub', sha256(resolve(storage.dir)));
    return loadSite(storage.dir, { ...raw, state: { type: 'file', dir: dataDir } }, { SITE_ADMIN_SETUP_CODE: setupCode }, modules).app;
  }
  const secret = vars.SITE_ADMIN_SECRET;
  return fromConfig(raw, {
    SITE_ADMIN_SECRET: secret && createHmac('sha256', secret).update(storage?.repo || origins[0]).digest('hex'),
    SITE_ADMIN_SETUP_CODE: setupCode,
    SITE_ADMIN_GITHUB_TOKEN: vars[String(config.tokenEnv || 'SITE_ADMIN_GITHUB_TOKEN')],
  }, { ...stores, ...modules });
}

export function createHub(sites: HubSite[], vars: EnvVars = process.env) {
  const routes = new Map<string, () => SiteAdmin>();
  const locations = new Set<string>();
  for (const site of sites) {
    const storage = site.config.storage as { type?: string; dir?: string; repo?: string; branch?: string } | undefined;
    const state = site.config.state as { branch?: string } | undefined;
    if (storage?.type === 'github' && (state?.branch || 'site-admin-state') === (storage.branch || 'main')) {
      throw new Error('Keep sign-ins on a separate branch from the published site.');
    }
    const location = storage?.type === 'local' && storage.dir ? resolve(storage.dir) : storage?.repo?.toLowerCase();
    if (location && locations.has(location)) throw new Error('Give each site its own repository or folder. List addresses for the same site together.');
    if (location) locations.add(location);
    if (!Array.isArray(site.origins) || !site.origins.length) throw new Error('Add the site address to origins.');
    let app: SiteAdmin | undefined;
    const get = () => (app ??= buildSite(site, vars));
    for (const origin of site.origins) {
      if (!/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) throw new Error('Use the full site address without a path or trailing slash.');
      if (routes.has(origin)) throw new Error('Each site address can appear only once.');
      routes.set(origin, get);
    }
  }
  return {
    async fetch(req: Request): Promise<Response> {
      const origin = req.headers.get('origin') ?? (req.method === 'GET' ? new URL(req.url).searchParams.get('site') : null);
      const get = origin && routes.get(origin);
      if (!get) return Response.json({ error: 'This address is not connected to the admin.' }, { status: 404, headers: { 'cache-control': 'no-store' } });
      try {
        return await get().fetch(req);
      } catch {
        return Response.json({ error: "This site isn't set up on the editor's server yet. Ask your developer to check its settings." }, { status: 500, headers: { 'access-control-allow-origin': origin, vary: 'Origin' } });
      }
    },
  };
}
