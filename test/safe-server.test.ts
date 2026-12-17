/** The built-in server and the code for the first account. */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadSite, mayServe, resolveStatic } from '../src/adapters/node.ts';

async function folder(t: any): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-safe-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

test('the built-in server does not follow a link out of the site folder', async t => {
  const root = await folder(t);
  const site = join(root, 'site');
  await fs.mkdir(join(site, 'pages'), { recursive: true });
  await fs.mkdir(join(root, 'site-private'));
  await fs.writeFile(join(root, 'site-private/secret.txt'), 'secret');
  await fs.writeFile(join(site, 'pages/about.html'), 'About');
  await fs.symlink(join(root, 'site-private/secret.txt'), join(site, 'file.txt'));
  await fs.symlink(join(root, 'site-private'), join(site, 'folder'));
  await fs.symlink(join(site, 'pages/about.html'), join(site, 'about.html'));
  await fs.symlink(site, join(root, 'current'));
  assert.equal(await resolveStatic(site, '/file.txt', true), null);
  assert.equal(await resolveStatic(site, '/folder/secret.txt', true), null);
  assert.equal(await resolveStatic(site, '/about', true), join(site, 'about.html'), 'a link that stays inside is served');
  assert.equal(await resolveStatic(join(root, 'current'), '/pages/about', true), join(root, 'current/pages/about.html'), 'the site folder itself may be a link');
});

test('an address written with backslashes or in other letter cases reaches nothing that is kept from visitors', async t => {
  const site = await folder(t);
  // A system that cannot have a file by that name has nothing to show for it either.
  const put = (name: string) => fs.writeFile(join(site, name), 'private').catch(() => undefined);
  await fs.mkdir(join(site, 'Node_Modules'));
  await fs.mkdir(join(site, 'API'));
  // On this disk these are ordinary files with odd names, so only the check itself can turn them away.
  for (const name of ['x\\..\\.git\\config', 'x\\..\\about.html', '.git\\config', 'docs\\.env', 'SITE-ADMIN.CONFIG.JSON', 'Site-Admin.Config.json', '\u017fite-admin.config.json', 'Package.JSON', 'PACKAGE-LOCK.json', 'Vercel.json', 'NETLIFY.TOML', '.GIT', 'Node_Modules/a.js', 'API/contact.js']) await put(name);
  for (const address of ['/x%5c..%5c.git%5cconfig', '/x%5C..%5Cabout.html', '/%5c.git%5cconfig', '/.git%5cconfig', '/docs%5c.env', '/SITE-ADMIN.CONFIG.JSON', '/Site-Admin.Config.json', '/%C5%BFite-admin.config.json', '/Package.JSON', '/PACKAGE-LOCK.json', '/Vercel.json', '/NETLIFY.TOML', '/.GIT', '/Node_Modules/a.js', '/API/contact.js']) {
    assert.equal(await resolveStatic(site, address, true), null, address);
  }
  await fs.writeFile(join(site, 'About.html'), 'About');
  assert.equal(await resolveStatic(site, '/About', true), join(site, 'About.html'), 'capitals in a page name are fine');
});

test('names Windows reads as another file are refused there, and are ordinary names elsewhere', () => {
  for (const name of ['GIT~1/config', 'SITE-A~1.JSO', 'package.json.', 'package.json ', 'api./a.js', 'site-admin.config.json::$DATA', 'C:/secret.txt']) {
    assert.equal(mayServe(name, true), false, name);
  }
  for (const name of ['talk:parks.html', 'photo~1.jpg']) assert.equal(mayServe(name, false), true, name);
  for (const windows of [true, false]) {
    for (const name of ['', 'about.html', 'img/Lake 2.jpg', 'a/b/']) assert.equal(mayServe(name, windows), true, name);
    for (const name of ['../a', 'a/../b', 'a/.env', '.git/config']) assert.equal(mayServe(name, windows), false, name);
  }
});

test('a generated setup code is 16 characters, and a shorter one from an earlier version is replaced only while nobody has an account', async t => {
  const dir = await folder(t);
  const data = join(dir, 'data');
  const site = join(dir, 'site');
  await fs.mkdir(site);
  const code = () => loadSite(site, {}, { SITE_ADMIN_DATA_DIR: data }).env.setupCode;
  const saved = () => fs.readFile(join(data, 'setup-code'), 'utf8');
  const fresh = code();
  assert.match(fresh, /^[0-9a-f]{16}$/);
  assert.equal(code(), fresh, 'the same code after a restart');

  // What 0.8.1 left, with no account made yet.
  for (const users of [null, '[]']) {
    await fs.writeFile(join(data, 'setup-code'), '0123456789');
    if (users) await fs.writeFile(join(data, 'users.json'), users);
    const next = code();
    assert.match(next, /^[0-9a-f]{16}$/);
    assert.equal(await saved(), next);
    assert.equal(code(), next);
  }

  // With an owner, or with accounts that cannot be read, the old file stays and its code is not used.
  for (const users of ['[{"email":"owner@example.invalid"}]', '[{"em']) {
    await fs.writeFile(join(data, 'setup-code'), '0123456789');
    await fs.writeFile(join(data, 'users.json'), users);
    assert.match(code(), /^[0-9a-f]{16}$/);
    assert.equal(await saved(), '0123456789');
  }
});

test('git.pushCodeUpdates is a setting, and a slip in it is named', async t => {
  const dir = await folder(t);
  const load = async (git: unknown) => {
    await fs.writeFile(join(dir, 'site-admin.config.json'), JSON.stringify({ git }));
    return loadSite(dir, {}, { SITE_ADMIN_DATA_DIR: join(dir, 'data') }).config.git.pushCodeUpdates;
  };
  assert.equal(await load({ pushCodeUpdates: true }), true);
  assert.equal(await load({}), false);
  await assert.rejects(load({ pushCodeUpdate: true }), /"git\.pushCodeUpdate" is not a setting\. Did you mean "git\.pushCodeUpdates"\?/);
  await assert.rejects(load({ pushCodeUpdates: 'yes' }), /"git\.pushCodeUpdates" must be true or false/);
});
