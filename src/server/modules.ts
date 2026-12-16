import type { EditableComponent } from '../engine/components.ts';
import { mergeRoutes } from '../engine/discovery.ts';
import type { Route } from '../engine/routes.ts';
import type { SourceReader } from './app.ts';
import type { AuthProvider } from './auth.ts';
import type { StateStore, Storage } from './types.ts';

/** A framework owns how wording is located and written back to source. */
export type FrameworkAdapter = (storage: Storage, dirs?: string[]) => SourceReader;

/** Additional page addresses from a router, build manifest or a site's own data. */
export type RouteProvider = (known: readonly Readonly<Route>[]) => readonly Route[] | Promise<readonly Route[]>;

/** Supplied by trusted server code, separately for each site. Never loaded from a JSON settings file. */
export interface SiteModules {
  storage?: Storage;
  state?: StateStore;
  auth?: AuthProvider;
  framework?: FrameworkAdapter;
  routes?: readonly RouteProvider[];
  components?: readonly EditableComponent[];
}

export type Stores = Required<Pick<SiteModules, 'storage' | 'state'>>;

/** Keep file bindings when a second provider discovers the same page. */
export async function discoverRoutes(source: SourceReader, providers: readonly RouteProvider[] = [], adminPath = '/pagemancer'): Promise<Route[]> {
  const known = await source.routes();
  if (!providers.length) return known;
  const base = new URL('https://site.invalid');
  let routes = known;
  for (const provider of providers) {
    const found = await provider(routes);
    routes = mergeRoutes([...routes, ...found.filter(page => page.url.startsWith('/'))], base, adminPath);
  }
  return routes;
}
