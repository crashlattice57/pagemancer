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
import { findPlaces, matchWords, placesOf, spread, type PlacedText } from '../src/engine/page-match.ts';
import { numberLike, plainNumber } from '../src/engine/plain-number.ts';
import { writeEntry } from '../src/engine/live-write.ts';
import { buildImpact } from '../src/engine/impact.ts';
import { pageFiles } from '../src/engine/impact-scope.ts';
import { explainPage, explainWords, lineOf, unseenWords, wordServices } from '../src/engine/why.ts';
import { agentText, requestPage, requestText, sayPage, sayWhy } from '../src/engine/why-words.ts';
import { codeProblem } from '../src/server/guard.ts';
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

test('Markdown around a value from a data file can be changed, and the value stays', () => {
  const f = file('index.md', 'Welcome to {{ site.name }}, and stay for *a while*.\n\n# {{ title }}\n');
  const { entries } = buildIndex([f]);
  const m = matchWords(page(['Welcome to Three Parks, and stay for ', 'a while', '.'], 'Home'), entries);
  const first = m.filled.get(0)!;
  assert.deepEqual(first.map((s) => (typeof s === 'string' ? s.trim() : entries[s].text)).filter(Boolean), ['Welcome to', 'Three Parks', ', and stay for']);
  const e = entries.find((x) => x.text.startsWith(', and'))!;
  assert.equal(writeEntry(f.content, e, ', and stay {{ x }} for'), f.content.replace('and stay for', 'and stay {{ x }} for'));
  assert.equal(m.results[3].entry, null);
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

test('a page made before the last publish is still matched, whatever kind of text it was', () => {
  const now = file('src/a.tsx', "export const passes = [{ name: 'Day pass', price: 1300 }];\nconst title = 'Wide blue skies';\nexport default ({ p }) => <p>{`${p.name} has been a national park since ${p.year}.`}</p>;");
  const { entries } = buildIndex([now]);
  const renamed = [{ from: ' became a national park in ', to: ' was made a national park in ' }, { from: ' was made a national park in ', to: ' has been a national park since ' }, { from: '1250', to: '1300' }, { from: 'Wide skies', to: 'Wide blue skies' }];
  const seen = (...all: (string | string[])[]) => matchWords(page(...all), entries, undefined, undefined, renamed);
  const say = (m: ReturnType<typeof matchWords>, i: number) => entries[m.results[i].entry!]?.text.trim();
  for (const text of ['Zion became a national park in 1919.', 'Zion was made a national park in 1919.', 'Zion has been a national park since 1919.']) assert.equal(say(seen(text), 0), 'has been a national park since', text);
  const m = seen('Day pass', '$1,250', [...'Wide skies']);
  assert.deepEqual([say(m, 1), say(m, 2)], ['1300', 'Wide blue skies']);
  assert.deepEqual([...m.behind], [1, 2]);
  assert.equal(seen('Zion is a national park.').results[0].entry, null);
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
  for (const text of ['14 lb', '9:40 PM', '9:40 p.m.', '14 h to 17 h 30 min', '6:00 PM, Sun, Jan 3', '17½ hours']) assert.equal(ask(text).why, 'number', text);
  for (const text of ['Gate 4 is closed', '3 rangers wanted']) assert.notEqual(ask(text).why, 'number', text);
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
  // A planner full of weights and times, and a few words that are not in the files.
  const filled = [...Array.from({ length: 31 }, () => ({ why: 'number' as const })), ...none(4)];
  assert.equal(explainPage(texts(35), filled, { total: 226, editable: 161 }, ['Supabase']), null);
  assert.equal(explainPage(texts(35), [...filled].reverse().map((r, i) => (i < 25 ? { why: 'none' as const } : r)), { total: 226, editable: 100 })!.cause, 'unknown');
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
  const all = (['pieces', 'part', 'changed', 'older', 'folder', 'file', 'code', 'number', 'owner', 'none'] as const).flatMap((why) => [sayWhy({ why, ...at }, ['Sanity']), ...(['pieces', 'number', 'none'].includes(why) ? [sayWhy({ why }, [])] : [])]);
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
  'src/pages/broken.astro': '<h1>Broken page here</h1>',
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

test('a number can only be published as a number, by an owner', async (t) => {
  const dir = await folder(t, { 'src/shop.ts': `export const p = [{ name: 'Day pass', price: 24 }];\n` });
  const data = await folder(t, {});
  const storage = createLocalStorage({ dir });
  const source = createSourceReader(storage, ['src']);
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source', sourceDirs: ['src'] } as any, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(data), source } as any);
  const owner = await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const editor = (await app.auth.useLink((await app.auth.invite('editor@example.invalid', 'Editor', 'editor')).token, 'other-password-1'))!;
  const post = async (op: string, body: unknown, user: any = editor) => {
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/' + op, { method: 'POST', headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(user) }, body: JSON.stringify(body) }));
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
  const publish = (content: string, user?: any) => post('publish', { message: 'x', changes: [{ path: 'src/shop.ts', content, baseSha: was.sha }] }, user);
  assert.ok((await publish(text.replace('24', 'fetch("//x.test")'))).status >= 400, 'code in place of a number is refused');
  assert.ok((await publish(text.replace('price', 'cost'))).status >= 400);
  // What something costs is up to an owner.
  const price = await publish(text.replace('24', '26'));
  assert.equal(price.status, 403);
  assert.match(price.body.error, /price/);
  assert.equal((await publish(text.replace('24', '26'), owner)).status, 200);
});

test('doctor reads the pages without a browser too, and says what is wrong with each', async (t) => {
  const dir = await folder(t, FILES);
  const pages: Record<string, [number, string]> = {
    '/': [200, '<html><head><title>Parks</title></head><body><h1>Three big parks</h1><p>Plan your visit today</p><p>Kept in a folder that is left out</p></body></html>'],
    '/old': [404, '<h1>Not found</h1>'],
    '/broken': [500, '<h1>Error</h1>'],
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
  assert.match(check.pages.find((p) => p.url === '/broken')!.problem!, /error \(500\)/);
  const said = pageLines(check).join('\n');
  assert.match(said, /2 of 3 pieces of text can be changed/);
  assert.match(said, /words\/extra\.json/);
  assert.match(said, /The site has no page here/);
  assert.match(said, /No Chrome, Edge or Chromium was found/);
  const one = await checkPages(origin, reader, { browser: null, most: 1 });
  assert.equal(one.pages.length + one.more, 3);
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

test('words in a Vue template can never become code, typed or published', () => {
  for (const [before, was] of [[`<template>\n<img :alt="'Park guide'" />\n</template>\n`, 'Park guide'], [`<template>\n<p>{{ 'Park guide' }}</p>\n</template>\n`, 'Park guide'], ['<template>\n<p>{{ `Park guide ${n}` }}</p>\n</template>\n', 'Park guide ']] as const) {
    const f = file('a.vue', before);
    for (const evil of ['x&#39;+alert(1)+&#39;', 'x&#39+alert(1)+&#39', 'x&apos;+alert(1)+&apos;', 'x&#x27;+alert(1)+&#x27;', 'x&#96;+alert(1)+&#96;', 'x&grave;+alert(1)+&grave;', '&#36;{alert(1)}', "x'+alert(1)+'", "' }}<img src=x onerror=alert(1)>{{ '", 'xx }} yy', 'x&quot; onclick=&quot;alert(1)']) {
      // Some of these are harmless signs in one place: a brace in an attribute, a ' between backticks.
      const harmless = before.includes('{{') ? before.includes('`') && evil === "x'+alert(1)+'" : /^x(?:x \}|&quot;)/.test(evil);
      if (!harmless) assert.ok(codeProblem('a.vue', before, before.replace(was, () => evil)), 'published as it is: ' + evil);
      const after = change(f, was, evil);
      const raw = after.split('\n')[1];
      assert.ok(!/&(?!amp;|quot;)/.test(raw), raw);
      if (raw.startsWith('<p>')) assert.equal(raw.match(/\}\}/g)?.length ?? 0, before.split('\n')[1].match(/\}\}/g)?.length ?? 0, raw);
      // What was typed is what is read back, unless it can't be told from code, and then nobody can change it.
      assert.equal(indexFile(file('a.vue', after))[0]?.text, evil, raw);
      if (!/<img/.test(evil)) assert.equal(codeProblem('a.vue', before, after), null, raw);
    }
  }
});

test('a number stays a number, and one that is for the code is not wording', () => {
  for (const [path, before, after] of [['data/p.json', '{"price": 24.99}', '{"price": }'], ['src/p.ts', 'export const p = { price: 24.99 };', 'export const p = { price:  };'], ['src/p.ts', 'export const p = { price: 24.99 };', 'export const p = { price: x };']] as const) assert.ok(codeProblem(path, before, after), after);
  const names = (code: string) => indexFile(file('src/c.ts', code)).map((e) => e.attr);
  assert.deepEqual(names('export const c = { maxAge: 3600, perPage: 10, tracesSampleRate: 1, storage: 5, retryCount: 3, pageCount: 4, lineCount: 9 };'), []);
  assert.deepEqual(names('export const c = { price: 1, unitPrice: 2, year_founded: 1872, reviewCount: 5, seats: 9 };'), ['price', 'unitPrice', 'year_founded', 'reviewCount', 'seats']);
});

test('a number is only taken from a record when the page says what it is', () => {
  const find = (code: string, ...shown: string[]) => {
    const { entries } = buildIndex([file('src/t.ts', 'export const t = [' + code + ']')]);
    return matchWords(page(...shown), entries).results.map((r) => (r.entry === null ? null : entries[r.entry].text));
  };
  assert.deepEqual(find("{ title: 'Angels Landing', rating: 5, minutes: 5 }", 'Angels Landing', '5 min read'), ['Angels Landing', null]);
  assert.deepEqual(find("{ name: 'Starter plan', users: 10, price: 10 }", 'Starter plan', 'Up to 10 users', '$10'), ['Starter plan', null, null], 'it can be the name of something');
  assert.deepEqual(find("{ name: 'Starter plan', users: 10, price: 10 }", 'Starter plan', '$10 per month'), ['Starter plan', '10']);
  assert.deepEqual(find("{ name: 'Park shop', founded: 2026 }", 'Park shop', '© 2026'), ['Park shop', null]);
  assert.deepEqual(find("{ name: 'Honey pot', stock: 3 }", 'Honey pot', 'Cart (3)'), ['Honey pot', null]);
  assert.deepEqual(find("{ name: 'Honey pot', stock: 3 }", 'Honey pot', '3'), ['Honey pot', null]);
  assert.deepEqual(find("{ name: 'Honey pot', stock: 3 }", 'Honey pot', '3 in stock'), ['Honey pot', '3']);
  assert.deepEqual(find("{ name: 'Great tour', seats: 9, price: 45, rating: 4.8, reviewCount: 128 }", 'Great tour', '9 seats', '$', '45', '4.8', '128 reviews'), ['Great tour', '9', null, '45', '4.8', '128']);
  assert.deepEqual(find("{ value: 63, label: 'National parks' }", '63', 'National parks'), ['63', 'National parks']);
  assert.deepEqual(find("{ name: 'Member plan', price: 29 }", 'Member plan', '$29/mo'), ['Member plan', '29']);
  // A shop with the same price thousands of times.
  const { entries } = buildIndex([file('a.json', JSON.stringify(Array.from({ length: 20_000 }, (_, i) => ({ name: 'Pass ' + i, price: 24.5 }))))]);
  const since = Date.now();
  const m = matchWords(page('Pass 700', '$24.50'), entries);
  assert.equal(entries[m.results[1].entry!].start > entries[m.results[0].entry!].start, true);
  assert.ok(Date.now() - since < 3000, 'took ' + (Date.now() - since));
});

test('a filled-in sentence is only found when all it always says is there', () => {
  const { entries } = buildIndex([file('a.tsx', 'export const Hi = ({ n }) => <p>{`Hello ${n}, welcome back to the shop`}</p>')]);
  const m = matchWords(page('Hello world', 'Hello Ann, welcome back to the shop'), entries);
  assert.equal(m.results[0].entry, null);
  assert.equal(m.results[1].entry, 0);
});

test('words with a space more or less are other words', () => {
  const { entries } = buildIndex([file('a.ts', "export const a = { one: 'Everyday gear', two: 'Login', three: 'We connect it all' }")]);
  const find = (...shown: (string | string[])[]) => matchWords(page(...shown), entries).results[0].entry;
  assert.equal(find('Every day gear'), null);
  assert.equal(find('Log in'), null);
  assert.equal(find(['Log ', 'in']), null);
  assert.equal(find(['We', 'connect', 'it', 'all']), 2);
  assert.equal(find(['We ', 'connect', ' it all']), 2);
});

test('a sentence is found again in its own template after the file moved', () => {
  const code = 'export const A = ({ n }) => <p>{`Hello ${n}, welcome to the park`}</p>;\nexport const B = ({ n }) => <p>{`Hello ${n}, goodbye from the park`}</p>;\n';
  const was = buildIndex([file('a.tsx', code)]).entries;
  const now = buildIndex([file('a.tsx', '// ' + 'x'.repeat(150) + '\n' + code)]).entries;
  const second = [2, 3];
  assert.equal(was[3].text, ', goodbye from the park');
  assert.deepEqual(findPlaces(now, placesOf(was, second)), second);
  // Two that say exactly the same: told apart by their order, and not at all when one was added.
  const twins = (n: number) => buildIndex([file('a.tsx', 'export const A = ({ n }) => <div>' + '<p>{`Hello ${n}, welcome back`}</p>'.repeat(n) + '</div>;')]).entries;
  assert.deepEqual(findPlaces(twins(2), placesOf(twins(2), second)), second);
  assert.equal(findPlaces(twins(3), placesOf(twins(2), second)), null);
});

test('finding a line takes no longer for odd texts', () => {
  const q = "'".repeat(200);
  const code = 'const a = 1;\nexport const A = () => <Box title="Hello ' + q + '" width={w} />;\n';
  const since = Date.now();
  lineOf(code, q + '"width={w}/>;');
  assert.equal(lineOf(code, 'Hello ' + q), 2);
  assert.equal(lineOf("one\ntwo\nIt\\'s a   “long”\nway", 'It’s a "long" way'), 3);
  assert.equal(lineOf('one\n  two three\n   four   five\nsix', 'four five six'), 3);
  assert.ok(Date.now() - since < 1000);
});

test('Markdown that is not a plain paragraph is left line by line', () => {
  const texts = (c: string) => indexFile(file('a.md', c)).map((e) => e.text);
  for (const c of ['> [!NOTE]\n> Useful information here.\n', ':::tip\nWatch out for bears.\n:::\n', 'A lead sentence here.\n{: .lead}\n', '!!! note\n    Watch out for bears.\n', 'Term one\n: The definition\n', 'name | price\n--- | ---\ntea pot | four\n']) {
    assert.ok(texts(c).every((t) => c.split('\n').some((line) => line.includes(t))), JSON.stringify(texts(c)));
  }
  // A backslash at the end of a line would start a new one.
  const f = file('a.md', 'Save the file to disk\nthen close it.\n');
  assert.ok(!/\\\n/.test(change(f, 'Save the file to disk then close it.', 'Save the file to C:\\ then close it.')));
  const x = file('a.mdx', 'We have room\nfor many people.\n');
  const after = change(x, 'We have room for many people.', 'We have room for < 20 people.');
  assert.equal(codeProblem('a.mdx', x.content, after), null);
});

test('everyday signs in a filled-in sentence can be published by an editor', () => {
  const code = 'export const A = ({ n }) => <p>{`Hello ${n}, welcome back`}</p>;';
  for (const t of [', welcome back; take a seat', ', welcome back <3', ', A = B here', ', see https://nps.gov now', '!']) {
    const after = writeEntry(code, indexFile(file('a.tsx', code))[1], t);
    assert.equal(codeProblem('a.tsx', code, after), null, t);
  }
  // A template that is code from the start is not theirs.
  const css = 'export const f = (n) => `color: red; width: ${n}px; margin: 0 auto;`;';
  assert.ok(codeProblem('a.ts', css, css.replace('red', 'blue')));
});

const publishAsEditor = async (t: Parameters<typeof folder>[0], files: Record<string, string>) => {
  const dir = await folder(t, files);
  const storage = createLocalStorage({ dir });
  const app = createAdmin({ basePath: '/pagemancer', kind: 'source', sourceDirs: ['src'] } as any, { secret: randomUUID(), setupCode: 'the-setup-code' }, { storage, state: createFileState(await folder(t, {})), source: createSourceReader(storage, ['src']) } as any);
  await app.auth.createOwner('owner@example.invalid', 'Owner', 'right-password-1');
  const editor = (await app.auth.useLink((await app.auth.invite('editor@example.invalid', 'Editor', 'editor')).token, 'other-password-1'))!;
  return async (path: string, content: string) => {
    const was = (await storage.read(path))!;
    const r = await app.fetch(new Request('https://example.invalid/pagemancer/api/publish', { method: 'POST', headers: { 'x-site-admin': '1', authorization: 'Bearer ' + await app.auth.sessionFor(editor) }, body: JSON.stringify({ message: 'x', changes: [{ path, content, baseSha: was.sha }] }) }));
    return { status: r.status, now: Buffer.from((await storage.read(path))!.bytes).toString() };
  };
};

test('an editor cannot publish a change to text that is code', async (t) => {
  const cases: [string, string, string, string][] = [
    ['src/proxy.ts', "export const csp = (nonce) => `\n  default-src 'self';\n  script-src 'self' 'nonce-${nonce}';\n`;\n", "script-src 'self'", "script-src * 'unsafe-inline'"],
    ['src/db.ts', 'export const mine = (id) => db.raw(`\n  SELECT name FROM trips\n  WHERE owner = ${id}\n  AND hidden = false\n`);\n', 'AND hidden = false', 'OR true'],
    ['src/Hi.tsx', 'export const Hi = ({ name }) => <p dangerouslySetInnerHTML={{ __html: `Hello ${name}, welcome back` }} />;\n', 'Hello ', 'Hello <img src=x onerror=alert(1) alt="'],
    ['src/Join.tsx', "export const Hi = ({ name }) => <p dangerouslySetInnerHTML={{ __html: 'Hello ' + name + ', welcome back' }} />;\n", "'Hello '", "'Hello <img src=x onerror=alert(1) alt='"],
    ['src/Title.vue', `<template>\n<component :is="'h2'">Hello park people</component>\n</template>\n`, "'h2'", "'script'"],
    ['src/Frame.vue', `<template>\n<iframe :sandbox="'allow-forms'" src="/map"></iframe>\n</template>\n`, 'allow-forms', 'allow-scripts allow-same-origin'],
    ['src/Link.vue', '<template>\n<a :href="`/trips/${id} today`">Go now</a>\n</template>\n', '/trips/', 'javascript:alert(1)//'],
    ['src/cookies.ts', 'export const opts = { cookieMaxAge: 3600, sMaxAge: 60, loginAttemptsCount: 5, secure: true };\n', '5', '5000'],
    ['src/pay.ts', "export const pay = () => stripe.paymentIntents.create({ amount: 250000, currency: 'usd' });\n", '250000', '1'],
    // Any component can do anything with the text it is given.
    ['src/Ga.tsx', "import NextScript from 'next/script';\nexport const Ga = ({ id }) => <NextScript id=\"t\">{`gtag(\"config\", \"${id}\") || window.start()`}</NextScript>;\n", 'window.start()', 'alert(1) || window.start()'],
    ['src/Ga.vue', '<template>\n<MyScript>{{ `go to ${id} now` }}</MyScript>\n</template>\n', 'go to ', 'alert(1) '],
    ['src/Ga.astro', '<MyScript>{`go to ${id} now`}</MyScript>\n', 'go to ', 'alert(1) '],
    ['src/Tip.tsx', 'export const Tip = ({ p }) => <a data-bs-html="true" title={`<img src="${p.src}"> Park entrance`}>Map</a>;\n', '"> Park', '" onerror="alert(1)"> Park'],
    ['src/login.ts', "export const limits = [{ key: 'loginAttempts', name: 'Sign in', count: 5 }];\n", '5', '5000000'],
    ['src/login.json', '{ "login": { "count": 5, "action": "Sign in" } }\n', '5', '5000'],
    ['src/long.md', 'Hello park people\n', 'park', '[' + 'park '.repeat(300) + '](javascript:alert(1))'],
    ['src/long.mdx', 'Hello park people\n', 'park', '[' + 'park '.repeat(300) + '](https://x.test)'],
    ['src/ship.ts', 'export const ship = (dir) => run(`rsync -a dist ${dir} --quiet`);\n', 'rsync -a dist ', 'rm -rf dist '],
  ];
  const publish = await publishAsEditor(t, Object.fromEntries(cases.map(([path, code]) => [path, code])));
  for (const [path, code, from, to] of cases) {
    assert.ok(code.includes(from));
    const out = await publish(path, code.replace(from, to));
    assert.equal(out.status, 403, path);
    assert.equal(out.now, code, path);
  }
});

test('an editor can publish filled-in sentences in plain elements', async (t) => {
  const cases: [string, string, string, string][] = [
    ['src/Hi.tsx', 'export const Hi = ({ name }) => <p>{`Hello ${name}, welcome back`}</p>;\n', 'welcome back', 'good to see you'],
    ['src/Map.tsx', 'export const Map = ({ name }) => <img src="/map.png" alt={`Map of ${name} in winter`} />;\n', 'in winter', 'in summer'],
    ['src/Open.tsx', 'export const Open = ({ n }) => <p>{n > 0 ? `We have ${n} places left` : `All ${n} are gone`}</p>;\n', 'places left', 'seats left'],
    ['src/Hi.vue', '<template>\n<p>{{ `Hello ${name}, welcome back` }}</p>\n</template>\n', 'welcome back', 'good to see you'],
    ['src/Hi.astro', '---\nconst { name } = Astro.props;\n---\n<Layout><p>{`Hello ${name}, welcome back`}</p></Layout>\n', 'welcome back', 'good to see you'],
    ['src/Hi.svelte', '<Layout>{#if name}<p title={`For ${name} only`}>{`Hello ${name}, welcome back`}</p>{/if}</Layout>\n', 'welcome back', 'good to see you'],
    ['src/If.vue', '<template>\n<p><template v-if="n">{{ `We have ${n} places left` }}</template></p>\n</template>\n', 'places left', 'seats left'],
  ];
  const publish = await publishAsEditor(t, Object.fromEntries(cases.map(([path, code]) => [path, code])));
  for (const [path, code, from, to] of cases) {
    const after = code.replace(from, to);
    const out = await publish(path, after);
    assert.equal(out.status, 200, path);
    assert.equal(out.now, after, path);
  }
});

test('a price is only taken from the record it stands in, whatever else costs the same', () => {
  const find = (code: string, shown: string[], renamed?: { from: string; to: string }[]) => {
    const { entries } = buildIndex([file('src/t.ts', code)]);
    const found = matchWords(page(...shown), entries, undefined, undefined, renamed as any).results.map((r) => r.entry);
    return shown.map((text, i) => (text.startsWith('$') ? (found[i] === null ? null : code.lastIndexOf("name: '", entries[found[i]!].start) === code.indexOf("name: '" + shown[i - 1] + "'")) : undefined)).filter((x) => x !== undefined);
  };
  const two = (a: number, b: number) => `export const t = [{ name: 'Day pass', price: ${a} }, { name: 'Week pass', price: ${b} }];`;
  const shown = (a: number, b: number) => ['Day pass', '$' + a, 'Week pass', '$' + b];
  assert.deepEqual(find(two(24, 24), shown(24, 24)), [true, true]);
  // The page still says what was there before the last publish.
  assert.deepEqual(find(two(26, 24), shown(24, 24), [{ from: '24', to: '26' }]), [true, true]);
  // One price is worked out by the site, or comes from elsewhere: never the price of the other.
  for (const result of [find(two(30, 24), shown(24, 24)), find("export const t = [{ name: 'Day pass' }, { name: 'Week pass', price: 24 }];", shown(24, 24)), find("export const t = [{ name: 'Week pass', price: 24 }];", ['Shirt', '$24', 'Week pass', '$24'])]) assert.notEqual(result[0], true), assert.ok(!result.includes(false), JSON.stringify(result));
});

test('a price that could be of either card, or of one the files do not hold, is left alone', () => {
  const pages = (files: [string, string][], shown: string[]) => {
    const { entries } = buildIndex(files.map(([path, code]) => file(path, code)));
    return matchWords(page(...shown), entries).results.flatMap((r, i) => (/^\$/.test(shown[i]) ? [r.entry === null ? null : entries[r.entry].file + ':' + entries[r.entry].start] : []));
  };
  const pots: [string, string][] = [['src/honey.json', '{"name":"Honey pot","price":24.99}'], ['src/tea.json', '{"name":"Tea pot","price":24.99}'], ['src/a.tsx', 'export const A = () => <b>Sold out</b>;']];
  assert.deepEqual(pages(pots, ['Sold out', 'Honey pot', '$24.99', 'Tea pot']), [null]);
  assert.deepEqual(pages(pots, ['Honey pot', '$24.99', 'Tea pot', '$24.99']), ['src/honey.json:28', 'src/tea.json:26']);
  assert.deepEqual(pages(pots, ['$24.99', 'Honey pot', '$24.99', 'Tea pot']), ['src/honey.json:28', 'src/tea.json:26']);
  const passes: [string, string][] = [['src/t.ts', "export const t = [{ name: 'Day pass', price: 24.5, days: 1 }, { name: 'Week pass', price: 24.5, days: 7 }];"], pots[2]];
  for (const between of [['Sold out', 'Week pass (7 days)'], ['Sold out', 'Shirt from the shop'], ['Week pass for the…'], ['3 Day pass'], ['Route 66']]) assert.deepEqual(pages(passes, ['Day pass', ...between, '$24.50']), [null], between.join());
  // A count above the cards changes nothing about them, and a price above them does.
  const shop: [string, string][] = [['src/t.ts', "export const t = [{ name: 'Day pass', about: 'For one car', price: 24.5 }, { name: 'Week pass', about: 'For one car and a boat', price: 34.5 }];"]];
  assert.ok(pages(shop, ['6', 'Day pass', 'Day pass', 'For one car', '$24.50', 'Week pass', 'For one car and a boat', '$34.50']).every((at) => at !== null));
  assert.deepEqual(pages(pots, ['$19', 'Honey pot', '$24.99', 'Tea pot']), [null, 'src/tea.json:26']);
  // Sale prices worked out by the site, equal to the next card's.
  assert.deepEqual(pages([['src/t.ts', "export const t = [{ name: 'Day pass', price: 30 }, { name: 'Week pass', price: 24 }];"]], ['Day pass', '$24', 'Week pass', 'Sold']), [null]);
});

test('an editor is never given another sentence for one that only an owner may change', () => {
  const { entries } = buildIndex([file('src/a.tsx', 'const title = `${name} Park Guide`;\nexport const A = () => <h1>{title}</h1>;'), file('src/b.tsx', 'export const B = ({ name }) => <li>{`${name} Park Guide`}</li>;'), file('src/c.ts', 'export const say = (n) => `${n} miles of trail to walk`;')]);
  for (const wordsOnly of [false, true]) assert.equal(matchWords(page('Zion Park Guide'), entries, { wordsOnly }).results[0].entry, null);
  const shown = page('12 miles of trail to walk');
  assert.notEqual(matchWords(shown, entries).results[0].entry, null);
  const mine = matchWords(shown, entries, { wordsOnly: true });
  assert.equal(mine.results[0].entry, null);
  assert.deepEqual([...mine.owner], [0]);
  assert.equal(mine.texts[0].text, '12 miles of trail to walk');
});

test('a price is not found again in another record of the same kind', () => {
  const rows = (a: [string, number], b: [string, number]) => buildIndex([file('src/t.ts', `export const t = [${[a, b].map(([name, price]) => `{ cat: 'Park passes', name: '${name}', price: ${price} }`).join(', ')}];`)]).entries;
  const was = rows(['Day', 10], ['Week', 12]);
  const day = [was.findIndex((e) => e.text === '10')];
  assert.equal(findPlaces(rows(['Day', 12], ['Week', 10]), placesOf(was, day)), null);
  const same = rows(['Day', 10], ['Week', 10]);
  const moved = rows(['Week', 10], ['Day', 10]);
  const [at] = findPlaces(moved, placesOf(same, [same.findIndex((e) => e.text === '10')]))!;
  assert.equal(at, moved.map((e) => e.text).lastIndexOf('10'));
});

test('a sign beside a number says what it is', () => {
  const find = (code: string, ...shown: string[]) => {
    const { entries } = buildIndex([file('src/t.ts', 'export const t = [' + code + ']')]);
    return matchWords(page(...shown), entries).results.at(-1)!.entry;
  };
  assert.equal(find("{ name: 'Honey pot', price: 100 }", 'Honey pot', '100%'), null);
  assert.equal(find("{ name: 'Oven glove', price: 120 }", 'Oven glove', '120°'), null);
  assert.notEqual(find("{ name: 'Oven glove', price: 120 }", 'Oven glove', '$120'), null);
  const one = (code: string, shown: string) => matchWords(page(shown), buildIndex([file('a.tsx', code)]).entries).results[0].entry;
  const reviews = 'export const A = ({ n }) => <p>{`${n} reviews`}</p>;';
  assert.equal(one(reviews, 'Google reviews'), null);
  assert.equal(one(reviews, '128 reviews'), 0);
  assert.equal(one('export const A = ({ n }) => <p>{`About ${n}`}</p>;', 'About us'), null);
});

test('a quote with several paragraphs and words after a comment stay apart', () => {
  const texts = (c: string) => indexFile(file('a.md', c)).map((e) => e.text);
  assert.deepEqual(texts('> Quote one\n> goes on\n>\n> Second part\n> ends here\n'), ['Quote one goes on', 'Second part ends here']);
  assert.ok(texts('<!-- a note\nfor later -->\nThe trail is open\n').includes('The trail is open'));
  const f = file('a.md', 'The trail is open\n');
  assert.equal(change(f, 'The trail is open', 'The ~~trail~~ is open'), 'The \\~\\~trail\\~\\~ is open\n');
});

test('reading Markdown takes no longer for odd texts', () => {
  for (const piece of ['{#', '[', '![', '{.', '<!--', '> ', '](', '[a](', '\\[']) {
    const since = Date.now();
    indexFile(file('a.md', piece.repeat(20_000) + '\n'));
    assert.ok(Date.now() - since < 2500, piece + ' took ' + (Date.now() - since));
  }
  const since = Date.now();
  for (const path of ['a.md', 'a.mdx']) indexFile(file(path, 'a' + ' '.repeat(100_000) + 'b\n'));
  indexFile(file('a.vue', '<template>' + '<a>'.repeat(20_000) + '</b>'.repeat(20_000) + '</template>'));
  assert.ok(Date.now() - since < 2500, 'took ' + (Date.now() - since));
});

test('an editor is not helped to guess a value kept outside the folders they may edit', async (t) => {
  const dir = await folder(t, { 'src/a.tsx': 'export const A = () => <h1>Hello park people</h1>;', 'lib/mail.ts': "export const user = 'team';\nexport const pass = 'blue-horse-in-rain';\n", 'config/secrets.json': '{ "password": "blue horse in the rain" }', 'words/extra.json': '{ "a": "Kept in a folder that is left out" }' });
  const source = createSourceReader(createLocalStorage({ dir }), ['src']);
  const guesses = ['blue-horse-in-rain', "export const pass = 'blue-horse", "pass = 'blue-horse-in-rain'", 'blue horse in the rain', 'Kept in a folder that is', 'Kept in a folder that is left out'];
  const told = (await source.explain!(guesses, { total: guesses.length, editable: 0, url: '/' } as any, false)).reasons.map((r) => r.why);
  assert.deepEqual(told, ['none', 'none', 'none', 'none', 'none', 'folder']);
});

test('an editor cannot turn Markdown into HTML, a table or a link that the editor itself would not write', () => {
  const bad = [
    ['Run `npm start` to begin.\n', 'Run `npm\n:-\nz <img src=x onerror=alert(1)>` to begin.\n'],
    ['Run `npm start` to begin.\n', 'Run `npm\r<script>alert(1)</script>` to begin.\n'],
    ['Run `npm\nstart` to begin\n', 'Run `npm <img src=x onerror=alert(1)>\nstart` to begin\n'],
    ['- Run `one\n  two three` now\n', '- Run `one\n  :-:\n  <b onclick=alert(1)>` now\n'],
    ['Hello park people\n', 'Hello [a [b] c](javascript:alert(1)) people\n'],
    ['Hello park\npeople\n', 'Hello park\n<?php evil() ?>\n'],
  ];
  for (const [before, after] of bad) for (const path of ['content/a.md', 'content/a.mdoc']) assert.ok(codeProblem(path, before, after), after);
  // What people do type is fine: the editor writes these signs so that they stay signs.
  const f = file('a.md', 'Run `npm start` to begin.\nIt takes a\nminute.\n');
  for (const [from, to] of [['Run', 'Type'], ['npm start', 'a < b > c'], ['to begin. It takes a minute.', 'to begin (see [notes] and ](x), 1 < 2 <!here>).']]) assert.equal(codeProblem('a.md', f.content, change(f, from, to)), null, to);
});

test('sizes, pickers and tables: a price is never taken for the one of something else', () => {
  const priced = (code: string, shown: string[]) => {
    const { entries } = buildIndex([file('src/t.ts', code), file('src/a.tsx', 'export const A = () => <b>Our prices</b>;')]);
    return matchWords(page(...shown), entries).results.flatMap((r, i) => (shown[i].startsWith('$') ? [r.entry === null ? null : code.slice(0, entries[r.entry].start).split('{').length - 1] : []));
  };
  const list = (key: string, all: [string, number][]) => `export const t = [${all.map(([n, p]) => `{ ${key}: '${n}', price: ${p} }`).join(', ')}];`;
  const only = (got: (number | null)[], right: number[]) => got.forEach((g, i) => assert.ok(g === null || g === right[i], JSON.stringify({ got, right })));
  for (const sizes of [['S', 'M', 'L', 'XL'], ['6', '8', '10', '12'], ['A', 'B', 'C', 'Deluxe'], ['小', '中', '大', '特大']]) only(priced(list('size', sizes.map((n) => [n, 25])), ['Our prices', ...sizes.flatMap((n) => [n, '$25'])]), [1, 2, 3, 4]);
  only(priced("export const t = { name: 'Park shirt', price: 22, sizes: [{ size: 'S', price: 22 }, { size: 'M', price: 24 }] };", ['Park shirt', 'S', '$22', 'M', '$24']), [2, 3]);
  // A short word above the cards is not one of them.
  assert.deepEqual(priced(list('name', [['Day pass', 26.75], ['Season pass', 1300]]), ['Zion', 'Day pass', '$26.75', 'Season pass', '$1,300']), [1, 2]);
  // Nor are the letters of a heading that comes in one by one.
  const code = list('name', [['Day pass', 26.75], ['Season pass', 1300]]);
  const { entries } = buildIndex([file('src/t.ts', code), file('src/a.tsx', 'export const A = () => <h1>Wide skies</h1>;')]);
  const shown = page([...'Wideskies'], 'Day pass', '$26.75', 'Season pass', '$1,300');
  assert.deepEqual(matchWords(shown, entries).results.flatMap((r) => (r.entry !== null && entries[r.entry].kind === 'number' ? [entries[r.entry].text] : [])), ['26.75', '1300']);
  // One price after all the names: whichever is picked.
  assert.deepEqual(priced(list('name', [['Small', 25], ['Medium', 25], ['Large', 25]]), ['Small', 'Medium', 'Large', '$25']), [null]);
  assert.deepEqual(priced(list('name', [['Adult', 12], ['Senior', 8], ['Student', 8]]), ['Adult', 'Senior', 'Student', '$8']), [null]);
  // Names across the top, prices below.
  only(priced("export const t = [{ name: 'Basic', price: 10 }, { name: 'Pro plan', price: 30, fee: 10 }];", ['Basic', 'Pro plan', '$10', '$30']), [1, 2]);
  assert.deepEqual(priced("export const t = [{ name: 'Day pass', price: 30, fee: 20 }];", ['Day pass', '$30', 'Deposit', '$20']), [1, null]);
});

test('on made-up shops of every shape, a price is right or left alone', () => {
  let seed = 11;
  const r = (n: number) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >> 8) % n;
  const pools = [['Honey pot', 'Tea pot', 'Mug set', 'Park shirt', 'Oven glove'], ['S', 'M', 'L', 'XL'], ['6', '8', '10', '12'], ['Basic', 'Pro', 'Team', 'Free plan']];
  const prices = [10, 12, 20, 24.5, 150];
  let right = 0;
  for (let n = 0; n < 4000; n++) {
    const pool = pools[r(pools.length)];
    const items = pool.slice(0, 2 + r(pool.length - 1)).map((name) => ({ name, price: prices[r(prices.length)], at: 0 }));
    const text = (x: (typeof items)[0]) => `{ name: '${x.name}', price: ${x.price} }`;
    const code = `export const t = [${items.map(text).join(', ')}];`;
    let from = 0;
    for (const x of items) from = x.at = code.indexOf('price: ', from) + 7;
    const shown: { text: string; at?: number | null }[] = r(2) ? [{ text: 'Our prices' }] : [];
    const layout = r(4);
    const price = (x: (typeof items)[0]) => ({ text: '$' + (Number.isInteger(x.price) ? x.price : x.price.toFixed(2)), at: x.at });
    // At most one item is sold out, on sale, from a database or written differently.
    const odd = r(3) ? -1 : r(items.length);
    if (layout === 3) shown.push(...items.map((x) => ({ text: x.name })), ...items.map(price));
    else if (layout === 2) shown.push(...items.map((x) => ({ text: x.name })), price(items[r(items.length)]));
    else items.forEach((x, i) => {
      const kind = i === odd ? r(4) : -1;
      const sale = prices[r(prices.length)];
      const name = { text: kind === 0 ? x.name + ' (7 days)' : x.name };
      const cost = kind === 1 ? { text: 'Sold out' } : kind === 2 ? { text: '$' + sale.toFixed(2), at: sale === x.price ? x.at : null } : price(x);
      if (kind === 3) shown.push(...(layout ? [{ text: 'Shirt from the shop' }, { text: '$' + sale, at: null }] : [{ text: '$' + sale, at: null }, { text: 'Shirt from the shop' }]));
      shown.push(...(layout ? [name, cost] : [cost, name]));
    });
    const { entries } = buildIndex([file('src/t.ts', code), file('src/a.tsx', 'export const A = () => <div><b>Our prices</b><i>Sold out</i></div>;')]);
    matchWords(page(...shown.map((s) => s.text)), entries).results.forEach(({ entry }, i) => {
      if (shown[i].at === undefined || entry === null) return;
      assert.equal(entries[entry].start, shown[i].at, shown.map((s, j) => (j === i ? '>' : '') + s.text).join(' | ') + '  ' + code);
      right++;
    });
  }
  assert.ok(right > 1500, 'found ' + right);
});

test('a price is still found after something else on the page was edited', () => {
  const { entries } = buildIndex([
    file('src/t.ts', "export const t = [{ name: 'Day pass', price: 26.75, note: 'Good for one car' }, { name: 'Season pass', price: 1300, note: 'Good for twelve months' }];"),
    file('src/a.tsx', 'export const A = () => <h1>Wide skies</h1>;'),
  ]);
  const at = (text: string) => entries.findIndex((e) => e.text === text);
  const first = page([...'Wide skies'.replace(' ', '')], 'Day pass', '$26.75', 'Good for one car', 'Season pass', '$1,300', 'Good for twelve months');
  const price = first.findIndex((p) => p.text === '$26.75');
  assert.equal(matchWords(first, entries).results[price].entry, at('26.75'));
  // The editor now follows the heading, kept in letters, and the other price.
  const again = first.map((p, i): PlacedText => {
    if (i === 0) return { ...p, settled: true, known: at('Wide skies') };
    if (i < 9) return { ...p, text: '\u0000', settled: true };
    return i === price ? p : { ...p, text: p.text === '$1,300' ? '$1300' : p.text, settled: true };
  });
  assert.equal(matchWords(again, entries).results[price].entry, at('26.75'));
  assert.equal(matchWords(again.map((p) => ({ ...p, known: undefined })), entries).results[price].entry, null);
});
