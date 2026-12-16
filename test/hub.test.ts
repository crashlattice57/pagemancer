import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createHub, type HubSite } from '../src/adapters/hub.ts';
import type { StateStore, Storage } from '../src/server/types.ts';

const parks = 'https://parks.test';
const visit = 'https://visit.test';
const vars = { SITE_ADMIN_SECRET: randomUUID(), SITE_ADMIN_SETUP_CODE: randomUUID() };

function site(origin: string, page: string): HubSite {
  const files = new Map([page, 'site-admin/index.html'].map((path) => [path, readFileSync('fixtures/static-html/site/' + page)]));
  const storage: Storage = {
    kind: 'local',
    async head() { return '1234567'; },
    async list() { return [...files].map(([path, bytes]) => ({ path, size: bytes.length, sha: path })); },
    async read(path) { const bytes = files.get(path); return bytes ? { bytes, sha: path } : null; },
    async sync() {},
    async history() { return []; },
    async commit() { throw new Error('Unexpected write'); },
    async revert() { throw new Error('Unexpected undo'); },
  };
  const data = new Map<string, unknown>();
  const state: StateStore = {
    async get<T>(key: string) { return (data.get(key) as T) ?? null; },
    async update<T>(key: string, fn: (cur: T | null) => T | undefined) {
      const next = fn((data.get(key) as T) ?? null);
      if (next !== undefined) data.set(key, next);
      return (data.get(key) as T) ?? null;
    },
  };
  return { origins: [origin], config: { siteName: 'Three Parks' }, stores: { storage, state } };
}

function client() {
  const a = site(parks, 'parks.html');
  a.origins.push('https://www.parks.test');
  const hub = createHub([a, site(visit, 'visit.html')], vars);
  return (origin: string, path: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET') =>
    hub.fetch(new Request('https://hub.test/site-admin/api/' + path, {
      method,
      headers: { ...(origin ? { origin } : {}), 'x-site-admin': '1', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    }));
}

test('only a GET without Origin may select a site by address', async () => {
  const call = client();
  const path = 'boot?site=' + encodeURIComponent(parks);
  for (const res of [await call('https://other.test', path), await call('', path, undefined, {}), await call('', 'boot')]) {
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'This address is not connected to the admin.' });
  }
  assert.equal((await call('', path)).status, 200);
});

test('preflight allows the site to send the sign-in and safety headers', async () => {
  const res = await client()(parks, 'setup', undefined, undefined, 'OPTIONS');
  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), parks);
  assert.match(res.headers.get('access-control-allow-headers')!, /authorization.*x-site-admin/i);
});

test('setup signs in across addresses and keeps each site’s accounts and files separate', async () => {
  const call = client();
  const owner = async (origin: string, email: string) => {
    const res = await call(origin, 'setup', undefined, { code: vars.SITE_ADMIN_SETUP_CODE, email, name: 'Preview Tester', password: randomUUID() });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    const { token } = await res.json();
    assert.ok(token);
    return token;
  };
  const a = await owner(parks, 'ranger@parks.test');
  const b = await owner(visit, 'ranger@visit.test');
  assert.equal((await call(visit, 'users', a)).status, 401);
  assert.equal((await call(parks, 'site', b)).status, 401);
  assert.equal((await call('https://www.parks.test', 'users', a)).status, 200);
  for (const [origin, token, page, email] of [[parks, a, 'parks.html', 'ranger@parks.test'], [visit, b, 'visit.html', 'ranger@visit.test']]) {
    const { users } = await (await call(origin, 'users', token)).json();
    assert.deepEqual(users.map((u: { email: string }) => u.email), [email]);
    const { pages } = await (await call(origin, 'site', token)).json();
    assert.deepEqual(pages.map((p: { path: string }) => p.path), [page]);
    assert.equal((await call(origin, 'file?path=site-admin/index.html', token)).status, 404);
  }
  const invite = await call(parks, 'users', a, { email: 'editor@parks.test', role: 'editor' });
  assert.ok((await invite.json()).link.startsWith(parks + '/site-admin/#/welcome/'));
});

test('the live check uses the site address and respects a configured public address', async (t) => {
  const addresses: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    addresses.push(new URL(url).origin);
    return new Response(readFileSync('fixtures/static-html/site/parks.html'));
  });
  for (const liveUrl of ['', visit]) {
    const item = site(parks, 'parks.html');
    item.config.liveUrl = liveUrl;
    const hub = createHub([item], vars);
    const base = 'https://hub.test/site-admin/api/';
    const setup = await hub.fetch(new Request(base + 'setup', {
      method: 'POST', headers: { origin: parks, 'x-site-admin': '1' },
      body: JSON.stringify({ code: vars.SITE_ADMIN_SETUP_CODE, email: 'ranger@parks.test', password: randomUUID() }),
    }));
    const { token } = await setup.json();
    const res = await hub.fetch(new Request(base + 'live?path=parks.html', { headers: { origin: parks, authorization: 'Bearer ' + token } }));
    assert.deepEqual(await res.json(), { live: true, url: (liveUrl || parks) + '/parks' });
  }
  assert.deepEqual(addresses, [parks, visit]);
});

test('GitHub sites load on demand with separate tokens and sign-in branches', async (t) => {
  const keys = [randomUUID(), randomUUID()];
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const index = keys.findIndex((key) => new Headers(init.headers).get('authorization') === 'Bearer ' + key);
    calls.push(index + ' ' + new URL(url).pathname);
    return Response.json({}, { status: 404 });
  });
  const sites = [parks, visit].map((origin, i) => ({
    origins: [origin],
    config: {
      storage: { type: 'github', repo: 'three-parks/' + (i ? 'visit' : 'guide') },
      state: { type: 'branch', branch: 'accounts-' + i },
      tokenEnv: i ? 'VISIT_TOKEN' : undefined,
    },
  }));
  const hub = createHub(sites, { ...vars, SITE_ADMIN_GITHUB_TOKEN: keys[0], VISIT_TOKEN: keys[1] });
  assert.equal(calls.length, 0);
  for (const origin of [parks, visit]) {
    const res = await hub.fetch(new Request('https://hub.test/site-admin/api/boot', { headers: { origin } }));
    assert.equal((await res.json()).needsSetup, true);
  }
  assert.deepEqual(calls, ['0 /repos/three-parks/guide/git/ref/heads/accounts-0', '1 /repos/three-parks/visit/git/ref/heads/accounts-1']);
  assert.throws(() => createHub([sites[0], { ...sites[0], origins: [visit] }]), /own repository/);
});
