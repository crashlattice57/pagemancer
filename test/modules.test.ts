import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin, normalizeConfig, type SiteModules, type Stores } from '../src/core.ts';
import { Auth } from '../src/server/auth.ts';
import { createFileState } from '../src/server/state/file.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';
import { createSourceReader } from '../src/server/source.ts';
import { routesFromManifest } from '../src/engine/manifests.ts';
import { next } from '../src/adapters/next.ts';
import { web } from '../src/adapters/web.ts';
import { fromConfig } from '../src/adapters/serverless.ts';

const base = 'https://parks.test/site-admin/api/';
const credentials = { secret: randomUUID(), setupCode: randomUUID() };
const env = { SITE_ADMIN_SECRET: credentials.secret, SITE_ADMIN_SETUP_CODE: credentials.setupCode };
const request = (url: string, session = '') => new Request(base + url, { headers: { cookie: session } });

test('a replacement framework, storage and authentication provider run on each Fetch host', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'pm-modules-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = createFileState(dir);
  const storage = { ...createLocalStorage({ dir }), kind: 'Archive' };
  const auth = new Auth(state, credentials.secret);
  const password = randomUUID();
  const owner = await auth.createOwner('owner@parks.test', 'Owner', password);
  let opened = 0;
  const modules: SiteModules & Stores = {
    storage, state,
    auth: Object.assign(auth, {
      maxAge: 60,
      sessionFor() { return 'parks'; },
      async verify(session?: string) { return session === 'parks' ? owner : null; },
    }),
    framework(files, dirs) {
      opened++;
      assert.equal(files, storage);
      assert.deepEqual(dirs, ['content']);
      return {
        ...createSourceReader(files, dirs),
        async routes() { return [{ url: '/visit', file: 'content/visit.md' }]; },
        async index() { return { head: 'previous', entries: ['text'], impact: {} }; },
      };
    },
    routes: [
      () => routesFromManifest({ routes: { '/parks/yosemite': {}, '/visit/': {} } }),
      known => {
        assert.equal(known.length, 2);
        return ['/api/private', '//elsewhere.test', '/site-admin', 'https://elsewhere.test/link', '/parks/zion'].map(url => ({ url, file: '' }));
      },
    ],
  };
  const config = { siteName: 'Three Parks', sourceDirs: ['content'], sitemap: '/map.xml' };
  const login = await createAdmin(config, credentials, modules).fetch(new Request(base + 'login', {
    method: 'POST', headers: { 'x-site-admin': '1' },
    body: JSON.stringify({ email: owner.email, password }),
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie')!;
  assert.match(cookie, /Max-Age=60/);
  const session = cookie.split(';')[0];
  for (const fetch of [
    createAdmin(config, credentials, modules).fetch,
    fromConfig(config, env, modules).fetch,
    web(config, env, modules),
    next(config, env, modules).GET,
  ]) {
    const boot = await (await fetch(request('boot', session))).json();
    assert.equal(boot.user.id, owner.id);
    assert.equal(boot.storage, 'Archive');
    assert.equal(boot.sitemap, '/map.xml');
    assert.equal(boot.mode, 'source');
    assert.equal((await fetch(request('source/routes'))).status, 401);
    const { routes } = await (await fetch(request('source/routes', session))).json();
    assert.deepEqual(routes.map((r: { url: string }) => r.url), ['/parks/yosemite', '/parks/zion', '/visit']);
    assert.equal(routes[2].file, 'content/visit.md');
    assert.deepEqual(await (await fetch(request('source/index?scope=1', session))).json(), { head: 'previous', impact: {} });
  }
  assert.equal(opened, 5);
});

test('changing the storage backend does not let the admin edit itself or its settings', () => {
  const reader = createSourceReader(createLocalStorage({ dir: process.cwd() }));
  for (const path of ['app/pagemancer/[[...path]]/route.ts', 'app/site-admin/[[...path]]/route.ts', 'src/app/site-admin/route.ts', 'app/api/contact/route.ts',
    'site-admin.config.json', 'pagemancer-vendor/next.mjs', 'public/pagemancer/index.html', 'public/site-admin/index.html', '../app/page.tsx']) {
    assert.equal(reader.canWrite(path), false, path);
  }
  assert.equal(reader.canWrite('app/page.tsx'), true);
  assert.equal(normalizeConfig({ sitemap: false }).sitemap, false);
  assert.throws(() => normalizeConfig({ storage: { type: 'github', repo: 'parks/site', branch: 'site-admin-state' } }), /separate branch/);
});
