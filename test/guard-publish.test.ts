/** What the server checks about a change itself, whatever the browser says: Undo, sections, page settings and pictures. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createAdmin, createFileState, createLocalStorage } from '../src/index.ts';
import { writeHead } from '../src/engine/head.ts';
import { SourceDoc } from '../src/engine/source.ts';
import { movesSections } from '../src/server/guard.ts';

async function admin(t: any, files: Record<string, string | Buffer>, settings: Record<string, unknown> = {}, change: (s: any) => void = () => undefined) {
  const dir = await mkdtemp(join(tmpdir(), 'pm-guard-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
  const storage = createLocalStorage({ dir });
  change(storage);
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
    publish: (changes: unknown[], user: any = editor, more = {}) => call('POST', 'publish', { message: 'Change', changes, ...more }, user),
    revert: (id: string, user: any = editor) => call('POST', 'revert', { id }, user),
    sha: async (path: string) => (await storage.read(path))!.sha,
    text: (path: string) => readFile(join(dir, path), 'utf8'),
  };
}

test('an editor\'s undo is judged by the files of that commit, not by what the History list says', async t => {
  const s = await admin(t, { 'index.html': '<!doctype html><title>Home</title><p>Hello</p>', 'server.js': 'one();\n' }, {}, storage => {
    const real = storage.history;
    // A list somebody managed to forge: every entry claims to have touched one page only.
    storage.history = async (o: any) => (await real(o)).map((c: any) => ({ ...c, files: [{ path: 'index.html', status: 'modified' }] }));
  });
  const code = await s.storage.commit({ message: 'Code', author: { name: 'Dev', email: 'dev@example.invalid' }, changes: [{ path: 'server.js', content: 'two();\n' }] });
  const refused = await s.revert(code.commit!);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(await s.text('server.js'), 'two();\n');
  const words = await s.publish([{ path: 'index.html', content: '<!doctype html><title>Home</title><p>Hi</p>', baseSha: await s.sha('index.html') }]);
  assert.equal((await s.revert(words.body.commit)).status, 200, 'a change to a page is still undone');
  assert.equal((await s.revert('0'.repeat(40))).status, 403, 'a commit that is not there is refused');
  assert.equal((await s.revert(code.commit!, s.owner)).status, 200);
});

const page = (body: string, head = '<title>Parks</title>\n<meta name="description" content="Three parks">') => `<!doctype html>\n<html lang="en">\n<head>\n${head}\n</head>\n<body>\n${body}\n</body>\n</html>\n`;
const ONE = '<section class="card"><h2>Yellowstone</h2><p>Geysers <a href="/a">and</a> bison</p></section>';
const TWO = '<section class="card"><h2>Zion</h2><p>Sandstone</p><img src="/zion.jpg" alt=""></section>';
const THREE = '<div class="row"><a class="btn" href="/a"><img src="/i.png" alt=""></a><a class="btn" href="/b">Go</a></div>';
const PAGE = page(`${ONE}\n${TWO}\n${THREE}`);

test('moving, copying and removing parts is told apart from changing words and pictures', () => {
  for (const [what, body] of Object.entries({
    moved: `${TWO}\n${ONE}\n${THREE}`, copied: `${ONE}\n${ONE}\n${TWO}\n${THREE}`, removed: `${ONE}\n${THREE}`,
    'a picture removed': `${ONE}\n${TWO.replace(/<img[^>]*>/, '')}\n${THREE}`, 'a button copied': `${ONE}\n${TWO}\n${THREE.replace('</div>', '<a class="btn" href="/b">Go</a></div>')}`,
    'a paragraph added': `${ONE.replace('</section>', '<p>More</p></section>')}\n${TWO}\n${THREE}`,
  })) assert.equal(movesSections(PAGE, page(body)), true, what);
  const twins = (...names: string[]) => page(names.map(n => `<section><h2>${n}</h2></section>`).join(''));
  assert.equal(movesSections(twins('Zion', 'Yosemite', 'Glacier'), twins('Yosemite', 'Zion', 'Glacier')), true, 'two sections that look alike');
  assert.equal(movesSections(twins('Zion', 'Yosemite', 'Glacier'), twins('Zion', 'Glacier', 'Glacier')), false, 'the same words typed twice');
  for (const [what, body] of Object.entries({
    words: `${ONE.replace('Yellowstone', 'Old <strong>Faithful</strong>')}\n${TWO}\n${THREE}`,
    'a link taken out of a sentence': `${ONE.replace('<a href="/a">and</a>', 'and')}\n${TWO}\n${THREE}`,
    'a line break': `${ONE}\n${TWO.replace('Sandstone', 'Sand<br>stone')}\n${THREE}`,
    'an emptied heading': `${ONE}\n${TWO.replace('Zion', '')}\n${THREE}`,
    'a new picture': `${ONE}\n${TWO.replace('/zion.jpg', '/new.jpg')}\n${THREE}`,
  })) assert.equal(movesSections(PAGE, page(body)), false, what);
  assert.equal(movesSections(page('<picture><source srcset="/a.webp"><img src="/a.jpg" alt=""></picture>'), page('<picture><img src="/b.jpg" alt=""></picture>')), false, 'another size of an old picture goes with it');
  const PICTURE = '<picture><source srcset="/a.webp" type="image/webp"><source srcset="/a.avif" type="image/avif"><img class="hero" src="/a.jpg" alt=""></picture>';
  assert.equal(movesSections(page(PICTURE), page('<picture><img class="hero" src="/b.jpg" alt="A lake"></picture>')), false, 'a picture replaced, its other sizes dropped');
  assert.equal(movesSections(page(PICTURE), page(PICTURE.replace('<source srcset="/a.avif" type="image/avif">', ''))), false, 'one of the other sizes dropped');
  for (const [what, now] of Object.entries({
    'the picture taken out of its frame': '<picture><source srcset="/a.webp" type="image/webp"><source srcset="/a.avif" type="image/avif"></picture>',
    'the picture and its other sizes taken out': '<picture></picture>',
    'a second picture put in': PICTURE.replace('</picture>', '<img src="/b.jpg" alt=""></picture>'),
    'a second picture in place of the other sizes': '<picture><img src="/b.jpg" alt=""><img class="hero" src="/a.jpg" alt=""></picture>',
    'another size added': PICTURE.replace('<img', '<source srcset="/c.webp"><img'),
    'something else put in': PICTURE.replace('</picture>', '<a href="/b">Go</a></picture>'),
  })) assert.equal(movesSections(page(PICTURE), page(now)), true, what);
  assert.equal(movesSections(page('<table><tr><td>Open</td><td>Closed</td></tr></table>'), page('<table><tr><td>Closed</td><td>Open</td></tr></table>')), false, 'two words swapped in a table is typing');
});

test('parts with nothing but words in them are told apart when they change places', () => {
  const row = (tag: string, ...words: string[]) => page(words.map(w => `<${tag}>${w}</${tag}>`).join('\n'));
  for (const tag of ['section', 'div', 'p', 'h2']) {
    assert.equal(movesSections(row(tag, 'Alpha', 'Beta'), row(tag, 'Beta', 'Alpha')), true, tag + ' swapped');
    assert.equal(movesSections(row(tag, 'Alpha', 'Beta', 'Gamma'), row(tag, 'Beta', 'Gamma', 'Alpha')), true, tag + ' moved round');
    assert.equal(movesSections(row(tag, 'Alpha', 'Beta', 'Gamma'), row(tag, 'Beta', 'Alpha', 'Delta')), true, tag + ' swapped, with another one edited');
    assert.equal(movesSections(row(tag, 'Alpha', 'Alpha', 'Beta'), row(tag, 'Alpha', 'Beta', 'Alpha')), true, tag + ' swapped beside one that looks the same');
    assert.equal(movesSections(row(tag, 'Alpha', 'Beta'), row(tag, 'Beta ', '\nAlpha')), true, tag + ' swapped, with a space added');
    assert.equal(movesSections(row(tag, 'Alpha', 'Alpha', 'Beta'), row(tag, 'Delta', 'Beta', 'Alpha')), true, tag + ' swapped beside a twin that was edited');
    assert.equal(movesSections(row(tag, 'Alpha', 'Beta'), row(tag, 'Alpha one', 'Beta two')), false, tag + ' both edited');
    assert.equal(movesSections(row(tag, 'Monday', 'Tuesday'), row(tag, 'Tuesday', 'Wednesday')), false, tag + ' retyped one further on');
    assert.equal(movesSections(row(tag, 'Alpha', 'Alpha'), row(tag, 'Beta', 'Alpha')), false, tag + ' one of two alike edited');
  }
});

test('an editor who may not move sections cannot swap two that hold only words, and can edit both', async t => {
  const two = (a: string, b: string) => page(`<section>${a}</section><section>${b}</section>`);
  const s = await admin(t, { 'index.html': two('Alpha', 'Beta') }, { editor: { structure: false } });
  const send = async (content: string, user: any = s.editor) => s.publish([{ path: 'index.html', content, baseSha: await s.sha('index.html') }], user);
  const refused = await send(two('Beta', 'Alpha'));
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(refused.body.error, 'You do not have permission to move sections.');
  assert.equal(await s.text('index.html'), two('Alpha', 'Beta'));
  assert.equal((await send(two('Alpha one', 'Beta two'))).status, 200);
  assert.equal((await send(two('Beta two', 'Alpha one'), s.owner)).status, 200);
});

test('an editor who may not move sections cannot publish a page where they are moved', async t => {
  const s = await admin(t, { 'index.html': PAGE }, { editor: { structure: false } });
  const send = async (content: string, user: any = s.editor, more = {}) => s.publish([{ path: 'index.html', content, baseSha: await s.sha('index.html'), ...more }], user);
  const moved = page(`${TWO}\n${ONE}\n${THREE}`);
  const refused = await send(moved);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(refused.body.error, 'You do not have permission to move sections.');
  assert.equal((await send(moved, s.editor, { baseSha: undefined })).status, 403, 'leaving out the version changes nothing');
  assert.equal((await send(moved, s.editor, { baseSha: 'f'.repeat(40) })).status, 409, 'an out of date page is combined first');
  assert.equal((await s.publish([{ path: 'new.html', content: page(`${TWO}\n${ONE}\n${THREE}`, '<title>New</title>\n<meta name="description" content="">'), baseSha: null }], s.editor, { copyOf: { 'new.html': 'index.html' } })).status, 403);
  assert.equal((await send(PAGE.replace('Yellowstone', 'Glacier'))).status, 200);
  assert.equal((await send(moved, s.owner)).status, 200);
});

test('an editor who may not change page settings cannot publish them, and can still add a page', async t => {
  const s = await admin(t, { 'index.html': PAGE }, { editor: { seo: false } });
  const send = async (content: string, user: any = s.editor) => s.publish([{ path: 'index.html', content, baseSha: await s.sha('index.html') }], user);
  for (const content of [PAGE.replace('>Parks<', '>Win a prize<'), PAGE.replace('Three parks', 'Win a prize'), PAGE.replace('</head>', '<meta name="robots" content="noindex">\n</head>'),
    PAGE.replace('</head>', '<link rel="canonical" href="https://elsewhere.invalid/">\n</head>'), PAGE.replace('<body>', '<body><meta name="robots" content="noindex">')]) {
    const r = await send(content);
    assert.equal(r.status, 403, content);
    assert.equal(r.body.error, 'You do not have permission to change Google and sharing settings.');
  }
  assert.equal((await send(PAGE.replace('Yellowstone', 'Glacier'))).status, 200);
  // A new page gets its own name and starts with no description, the way the New page button makes it.
  const doc = new SourceDoc(await s.text('index.html'));
  writeHead(doc, { title: 'Winter & snow', ogTitle: '', description: '', ogDescription: '' });
  const add = (content: string) => s.publish([{ path: 'winter.html', content, baseSha: null }], s.editor, { copyOf: { 'winter.html': 'index.html' } });
  assert.equal((await add(doc.text.replace('content=""', 'content="Win a prize"'))).status, 403);
  assert.equal((await add(doc.text.replace('</head>', '<meta name="robots" content="noindex">\n</head>'))).status, 403);
  const made = await add(doc.text);
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await send(PAGE.replace('>Parks<', '>Our parks<'), s.owner)).status, 200);
});

test('a picture is only replaced by someone who saw the one that is there now', async t => {
  const s = await admin(t, { 'index.html': PAGE, 'images/zion.png': Buffer.from([1, 2, 3]) });
  const png = (n: number) => Buffer.from([n, n, n]).toString('base64');
  const old = await s.sha('images/zion.png');
  for (const user of [s.editor, s.owner]) {
    for (const more of [{}, { baseSha: null }, { baseSha: 'f'.repeat(40) }]) {
      const r = await s.publish([{ path: 'images/zion.png', base64: png(9), ...more }], user);
      assert.equal(r.status, 409, JSON.stringify(more));
      assert.equal(r.body.error, 'Someone else changed these files while you were editing.');
      assert.deepEqual(r.body.conflicts, [{ path: 'images/zion.png', sha: old, content: null }]);
    }
  }
  assert.equal((await s.publish([{ path: 'images/zion.png', base64: png(9), baseSha: old }])).status, 200);
  assert.equal((await s.publish([{ path: 'images/new.png', base64: png(7), baseSha: old }])).status, 409, 'a new file has no version to carry');
  assert.equal((await s.publish([{ path: 'images/new.png', base64: png(7) }])).status, 200);
});

test('pages that are not UTF-8 are listed on their own, and a page that failed for another reason is not', async t => {
  const old = Buffer.from('<!doctype html><title>Caf\xe9</title><p>Cr\xe8me</p>', 'latin1');
  const s = await admin(t, { 'index.html': old, 'about.html': PAGE, 'blog/menu.html': old, 'lost.html': PAGE.replace('Zion', 'Lost') }, {}, storage => {
    const read = storage.read;
    storage.read = async (path: string, ref?: string) => {
      if (path === 'lost.html') throw new Error('storage is not answering');
      return read(path, ref);
    };
  });
  const site = await s.get('site');
  assert.equal(site.status, 200);
  assert.deepEqual(site.body.pages.map((p: any) => p.path), ['about.html']);
  assert.deepEqual(site.body.unreadable, ['blog/menu.html', 'index.html']);
});
