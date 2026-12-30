import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openSource, writeSheet, readSheet, applySheet, exportPage, decode, LIMIT } from '../src/admin/files/document.ts';

const before = 'Geysers, granite and sandstone';
for (const path of ['static-html/site/index.html','next-app/app/page.tsx','vite-react/src/Home.tsx','astro/src/pages/index.astro',
                    'vite-vue/src/Home.vue','sveltekit/src/routes/+page.svelte','visit.md','visit.mdx']) {
  test('wording sheet round trip with exact bytes for ' + path, async () => {
    const original = path.startsWith('visit.') ? '# ' + before + '\n\n[Visit](/visit)\n' : readFileSync('fixtures/'+path,'utf8');
    const src = '\uFEFF' + original.replace(/\r?\n/g,'\r\n');
    assert.ok(src.includes(before));
    const owner = await openSource(path.split('/').pop()!,src);
    const editor = readSheet(writeSheet(owner, owner.values));
    assert.equal(editor.source, undefined);
    const edit = editor.values.map(t => t === before ? 'Géysers, granite and red rock' : t);
    const updated = applySheet(owner,readSheet(writeSheet(editor,edit)));
    assert.equal(exportPage(updated,updated.values),src.replace(before,'Géysers, granite and red rock'));
    assert.equal(exportPage(owner,owner.values),src);
  });
}

test('the sheet omits code and destinations, and cannot change its own offsets or base text', async () => {
  const source = '<script>console.log("internal")</script><h1>Parks</h1><a href="/private">Parks</a>';
  const page = await openSource('parks.html', source);
  const raw = writeSheet(page, page.values);
  assert.doesNotMatch(raw,/internal|script|private|href|<h1>/);
  assert.equal(page.lines.length, 2);
  const foreign = JSON.parse(raw);
  foreign.source = { content: 'wrong' };
  foreign.lines[1].start = 0;
  foreign.values[1] = 'Yellowstone & Zion';
  const returned = readSheet(JSON.stringify(foreign));
  const changed = applySheet(page,returned);
  assert.equal(exportPage(changed,changed.values), source.replace('>Parks</a>', '>Yellowstone &amp; Zion</a>'));
  const newer = await openSource('parks.html', source + '\n');
  assert.throws(() => applySheet(newer,returned),/older version/);
  foreign.lines[1].text = 'Different';
  assert.throws(() => applySheet(page,readSheet(JSON.stringify(foreign))), /older version/);
});

test('invalid input and stale changes never produce partial output', async () => {
  assert.throws(() => decode(new Uint8Array([255]).buffer), /UTF-8/);
  assert.equal(decode(new TextEncoder().encode('\uFEFFHello\r\n').buffer),'\uFEFFHello\r\n');
  await assert.rejects(openSource('a.js','alert(1)'),/page file/);
  await assert.rejects(openSource('empty.html','<script>alert(1)</script>'), /couldn’t find/);
  await assert.rejects(openSource('big.html','a'.repeat(LIMIT+1)), /1.5 MB/);
  assert.throws(() => readSheet('not json'),/damaged/);
  const doc = await openSource('index.html','<h1>Heading</h1>');
  assert.throws(() => writeSheet(doc, ['']),/damaged/);
  assert.throws(() => exportPage(doc, []),/original page/);
  assert.equal(exportPage(doc, ['A < B']), '<h1>A &lt; B</h1>');
});

test('a returned sheet cannot turn a paragraph into another block', async () => {
  const doc = await openSource('page.mdx', 'Original paragraph\n');
  for (const text of ['# Heading', 'One\nTwo', '---', '<div>New block</div>', '1. New list']) {
    const edited = applySheet(doc,readSheet(writeSheet(doc,[text])));
    assert.throws(() => exportPage(edited,edited.values),/Markdown edits/);
  }
});

test('the wording sheet excludes script strings and data lists in the same component', async () => {
  const doc = await openSource('Home.tsx', 'const title = "Title in code"; const labels = ["Words in data"]; export default function Page() {return <main><h1>{title}</h1><p>Page introduction</p></main>}');
  assert.deepEqual(doc.values, ['Page introduction']);
  assert.doesNotMatch(writeSheet(doc,doc.values),/Title in code|Words in data/);
});
