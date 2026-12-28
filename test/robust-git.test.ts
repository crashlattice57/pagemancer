/** The site's folder and its Git history when things go wrong: clashes, a busy repository, a remote that is away. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, promises as fs, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../src/core.ts';
import { createFileState } from '../src/server/state/file.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

// A server with no Git name or email set up anywhere, and one that will not make them up.
// The settings file is an empty one, because Git for Windows cannot open the null device under the name Node gives it.
const NO_SETTINGS = mkdtempSync(join(tmpdir(), 'pm-no-settings-'));
writeFileSync(join(NO_SETTINGS, 'gitconfig'), '');
test.after(() => rmSync(NO_SETTINGS, { recursive: true, force: true }));
process.env.GIT_CONFIG_GLOBAL = join(NO_SETTINGS, 'gitconfig');
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CONFIG_COUNT = '1';
process.env.GIT_CONFIG_KEY_0 = 'user.useConfigOnly';
process.env.GIT_CONFIG_VALUE_0 = 'true';

const author = { name: 'Site Owner', email: 'owner@example.invalid' };
const UNFINISHED = "This site's files are in the middle of a merge that a developer started. Nothing was published. Ask your developer to finish it.";
const HOME = 'Welcome to the shop\nOpen every day\nFind us in town\n';
/** The note, kept inside the repository's own Git folder, that a publish or an undo is saved here and not sent yet. */
const UNSENT = 'pagemancer-unsent';
const STAGED = "This site's files have changes a developer has staged but not finished. Nothing was undone. Ask your developer to commit or unstage them.";

/** Git as a developer would run it by hand. */
function dev(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=Dev', '-c', 'user.email=dev@example.invalid', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function tryDev(cwd: string, ...args: string[]): boolean {
  try {
    dev(cwd, ...args);
    return true;
  } catch {
    return false;
  }
}

async function put(dir: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    await fs.mkdir(dirname(join(dir, path)), { recursive: true });
    await fs.writeFile(join(dir, path), content);
  }
}

const read = (dir: string, path: string) => fs.readFile(join(dir, path), 'utf8');

/** A folder with a site in it and one commit. */
async function repo(t: any, files: Record<string, string> = { 'index.html': HOME }): Promise<string> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await put(dir, files);
  dev(dir, 'init', '-q', '-b', 'main');
  dev(dir, 'add', '-A');
  dev(dir, 'commit', '-q', '-m', 'The site as it is today');
  return dir;
}

/** The publishing branch on a remote, the admin's checkout of it, and a developer's checkout. */
async function world(t: any, files: Record<string, string> = { 'index.html': HOME, 'about.html': 'About us\n' }) {
  const root = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const site = join(root, 'site');
  const desk = join(root, 'desk');
  dev(root, 'init', '-q', '--bare', '-b', 'main', origin);
  await fs.mkdir(site);
  await put(site, files);
  dev(site, 'init', '-q', '-b', 'main');
  dev(site, 'add', '-A');
  dev(site, 'commit', '-q', '-m', 'The site as it is today');
  dev(site, 'push', '-q', origin, 'main');
  dev(root, 'clone', '-q', origin, desk);
  const away = origin + '.away';
  return {
    root, origin, site, desk,
    storage: createLocalStorage({ dir: site, remote: origin, branch: 'main' }),
    /** The developer changes a file and pushes it. */
    async developer(path: string, content: string) {
      dev(desk, 'pull', '-q', '--rebase', origin, 'main');
      await put(desk, { [path]: content });
      dev(desk, 'add', '-A');
      dev(desk, 'commit', '-q', '-m', 'Developer change to ' + path);
      dev(desk, 'push', '-q', origin, 'main');
    },
    unplug: () => fs.rename(origin, away),
    plug: () => fs.rename(away, origin),
    remoteHead: () => dev(origin, 'rev-parse', 'refs/heads/main').trim(),
    remoteFile: (path: string) => dev(origin, 'show', 'main:' + path),
    head: () => dev(site, 'rev-parse', 'HEAD').trim(),
  };
}

/** Nothing half-merged is left in the admin's checkout. */
async function assertSettled(site: string): Promise<void> {
  const gitDir = join(site, '.git');
  for (const name of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD']) {
    assert.equal(existsSync(join(gitDir, name)), false, name + ' was left behind');
  }
  assert.equal(dev(site, 'ls-files', '-u'), '', 'files were left unmerged');
  for (const path of dev(site, 'ls-files').split('\n').filter(Boolean)) {
    assert.doesNotMatch(await read(site, path), /^(<<<<<<<|>>>>>>>|=======$)/m, path + ' holds merge markers');
    assert.doesNotMatch(dev(site, 'show', 'HEAD:' + path), /^(<<<<<<<|>>>>>>>)/m, path + ' was committed with merge markers');
  }
}

/** Let the next sync run now. It is limited to once every 20 seconds. */
function later(t: any): void {
  const real = Date.now;
  const jump = (later.jumps += 60_000);
  Date.now = () => real() + jump;
  t.after(() => {
    Date.now = real;
  });
}
later.jumps = 0;

/** The admin over a storage, with an owner and an editor signed in. */
async function admin(t: any, storage: ReturnType<typeof createLocalStorage>, settings: Record<string, unknown> = {}) {
  const data = await fs.mkdtemp(join(tmpdir(), 'pm-robust-data-'));
  t.after(() => fs.rm(data, { recursive: true, force: true }));
  const app = createAdmin({ basePath: '/pagemancer', ...settings }, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(data) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const editor = (await app.auth.useLink(invite.token, 'other-password-1'))!;
  const call = async (method: string, op: string, data: unknown, user: any = owner) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method, headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: method === 'GET' ? undefined : JSON.stringify(data),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { app, owner, editor, post: (op: string, data: unknown, user?: any) => call('POST', op, data, user), get: (op: string, user?: any) => call('GET', op, undefined, user) };
}

// ---------------------------------------------------------------- A1

test('a sync that meets a clash leaves no half-merged page here, in history or on the remote', async t => {
  const w = await world(t);
  await w.developer('index.html', HOME.replace('Welcome to the shop', 'Welcome to our shop'));
  // The same line is changed on the server outside the admin.
  await put(w.site, { 'index.html': HOME.replace('Welcome to the shop', 'Welcome, come in') });
  await w.storage.sync();
  await assertSettled(w.site);
  assert.equal(await read(w.site, 'index.html'), HOME.replace('Welcome to the shop', 'Welcome, come in'), 'the change made here is kept as it was');
  await w.storage.history({ limit: 10 });
  const about = await w.storage.read('about.html');
  const done = await w.storage.commit({ message: 'Edit about', author, changes: [{ path: 'about.html', content: 'About the shop\n', baseSha: about!.sha }] });
  assert.ok(done.commit);
  assert.equal(done.notSent, 'developer', 'the line changed here by hand is not pushed along with the publish');
  assert.equal(w.storage.notSent!(), true);
  await assertSettled(w.site);
  assert.equal(w.remoteFile('index.html'), HOME.replace('Welcome to the shop', 'Welcome to our shop'), 'the remote holds the developer change and nothing else');
  assert.doesNotMatch(dev(w.site, 'log', '--format=%s'), /Code update[\s\S]*Code update/, 'the clash was not committed as a second code update');
});

test('a rebase a developer left unfinished is not touched by History, sync, publish or undo', async t => {
  const w = await world(t);
  const first = await w.storage.commit({ message: 'Edit about', author, changes: [{ path: 'about.html', content: 'About the shop\n' }] });
  await w.developer('index.html', HOME.replace('Open every day', 'Open on weekdays'));
  await put(w.site, { 'index.html': HOME.replace('Open every day', 'Open at weekends') });
  dev(w.site, 'commit', '-q', '-am', 'Change the hours by hand');
  assert.equal(tryDev(w.site, 'pull', '-q', '--rebase', w.origin, 'main'), false, 'the pull by hand stops on the clash');
  const state = async () => ({
    page: await read(w.site, 'index.html'),
    head: w.head(),
    index: dev(w.site, 'ls-files', '-s'),
    status: dev(w.site, 'status', '--porcelain'),
    todo: await fs.readFile(join(w.site, '.git/rebase-merge/git-rebase-todo'), 'utf8'),
    done: await fs.readFile(join(w.site, '.git/rebase-merge/done'), 'utf8'),
    stopped: await fs.readFile(join(w.site, '.git/rebase-merge/stopped-sha'), 'utf8'),
  });
  const before = await state();
  assert.match(before.page, /^<<<<<<< /m);

  assert.ok((await w.storage.history({ limit: 10 })).length >= 2, 'History still opens');
  assert.equal(await w.storage.sync(), undefined);
  await assert.rejects(w.storage.commit({ message: 'Edit', author, changes: [{ path: 'about.html', content: 'Another\n' }] }), { status: 409, message: UNFINISHED });
  await assert.rejects(w.storage.revert(first.commit!, author), { status: 409, message: UNFINISHED });
  assert.deepEqual(await state(), before);
  assert.equal(await read(w.site, 'about.html'), 'About the shop\n', 'the refused publish wrote nothing');
});

test('an undo a developer left unfinished is not committed as a code update', async t => {
  const dir = await repo(t);
  await put(dir, { 'index.html': HOME.replace('Open every day', 'Open on weekdays') });
  dev(dir, 'commit', '-q', '-am', 'Weekdays');
  const weekdays = dev(dir, 'rev-parse', 'HEAD').trim();
  await put(dir, { 'index.html': HOME.replace('Open every day', 'Open at weekends') });
  dev(dir, 'commit', '-q', '-am', 'Weekends');
  assert.equal(tryDev(dir, 'revert', '--no-commit', weekdays), false, 'the undo by hand stops on the clash');
  const head = dev(dir, 'rev-parse', 'HEAD').trim();
  const page = await read(dir, 'index.html');
  const unmerged = dev(dir, 'ls-files', '-u');
  assert.notEqual(unmerged, '');

  const storage = createLocalStorage({ dir });
  assert.equal((await storage.history({ limit: 10 }))[0].message, 'Weekends');
  assert.equal(dev(dir, 'rev-parse', 'HEAD').trim(), head);
  assert.equal(await read(dir, 'index.html'), page);
  assert.equal(dev(dir, 'ls-files', '-u'), unmerged);
  assert.ok(existsSync(join(dir, '.git/REVERT_HEAD')));
});

// ---------------------------------------------------------------- A4

test('a publish Git cannot take puts every file back, and the same publish works once Git is free', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'about.html': 'About us\n' });
  const storage = createLocalStorage({ dir });
  const s = await admin(t, storage);
  const lock = join(dir, '.git/index.lock');
  await fs.writeFile(lock, '');
  const request = { message: 'Change two pages and add one', changes: [
    { path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: (await storage.read('index.html'))!.sha },
    { path: 'about.html', delete: true, baseSha: (await storage.read('about.html'))!.sha },
    { path: 'news.html', content: '<title>News</title><p>New this week</p>\n', baseSha: null },
  ] };
  const refused = await s.post('publish', request);
  assert.equal(refused.status, 503);
  assert.equal(refused.body.error, "The site's files are busy with another job. Wait a minute and publish again.");
  assert.equal(await read(dir, 'index.html'), HOME);
  assert.equal(await read(dir, 'about.html'), 'About us\n');
  assert.equal(existsSync(join(dir, 'news.html')), false);
  await fs.rm(lock);
  assert.equal(dev(dir, 'status', '--porcelain'), '', 'nothing from the attempt is staged or left over');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['.git', 'about.html', 'index.html']);

  const done = await s.post('publish', request);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(await read(dir, 'index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  assert.equal(existsSync(join(dir, 'about.html')), false);
  assert.equal(dev(dir, 'status', '--porcelain'), '');
});

// ---------------------------------------------------------------- A5

test('a publish that meets a newer remote is put on top of it and sent', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  await w.developer('about.html', 'About us, by the developer\n');
  const home = await w.storage.read('index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal('notSent' in done.body, false);
  assert.equal(done.body.commit, w.head());
  assert.equal(w.remoteHead(), w.head());
  assert.equal(w.remoteFile('about.html'), 'About us, by the developer\n');
  assert.equal(w.remoteFile('index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  assert.equal(await read(w.site, 'about.html'), 'About us, by the developer\n');
  assert.equal((await s.get('site')).body.notSent, false);
  await assertSettled(w.site);
});

test('a publish that clashes with the remote is saved, says so, and can be sent again without a second commit', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  await w.developer('index.html', HOME.replace('Welcome to the shop', 'Welcome to our shop'));
  const home = await w.storage.read('index.html');
  const mine = HOME.replace('Welcome to the shop', 'Welcome, come in');
  const request = { message: 'Edit home', changes: [{ path: 'index.html', content: mine, baseSha: home!.sha }] };
  const done = await s.post('publish', request);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.notSent, 'conflict');
  assert.equal(done.body.commit, w.head());
  assert.equal(await read(w.site, 'index.html'), mine);
  await assertSettled(w.site);
  assert.equal(w.remoteFile('index.html'), HOME.replace('Welcome to the shop', 'Welcome to our shop'));
  assert.equal((await s.get('site')).body.notSent, true);

  const again = await s.post('publish', request);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.conflicts, undefined);
  assert.equal(again.body.commit, done.body.commit, 'the repeat made no second commit');
  assert.equal(again.body.notSent, 'conflict');
  await assertSettled(w.site);
});

test('with the remote away a publish is saved and not announced, then sent and announced by the next sync', async t => {
  const w = await world(t);
  const hooks: { event: string; remote: string; here: string }[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    hooks.push({ event: JSON.parse(init.body).event, remote: w.remoteHead(), here: w.head() });
    return new Response('ok');
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const s = await admin(t, w.storage, { webhook: 'https://hooks.example.invalid/rebuild' });
  await w.unplug();
  const home = await w.storage.read('index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.notSent, 'unreachable');
  assert.equal(await read(w.site, 'index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  later(t);
  assert.equal((await s.get('site')).body.notSent, true);
  assert.equal(hooks.length, 0, 'nothing is announced while the change has not reached the remote');

  await w.plug();
  later(t);
  assert.equal((await s.get('site')).body.notSent, true, 'opening the site sends nothing by itself');
  assert.equal((await s.post('sync', {})).status, 200);
  assert.equal((await s.get('site')).body.notSent, false);
  await new Promise(done => setTimeout(done, 20));
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].event, 'publish');
  assert.equal(hooks[0].remote, hooks[0].here, 'the announcement comes after the commit is on the remote');
  assert.equal(w.remoteHead(), done.body.commit);
});

test('undo answers the same way when it is saved but cannot be sent', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  const home = await w.storage.read('index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal('notSent' in done.body, false);
  await w.unplug();
  const undone = await s.post('revert', { id: done.body.commit });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(undone.body.notSent, 'unreachable');
  assert.equal(undone.body.commit, w.head());
  assert.equal(await read(w.site, 'index.html'), HOME);
});

test('deleting a page of a site built from code answers the same way when it cannot be sent', async t => {
  const w = await world(t, {
    'app/page.tsx': 'export default function Home() {\n  return <h1>Three Parks</h1>;\n}\n',
    'src/pages/visit.md': '---\ntitle: Plan a visit\n---\n\n# Before you go\n\nSave a map.\n',
  });
  const s = await admin(t, w.storage, { kind: 'source' });
  await w.unplug();
  const gone = await s.post('source/page-delete', { url: '/visit' });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
  assert.equal(gone.body.notSent, 'unreachable');
  assert.equal(gone.body.commit, w.head());
  assert.equal(existsSync(join(w.site, 'src/pages/visit.md')), false);
});

test('a first publish to an empty remote that was away goes out on the next sync', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const site = join(root, 'site');
  dev(root, 'init', '-q', '--bare', '-b', 'main', origin + '.away');
  const storage = createLocalStorage({ dir: site, remote: origin, branch: 'main' });
  const done = await storage.commit({ message: 'First page', author, changes: [{ path: 'index.html', content: HOME }] });
  assert.equal(done.notSent, 'unreachable');
  assert.equal(storage.notSent!(), true);
  assert.equal(existsSync(join(site, '.git', UNSENT)), true, 'the failed push is noted where a restart will find it');
  await fs.rename(origin + '.away', origin);
  assert.equal(((await storage.sync()) as any)?.caughtUp, true);
  assert.equal(storage.notSent!(), false);
  assert.equal(existsSync(join(site, '.git', UNSENT)), false);
  assert.equal(dev(origin, 'rev-parse', 'refs/heads/main').trim(), done.commit);
});

test('a commit left behind is sent by the first sync after a restart, to a remote given as a folder', async t => {
  const w = await world(t);
  await w.unplug();
  const home = await w.storage.read('index.html');
  const done = await w.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.notSent, 'unreachable');
  await w.plug();
  const restarted = createLocalStorage({ dir: w.site, remote: w.origin, branch: 'main' });
  assert.equal(restarted.notSent!(), true, 'a restart still knows a change is waiting');
  assert.equal(((await restarted.sync()) as any)?.caughtUp, true);
  assert.equal(restarted.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
  assert.equal(w.remoteHead(), done.commit);
  later(t);
  assert.equal(await restarted.sync(), undefined, 'with nothing left to send, sync says nothing');
});

test("a developer's unfinished or unsent work is never sent by opening History or looking for changes", async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  const sent = w.remoteHead();
  // Half-written edits to a tracked file, with no publish or undo waiting to be sent.
  await put(w.site, { 'about.html': 'About us, half rewritten\n' });
  assert.equal((await s.get('history')).status, 200);
  assert.equal(w.remoteHead(), sent, 'opening History sent nothing');
  later(t);
  assert.equal((await s.get('site')).body.notSent, false);
  assert.equal(w.remoteHead(), sent, 'loading the site sent nothing');
  // A commit the developer made by hand and has not pushed is theirs to send.
  await put(w.site, { 'index.html': HOME.replace('Open every day', 'Open most days') });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), sent);
  assert.equal(w.remoteFile('about.html'), 'About us\n');
  assert.equal(w.remoteFile('index.html'), HOME);
  assert.equal(w.storage.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
  assert.equal(await read(w.site, 'about.html'), 'About us, half rewritten\n', 'the files here are as the developer left them');
});

// ---------------------------------------------------------------- A6

test('sync brings in a developer change on a server with no Git name set up', async t => {
  const w = await world(t);
  await w.developer('about.html', 'About us, by the developer\n');
  await put(w.site, { 'index.html': HOME.replace('Find us in town', 'Find us by the river') });
  dev(w.site, 'commit', '-q', '-am', 'Edit made on the server');
  await w.storage.sync();
  await assertSettled(w.site);
  assert.equal(await read(w.site, 'about.html'), 'About us, by the developer\n');
  assert.equal(await read(w.site, 'index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  const log = dev(w.site, 'log', '--format=%s');
  assert.match(log, /Edit made on the server/);
  assert.match(log, /Developer change to about\.html/);
});

// ---------------------------------------------------------------- A7

test('a repository that will not open is reported, and no second one is started inside it', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const site = join(root, 'site');
  await put(root, { '.git/HEAD': 'not a repository\n', 'site/index.html': HOME });
  const storage = createLocalStorage({ dir: site });
  await assert.rejects(storage.commit({ message: 'Edit', author, changes: [{ path: 'index.html', content: 'Changed\n' }] }), /Git refused to open this site's folder: /);
  assert.equal(existsSync(join(site, '.git')), false);
  assert.equal(await read(site, 'index.html'), HOME);
});

test('publishing works when the site folder belongs to a different user from the one running the admin', async t => {
  const dir = await repo(t);
  process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER = '1';
  t.after(() => {
    delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
  });
  const storage = createLocalStorage({ dir: join(dir, 'pages') });
  const done = await storage.commit({ message: 'Add a page', author, changes: [{ path: 'new.html', content: 'New\n' }] });
  assert.ok(done.commit);
  assert.equal(existsSync(join(dir, 'pages/.git')), false);
  delete process.env.GIT_TEST_ASSUME_DIFFERENT_OWNER;
  assert.match(dev(dir, 'log', '-1', '--format=%s'), /Add a page/);
});

// ---------------------------------------------------------------- A10, A11, A13

test('undoing the same change twice says so and leaves nothing unfinished', async t => {
  const dir = await repo(t);
  const s = await admin(t, createLocalStorage({ dir }));
  const page = await s.get('file?path=index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: page.body.sha }] });
  assert.equal((await s.post('revert', { id: done.body.commit })).status, 200);
  const twice = await s.post('revert', { id: done.body.commit });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error, 'That change is already undone.');
  assert.equal(existsSync(join(dir, '.git/REVERT_HEAD')), false);
  assert.equal(await read(dir, 'index.html'), HOME);
  const next = await s.post('publish', { message: 'Edit again', changes: [{ path: 'index.html', content: HOME.replace('Open every day', 'Open most days'), baseSha: page.body.sha }] });
  assert.equal(next.status, 200, JSON.stringify(next.body));
});

test('a file name with an accent reads the same in History', async t => {
  const dir = await repo(t);
  const storage = createLocalStorage({ dir });
  await storage.commit({ message: 'Add the café page', author, changes: [{ path: 'café.html', content: '<h1>Café</h1>\n' }] });
  const [latest] = await storage.history({ limit: 1 });
  assert.deepEqual(latest.files, [{ path: 'café.html', status: 'added' }]);
  assert.deepEqual((await storage.history({ path: 'café.html', limit: 5 })).map(c => c.message), ['Add the café page']);
});

test('an undo that cannot be done leaves unsaved work elsewhere in the repository alone', async t => {
  const dir = await repo(t, { 'site/index.html': HOME, 'notes.txt': 'Notes\n' });
  const storage = createLocalStorage({ dir: join(dir, 'site') });
  const base = await storage.read('index.html');
  const first = await storage.commit({ message: 'Weekdays', author, changes: [{ path: 'index.html', content: HOME.replace('Open every day', 'Open on weekdays'), baseSha: base!.sha }] });
  await storage.commit({ message: 'Weekends', author, changes: [{ path: 'index.html', content: HOME.replace('Open every day', 'Open at weekends') }] });
  await put(dir, { 'notes.txt': 'Notes\nHalf-written work a developer has not committed\n', 'scratch.txt': 'Not tracked\n' });
  assert.deepEqual(await storage.revert(first.commit!, author), { conflict: true });
  assert.equal(await read(dir, 'notes.txt'), 'Notes\nHalf-written work a developer has not committed\n');
  assert.equal(await read(dir, 'scratch.txt'), 'Not tracked\n');
  assert.equal(await read(dir, 'site/index.html'), HOME.replace('Open every day', 'Open at weekends'));
  await assertSettled(dir);
});

test('an undo marker left behind by an older version does not block publishing', async t => {
  const dir = await repo(t);
  const s = await admin(t, createLocalStorage({ dir }));
  const page = await s.get('file?path=index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: page.body.sha }] });
  assert.equal(done.status, 200);
  // What 0.8.0 left after a second undo of the same change: the marker, with nothing staged and no clash.
  await fs.writeFile(join(dir, '.git/REVERT_HEAD'), done.body.commit + '\n');
  const now = await s.get('file?path=index.html');
  const next = await s.post('publish', { message: 'Edit again', changes: [{ path: 'index.html', content: now.body.content.replace('Open every day', 'Open most days'), baseSha: now.body.sha }] });
  assert.equal(next.status, 200, JSON.stringify(next.body));
  assert.equal(existsSync(join(dir, '.git/REVERT_HEAD')), false);
});

test('an undo is refused while a developer has changes staged, and takes none of them with it', async t => {
  const dir = await repo(t, { 'site/index.html': HOME, 'notes.txt': 'Notes\n' });
  const storage = createLocalStorage({ dir: join(dir, 'site') });
  const s = await admin(t, storage);
  const page = await s.get('file?path=index.html');
  const edited = HOME.replace('Find us in town', 'Find us by the river');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: edited, baseSha: page.body.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  // A developer stages a change outside the site folder and has not committed it.
  await put(dir, { 'notes.txt': 'Notes\nStaged, not committed\n' });
  dev(dir, 'add', 'notes.txt');
  const head = dev(dir, 'rev-parse', 'HEAD').trim();

  const refused = await s.post('revert', { id: done.body.commit });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, STAGED);
  assert.equal(dev(dir, 'rev-parse', 'HEAD').trim(), head, 'nothing was committed');
  assert.equal(dev(dir, 'diff', '--cached', '--name-only').trim(), 'notes.txt', 'the staged file is still staged');
  assert.equal(dev(dir, 'show', 'HEAD:notes.txt'), 'Notes\n');
  assert.equal(await read(dir, 'notes.txt'), 'Notes\nStaged, not committed\n');
  assert.equal(await read(dir, 'site/index.html'), edited, 'the page was not undone');
  await assertSettled(dir);

  // Once the developer has unstaged it, the same undo works, and a second one says it is done.
  dev(dir, 'reset', '-q', '--', 'notes.txt');
  const undone = await s.post('revert', { id: done.body.commit });
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(await read(dir, 'site/index.html'), HOME);
  assert.equal(dev(dir, 'show', '--name-only', '--format=', 'HEAD').trim(), 'site/index.html', 'the undo holds the page and nothing else');
  assert.equal(await read(dir, 'notes.txt'), 'Notes\nStaged, not committed\n');
  const twice = await s.post('revert', { id: done.body.commit });
  assert.equal(twice.status, 409);
  assert.equal(twice.body.error, 'That change is already undone.');
  dev(dir, 'add', 'notes.txt');
  const staged = await s.post('revert', { id: done.body.commit });
  assert.equal(staged.status, 409);
  assert.equal(staged.body.error, STAGED, 'a staged file does not make an undone change look undone again');
  assert.equal(dev(dir, 'diff', '--cached', '--name-only').trim(), 'notes.txt');
});

test('an undo Git will not commit puts every file back, and works once Git takes it', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'about.html': 'About us\n' });
  const storage = createLocalStorage({ dir });
  const first = await storage.commit({ message: 'Change two pages and add one', author, changes: [
    { path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: (await storage.read('index.html'))!.sha },
    { path: 'about.html', delete: true },
    { path: 'news.html', content: '<title>News</title><p>New this week</p>\n' },
  ] });
  assert.ok(first.commit);
  // The repository turns every commit away, as a check a developer set up can.
  const hook = join(dir, '.git/hooks/commit-msg');
  await fs.mkdir(dirname(hook), { recursive: true });
  await fs.writeFile(hook, '#!/bin/sh\necho "not today" >&2\nexit 1\n', { mode: 0o755 });
  const files = async () => Object.fromEntries(await Promise.all((await fs.readdir(dir)).filter(n => n !== '.git').sort().map(async n => [n, await fs.readFile(join(dir, n))])));
  const before = { files: await files(), head: dev(dir, 'rev-parse', 'HEAD').trim(), index: dev(dir, 'ls-files', '-s') };

  await assert.rejects(storage.revert(first.commit!, author));
  assert.deepEqual(await files(), before.files, 'every file is byte for byte as it was');
  assert.equal(dev(dir, 'rev-parse', 'HEAD').trim(), before.head);
  assert.equal(dev(dir, 'ls-files', '-s'), before.index);
  assert.equal(dev(dir, 'status', '--porcelain'), '', 'nothing from the attempt is staged or left over');
  await assertSettled(dir);
  assert.equal((await storage.read('index.html'))!.sha, (await storage.list()).find(f => f.path === 'index.html')!.sha);

  await fs.rm(hook);
  const undone = await storage.revert(first.commit!, author);
  assert.ok(undone.commit);
  assert.equal(await read(dir, 'index.html'), HOME);
  assert.equal(await read(dir, 'about.html'), 'About us\n');
  assert.equal(existsSync(join(dir, 'news.html')), false);
  assert.equal(dev(dir, 'status', '--porcelain'), '');
});

// ---------------------------------------------------------------- second inspection: GIT-01 to GIT-04

/** A publish made while the remote is away, so it waits to be sent. */
async function waitingPublish(w: Awaited<ReturnType<typeof world>>) {
  await w.unplug();
  const home = await w.storage.read('index.html');
  const done = await w.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.notSent, 'unreachable');
  assert.equal((await fs.readFile(join(w.site, '.git', UNSENT), 'utf8')).trim(), done.commit, 'the note names the commit that waits');
  await w.plug();
  return done.commit!;
}

test('catching up sends the waiting publish and not the edits a developer left unsaved after it', async t => {
  const w = await world(t);
  const waiting = await waitingPublish(w);
  await put(w.site, { 'about.html': 'About us, half rewritten\n' });
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteHead(), waiting, 'the remote holds the publish and nothing after it');
  assert.equal(w.remoteFile('index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  assert.equal(w.remoteFile('about.html'), 'About us\n');
  assert.equal(await read(w.site, 'about.html'), 'About us, half rewritten\n');
  assert.equal(w.storage.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
});

test('catching up sends the waiting publish and not a commit a developer made after it', async t => {
  const w = await world(t);
  const waiting = await waitingPublish(w);
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteHead(), waiting);
  assert.equal(w.remoteFile('about.html'), 'About us\n');
  assert.notEqual(w.head(), waiting, "the developer's commit is still here");
  assert.equal(w.storage.notSent!(), false);
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), waiting, 'a later sync sends nothing more');
});

test('catching up still works when the remote moved meanwhile, and leaves a later developer commit here', async t => {
  const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n' });
  await waitingPublish(w);
  await w.developer('news.html', 'News, by the developer\n');
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteFile('index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  assert.equal(w.remoteFile('news.html'), 'News, by the developer\n');
  assert.equal(w.remoteFile('about.html'), 'About us\n');
  assert.equal(dev(w.origin, 'log', '-1', '--format=%s', 'main').trim(), 'Edit home');
  assert.equal(w.storage.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
  await assertSettled(w.site);
});

test('a waiting publish that a developer has rewritten is not sent on its own', async t => {
  const w = await world(t);
  await waitingPublish(w);
  const sent = w.remoteHead();
  dev(w.site, 'commit', '-q', '--amend', '-m', 'Edit home, reworded by hand');
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), sent, 'nothing was sent');
  assert.equal(w.storage.notSent!(), true, 'it still waits for the developer');
  dev(w.site, 'push', '-q', w.origin, 'main');
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  console.error = real;
  assert.equal(w.storage.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.doesNotMatch(errors[0], /origin\.git/);
});

test('when a later publish cannot be sent either, the note moves to it', async t => {
  const w = await world(t);
  await waitingPublish(w);
  await w.unplug();
  const next = await w.storage.commit({ message: 'Edit about', author, changes: [{ path: 'about.html', content: 'About the shop\n' }] });
  assert.equal(next.notSent, 'unreachable');
  assert.equal((await fs.readFile(join(w.site, '.git', UNSENT), 'utf8')).trim(), next.commit);
  await w.plug();
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteHead(), next.commit);
});

test('a publish that fails part way puts back only the files it replaced, and never writes to the others', { skip: process.getuid?.() === 0 }, async t => {
  const dir = await repo(t, { 'index.html': HOME, 'locked/about.html': 'About us\n' });
  const storage = createLocalStorage({ dir });
  const about = join(dir, 'locked/about.html');
  await fs.utimes(about, new Date('2020-01-01T00:00:00Z'), new Date('2020-01-01T00:00:00Z'));
  dev(dir, 'status');
  const was = await fs.stat(about);
  const home = await fs.stat(join(dir, 'index.html'));
  // No new file can be made beside the second page, as on a full disk.
  const lock = async (on: boolean) => {
    // Windows keeps such a rule beside the folder's permissions. S-1-1-0 is everyone, in any language.
    if (process.platform === 'win32') execFileSync('icacls', [join(dir, 'locked'), ...(on ? ['/deny', '*S-1-1-0:(WD)'] : ['/remove:d', '*S-1-1-0'])], { stdio: 'pipe' });
    else await fs.chmod(join(dir, 'locked'), on ? 0o555 : 0o755);
  };
  await lock(true);
  t.after(() => lock(false).catch(() => undefined));
  await assert.rejects(storage.commit({ message: 'Change two pages', author, changes: [
    { path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river') },
    { path: 'locked/about.html', content: 'About the shop\n' },
  ] }), e => !(e as any).status);
  assert.equal(await read(dir, 'index.html'), HOME, 'the first page is back as it was');
  assert.equal((await fs.stat(join(dir, 'index.html'))).mode, home.mode);
  assert.equal(await read(dir, 'locked/about.html'), 'About us\n');
  const now = await fs.stat(about);
  assert.equal(now.ino, was.ino, 'the second page is the same file');
  assert.equal(now.mtimeMs, was.mtimeMs, 'the second page was never written to');
  await lock(false);
  assert.equal(dev(dir, 'status', '--porcelain'), '', 'nothing from the attempt is staged or left over');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['.git', 'index.html', 'locked']);
  assert.deepEqual(await fs.readdir(join(dir, 'locked')), ['about.html']);
});

test('a publish whose new file cannot be written leaves the page it was for untouched', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'about.html': 'About us\n' });
  const storage = createLocalStorage({ dir });
  const was = await fs.stat(join(dir, 'about.html'));
  // Something is in the way where the new version of the second page is written first.
  const blocker = join(dir, `about.html.sa-tmp-${process.pid}`);
  await fs.mkdir(blocker);
  await assert.rejects(storage.commit({ message: 'Change two pages', author, changes: [
    { path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river') },
    { path: 'about.html', content: 'About the shop\n' },
  ] }));
  assert.equal(await read(dir, 'index.html'), HOME);
  assert.equal(await read(dir, 'about.html'), 'About us\n');
  const now = await fs.stat(join(dir, 'about.html'));
  assert.equal(now.ino, was.ino);
  assert.equal(now.mtimeMs, was.mtimeMs);
  await fs.rmdir(blocker);
  assert.equal(dev(dir, 'status', '--porcelain'), '');
});

test('a file that cannot be put back after a failed publish is said plainly and logged', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'about.html': 'About us\n' });
  const s = await admin(t, createLocalStorage({ dir }));
  // The first page is removed. Then neither the new second page nor the copy that would bring the first back can be written.
  for (const name of ['index.html', 'about.html']) await fs.mkdir(join(dir, `${name}.sa-tmp-${process.pid}`));
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  const failed = await s.post('publish', { message: 'Remove one page and change another', changes: [
    { path: 'index.html', delete: true, baseSha: (await s.get('file?path=index.html')).body.sha },
    { path: 'about.html', content: 'About the shop\n', baseSha: (await s.get('file?path=about.html')).body.sha },
  ] });
  console.error = real;
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.equal(failed.body.error, "The site's files could not be put back after a failed publish. Ask your developer to check the site's folder before publishing again.");
  assert.equal(errors.filter(e => /could not be put back: index\.html/.test(e)).length, 1, errors.join('\n'));
  assert.equal(await read(dir, 'about.html'), 'About us\n');
});

test('a note that cannot be written is remembered while the admin runs, so the change is still sent', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  // The note cannot be made: its place leads to a folder that is not there.
  await fs.symlink(join(w.root, 'nowhere', 'note'), join(w.site, '.git', UNSENT));
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  await w.unplug();
  const home = await w.storage.read('index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.notSent, 'unreachable');
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.equal(w.storage.notSent!(), true);
  later(t);
  assert.equal((await s.get('site')).body.notSent, true, 'the site says the same as the publish did');
  await w.plug();
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteHead(), done.body.commit);
  assert.equal(w.storage.notSent!(), false);
});

test('a note that cannot be removed does not turn a publish that was sent into a failure', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  // Something that cannot be removed like a file sits where the note goes.
  await fs.mkdir(join(w.site, '.git', UNSENT));
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  const home = await w.storage.read('index.html');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal('notSent' in done.body, false);
  assert.equal(w.remoteHead(), done.body.commit);
  assert.equal(w.storage.notSent!(), false);
  assert.equal((await s.get('site')).body.notSent, false);
  assert.equal(errors.length, 1, errors.join('\n'));
});

test('a note left behind for a change that is already on the remote is cleared, not reported as waiting', async t => {
  const w = await world(t);
  const home = await w.storage.read('index.html');
  const done = await w.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(done.notSent, undefined);
  await w.developer('about.html', 'About us, by the developer\n');
  // What a push that worked leaves when its note could not be removed, found again after a restart.
  await fs.writeFile(join(w.site, '.git', UNSENT), done.commit + '\n');
  const restarted = createLocalStorage({ dir: w.site, remote: w.origin, branch: 'main' });
  const remote = w.remoteHead();
  assert.equal(await restarted.sync(), undefined);
  assert.equal(restarted.notSent!(), false);
  assert.equal(existsSync(join(w.site, '.git', UNSENT)), false);
  assert.equal(w.remoteHead(), remote);
});

test('unsaved work outside the site folder that clashes when Git puts it back stops the send and stays in the stash', async t => {
  const root = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const box = join(root, 'box');
  const desk = join(root, 'desk');
  dev(root, 'init', '-q', '--bare', '-b', 'main', origin);
  await put(box, { 'site/index.html': HOME, 'notes.txt': 'First note\nSecond note\n' });
  dev(box, 'init', '-q', '-b', 'main');
  dev(box, 'add', '-A');
  dev(box, 'commit', '-q', '-m', 'The site as it is today');
  dev(box, 'push', '-q', origin, 'main');
  dev(root, 'clone', '-q', origin, desk);
  await put(desk, { 'notes.txt': 'First note, from the desk\nSecond note\n' });
  dev(desk, 'commit', '-q', '-am', 'Developer change to the notes');
  dev(desk, 'push', '-q', origin, 'main');
  const sent = dev(origin, 'rev-parse', 'refs/heads/main').trim();
  // The same line, changed on the server and not committed.
  await put(box, { 'notes.txt': 'First note, half rewritten here\nSecond note\n' });

  const storage = createLocalStorage({ dir: join(box, 'site'), remote: origin, branch: 'main' });
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  const home = await storage.read('index.html');
  const done = await storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  console.error = real;
  assert.ok(done.commit);
  assert.equal(done.notSent, 'conflict');
  assert.equal(storage.notSent!(), true);
  assert.equal(dev(origin, 'rev-parse', 'refs/heads/main').trim(), sent, 'nothing was pushed');
  assert.match(dev(box, 'stash', 'list'), /\S/, "the developer's unsaved work is still in the stash");
  assert.match(dev(box, 'show', 'stash@{0}:notes.txt'), /half rewritten here/);
  for (const commit of dev(box, 'rev-list', 'HEAD').split('\n').filter(Boolean)) {
    for (const path of ['notes.txt', 'site/index.html']) assert.doesNotMatch(dev(box, 'show', `${commit}:${path}`), /^(<<<<<<<|>>>>>>>)/m, 'clash markers were committed');
  }
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.doesNotMatch(errors[0], /origin\.git/);
  later(t);
  assert.equal(await storage.sync(), undefined);
  assert.equal(dev(origin, 'rev-parse', 'refs/heads/main').trim(), sent, 'a later sync sends nothing while the clash is there');
  assert.match(dev(box, 'stash', 'list'), /\S/);
});

// ---------------------------------------------------------------- third inspection

/** Put a shell script in a folder under Git's name. Windows starts only programs, so there a small one hands everything to the script. */
async function asGit(bin: string, script: string): Promise<void> {
  await fs.writeFile(join(bin, 'git'), script, { mode: 0o755 });
  if (process.platform !== 'win32') return;
  const made = join(NO_SETTINGS, 'git.exe');
  if (!existsSync(made)) {
    const sh = execFileSync('where', ['sh'], { encoding: 'utf8' }).split(/\r?\n/)[0];
    writeFileSync(join(NO_SETTINGS, 'git.cs'), `using System; using System.Diagnostics; using System.IO;
class P { static int Main() {
  string line = Environment.CommandLine;
  int at = line[0] == '"' ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ') < 0 ? line.Length : line.IndexOf(' ');
  string script = Path.Combine(Path.GetDirectoryName(Process.GetCurrentProcess().MainModule.FileName), "git").Replace('\\\\', '/');
  ProcessStartInfo s = new ProcessStartInfo(@"${sh}", "\\"" + script + "\\" " + line.Substring(at));
  s.UseShellExecute = false;
  s.EnvironmentVariables["MSYS"] = "noglob";
  s.EnvironmentVariables["MSYS_NO_PATHCONV"] = "1";
  Process p = Process.Start(s); p.WaitForExit(); return p.ExitCode;
} }`);
    execFileSync(join(process.env.SystemRoot!, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'), ['/nologo', `/out:${made}`, join(NO_SETTINGS, 'git.cs')], { encoding: 'utf8' });
  }
  await fs.copyFile(made, join(bin, 'git.exe'));
}

/**
 * A stand-in for Git, first on the path, that does something of its own the next time the admin runs one command.
 * `when` names the command, or several with | between them. `before` runs just ahead of the real command, as a developer typing in the same folder at that moment would.
 * `failAfter` lets the real command run and then reports that it failed.
 */
async function meddle(t: any, when: string, how: { before?: string; failAfter?: boolean }) {
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = await fs.mkdtemp(join(tmpdir(), 'pm-robust-bin-'));
  const armed = join(bin, 'armed');
  const lines = [
    '#!/bin/sh',
    `GIT='${real}'`,
    `if [ -f '${armed}' ]; then for a in "$@"; do case "$a" in ${when})`,
    `  rm -f '${armed}'`,
    how.before ? `  ( unset GIT_REFLOG_ACTION; ${how.before} ) >/dev/null 2>&1` : '',
    how.failAfter ? '  "$GIT" "$@"; exit 1' : '',
    '  break ;;',
    'esac; done; fi',
    'exec "$GIT" "$@"',
  ];
  await asGit(bin, lines.join('\n') + '\n');
  const path = process.env.PATH;
  process.env.PATH = bin + delimiter + path;
  t.after(async () => {
    process.env.PATH = path;
    await fs.rm(bin, { recursive: true, force: true });
  });
  return { bin, arm: () => fs.writeFile(armed, ''), fired: () => !existsSync(armed) };
}

/** Every file under a folder, with its bytes. */
async function tree(dir: string, at = ''): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const d of await fs.readdir(join(dir, at), { withFileTypes: true })) {
    const path = at ? at + '/' + d.name : d.name;
    if (d.isDirectory()) Object.assign(out, await tree(dir, path));
    else out[path] = (await fs.readFile(join(dir, path))).toString('base64');
  }
  return out;
}

test("a rebase a developer starts in the moment before the admin's pull is left exactly as it is", async t => {
  const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n' });
  // The developer's own work in this folder: two lines of work that change the same line.
  dev(w.site, 'checkout', '-q', '-b', 'side');
  await put(w.site, { 'about.html': 'About us, on the side\n' });
  dev(w.site, 'commit', '-q', '-am', 'Side work');
  dev(w.site, 'checkout', '-q', 'main');
  await put(w.site, { 'about.html': 'About us, on main\n' });
  dev(w.site, 'commit', '-q', '-am', 'Main work');
  dev(w.site, 'push', '-q', w.origin, 'main');
  // The remote moved, so the publish has to be put on top of it.
  await w.developer('news.html', 'News, by the developer\n');
  const sent = w.remoteHead();
  const snap = join(w.root, 'snap');
  const m = await meddle(t, 'pull|rebase', {
    before: `"$GIT" -c user.name=Dev -c user.email=dev@example.invalid rebase side; cp -R .git/rebase-merge '${snap}'; cp about.html '${snap}.about'; "$GIT" status --porcelain > '${snap}.status'`,
  });
  const home = await w.storage.read('index.html');
  await m.arm();
  const done = await w.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(m.fired(), true, 'the developer got in before the rebase');
  assert.equal(done.notSent, 'unreachable');
  assert.equal(w.remoteHead(), sent, 'nothing was pushed');
  assert.equal(existsSync(join(w.site, '.git', 'rebase-merge')), true, "the developer's rebase is still under way");
  assert.deepEqual(await tree(join(w.site, '.git', 'rebase-merge')), await tree(snap), "the developer's rebase is untouched");
  assert.equal(await read(w.site, 'about.html'), await fs.readFile(snap + '.about', 'utf8'));
  assert.match(await read(w.site, 'about.html'), /^<<<<<<< /m);
  assert.equal(dev(w.site, 'status', '--porcelain'), await fs.readFile(snap + '.status', 'utf8'));
  // The developer gives up their rebase. The publish is still here, and it is the one noted as waiting.
  dev(w.site, 'rebase', '--abort');
  assert.equal(dev(w.site, 'log', '-1', '--format=%s').trim(), 'Edit home');
  assert.equal((await fs.readFile(join(w.site, '.git', UNSENT), 'utf8')).trim(), w.head());
  later(t);
  assert.equal(((await w.storage.sync()) as any)?.caughtUp, true);
  assert.equal(w.remoteFile('index.html'), HOME.replace('Find us in town', 'Find us by the river'));
});

test('an undo a developer starts in the moment before the admin undoes something else is left exactly as it is', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'about.html': 'About us\n' });
  const s = await admin(t, createLocalStorage({ dir }));
  const river = HOME.replace('Find us in town', 'Find us by the river');
  const first = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: river }] });
  const about = await s.post('publish', { message: 'Edit about', changes: [{ path: 'about.html', content: 'About the shop\n' }] });
  await s.post('publish', { message: 'Edit home again', changes: [{ path: 'index.html', content: river.replace('by the river', 'by the lake') }] });
  const snap = join(dir, '..', 'snap-' + randomUUID());
  t.after(() => Promise.all(['.head', '.home', '.files'].map(x => fs.rm(snap + x, { force: true }))));
  // The developer undoes the first change by hand, which clashes with the third, a moment before the admin's own undo.
  const m = await meddle(t, 'revert', {
    before: `"$GIT" -c user.name=Dev -c user.email=dev@example.invalid revert --no-edit ${first.body.commit}; cp .git/REVERT_HEAD '${snap}.head'; cp index.html '${snap}.home'; "$GIT" ls-files -u > '${snap}.files'`,
  });
  await m.arm();
  const undo = await s.post('revert', { id: about.body.commit });
  assert.equal(m.fired(), true, 'the developer got in before the undo');
  assert.equal(undo.status, 409, JSON.stringify(undo.body));
  assert.equal(undo.body.error, UNFINISHED);
  assert.equal(await fs.readFile(join(dir, '.git', 'REVERT_HEAD'), 'utf8'), await fs.readFile(snap + '.head', 'utf8'), "the developer's undo is still under way");
  assert.equal((await fs.readFile(snap + '.head', 'utf8')).trim(), first.body.commit);
  assert.equal(await read(dir, 'index.html'), await fs.readFile(snap + '.home', 'utf8'));
  assert.match(await read(dir, 'index.html'), /^<<<<<<< /m);
  assert.equal(dev(dir, 'ls-files', '-u'), await fs.readFile(snap + '.files', 'utf8'));
  assert.equal(await read(dir, 'about.html'), 'About the shop\n', 'nothing was undone');
});

/** A repository where the site is one folder and a developer keeps notes beside it, with a remote and a second checkout. */
async function boxWorld(t: any) {
  const root = await fs.mkdtemp(join(tmpdir(), 'pm-robust-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const origin = join(root, 'origin.git');
  const box = join(root, 'box');
  const desk = join(root, 'desk');
  dev(root, 'init', '-q', '--bare', '-b', 'main', origin);
  await put(box, { 'site/index.html': HOME, 'notes.txt': 'First note\nSecond note\n' });
  dev(box, 'init', '-q', '-b', 'main');
  dev(box, 'add', '-A');
  dev(box, 'commit', '-q', '-m', 'The site as it is today');
  dev(box, 'push', '-q', origin, 'main');
  dev(root, 'clone', '-q', origin, desk);
  const away = origin + '.away';
  const storage = createLocalStorage({ dir: join(box, 'site'), remote: origin, branch: 'main' });
  return {
    root, origin, box, desk, storage,
    note: async () => (await fs.readFile(join(box, '.git', UNSENT), 'utf8')).trim(),
    remoteHead: () => dev(origin, 'rev-parse', 'refs/heads/main').trim(),
    head: () => dev(box, 'rev-parse', 'HEAD').trim(),
    /** A publish made while the remote is away. */
    async waitingPublish() {
      await fs.rename(origin, away);
      const home = await storage.read('index.html');
      const done = await storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
      assert.equal(done.notSent, 'unreachable');
      await fs.rename(away, origin);
      return done.commit!;
    },
    /** The remote gets a change to the first note, and the same line is half rewritten here and not committed. */
    async clashingNotes() {
      await put(desk, { 'notes.txt': 'First note, from the desk\nSecond note\n' });
      dev(desk, 'commit', '-q', '-am', 'Developer change to the notes');
      dev(desk, 'push', '-q', origin, 'main');
      await put(box, { 'notes.txt': 'First note, half rewritten here\nSecond note\n' });
    },
  };
}

function quiet(t: any): string[] {
  const errors: string[] = [];
  const real = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(' '));
  t.after(() => {
    console.error = real;
  });
  return errors;
}

test('a waiting publish that the catch-up moved is still sent once a developer has sorted out their clashing unsaved work', async t => {
  const b = await boxWorld(t);
  const waiting = await b.waitingPublish();
  await b.clashingNotes();
  const sent = b.remoteHead();
  quiet(t);
  later(t);
  assert.equal(await b.storage.sync(), undefined);
  assert.equal(b.remoteHead(), sent, 'nothing is sent while the clash is there');
  assert.notEqual(b.head(), waiting, 'the waiting publish was put on top of the remote change');
  assert.equal(dev(b.box, 'log', '-1', '--format=%s').trim(), 'Edit home');
  assert.equal(await b.note(), b.head(), 'the note follows the publish to its new id');
  assert.equal(b.storage.notSent!(), true);
  // The developer picks their own wording, leaves it unsaved as it was, and drops the copy Git kept.
  await put(b.box, { 'notes.txt': 'First note, rewritten here\nSecond note\n' });
  dev(b.box, 'reset', '-q', '--', 'notes.txt');
  dev(b.box, 'stash', 'drop', '-q');
  later(t);
  const caught = await b.storage.sync();
  assert.deepEqual(caught, { caughtUp: true, commit: b.head() });
  assert.equal(b.remoteHead(), b.head(), "the owner's change is on the remote");
  assert.equal(dev(b.origin, 'show', 'main:site/index.html'), HOME.replace('Find us in town', 'Find us by the river'));
  assert.equal(b.storage.notSent!(), false);
  assert.equal(existsSync(join(b.box, '.git', UNSENT)), false);
  assert.equal(await read(b.box, 'notes.txt'), 'First note, rewritten here\nSecond note\n');
});

test('a pull that fails and leaves files clashing with no rebase under way counts as a clash, and nothing is sent', async t => {
  const b = await boxWorld(t);
  await b.waitingPublish();
  await b.clashingNotes();
  const sent = b.remoteHead();
  const errors = quiet(t);
  const m = await meddle(t, 'pull|rebase', { failAfter: true });
  later(t);
  await m.arm();
  assert.equal(await b.storage.sync(), undefined);
  assert.equal(m.fired(), true);
  assert.equal(existsSync(join(b.box, '.git', 'rebase-merge')), false);
  assert.match(dev(b.box, 'ls-files', '-u'), /notes\.txt/);
  assert.equal(b.remoteHead(), sent, 'nothing was pushed');
  assert.equal(b.storage.notSent!(), true);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.match(dev(b.box, 'stash', 'list'), /\S/, "the developer's unsaved work is still in the stash");
});

test('a publish whose pull fails and leaves files clashing says conflict, not that the remote is away', async t => {
  const b = await boxWorld(t);
  await b.clashingNotes();
  const sent = b.remoteHead();
  quiet(t);
  const m = await meddle(t, 'pull|rebase', { failAfter: true });
  const home = await b.storage.read('index.html');
  await m.arm();
  const done = await b.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME.replace('Find us in town', 'Find us by the river'), baseSha: home!.sha }] });
  assert.equal(m.fired(), true);
  assert.equal(done.notSent, 'conflict');
  assert.equal(b.remoteHead(), sent, 'nothing was pushed');
  assert.equal(await b.note(), b.head());
});

test('the catch-up announcement names the commit that was sent, not a later one a developer made here', async t => {
  const w = await world(t);
  const hooks: any[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_url: any, init: any) => {
    hooks.push(JSON.parse(init.body));
    return new Response('ok');
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  const s = await admin(t, w.storage, { webhook: 'https://hooks.example.invalid/rebuild' });
  const waiting = await waitingPublish(w);
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  later(t);
  assert.equal((await s.post('sync', {})).status, 200);
  assert.equal((await s.get('site')).body.notSent, false);
  await new Promise(done => setTimeout(done, 20));
  assert.equal(hooks.length, 1);
  assert.equal(hooks[0].commit, w.remoteHead());
  assert.equal(hooks[0].commit, waiting);
  assert.notEqual(hooks[0].commit, w.head(), "the developer's commit stays here and is not announced");
});

// ---------------------------------------------------------------- 0.8.2

const RIVER = HOME.replace('Find us in town', 'Find us by the river');

/** Publish one change to the home page through a storage. */
async function editHome(storage: ReturnType<typeof createLocalStorage>, content = RIVER) {
  const home = await storage.read('index.html');
  return storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content, baseSha: home!.sha }] });
}

test('a note or a name cannot forge an entry in History or a field of one', async t => {
  const dir = await repo(t, { 'index.html': HOME, 'code.js': 'let a = 1;\n' });
  const storage = createLocalStorage({ dir });
  await put(dir, { 'code.js': 'let a = 2;\n' });
  dev(dir, 'commit', '-q', '-am', 'Change the code');
  const code = dev(dir, 'rev-parse', 'HEAD').trim();
  const forged = `Edit\x1f\nM\tindex.html\n\x1e${code}\x1fDev\x1fdev@example.invalid\x1f2026-01-01T00:00:00Z\x1fNothing to see\x1f\nM\tindex.html\n`;
  // Once as an older version stored it, once through a publish, where the control characters go.
  await put(dir, { 'index.html': RIVER });
  dev(dir, '-c', 'user.name=Ev\x1fil', 'commit', '-q', '-am', forged);
  await storage.commit({ message: forged + '\ttabbed', author: { name: 'Pat\x1f\x1e\n', email: author.email }, changes: [{ path: 'index.html', content: HOME }] });
  const list = await storage.history({ limit: 10 });
  assert.deepEqual(list.map(c => c.id), dev(dir, 'log', '--format=%H').trim().split('\n'));
  assert.deepEqual(list.map(c => c.files.map(f => f.path)), [['index.html'], ['index.html'], ['code.js'], ['code.js', 'index.html']]);
  assert.deepEqual(list.map(c => c.email), [author.email, 'dev@example.invalid', 'dev@example.invalid', 'dev@example.invalid']);
  assert.equal(list[0].author, 'Pat');
  assert.equal(list[0].viaEditor, true);
  assert.doesNotMatch(list[0].message, /[\x00-\x08\x0b-\x1f]/);
  assert.match(list[0].message, /\n[\s\S]*\ttabbed$/, 'line breaks and tabs stay');
  assert.deepEqual((await storage.history({ limit: 1, skip: 2 })).map(c => c.id), [code]);
});

test('the files of one commit come from Git, with the ones outside the site named as outside', async t => {
  const dir = await repo(t, { 'site/index.html': HOME, 'code.js': 'let a = 1;\n' });
  const storage = createLocalStorage({ dir: join(dir, 'site') });
  const first = dev(dir, 'rev-parse', 'HEAD').trim();
  const page = (await editHome(storage)).commit!;
  assert.deepEqual(await storage.filesOf!(page), [{ path: 'index.html', status: 'modified' }]);
  assert.deepEqual(await storage.filesOf!(first), [{ path: '../code.js', status: 'added' }, { path: 'index.html', status: 'added' }]);
  dev(dir, 'mv', 'code.js', 'site/code.js');
  await fs.rm(join(dir, 'site/index.html'));
  dev(dir, 'commit', '-q', '-am', 'Move and remove');
  assert.deepEqual(await storage.filesOf!(dev(dir, 'rev-parse', 'HEAD').trim()), [
    { path: '../code.js', status: 'removed' }, { path: 'code.js', status: 'added' }, { path: 'index.html', status: 'removed' },
  ]);
  // Nothing that is not one change in this site's own history: another branch, a merge, an id nobody knows.
  dev(dir, 'checkout', '-q', '-b', 'side', first);
  await put(dir, { 'site/index.html': 'Side\n' });
  dev(dir, 'commit', '-q', '-am', 'Side work');
  const side = dev(dir, 'rev-parse', 'HEAD').trim();
  dev(dir, 'checkout', '-q', 'main');
  assert.deepEqual(await storage.filesOf!(side), []);
  dev(dir, 'merge', '-q', '-s', 'ours', '-m', 'Join', 'side');
  assert.deepEqual(await storage.filesOf!(dev(dir, 'rev-parse', 'HEAD').trim()), []);
  assert.deepEqual(await storage.filesOf!('f'.repeat(40)), []);
  assert.deepEqual(await storage.filesOf!('--output=x'), []);
});

test('a publish over a commit a developer has not pushed waits for them, and goes out with their push', async t => {
  const w = await world(t);
  const s = await admin(t, w.storage);
  const sent = w.remoteHead();
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: RIVER, baseSha: (await w.storage.read('index.html'))!.sha }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.notSent, 'developer');
  assert.equal(done.body.commit, w.head());
  assert.equal(w.remoteHead(), sent, 'nothing was pushed');
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), sent, 'catching up does not push it either');
  assert.equal(w.storage.notSent!(), true);
  const undone = await s.post('revert', { id: done.body.commit });
  assert.equal(undone.body.notSent, 'developer', JSON.stringify(undone.body));
  assert.equal(w.remoteHead(), sent, 'an undo waits the same way');

  dev(w.site, 'push', '-q', w.origin, 'main');
  later(t);
  await w.storage.refresh!();
  assert.equal(w.storage.notSent!(), false, 'it went out with the developer push, so nothing waits');
  const next = await editHome(w.storage);
  assert.equal(next.notSent, undefined);
  assert.equal(w.remoteHead(), next.commit);
});

test('files a developer changed and did not commit are kept in a code update and not pushed by a publish', async t => {
  const w = await world(t);
  const sent = w.remoteHead();
  await put(w.site, { 'about.html': 'About us, half rewritten\n' });
  const done = await editHome(w.storage);
  assert.equal(done.notSent, 'developer');
  assert.equal(w.remoteHead(), sent);
  assert.match(dev(w.site, 'log', '--format=%s'), /^Edit home\nCode update /);
});

test('with git.pushCodeUpdates a publish takes the developer work in the folder along', async t => {
  const w = await world(t);
  const storage = createLocalStorage({ dir: w.site, remote: w.origin, branch: 'main', pushCodeUpdates: true });
  await put(w.site, { 'about.html': 'About us, half rewritten\n' });
  const done = await editHome(storage);
  assert.equal(done.notSent, undefined);
  assert.equal(w.remoteHead(), done.commit);
  assert.equal(w.remoteFile('about.html'), 'About us, half rewritten\n');
});

test('a commit a developer makes between the check and the push stays here', async t => {
  const w = await world(t);
  const work = `echo 'About us, work in progress' > about.html; "$GIT" -c user.name=Dev -c user.email=dev@example.invalid commit -q -am 'Work in progress'`;
  const m = await meddle(t, 'push', { before: work });
  await m.arm();
  const done = await editHome(w.storage);
  assert.equal(m.fired(), true);
  assert.equal(done.notSent, undefined);
  assert.equal(w.remoteHead(), done.commit, 'the remote holds the publish and nothing after it');
  assert.equal(dev(w.site, 'log', '-1', '--format=%s').trim(), 'Work in progress');
  assert.equal(w.remoteFile('about.html'), 'About us\n');

  // The same for an undo, which first needs the developer's commit on the remote.
  dev(w.site, 'push', '-q', w.origin, 'main');
  await m.arm();
  await fs.writeFile(join(m.bin, 'git'), (await fs.readFile(join(m.bin, 'git'), 'utf8')).replace('work in progress', 'more work'));
  const undone = await w.storage.revert(done.commit!, author);
  assert.equal(m.fired(), true);
  assert.equal(undone.notSent, undefined);
  assert.equal(w.remoteHead(), undone.commit);
  assert.equal(w.remoteFile('about.html'), 'About us, work in progress\n');
  assert.equal(await read(w.site, 'about.html'), 'About us, more work\n');
});

test('catching up does not send a waiting publish that sits on top of unpushed developer work', async t => {
  const w = await world(t);
  const sent = w.remoteHead();
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-am', 'Work in progress');
  await w.unplug();
  assert.equal((await editHome(w.storage)).notSent, 'unreachable');
  await w.plug();
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), sent);
  assert.equal(w.storage.notSent!(), true);
});

/** The list, kept beside the note, of the commits the admin made itself that the remote does not have yet. */
const OWN = 'pagemancer-own';
const ownList = async (site: string) => (await fs.readFile(join(site, '.git', OWN), 'utf8').catch(() => '')).split('\n').filter(Boolean);

test('an admin commit a developer amended with their own work is theirs, so a publish over it waits for them', async t => {
  const w = await world(t);
  const waiting = await waitingPublish(w);
  const sent = w.remoteHead();
  assert.deepEqual(await ownList(w.site), [waiting]);
  // The developer adds unfinished work to the commit that waits, and keeps its note as it was, the admin's own line included.
  await put(w.site, { 'about.html': 'About us, work in progress\n' });
  dev(w.site, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.match(dev(w.site, 'log', '-1', '--format=%B'), /^Site-Admin: /m);
  quiet(t);
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  const done = await editHome(w.storage, RIVER.replace('Open every day', 'Open most days'));
  assert.equal(done.notSent, 'developer');
  assert.equal(w.remoteHead(), sent, 'nothing was pushed');
  assert.equal(w.remoteFile('about.html'), 'About us\n');
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.remoteHead(), sent, 'catching up does not push it either');
  // Once the developer has pushed their work, publishing goes out again.
  dev(w.site, 'push', '-q', w.origin, 'main');
  const next = await editHome(w.storage, RIVER);
  assert.equal(next.notSent, undefined);
  assert.equal(w.remoteHead(), next.commit);
  assert.deepEqual(await ownList(w.site), [waiting], 'only the commit as the admin made it is left, which is no longer part of the branch');
});

test("the list of the admin's own commits follows them through a publish, an undo and its own rebase", async t => {
  const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n' });
  const done = await editHome(w.storage);
  assert.equal(done.notSent, undefined);
  assert.equal(w.remoteHead(), done.commit);
  assert.deepEqual(await ownList(w.site), [], 'nothing is kept once it is sent');
  const undone = await w.storage.revert(done.commit!, author);
  assert.equal(undone.notSent, undefined);
  assert.equal(w.remoteHead(), undone.commit);
  assert.deepEqual(await ownList(w.site), []);
  // Two changes wait, the remote moves, and the catch-up puts both on top of it under new ids.
  await w.unplug();
  const first = await editHome(w.storage);
  const second = await w.storage.commit({ message: 'Edit about', author, changes: [{ path: 'about.html', content: 'About the shop\n' }] });
  assert.deepEqual(await ownList(w.site), [first.commit, second.commit]);
  await w.plug();
  await w.developer('news.html', 'News, by the developer\n');
  later(t);
  const caught = (await w.storage.sync()) as any;
  assert.equal(caught?.caughtUp, true);
  assert.notEqual(caught.commit, second.commit, 'the catch-up gave it a new id');
  assert.equal(w.remoteHead(), caught.commit);
  assert.equal(w.remoteFile('index.html'), RIVER);
  assert.equal(w.remoteFile('about.html'), 'About the shop\n');
  assert.equal(w.remoteFile('news.html'), 'News, by the developer\n');
  assert.deepEqual(await ownList(w.site), []);
  // A publish that meets a newer remote on its own way out is sent the same way.
  await w.developer('news.html', 'More news\n');
  const met = await editHome(w.storage, HOME);
  assert.equal(met.notSent, undefined);
  assert.equal(w.remoteHead(), met.commit);
  await assertSettled(w.site);
});

test("a change whose place in the list cannot be written waits for a developer, and says so once in the log", async t => {
  const w = await world(t);
  const sent = w.remoteHead();
  // The list cannot be made: its place leads to a folder that is not there.
  await fs.symlink(join(w.root, 'nowhere', 'list'), join(w.site, '.git', OWN));
  const errors = quiet(t);
  const done = await editHome(w.storage);
  assert.equal(done.notSent, 'developer');
  assert.equal(w.remoteHead(), sent);
  assert.equal(errors.length, 1, errors.join('\n'));
  assert.doesNotMatch(errors[0], /origin\.git/);
});

test('an admin commit a developer amends in the moment after it is made is theirs, and is not sent', async t => {
  const w = await world(t);
  const sent = w.remoteHead();
  // The developer adds unfinished work to the commit the admin has just made, and keeps its note, the admin's own line included.
  const amend = `echo 'About us, work in progress' > about.html; "$GIT" -c user.name=Dev -c user.email=dev@example.invalid commit -q -a --amend --no-edit`;
  // The first thing the admin asks Git once its commit is made: which commit that was.
  const m = await meddle(t, '--grep=*|--format=%H%n%P%n%T', { before: amend });
  await m.arm();
  const done = await editHome(w.storage);
  assert.equal(m.fired(), true);
  assert.match(dev(w.site, 'log', '-1', '--format=%B'), /^Site-Admin: /m);
  assert.equal(dev(w.site, 'show', 'HEAD:about.html'), 'About us, work in progress\n');
  assert.equal(done.notSent, 'developer');
  assert.equal(w.remoteHead(), sent, 'nothing was pushed');
  assert.deepEqual(await ownList(w.site), [], 'the commit is not kept as one of the admin\'s own');

  // The same for an undo, once the developer has pushed their work.
  dev(w.site, 'push', '-q', w.origin, 'main');
  const pushed = w.remoteHead();
  await fs.writeFile(join(m.bin, 'git'), (await fs.readFile(join(m.bin, 'git'), 'utf8')).replace('work in progress', 'more work'));
  await m.arm();
  const undone = await w.storage.revert(w.head(), author);
  assert.equal(m.fired(), true);
  assert.equal(dev(w.site, 'show', 'HEAD:about.html'), 'About us, more work\n');
  assert.equal(undone.notSent, 'developer');
  assert.equal(w.remoteHead(), pushed, 'nothing was pushed');
  assert.deepEqual(await ownList(w.site), []);
});

/** Extra work put into the commit on top, keeping its name, time and note: what `git commit --amend --no-edit` does. */
const AMEND = (work: string) => `${work}; "$GIT" -c user.name=Dev -c user.email=dev@example.invalid commit -q -a --amend --no-edit`;
const about = "echo 'About us, work in progress' > about.html";

test("a publish a developer amends in the moment before the admin's rebase is theirs, and is not sent", async t => {
  const works: [string, string][] = [
    [about, 'a page of their own'],
    ["printf 'Welcome to the shop\\nOpen every day\\nFind us bytheriver\\n' > index.html", 'only spaces'],
    ["printf 'Welcome to the shop\\nOpen every day\\nFind us by the river' > index.html", 'only the last line break'],
    ["printf '\\000\\003' > lake.png", 'another picture'],
  ];
  for (const [work, what] of works) {
    const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n', 'lake.png': '\0\u0001' });
    await w.developer('news.html', 'News, by the developer\n');
    const sent = w.remoteHead();
    const m = await meddle(t, 'rebase', { before: AMEND(work) });
    await m.arm();
    const changes = [{ path: 'index.html', content: RIVER }, { path: 'lake.png', base64: Buffer.from('\0\u0002').toString('base64') }];
    const done = await w.storage.commit({ message: 'Edit home', author, changes });
    assert.equal(m.fired(), true);
    assert.match(dev(w.site, 'log', '-1', '--format=%an%n%B'), /^Site Owner\nEdit home\n[^]*^Site-Admin: /m, what);
    assert.equal(done.notSent, 'developer', what);
    assert.equal(w.remoteHead(), sent, 'nothing was pushed');
    assert.deepEqual(await ownList(w.site), [], what);
    assert.equal(w.storage.notSent!(), true);
    process.env.PATH = process.env.PATH!.split(delimiter).slice(1).join(delimiter);
  }
});

test('a waiting publish a developer amends while the catch-up moves it keeps its note until their push', async t => {
  const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n' });
  const before = await w.storage.read('index.html');
  const waiting = await waitingPublish(w);
  await w.developer('news.html', 'News, by the developer\n');
  const sent = w.remoteHead();
  const m = await meddle(t, 'rebase', { before: AMEND(about) });
  await m.arm();
  const errors = quiet(t);
  for (let i = 0; i < 2; i++) {
    later(t);
    assert.equal(await w.storage.sync(), undefined);
    assert.equal(m.fired(), true);
    assert.equal(w.remoteHead(), sent, 'nothing was pushed');
    assert.deepEqual(await ownList(w.site), []);
    assert.equal((await read(w.site, '.git/' + UNSENT)).trim(), waiting, 'the note is not handed to another commit');
  }
  // The same publish sent again finds its words in the file. That does not make it sent.
  const again = await w.storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: RIVER, baseSha: before!.sha }] });
  assert.equal(again.notSent, 'developer');
  assert.equal(w.remoteHead(), sent);
  dev(w.site, 'push', '-q', w.origin, 'main');
  later(t);
  assert.equal(await w.storage.sync(), undefined);
  assert.equal(w.storage.notSent!(), false);
  assert.equal(errors.length, 1, errors.join('\n'));
});

test('two publishes with the same name, note and second are each followed to their own new id', async t => {
  process.env.GIT_AUTHOR_DATE = '2026-12-17T12:00:00Z';
  t.after(() => {
    delete process.env.GIT_AUTHOR_DATE;
  });
  for (const dropped of [false, true]) {
    const w = await world(t, { 'index.html': HOME, 'about.html': 'About us\n', 'news.html': 'News\n' });
    await w.unplug();
    const first = await w.storage.commit({ message: 'Edit', author, changes: [{ path: 'index.html', content: RIVER }] });
    const second = await w.storage.commit({ message: 'Edit', author, changes: [{ path: 'about.html', content: 'About the shop\n' }] });
    assert.equal(dev(w.site, 'log', '-1', '--format=%an %at %B', first.commit!), dev(w.site, 'log', '-1', '--format=%an %at %B', second.commit!));
    await w.plug();
    await w.developer('news.html', 'News, by the developer\n');
    const sent = w.remoteHead();
    // The remote takes nothing, so what the list and the note say can be looked at.
    await fs.writeFile(join(w.origin, 'hooks/pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    // The second time a developer takes the newer one out in the moment before the rebase.
    const m = await meddle(t, 'rebase', { before: dropped ? '"$GIT" reset -q --hard HEAD~1' : undefined });
    await m.arm();
    quiet(t);
    later(t);
    assert.equal(await w.storage.sync(), undefined);
    assert.equal(m.fired(), true);
    assert.equal(w.remoteHead(), sent);
    const changed = (id: string) => dev(w.site, 'show', '--name-only', '--format=', id).trim();
    const list = await ownList(w.site);
    assert.deepEqual(list.map(changed), dropped ? ['index.html'] : ['index.html', 'about.html']);
    assert.ok(list.every(id => id !== first.commit && id !== second.commit));
    assert.equal((await read(w.site, '.git/' + UNSENT)).trim(), dropped ? second.commit : list[1], 'the waiting publish is never taken for the other one');
    process.env.PATH = process.env.PATH!.split(delimiter).slice(1).join(delimiter);
  }
});

test('a publish whose commit a developer rewrote at once is never reported as sent because an older one was', async t => {
  const w = await world(t);
  assert.equal((await w.storage.commit({ message: 'Edit about', author, changes: [{ path: 'about.html', content: 'About the shop\n' }] })).notSent, undefined);
  const sent = w.remoteHead();
  // The developer's own note takes the admin's line out, so the newest commit that has the line is the older one.
  const reword = `${about}; "$GIT" -c user.name=Dev -c user.email=dev@example.invalid commit -q -a --amend -m 'Mine now'`;
  const m = await meddle(t, '--grep=*|--format=%H%n%P%n%T', { before: reword });
  await m.arm();
  const done = await editHome(w.storage);
  assert.equal(m.fired(), true);
  assert.equal(done.notSent, 'developer');
  assert.equal(w.remoteHead(), sent);
  assert.equal(w.storage.notSent!(), true);
});

test('a note reworded in the moment after a publish goes out under the id it has by then', async t => {
  const w = await world(t);
  const m = await meddle(t, '--grep=*|--format=%H%n%P%n%T', { before: `"$GIT" -c user.name=Dev -c user.email=dev@example.invalid commit -q --amend -m 'Reworded'` });
  await m.arm();
  const done = await editHome(w.storage);
  assert.equal(m.fired(), true);
  assert.equal(done.notSent, undefined);
  assert.equal(done.commit, w.head());
  assert.equal(w.remoteHead(), w.head());
  assert.equal(dev(w.origin, 'log', '-1', '--format=%s', 'main').trim(), 'Reworded');
});

test("with no remote to send to, no list of the admin's own commits is kept", async t => {
  const dir = await repo(t);
  const storage = createLocalStorage({ dir });
  let last = '';
  for (let i = 0; i < 10; i++) last = (await storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: HOME + i + '\n' }] })).commit!;
  assert.equal(dev(dir, 'rev-list', '--count', 'HEAD').trim(), '11');
  await storage.revert(last, author);
  assert.equal(existsSync(join(dir, '.git', OWN)), false);
});

const REBASE = (snap: string) => `rebase theirs; cp -R .git/rebase-merge '${snap}'; cp index.html '${snap}.home'`;

/** The developer's rebase stopped on its clash and nobody touched it since. */
async function assertTheirs(site: string, snap: string) {
  assert.equal(existsSync(join(site, '.git/rebase-merge')), true, "the developer's rebase is still under way");
  assert.deepEqual(await tree(join(site, '.git/rebase-merge')), await tree(snap));
  assert.equal(await read(site, 'index.html'), await fs.readFile(snap + '.home', 'utf8'));
  assert.match(await read(site, 'index.html'), /^<<<<<<< /m);
}

test('a rebase a developer starts while the admin is waiting for a remote that never answers is left alone', async t => {
  const w = await world(t);
  await w.developer('index.html', HOME.replace('Welcome to the shop', 'Welcome to our shop'));
  dev(w.site, 'fetch', '-q', w.origin, 'main:refs/heads/theirs');
  const snap = join(w.root, 'snap');
  // The connection itself: the developer types their command while Git asks the remote what it has, and then it breaks off.
  const line = join(w.root, 'line.sh');
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await fs.writeFile(line, `#!/bin/sh\ncase "$*" in *upload-pack*) cd '${w.site}'; unset GIT_REFLOG_ACTION GIT_DIR GIT_WORK_TREE; '${real}' -c user.name=Dev -c user.email=dev@example.invalid ${REBASE(snap)};; esac\nexit 1\n`, { mode: 0o755 });
  process.env.GIT_SSH_COMMAND = line.replaceAll('\\', '/');
  t.after(() => {
    delete process.env.GIT_SSH_COMMAND;
  });
  const storage = createLocalStorage({ dir: w.site, remote: 'ssh://example.invalid/site.git', branch: 'main' });
  const done = await editHome(storage, HOME.replace('Welcome to the shop', 'Welcome, come in'));
  assert.equal(done.notSent, 'unreachable');
  await assertTheirs(w.site, snap);
});

test('a rebase a developer starts from the same commit onto the same remote commit as the admin is left alone', async t => {
  const w = await world(t);
  await w.developer('index.html', HOME.replace('Welcome to the shop', 'Welcome to our shop'));
  dev(w.site, 'fetch', '-q', w.origin, 'main:refs/heads/theirs');
  const snap = join(w.root, 'snap');
  // Both start from the publish just made here. Only who started it differs.
  const m = await meddle(t, 'pull|rebase', { before: `"$GIT" -c user.name=Dev -c user.email=dev@example.invalid ${REBASE(snap)}` });
  await m.arm();
  const done = await editHome(w.storage, HOME.replace('Welcome to the shop', 'Welcome, come in'));
  assert.equal(m.fired(), true);
  assert.equal(done.notSent, 'unreachable');
  await assertTheirs(w.site, snap);
});

test('opening History commits nothing, and a refresh only ever moves forward', async t => {
  const w = await world(t);
  const start = w.head();
  await put(w.site, { 'index.html': RIVER });
  const before = dev(w.site, 'status', '--porcelain');
  assert.equal((await w.storage.history({ limit: 5 })).length, 1);
  assert.equal(w.head(), start, 'history made no commit');
  await w.developer('about.html', 'About us, by the developer\n');
  const remote = w.remoteHead();
  later(t);
  await w.storage.refresh!();
  assert.equal(w.head(), start, 'with uncommitted files nothing moves');
  assert.equal(dev(w.site, 'status', '--porcelain'), before);

  await w.storage.snapshot!();
  const kept = w.head();
  assert.match(dev(w.site, 'log', '-1', '--format=%s'), /^Code update /);
  later(t);
  await w.storage.refresh!();
  assert.equal(w.head(), kept, 'work here that the remote does not have is not rewritten');
  assert.equal(w.remoteHead(), remote, 'and not pushed');

  dev(w.site, 'reset', '-q', '--hard', start);
  later(t);
  await w.storage.refresh!();
  assert.equal(w.head(), remote);
  assert.equal(await read(w.site, 'about.html'), 'About us, by the developer\n');
  assert.equal(Buffer.from((await w.storage.read('about.html'))!.bytes).toString(), 'About us, by the developer\n');
});

test('a refresh fills a folder that has no history yet', async t => {
  const w = await world(t);
  const fresh = createLocalStorage({ dir: join(w.root, 'fresh'), remote: w.origin, branch: 'main' });
  await fresh.refresh!();
  assert.equal(await read(join(w.root, 'fresh'), 'index.html'), HOME);
  assert.equal(await fresh.head(), w.remoteHead());
});

test("a check in the repository that turns a change down is named, and nothing is saved", async t => {
  const dir = await repo(t);
  const s = await admin(t, createLocalStorage({ dir }));
  const base = (await s.get('file?path=index.html')).body.sha;
  const done = await s.post('publish', { message: 'Edit home', changes: [{ path: 'index.html', content: RIVER, baseSha: base }] });
  await fs.mkdir(join(dir, '.git/hooks'), { recursive: true });
  await fs.writeFile(join(dir, '.git/hooks/pre-commit'), '#!/bin/sh\necho "error: lint failed" >&2\nexit 1\n', { mode: 0o755 });
  const errors = quiet(t);
  const message = 'A check your developer set up for this site turned the change down, so nothing was saved. Ask your developer to look at that check, then try again.';
  const again = await s.post('publish', { message: 'Edit again', changes: [{ path: 'index.html', content: HOME }] });
  assert.equal(again.status, 409);
  assert.deepEqual(again.body, { error: message });
  const undo = await s.post('revert', { id: done.body.commit });
  assert.equal(undo.status, 409);
  assert.deepEqual(undo.body, { error: message });
  assert.equal(await read(dir, 'index.html'), RIVER);
  assert.equal(dev(dir, 'status', '--porcelain'), '');
  assert.equal(errors.filter(e => /lint failed/.test(e)).length, 2, 'the developer finds the reason in the log');
});
