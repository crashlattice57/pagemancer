import assert from 'node:assert/strict';
import test from 'node:test';
import { declarations, needs, pageDials, searchable, ThemePreview, themeUse, variablesFor } from '../src/admin/editor/theme-preview.ts';
import { themeVariables } from '../src/engine/theme.ts';
import { el, keyframes, layer, locked, media, page, rule, sheet } from './fake-page.ts';

const CSS = `:root { --brand: #1f6f43; --radius: 8px; }
.dark { --brand: #7bd3a0; }
@media (prefers-color-scheme: dark) { :root { --radius: 10px; } }
@theme inline { --color-leaf: #2d6a4f; }
`;
const variables = themeVariables({ path: 'src/styles.css', content: CSS });
const named = (name: string, scope = 'base') => variables.find((v) => v.name === name && v.scope === scope)!;
const tried = (p: ReturnType<typeof page>) => p.head.children.filter((e) => e.hasAttribute('data-sa-theme'));

test('a tried value is set in one style element of the editor and nowhere else', () => {
  const p = page([el('p')]);
  const preview = new ThemePreview();
  preview.attach(p.doc);
  assert.equal(tried(p).length, 0);
  assert.equal(preview.set(named('--brand'), ' #0a4 '), null);
  assert.equal(preview.set(named('--radius'), '12px'), null);
  assert.equal(tried(p).length, 1);
  assert.ok(tried(p)[0].hasAttribute('data-sa-ui'));
  assert.equal(tried(p)[0].textContent, ':root{--brand: #0a4 !important}\n:root{--radius: 12px !important}');
  assert.equal(preview.value(named('--brand')), '#0a4');
  // Changing one again replaces it, and the element is not made twice.
  preview.set(named('--brand'), 'rgb(10 20 30)');
  assert.equal(tried(p).length, 1);
  assert.equal(tried(p)[0].textContent, ':root{--brand: rgb(10 20 30) !important}\n:root{--radius: 12px !important}');
  preview.reset(named('--brand'));
  assert.equal(tried(p)[0].textContent, ':root{--radius: 12px !important}');
  assert.deepEqual(preview.values().map((t) => [t.variable.name, t.value]), [['--radius', '12px']]);
  preview.clear();
  assert.equal(tried(p).length, 0);
  assert.equal(p.body.children.length, 1);
});

test('each value is tried in the place the site declares it', () => {
  const p = page([]);
  const preview = new ThemePreview();
  preview.attach(p.doc);
  preview.set(named('--brand', 'dark'), '#9fe');
  preview.set(named('--radius', 'dark'), '4px');
  preview.set(named('--color-leaf'), 'green');
  assert.deepEqual(tried(p)[0].textContent.split('\n'), [
    '.dark{--brand: #9fe !important}',
    '@media (prefers-color-scheme: dark){:root{--radius: 4px !important}}',
    ':root, :host{--color-leaf: green !important}',
  ]);
});

test('a value that could carry more than a value never reaches the page', () => {
  const p = page([]);
  const preview = new ThemePreview();
  preview.attach(p.doc);
  for (const bad of ['red; } body { display: none', 'red}', 'url(https://other.test/x.png)', '</style><script>', 'red /* x */', '@import "x"', 'expression(alert(1))', 'red\n--x: 1']) {
    const said = preview.set(named('--brand'), bad);
    assert.equal(typeof said, 'string', bad);
    assert.doesNotMatch(said!, /\u2014/);
  }
  assert.equal(tried(p).length, 0);
  assert.equal(preview.values().length, 0);
});

test('tried values come back after the frame loads another page, or the site drops them', () => {
  const first = page([]);
  const preview = new ThemePreview();
  // Asked for before any page is there.
  assert.equal(preview.set(named('--brand'), 'teal'), null);
  preview.attach(first.doc);
  assert.equal(tried(first)[0].textContent, ':root{--brand: teal !important}');
  const second = page([]);
  preview.attach(second.doc);
  assert.equal(tried(second)[0].textContent, ':root{--brand: teal !important}');
  // A site that rebuilds its head throws the element away. The next call puts it back, once.
  tried(second)[0].remove();
  preview.attach(second.doc);
  preview.attach(second.doc);
  assert.equal(tried(second).length, 1);
  preview.attach(null);
  preview.set(named('--brand'), 'navy');
  preview.attach(second.doc);
  assert.deepEqual(tried(second).map((e) => e.textContent), [':root{--brand: navy !important}']);
});

const site = () =>
  page(
    [
      el('div', { class: 'card md:p-4' }, [el('h2', { class: 'title' }), el('p', { style: 'color: var(--inline)' })]),
      el('a', { class: 'btn', id: 'go' }),
      el('svg', {}, [el('path', { fill: 'var(--icon)' })]),
    ],
    [
      sheet([
        rule(':root', '--brand: #123; --btn-bg: var(--brand); --ghost: blue; --ring: gold; --lonely: var(--deep);'),
        layer('components', [rule('.btn', 'background: var(--btn-bg);')]),
        rule('p', 'border-color: var(--btn-bg);'),
        rule('.missing', 'color: var(--ghost);'),
        rule('.missing .title', 'color: var(--ghost);'),
        rule('.btn:hover', 'outline-color: var(--ring);'),
        rule('.title::after', 'border-width: var(--wide);'),
        rule('.md\\:p-4', 'padding: calc(var(--spacing) * 4);'),
        media('(min-width: 768px)', [rule('.card', 'padding: var(--pad); color: var(--ink); background: var(--paper);')]),
        media('print', [rule('.card', 'margin: var(--print);')]),
        keyframes('glow', ['color: var(--glow);']),
        keyframes('never', ['color: var(--never);']),
        rule('#go', 'animation: 2s ease 0s infinite normal none running glow;'),
        rule('.card', 'gap: 0px;', [rule('& h2', 'margin: var(--nested);'), rule('.absent', 'margin: var(--ghost);')]),
        rule('a:focus-visible, .nothing', 'box-shadow: 0 0 0 2px var(--halo);'),
      ]),
      locked(),
      sheet([rule('p', 'color: var(--editor-only);')], { ownerNode: el('style', { 'data-sa-ui': '' }) }),
      sheet([rule('p', 'color: var(--print-sheet);')], { media: { mediaText: 'print' } }),
    ],
  );

test('a variable counts when a rule that uses it applies to something on the page', () => {
  const p = site();
  const use = themeUse(p.doc);
  assert.deepEqual([...use.used].sort(), ['--brand', '--btn-bg', '--glow', '--icon', '--ink', '--inline', '--nested', '--pad', '--paper', '--spacing', '--wide']);
  // Shown only while the button is pointed at, or the link has the keyboard.
  assert.deepEqual([...use.onState].sort(), ['--halo', '--ring']);
  for (const unused of ['--ghost', '--print', '--never', '--editor-only', '--print-sheet', '--lonely', '--deep']) assert.ok(!use.used.has(unused) && !use.onState.has(unused), unused);
  assert.equal(use.unread, 1);
  assert.equal(typeof use.ms, 'number');
});

test('the page is searched as little as possible', () => {
  const p = site();
  const use = themeUse(p.doc);
  // A class the page does not have is known without a search, and so is a variable that is already known to show.
  for (const selector of ['.missing', '.missing .title', 'p', '.nothing']) assert.ok(!p.searches.includes(selector), selector);
  assert.ok(p.searches.includes('.btn'));
  assert.equal(use.searches, p.searches.length);
  assert.ok(use.searches <= 12, String(use.searches));
  assert.equal(use.rules, 14);
});

test('only the names asked for come back', () => {
  const use = themeUse(site().doc, ['--brand', '--ring', '--ghost']);
  assert.deepEqual([...use.used], ['--brand']);
  assert.deepEqual([...use.onState], ['--ring']);
});

test('an element is mapped to the variables that affect it', () => {
  const p = site();
  const use = themeUse(p.doc);
  const button = p.body.querySelector('.btn')!;
  // "--btn-bg" is built from "--brand", so changing either changes the button.
  assert.deepEqual(variablesFor(button as unknown as Element, use).own, ['--btn-bg', '--brand', '--ring', '--halo']);
  const title = variablesFor(p.body.querySelector('.title') as unknown as Element, use);
  assert.deepEqual(title.own, ['--wide', '--nested']);
  assert.deepEqual(title.inherited, ['--ink']);
  assert.deepEqual(title.behind, ['--paper']);
  const text = variablesFor(p.body.querySelector('p') as unknown as Element, use);
  assert.deepEqual(text.own, ['--inline', '--btn-bg', '--brand']);
});

test('controls are offered for what this page shows, in the version it is showing', () => {
  const sheets = [sheet([rule(':root', '--brand: #1f6f43; --radius: 8px;'), rule('.dark', '--brand: #7bd3a0;'), rule('a', 'color: var(--brand);'), rule('a:hover', 'border-radius: var(--radius);')])];
  const light = page([el('a')], sheets);
  const dials = (p: ReturnType<typeof page>) => pageDials(p.doc, variables, themeUse(p.doc)).map((d) => `${d.variable.name} ${d.variable.where}${d.onState ? ' (on state)' : ''}`);
  assert.deepEqual(dials(light), ['--brand :root', '--radius :root (on state)']);
  // The whole page in its dark version: the light value of the same name changes nothing there.
  assert.deepEqual(dials(page([el('a')], sheets, { class: 'dark' })), ['--radius :root (on state)', '--brand .dark']);
  // One dark section on a light page: both show.
  assert.deepEqual(dials(page([el('a'), el('section', { class: 'dark' })], sheets)), ['--brand :root', '--radius :root (on state)', '--brand .dark']);
  const night = page([el('a')], sheets);
  night.holds.add('(prefers-color-scheme: dark)');
  assert.deepEqual(dials(night), ['--brand :root', '--radius @media (prefers-color-scheme: dark) :root (on state)']);
  // Nothing on the page uses a variable: no controls at all.
  assert.deepEqual(dials(page([el('a')], [sheet([rule(':root', '--brand: #1f6f43;'), rule('a', 'color: #1f6f43;')])])), []);
});

test('selectors are read for what they cannot match without', () => {
  assert.deepEqual(needs('.card > h2.title'), ['.card', '.title', 'h2']);
  assert.deepEqual(needs('.md\\:p-4:hover'), ['.md:p-4']);
  assert.deepEqual(needs('.\\32xl\\:w-1\\/2'), ['.2xl:w-1/2']);
  assert.deepEqual(needs(':is(.a, .b) li:not(.c)[data-x="y.z"]'), ['li']);
  assert.deepEqual(needs('#top nav a::before'), ['#top', 'nav', 'a']);
  assert.deepEqual(needs(':root'), []);
  assert.deepEqual(needs('*'), []);
  assert.deepEqual(searchable('.btn:hover::after'), { plain: '.btn:hover', loose: '.btn' });
  assert.deepEqual(searchable('::selection'), { plain: '*', loose: '*' });
  assert.deepEqual(searchable('.list > :focus'), { plain: '.list > :focus', loose: '.list > *' });
  assert.deepEqual(searchable('.hover\\:bg:hover'), { plain: '.hover\\:bg:hover', loose: '.hover\\:bg' });
  assert.deepEqual(searchable('.a:before'), { plain: '.a', loose: '.a' });
});

test('a rule written out by the browser is split into its values', () => {
  assert.deepEqual(declarations('color: red; --Brand: var(--x, "a;b"); background: url("a;b.png") var(--bg); CONTENT: ":";'), [
    ['color', 'red'],
    ['--Brand', 'var(--x, "a;b")'],
    ['background', 'url("a;b.png") var(--bg)'],
    ['content', '":"'],
  ]);
  assert.deepEqual(declarations(''), []);
});
