/**
 * For a Next.js site (App Router):
 *
 *   // app/pagemancer/[[...path]]/route.ts
 *   import { next } from 'pagemancer/next';
 *   import config from '../../../site-admin.config.json';
 *   export const { GET, POST, PATCH, DELETE, OPTIONS } = next(config);
 *   export const dynamic = 'force-dynamic';
 *
 * With GitHub storage it runs anywhere Next runs. With local storage it works on a server
 * that has the repository on disk (your own machine or a VPS).
 */
import type { SiteAdmin, SiteModules } from '../core.ts';
import { fromConfig, problemPage, type EnvVars } from './serverless.ts';

type Handler = (req: Request) => Promise<Response>;

export function next(config: Record<string, unknown>, vars: EnvVars = process.env, modules: SiteModules = {}): Record<'GET' | 'POST' | 'PATCH' | 'DELETE' | 'OPTIONS', Handler> {
  let app: Promise<SiteAdmin> | null = null;
  const load = async (): Promise<SiteAdmin> => {
    const storage = (config.storage || {}) as { type?: string };
    if (storage.type === 'github' || (modules.storage && modules.state)) return fromConfig(config, vars, modules);
    const node = await import('./node.ts');
    return node.loadSite(process.cwd(), config, vars as NodeJS.ProcessEnv, modules).app;
  };
  const handler: Handler = async (req) => {
    try {
      app = app || load();
      return (await app).fetch(req);
    } catch (e) {
      app = null;
      return problemPage((e as Error).message);
    }
  };
  return { GET: handler, POST: handler, PATCH: handler, DELETE: handler, OPTIONS: handler };
}

export default next;
