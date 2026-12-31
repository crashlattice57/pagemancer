/** The line that names Pagemancer in a commit: there unless it is turned off, never shown in History, and the Site-Admin line untouched. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { fromConfig } from '../src/adapters/serverless.ts';
import { loadSite } from '../src/adapters/node.ts';
import { about } from '../src/cli/start.ts';
import { createLocalStorage } from '../src/local.ts';
import { isTrailer, viaEditor } from '../src/server/trailers.ts';

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const OWN = 'Site-Admin: ada@example.com';
const LINE = `Published-with: Pagemancer ${version}`;
const author = { name: 'Ada Park', email: 'ada@example.com' };
const WAS = '<h1>Three Parks</h1>';

function folder(t: TestContext, settings?: unknown) {
  const [dir, data] = ['pm-with-', 'pm-data-'].map(name => mkdtempSync(join(tmpdir(), name)));
  t.after(() => [dir, data].forEach(d => rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })));
  writeFileSync(join(dir, 'index.html'), WAS);
  if (settings) writeFileSync(join(dir, 'site-admin.config.json'), JSON.stringify(settings));
  return { dir, data };
}

const message = (dir: string) => spawnSync('git', ['log', '-1', '--format=%B'], { cwd: dir, encoding: 'utf8' }).stdout.trimEnd();

for (const [what, settings, lines] of [
  ['without settings', undefined, [OWN, LINE]],
  ['with other git settings', { git: { pushCodeUpdates: true } }, [OWN, LINE]],
  ['turned off', { git: { publishedWith: false } }, [OWN]],
] as [string, unknown, string[]][]) {
  test(`a publish and an undo in a folder, ${what}`, async t => {
    const { dir, data } = folder(t, settings);
    const { storage } = await storageOf(dir, data);
    const { commit } = await storage.commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: '<h1>Four Parks</h1>' }] });
    assert.equal(message(dir), ['Edit home', '', ...lines].join('\n'));
    await storage.revert(commit!, author);
    assert.equal(message(dir), ['Undo: Edit home', '', ...lines].join('\n'));
    assert.equal(readFileSync(join(dir, 'index.html'), 'utf8'), WAS);
    const [undone, made] = await storage.history({ limit: 2 });
    assert.deepEqual([undone.message, undone.viaEditor, made.message, made.viaEditor], ['Undo: Edit home', true, 'Edit home', true]);
  });
}

/** The storage a site folder gets from its settings, taken from the editor's own API so the wiring is tried too. */
async function storageOf(dir: string, data: string) {
  const { app } = loadSite(dir, {}, { SITE_ADMIN_DATA_DIR: data, SITE_ADMIN_SETUP_CODE: 'a-long-setup-code', SITE_ADMIN_SECRET: 's'.repeat(32) });
  let cookie = '';
  const ask = async (method: string, op: string, body?: unknown) => {
    const r = await app.fetch(new Request(`http://localhost:4700/site-admin/api/${op}`, { method, headers: { 'x-site-admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
    cookie ||= (r.headers.get('set-cookie') || '').split(';')[0];
    const answer = await r.json() as any;
    assert.equal(r.status, 200, `${op}: ${JSON.stringify(answer)}`);
    return answer;
  };
  await ask('POST', 'setup', { code: 'a-long-setup-code', ...author, password: 'long-enough-1' });
  return {
    storage: {
      commit: async ({ message, changes: [{ path, content }] }: { message: string; author: typeof author; changes: { path: string; content: string }[] }) => {
        const { sha } = await ask('GET', `file?path=${path}`);
        return await ask('POST', 'publish', { message, changes: [{ path, content, baseSha: sha }] }) as { commit?: string };
      },
      revert: (id: string, _by: typeof author) => ask('POST', 'revert', { id }),
      history: async ({ limit }: { limit: number }) => ((await ask('GET', `history?limit=${limit}`)).commits as { message: string; viaEditor: boolean }[]).slice(0, limit),
    },
  };
}

test('a storage made in code writes what it did before, unless it is asked', async t => {
  for (const [options, lines] of [[{}, [OWN]], [{ publishedWith: true }, [OWN, LINE]]] as [object, string[]][]) {
    const { dir } = folder(t);
    await createLocalStorage({ dir, ...options }).commit({ message: 'Edit home', author, changes: [{ path: 'index.html', content: '<h1>Four Parks</h1>' }] });
    assert.equal(message(dir), ['Edit home', '', ...lines].join('\n'));
  }
});

test('a hosted site that saves to GitHub adds the line, and the setting leaves it out', async t => {
  const sent: string[] = [];
  const json = (value: unknown) => Response.json(value);
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  const blob = Buffer.from(WAS).toString('base64');
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname.replace('/repos/example/site', '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (path === '/git/commits' && init?.method === 'POST') sent.push(body.message);
    if (path.startsWith('/git/ref')) return json({ object: { sha: 'head' } });
    if (path.startsWith('/git/commits/')) return json({ sha: 'head', tree: { sha: 'tree' } });
    if (path.startsWith('/git/trees/')) return json({ tree: [{ path: 'index.html', type: 'blob', mode: '100644', sha: 'was', size: WAS.length }] });
    if (path.startsWith('/git/blobs/')) return json({ content: blob });
    return json({ sha: 'made', object: { sha: 'made' } });
  }) as typeof fetch;
  const vars = { SITE_ADMIN_SECRET: 's'.repeat(32), SITE_ADMIN_SETUP_CODE: 'a-long-setup-code', SITE_ADMIN_GITHUB_TOKEN: 'test' };
  for (const git of [undefined, { publishedWith: false }]) {
    const kept = new Map<string, unknown>();
    const state = {
      get: async <T,>(key: string) => (kept.get(key) ?? null) as T | null,
      update: async <T,>(key: string, fn: (cur: T | null) => T | undefined) => {
        const next = fn((kept.get(key) ?? null) as T | null);
        if (next !== undefined) kept.set(key, next);
        return (kept.get(key) ?? null) as T | null;
      },
    };
    const app = fromConfig({ basePath: '/pagemancer', storage: { type: 'github', repo: 'example/site', branch: 'main' }, ...(git ? { git } : {}) }, vars, { state });
    let cookie = '';
    const ask = async (method: string, op: string, body?: unknown) => {
      const r = await app.fetch(new Request(`https://example.com/pagemancer/api/${op}`, { method, headers: { 'x-site-admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) }));
      cookie ||= (r.headers.get('set-cookie') || '').split(';')[0];
      const answer = await r.json() as any;
      assert.equal(r.status, 200, `${op}: ${JSON.stringify(answer)}`);
      return answer;
    };
    await ask('POST', 'setup', { code: 'a-long-setup-code', ...author, password: 'long-enough-1' });
    await ask('POST', 'publish', { message: 'Edit home', changes: [{ path: 'index.html', content: '<h1>Four Parks</h1>', baseSha: 'was' }] });
  }
  assert.deepEqual(sent, [`Edit home\n\n${OWN}\n${LINE}`, `Edit home\n\n${OWN}`]);
});

test('History knows its own lines from a person\'s words', () => {
  assert.ok(isTrailer(OWN) && isTrailer(LINE) && isTrailer('Published-with: Pagemancer 1.0.0'));
  assert.ok(viaEditor(OWN) && !viaEditor(LINE), 'only the Site-Admin line says who published');
  for (const own of ['Published-with: love', 'Published-with: Pagemancers', ' Published-with: Pagemancer 0.9.0', 'Edit home']) assert.ok(!isTrailer(own), own);
});

for (const command of ['start', 'serve']) {
  test(`${command} --no-published-with leaves the line out and keeps the settings file as it is`, async t => {
    const settings = { basePath: '/pagemancer', git: { pushCodeUpdates: true } };
    const { dir, data } = folder(t, settings);
    const port = await new Promise<number>(done => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => done(port)); }); });
    // The folder comes after the option, so the option must not take it for its value.
    const cli = spawn(process.execPath, ['--import', import.meta.resolve('tsx'), resolve('src/cli/main.ts'), command, ...(command === 'start' ? ['--no-open'] : []), '--port', String(port), '--no-published-with', dir],
      { env: { ...process.env, SITE_ADMIN_DATA_DIR: data, SITE_ADMIN_SETUP_CODE: 'a-long-setup-code' }, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => cli.kill());
    let out = '';
    for (const s of [cli.stdout, cli.stderr]) s.on('data', d => (out += d));
    for (const until = Date.now() + 60_000; !/Ctrl\+C|setup code/.test(out); ) {
      assert.ok(Date.now() < until && cli.exitCode === null, out);
      await new Promise(r => setTimeout(r, 100));
    }
    let cookie = '';
    const ask = async (method: string, op: string, body?: unknown) => {
      const r = await fetch(`http://127.0.0.1:${port}/pagemancer/api/${op}`, { method, headers: { 'x-site-admin': '1', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
      cookie ||= (r.headers.get('set-cookie') || '').split(';')[0];
      const answer = await r.json() as any;
      assert.equal(r.status, 200, `${op}: ${JSON.stringify(answer)}`);
      return answer;
    };
    await ask('POST', 'setup', { code: 'a-long-setup-code', ...author, password: 'long-enough-1' });
    const { sha } = await ask('GET', 'file?path=index.html');
    await ask('POST', 'publish', { message: 'Edit home', changes: [{ path: 'index.html', content: '<h1>Four Parks</h1>', baseSha: sha }] });
    assert.equal(message(dir), `Edit home\n\n${OWN}`);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, 'site-admin.config.json'), 'utf8')), settings);
  });
}

test('the note that says it worked knows four things, none of them about the site', () => {
  assert.deepEqual(about('Next.js', 'darwin', '22.18.0'), { version, framework: 'Next.js', system: 'macOS', node: '22' });
  assert.equal(about('Astro', 'win32', '24.11.1').system, 'Windows');
  assert.equal(about('Astro', 'linux').system, 'Linux');
});
