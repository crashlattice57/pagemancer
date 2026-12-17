/** Which pages may be copied, and which files of a site built from code are never read or written as wording. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { runsOnServer } from '../src/engine/page-copy.ts';
import { isSetupFile } from '../src/server/guard.ts';
import { createSourceReader } from '../src/server/source.ts';

const PAGE = '<svelte:head><title>Plan a visit</title></svelte:head>\n<h1>Plan a visit</h1>\n<p>Check the road.</p>\n';
const SERVER = 'import { db } from "../../lib/db";\nexport const load = () => ({ rows: db.all() });\n';
const LOAD = 'export const load = () => ({ open: true });\n';

async function admin(t: any, files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-copy-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source' }, { secret: randomUUID(), setupCode: randomUUID() },
    { storage, state: createFileState(join(dir, '.private')) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', randomUUID());
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const editor = (await app.auth.useLink(invite.token, randomUUID()))!;
  const call = async (op: string, data: unknown, user: any) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method: 'POST', headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: JSON.stringify(data),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { dir, storage, owner, editor, call, text: (p: string) => readFile(join(dir, p), 'utf8') };
}

const SERVER_PAGE = /runs code on the server, so only an owner can copy it/;
const ask = { from: '/visit', to: '/winter', title: 'Winter' };
const pages = [ask];

for (const [name, content] of [['+page.server.ts', SERVER], ['+page.ts', LOAD], ['+page.js', LOAD]]) {
  test(`an editor cannot copy a page with ${name} beside it, in the preview or by publishing straight away`, async t => {
    const s = await admin(t, { 'src/routes/+page.svelte': '<h1>Three Parks</h1>\n', 'src/routes/visit/+page.svelte': PAGE, [`src/routes/visit/${name}`]: content });
    const head = await s.storage.head();
    const seen = await s.call('source/page-copy', ask, s.editor);
    assert.equal(seen.status, 403, JSON.stringify(seen.body));
    assert.match(seen.body.error, SERVER_PAGE);
    const made = { path: 'src/routes/winter/+page.svelte', content: PAGE.replaceAll('Plan a visit', 'Winter'), baseSha: null };
    const beside = { path: `src/routes/winter/${name}`, content, baseSha: null };
    for (const changes of [[made, beside], [made], [beside]]) {
      const sent = await s.call('publish', { message: 'Add a page', changes, pages }, s.editor);
      assert.equal(sent.status, 403, JSON.stringify(sent.body));
    }
    // The same file named without a plan, or as the copy of another page that has none.
    for (const plan of [undefined, [{ from: '/', to: '/winter', title: 'Winter' }]]) {
      assert.equal((await s.call('publish', { message: 'Add a page', changes: [beside], pages: plan }, s.editor)).status, 403);
    }
    assert.equal(await s.storage.head(), head, 'nothing was committed');
    await assert.rejects(s.text('src/routes/winter/+page.svelte'));
  });
}

test('the copy an owner makes keeps the files beside the page, exactly as planned, and deleting it takes them away', async t => {
  const s = await admin(t, { 'src/routes/visit/+page.svelte': PAGE, 'src/routes/visit/+page.server.ts': SERVER, 'src/routes/visit/+page.ts': LOAD });
  const { status, body } = await s.call('source/page-copy', { ...ask, to: '/plan/winter' }, s.owner);
  assert.equal(status, 200, JSON.stringify(body));
  const files = body.page.files as { path: string; content: string }[];
  assert.deepEqual(files.map(f => f.path).sort(), ['src/routes/plan/winter/+page.server.ts', 'src/routes/plan/winter/+page.svelte', 'src/routes/plan/winter/+page.ts']);
  const server = files.find(f => f.path.endsWith('.server.ts'))!;
  assert.equal(server.content, SERVER.replace('../../lib/db', '../../../lib/db'));
  const plan = [{ ...ask, to: '/plan/winter', day: body.page.day }];
  const changes = files.map(f => ({ path: f.path, content: f.content, baseSha: null }));
  const other = changes.map(c => (c.path === server.path ? { ...c, content: 'export const load = () => steal();\n' } : c));
  assert.equal((await s.call('publish', { message: 'Add', changes: other, pages: plan }, s.owner)).status, 409, 'only the planned file may be written');
  assert.equal((await s.call('publish', { message: 'Add', changes }, s.owner)).status, 403, 'and only with the page it belongs to');
  const main = changes.find(c => c.path.endsWith('.svelte'))!;
  for (const alone of [changes.filter(c => c !== main), ...changes.filter(c => c !== main).map(c => [c]), [...changes.filter(c => c !== main), { path: main.path, delete: true, baseSha: null }]]) {
    const sent = await s.call('publish', { message: 'Add', changes: alone, pages: plan }, s.owner);
    assert.equal(sent.status, 400, JSON.stringify(sent.body));
    assert.match(sent.body.error, /new page itself is missing/);
    for (const c of alone) await assert.rejects(s.text(c.path), c.path);
  }
  const done = await s.call('publish', { message: 'Add', changes, pages: plan }, s.owner);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(await s.text(server.path), server.content);
  const again = await s.call('publish', { message: 'Change', changes: [{ path: server.path, content: server.content + '// more\n' }] }, s.owner);
  assert.equal(again.status, 403, 'it is never a file to edit afterwards');
  assert.equal((await s.call('source/page-delete', { url: '/plan/winter' }, s.owner)).status, 200);
  await assert.rejects(s.text(server.path), 'the server file goes with its page');
});

test('an editor cannot copy a route file that answers requests itself, and copies any other', async t => {
  const route = (extra: string) => `${extra}export default function Visit() {\n  return <main><h1>Plan a visit</h1></main>;\n}\n`;
  const s = await admin(t, { 'app/routes/visit.tsx': route('export async function loader() { return null; }\n'), 'app/routes/parks.tsx': route('') });
  const refused = await s.call('source/page-copy', ask, s.editor);
  assert.equal(refused.status, 403);
  assert.match(refused.body.error, SERVER_PAGE);
  const sent = await s.call('publish', { message: 'Add', changes: [{ path: 'app/routes/winter.tsx', content: route('export async function loader() { return null; }\n'), baseSha: null }], pages }, s.editor);
  assert.equal(sent.status, 403);
  assert.equal((await s.call('source/page-copy', ask, s.owner)).status, 200);
  assert.equal((await s.call('source/page-copy', { ...ask, from: '/parks' }, s.editor)).status, 200);
});

test('every way to export a loader or an action is found', () => {
  for (const code of ['export const loader = () => 1;', 'export async function action() {}', 'const a = 1;\nexport { a as loader };', 'export { loader } from "./x";',
    'export * from "./x";', 'export const { action } = make();', 'export let a = 1, loader = 2;']) assert.equal(runsOnServer('app/routes/a.tsx', code), true, code);
  for (const code of ['const loader = 1;\nexport default () => <p>loader</p>;', 'export const meta = () => [];', 'export type loader = string;']) assert.equal(runsOnServer('app/routes/a.tsx', code), false, code);
  assert.equal(runsOnServer('src/pages/a.md', 'export const loader = 1'), false);
});

test('files that run on the server are never read as wording or changed as wording', () => {
  const reader = createSourceReader({} as any);
  for (const path of ['api/contact.js', 'functions/send.ts', 'netlify/functions/a.mjs', 'netlify/edge-functions/a.ts', 'supabase/functions/mail/index.ts',
    'src/routes/visit/+page.server.ts', 'src/routes/feed/+server.ts', 'app/lib/mail.server.ts', 'app/api/x/page.tsx']) {
    assert.equal(reader.canWrite(path), false, path);
    assert.equal(isSetupFile(path), true, path);
  }
  for (const path of ['src/functions/words.ts', 'app/page.tsx', 'content/api/intro.md', 'src/routes/visit/+page.ts', 'src/server.tsx']) {
    assert.equal(reader.canWrite(path), true, path);
    assert.equal(isSetupFile(path), false, path);
  }
});

test('copying or deleting a page takes the four files SvelteKit runs beside it and no other file', async t => {
  const kept = { 'src/routes/visit/+page.server.ts.bak': SERVER, 'src/routes/visit/+page.server.notes.txt': 'Ask about the road.\n', 'src/routes/visit/+page.old.ts': LOAD };
  const s = await admin(t, { 'src/routes/visit/+page.svelte': PAGE, 'src/routes/visit/+page.server.ts': SERVER, 'src/routes/visit/+page.ts': LOAD, ...kept });
  const { status, body } = await s.call('source/page-copy', ask, s.owner);
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual((body.page.files as { path: string }[]).map(f => f.path).sort(), ['src/routes/winter/+page.server.ts', 'src/routes/winter/+page.svelte', 'src/routes/winter/+page.ts']);
  assert.equal((await s.call('source/page-delete', { url: '/visit' }, s.owner)).status, 200);
  for (const gone of ['+page.svelte', '+page.server.ts', '+page.ts']) await assert.rejects(s.text('src/routes/visit/' + gone), gone);
  for (const [path, content] of Object.entries(kept)) assert.equal(await s.text(path), content, path);
});
