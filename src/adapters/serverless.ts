/**
 * Builds the admin for places with no disk to write to (Vercel, Netlify and similar functions).
 * Pages are saved to GitHub and sign-ins are kept on a separate branch of the same repository.
 */
import type { SiteAdmin } from '../server/app.ts';
import { createAdmin, type SiteModules } from '../core.ts';
import { normalizeConfig } from '../server/config.ts';
import { createBranchState } from '../server/state/branch.ts';
import { createGitHubStorage } from '../server/storage/github.ts';
export type { Stores } from '../server/modules.ts';

export type EnvVars = Record<string, string | undefined>;

export function fromConfig(raw: Record<string, unknown>, vars: EnvVars = process.env, modules: SiteModules = {}): SiteAdmin {
  const config = normalizeConfig(raw);
  const missing = ['SITE_ADMIN_SECRET', 'SITE_ADMIN_SETUP_CODE'];
  if (!modules.storage || !modules.state) missing.push('SITE_ADMIN_GITHUB_TOKEN');
  const absent = missing.filter(k => !vars[k]?.trim());
  if (absent.length) throw new Error(`Add these settings to the hosting account: ${absent.join(', ')}.`);
  const { storage: g, state } = config;
  let storage = modules.storage;
  let accounts = modules.state;
  if (!storage || !accounts) {
    if (g.type !== 'github') throw new Error('For a hosted function, choose GitHub storage or supply both stores.');
    const github = { repo: g.repo, token: vars.SITE_ADMIN_GITHUB_TOKEN!, apiUrl: g.apiUrl };
    storage ??= createGitHubStorage({ ...github, branch: g.branch, root: raw.kind === 'source' || modules.framework ? '' : config.root, publishedWith: config.git.publishedWith });
    accounts ??= createBranchState({ ...github, branch: (state.type === 'branch' && state.branch) || 'site-admin-state' });
  }
  return createAdmin(raw, { secret: vars.SITE_ADMIN_SECRET!, setupCode: vars.SITE_ADMIN_SETUP_CODE! },
    { ...modules, storage, state: accounts });
}

/** Problems with the setup are shown as a plain page instead of a crash. */
export function problemPage(message: string): Response {
  const safe = message.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]!);
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Site admin</title><body style="font:16px/1.5 system-ui;max-width:520px;margin:15vh auto;padding:0 20px;color:#222"><h1 style="font-size:20px">The admin is not set up yet</h1><p>${safe}</p></body>`,
    { status: 500, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  );
}
