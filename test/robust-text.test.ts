/** Pages that are not plain UTF-8: an older text format is refused untouched, and a byte order mark survives an edit. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createAdmin } from '../src/core.ts';
import { indexFile } from '../src/engine/live-index.ts';
import { SourceDoc } from '../src/engine/source.ts';
import { createFileState } from '../src/server/state/file.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';
import { addVercelRedirect } from '../src/server/upkeep.ts';

const OLD_FORMAT = "This page is saved in an older text format, so it can't be edited here. Ask your developer to save it as UTF-8.";
const MARK = Buffer.from([0xef, 0xbb, 0xbf]);

async function admin(t: any, files: Record<string, string | Buffer>, settings: Record<string, unknown> = {}) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-text-'));
  const data = await fs.mkdtemp(join(tmpdir(), 'pm-text-data-'));
  t.after(() => Promise.all([fs.rm(dir, { recursive: true, force: true }), fs.rm(data, { recursive: true, force: true })]));
  for (const [path, content] of Object.entries(files)) {
    await fs.mkdir(dirname(join(dir, path)), { recursive: true });
    await fs.writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', ...settings }, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(data) });
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const editor = (await app.auth.useLink(invite.token, 'other-password-1'))!;
  const call = async (method: string, op: string, body: unknown, user: any) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, {
      method, headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: method === 'GET' ? undefined : JSON.stringify(body),
    }));
    return { status: r.status, body: await r.json() as any };
  };
  return {
    dir, storage, owner, editor,
    post: (op: string, body: unknown, user: any = owner) => call('POST', op, body, user),
    get: (op: string, user: any = owner) => call('GET', op, undefined, user),
    bytes: (path: string) => fs.readFile(join(dir, path)),
  };
}

test('a page in an older text format is refused with a reason and its bytes stay as they were', async t => {
  const old = Buffer.from('<!doctype html><title>Caf\xe9</title><p>Cr\xe8me br\xfbl\xe9e</p>', 'latin1');
  const s = await admin(t, { 'menu.html': old, 'index.html': '<!doctype html><title>Home</title><p>Hello</p>' });
  const opened = await s.get('file?path=menu.html');
  assert.equal(opened.status, 422);
  assert.equal(opened.body.error, OLD_FORMAT);
  const sha = (await s.storage.read('menu.html'))!.sha;
  const changed = await s.post('publish', { message: 'Edit the menu', changes: [{ path: 'menu.html', content: '<!doctype html><title>Menu</title><p>Soup</p>', baseSha: sha }] }, s.editor);
  assert.equal(changed.status, 422);
  assert.equal(changed.body.error, OLD_FORMAT);
  assert.deepEqual(await s.bytes('menu.html'), old);
  const site = await s.get('site');
  assert.equal(site.status, 200, 'one old page does not stop the list of pages');
  assert.deepEqual(site.body.pages.map((p: any) => p.path), ['index.html']);
  assert.equal((await s.get('file?path=index.html')).status, 200);
});

test('an owner cannot write over a page in an older text format either', async t => {
  const old = Buffer.from('<!doctype html><title>Caf\xe9</title><p>Cr\xe8me br\xfbl\xe9e</p>', 'latin1');
  const s = await admin(t, { 'menu.html': old, 'index.html': '<!doctype html><title>Home</title><p>Hello</p>' });
  const sha = (await s.storage.read('menu.html'))!.sha;
  const head = await s.storage.head();
  const changed = await s.post('publish', { message: 'Edit the menu', changes: [{ path: 'menu.html', content: '<!doctype html><title>Menu</title><p>Soup</p>', baseSha: sha }] });
  assert.equal(changed.status, 422);
  assert.equal(changed.body.error, OLD_FORMAT);
  assert.deepEqual(await s.bytes('menu.html'), old);
  // One unreadable file stops the whole publish before any of it is written.
  const both = await s.post('publish', { message: 'Edit two pages', changes: [
    { path: 'index.html', content: '<!doctype html><title>Home</title><p>Hello again</p>', baseSha: (await s.storage.read('index.html'))!.sha },
    { path: 'menu.html', content: '<!doctype html><title>Menu</title><p>Soup</p>', baseSha: sha },
  ] });
  assert.equal(both.status, 422);
  assert.equal((await s.bytes('index.html')).toString(), '<!doctype html><title>Home</title><p>Hello</p>');
  assert.deepEqual(await s.bytes('menu.html'), old);
  assert.equal(await s.storage.head(), head, 'nothing was committed');
  // A picture is not text and is replaced as before.
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x01]);
  assert.equal((await s.post('publish', { message: 'Add a picture', changes: [{ path: 'media/logo.png', base64: png.toString('base64') }] })).status, 200);
  const again = await s.post('publish', { message: 'Replace the picture', changes: [{ path: 'media/logo.png', base64: Buffer.from([0x89, 0x50, 0xff]).toString('base64'), baseSha: (await s.storage.read('media/logo.png'))!.sha }] });
  assert.equal(again.status, 200, JSON.stringify(again.body));
  // A page in an older format can still be removed.
  const gone = await s.post('publish', { message: 'Remove the menu', changes: [{ path: 'menu.html', delete: true, baseSha: sha }] });
  assert.equal(gone.status, 200, JSON.stringify(gone.body));
});

test('an editor cannot undo a change to a page in an older text format', async t => {
  const page = '<!doctype html><title>Home</title><p>Hello</p>';
  const old = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(page + '<script src="/old.js"></script>', 'utf16le')]);
  const s = await admin(t, { 'index.html': old });
  const sha = (await s.storage.read('index.html'))!.sha;
  // The page was put right outside the editor, which itself refuses to write over a file it cannot read.
  const cleaned = await s.storage.commit({ message: 'Remove the script', author: { name: 'Owner', email: 'owner@example.invalid' }, changes: [{ path: 'index.html', content: page, baseSha: sha }] });
  assert.ok(cleaned.commit);
  const undo = await s.post('revert', { id: cleaned.commit }, s.editor);
  assert.equal(undo.status, 422);
  assert.equal(undo.body.error, OLD_FORMAT);
  assert.equal((await s.bytes('index.html')).toString('utf8'), page, 'the page is as the owner left it');
  assert.equal((await s.post('revert', { id: cleaned.commit })).status, 200, 'an owner can still put the exact old file back');
  assert.deepEqual(await s.bytes('index.html'), old);
});

test('an edit to a page that starts with a byte order mark keeps the mark and changes only the edited words', async t => {
  const page = '<!doctype html><html><head><title>Home</title></head><body><h1>Hello</h1><p>Open every day</p></body></html>\n';
  const s = await admin(t, { 'index.html': Buffer.concat([MARK, Buffer.from(page)]) });
  const site = await s.get('site');
  assert.equal(site.body.pages[0].title, 'Home');
  assert.equal(site.body.pages[0].words, 4, 'the page is read as a browser reads it');
  const opened = await s.get('file?path=index.html');
  assert.equal(opened.status, 200);
  assert.equal(opened.body.content, '﻿' + page);

  const doc = new SourceDoc(opened.body.content);
  assert.deepEqual(doc.warnings, []);
  assert.ok(doc.annotated().startsWith('<!doctype html>'), 'the copy shown in the editor starts at the markup');
  const p = doc.find(n => n.tag === 'p')!;
  doc.setInner(p.id, 'Open most days');
  assert.equal(doc.text, '﻿' + page.replace('Open every day', 'Open most days'));
  const done = await s.post('publish', { message: 'Edit the hours', changes: [{ path: 'index.html', content: doc.text, baseSha: opened.body.sha }] }, s.editor);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(await s.bytes('index.html'), Buffer.concat([MARK, Buffer.from(page.replace('Open every day', 'Open most days'))]));
});

test('on a site built from code, a byte order mark survives an edit and an old-format file is left out', async t => {
  const home = 'export default function Home() {\n  return <h1>Three Parks</h1>;\n}\n';
  const facts = '{\n  "tagline": "Walk the long way round"\n}\n';
  const s = await admin(t, {
    'app/page.tsx': Buffer.concat([MARK, Buffer.from(home)]),
    'content/facts.json': Buffer.concat([MARK, Buffer.from(facts)]),
    'content/old.md': Buffer.from('# Caf\xe9\n\nOpen daily.\n', 'latin1'),
    'content/new.md': '# News\n\nFresh bread on Fridays.\n',
  }, { kind: 'source' });
  const index = await s.get('source/index');
  assert.equal(index.status, 200);
  const texts = (file: string) => index.body.entries.filter((e: any) => e.file === file).map((e: any) => e.text);
  assert.deepEqual(texts('content/old.md'), []);
  assert.ok(texts('content/new.md').includes('Fresh bread on Fridays.'));
  assert.deepEqual(texts('content/facts.json'), ['Walk the long way round']);
  assert.equal((await s.get('source/file?path=content/old.md')).status, 422);

  const entry = index.body.entries.find((e: any) => e.file === 'app/page.tsx' && e.text === 'Three Parks');
  const applied = await s.post('source/apply', { path: 'app/page.tsx', edits: [{ start: entry.start, end: entry.end, newText: 'Four Parks', was: 'Three Parks' }] }, s.editor);
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  const done = await s.post('publish', { message: 'Edit the heading', changes: [{ path: 'app/page.tsx', content: applied.body.content, baseSha: applied.body.sha }] }, s.editor);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(await s.bytes('app/page.tsx'), Buffer.concat([MARK, Buffer.from(home.replace('Three Parks', 'Four Parks'))]));

  const fact = index.body.entries.find((e: any) => e.file === 'content/facts.json');
  const changed = await s.post('source/apply', { path: 'content/facts.json', edits: [{ start: fact.start, end: fact.end, newText: 'Take the short cut' }] }, s.editor);
  const saved = await s.post('publish', { message: 'Edit the tagline', changes: [{ path: 'content/facts.json', content: changed.body.content, baseSha: changed.body.sha }] }, s.editor);
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(await s.bytes('content/facts.json'), Buffer.concat([MARK, Buffer.from(facts.replace('Walk the long way round', 'Take the short cut'))]));

  // An owner cannot write over the old-format file either.
  const old = await s.storage.read('content/old.md');
  const over = await s.post('publish', { message: 'Rewrite the old page', changes: [{ path: 'content/old.md', content: '# Cafe\n\nOpen daily.\n', baseSha: old!.sha }] });
  assert.equal(over.status, 422);
  assert.equal(over.body.error, OLD_FORMAT);
  assert.deepEqual(await s.bytes('content/old.md'), Buffer.from('# Caf\xe9\n\nOpen daily.\n', 'latin1'));
});

test('reading the pieces of a file is the same with and without a byte order mark', () => {
  const files: Record<string, string> = {
    'p.tsx': 'export default () => <p title="Map">\n  Hello you\n</p>;\nconst a = "Some text";',
    'p.astro': '---\nconst a = "Some text";\n---\n<p title="Map">Hello you</p>',
    'p.vue': '<template><p title="Map">Hello you</p></template>', 'p.svelte': '<p title="Map">Hello you</p>',
    'p.json': '{"a":"Some text"}', 'p.yaml': 'a: Some text\nb: "Other text"\n',
    'p.md': '---\ntitle: Some text\n---\n\n# Hello you\n\nWords here.\n', 'p.mdx': '---\ntitle: First\n---\nHello you\n',
    'p.html': '<!doctype html><title>A</title><p>Hi there</p>',
  };
  for (const [path, content] of Object.entries(files)) {
    const plain = indexFile({ path, content });
    const marked = indexFile({ path, content: '﻿' + content });
    assert.ok(plain.length > 0, path);
    assert.deepEqual(marked.map(e => [e.kind, e.text, e.start - 1, e.end - 1]), plain.map(e => [e.kind, e.text, e.start, e.end]), path);
  }
  const vercel = '{\n  "cleanUrls": true\n}\n';
  assert.equal(addVercelRedirect('﻿' + vercel, '/a', '/b'), '﻿' + addVercelRedirect(vercel, '/a', '/b'));
});
