/** What requests may set in motion: an opened page never commits, strangers are counted without saving anything, and the live check asks only the site itself. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { createSiteAdmin } from '../src/server/app.ts';
import { normalizeConfig } from '../src/server/config.ts';
import type { StateStore } from '../src/server/types.ts';

const PASSWORD = 'right-password-1';
const CODE = 'the-setup-code';
const PAGE = '<!doctype html><title>Home</title><p>Hello</p>';

async function temp(t: any, files: Record<string, string> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-req-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  return dir;
}

/** Counts what is asked of the place the accounts are kept in. */
function counted(state: StateStore) {
  const n = { reads: 0, writes: 0 };
  const store: StateStore = {
    get: (key) => { if (key === 'users') n.reads++; return state.get(key); },
    update: (key, fn) => { n.writes++; return state.update(key, fn); },
  };
  return { n, store };
}

const ask = (app: { fetch(r: Request): Promise<Response> }, method: string, op: string, body?: unknown, headers: Record<string, string> = {}, at = 'https://example.invalid') =>
  app.fetch(new Request(at + '/pagemancer/api/' + op, { method, headers: { ...(method === 'GET' ? {} : { 'x-site-admin': '1' }), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }));

test('strangers asking for the sign-in page or trying to set up save nothing and read the accounts once', async t => {
  const dir = await temp(t);
  const { n, store } = counted(createFileState(dir));
  const app = createAdmin({ basePath: '/pagemancer' }, { secret: randomUUID(), setupCode: CODE }, { storage: createLocalStorage({ dir }), state: store });
  const setup = (from: string) => ask(app, 'POST', 'setup', { code: CODE, email: 'a@example.invalid', name: 'A', password: PASSWORD }, { 'x-forwarded-for': from });
  assert.equal((await (await ask(app, 'GET', 'boot')).json() as any).needsSetup, true);
  assert.equal((await setup('1.1.1.1')).status, 200);
  assert.equal((await (await ask(app, 'GET', 'boot')).json() as any).needsSetup, false, 'a new account is seen at once');
  Object.assign(n, { reads: 0, writes: 0 });
  await Promise.all(Array.from({ length: 50 }, () => ask(app, 'GET', 'boot', undefined, { 'x-forwarded-for': '2.2.2.2' })));
  for (let i = 0; i < 20; i++) assert.equal((await setup('3.3.3.3')).status, 409);
  assert.equal(n.writes, 0, 'nothing is saved for a stranger');
  assert.ok(n.reads <= 1, `the accounts were read ${n.reads} times`);
});

test('one address can only ask so often, and others are not held up by it', async t => {
  const dir = await temp(t);
  const { n, store } = counted(createFileState(dir));
  const app = createAdmin({ basePath: '/pagemancer' }, { secret: randomUUID(), setupCode: CODE }, { storage: createLocalStorage({ dir }), state: store });
  await app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  n.writes = 0;
  for (const [method, op, body] of [['GET', 'boot', undefined], ['POST', 'setup', { code: 'guess' }]] as const) {
    let last: Response | undefined;
    for (let i = 0; i < 500 && last?.status !== 429; i++) last = await ask(app, method, op, body, { 'x-forwarded-for': '1.1.1.1' });
    assert.equal(last!.status, 429, op);
    assert.equal((await last!.json() as any).error, 'Too many tries. Wait 1 minute and try again.');
    assert.notEqual((await ask(app, method, op, body, { 'x-forwarded-for': '2.2.2.2' })).status, 429);
  }
  assert.equal(n.writes, 0);
});

test('a setup code chosen by a person has to be long enough', async t => {
  const dir = await temp(t);
  const make = (credentials: any) => createAdmin({}, { secret: randomUUID(), ...credentials }, { storage: createLocalStorage({ dir }), state: createFileState(dir) });
  for (const setupCode of ['1234', 'eleven-char', '  eleven-char  ']) assert.throws(() => make({ setupCode }), { message: 'The setup code is too short. Set SITE_ADMIN_SETUP_CODE to at least 12 characters that are hard to guess.' });
  make({ setupCode: 'twelve-chars' });
});

test('the live check asks only the address in the settings or an allowed one, and reads no more than it needs', async t => {
  const dir = await temp(t, { 'index.html': PAGE });
  const asked: string[] = [];
  let answer = () => new Response(PAGE);
  const state = createFileState(join(dir, '.private'));
  const make = (liveUrl: string, allowedOrigins: string[] = []) => createSiteAdmin({
    config: normalizeConfig({ basePath: '/pagemancer', liveUrl }), storage: createLocalStorage({ dir }), state, allowedOrigins,
    env: { secret: 'a secret for tests only', setupCode: CODE, githubToken: '' }, assets: {}, version: 'test',
    fetch: (async (url: string, init: RequestInit) => { asked.push(new URL(url).origin); assert.ok(init.signal, 'the question has a time limit'); return answer(); }) as any,
  });
  const owner = await make('').auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const live = async (app: ReturnType<typeof make>, headers: Record<string, string> = {}) =>
    await (await ask(app, 'GET', 'live?path=index.html', undefined, { authorization: 'Bearer ' + await app.auth.sessionFor(owner), ...headers })).json() as any;
  const inside = { 'x-forwarded-host': '169.254.169.254', host: '10.0.0.1' };
  assert.deepEqual(await live(make(''), inside), { live: false, checked: false, url: '/' });
  assert.deepEqual(asked, []);
  assert.deepEqual(await live(make('https://parks.test'), inside), { live: true, url: 'https://parks.test/' });
  assert.deepEqual(await live(make('', ['https://visit.test']), { origin: 'https://visit.test' }), { live: true, url: 'https://visit.test/' });
  assert.deepEqual(asked, ['https://parks.test', 'https://visit.test']);
  let sent = 0;
  answer = () => new Response(new ReadableStream({ pull(c) { sent += 65536; c.enqueue(new Uint8Array(65536)); } }));
  assert.equal((await live(make('https://parks.test'))).live, false);
  assert.ok(sent <= 2.3 * 1024 * 1024, `${sent} bytes were read`);
});

test('the live check follows a page that moved only to an address in the settings or an allowed one', async t => {
  const dir = await temp(t, { 'index.html': PAGE });
  const asked: string[] = [];
  /** Where each address sends a visitor on to. Anything not named here answers with the page. */
  let moved: Record<string, string> = {};
  const make = (liveUrl: string, allowedOrigins: string[] = []) => createSiteAdmin({
    config: normalizeConfig({ basePath: '/pagemancer', liveUrl }), storage: createLocalStorage({ dir }), state: createFileState(join(dir, '.private')), allowedOrigins,
    env: { secret: 'a secret for tests only', setupCode: CODE, githubToken: '' }, assets: {}, version: 'test',
    fetch: (async (url: string, init: RequestInit) => {
      const at = new URL(url);
      asked.push(at.origin + at.pathname);
      assert.equal(init.redirect, 'manual', 'no address is followed without a look at it first');
      const to = moved[at.origin + at.pathname];
      return to ? new Response(null, { status: 302, headers: { location: to } }) : new Response(PAGE);
    }) as any,
  });
  const owner = await make('').auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const live = async (app: ReturnType<typeof make>) => {
    asked.length = 0;
    return await (await ask(app, 'GET', 'live?path=index.html', undefined, { authorization: 'Bearer ' + await app.auth.sessionFor(owner) })).json() as any;
  };
  moved = { 'https://parks.test/': '/home' };
  assert.deepEqual(await live(make('https://parks.test')), { live: true, url: 'https://parks.test/' });
  assert.deepEqual(asked, ['https://parks.test/', 'https://parks.test/home'], 'the same site');

  moved = { 'https://www.parks.test/': 'https://parks.test/' };
  assert.deepEqual(await live(make('https://www.parks.test', ['https://parks.test'])), { live: true, url: 'https://www.parks.test/' });
  assert.deepEqual(asked, ['https://www.parks.test/', 'https://parks.test/'], 'the short name, which is allowed too');
  assert.deepEqual(await live(make('https://www.parks.test')), { live: false, checked: false, url: 'https://www.parks.test/' });
  assert.deepEqual(asked, ['https://www.parks.test/'], 'the short name, which nobody allowed');

  moved = { 'https://parks.test/': 'http://169.254.169.254/latest/meta-data/' };
  assert.deepEqual(await live(make('https://parks.test')), { live: false, checked: false, url: 'https://parks.test/' });
  assert.deepEqual(asked, ['https://parks.test/'], 'an address inside the host is never asked');
  moved = { 'https://parks.test/': '/a', 'https://parks.test/a': 'https://elsewhere.test/' };
  assert.deepEqual(await live(make('https://parks.test')), { live: false, checked: false, url: 'https://parks.test/' });
  assert.deepEqual(asked, ['https://parks.test/', 'https://parks.test/a'], 'nor one a second step leads to');

  moved = { 'https://parks.test/': '/1', 'https://parks.test/1': '/2', 'https://parks.test/2': '/3', 'https://parks.test/3': '/4', 'https://parks.test/4': '/5' };
  assert.equal((await live(make('https://parks.test'))).live, true, 'five steps are followed');
  moved['https://parks.test/5'] = '/6';
  assert.deepEqual(await live(make('https://parks.test')), { live: false, checked: false, url: 'https://parks.test/' });
  assert.equal(asked.length, 6, 'and no more than five');
});

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', ...args], { cwd: dir, encoding: 'utf8' }).trim();

/** A site folder on a server, the repository it is pushed to, and a developer's own copy. */
async function cloned(t: any, kind: 'html' | 'source') {
  const root = await temp(t);
  const [remote, dir, dev] = ['remote.git', 'site', 'dev'].map(n => join(root, n));
  git(root, 'init', '-q', '--bare', '-b', 'main', remote);
  git(root, 'clone', '-q', remote, dev);
  git(dev, 'checkout', '-q', '-b', 'main');
  const file = kind === 'html' ? 'index.html' : 'app/page.tsx';
  await mkdir(dirname(join(dev, file)), { recursive: true });
  await writeFile(join(dev, file), kind === 'html' ? PAGE : 'export default () => <p>Hello there</p>;\n');
  git(dev, 'add', '-A');
  git(dev, 'commit', '-q', '-m', 'Start');
  git(dev, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', remote, dir);
  const app = createAdmin({ basePath: '/pagemancer', kind }, { secret: randomUUID(), setupCode: CODE },
    { storage: createLocalStorage({ dir, remote: 'origin', branch: 'main' }), state: createFileState(join(root, 'data')) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const headers = { authorization: 'Bearer ' + await app.auth.sessionFor(owner) };
  return { remote, dir, dev, file, app, headers };
}

for (const kind of ['html', 'source'] as const) {
  test(`opening the ${kind} admin, its page list or History commits and pushes nothing`, async t => {
    const s = await cloned(t, kind);
    await writeFile(join(s.dir, s.file), (await readFile(join(s.dir, s.file), 'utf8')).replace('Hello', 'Half done'));
    const before = [git(s.dir, 'rev-parse', 'HEAD'), git(s.remote, 'rev-parse', 'main')];
    for (const op of ['boot', 'site', 'history', 'requests', 'users', ...(kind === 'source' ? ['source/index', 'source/routes'] : ['file?path=index.html'])]) {
      const r = await ask(s.app, 'GET', op, undefined, s.headers);
      assert.equal(r.status, 200, op);
      assert.deepEqual([git(s.dir, 'rev-parse', 'HEAD'), git(s.remote, 'rev-parse', 'main')], before, op);
    }
    assert.equal((await ask(s.app, 'POST', 'sync', {}, { ...s.headers, 'x-site-admin': '' })).status, 400);
    assert.equal((await ask(s.app, 'POST', 'sync', {}, { ...s.headers, origin: 'https://elsewhere.invalid' })).status, 403);
    assert.equal((await ask(s.app, 'POST', 'sync', {})).status, 401);
    assert.equal(git(s.dir, 'rev-parse', 'HEAD'), before[0], 'a refused request does nothing');
    const done = await ask(s.app, 'POST', 'sync', {}, s.headers);
    assert.equal(done.status, 200);
    assert.deepEqual(await done.json(), { ok: true });
    assert.match(git(s.dir, 'log', '-1', '--format=%s'), /^Code update/);
  });
}

test('a code change a developer pushed is there the next time the site is opened', async t => {
  const s = await cloned(t, 'html');
  await writeFile(join(s.dev, s.file), PAGE.replace('Hello', 'Hello again'));
  git(s.dev, 'commit', '-q', '-am', 'Words');
  git(s.dev, 'push', '-q', 'origin', 'main');
  const site = await (await ask(s.app, 'GET', 'site', undefined, s.headers)).json() as any;
  assert.equal(site.head, git(s.dev, 'rev-parse', 'HEAD'));
  const { content } = await (await ask(s.app, 'GET', 'file?path=index.html', undefined, s.headers)).json() as any;
  assert.match(content, /Hello again/);
});

test('a storage with no way to only read is left alone when the admin is opened, and is asked to sync by a press', async t => {
  const dir = await temp(t, { 'index.html': PAGE });
  const { refresh, snapshot, sync, ...rest } = createLocalStorage({ dir });
  const asked: string[] = [];
  const storage = { ...rest, snapshot: async () => { asked.push('snapshot'); }, sync: async () => { asked.push('sync'); } };
  const app = createAdmin({ basePath: '/pagemancer' }, { secret: randomUUID(), setupCode: CODE }, { storage, state: createFileState(join(dir, '.private')) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const headers = { authorization: 'Bearer ' + await app.auth.sessionFor(owner) };
  for (const op of ['boot', 'site', 'history', 'file?path=index.html']) assert.equal((await ask(app, 'GET', op, undefined, headers)).status, 200, op);
  assert.deepEqual(asked, [], 'a sync can push, so opening something never asks for one');
  assert.equal((await ask(app, 'POST', 'sync', {}, headers)).status, 200);
  assert.deepEqual(asked, ['snapshot', 'sync']);
});

test("on a developer's own computer, choosing a page or opening History commits nothing", async t => {
  const dir = await temp(t, { 'index.html': PAGE, 'about.html': PAGE });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'Start');
  // Work the developer has not finished: one file changed, one new.
  await writeFile(join(dir, 'index.html'), PAGE.replace('Hello', 'Half done'));
  await writeFile(join(dir, 'new.html'), PAGE);
  // The start command sets `local`. It edits this folder, with no remote.
  const app = createAdmin({ basePath: '/pagemancer', local: true }, { secret: randomUUID(), setupCode: CODE },
    { storage: createLocalStorage({ dir }), state: createFileState(await temp(t)) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const headers = { authorization: 'Bearer ' + await app.auth.sessionFor(owner) };
  const seen = () => [git(dir, 'log', '--format=%H %s'), git(dir, 'status', '--porcelain')];
  const before = seen();
  assert.match(before[1], /M index\.html/);
  for (const op of ['file?path=index.html', 'history']) {
    assert.equal((await ask(app, 'POST', 'sync', {}, headers)).status, 200, op);
    assert.equal((await ask(app, 'GET', op, undefined, headers)).status, 200, op);
    assert.deepEqual(seen(), before, op);
  }
});
