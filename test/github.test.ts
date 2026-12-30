import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { planSetup, applySetup } from '../src/cli/setup.ts';
import { verifyDeployment } from '../src/cli/verify.ts';
import { randomUUID } from 'node:crypto';
import { createAdmin } from '../src/core.ts';
import { gzipSync } from 'node:zlib';
import { createGitHubStorage, githubClient } from '../src/server/storage/github.ts';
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

type Intercept = (path: string, init: RequestInit) => Response | Promise<Response> | undefined;

function fakeGitHub(extra: { timeout?: number } = {}) {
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
  let intercept: Intercept | undefined;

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
    const early = intercept?.(path, init!);
    if (early) return early;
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
      if (path.startsWith('/compare/')) {
        const [from, branch] = id.split('...');
        if (!commits.has(from)) return json({ message: 'Not Found' }, 404);
        let sha: string | undefined = refs.get(branch);
        const head = sha;
        while (sha && sha !== from) sha = commits.get(sha)!.parents[0];
        return json({ status: !sha ? 'diverged' : sha === head ? 'identical' : 'ahead' });
      }
      if (path.startsWith('/commits/')) {
        const commit = commits.get(id);
        if (!commit) return json({ message: 'Unknown commit' }, 404);
        return json({ sha: id, commit, files: diff(id), parents: commit.parents.map(sha => ({ sha })) });
      }
    } else {
      stats.writes++;
      const sha = randomUUID().replace(/-/g, '');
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
    const id = randomUUID().replace(/-/g, '');
    blobs.set(id, Buffer.from(content));
    tree.set(path, id);
    trees.set(id, tree);
    commits.set(id, { ...commits.get('initial')!, parents: parent ? [parent] : [], tree: id });
    refs.set(branch, id);
  }

  const opts = { repo: 'example/site', token: 'test', apiUrl, fetch: fake, ...extra };
  const site = createGitHubStorage({ ...opts, branch: 'main', root: 'web' });
  const state = createBranchState({ ...opts, branch: 'state' });
  return {
    site, state, stats, refs, snapshot, commits, move, blobs, fake,
    onRef(fn: () => void) { race = fn; },
    /** Answer some requests in place of the double, to play a GitHub that is failing. */
    answer(fn: Intercept | undefined) { intercept = fn; },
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

// ---------------------------------------------------------------- when GitHub or the saved data fails

/** The admin over the offline double, with an owner signed in. */
async function adminOn(fake: ReturnType<typeof fakeGitHub>) {
  const app = createAdmin({ basePath: '/pagemancer' }, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage: fake.site, state: fake.state });
  const call = async (method: string, op: string, body?: unknown, session?: string) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method, headers: { 'x-site-admin': '1', ...(session ? { authorization: 'Bearer ' + session } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { app, call };
}

const SITE_BRANCH = '/git/ref/heads/main';

test('each way GitHub can fail gets its own plain message, and none of GitHub\'s own words', async () => {
  const fake = fakeGitHub();
  const { app, call } = await adminOn(fake);
  const session = await app.auth.sessionFor(await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1'));
  const cases: [string, () => Response, number, string][] = [
    ['an expired key', () => Response.json({ message: 'Bad credentials' }, { status: 401 }), 502,
      "GitHub no longer accepts this site's access key. Ask your developer to renew it."],
    ['the hourly limit', () => Response.json({ message: 'API rate limit exceeded for installation' }, { status: 403, headers: { 'x-ratelimit-remaining': '0' } }), 503,
      'GitHub is limiting requests from this site right now. Try again in a few minutes.'],
    ['a short-term limit', () => Response.json({ message: 'You have exceeded a secondary rate limit' }, { status: 403, headers: { 'retry-after': '60' } }), 503,
      'GitHub is limiting requests from this site right now. Try again in a few minutes.'],
    ['too many requests', () => Response.json({ message: 'Slow down' }, { status: 429, headers: { 'retry-after': '5' } }), 503,
      'GitHub is limiting requests from this site right now. Try again in a few minutes.'],
    ['a key that may not do this', () => Response.json({ message: 'Resource not accessible by personal access token' }, { status: 403 }), 502,
      "GitHub refused this change. Ask your developer to check what the site's access key is allowed to do."],
    ['a missing branch', () => Response.json({ message: 'Not Found' }, { status: 404 }), 502,
      "GitHub can't find this site's repository or branch. Ask your developer to check the editor's settings."],
    ['an outage', () => Response.json({ message: 'Server Error' }, { status: 500 }), 503,
      "GitHub isn't answering right now. Nothing was lost. Try again in a minute."],
    ['a bad gateway', () => new Response('<html>502 Bad Gateway</html>', { status: 502 }), 503,
      "GitHub isn't answering right now. Nothing was lost. Try again in a minute."],
    ['no network', () => { throw new TypeError('fetch failed: getaddrinfo ENOTFOUND api.github.com'); }, 503,
      "GitHub isn't answering right now. Nothing was lost. Try again in a minute."],
    ['an answer nobody expected', () => Response.json({ message: 'Validation Failed' }, { status: 422 }), 502,
      'GitHub could not save that. Try again in a minute, and if it keeps happening ask your developer.'],
  ];
  for (const [name, answer, status, message] of cases) {
    await fake.site.sync();
    fake.answer(path => (path === SITE_BRANCH ? answer() : undefined));
    const r = await call('GET', 'site', undefined, session);
    assert.equal(r.status, status, name);
    assert.deepEqual(r.body, { error: message }, name);
  }
  fake.answer(undefined);
  await fake.site.sync();
  assert.equal((await call('GET', 'site', undefined, session)).status, 200);
});

test('a connection that hangs ends with a message, and reading is tried once more', async t => {
  // A real connection keeps the process alive while it waits. The double has none, so a timer stands in for it.
  const open = setInterval(() => undefined, 1000);
  t.after(() => clearInterval(open));
  const fake = fakeGitHub({ timeout: 40 });
  const { app, call } = await adminOn(fake);
  const session = await app.auth.sessionFor(await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1'));
  let hung = 0;
  fake.answer((path, init) => {
    if (path !== SITE_BRANCH) return undefined;
    hung++;
    return new Promise<Response>((_, fail) => init.signal!.addEventListener('abort', () => fail(init.signal!.reason)));
  });
  const started = Date.now();
  const r = await call('GET', 'site', undefined, session);
  assert.equal(r.status, 503);
  assert.equal(r.body.error, "GitHub isn't answering right now. Nothing was lost. Try again in a minute.");
  assert.equal(hung, 2);
  assert.ok(Date.now() - started < 5000, 'the wait is bounded');

  // One bad answer while reading is passed over.
  let bad = 1;
  await fake.site.sync();
  fake.answer(path => (path === SITE_BRANCH && bad-- > 0 ? new Response('busy', { status: 503 }) : undefined));
  assert.equal((await call('GET', 'site', undefined, session)).status, 200);

  // A write is sent once only: the first try may have gone through.
  let writes = 0;
  fake.answer((path, init) => {
    if (init.method === 'GET' || path !== '/git/blobs') return undefined;
    writes++;
    return new Response('busy', { status: 503 });
  });
  await assert.rejects(fake.site.commit({ ...input, changes: [input.changes[0]] }), { status: 503 });
  assert.equal(writes, 1);
});

/** An answer whose first lines arrive and whose content then stops, as a dropped connection leaves it. */
function cutShort(start: string): Response {
  let sent = false;
  return new Response(new ReadableStream<Uint8Array>({
    pull(stream) {
      if (sent) return stream.error(new Error('connection reset'));
      sent = true;
      stream.enqueue(new TextEncoder().encode(start));
    },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('an answer that breaks off while it is read is asked for once more when reading, never when writing', async () => {
  const fake = fakeGitHub();
  const { app, call } = await adminOn(fake);
  const session = await app.auth.sessionFor(await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1'));
  await fake.site.sync();
  let asked = 0;
  fake.answer(path => (path === SITE_BRANCH && asked++ === 0 ? cutShort('{"object":{"sh') : undefined));
  const r = await call('GET', 'site', undefined, session);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(asked, 2, 'the broken answer was asked for a second time');

  // Twice in a row is told to the person, in the same words as no answer at all.
  await fake.site.sync();
  asked = 0;
  fake.answer(path => (path === SITE_BRANCH ? (asked++, cutShort('{"object":{"sh')) : undefined));
  const twice = await call('GET', 'site', undefined, session);
  assert.equal(twice.status, 503);
  assert.equal(twice.body.error, "GitHub isn't answering right now. Nothing was lost. Try again in a minute.");
  assert.equal(asked, 2);

  // The whole-site download is read the same way.
  const tar = Buffer.alloc(512 * 4);
  tar.write('site-abc123/index.html', 0);
  tar.write('00000000005\0', 124);
  tar.write('0', 156);
  tar.write('Hello', 512);
  let downloads = 0;
  const client = githubClient({ repo: 'example/site', branch: 'main', token: 'test', apiUrl: 'https://fake.invalid/api/v3', fetch: (async () => (downloads++ === 0 ? cutShort('\x1f\x8b') : new Response(gzipSync(tar)))) as typeof fetch });
  assert.deepEqual([...await client.archive('abc123')], [['index.html', Buffer.from('Hello')]]);
  assert.equal(downloads, 2);

  // A write is sent once only: the first try may have gone through.
  let writes = 0;
  fake.answer((path, init) => {
    if (init.method === 'GET' || path !== '/git/blobs') return undefined;
    writes++;
    return cutShort('{"sh');
  });
  await assert.rejects(fake.site.commit({ ...input, changes: [input.changes[0]] }), { status: 0 });
  assert.equal(writes, 1);
});

test('a whole-site download that arrives cut short or damaged is asked for once more, then counts as no answer', async () => {
  const tar = Buffer.alloc(512 * 4);
  tar.write('site-abc123/index.html', 0);
  tar.write('00000000005\0', 124);
  tar.write('0', 156);
  tar.write('Hello', 512);
  const whole = gzipSync(tar);
  // The answer itself is complete, with status 200. What it carries is not.
  const damaged: [string, Buffer][] = [['cut short', whole.subarray(0, whole.length - 12)], ['not an archive', Buffer.from('<html>busy</html>')]];
  for (const [what, body] of damaged) {
    let downloads = 0;
    const once = githubClient({ repo: 'example/site', branch: 'main', token: 'test', apiUrl: 'https://fake.invalid/api/v3', fetch: (async () => new Response(new Uint8Array(downloads++ === 0 ? body : whole))) as typeof fetch });
    assert.deepEqual([...await once.archive('abc123')], [['index.html', Buffer.from('Hello')]], what);
    assert.equal(downloads, 2, what + ': asked for a second time');

    downloads = 0;
    const always = githubClient({ repo: 'example/site', branch: 'main', token: 'test', apiUrl: 'https://fake.invalid/api/v3', fetch: (async () => (downloads++, new Response(new Uint8Array(body)))) as typeof fetch });
    // Status 0 is what the admin answers with "GitHub isn't answering right now. Nothing was lost. Try again in a minute."
    await assert.rejects(always.archive('abc123'), { status: 0 }, what);
    assert.equal(downloads, 2, what + ': two tries, no more');
  }
});

for (const [name, damage] of [['cut short', '[{"id":"a","email":"owner@exa'], ['emptied', 'null'], ['the wrong kind', '{}']] as const) {
  test(`sign-ins kept on a branch that are ${name} stop sign-in and are never replaced by a first-time setup`, async () => {
    const fake = fakeGitHub();
    const { app, call } = await adminOn(fake);
    await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
    fake.move('state', 'users.json', damage);
    const saved = fake.refs.get('state');
    const writes = fake.stats.writes;
    const message = "The saved sign-ins on this site can't be read, so nobody can sign in. Ask your developer to check the editor's data.";
    const boot = await call('GET', 'boot');
    assert.equal(boot.status, 503);
    assert.deepEqual(boot.body, { error: message });
    const setup = await call('POST', 'setup', { code: 'the-setup-code', email: 'new@example.invalid', name: 'New', password: 'another-password-1' });
    assert.equal(setup.status, 503);
    assert.deepEqual(setup.body, { error: message });
    assert.equal(fake.refs.get('state'), saved);
    assert.equal(fake.stats.writes, writes);
    assert.equal(fake.blobs.get(fake.snapshot(saved).get('users.json')!)!.toString(), damage);
  });
}

test('damaged requests on a branch say so while sign-in still works', async () => {
  const fake = fakeGitHub();
  const { app, call } = await adminOn(fake);
  await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  fake.move('state', 'requests.json', '{"oops":');
  const login = await call('POST', 'login', { email: 'owner@example.invalid', password: 'right-password-1' });
  assert.equal(login.status, 200);
  const session = await app.auth.sessionFor((await app.auth.users())[0]);
  const list = await call('GET', 'requests', undefined, session);
  assert.equal(list.status, 503);
  assert.deepEqual(list.body, { error: "The saved requests on this site can't be read right now. Ask your developer to check the editor's data." });
  assert.equal((await call('GET', 'boot', undefined, session)).body.needsSetup, false);
});

// ---------------------------------------------------------------- 0.8.2

test('the files of one commit come from GitHub by its exact id, and only for a commit the branch holds', async () => {
  const fake = fakeGitHub();
  const { commit } = await fake.site.commit(input);
  assert.deepEqual(await fake.site.filesOf!(commit!), [{ path, status: 'modified' }, { path: 'img/a.bin', status: 'added' }]);
  fake.move('main', 'server/code.js', 'let a = 1;');
  assert.deepEqual(await fake.site.filesOf!(fake.refs.get('main')!), [{ path: '../server/code.js', status: 'added' }]);
  fake.move('side', 'web/index.html', 'On another branch');
  assert.deepEqual(await fake.site.filesOf!(fake.refs.get('side')!), []);
  assert.deepEqual(await fake.site.filesOf!('f'.repeat(40)), []);
  fake.answer(p => (p === '/commits/' + commit ? Response.json({ sha: commit, commit: fake.commits.get(commit!), parents: [{ sha: 'initial' }], files: [{ filename: 'web/new.html', previous_filename: 'code.js', status: 'renamed' }] }) : undefined));
  assert.deepEqual(await fake.site.filesOf!(commit!), [{ path: '../code.js', status: 'removed' }, { path: 'new.html', status: 'added' }]);
});

test('control characters in a note or a name are not stored on GitHub', async () => {
  const fake = fakeGitHub();
  const { commit } = await fake.site.commit({ ...input, message: 'One\x1e\x1f\n\ttwo\r', author: { name: 'Pat\x1f\n', email: author.email } });
  assert.equal(fake.commits.get(commit!)!.message, 'One\n\ttwo\n\nSite-Admin: ' + author.email);
  assert.equal(fake.commits.get(commit!)!.author.name, 'Pat');
});

test('sign-ins are refused on a public repository even when their branch is already there, and a private answer is asked for once', async () => {
  const fake = fakeGitHub();
  fake.move('state', 'users.json', '[]');
  let asked = 0;
  let open = true;
  fake.answer(p => (p === '' ? (asked++, Response.json({ private: !open })) : undefined));
  await assert.rejects(fake.state.update('requests', () => []), { status: 409, message: /is public on GitHub/ });
  assert.equal(fake.stats.writes, 0);
  open = false;
  await fake.state.update('requests', () => []);
  await fake.state.update('requests', () => []);
  assert.equal(asked, 2, 'once while public, once while private');
});

// Run each generated function, with only the provider transport replaced. No public host or token.
for (const host of ['vercel', 'netlify', 'cloudflare'] as const) {
  test(host + ' generated install, sign-in, publish, history, undo and private access', async t => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-host-'));
    t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
    const before = '<!doctype html><html><head><title>Parks</title></head><body><h1>Three parks</h1></body></html>';
    writeFileSync(join(dir, 'index.html'), before);
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    const options = { host, repo: 'example/site', branch: 'main' };
    const plan = await planSetup(dir, options);
    assert.deepEqual(plan.blockers, []);
    applySetup(plan);
    assert.deepEqual(applySetup(await planSetup(dir, options)), []);
    const handler = await import(pathToFileURL(join(dir, plan.files[1].path)).href);
    const git = fakeGitHub();
    git.move('main', 'index.html', before);
    const vars = { SITE_ADMIN_SECRET: randomUUID(), SITE_ADMIN_GITHUB_TOKEN: 'test', SITE_ADMIN_SETUP_CODE: randomUUID() };
    const env = { ...process.env };
    const native = globalThis.fetch;
    t.after(() => { process.env = env; globalThis.fetch = native; });
    Object.assign(process.env, vars);
    globalThis.fetch = (url, init) => {
      const prefix = 'https://api.github.com/repos/example/site';
      assert.ok(String(url).startsWith(prefix));
      return git.fake(String(url).replace(prefix, 'https://fake.invalid/api/v3/repos/example/site'), init);
    };
    const server = createServer((req, res) => { void handler.default(req, res); });
    // Vercel's CLI requires account access even for dev. Keep that path local.
    const tool = host === 'vercel' ? undefined : process.env['PAGEMANCER_TEST_' + host.toUpperCase()];
    let origin = 'https://parks.example.org';
    if (tool) {
      // Exercise the host's actual local router. Only the storage URL points to the test double.
      const remote = createServer(async (req, res) => {
        const parts: Buffer[] = [];
        for await (const part of req) parts.push(part);
        const body = Buffer.concat(parts).toString() || undefined;
        const reply = await git.fake('https://fake.invalid/api/v3' + req.url, {
          method: req.method, headers: req.headers as Record<string, string>, body,
        });
        res.writeHead(reply.status, { 'content-type': 'application/json' });
        res.end(await reply.text());
      });
      await new Promise<void>(ok => remote.listen(0, '127.0.0.1', ok));
      t.after(() => { remote.close(); });
      const addr = remote.address();
      assert.ok(addr && typeof addr !== 'string');
      const entry = join(dir, plan.files[1].path);
      const source = readFileSync(entry, 'utf8');
      const apiUrl = 'http://127.0.0.1:' + addr.port;
      assert.ok(source.includes('"type": "github"'));
      writeFileSync(entry, source.replace('"type": "github"', '"type": "github", "apiUrl": "' + apiUrl + '"'));
      const port = '4789';
      origin = 'http://127.0.0.1:' + port;
      mkdirSync(join(dir, 'site'));
      writeFileSync(join(dir, 'site/index.html'), before);
      if (host === 'netlify') writeFileSync(join(dir, 'netlify.toml'), '[build]\npublish="site"\nfunctions="netlify/functions"\n[dev]\nframework="#static"\nautoLaunch=false\n');
      if (host === 'cloudflare') writeFileSync(join(dir, '.dev.vars'), Object.entries(vars).map(([k,v])=>k+'='+v).join('\n'));
      const args = host === 'netlify' ? ['dev', '--offline', '--internal-disable-edge-functions', '--port', port] :
        ['pages', 'dev', 'site', '--port', port, '--ip', '127.0.0.1', '--compatibility-flag', 'nodejs_compat', '--compatibility-date', '2026-01-01'];
      const child = spawn(tool, args, { cwd: dir, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = (output + chunk).slice(-1400); });
      t.after(async () => {
        if (!child.pid) return;
        try { process.kill(-child.pid, 'SIGTERM'); } catch {}
        await new Promise(ok => setTimeout(ok, 600));
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
      });
      let ready = false;
      for (let n = 0; n < 120 && child.exitCode === null; n++) {
        ready = await native(origin + '/').then(r => r.ok, () => false);
        if (ready) break;
        await new Promise(ok => setTimeout(ok, 250));
      }
      if (!ready) throw new Error(host + ' did not start: ' + Object.values(vars).reduce((s,v) => s.replaceAll(v,'[hidden]'),output));
    }
    let local = '';
    if (!tool && host === 'vercel') {
      await new Promise<void>(ok => server.listen(0, '127.0.0.1', ok));
      t.after(() => { server.close(); });
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      local = 'http://127.0.0.1:' + addr.port;
    }
    async function send(url: string, init?: RequestInit): Promise<Response> {
      if (tool) return native(url, init);
      if (host === 'vercel') {
        const u = new URL(url);
        const routes = JSON.parse(readFileSync(join(dir, 'vercel.json'), 'utf8')).rewrites as { source: string; destination: string }[];
        const rule = routes.find(r => r.source === u.pathname || (r.source.endsWith('/:path*') && u.pathname.startsWith(r.source.slice(0, -6))));
        assert.ok(rule, 'no Vercel rewrite for ' + u.pathname);
        const target = new URL(rule.destination.replace(':path*', u.pathname.slice('/pagemancer/'.length)), local);
        assert.equal(target.pathname, '/api/site-admin');
        for (const [key, value] of u.searchParams) target.searchParams.append(key, value);
        const headers = new Headers(init?.headers);
        headers.set('x-forwarded-host', new URL(origin).host);
        headers.set('x-forwarded-proto', 'https');
        return native(target, { ...init, headers });
      }
      const request = new Request(url, init);
      return host === 'netlify' ? handler.default(request) : handler.onRequest({ request, env: vars });
    }
    const api = (name: string, data?: object, cookie = '') => send(origin + '/pagemancer/api/' + name, {
      method: data ? 'POST' : 'GET', headers: { 'x-site-admin': '1', 'content-type': 'application/json', cookie, origin },
      body: JSON.stringify(data),
    });
    const verify = () => verifyDeployment(origin, '/pagemancer', (url, init) => send(String(url), init));
    await assert.rejects(verify(), /first owner/);
    const owner = await api('setup', { ...author, code: vars.SITE_ADMIN_SETUP_CODE, password: randomUUID() });
    assert.equal(owner.status, 200, await owner.text());
    const cookie = owner.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await verify()).address, origin + '/pagemancer');
    const read = async () => (await (await api('file?path=index.html', undefined, cookie)).json());
    const file = await read();
    assert.equal(file.content, before);
    const after = before.replace('Three parks', 'National parks');
    const result = await api('publish', { message: 'Change heading', changes: [{ path: 'index.html', content: after, baseSha: file.sha }] }, cookie);
    assert.equal(result.status, 200, await result.text());
    assert.equal((await read()).content, after);
    const history = await (await api('history', undefined, cookie)).json();
    assert.equal(history.commits[0].id, git.refs.get('main'));
    const undo = await api('revert', { id: history.commits[0].id }, cookie);
    assert.equal(undo.status, 200, await undo.text());
    assert.equal((await read()).content, before);
    assert.equal((await api('site')).status, 401);
  });
}
