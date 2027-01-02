import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, indexFile, isIndexable, normalize } from '../src/engine/live-index.ts';
import { matchPage } from '../src/engine/live-match.ts';
import { writeEntry, writeEntries } from '../src/engine/live-write.ts';
import type { EntryKind, PageText, SourceFile } from '../src/engine/live-types.ts';

const next = {
  path: 'app/page.tsx',
  content: `'use client';
import Link from "next/link";
const features = [
  {title: "Sourdough", label: "Learn more", href: "/bread"},
  {title: "Apple pies", label: "Learn more", href: "/pies"},
  {title: "Croissants", label: "Learn more", href: "/pastry"}
];
const faq = [
  {question: 'What\\'s fresh?', answer: "Today's bread"},
  {question: "Can I order?", answer: "Call before noon"}
] as const;
export default function Bakery() {
  return <main className="mx-auto text-xl">
    <h1>
      🍞 Baker&apos;s
      bread &amp; pies
    </h1>
    <p>Today's menu{" "}<b>{"Fresh rolls"}</b></p>
    <img src="/loaf.jpg" alt="Baker&apos;s loaf" />
    {features.map(card => <Link key={card.title} href={card.href}>
      <h2>{card.title}</h2>{card.label}
    </Link>)}
    {faq.map(item => <details key={item.question}><summary>{item.question}</summary>{item.answer}</details>)}
  </main>
}`,
};
const vite = {
  path: 'src/App.jsx',
  content: 'export const App = () => <div><h1>Our gym</h1><p>{`Open daily`}</p><button aria-label={\'Book now\'}>Join us</button></div>',
};
const astro = {
  path: 'src/pages/index.astro',
  content: '---\nconst heading = "Hidden"\n---\n<img src="/roll.jpg" alt="Hot &amp; fresh"><p>  Order {menu.name} today!  </p>',
};
const vue = {
  path: 'Dentist.vue',
  content: `<script setup>const note = "private"</script>
    <template><h1>Welcome {{ patient.name }} to our practice</h1>
    <input :value="user.name" placeholder='Your name' aria-label="Name" /></template>
    <style>div { color: blue; }</style>`,
};
const svelte = {
  path: 'Hours.svelte',
  content: `<script>let name = 'hidden';</script><style>.red { color:red }</style>
    <a href='/hours' title="Hours > today">Open {format({hour: 9})} until noon</a>`,
};
const post = {
  path: 'posts/sunday.md',
  content: [
    '---', 'title: "Sunday rolls"', "author: 'Jo''s oven'", 'summary: Rise early', 'draft: true', '---',
    '# Sunday at the bakery', '> Try **hot rolls** with _honey_ and ~~jam~~',
    '- [See our menu](/menu)', '1. ![Bread basket](/basket.jpg)', '+ Use `BAKE` today',
    '```js', 'const name = "skip me";', '```', '| Flavor | Price |', '| --- | --- |',
  ].join('\r\n'),
};
const json = {
  path: 'locales/en.json',
  content: '{"home":{"title":"Tea \\"room\\" 🍰","items":["Coffee","Milk"]},"price":4,"yes":true,"short":"A"}',
};

function find(file: SourceFile, text: string) {
  const entry = indexFile(file).find(item => item.text === text);
  assert.ok(entry, file.path + ' should contain ' + text);
  return entry;
}

function range(file: SourceFile, text: string, raw: string) {
  const entry = find(file, text);
  assert.equal(file.content.slice(entry.start, entry.end), raw);
  assert.equal(entry.start, file.content.indexOf(raw));
  return entry;
}

function rendered(...texts: string[]): PageText[] {
  return texts.map(text => ({ kind: 'text', text }));
}

test('normalization, extensions and file limits', () => {
  assert.equal(normalize('  Cafe\u0301\u00a0\n  au\t lait  '), 'Café au lait');
  for (const ext of 'js jsx ts tsx mjs cjs json html htm astro svelte vue md mdx markdown'.split(' ')) {
    assert.ok(isIndexable('site/home.' + ext));
  }
  for (const dir of 'node_modules .next dist build out .git .vercel .astro coverage'.split(' ')) {
    assert.ok(!isIndexable('site/' + dir + '/index.js'));
  }
  for (const file of ['a.min.js', 'foo.d.ts', 'package.json', 'yarn.lock', 'bun.lock', 'package-lock.json',
    'js/tsconfig.json', 'tsconfig.base.json', 'node_modules\\index.js', 'a.css']) assert.ok(!isIndexable(file), file);
  assert.ok(!isIndexable('page.tsx', 1_500_001));
  assert.deepEqual(indexFile({ path: 'a.json', content: JSON.stringify('🍞'.repeat(530000)) }), []);
});

test('Next page retains source ranges, JSX layout, cooked values and declaration names', () => {
  const hero = range(next, "🍞 Baker's bread & pies", '\n      🍞 Baker&apos;s\n      bread &amp; pies\n    ');
  assert.equal(hero.kind, 'jsx-text');
  assert.equal(hero.hint, 'h1');
  const alt = range(next, "Baker's loaf", 'Baker&apos;s loaf');
  assert.equal(alt.attr, 'alt');
  assert.equal(alt.hint, 'img');
  assert.equal(alt.kind, 'jsx-attr');
  assert.equal(range(next, "What's fresh?", "What\\'s fresh?").attr, 'question');
  assert.equal(find(next, "Today's bread").attr, 'answer');
  assert.equal(find(next, 'Call before noon').hint, 'faq');
  assert.equal(find(next, 'Fresh rolls').hint, 'Bakery');
  assert.equal(find(next, 'Sourdough').hint, 'features');
  assert.equal(find(next, "Today's menu").kind, 'jsx-text');
  const entries = indexFile(next);
  assert.equal(entries.filter(e => e.text === 'Learn more').length, 3);
  assert.ok(!entries.some(e => ['use client', 'next/link', 'mx-auto text-xl', ' '].includes(e.text)));
});

test('Vite JSX, templates and expression attributes', () => {
  assert.equal(range(vite, 'Open daily', 'Open daily').quote, '`');
  assert.equal(find(vite, 'Book now').kind, 'string');
  assert.equal(find(vite, 'Book now').attr, 'aria-label');
  assert.equal(find(vite, 'Book now').hint, 'App');
});

test('filters non-display literals and preserves real values through TS wrappers', () => {
  const content = `'use strict';
    import thing from './thing' with {type: 'json'};
    export * from './other';
    const mod = import('./later');
    const x = require('package');
    type Size = 'big' | 'small';
    enum Codes { "private code" = 2 }
    const fields = { "field name": 'Keep this' as const };
    console.warn('debug');
    if (typeof x === "string" || "foo" != x || x == 'bar' || x !== 'baz') console.log('test');
    switch (x) {case 'hide': break}
    cn("foo"); clsx("bar"); classNames("red"); twMerge("blue"); cva("round"); tw("green");
    const link = <a className={ok ? 'p-2' : 'p-4'} onClick={() => alert('skip')} type="button"
      data-testid="demo" aria-hidden="true" aria-expanded="false" style={{ color: 'red' }}
      aria-label="Our menu" aria-description="Order here">{'x'}</a>;`;
  assert.deepEqual(indexFile({ path: 'link.tsx', content }).map(e => e.text), ['Keep this', 'Our menu', 'Order here']);
  for (const malformed of ['const x = <h1>oops', 'const x = ;', 'const x = "bad']) {
    assert.deepEqual(indexFile({ path: 'broken.jsx', content: malformed }), []);
  }
  assert.deepEqual(indexFile({ path: 'broken.json', content: '{"bad":' }), []);
});

test('Astro, Vue and Svelte read wording from markup and from their code blocks with exact offsets', () => {
  assert.deepEqual(indexFile(astro).map(e => e.text), ['Hidden', '/roll.jpg', 'Hot & fresh', 'Order', 'today!']);
  assert.equal(range(astro, 'Hidden', 'Hidden').kind, 'string');
  assert.equal(range(astro, 'Hot & fresh', 'Hot &amp; fresh').attr, 'alt');
  assert.equal(range(astro, 'Order', 'Order').kind, 'markup-text');
  assert.deepEqual(indexFile(vue).map(e => e.text), ['private', 'Welcome', 'to our practice', 'Your name', 'Name']);
  assert.equal(range(vue, 'Your name', 'Your name').quote, "'");
  assert.deepEqual(indexFile(svelte).map(e => e.text), ['hidden', '/hours', 'Hours > today', 'Open', 'until noon']);
  const card = { path: 'src/pages/parks.astro', content: '---\nconst heading = `Explore`\n---\n<div>{parks.map(p => <Card {...p} label="Official guide" />)}</div>' };
  assert.deepEqual(indexFile(card).map(e => `${e.kind}:${e.text}`), ['template:Explore', 'jsx-attr:Official guide']);
  assert.equal(range(card, 'Official guide', 'Official guide').attr, 'label');
  assert.equal(range(svelte, '/hours', '/hours').attr, 'href');
  const html = '<!-- hidden --><meta content="Bread"><p>Tea&nbsp;&amp; cake</p>';
  assert.deepEqual(indexFile({ path: 'a.htm', content: html }).map(e => e.text), ['Bread', 'Tea\u00a0& cake']);
});

test('Markdown and MDX isolate prose, metadata, destinations and code', () => {
  assert.deepEqual(indexFile(post).map(e => e.text), [
    'Sunday rolls', "Jo's oven", 'Rise early', 'Sunday at the bakery', 'Try', 'hot rolls', 'with', 'honey', 'and',
    'jam', 'See our menu', '/menu', 'Bread basket', '/basket.jpg', 'Use', 'BAKE', 'today', 'Flavor', 'Price',
  ]);
  for (const [text, attr] of [['Sunday rolls', 'title'], ['Rise early', 'summary'], ['/menu', 'href'],
    ['Bread basket', 'alt'], ['/basket.jpg', 'src']]) assert.equal(range(post, text, text).attr, attr);
  const content = 'import Hero from "./Hero"\nexport const hidden = 4;\n<Hero\n title="Hidden">\n# Morning **bread** {date}\n</Hero>';
  assert.deepEqual(indexFile({ path: 'a.mdx', content }).map(e => e.text), ['Morning', 'bread']);
});

test('JSON only indexes values and preserves escapes and nested keys', () => {
  assert.deepEqual(indexFile(json).map(e => [e.text, e.attr]), [
    ['Tea "room" 🍰', 'title'], ['Coffee', 'items'], ['Milk', 'items'], ['4', 'price'], ['A', 'short'],
  ]);
  assert.equal(range(json, 'Tea "room" 🍰', 'Tea \\"room\\" 🍰').kind, 'json-string');
});

function roundTrip(file: SourceFile, original: string, newText: string, kind: EntryKind) {
  const entry = find(file, original);
  assert.equal(entry.kind, kind);
  const content = writeEntry(file.content, entry, newText);
  const updated = find({ ...file, content }, newText);
  assert.equal(updated.start, entry.start);
  assert.equal(updated.kind, kind);
  assert.equal(content.slice(0, updated.start), file.content.slice(0, entry.start));
  assert.equal(content.slice(updated.end), file.content.slice(entry.end));
  return content.slice(updated.start, updated.end);
}

test('all eight entry kinds round trip punctuation, braces, emoji and backslashes', () => {
  const value = 'Baker\'s "best" 🍞 \\ {two} <rolls> & jam &copy;';
  const jsx = roundTrip(next, "🍞 Baker's bread & pies", value, 'jsx-text');
  assert.equal(jsx, '\n      Baker\'s "best" 🍞 \\ &#123;two&#125; &lt;rolls&gt; & jam &amp;copy;\n    ');
  const attr = roundTrip(next, "Baker's loaf", value, 'jsx-attr');
  assert.ok(attr.includes('&quot;best&quot; 🍞 \\ '));
  assert.ok(roundTrip(next, "What's fresh?", value + '\nOpen', 'string').includes("Baker\\'s"));
  assert.ok(roundTrip(vite, 'Open daily', value + ' `${price}\n', 'template').endsWith('\\`\\${price}\\n'));
  assert.ok(roundTrip(json, 'Milk', value + '\nOpen', 'json-string').endsWith('\\nOpen'));
  assert.ok(roundTrip(astro, 'Order', value, 'markup-text').includes('&lt;rolls&gt; &amp; jam'));
  assert.ok(roundTrip(vue, 'Your name', value, 'markup-attr').startsWith('Baker&apos;s'));
  const md = roundTrip(post, 'hot rolls', value + ' *a* _b_ [menu] `yes` \\*', 'md-text');
  assert.ok(md.includes('\\*a\\* \\_b\\_ \\[menu\\] \\`yes\\`'));
  roundTrip(post, 'Sunday rolls', value, 'md-text');
  roundTrip(post, "Jo's oven", value, 'md-text');
  roundTrip(post, 'Rise early', 'Fresh every day', 'md-text');
  roundTrip(post, '/menu', '/order(sunday)', 'md-text');
  roundTrip({ path: 'a.mdx', content: '## Bakery' }, 'Bakery', 'See {menu}', 'md-text');
  const code = writeEntry(post.content, find(post, 'BAKE'), 'DAY`ONE');
  assert.ok(code.includes('Use ``DAY`ONE`` today'));
  assert.equal(find({ ...post, content: code }, 'DAY`ONE').quote, '`');
});

test('JSX edge spaces, literal attribute backslashes and surrounding markup whitespace', () => {
  const title = find(next, "Today's menu");
  assert.ok(writeEntry(next.content, title, ' Hi ').includes("<p>{' '}Hi{' '}{\" \"}"));
  assert.ok(writeEntry(astro.content, find(astro, 'Order'), 'Try').includes('<p>  Try {menu.name}'));
  const file = { path: 'photo.jsx', content: "const img = <img alt='Apple pies' />" };
  assert.equal(roundTrip(file, 'Apple pies', "Jo's \\ cake", 'jsx-attr'), "Jo&apos;s \\ cake");
});

test('a batch applies in original coordinates, rejects stale source and overlapping ranges', () => {
  const first = find(next, 'Sourdough');
  const last = find(next, 'Fresh rolls');
  const edits = [{ entry: first, newText: 'Sesame sourdough' }, { entry: last, newText: 'Buns' }];
  const content = writeEntries(next.content, edits);
  assert.equal(content, next.content.replace('Sourdough', 'Sesame sourdough').replace('Fresh rolls', 'Buns'));
  assert.equal(find({ ...next, content }, 'Buns').start, content.indexOf('Buns'));
  assert.equal(writeEntries(next.content, edits.reverse()), content);
  assert.throws(() => writeEntry(next.content.replace('Sourdough', 'Wholemeal'), first, 'New'), /^Error: source changed$/);
  assert.throws(() => writeEntry('', first, 'New'), /source changed/);
  assert.throws(() => writeEntries(next.content, [edits[0], edits[0]]), /overlap/);
  assert.equal(writeEntries(next.content, []), next.content);
});

test('page text matches normalized copy, repeated card labels, attributes and unknown nodes', () => {
  const entries = buildIndex([next, vite, { path: 'other.js', content: 'const cta = "Learn more";' }]);
  const nodes: PageText[] = [
    ...rendered("🍞 Baker's\n bread\u00a0& pies", 'Sourdough', 'Learn more', 'Apple pies', 'Learn more', 'Croissants', 'Learn more'),
    { kind: 'attr', attr: 'alt', text: "Baker's loaf" }, { kind: 'attr', attr: 'href', text: '/bread' },
    ...rendered('Unknown', '/bread'),
  ];
  const results = matchPage(nodes, entries);
  assert.deepEqual(results.map(r => r.entry == null ? null : entries[r.entry].text),
    ["🍞 Baker's bread & pies", 'Sourdough', 'Learn more', 'Apple pies', 'Learn more', 'Croissants', 'Learn more',
      "Baker's loaf", '/bread', null, null]);
  assert.deepEqual([2, 4, 6].map(i => entries[results[i].entry!].start),
    Array.from(next.content.matchAll(/Learn more/g), match => match.index));
  assert.deepEqual(results.at(-1), { entry: null, candidates: [] });
});

test('anchors, unused entries and file preferences disambiguate without arbitrary tie breaks', () => {
  const entries = buildIndex([
    { path: 'nav.ts', content: 'const link = "Shop";' },
    { path: 'menu.ts', content: 'const links = ["Today", "Shop", "Shop", "Shop", "Tomorrow"];' },
  ]);
  const match = (...texts: string[]) => matchPage(rendered(...texts), entries).map(r => r.entry);
  assert.deepEqual(match('Today', 'Shop', 'Shop', 'Shop', 'Tomorrow'), [1, 2, 3, 4, 5]);
  assert.deepEqual(match('Shop', 'Tomorrow'), [4, 5]);
  assert.deepEqual(match('Shop', 'Shop', 'Tomorrow'), [3, 4, 5]);
  assert.deepEqual(matchPage(rendered('Shop'), entries), [{ entry: null, candidates: [0, 2, 3, 4] }]);
  assert.equal(matchPage(rendered('Shop'), entries, { preferFiles: ['nav.ts'] })[0].entry, 0);
  const image = indexFile({ path: 'a.jsx', content: 'const hero = <p title="Cake" alt="Cake">Cake</p>' });
  assert.deepEqual(matchPage([{ text: 'Cake', kind: 'attr', attr: 'alt' }], image), [{ entry: 1, candidates: [] }]);
  assert.deepEqual(matchPage([{ text: 'Cake', kind: 'attr', attr: 'placeholder' }], image),
    [{ entry: null, candidates: [0, 1] }]);
});

test('indexes 300 components with 150 lines each in under five seconds', t => {
  const files = Array.from({ length: 300 }, (_, index) => ({
    path: 'components/Menu' + index + '.tsx',
    content: [
      'export function Menu' + index + '() { return <section>',
      ...Array.from({ length: 148 }, (_, row) => '  <p className="font-semibold">Fresh bread ' + row + '</p>'),
      '</section> }',
    ].join('\n'),
  }));
  const start = performance.now();
  const entries = buildIndex(files);
  const elapsed = performance.now() - start;
  t.diagnostic(elapsed.toFixed(0) + ' ms for ' + entries.length + ' entries');
  assert.equal(entries.length, 300 * 148);
  assert.ok(elapsed < 5000, 'Elapsed ' + elapsed + ' ms');
});

test('YAML lists, text blocks and data files are read and written back safely', () => {
  const doc = {
    path: 'content/case.mdoc',
    content: ['---', 'title: Daily pipeline', 'publishedAt: 2026-08-15', 'tags:', '  - Candidate pipeline', '  - "ATS: sync"', 'problem: |',
      '  Records did not line up.', '  Nobody owned the gaps.', 'faq:', '  - q: Did it work?', '    a: Yes, within a week.', '---',
      '{% callout %}', 'Body **text** here', '{% /callout %}'].join('\n'),
  };
  assert.deepEqual(indexFile(doc).map(e => e.text), ['Daily pipeline', 'Candidate pipeline', 'ATS: sync', 'Records did not line up.',
    'Nobody owned the gaps.', 'Did it work?', 'Yes, within a week.', 'Body', 'text', 'here']);
  const item = find(doc, 'Candidate pipeline');
  assert.equal(item.attr, 'tags');
  assert.match(writeEntry(doc.content, item, 'Pipeline: daily view'), /\n  - "Pipeline: daily view"\n/);
  assert.match(writeEntry(doc.content, find(doc, 'ATS: sync'), 'ATS "live" sync'), /\n  - "ATS \\"live\\" sync"\n/);
  assert.match(writeEntry(doc.content, find(doc, 'Nobody owned the gaps.'), 'No one owned: the gaps'), /\n  No one owned: the gaps\nfaq:/);
  assert.match(writeEntry(doc.content, find(doc, 'Did it work?'), 'Did it hold up?'), /\n  - q: Did it hold up\?\n/);
  const data = { path: 'data/site.yml', content: 'name: Three Parks\nlinks:\n  - label: The parks\n    url: /parks\ncount: 3\n' };
  assert.deepEqual(indexFile(data).map(e => e.text), ['Three Parks', 'The parks', '/parks', '3']);
  assert.equal(find(data, '3').kind, 'number');
});
