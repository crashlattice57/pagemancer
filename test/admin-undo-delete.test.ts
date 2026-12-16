/**
 * The Media screen tells people a deleted file "can be brought back from History".
 * That sentence stays only while this holds.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createLocalStorage } from '../src/server/storage/local.ts';

const author = { name: 'Site Owner', email: 'owner@example.com' };

test('a published file that was deleted comes back, byte for byte, when the delete is undone', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-undo-delete-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2, 3, 250, 251, 252]);
  await fs.mkdir(join(dir, 'images'));
  await fs.writeFile(join(dir, 'images/team.png'), picture);
  await fs.writeFile(join(dir, 'index.html'), '<img src="/images/team.png" alt="The team">\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', ...args], { cwd: dir });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'The site as it is today');

  const site = createLocalStorage({ dir });
  const file = await site.read('images/team.png');
  assert.ok(file);
  const gone = await site.commit({ message: 'Delete team.png', author, changes: [{ path: 'images/team.png', delete: true, baseSha: file.sha }] });
  assert.ok(gone.commit);
  await assert.rejects(fs.stat(join(dir, 'images/team.png')), 'the file is off the site');

  const back = await site.revert(gone.commit, author);
  assert.ok(back.commit);
  assert.deepEqual(await fs.readFile(join(dir, 'images/team.png')), picture);
});
