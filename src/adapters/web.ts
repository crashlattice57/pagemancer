/**
 * For any host that runs functions built on the web standard Request and Response
 * (Netlify Functions, Cloudflare with Node compatibility, Deno, Bun, Hono and the like):
 *
 *   // netlify/functions/site-admin.mjs
 *   import { web } from 'pagemancer/web';
 *   import settings from '../../site-admin.config.json' with { type: 'json' };
 *   export default web(settings);
 *   export const config = { path: ['/pagemancer', '/pagemancer/*'] };
 *
 * Pages are saved to GitHub, so the host needs no disk.
 */
import type { SiteAdmin, SiteModules } from '../core.ts';
import { fromConfig, problemPage, type EnvVars } from './serverless.ts';

export function web(config: Record<string, unknown>, vars?: EnvVars, modules?: SiteModules): (req: Request) => Promise<Response> {
  let app: SiteAdmin | null = null;
  return async (req) => {
    try {
      app = app || fromConfig(config, vars || (globalThis as { process?: { env: EnvVars } }).process?.env || {}, modules);
    } catch (e) {
      return problemPage((e as Error).message);
    }
    return app.fetch(req);
  };
}

export default web;
