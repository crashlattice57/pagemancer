import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { moved } from '../src/admin/editor/parts.ts';
import { buildImpact } from '../src/engine/impact.ts';
import { merge3 } from '../src/engine/merge.ts';
import { otherFiles } from '../src/engine/impact-scope.ts';

const HOME = 'export default function Home() {\n  return <div>\n    <h1>Three Parks</h1>\n    <ul>\n      <li>Carry water.</li>\n      <li>Check the road.</li>\n    </ul>\n  </div>;\n}\n';
const POST = '---\nlayout: ../layouts/Base.astro\ntitle: Plan a visit\n---\n\n# Before you go\n\nSave a map.\n';

async function admin(t: any, editor: Record<string, boolean> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-parts-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries({ 'app/page.tsx': HOME, 'src/pages/visit.md': POST })) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source', editor }, { secret: randomUUID(), setupCode: randomUUID() },
    { storage, state: createFileState(join(dir, '.private')) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', randomUUID());
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const helper = (await app.auth.useLink(invite.token, randomUUID()))!;
  const call = async (op: string, data: unknown, user: any) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method: 'POST', headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: JSON.stringify(data),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return { dir, storage, owner, helper, call, text: (p: string) => readFile(join(dir, p), 'utf8') };
}

/** Change the first list item on the home page the way the editor does, and return what it would publish. */
async function changeItem(s: Awaited<ReturnType<typeof admin>>, user: any, op: string) {
  const path = 'app/page.tsx';
  const { body: { entries } } = await s.call('source/entries', { path }, user);
  const { body: { blocks } } = await s.call('source/blocks', { path, entry: entries.findIndex((e: any) => e.text === 'Carry water.') }, user);
  if (!blocks.length) return null;
  const item = blocks[0];
  const r = await s.call('source/block', { path, start: item.start, end: item.end, op }, user);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { message: 'Change a list', changes: [{ path, content: r.body.content, baseSha: r.body.sha }], steps: { [path]: [{ at: [item.start, item.end], op, texts: [] }] } };
}

test('an editor can copy and remove parts, but nothing beyond the steps they list', async t => {
  const s = await admin(t);
  const copied = (await changeItem(s, s.helper, 'copy'))!;
  const sneaky = structuredClone(copied);
  sneaky.changes[0].content = sneaky.changes[0].content.replace('<ul>', '<ul onClick={steal}>');
  assert.equal((await s.call('publish', sneaky, s.helper)).status, 403);
  assert.equal((await s.call('publish', { ...copied, steps: undefined }, s.helper)).status, 403);
  const done = await s.call('publish', copied, s.helper);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal((await s.text('app/page.tsx')).match(/Carry water/g)!.length, 2);
  assert.equal((await s.call('revert', { id: done.body.commit }, s.owner)).status, 200);
  assert.equal(await s.text('app/page.tsx'), HOME);
});

test('editors who may not move sections get no parts and cannot publish any', async t => {
  const s = await admin(t, { structure: false, pages: false });
  assert.equal(await changeItem(s, s.helper, 'remove'), null);
  const change = (await changeItem(s, s.owner, 'remove'))!;
  assert.equal((await s.call('publish', change, s.helper)).status, 403);
  assert.equal((await s.call('source/page-copy', { from: '/visit', to: '/winter', title: 'Winter' }, s.helper)).status, 403);
  assert.equal((await s.call('publish', change, s.owner)).status, 200);
  assert.doesNotMatch(await s.text('app/page.tsx'), /Carry water/);
});

test('a new page is published as the copy the server makes, and only an owner deletes one', async t => {
  const s = await admin(t);
  const { body: { page } } = await s.call('source/page-copy', { from: '/visit', to: '/winter', title: 'Winter' }, s.helper);
  const file = page.files[0];
  assert.equal(file.path, 'src/pages/winter.md');
  const pages = [{ from: '/visit', to: '/winter', title: 'Winter', day: page.day }];
  const send = (content: string, extra = {}) => s.call('publish', { message: 'Add a page', changes: [{ path: file.path, content, baseSha: null }], ...extra }, s.helper);
  assert.equal((await send(file.content)).status, 403, 'a code file cannot appear without a page behind it');
  assert.equal((await send(file.content + '\n<script>steal()</script>\n', { pages })).status, 403);
  const done = await send(file.content.replace('Save a map.', 'Pack warm layers.'), { pages });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.match(await s.text(file.path), /title: Winter[\s\S]*# Winter[\s\S]*Pack warm layers/);
  assert.equal((await s.call('source/page-delete', { url: '/winter' }, s.helper)).status, 403);
  const gone = await s.call('source/page-delete', { url: '/winter' }, s.owner);
  assert.equal(gone.status, 200);
  await assert.rejects(s.text(file.path));
  assert.equal((await s.call('revert', { id: gone.body.commit }, s.owner)).status, 200);
  assert.match(await s.text(file.path), /Pack warm layers/);
});

test('an editor can publish a new page together with wording that waited in the list of pages', async t => {
  const s = await admin(t);
  const router = "import About from './About';\n\nexport const title = 'Three Parks';\nexport const phone = '555 0100';\n\nexport const routes = [\n  { path: '/about', component: About },\n];\n";
  await writeFile(join(s.dir, 'src/routes.tsx'), router);
  await writeFile(join(s.dir, 'src/About.tsx'), 'export default function About() {\n  return <h1>About the parks</h1>;\n}\n');
  const { status, body: { page } } = await s.call('source/page-copy', { from: '/about', to: '/winter', title: 'Winter' }, s.helper);
  assert.equal(status, 200);
  const list = page.files.find((f: any) => f.path === 'src/routes.tsx');
  const both = merge3(list.base, router.replace('Three Parks', 'Winter in Three Parks'), list.content);
  assert.deepEqual(both.conflicts, []);
  const changes = page.files.map((f: any) => ({ path: f.path, content: f === list ? both.text : f.content, baseSha: f.sha }));
  const done = await s.call('publish', { message: 'Add a page', changes, pages: [{ from: '/about', to: '/winter', title: 'Winter', day: page.day }] }, s.helper);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  const now = await s.text('src/routes.tsx');
  assert.match(now, /Winter in Three Parks/);
  assert.match(now, /path: '\/winter'/);
});

test('words keep their place when parts are copied, removed and swapped', () => {
  const after = (op: any, other?: any) => [0, 1, 2, 3, 4, 5].map(i => moved(i, op, [2, 4], other));
  assert.deepEqual(after('copy'), [0, 1, 2, 3, 6, 7]);
  assert.deepEqual(after('remove'), [0, 1, null, null, 2, 3]);
  assert.deepEqual(after('up', [1, 2]), [0, 3, 1, 2, 4, 5]);
  assert.deepEqual(after('down', [4, 5]), [0, 1, 3, 4, 2, 5]);
});

test('a layout named by a Markdown page counts as part of that page', () => {
  const files = [
    { path: 'src/pages/visit.md', content: POST },
    { path: 'src/pages/parks.astro', content: '---\nimport Base from "../layouts/Base.astro";\nimport Card from "../components/Card.astro";\n---\n<Base><Card /></Base>' },
    { path: 'src/layouts/Base.astro', content: '<a href="/visit">Plan a visit</a><slot />' },
    { path: 'src/components/Card.astro', content: '<p>Open daily</p>' },
  ];
  const routes = [{ url: '/visit', file: 'src/pages/visit.md' }, { url: '/parks', file: 'src/pages/parks.astro' }];
  assert.deepEqual([...otherFiles(buildImpact(files), routes as any, '/visit')].sort(), ['src/components/Card.astro', 'src/pages/parks.astro']);
});
