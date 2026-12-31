import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { patient } from '../src/server/patient.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

const author = { name: 'Site Owner', email: 'owner@example.com' };

test('local: a published file and an undone one keep the permissions the site file had', async () => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'sa-local-'));
  try {
    const page = join(dir, 'index.html');
    await fs.writeFile(page, '<h1>Hello</h1>\n');
    await fs.chmod(page, 0o640);
    // Windows knows only whether a file may be written to.
    const mode = (await fs.stat(page)).mode & 0o777;
    if (process.platform !== 'win32') assert.equal(mode, 0o640);
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', ...args], { cwd: dir });
    git('init', '-q', '-b', 'main');
    git('add', '-A');
    git('commit', '-q', '-m', 'The site as it is today');

    const site = createLocalStorage({ dir });
    const file = await site.read('index.html');
    const done = await site.commit({ message: 'Edit the home page', author, changes: [{ path: 'index.html', content: '<h1>Hello there</h1>\n', baseSha: file!.sha }] });
    assert.ok(done.commit);
    assert.equal(await fs.readFile(page, 'utf8'), '<h1>Hello there</h1>\n');
    assert.equal((await fs.stat(page)).mode & 0o777, mode);

    await site.commit({ message: 'Add a page', author, changes: [{ path: 'about.html', content: '<h1>About</h1>\n' }] });
    assert.equal((await fs.stat(join(dir, 'about.html'))).uid, (await fs.stat(dir)).uid);

    const undo = await site.revert(done.commit!, author);
    assert.ok(undo.commit);
    assert.equal(await fs.readFile(page, 'utf8'), '<h1>Hello</h1>\n');
    assert.equal((await fs.stat(page)).mode & 0o777, mode);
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

// `next dev` writes this file by itself when a site has none. It is nobody's work, so it is no part of a publish.
test('the AGENTS.md Next.js writes on its own is left alone, and one with a person\'s words in it is kept in the history', async (t) => {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-next-notes-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  await fs.writeFile(join(dir, 'page.tsx'), '<h1>Before</h1>\n');
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', 'commit', '-q', '-m', 'The site as it is today');
  const site = createLocalStorage({ dir });
  const edit = async (to: string) => site.commit({ message: 'Edit', author, changes: [{ path: 'page.tsx', content: `<h1>${to}</h1>\n`, baseSha: (await site.read('page.tsx'))!.sha }] });

  const block = (name: string, eol: string) => ['<!-- BEGIN:nextjs-agent-' + name + ' -->', '', '## Read the guide first', '', '<!-- END:nextjs-agent-' + name + ' -->'].join(eol);
  for (const eol of ['\n', '\r\n']) {
    await fs.writeFile(join(dir, 'AGENTS.md'), block('rules', eol) + eol + eol + block('upgrade', eol) + eol);
    const commits = Number(git('rev-list', '--count', 'HEAD'));
    await edit(eol === '\n' ? 'One' : 'Two');
    assert.equal(Number(git('rev-list', '--count', 'HEAD')), commits + 1, 'one publish, one commit');
    assert.equal(git('show', '--numstat', '--format=', 'HEAD'), '1\t1\tpage.tsx');
    assert.equal(git('status', '--porcelain'), '?? AGENTS.md', 'the file is still there, for the developer to keep or not');
  }

  await fs.appendFile(join(dir, 'AGENTS.md'), '\nUse short sentences.\n');
  await edit('Three');
  assert.equal(git('ls-files', 'AGENTS.md'), 'AGENTS.md');
});

// Git for Windows is installed with this setting. It writes every file it puts back with Windows line endings.
for (const [ends, eol] of [['Unix', '\n'], ['Windows', '\r\n']]) {
  test(`with core.autocrlf on, a page with ${ends} line endings keeps them through a publish and an undo`, async (t) => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'pm-endings-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const page = join(dir, 'index.html');
    const before = ['<h1>Three Parks</h1>', '<p>Carry water.</p>', '<p>Check the road.</p>', ''].join(eol);
    await fs.writeFile(page, before);
    git('init', '-q', '-b', 'main');
    git('config', 'core.autocrlf', 'true');
    git('add', '-A');
    git('-c', 'user.name=Setup', '-c', 'user.email=setup@example.com', 'commit', '-q', '-m', 'The site as it is today');

    const site = createLocalStorage({ dir });
    const file = await site.read('index.html');
    const after = before.replace('Three', 'Four');
    const done = await site.commit({ message: 'Edit', author, changes: [{ path: 'index.html', content: after, baseSha: file!.sha }] });
    assert.equal(await fs.readFile(page, 'utf8'), after);
    assert.equal(git('show', '--numstat', '--format=', 'HEAD'), '1\t1\tindex.html');
    await site.revert(done.commit!, author);
    assert.equal(await fs.readFile(page, 'utf8'), before);
    assert.equal(git('show', '--numstat', '--format=', 'HEAD'), '1\t1\tindex.html');
    assert.equal(git('status', '--porcelain'), '', 'nothing looks changed to Git');

    // The next edit starts from the very same bytes.
    assert.equal((await site.read('index.html'))!.sha, file!.sha);
  });
}

test('a file another program holds for a moment is tried again on Windows, and nowhere else', async () => {
  const held = (times: number, code: string) => {
    let n = 0;
    return { job: async () => { if (n++ < times) throw Object.assign(new Error(code), { code }); return n; }, tries: () => n };
  };
  const brief = held(3, 'EPERM');
  assert.equal(await patient(brief.job, true), 4);
  const forever = held(1000, 'EBUSY');
  await assert.rejects(patient(forever.job, true), /EBUSY/);
  assert.ok(forever.tries() > 5);
  for (const [job, windows] of [[held(9, 'EPERM'), false], [held(9, 'ENOSPC'), true]] as const) {
    await assert.rejects(patient(job.job, windows));
    assert.equal(job.tries(), 1);
  }
});

test('local: the first commit of a project built from source holds the whole project, but for builds and secrets', async () => {
  // What a ZIP downloaded from Bolt or Lovable is: source files and no Git history.
  const files: Record<string, string> = {
    'package.json': '{"scripts":{"dev":"vite"}}',
    'index.html': '<div id="root"></div>',
    'vite.config.ts': 'export default {}',
    '.gitignore': 'node_modules\n',
    '.env': 'KEY=secret\n',
    '.env.local': 'KEY=secret\n',
    '.bolt/config.json': '{"template":"vite-react"}',
    'src/main.tsx': 'import "./App";',
    'src/App.tsx': 'export default () => <h1>Hello</h1>;\n',
    'src/components/Hero.tsx': 'export default () => <p>Hero</p>;\n',
    'public/photo.jpg': 'jpg',
    'node_modules/vite/index.js': 'module.exports = 1',
    'dist/index.html': '<h1>Built</h1>',
  };
  const make = async () => {
    const dir = await fs.mkdtemp(join(tmpdir(), 'sa-local-'));
    for (const [path, content] of Object.entries(files)) {
      await fs.mkdir(join(dir, path, '..'), { recursive: true });
      await fs.writeFile(join(dir, path), content);
    }
    return dir;
  };
  const tracked = (dir: string) => execFileSync('git', ['ls-files'], { cwd: dir, encoding: 'utf8' }).trim().split('\n').sort();
  const change = { message: 'Edit the home page', author, changes: [{ path: 'src/App.tsx', content: 'export default () => <h1>Hello there</h1>;\n' }] };
  const whole = await make();
  const usual = await make();
  try {
    const site = createLocalStorage({ dir: whole, wholeProject: true });
    const done = await site.commit({ ...change, changes: [{ ...change.changes[0], baseSha: (await site.read('src/App.tsx'))!.sha }] });
    assert.deepEqual(tracked(whole), ['.bolt/config.json', '.gitignore', 'index.html', 'package.json', 'public/photo.jpg', 'src/App.tsx', 'src/components/Hero.tsx', 'src/main.tsx', 'vite.config.ts']);
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: whole, encoding: 'utf8' }).trim().split('\n').sort().join(' '), '?? .env ?? .env.local ?? dist/', 'only the secrets and the build stay outside the history');
    assert.equal(execFileSync('git', ['show', '--format=', '--name-only', done.commit!], { cwd: whole, encoding: 'utf8' }).trim(), 'src/App.tsx', 'the publish itself is still one file');
    await site.revert(done.commit!, author);
    assert.equal(await fs.readFile(join(whole, 'src/App.tsx'), 'utf8'), files['src/App.tsx']);

    // A folder of finished pages keeps the first commit it always had: the kinds of file a website is made of.
    const pages = createLocalStorage({ dir: usual });
    await pages.commit({ ...change, changes: [{ ...change.changes[0], baseSha: (await pages.read('src/App.tsx'))!.sha }] });
    assert.deepEqual(tracked(usual), ['dist/index.html', 'index.html', 'package.json', 'public/photo.jpg', 'src/App.tsx']);
  } finally {
    await fs.rm(whole, { recursive: true, force: true });
    await fs.rm(usual, { recursive: true, force: true });
  }
});
