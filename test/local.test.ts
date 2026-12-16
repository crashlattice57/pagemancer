import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalStorage } from '../src/server/storage/local.ts';

const author = { name: 'Site Owner', email: 'owner@example.com' };

test('local: a published file and an undone one keep the permissions the site file had', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'sa-local-'));
  try {
    const page = join(dir, 'index.html');
    await fs.writeFile(page, '<h1>Hello</h1>\n');
    await fs.chmod(page, 0o640);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', ...args], { cwd: dir });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'The site as it is today');

    const site = createLocalStorage({ dir });
    const file = await site.read('index.html');
    const done = await site.commit({ message: 'Edit the home page', author, changes: [{ path: 'index.html', content: '<h1>Hello there</h1>\n', baseSha: file!.sha }] });
    assert.ok(done.commit);
    assert.equal(await fs.readFile(page, 'utf8'), '<h1>Hello there</h1>\n');
    assert.equal((await fs.stat(page)).mode & 0o777, 0o640);

    await site.commit({ message: 'Add a page', author, changes: [{ path: 'about.html', content: '<h1>About</h1>\n' }] });
    assert.equal((await fs.stat(join(dir, 'about.html'))).uid, (await fs.stat(dir)).uid);

    const undo = await site.revert(done.commit!, author);
    assert.ok(undo.commit);
    assert.equal(await fs.readFile(page, 'utf8'), '<h1>Hello</h1>\n');
    assert.equal((await fs.stat(page)).mode & 0o777, 0o640);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('local: a change that cannot be pushed is saved and says so, without exposing the remote address', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-local-push-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const storage = createLocalStorage({ dir, branch: 'main', remote: join(dir, 'missing-remote') });
  const done = await storage.commit({
    author, message: 'Add a page', changes: [{ path: 'index.html', content: '<h1>New page</h1>' }],
  });
  assert.deepEqual(Object.keys(done).sort(), ['commit', 'notSent']);
  assert.equal(done.notSent, 'unreachable');
  assert.match(done.commit!, /^[0-9a-f]{40}$/);
  assert.equal(await fs.readFile(join(dir, 'index.html'), 'utf8'), '<h1>New page</h1>');
});

test('undoing the first edit of a code file Git did not know about brings the file back', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-untracked-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(join(dir, 'src'));
  await fs.writeFile(join(dir, 'src/Home.tsx'), '<h1>Before</h1>\n');
  const s = createLocalStorage({ dir });
  const author = { name: 'Pat', email: 'pat@example.invalid' };
  const base = await s.read('src/Home.tsx');
  const r = await s.commit({ message: 'Edit', author, changes: [{ path: 'src/Home.tsx', content: '<h1>After</h1>\n', baseSha: base!.sha }] });
  await s.revert(r.commit!, author);
  assert.equal(await fs.readFile(join(dir, 'src/Home.tsx'), 'utf8'), '<h1>Before</h1>\n');
});
