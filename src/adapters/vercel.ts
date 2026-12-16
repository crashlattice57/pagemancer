/**
 * One file for a Vercel project (also works on any host that runs Node functions with (req, res)):
 *
 *   // api/site-admin.mjs
 *   import { vercel } from 'pagemancer/vercel';
 *   import config from '../site-admin.config.json' with { type: 'json' };
 *   export default vercel(config);
 *
 * and in vercel.json:
 *   { "rewrites": [{ "source": "/pagemancer/:path*", "destination": "/api/site-admin?__path=:path*" },
 *                  { "source": "/pagemancer", "destination": "/api/site-admin" }] }
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { SiteAdmin, SiteModules } from '../core.ts';
import { sendResponse, toRequest } from './http.ts';
import { fromConfig, problemPage, type EnvVars } from './serverless.ts';

export function vercel(config: Record<string, unknown>, vars: EnvVars = process.env, modules: SiteModules = {}) {
  let app: SiteAdmin | null = null;
  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      app = app || fromConfig(config, vars, modules);
    } catch (e) {
      await sendResponse(res, problemPage((e as Error).message));
      return;
    }
    const base = app.config.basePath;
    // After a rewrite the function may see its own address. Put the visitor's address back.
    const u = new URL(req.url || '/', 'http://x');
    if (u.pathname !== base && !u.pathname.startsWith(base + '/')) {
      const rest = u.searchParams.get('__path') || '';
      u.searchParams.delete('__path');
      u.pathname = `${base}/${rest}`.replace(/\/+$/, rest ? '' : '/');
      req.url = u.pathname + u.search;
    } else if (u.searchParams.has('__path')) {
      u.searchParams.delete('__path');
      req.url = u.pathname + u.search;
    }
    await sendResponse(res, await app.fetch(await toRequest(req)));
  };
}

/** The same handler under a plain name, for a site that runs its own Node server. */
export const node = vercel;

export default vercel;
