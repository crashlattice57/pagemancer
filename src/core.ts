/** Host-independent Fetch entry. Storage, account data and framework support are per site. */
import { createSiteAdmin, type AppDeps, type SiteAdmin } from './server/app.ts';
import { ASSETS, VERSION } from './server/assets.gen.ts';
import { normalizeConfig } from './server/config.ts';
import type { SiteModules, Stores } from './server/modules.ts';
import { createSourceReader } from './server/source.ts';
import type { Env } from './server/types.ts';

export { createSiteAdmin, type AppDeps, type SiteAdmin, type SourceReader } from './server/app.ts';
export { componentValues, type ComponentField, type EditableComponent } from './engine/components.ts';
export { normalizeConfig } from './server/config.ts';
export type { AuthProvider, PublicUser } from './server/auth.ts';
export type { FrameworkAdapter, RouteProvider, SiteModules, Stores } from './server/modules.ts';
export type { SiteConfig, CollectionConfig, Storage, StateStore, Change, CommitInfo, CommitResult, FileEntry, Author, User, Role, Env } from './server/types.ts';
export type { Route } from './engine/routes.ts';

export function createAdmin(
  settings: Record<string, unknown>,
  credentials: Pick<Env, 'secret' | 'setupCode'>,
  modules: SiteModules & Stores,
): SiteAdmin {
  if (!credentials.secret?.trim() || !credentials.setupCode?.trim()) throw new Error('Set a session secret and a setup code.');
  // Whoever guesses the secret can sign in as anyone.
  if (credentials.secret.trim().length < 16) throw new Error('SITE_ADMIN_SECRET is too short. Use at least 32 random characters.');
  // The setup code makes the owner account. The ones made here are longer than this, so a short one was chosen by a person.
  if (credentials.setupCode.trim().length < 12) throw new Error('The setup code is too short. Set SITE_ADMIN_SETUP_CODE to at least 12 characters that are hard to guess.');
  if (modules.routes?.length && !modules.framework && settings.kind !== 'source') {
    throw new Error('Route providers need a site built from source. Set kind to "source".');
  }
  const framework = modules.framework ?? (settings.kind === 'source' ? createSourceReader : undefined);
  const dirs = Array.isArray(settings.sourceDirs) ? settings.sourceDirs as string[] : undefined;
  return createSiteAdmin({
    config: normalizeConfig(settings),
    storage: modules.storage,
    state: modules.state,
    auth: modules.auth,
    env: { secret: credentials.secret, setupCode: credentials.setupCode, githubToken: '' },
    assets: ASSETS,
    version: VERSION,
    source: framework?.(modules.storage, dirs),
    routes: modules.routes,
    components: modules.components,
    // Set by the start command only. The settings file is not allowed to say it.
    local: settings.local === true,
    fresh: settings.local === true && settings.fresh === true,
    about: settings.local === true && settings.fresh === true ? settings.about as AppDeps['about'] : undefined,
    reset: settings.local === true ? settings.reset as AppDeps['reset'] : undefined,
    allowedOrigins: Array.isArray(settings.allowedOrigins) ? settings.allowedOrigins as string[] : [],
  });
}
