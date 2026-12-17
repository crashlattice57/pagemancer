/** The editor's saved accounts and requests when the file that holds them is damaged. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../src/core.ts';
import { createFileState } from '../src/server/state/file.ts';
import { StateError } from '../src/server/state/errors.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

const SIGN_INS = "The saved sign-ins on this site can't be read, so nobody can sign in. Ask your developer to check the editor's data.";
const REQUESTS = "The saved requests on this site can't be read right now. Ask your developer to check the editor's data.";
const PASSWORD = 'right-password-1';

async function admin(t: any) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const data = join(dir, 'data');
  const state = createFileState(data);
  const app = createAdmin({ basePath: '/pagemancer' }, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage: createLocalStorage({ dir: join(dir, 'site') }), state });
  const call = async (method: string, op: string, body?: unknown, session?: string) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method, headers: { 'x-site-admin': '1', ...(session ? { authorization: 'Bearer ' + session } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { app, state, call, file: (key: string) => join(data, key + '.json') };
}

for (const [name, damage] of [['cut short', '[\n  {\n    "id": "a",\n    "email": "owner@exa'], ['emptied', 'null'], ['the wrong kind', '{}'], ['blank', '']] as const) {
  test(`sign-ins in a file that is ${name} stop sign-in and are never replaced by a first-time setup`, async t => {
    const s = await admin(t);
    await s.app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
    await fs.writeFile(s.file('users'), damage);
    const boot = await s.call('GET', 'boot');
    assert.equal(boot.status, 503);
    assert.deepEqual(boot.body, { error: SIGN_INS });
    const setup = await s.call('POST', 'setup', { code: 'the-setup-code', email: 'new@example.invalid', name: 'New', password: 'another-password-1' });
    assert.equal(setup.status, 503);
    assert.deepEqual(setup.body, { error: SIGN_INS });
    const login = await s.call('POST', 'login', { email: 'owner@example.invalid', password: PASSWORD });
    assert.equal(login.status, 503);
    assert.equal(await fs.readFile(s.file('users'), 'utf8'), damage);
    await assert.rejects(s.state.update('users', () => []), StateError);
    assert.equal(await fs.readFile(s.file('users'), 'utf8'), damage);
  });
}

test('damaged requests say so while sign-in still works, and a damaged count of wrong passwords stops sign-in', async t => {
  const s = await admin(t);
  const owner = await s.app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const session = await s.app.auth.sessionFor(owner);
  assert.equal((await s.call('POST', 'requests', { page: '/', text: 'Change the opening hours' }, session)).status, 200);
  await fs.writeFile(s.file('requests'), '{"0":{"id":"a"}}');
  assert.equal((await s.call('POST', 'login', { email: 'owner@example.invalid', password: PASSWORD })).status, 200);
  const list = await s.call('GET', 'requests', undefined, session);
  assert.equal(list.status, 503);
  assert.deepEqual(list.body, { error: REQUESTS });
  const add = await s.call('POST', 'requests', { page: '/', text: 'Another one' }, session);
  assert.equal(add.status, 503);
  assert.equal(await fs.readFile(s.file('requests'), 'utf8'), '{"0":{"id":"a"}}');

  await fs.writeFile(s.file('login-fails'), '[]');
  const login = await s.call('POST', 'login', { email: 'owner@example.invalid', password: PASSWORD });
  assert.equal(login.status, 503);
  assert.deepEqual(login.body, { error: SIGN_INS });
});

test('what 0.8.0 saved is read as it is, and nothing saved yet is still an empty start', async t => {
  const s = await admin(t);
  assert.equal((await s.call('GET', 'boot')).body.needsSetup, true);
  assert.equal(await s.state.get('users'), null);
  const user = { id: 'abc123', email: 'owner@example.invalid', name: 'Owner', role: 'owner', hash: '', salt: '', createdAt: '2026-11-01T10:00:00.000Z', lastLoginAt: '', tokenVersion: 1, linkHash: '', linkExpires: '' };
  const fails = { 'account-9f2c': { n: 2, until: 0, at: Date.now() }, site: { n: 2, until: 0 } };
  const requests = [{ id: 'r1', from: 'owner@example.invalid', page: '/', text: 'Fix the footer', createdAt: '2026-11-02T10:00:00.000Z', status: 'open' }];
  await fs.mkdir(join(s.file('users'), '..'), { recursive: true });
  await fs.writeFile(s.file('users'), JSON.stringify([user], null, 2));
  await fs.writeFile(s.file('login-fails'), JSON.stringify(fails, null, 2));
  await fs.writeFile(s.file('requests'), JSON.stringify(requests, null, 2));
  assert.deepEqual(await s.state.get('users'), [user]);
  assert.deepEqual(await s.state.get('login-fails'), fails);
  assert.deepEqual(await s.state.get('requests'), requests);
  assert.equal((await s.call('GET', 'boot')).body.needsSetup, false);
  assert.equal((await s.call('POST', 'login', { email: 'owner@example.invalid', password: 'not-the-password' })).status, 401);
  assert.deepEqual(await s.state.get('other-key'), null);
  assert.deepEqual(await s.state.update('other-key', () => ({ a: 1 })), { a: 1 });
});

test('the version a save replaces is kept beside it for a developer to recover', async t => {
  const s = await admin(t);
  await s.app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const first = await fs.readFile(s.file('users'), 'utf8');
  await s.app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  assert.equal(await fs.readFile(s.file('users') + '.bak', 'utf8'), first);
  assert.equal(JSON.parse(await fs.readFile(s.file('users'), 'utf8')).length, 2);
  if (process.platform !== 'win32') assert.equal((await fs.stat(s.file('users') + '.bak')).mode & 0o777, 0o600);
  assert.deepEqual((await fs.readdir(join(s.file('users'), '..'))).filter(n => n.includes('.tmp-')), []);
});

test('inviting someone who already has access is turned down with a reason', async t => {
  const s = await admin(t);
  const owner = await s.app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const session = await s.app.auth.sessionFor(owner);
  assert.equal((await s.call('POST', 'users', { email: 'editor@example.invalid', name: 'Editor', role: 'editor' }, session)).status, 200);
  const again = await s.call('POST', 'users', { email: 'Editor@example.invalid', name: 'Editor', role: 'editor' }, session);
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: 'Someone with that email already has access.' });
  await assert.rejects(s.app.auth.invite('editor@example.invalid', 'Editor', 'editor'), { status: 409, message: 'Someone with that email already has access.' });
});

test('a save that cannot keep the old version first changes nothing', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const state = createFileState(dir);
  const file = join(dir, 'requests.json');
  assert.deepEqual(await state.update('requests', () => [{ id: 'r1' }]), [{ id: 'r1' }], 'a first save has nothing to keep and needs no copy');
  const first = await fs.readFile(file);
  // Something sits where the copy belongs, so the copy cannot be made.
  await fs.mkdir(file + '.bak');
  await assert.rejects(state.update('requests', () => [{ id: 'r1' }, { id: 'r2' }]));
  assert.deepEqual(await fs.readFile(file), first, 'the saved file is byte for byte as it was');
  assert.deepEqual(await state.get('requests'), [{ id: 'r1' }]);
  assert.deepEqual((await fs.readdir(dir)).filter(n => n.includes('.tmp-')), [], 'nothing half-written is left beside it');

  await fs.rmdir(file + '.bak');
  assert.deepEqual(await state.update('requests', () => [{ id: 'r1' }, { id: 'r2' }]), [{ id: 'r1' }, { id: 'r2' }]);
  assert.deepEqual(await fs.readFile(file + '.bak'), first);
});

test('the kept copy is private even when the file it copies was not', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-state-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const state = createFileState(dir);
  const file = join(dir, 'requests.json');
  await fs.writeFile(file, '[{"id":"r1"}]', { mode: 0o644 });
  await fs.chmod(file, 0o644);
  // An older copy that anyone could read is replaced, not written into.
  await fs.writeFile(file + '.bak', '[]', { mode: 0o644 });
  await fs.chmod(file + '.bak', 0o644);
  await state.update('requests', () => [{ id: 'r1' }, { id: 'r2' }]);
  assert.equal(await fs.readFile(file + '.bak', 'utf8'), '[{"id":"r1"}]');
  if (process.platform !== 'win32') assert.equal((await fs.stat(file + '.bak')).mode & 0o777, 0o600);
  assert.deepEqual((await fs.readdir(dir)).filter(n => n.includes('.tmp-')), []);
});

test('a save that cannot keep a copy of the accounts says what happened and what to do', async t => {
  const s = await admin(t);
  const owner = await s.app.auth.createOwner('owner@example.invalid', 'Owner', PASSWORD);
  const session = await s.app.auth.sessionFor(owner);
  await fs.rm(s.file('users') + '.bak', { force: true });
  await fs.mkdir(s.file('users') + '.bak');
  const before = await fs.readFile(s.file('users'));
  const real = console.error;
  console.error = () => undefined;
  t.after(() => {
    console.error = real;
  });
  const invite = await s.call('POST', 'users', { email: 'editor@example.invalid', name: 'Editor', role: 'editor' }, session);
  assert.equal(invite.status, 503);
  assert.deepEqual(invite.body, { error: "The editor couldn't keep a safety copy of its saved sign-ins, so nothing was changed. Ask your developer to check that the editor's data folder has free space and can be written to, then try again." });
  assert.deepEqual(await fs.readFile(s.file('users')), before);
});
