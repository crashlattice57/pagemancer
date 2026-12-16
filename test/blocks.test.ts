import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { blocksAt, changeBlock, outline, type BlockSite } from '../src/engine/blocks.ts';
import { indexFile } from '../src/engine/live-index.ts';
import { blockSite } from '../src/engine/block-site.ts';

const site = (files: Record<string, string>, prefer?: string[]): BlockSite =>
  blockSite(Object.entries(files).map(([path, content]) => ({ path, content })), prefer);
const at = (files: Record<string, string>, file: string, text: string, prefer?: string[]) => {
  const entry = indexFile({ path: file, content: files[file] }).findIndex(e => e.text === text);
  assert.ok(entry >= 0, text);
  return blocksAt(site(files, prefer), file, entry);
};

const page = `import Hero from "./Hero";
import { Offer } from "./Offer";
const cards = [
  { id: 1, title: "Bread", text: "Baked daily" },
  { id: 2, title: "Pies", text: "Apple and cherry" }
];
function Quote() {
  return <blockquote><p>Best rolls in town</p><cite>A neighbour</cite></blockquote>;
}
export default function Page() {
  return (
    <main>
      <Hero />
      <section className="menu">
        <h2>The menu</h2>
        <ul>{cards.map(c => <li key={c.id}><b>{c.title}</b> {c.text}</li>)}</ul>
        <p>Ask us about <strong>large orders</strong> today.</p>
      </section>
      <Quote />
      <Offer label="Save on Mondays" />
    </main>
  );
}
`;
const files = {
  'app/page.tsx': page,
  'app/Hero.tsx': 'export default function Hero() {\n  return <section><h1>Fresh bread</h1><p>From six</p></section>;\n}\n',
  'app/Offer.tsx': 'export function Offer({ label }) {\n  return <aside><p>{label}</p></aside>;\n}\n',
};

test('a list item, its section and a component in another file are all parts that can move', () => {
  const card = at(files, 'app/page.tsx', 'Pies');
  assert.deepEqual(card.map(b => [b.kind, b.index, b.count]), [['item', 1, 2]]);
  const heading = at(files, 'app/page.tsx', 'The menu');
  assert.deepEqual(heading.map(b => [b.label, b.index, b.count]), [['Heading', 0, 3], ['Section', 1, 4]]);
  assert.equal(heading[1].cls, 'menu');
  // The section owns the wording of the list it prints.
  const entries = indexFile({ path: 'app/page.tsx', content: page });
  assert.ok(heading[1].own.spans.some(([a, b]) => entries.slice(a, b).some(e => e.text === 'Bread')));
  assert.deepEqual(heading[1].others.files.sort(), ['app/Hero.tsx', 'app/Offer.tsx']);

  const hero = at(files, 'app/Hero.tsx', 'Fresh bread');
  assert.deepEqual(hero.map(b => [b.file, b.label, b.index]), [['app/Hero.tsx', 'Heading', 0], ['app/page.tsx', 'Section', 0]]);
  assert.equal(hero[1].fixedWords, true);
  assert.deepEqual(hero[1].own.files, ['app/Hero.tsx']);
  const quote = at(files, 'app/page.tsx', 'A neighbour');
  assert.equal(quote.at(-1)!.tag, 'Quote');
  const offer = at(files, 'app/page.tsx', 'Save on Mondays');
  assert.equal(offer[0].tag, 'Offer');
  assert.equal(offer[0].fixedWords, undefined);
  // A word inside a sentence is not a part of its own.
  assert.equal(at(files, 'app/page.tsx', 'large orders')[0].label, 'Paragraph');
});

test('a component used in several places only moves where the page being edited uses it', () => {
  const more = { ...files, 'app/about/page.tsx': 'import Hero from "../Hero";\nexport default () => <main><Hero /><p>Since 1990</p></main>;\n' };
  assert.equal(at(more, 'app/Hero.tsx', 'Fresh bread').length, 1);
  assert.equal(at(more, 'app/Hero.tsx', 'Fresh bread', ['app/about/page.tsx']).at(-1)!.file, 'app/about/page.tsx');
});

test('copy, move and remove leave everything else as it was', () => {
  const b = at(files, 'app/page.tsx', 'Pies')[0];
  const copy = changeBlock('app/page.tsx', page, b.start, b.end, 'copy');
  assert.equal(copy.content, page.replace('cherry" }\n', 'cherry" },\n  { id: 3, title: "Pies copy", text: "Apple and cherry" }\n'));
  assert.deepEqual(copy.renames, [{ from: 'Pies', to: 'Pies copy' }]);
  const up = changeBlock('app/page.tsx', page, b.start, b.end, 'up').content;
  assert.ok(up.indexOf('Pies') < up.indexOf('Bread'));
  assert.equal(up.length, page.length);
  const gone = changeBlock('app/page.tsx', page, b.start, b.end, 'remove').content;
  assert.equal(gone, page.replace(',\n  { id: 2, title: "Pies", text: "Apple and cherry" }', ''));
  const first = at(files, 'app/page.tsx', 'Bread')[0];
  assert.equal(changeBlock('app/page.tsx', page, first.start, first.end, 'remove').content, page.replace('{ id: 1, title: "Bread", text: "Baked daily" },\n  ', ''));

  const hero = at(files, 'app/Hero.tsx', 'Fresh bread')[1];
  assert.equal(changeBlock('app/page.tsx', page, hero.start, hero.end, 'remove').content, page.replace('\n      <Hero />', '').replace('import Hero from "./Hero";\n', ''));
  const down = changeBlock('app/page.tsx', page, hero.start, hero.end, 'down').content;
  assert.ok(down.indexOf('<section') < down.indexOf('<Hero />'));
  assert.throws(() => changeBlock('app/page.tsx', page, hero.start, hero.end, 'up'), /nothing to swap/);
  assert.throws(() => changeBlock('app/page.tsx', page, hero.start + 1, hero.end, 'copy'), /source changed/);
});

test('Astro, Vue, Svelte, JSON and Markdown have parts too', () => {
  const svelte = '<script>\n  const tips = ["Carry water", "Start early"];\n</script>\n\n<h1>Trails</h1>\n{#if open}\n  <p>Open now</p>\n{/if}\n<div>\n  {#each tips as tip}<p>{tip}</p>{/each}\n</div>\n<p>See you there</p>\n';
  const f = { 'src/routes/+page.svelte': svelte };
  assert.deepEqual(at(f, 'src/routes/+page.svelte', 'Carry water').map(b => b.kind), ['item']);
  assert.equal(at(f, 'src/routes/+page.svelte', 'Open now').length, 0);
  const bye = at(f, 'src/routes/+page.svelte', 'See you there')[0];
  assert.deepEqual([bye.index, bye.count], [2, 3]);

  const vue = '<script setup>\nconst a = 1;\n</script>\n<template>\n  <h1>Trails</h1>\n  <p v-if="a">Maybe</p>\n  <section><h2>Maps</h2><p>Take one</p></section>\n</template>\n';
  const v = { 'src/Home.vue': vue };
  assert.deepEqual(at(v, 'src/Home.vue', 'Maps').map(b => b.count), [2, 2]);
  assert.equal(at(v, 'src/Home.vue', 'Maybe').length, 0);

  const astro = '---\nconst tips = [{ name: "Water" }, { name: "Shade" }];\n---\n<main>\n  <h1>Trails</h1>\n  <ul>{tips.map(t => <li><b>{t.name}</b><i>Always</i></li>)}</ul>\n</main>\n';
  const s = { 'src/pages/index.astro': astro };
  assert.deepEqual(at(s, 'src/pages/index.astro', 'Shade').map(b => b.index), [1]);
  assert.equal(at(s, 'src/pages/index.astro', 'Trails')[0].count, 2);

  const json = '{\n  "parks": [\n    { "slug": "zion", "name": "Zion" }\n  ]\n}\n';
  const z = at({ 'data/parks.json': json }, 'data/parks.json', 'Zion')[0];
  const two = changeBlock('data/parks.json', json, z.start, z.end, 'copy').content;
  assert.deepEqual(JSON.parse(two).parks, [{ slug: 'zion', name: 'Zion' }, { slug: 'zion-2', name: 'Zion copy' }]);
  assert.deepEqual(JSON.parse(changeBlock('data/parks.json', json, z.start, z.end, 'remove').content).parks, []);

  const md = '---\ntitle: A walk\n---\n\n# A walk\n\nFirst words here.\n\n- One\n- Two\n  more of two\n\n```\ncode\n\nmore\n```\n\nLast words.\n';
  const m = { 'posts/walk.md': md };
  const p = at(m, 'posts/walk.md', 'First words here.')[0];
  assert.equal(changeBlock('posts/walk.md', md, p.start, p.end, 'copy').content, md.replace('First words here.', 'First words here.\n\nFirst words here.'));
  assert.equal(changeBlock('posts/walk.md', md, p.start, p.end, 'remove').content, md.replace('\n\nFirst words here.', ''));
  const li = at(m, 'posts/walk.md', 'One');
  assert.deepEqual(li.map(b => b.label), ['List item', 'List']);
  assert.equal(changeBlock('posts/walk.md', md, li[0].start, li[0].end, 'down').content, md.replace('- One\n- Two\n  more of two', '- Two\n  more of two\n- One'));
});

test('markup that does not close cleanly offers nothing', () => {
  assert.deepEqual(outline('a.vue', '<template><div><p>One<p>Two</div></template>').groups, []);
});

test('every part of every sample site can be copied and taken away again without a trace', () => {
  let tried = 0;
  for (const dir of ['next-app', 'vite-react', 'astro', 'vite-vue', 'sveltekit']) {
    const root = new URL(`../fixtures/${dir}/`, import.meta.url);
    for (const path of readdirSync(root, { recursive: true }) as string[]) {
      if (/node_modules|\.next|\b(?:dist|build|out)\/|\.svelte-kit|\.astro\/|lock|config|^package|tsconfig/.test(path) || !/\.(tsx?|jsx?|json|astro|vue|svelte|md)$/.test(path)) continue;
      if (!statSync(new URL(path, root)).isFile()) continue;
      const content = readFileSync(new URL(path, root), 'utf8');
      for (const g of outline(path, content).groups) for (const item of g.items) {
        const copied = changeBlock(path, content, item.start, item.end, 'copy').content;
        const added = copied.length - content.length;
        const again = outline(path, copied).groups.flatMap(x => x.items).filter(i => i.start >= item.end && i.end === item.end + added).sort((a, b) => a.start - b.start)[0];
        assert.ok(again, `${path} ${item.start}`);
        assert.equal(changeBlock(path, copied, again.start, again.end, 'remove').content, content, path);
        tried++;
      }
    }
  }
  assert.ok(tried > 40, String(tried));
});

test('removing the last use of a component takes its import along, and nothing else', () => {
  const page = 'import { useState } from "react";\nimport Hero from "./Hero";\nimport { Tips, Map as Chart } from "./parts";\nimport "./style.css";\nexport default function Home() {\n  return <div>\n    <Hero />\n    <Tips />\n    <Chart />\n  </div>;\n}\n';
  const cut = (content: string, text: string) => changeBlock('src/Home.tsx', content, content.indexOf(text), content.indexOf(text) + text.length, 'remove').content;
  const one = cut(page, '<Hero />');
  assert.equal(one, page.replace('import Hero from "./Hero";\n', '').replace('    <Hero />\n', ''));
  assert.equal(cut(one, '<Chart />'), one.replace('{ Tips, Map as Chart }', '{ Tips }').replace('    <Chart />\n', ''));
  const twice = page.replace('<Chart />', '<Hero />');
  assert.match(cut(twice, '<Hero />'), /import Hero/);
});
