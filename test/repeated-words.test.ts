import { test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, unzipSync, zipSync } from 'fflate';
import { fromZip, loadPage, pack } from '../src/admin/files/archive.ts';
import { holds, pagesWith, repeats, squash } from '../src/admin/files/repeats.ts';
import { changedFiles, changesAfter, pagesIn, together, wordingAfter, type Docs, type Step } from '../src/admin/files/steps.ts';

const old = 'Ridgeway Bakery, 12 Main Street';
const fresh = 'Ridgeway Bakery, 40 Oak Avenue';
const nav = (here: string) =>
  ['index', 'about', 'contact']
    .map((p) => `<a href="${p}.html"${p === here ? ' class="on" aria-current="page"' : ''}>${{ index: 'Home', about: 'About', contact: 'Contact' }[p]}</a>`)
    .join('\n  ');
const html = (name: string, body: string, title = 'Ridgeway') =>
  `\uFEFF<!doctype html>\r\n<title>${title}</title>\r\n<nav>\n  ${nav(name)}\n</nav>\n<main>${body}</main>\n<footer><p>${old}</p></footer>\n`;
const files = {
  'index.html': strToU8(html('index', '<h1>Fresh bread</h1>')),
  'about.html': strToU8(html('about', `<h1>About</h1><p>Find us at ${old}, by the park.</p>`, 'About')),
  'contact.html': strToU8(html('contact', '<p>See <a href="about.html">About</a> for our story.</p><img src="pic.jpg" alt="About">')),
  'style.css': strToU8('p{margin:0}'),
  'pic.jpg': new Uint8Array([9, 8, 7]),
};
const site = await fromZip(zipSync(files));
async function open(path: string, text: string, source = site) {
  const docs: Docs = new Map([[path, await loadPage(source, path)]]);
  const index = docs.get(path)!.values.findIndex((v) => squash(v) === text);
  assert.ok(index >= 0);
  const more = await pagesWith(source, [text], docs, () => true);
  return { docs: new Map([...docs, ...more]), field: { path, index } };
}
const read = (bytes: Uint8Array) => Buffer.from(bytes).toString(); // Keeps the byte order mark.
const text = (docs: Docs, places: { path: string; index: number }[]) =>
  places.map((p) => p.path + ': ' + squash(docs.get(p.path)!.values[p.index]));

test('one change reaches the same words on every page, and one undo takes it all back', async () => {
  const { docs, field } = await open('index.html', old);
  const found = repeats(site.pages, docs, new Map(), field, old, fresh);
  assert.deepEqual(text(docs, found.same), ['about.html: ' + old, 'contact.html: ' + old]);
  assert.deepEqual(text(docs, found.other), [`about.html: Find us at ${old}, by the park.`]);

  const heading: Step = { edits: [{ path: 'index.html', index: docs.get('index.html')!.values.indexOf('Fresh bread'), text: 'Warm bread' }], was: 'Fresh bread' };
  const single: Step = { edits: [{ ...field, text: fresh }], was: old };
  const grouped = together(single, found.same);
  const steps = [heading, grouped];
  assert.equal(pagesIn(grouped), 3);
  const changes = changesAfter(steps, docs, site.files);
  assert.equal(changes.size, 4);

  const result = { ...unzipSync(pack(site, changedFiles(changes.values(), docs))) };
  const sentence = `Find us at ${old}, by the park.`;
  for (const [path, bytes] of Object.entries(files)) {
    const before = read(bytes);
    const expected = path.endsWith('.html')
      ? before.replace(`<p>${old}</p>`, `<p>${fresh}</p>`).replace('Fresh bread', 'Warm bread')
      : undefined;
    assert.deepEqual(result[path], expected === undefined ? bytes : strToU8(expected), path);
  }
  assert.ok(read(result['about.html']).includes(sentence));

  // Nothing is left to offer, and the longer sentence is still named.
  const after = repeats(site.pages, docs, wordingAfter(changes.values(), docs), field, old, fresh);
  assert.deepEqual([after.same.length, after.other.length], [0, 1]);

  // Undo drops the last step only. Redo uses it again.
  const undone = changedFiles(changesAfter(steps.slice(0, 1), docs, site.files).values(), docs);
  assert.deepEqual([...undone.keys()], ['index.html']);
  assert.ok(read(undone.get('index.html')!).includes(old));
  assert.deepEqual({ ...unzipSync(pack(site, changedFiles(changesAfter([], docs, site.files).values(), docs))) }, files);
  assert.equal(changesAfter(steps, docs, site.files).size, 4);

  // Each page can be switched off on its own.
  const off: Step = { edits: [{ ...found.same[0], text: old }] };
  const kept = changesAfter([grouped, off], docs, site.files);
  assert.deepEqual([...kept.values()].map((c) => c.path), ['index.html', 'contact.html']);
});

test('a link changes in every menu, and the same word as a heading, title, description or part of a sentence stays', async () => {
  const { docs, field } = await open('index.html', 'About');
  const found = repeats(site.pages, docs, new Map(), field, 'About', 'Our story');
  assert.deepEqual(text(docs, found.same), ['about.html: About', 'contact.html: About']);
  const files = changedFiles(
    changesAfter([together({ edits: [{ ...field, text: 'Our story' }], was: 'About' }, found.same)], docs, site.files).values(),
    docs,
  );
  assert.equal(files.size, 3);
  for (const bytes of files.values()) assert.match(read(bytes), /<nav>[^]*>Our story<\/a>[^]*<\/nav>/);
  assert.match(read(files.get('about.html')!), /<title>About<\/title>[^]*<h1>About<\/h1>/);
  assert.match(read(files.get('contact.html')!), /See <a href="about.html">About<\/a> for[^]*alt="About"/);
  assert.equal(found.other.length, 4);
});

test('spacing and character codes do not hide the same words, and a footer split by line breaks still matches', async () => {
  const footer = (a: string) => `<footer><p>${a}<br>Denver &amp; Boulder</p></footer>`;
  const other = await fromZip(
    zipSync({
      'index.html': strToU8(footer('12 Main Street')),
      'a.html': strToU8(footer('12 Main\n      Street')),
      'b.html': strToU8(footer('&#49;2 Main Street')),
      'c.html': strToU8('<p>12 Main Street<br>Fort Collins</p>'),
      'd.html': strToU8('<p>112 Main Street</p><p>12 Main Streets</p>'),
      'e.html': strToU8('<p>12 Main Street</p>'),
    }),
  );
  const { docs, field } = await open('index.html', '12 Main Street', other);
  const found = repeats(other.pages, docs, new Map(), field, '12 Main Street');
  assert.deepEqual(found.same.map((p) => p.path), ['a.html', 'b.html']);
  assert.deepEqual(found.other.map((p) => p.path), ['c.html', 'e.html']);
});

test('the words on the same page count too, and a page with its own new wording is left alone', async () => {
  const other = await fromZip(
    zipSync({
      'index.html': strToU8('<header><a href="/">Menu</a></header><footer><a href="/">Menu</a></footer>'),
      'b.html': strToU8('<header><a href="/">Menu</a></header>'),
    }),
  );
  const { docs, field } = await open('index.html', 'Menu', other);
  assert.deepEqual(repeats(other.pages, docs, new Map(), field, 'Menu').same, [
    { path: 'index.html', index: docs.get('index.html')!.values.lastIndexOf('Menu') },
    { path: 'b.html', index: docs.get('b.html')!.values.indexOf('Menu') },
  ]);
  const own = new Map([['b.html', docs.get('b.html')!.values.map((v) => (v === 'Menu' ? 'Dishes' : v))]]);
  assert.deepEqual(repeats(other.pages, docs, own, field, 'Menu').same.map((p) => p.path), ['index.html']);
});

test('Markdown and component files follow the same rules', async () => {
  const other = await fromZip(
    zipSync({
      'src/pages/a.md': strToU8('# Opening hours\n\nOpen daily\n\nWe are\nOpen daily\n'),
      'src/pages/b.md': strToU8('## Opening hours\n\nOpen daily\n'),
      'src/pages/c.tsx': strToU8('export const C = () => <main><Link href="/x">Visit</Link><p>Go {where} <Link href="/x">Visit</Link></p></main>;'),
      'src/pages/d.tsx': strToU8('export const D = () => <nav><Link href="/x">\n  Visit\n</Link></nav>;'),
    }),
  );
  const daily = await open('src/pages/b.md', 'Open daily', other);
  const lines = repeats(other.pages, daily.docs, new Map(), daily.field, 'Open daily');
  assert.deepEqual([lines.same.length, lines.other.length], [1, 1]);
  const hours = await open('src/pages/b.md', 'Opening hours', other);
  assert.equal(repeats(other.pages, hours.docs, new Map(), hours.field, 'Opening hours').same.length, 0);
  const visit = await open('src/pages/d.tsx', 'Visit', other);
  const links = repeats(other.pages, visit.docs, new Map(), visit.field, 'Visit');
  assert.deepEqual([links.same.length, links.other.length], [1, 1]);
});

test('whole words only', () => {
  assert.ok(holds('Call  us\ntoday', 'us today'));
  assert.ok(holds('(About)', 'About'));
  assert.ok(!holds('Abouts', 'About'));
  assert.ok(!holds('Roundabout', 'about'));
  assert.ok(!holds('anything', ' '));
});
