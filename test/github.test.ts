import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createGitHubStorage } from '../src/server/storage/github.ts';
import { createBranchState } from '../src/server/state/branch.ts';

const author = { name: 'Site Admin Test', email: 'site-admin@example.com' };
const repo = process.env.SITE_ADMIN_TEST_REPO;
const token = process.env.SITE_ADMIN_TEST_TOKEN;

test('live GitHub commit, read, conflict, history and undo', { skip: !repo || !token }, async () => {
  if (!repo || !token) return;
  assert.match(repo, /^[\w.-]+\/[\w.-]+$/);
  const branch = 'sa-test-' + randomUUID();
  async function api(path: string, method = 'GET', body?: unknown) {
    const response = await fetch('https://api.github.com/repos/' + repo + path, {
      method, body: JSON.stringify(body),
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'site-admin', 'Content-Type': 'application/json',
      },
    });
    assert.ok(response.ok, method + ' ' + path + ' returned ' + response.status);
    return response.status === 204 ? null : response.json();
  }
  const base = (await api('/commits?per_page=1'))[0].sha;
  await api('/git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: base });
  try {
    const site = createGitHubStorage({ repo, token, branch, root: branch });
    const path = 'index.html';
    const change = { path, content: 'Hello 🐈', baseSha: null };
    const input = { author, message: 'Publish', changes: [change] };
    const { commit } = await site.commit(input);
    assert.ok(commit);
    assert.equal(await site.head(), commit);
    const file = await site.read(path);
    assert.ok(file);
    assert.equal(Buffer.from(file.bytes).toString(), change.content);
    assert.deepEqual(await site.commit(input), { conflicts: [{ path, sha: file.sha }] });
    const [latest] = await site.history({ limit: 2 });
    assert.equal(latest.id, commit);
    assert.equal(latest.message, 'Publish');
    assert.equal(latest.viaEditor, true);
    assert.deepEqual(latest.files, [{ path, status: 'added' }]);
    const undo = await site.revert(commit, author);
    assert.ok(undo.commit);
    await site.sync();
    assert.equal(await site.head(), undo.commit);
    assert.equal(await site.read(path), null);
  } finally {
    await api('/git/refs/heads/' + branch, 'DELETE');
  }
});

type Tree = Map<string, string>;
type Commit = { tree: string; parents: string[]; message: string; author: typeof author & { date: string } };

function fakeGitHub() {
  const apiUrl = 'https://fake.invalid/api/v3';
  const prefix = '/api/v3/repos/example/site';
  const refs = new Map([['main', 'initial']]);
  const blobs = new Map([['original', Buffer.from('Hello')]]);
  const trees = new Map<string, Tree>([['base', new Map([
    ['web/index.html', 'original'], ['web-two/private', 'original'], ['README', 'original'],
  ])]]);
  const commits = new Map<string, Commit>([['initial', {
    tree: 'base', parents: [], message: 'Initial Site-Admin: example', author: { ...author, date: new Date().toISOString() },
  }]]);
  const stats = { writes: 0, trees: 0, blobs: 0, patches: 0 };
  let race: (() => void) | undefined;

  function snapshot(id?: string): Tree {
    if (!id) return new Map();
    const tree = trees.get(commits.get(id)?.tree ?? id);
    assert.ok(tree);
    return tree;
  }

  function diff(id: string) {
    const before = snapshot(commits.get(id)!.parents[0]);
    const after = snapshot(id);
    return [...new Set([...before.keys(), ...after.keys()])]
      .filter(path => before.get(path) !== after.get(path))
      .map(filename => ({
        filename, status: !before.has(filename) ? 'added' : !after.has(filename) ? 'removed' : 'modified',
      }));
  }

  const fake: typeof fetch = async (input, init) => {
    const { pathname, searchParams: query } = new URL(String(input));
    assert.ok(pathname.startsWith(prefix));
    const path = pathname.slice(prefix.length);
    const headers = new Headers(init?.headers);
    assert.equal(headers.get('authorization'), 'Bearer test');
    assert.equal(headers.get('user-agent'), 'site-admin');
    assert.equal(headers.get('accept'), 'application/vnd.github+json');
    assert.equal(headers.get('x-github-api-version'), '2022-11-28');
    const body = init?.body && JSON.parse(String(init.body));
    const json = (value: unknown, status = 200) => Response.json(value, { status });
    const id = path.split('/').at(-1)!;
    if (init?.method === 'GET') {
      if (path.startsWith('/git/ref/heads/')) {
        const sha = refs.get(path.slice('/git/ref/heads/'.length));
        return sha ? json({ object: { sha } }) : json({ message: 'Missing branch' }, 404);
      }
      if (path.startsWith('/git/trees/')) {
        assert.equal(query.get('recursive'), '1');
        stats.trees++;
        const tree = [...snapshot(id)].map(([path, sha]) => ({
          path, sha, size: blobs.get(sha)!.length, mode: '100644', type: 'blob',
        }));
        return json({ tree: [...tree, { path: 'web/sub', type: 'tree' }] });
      }
      if (path.startsWith('/git/blobs/')) {
        stats.blobs++;
        return json({ content: blobs.get(id)!.toString('base64') });
      }
      if (path.startsWith('/git/commits/')) return json({ tree: { sha: commits.get(id)!.tree } });
      if (path === '/commits') {
        const filter = query.get('path');
        const log = [];
        let sha = refs.get(query.get('sha')!);
        while (sha) {
          if (!filter || diff(sha).some(f => f.filename === filter || f.filename.startsWith(filter + '/'))) {
            log.push({ sha });
          }
          sha = commits.get(sha)!.parents[0];
        }
        const size = Number(query.get('per_page'));
        const end = size * Number(query.get('page'));
        return json(log.slice(end - size, end));
      }
      if (path.startsWith('/commits/')) {
        const commit = commits.get(id);
        if (!commit) return json({ message: 'Unknown commit' }, 404);
        return json({ sha: id, commit, files: diff(id), parents: commit.parents.map(sha => ({ sha })) });
      }
    } else {
      stats.writes++;
      const sha = randomUUID();
      if (path === '/git/blobs') {
        assert.ok(['utf-8', 'base64'].includes(body.encoding));
        blobs.set(sha, Buffer.from(body.content, body.encoding));
        return json({ sha });
      }
      if (path === '/git/trees') {
        const tree = new Map(snapshot(body.base_tree));
        for (const file of body.tree) {
          if (file.sha === null) assert.ok(tree.delete(file.path));
          else tree.set(file.path, file.sha);
        }
        trees.set(sha, tree);
        return json({ sha });
      }
      if (path === '/git/commits') {
        if (body.author) {
          assert.deepEqual(body.committer, body.author);
          assert.equal(body.author.email, author.email);
          assert.ok(Date.parse(body.author.date));
        }
        commits.set(sha, body);
        return json({ sha });
      }
      if (path === '/git/refs' || path.startsWith('/git/refs/heads/')) {
        const create = path === '/git/refs';
        const branch = create ? body.ref.slice('refs/heads/'.length) : path.slice('/git/refs/heads/'.length);
        if (!create) {
          stats.patches++;
          assert.equal(init?.method, 'PATCH');
          assert.equal(body.force, false);
        }
        race?.();
        race = undefined;
        if (create ? refs.has(branch) : refs.get(branch) !== commits.get(body.sha)!.parents[0]) {
          return json({ message: 'Not a fast forward' }, 422);
        }
        refs.set(branch, body.sha);
        return json({ object: { sha: body.sha } });
      }
    }
    if (path === '') return json({ private: true });
    throw new Error('Unexpected request ' + path);
  };

  function move(branch: string, path: string, content: string) {
    const parent = refs.get(branch);
    const tree = new Map(snapshot(parent));
    const id = randomUUID();
    blobs.set(id, Buffer.from(content));
    tree.set(path, id);
    trees.set(id, tree);
    commits.set(id, { ...commits.get('initial')!, parents: parent ? [parent] : [], tree: id });
    refs.set(branch, id);
  }

  const opts = { repo: 'example/site', token: 'test', apiUrl, fetch: fake };
  const site = createGitHubStorage({ ...opts, branch: 'main', root: 'web' });
  const state = createBranchState({ ...opts, branch: 'state' });
  return {
    site, state, stats, refs, snapshot, commits, move,
    onRef(fn: () => void) { race = fn; },
  };
}

const path = 'index.html';
const input = { message: 'Publish\n\nBody', author, changes: [
  { path, content: 'Changed', baseSha: 'original' },
  { path: 'img/a.bin', base64: '/wA=', baseSha: null },
] };

test('relative paths, immutable cached reads, historical reads and sync', async () => {
  const { site, stats, move } = fakeGitHub();
  assert.deepEqual(await site.list(), [{ path, sha: 'original', size: 5 }]);
  assert.equal(await site.read('README'), null);
  (await site.read(path))!.bytes.fill(0);
  assert.equal(Buffer.from((await site.read(path))!.bytes).toString(), 'Hello');
  assert.equal(stats.trees, 1);
  assert.equal(stats.blobs, 1);
  move('main', 'web/index.html', 'Next');
  await site.sync();
  assert.notEqual((await site.read(path))!.sha, 'original');
  assert.equal((await site.read(path, 'initial'))!.sha, 'original');
  await assert.rejects(site.revert('missing', author), /404/);
});

test('atomic text and binary commit, history pagination and trailer', async () => {
  const { site, commits, snapshot } = fakeGitHub();
  const { commit } = await site.commit(input);
  assert.ok(commit);
  assert.equal(commits.get(commit)!.message, input.message + '\n\nSite-Admin: ' + author.email);
  assert.equal(snapshot(commit).get('README'), 'original');
  assert.deepEqual((await site.read('img/a.bin'))!.bytes, Uint8Array.of(255, 0));
  assert.equal(Buffer.from((await site.read(path))!.bytes).toString(), 'Changed');
  const [latest, initial] = await site.history({ limit: 2 });
  assert.equal(latest.message, input.message);
  assert.equal(latest.viaEditor, true);
  assert.deepEqual(latest.files, [{ path, status: 'modified' }, { path: 'img/a.bin', status: 'added' }]);
  assert.equal(initial.viaEditor, false);
  assert.deepEqual(initial.files, [{ path, status: 'added' }]);
  assert.deepEqual(await site.history({ path, limit: 1, skip: 1 }), [initial]);
});

test('collects all base conflicts before writing', async () => {
  const { site, stats } = fakeGitHub();
  const result = await site.commit({ ...input, changes: [
    { path: 'other', content: 'ok' }, { path, content: 'new', baseSha: null },
    { path: 'gone', delete: true, baseSha: 'old' },
  ] });
  assert.deepEqual(result, { conflicts: [{ path, sha: 'original' }, { path: 'gone', sha: null }] });
  assert.equal(stats.writes, 0);
});

test('retry preserves a concurrent edit and checks base ids again', async () => {
  const { site, stats, move, onRef } = fakeGitHub();
  onRef(() => move('main', 'web/other', 'ok'));
  assert.ok((await site.commit(input)).commit);
  assert.equal(stats.patches, 2);
  assert.ok(await site.read('other'));
  const baseSha = (await site.read(path))!.sha;
  onRef(() => move('main', 'web/index.html', 'new'));
  const result = await site.commit({ ...input, changes: [{ path, baseSha, delete: true }] });
  assert.deepEqual(result.conflicts, [{ path, sha: (await site.read(path))!.sha }]);
});

test('undo restores modifications, additions and deletions', async () => {
  const { site } = fakeGitHub();
  const change = await site.commit(input);
  assert.ok((await site.revert(change.commit!, author)).commit);
  assert.equal((await site.read(path))!.sha, 'original');
  assert.equal(await site.read('img/a.bin'), null);
  assert.equal((await site.history({ limit: 1 }))[0].message, 'Undo: Publish');
  const deletion = await site.commit({ ...input, changes: [{ path, delete: true }] });
  assert.equal(await site.read(path), null);
  assert.ok((await site.revert(deletion.commit!, author)).commit);
  assert.equal((await site.read(path))!.sha, 'original');
});

test('undo refuses a changed file without writing', async () => {
  const { site, stats, move } = fakeGitHub();
  const change = await site.commit(input);
  move('main', 'web/index.html', 'Later');
  const writes = stats.writes;
  assert.deepEqual(await site.revert(change.commit!, author), { conflict: true });
  assert.equal(stats.writes, writes);
});

test('state creates an orphan, skips unchanged values and retries using latest value', async () => {
  const { state, stats, refs, commits, snapshot, onRef, move } = fakeGitHub();
  const key = 'team-a/user_1';
  await assert.rejects(state.get('../bad'), /key/);
  assert.equal(await state.get(key), null);
  assert.equal(await state.update(key, () => undefined), null);
  assert.equal(stats.writes, 0);
  assert.equal(await state.update(key, () => 1), 1);
  const id = refs.get('state')!;
  assert.deepEqual(commits.get(id)!.parents, []);
  assert.deepEqual([...snapshot(id).keys()], [key + '.json']);
  assert.equal(await state.get(key), 1);
  const seen: (number | null)[] = [];
  onRef(() => move('state', key + '.json', '5'));
  assert.equal(await state.update<number>(key, current => {
    seen.push(current);
    return (current ?? 0) + 1;
  }), 6);
  assert.deepEqual(seen, [1, 5]);
  assert.equal(await state.update(key, () => undefined), 6);
  assert.equal(refs.get('main'), 'initial');
});

test('state retries when another writer creates the branch first', async () => {
  const { state, onRef, move } = fakeGitHub();
  onRef(() => move('state', 'count.json', '9'));
  assert.equal(await state.update<number>('count', n => (n ?? 0) + 1), 10);
});
