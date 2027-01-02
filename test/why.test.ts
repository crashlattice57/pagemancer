/** Words that are hard to find again, why some can't be changed, and what people are told about it. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { checkPages } from '../src/cli/page-report.ts';
import { findBrowser } from '../src/cli/browser.ts';
import { pageLines } from '../src/cli/wizard.ts';
import { createAdmin } from '../src/core.ts';
import { buildIndex as build, indexFile } from '../src/engine/live-index.ts';
import { matchWords, spread, type PlacedText } from '../src/engine/page-match.ts';
import { numberLike, plainNumber } from '../src/engine/plain-number.ts';
import { writeEntry } from '../src/engine/live-write.ts';
import { buildImpact } from '../src/engine/impact.ts';
import { pageFiles } from '../src/engine/impact-scope.ts';
import { explainPage, explainWords, lineOf, unseenWords, wordServices } from '../src/engine/why.ts';
import { agentText, requestPage, requestText, sayPage, sayWhy } from '../src/engine/why-words.ts';
import { createSourceReader } from '../src/server/source.ts';
import { createFileState } from '../src/server/state/file.ts';
import { createLocalStorage } from '../src/server/storage/local.ts';

const file = (path: string, content: string) => ({ path, content });
const buildIndex = (files: { path: string; content: string }[]) => ({ entries: build(files), impact: buildImpact(files) });
const words = (text: string, run?: number): PlacedText => ({ text, kind: 'text', run });
/** Each sentence is its own; the pieces of one sentence are given as a list. */
const page = (...all: (string | string[])[]) => all.flatMap((s, i) => (Array.isArray(s) ? s : [s]).map((t) => words(t, i)));
const change = (f: { path: string; content: string }, from: string, to: string) => {
  const e = indexFile(f).find((x) => x.text === from);
  assert.ok(e, `"${from}" is indexed: ` + JSON.stringify(indexFile(f).map((x) => x.text)));
  return writeEntry(f.content, e, to);
};

test('a Markdown paragraph wrapped over several lines is one text, and only the changed line is rewritten', () => {
  for (const nl of ['\n', '\r\n']) {
    const f = file('a.md', ['# Trail', '', 'The trail follows the river', 'for two miles and it', 'ends at a bridge.', '', '- Bring water for', '  each person.', '- Start early.', '', '> Floods happen even', '> when it is dry.', ''].join(nl));
    const texts = indexFile(f).map((e) => e.text);
    assert.deepEqual(texts, ['Trail', 'The trail follows the river for two miles and it ends at a bridge.', 'Bring water for each person.', 'Start early.', 'Floods happen even when it is dry.']);
    assert.equal(change(f, texts[1], 'The trail follows the river for three miles and it ends at a bridge.'), f.content.replace('two', 'three'));
    assert.equal(change(f, texts[2], 'Bring water for every person.'), f.content.replace('each', 'every'));
    assert.equal(change(f, texts[4], 'Floods happen even when the sky is clear.'), f.content.replace('it is dry', 'the sky is clear'));
  }
});

test('a changed line of a wrapped paragraph never turns into a list, a heading or a quote', () => {
  const f = file('a.md', 'We open at\n8 in the morning\nevery day.\n');
  for (const to of ['We open at 8. in the morning every day.', 'We open at # in the morning every day.', 'We open at - in the morning every day.', 'We open at > in the morning every day.', 'every day.']) {
    const out = writeEntry(f.content, indexFile(f)[0], to);
    const again = indexFile(file('a.md', out));
    assert.deepEqual(again.map((e) => e.text), [to], out);
  }
});

test('lines that only look like one paragraph stay apart', () => {
  const texts = (content: string, path = 'a.md') => indexFile(file(path, content)).map((e) => e.text);
  assert.deepEqual(texts('One line  \nbroken on purpose\n'), ['One line', 'broken on purpose']);
  assert.deepEqual(texts('A heading\n=========\nWords\n'), ['A heading', 'Words']);
  assert.deepEqual(texts('Words\n## Heading\nMore\n'), ['Words', 'Heading', 'More']);
  assert.deepEqual(texts('One\n\n```\ncode here\nmore code\n```\n\nTwo\n'), ['One', 'Two']);
  assert.deepEqual(texts('| a b | c d |\n|---|---|\n| e f | g h |\n'), ['a b', 'c d', 'e f', 'g h']);
  assert.ok(!texts('Words here\n<Chart kind="x" />\nmore words\n', 'a.mdx').some((t) => t.includes('Chart')));
});

test('the same words are found with other quotes, dashes, spaces and capitals', () => {
  const { entries } = buildIndex([file('src/a.astro', `<p>"It's the best view," he said -- twice...</p><h2>Bring water</h2><p>Three\u00a0parks</p>`)]);
  const m = matchWords(page('“It’s the best view,” he said – twice…', 'BRING WATER', 'Three parks'), entries);
  assert.deepEqual(m.results.map((r) => entries[r.entry!]?.text.replace(/\u00a0/g, ' ')), [`"It's the best view," he said -- twice...`, 'Bring water', 'Three parks']);
});

test('a sentence cut up by a link or by an animation is one text', () => {
  const { entries } = buildIndex([file('src/faq.ts', `export const a = 'Yes, and you can see our plans for that.';\nexport const title = 'Wide skies';`)]);
  const m = matchWords(page(['Yes, and you can ', 'see our plans', ' for that.'], [...'Wide'], [...'skies'], 'Something else'), entries);
  assert.equal(entries[m.results[0].entry!].text, 'Yes, and you can see our plans for that.');
  assert.deepEqual(m.joined.get(0), [0, 1, 2]);
  const one = matchWords(page([...'Wide skies']), entries);
  assert.equal(entries[one.results[0].entry!].text, 'Wide skies');
});

test('words typed into a split sentence go to the piece they belong to', () => {
  const was = 'We connect the software you use.';
  const shown = ['We ', 'connect', ' the software you use.'];
  assert.deepEqual(spread(was, shown, was), shown);
  assert.deepEqual(spread(was, shown, 'We join the software you use.', [0, 1, 0]), ['We ', 'join', ' the software you use.']);
  assert.deepEqual(spread(was, shown, 'We connect the tools you use.', [0, 1, 0]), ['We ', 'connect', ' the tools you use.']);
  for (const to of ['', 'A', 'We', 'We connect', was + ' Today.', 'Today: ' + was, 'We can connect the software you use.', was.toUpperCase(), 'connect connect connect']) {
    assert.equal(spread(was, shown, to, [0, 1, 0]).join(''), to);
  }
});

test('words beside something the site fills in can be changed, and that can not', () => {
  const f = file('src/a.tsx', 'export default ({ n, park }) => <main><p>{`Ask one of our ${n} rangers about ${park}.`}</p></main>;');
  const { entries } = buildIndex([f, file('src/b.astro', '<p>Welcome to {park}, home of cliffs.</p>')]);
  const m = matchWords(page('Ask one of our 3 rangers about Zion.', 'Welcome to Zion, home of cliffs.'), entries);
  assert.deepEqual(m.filled.get(0)!.map((s) => (typeof s === 'string' ? s : entries[s].text.trim())).filter((s) => s.trim()).length >= 4, true);
  assert.ok(m.results[0].entry !== null && m.results[1].entry !== null);
  const e = entries.find((x) => x.text.includes('Ask one'))!;
  const out = writeEntry(f.content, e, 'Ask `any` ${x} of our ');
  assert.ok(out.includes('Ask \\`any\\` \\${x} of our ${n} rangers') || out.includes('Ask \\`any\\` $\\{x} of our ${n} rangers'), out);
  // Too little to go by: one short word is no proof.
  assert.equal(matchWords(page('Zion about 12 things'), entries).results[0].entry, null);
});

test('a price is changed as a number, and only in the record it stands in', () => {
  const f = file('src/shop.ts', `export const passes = [\n  { name: 'Day pass', price: 24.5 },\n  { name: 'Season pass', price: 1250 },\n];\nexport const other = { price: 24.5 };\nconst size = { width: 1250 };`);
  const { entries } = buildIndex([f]);
  assert.equal(entries.filter((e) => e.kind === 'number').length, 3, 'a width is not a price');
  const m = matchWords(page('Day pass', '$24.50', 'Season pass', '$1,250'), entries);
  const at = m.results.map((r) => entries[r.entry!]);
  assert.deepEqual([at[1].text, at[3].text], ['24.5', '1250']);
  assert.ok(at[1].start < f.content.indexOf('Season'));
  assert.equal(writeEntry(f.content, at[3], '$1,300'), f.content.replace('price: 1250', 'price: 1300'));
  for (const bad of ['free', '', '1; alert(1)', '1e9', '-4', '01', '1,2', 'NaN', '0x10', '${1}']) assert.throws(() => writeEntry(f.content, at[3], bad), /not a number/, bad);
  // Alone on the page, a number says nothing about where it is from.
  assert.equal(matchWords(page('$24.50'), entries).results[0].entry, null);
  assert.deepEqual(['1,250', '$24.99', ' 7 ', '1.250,00'].map(plainNumber), ['1250', '24.99', '7', null]);
  assert.deepEqual([numberLike('1,250', '1300'), numberLike('24.50', '26'), numberLike('2026', '2027'), numberLike('950', '1200'), numberLike('24.5', 'x')], ['1,300', '26.00', '2027', '1,200', 'x']);
});

test('words bound in a Vue template are read and written with both kinds of quotes kept whole', () => {
  const f = file('src/A.vue', `<template><p>{{ 'Open every day' }}</p><Card :label="'Plan your visit'" /></template>`);
  const e = indexFile(f).find((x) => x.text === 'Plan your visit')!;
  const out = writeEntry(f.content, e, `It's a "good" day`);
  assert.equal(indexFile(file('src/A.vue', out)).find((x) => x.attr === e.attr && x.start === e.start)?.text, `It's a "good" day`);
  assert.ok(indexFile(f).some((x) => x.text === 'Open every day'));
});

const SITE = [
  file('src/pages/index.tsx', `import { Hero } from '../components/Hero';\nexport default () => <main><Hero /><p>{first('The south gate opens at six. The north gate opens at eight.')}</p></main>;`),
  file('src/components/Hero.tsx', `const a = 'Three big';\nconst b = 'parks to visit';\nexport const Hero = () => <><h1>{a + ' ' + b + ' this year'}</h1><p>Plan a visit to the canyon before the summer crowds come</p></>;`),
  file('src/pages/other.tsx', `export default () => <p>Products</p>;`),
  file('content/news.md', 'We sell Products and read the map.\n'),
];

test('each reason is the one the files show', () => {
  const { entries } = buildIndex(SITE);
  const made = undefined;
  const ask = (text: string, unread: any[] = []) => explainWords([text], entries, SITE, unread, made)[0];
  assert.deepEqual(ask('The south gate opens at six.').why, 'part');
  assert.equal(ask('Plan a visit to the canyon before the autumn crowds come').why, 'older');
  assert.equal(ask('Plan a visit to the canyon before the autumn crowds come').file, 'src/components/Hero.tsx');
  assert.equal(ask('Nobody wrote this sentence anywhere at all').why, 'none');
  assert.equal(ask('2026').why, 'number');
  assert.equal(ask('August 27, 2026').why, 'number');
  assert.equal(ask('★').why, 'number');
  const out = ask('Left out of the settings on purpose', [{ path: 'words/a.json', content: '{\n"a": "Left out of the settings on purpose"}', setting: true }]);
  assert.deepEqual(out, { why: 'folder', file: 'words/a.json', line: 2 });
  assert.equal(ask('Made by a server template here', [{ path: 'views/a.twig', content: '<p>Made by a server template here</p>', setting: false }]).why, 'file');
});

test('a word or two in an unrelated file is not given as the reason', () => {
  const { entries } = buildIndex(SITE);
  const made = { paths: new Set(['src/pages/index.tsx']), entries: entries.filter((e) => e.file === 'src/pages/index.tsx'), files: [SITE[0]] };
  assert.equal(explainWords(['Products'], entries, SITE, [], made)[0].why, 'none');
  assert.equal(explainWords(['the map'], entries, SITE, [{ path: 'docs/log.md', content: 'we looked at the map today', setting: true }], made)[0].why, 'none');
});

test('hostile and endless wording is answered quickly and without an error', () => {
  const { entries } = buildIndex(SITE);
  const nasty = ['(((((((((((((((a+)+)+)+)+$', '\\', '[', '$&', '\u0000', ' '.repeat(2000), 'a'.repeat(2000), 'a b '.repeat(500), '.*'.repeat(900), '“'.repeat(500), '1'.repeat(2000), '\ud800'];
  const from = Date.now();
  const reasons = explainWords(nasty, entries, SITE, [{ ...SITE[3], setting: true }]);
  assert.equal(reasons.length, nasty.length);
  for (const r of reasons) assert.equal(typeof sayWhy(r), 'string');
  for (const text of nasty) lineOf(SITE[0].content, text);
  assert.ok(Date.now() - from < 3000);
});

test('the page as a whole gets one cause, and none when little is fixed', () => {
  const none = (n: number) => Array.from({ length: n }, () => ({ why: 'none' as const }));
  const texts = (n: number) => Array.from({ length: n }, (_, i) => `Sentence number ${i} of this page`);
  assert.equal(explainPage(texts(3), none(3), { total: 50, editable: 47 }), null);
  assert.equal(explainPage(texts(30), none(30), { total: 50, editable: 20 })!.cause, 'unknown');
  assert.deepEqual(explainPage(texts(30), none(30), { total: 50, editable: 20 }, ['Sanity']), { cause: 'service', services: ['Sanity'] });
  assert.equal(explainPage([], [], { total: 0, editable: 0, status: 404 })!.cause, 'missing');
  const older = Array.from({ length: 6 }, () => ({ why: 'older' as const, file: 'a.tsx', says: 'An older one' }));
  assert.equal(explainPage(texts(6), older, { total: 60, editable: 54 })!.cause, 'older', 'two versions are worth saying while most still match');
  const folder = Array.from({ length: 30 }, () => ({ why: 'folder' as const, file: 'words/en.json' }));
  assert.deepEqual(explainPage(texts(30), folder, { total: 50, editable: 20 }), { cause: 'folder', places: ['words'] });
  assert.equal(explainPage(texts(30), folder, { total: 50, editable: 20 }, [], ['about.html', 'src/About.tsx'])!.cause, 'copy');
  // Written anew: the page's own files say a lot that is nowhere on it.
  const lost = { file: 'a.tsx', says: 'We used to say this here' };
  const anew = explainPage(texts(12), none(12), { total: 60, editable: 48, written: 20, unseen: 18, lost });
  assert.deepEqual([anew!.cause, anew!.example!.apart], ['older', true]);
  assert.match(sayPage(anew!, { total: 60, editable: 48 }).text, /which isn't on the page/);
  assert.equal(explainPage(texts(12), none(12), { total: 60, editable: 48, written: 20, unseen: 4, lost }), null, 'a few hidden messages are normal');
});

test('the files of a page, and the sentences in them that are not on it', () => {
  const { entries, impact } = buildIndex(SITE);
  const routes = [{ url: '/', file: 'src/pages/index.tsx' }, { url: '/other', file: 'src/pages/other.tsx' }] as any;
  const mine = pageFiles(impact, routes, '/')!;
  assert.deepEqual([...mine.all].sort(), ['src/components/Hero.tsx', 'src/pages/index.tsx']);
  assert.equal(pageFiles(impact, routes, '/nowhere'), null);
  const counts = unseenWords(entries, mine.own, new Set());
  assert.equal(counts.unseen, counts.written);
  assert.equal(counts.lost!.file, 'src/components/Hero.tsx');
  assert.equal(unseenWords(entries, mine.own, new Set(entries.keys())).unseen, 0);
});

test('every reason and every cause is said in full sentences, without the words of a developer', () => {
  const at = { file: 'src/a.tsx', line: 4, says: 'Like this' };
  const all = (['pieces', 'part', 'changed', 'older', 'folder', 'file', 'code', 'number', 'none'] as const).flatMap((why) => [sayWhy({ why, ...at }, ['Sanity']), ...(['pieces', 'number', 'none'].includes(why) ? [sayWhy({ why }, [])] : [])]);
  const causes = (['missing', 'copy', 'older', 'folder', 'file', 'pieces', 'service', 'unknown', 'mixed'] as const).map((cause) => sayPage({ cause, places: ['a', 'b'], services: ['Sanity', 'Shopify'], example: { page: 'x', file: 'a', says: 'y' } }, { total: 10, editable: 2 }));
  for (const s of [...all, ...causes.flatMap((c) => [c.title, c.text, c.fix])]) {
    assert.ok(s && !/undefined|null|\bnode\b|entry|index\b|regex|—/i.test(s), s);
  }
  const ask = requestText('Old   words', { why: 'none' });
  assert.match(ask, /^The words “Old words” should say:\n/);
  assert.match(requestPage({ cause: 'missing' }, { total: 0, editable: 0 }), /not found/);
  const note = agentText({ page: '/about', fixed: Array.from({ length: 60 }, (_, i) => ({ text: 'Words ' + i, why: 'none' as const })), cause: { cause: 'unknown' }, counts: { total: 90, editable: 30 } });
  assert.match(note, /and 20 more/);
  assert.match(note, /change no wording/);
});

test('where a site keeps its words is read from what it is built with', () => {
  assert.deepEqual(wordServices('{"dependencies":{"@sanity/client":"1","pg":"8","react":"19"}}'), ['Sanity', 'a database']);
  assert.deepEqual(wordServices('not json'), []);
  assert.deepEqual(wordServices('{}', [file('a.ts', "fetch('https://x.test/wp-json/wp/v2/posts')")]), ['WordPress']);
});

async function folder(t: any, files: Record<string, string>) {
  const dir = await fs.mkdtemp(join(tmpdir(), 'pm-why-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const [path, content] of Object.entries(files)) {
    await fs.mkdir(dirname(join(dir, path)), { recursive: true });
    await fs.writeFile(join(dir, path), content);
  }
  return dir;
}
const FILES = {
  'package.json': '{"dependencies":{"astro":"5","@supabase/supabase-js":"2"}}',
  'src/pages/index.astro': '<html><head><title>Parks</title></head><body><h1>Three big parks</h1><p>Plan your visit today</p></body></html>',
  'src/pages/old.astro': '<h1>Old page here</h1>',
  'words/extra.json': '{ "a": "Kept in a folder that is left out" }',
  'server/views/mail.twig': '<p>Kept in a server file over here</p>',
  '.env': 'KEY="a very secret sentence here"',
};

test('the editor can ask why, within limits, and is told no more than the person may know', async (t) => {
  const dir = await folder(t, FILES);
  const data = await folder(t, {});
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source', sourceDirs: ['src'] } as any, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(data), source: createSourceReader(storage, ['src']) } as any);
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const invite = await app.auth.invite('editor@example.invalid', 'Editor', 'editor');
  const editor = (await app.auth.useLink(invite.token, 'other-password-1'))!;
  const ask = async (body: unknown, user: any = owner) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/source/why', { method: 'POST', headers: { 'x-site-admin': '1', ...(user ? { authorization: 'Bearer ' + await app.auth.sessionFor(user) } : {}) }, body: JSON.stringify(body) }));
    return { status: r.status, body: await r.json() as any };
  };
  assert.equal((await ask({ texts: ['x'] }, null)).status, 401);
  const left = await ask({ texts: ['Kept in a folder that is left out'], url: '/' }, editor);
  assert.deepEqual(left.body.reasons, [{ why: 'folder', file: 'words/extra.json', line: 1 }]);
  const view = { texts: ['Kept in a server file over here'], url: '/' };
  assert.equal((await ask(view)).body.reasons[0].file, 'server/views/mail.twig');
  assert.deepEqual((await ask(view, editor)).body.reasons, [{ why: 'none' }], 'files of the server are for the owner');
  for (const user of [owner, editor]) assert.deepEqual((await ask({ texts: ['a very secret sentence here'] }, user)).body.reasons, [{ why: 'none' }]);
  assert.deepEqual((await ask({ texts: ['Nobody wrote this down anywhere'] })).body.services, ['Supabase']);
  // Nothing a browser sends can make it fail or answer without end.
  for (const body of [{}, { texts: 'x' }, { texts: [1, null, {}] }, { texts: ['x'], url: 5, status: 'x', total: -1, editable: 1e99, lost: 'x', written: {} }, { texts: ['x'], url: '//%zz', lost: { file: 1 } }]) assert.equal((await ask(body)).status, 200, JSON.stringify(body));
  assert.equal((await ask({ texts: Array.from({ length: 900 }, (_, i) => 'words ' + i) })).body.reasons.length, 300);
  assert.equal((await ask({ texts: [], status: 404, url: '/gone' })).body.page.cause, 'missing');
});

test('a number can only be published as a number', async (t) => {
  const dir = await folder(t, { 'src/shop.ts': `export const p = [{ name: 'Day pass', price: 24 }];\n` });
  const data = await folder(t, {});
  const storage = createLocalStorage({ dir });
  const source = createSourceReader(storage, ['src']);
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source', sourceDirs: ['src'] } as any, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(data), source } as any);
  await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const editor = (await app.auth.useLink((await app.auth.invite('editor@example.invalid', 'Editor', 'editor')).token, 'other-password-1'))!;
  const post = async (op: string, body: unknown) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, { method: 'POST', headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(editor) }, body: JSON.stringify(body) }));
    return { status: r.status, body: await r.json() as any };
  };
  const was = (await storage.read('src/shop.ts'))!;
  const text = Buffer.from(was.bytes).toString();
  const e = indexFile(file('src/shop.ts', text)).find((x) => x.kind === 'number')!;
  const edit = (newText: string) => post('source/apply', { path: 'src/shop.ts', edits: [{ start: e.start, end: e.end, was: '24', newText }] });
  const bad = await edit('1), fetch("//x.test"), (1');
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /number|digits/i);
  assert.equal((await edit('26')).status, 200);
  const publish = (content: string) => post('publish', { message: 'x', changes: [{ path: 'src/shop.ts', content, baseSha: was.sha }] });
  assert.ok((await publish(text.replace('24', 'fetch("//x.test")'))).status >= 400, 'code in place of a number is refused');
  assert.ok((await publish(text.replace('price', 'cost'))).status >= 400);
  assert.equal((await publish(text.replace('24', '26'))).status, 200);
});

test('doctor reads the pages without a browser too, and says what is wrong with each', async (t) => {
  const dir = await folder(t, FILES);
  const pages: Record<string, [number, string]> = {
    '/': [200, '<html><head><title>Parks</title></head><body><h1>Three big parks</h1><p>Plan your visit today</p><p>Kept in a folder that is left out</p></body></html>'],
    '/old': [404, '<h1>Not found</h1>'],
  };
  const server = createServer((req, res) => {
    const [status, html] = pages[req.url!] ?? [500, ''];
    res.writeHead(status, { 'content-type': 'text/html' }).end(html);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const reader = createSourceReader(createLocalStorage({ dir }), ['src']);
  const check = await checkPages(origin, reader, { browser: null });
  assert.equal(check.browser, false);
  const [home, old] = ['/', '/old'].map((u) => check.pages.find((p) => p.url === u)!);
  assert.deepEqual([home.total, home.editable], [3, 2]);
  assert.deepEqual(home.fixed, [{ text: 'Kept in a folder that is left out', why: 'folder', file: 'words/extra.json', line: 1 }]);
  assert.equal(old.cause!.cause, 'missing');
  const said = pageLines(check).join('\n');
  assert.match(said, /2 of 3 pieces of text can be changed/);
  assert.match(said, /words\/extra\.json/);
  assert.match(said, /The site has no page here/);
  assert.match(said, /No Chrome, Edge or Chromium was found/);
  const one = await checkPages(origin, reader, { browser: null, most: 1 });
  assert.equal(one.pages.length + one.more, 2);
  // A site that is down is a problem on every page, and never a crash.
  server.close();
  const down = await checkPages('http://127.0.0.1:1', reader, { browser: null });
  assert.ok(down.pages.every((p) => p.problem));
});

test('a browser is found where it is usually installed, or where CHROME_PATH says', () => {
  const at = (path: string) => (p: string) => p === path;
  assert.equal(findBrowser({ PATH: ['/usr/bin', '/opt/x'].join(process.platform === 'win32' ? ';' : ':') }, 'linux', (p) => p.replaceAll('\\', '/') === '/opt/x/chromium')?.replaceAll('\\', '/'), '/opt/x/chromium');
  assert.equal(findBrowser({ HOME: '/Users/a' }, 'darwin', at('/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge')), '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  assert.equal(findBrowser({ PROGRAMFILES: 'C:\\Program Files' }, 'win32', at('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe')), 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.equal(findBrowser({ CHROME_PATH: '/nowhere' }, 'linux', () => false), undefined);
});
