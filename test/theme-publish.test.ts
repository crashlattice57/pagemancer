/** Who may publish a change to the site's design values, and that nothing else can ride along with one. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { DESIGN_OWNER, onlyTheme, themeProblem } from '../src/server/guard.ts';
import type { ThemeVariable } from '../src/engine/theme.ts';

async function admin(t: any, files: Record<string, string>, settings: Record<string, unknown> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-theme-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', ...settings }, { secret: randomUUID(), setupCode: randomUUID() },
    { storage, state: createFileState(join(dir, '.private')) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', randomUUID());
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const editor = (await app.auth.useLink(invite.token, randomUUID()))!;
  const call = async (method: string, op: string, body: unknown, user: any) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method, headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: method === 'GET' ? undefined : JSON.stringify(body),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return {
    dir, storage, owner, editor,
    get: (op: string, user: any = owner) => call('GET', op, undefined, user),
    publish: (changes: unknown[], user: any = owner, more = {}) => call('POST', 'publish', { message: 'Change the look', changes, ...more }, user),
    revert: (id: string, user: any = owner) => call('POST', 'revert', { id }, user),
    sha: async (path: string) => (await storage.read(path))!.sha,
    text: (path: string) => readFile(join(dir, path), 'utf8'),
  };
}

const CSS = `@layer base {
  :root {
    --background: 0 0% 100%;
    --primary: 221.2 83.2% 53.3%;
    --radius: 0.5rem;
  }
  .dark { --background: 222.2 84% 4.9%; }
}

.card { border-radius: var(--radius); background: hsl(var(--background)); }
`;
const APP = 'export default function App() {\n  return <main><h1>Yellowstone</h1><p>The first national park.</p></main>;\n}\n';
const SOURCE = {
  'src/index.css': CSS,
  'src/App.tsx': APP,
  'styles/loose.css': ':root { --outside: 1px; }\n',
  'public/vendor.min.css': ':root{--vendor:1px}',
  'public/pagemancer/app.css': ':root { --editor-own: 1px; }\n',
};
const MORE = 'That change touches more of the stylesheet than its colors, fonts and sizes, so it was not published.';

test('the site\'s design values reach the admin from the stylesheets in its own folders', async t => {
  const s = await admin(t, SOURCE, { kind: 'source', sourceDirs: ['src', 'public'] });
  for (const user of [s.owner, s.editor]) {
    const r = await s.get('theme', user);
    assert.equal(r.status, 200);
    assert.equal(r.body.head, await s.storage.head());
    assert.deepEqual(r.body.variables.map((v: ThemeVariable) => [v.file, v.scope, v.name, v.value, v.kind, v.group]), [
      ['src/index.css', 'base', '--background', '0 0% 100%', 'color', 'colors'],
      ['src/index.css', 'base', '--primary', '221.2 83.2% 53.3%', 'color', 'colors'],
      ['src/index.css', 'base', '--radius', '0.5rem', 'length', 'buttons'],
      ['src/index.css', 'dark', '--background', '222.2 84% 4.9%', 'color', 'colors'],
    ]);
    for (const v of r.body.variables as ThemeVariable[]) assert.equal(CSS.slice(v.start, v.end), v.value);
  }
  const file = await s.get('file?path=src%2Findex.css');
  assert.deepEqual(file.body, { path: 'src/index.css', sha: await s.sha('src/index.css'), content: CSS });
  for (const path of ['styles/loose.css', 'public/vendor.min.css', 'public/pagemancer/app.css', 'package.json']) {
    assert.equal((await s.get('file?path=' + encodeURIComponent(path))).status, 404, path);
  }
});

test('an owner publishes a new design value as one commit, and can undo it', async t => {
  const s = await admin(t, SOURCE, { kind: 'source', sourceDirs: ['src'] });
  const next = CSS.replace('221.2 83.2% 53.3%', '160 84% 39%');
  const r = await s.publish([{ path: 'src/index.css', content: next, baseSha: await s.sha('src/index.css') }]);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await s.text('src/index.css'), next);
  const history = await s.storage.history({ limit: 50 });
  assert.deepEqual(history[0].files, [{ path: 'src/index.css', status: 'modified' }]);
  assert.deepEqual([history[0].message, history[0].email, history[0].viaEditor], ['Change the look', 'owner@example.invalid', true], 'made by the person who published, like a wording change');
  assert.equal((await s.get('theme')).body.variables.find((v: ThemeVariable) => v.name === '--primary').value, '160 84% 39%');
  // Several values in one go, light and dark.
  const both = next.replace('0.5rem', '0.75rem').replace('222.2 84% 4.9%', '160 30% 6%');
  assert.equal((await s.publish([{ path: 'src/index.css', content: both, baseSha: await s.sha('src/index.css') }])).status, 200);
  assert.equal((await s.storage.history({ limit: 50 })).length, history.length + 1, 'one commit for one publish');
  assert.equal((await s.revert(r.body.commit, s.editor)).status, 403, 'an editor cannot undo a design change');
  const undone = await s.revert((await s.storage.history({ limit: 1 }))[0].id);
  assert.equal(undone.status, 200, JSON.stringify(undone.body));
  assert.equal(await s.text('src/index.css'), next);
});

test('somebody with the editor role cannot change the design, whatever they send', async t => {
  const s = await admin(t, SOURCE, { kind: 'source', sourceDirs: ['src'] });
  const sha = await s.sha('src/index.css');
  for (const [what, content] of Object.entries({
    'one value': CSS.replace('0.5rem', '0.75rem'),
    'a value and a rule': CSS.replace('0.5rem', '0.75rem') + 'body { display: none }\n',
    'nothing at all': CSS,
  })) {
    for (const more of [{ baseSha: sha }, {}, { baseSha: 'f'.repeat(40) }]) {
      const r = await s.publish([{ path: 'src/index.css', content, ...more }], s.editor);
      assert.equal(r.status, 403, what);
      assert.equal(r.body.error, DESIGN_OWNER);
    }
  }
  assert.equal((await s.publish([{ path: 'src/index.css', delete: true, baseSha: sha }], s.editor)).body.error, DESIGN_OWNER);
  assert.equal(await s.text('src/index.css'), CSS);
  // Wording is still theirs to change, in the same publish as before.
  const words = await s.publish([{ path: 'src/App.tsx', content: APP.replace('Yellowstone', 'Yosemite'), baseSha: await s.sha('src/App.tsx') }], s.editor);
  assert.equal(words.status, 200, JSON.stringify(words.body));
  // One file they may not change holds back the whole publish.
  const mixed = await s.publish([
    { path: 'src/App.tsx', content: APP.replace('Yellowstone', 'Zion'), baseSha: await s.sha('src/App.tsx') },
    { path: 'src/index.css', content: CSS.replace('0.5rem', '0.75rem'), baseSha: sha },
  ], s.editor);
  assert.equal(mixed.status, 403);
  assert.match(await s.text('src/App.tsx'), /Yosemite/);
});

test('nothing but design values gets into a stylesheet, also from an owner', async t => {
  const s = await admin(t, SOURCE, { kind: 'source', sourceDirs: ['src'] });
  const sha = await s.sha('src/index.css');
  const one = CSS.replace('0.5rem', '0.75rem');
  for (const [what, content] of Object.entries({
    'a rule added after the value': one + 'body { display: none }\n',
    'an import added before it': '@import url(//evil.example/x.css);\n' + one,
    'another rule changed': one.replace('border-radius: var(--radius)', 'border-radius: 0; background: url(//evil.example/t.gif)'),
    'a new variable': one.replace('--radius:', '--tracker: url(//evil.example/t.gif);\n    --radius:'),
    'a variable taken out': one.replace('    --radius: 0.75rem;\n', ''),
    'a variable renamed': one.replace('--radius:', '--rounded:'),
    'a note added': one.replace('--radius:', '/* hi */ --radius:'),
    'only a space': CSS.replace('--radius: ', '--radius:  '),
    'the whole file replaced': 'body { display: none }\n',
    'an empty file': '',
  })) {
    const r = await s.publish([{ path: 'src/index.css', content, baseSha: sha }]);
    assert.equal(r.status, 403, what);
    assert.equal(r.body.error, MORE, what);
    assert.equal((await s.publish([{ path: 'src/index.css', content }])).status, 403, what + ', with no version named');
  }
  for (const [value, said] of Object.entries({
    '0.75rem; } body { display: none': 'That value has something in it that a design value cannot hold, such as ; { } or a line break.',
    '0.75rem } .x { color: red': 'That value has something in it that a design value cannot hold, such as ; { } or a line break.',
    '0.75rem;\n    --tracker: url(//evil.example/t.gif)': 'That value has something in it that a design value cannot hold, such as ; { } or a line break.',
    'url(//evil.example/t.gif)': 'That is not a size the site can use. Try one like 12px or 0.75rem.',
    'red': 'That is not a size the site can use. Try one like 12px or 0.75rem.',
  })) {
    const r = await s.publish([{ path: 'src/index.css', content: CSS.replace('0.5rem', value), baseSha: sha }]);
    assert.equal(r.status, 403, value);
    assert.ok(r.body.error === said || r.body.error === MORE, `${JSON.stringify(value)}: ${r.body.error}`);
  }
  assert.equal((await s.publish([{ path: 'src/index.css', content: CSS.replace('0.5rem', 'red'), baseSha: sha }])).body.error, 'That is not a size the site can use. Try one like 12px or 0.75rem.');
  assert.equal((await s.publish([{ path: 'src/index.css', delete: true, baseSha: sha }])).body.error, 'Stylesheets cannot be deleted from the admin.');
  assert.equal((await s.publish([{ path: 'src/new.css', content: ':root { --a: 1px; }', baseSha: null }])).body.error, 'New stylesheets cannot be created from the admin.');
  assert.equal((await s.publish([{ path: 'src/index.css', base64: Buffer.from(one).toString('base64'), baseSha: sha }])).status, 400);
  for (const path of ['styles/loose.css', 'public/vendor.min.css', 'public/pagemancer/app.css']) {
    const r = await s.publish([{ path, content: ':root { --outside: 2px; }\n' }]);
    assert.equal(r.status, 403, path);
    assert.equal(r.body.error, 'This file cannot be changed from the admin.');
  }
  assert.equal(await s.text('src/index.css'), CSS, 'nothing was written by any of it');
  // A stylesheet a developer changed meanwhile is handed back to combine with, like any other file.
  await s.storage.commit({ message: 'Code', author: { name: 'Dev', email: 'dev@example.invalid' }, changes: [{ path: 'src/index.css', content: CSS + '.new { color: red }\n' }] });
  const late = await s.publish([{ path: 'src/index.css', content: one, baseSha: sha }]);
  assert.equal(late.status, 409);
  assert.deepEqual(late.body.conflicts, [{ path: 'src/index.css', sha: await s.sha('src/index.css'), content: CSS + '.new { color: red }\n' }]);
  const again = await s.publish([{ path: 'src/index.css', content: one + '.new { color: red }\n', baseSha: await s.sha('src/index.css') }]);
  assert.equal(again.status, 200, JSON.stringify(again.body));
});

const PAGE = `<!doctype html>
<html lang="en">
<head>
<title>Three Parks</title>
<link rel="stylesheet" href="styles.css">
<style>
  :root { --ink: #10231c; }
</style>
</head>
<body>
<h1>Yellowstone</h1>
<p>The first national park.</p>
</body>
</html>
`;
const SHEET = ':root {\n  --paper: #f6f1e7;\n  --gap: 1.5rem;\n}\nbody { background: var(--paper); color: var(--ink); padding: var(--gap); }\n';

test('a site of plain pages: the stylesheet and the style block of a page both hold design values', async t => {
  const s = await admin(t, { 'index.html': PAGE, 'styles.css': SHEET, 'pagemancer/app.css': ':root { --editor-own: 1px; }\n', 'drafts/old.css': ':root { --old: 1px; }\n' }, { exclude: ['drafts/**'] });
  const list = await s.get('theme', s.editor);
  assert.deepEqual(list.body.variables.map((v: ThemeVariable) => [v.file, v.name, v.value]), [['index.html', '--ink', '#10231c'], ['styles.css', '--paper', '#f6f1e7'], ['styles.css', '--gap', '1.5rem']]);

  const sheet = SHEET.replace('#f6f1e7', '#fffdf8');
  const page = PAGE.replace('#10231c', '#0b1512');
  for (const change of [{ path: 'styles.css', content: sheet }, { path: 'index.html', content: page }]) {
    const r = await s.publish([{ ...change, baseSha: await s.sha(change.path) }], s.editor);
    assert.equal(r.status, 403, change.path);
    assert.equal(r.body.error, DESIGN_OWNER, change.path);
  }
  const bad = await s.publish([{ path: 'index.html', content: PAGE.replace('#10231c', 'red; } body { display: none'), baseSha: await s.sha('index.html') }], s.editor);
  assert.equal(bad.status, 403);
  const smuggled = await s.publish([{ path: 'index.html', content: page.replace('</style>', 'body { background: url(//evil.example/t.gif) }</style>'), baseSha: await s.sha('index.html') }], s.editor);
  assert.equal(smuggled.status, 403);
  assert.match(smuggled.body.error, /adds a script, an embed or a form/);
  assert.equal(await s.text('index.html'), PAGE);
  assert.equal((await s.publish([{ path: 'index.html', content: PAGE.replace('Yellowstone', 'Yosemite'), baseSha: await s.sha('index.html') }], s.editor)).status, 200, 'wording is still theirs');

  assert.equal((await s.publish([{ path: 'styles.css', content: sheet + 'body { display: none }\n', baseSha: await s.sha('styles.css') }])).body.error, MORE);
  const both = await s.publish([{ path: 'styles.css', content: sheet, baseSha: await s.sha('styles.css') }, { path: 'index.html', content: page.replace('Yellowstone', 'Yosemite'), baseSha: await s.sha('index.html') }]);
  assert.equal(both.status, 200, JSON.stringify(both.body));
  assert.equal(await s.text('styles.css'), sheet);
  assert.deepEqual((await s.storage.history({ limit: 1 }))[0].files.map((f) => f.path).sort(), ['index.html', 'styles.css'], 'one commit for both');
  assert.equal((await s.publish([{ path: 'drafts/old.css', content: ':root { --old: 2px; }\n' }])).status, 403);
  assert.equal((await s.publish([{ path: 'pagemancer/app.css', content: ':root { --editor-own: 2px; }\n' }])).status, 403);
});

test('the two checks say the same as the engine, in whole sentences', () => {
  assert.equal(themeProblem('a.css', SHEET, SHEET), null);
  assert.equal(themeProblem('a.css', SHEET, SHEET.replace('1.5rem', '2rem')), null);
  assert.equal(themeProblem('a.css', SHEET, SHEET.replace('1.5rem', 'wide')), 'That is not a size the site can use. Try one like 12px or 0.75rem.');
  assert.equal(themeProblem('a.css', SHEET, SHEET + ' '), MORE);
  assert.equal(onlyTheme('index.html', PAGE, PAGE), false);
  assert.equal(onlyTheme('index.html', PAGE, PAGE.replace('#10231c', '#000')), true);
  assert.equal(onlyTheme('index.html', PAGE, PAGE.replace('#10231c', 'nonsense')), true);
  assert.equal(onlyTheme('index.html', PAGE, PAGE.replace('#10231c', '#000').replace('Yellowstone', 'Zion')), false);
  assert.equal(onlyTheme('index.html', PAGE, PAGE.replace('Yellowstone', 'Zion')), false);
});
