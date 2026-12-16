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

test('local: a rejected push does not report a successful publish or expose the remote address', async t => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-local-push-'));
  t.after(() => fs.rm(dir, { recursive:true, force:true }));
  const storage = createLocalStorage({ dir, branch: 'main', remote: join(dir, 'missing-remote') });
  await assert.rejects(storage.commit({
    author, message: 'Add a page', changes: [{ path: 'index.html', content: '<h1>New page</h1>' }],
  }), { status: 502, message: 'The change is saved locally, but Git could not push it to the publishing branch.' });
  assert.equal(await fs.readFile(join(dir, 'index.html'), 'utf8'), '<h1>New page</h1>');
});
