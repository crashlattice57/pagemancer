import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmDials, declarations, dialsFor, needs, pageDials, searchable, shownAt, ThemePreview, themeUse, variablesFor } from '../src/admin/editor/theme-preview.ts';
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
  // The motion it runs is described elsewhere, and its variable counts for the button all the same.
  assert.deepEqual(variablesFor(button as unknown as Element, use).own, ['--btn-bg', '--brand', '--ring', '--halo', '--glow']);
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

test('a page-wide value that a part of the page overrules everywhere it is used gets no control', () => {
  const css = ':root { --ink: #111111; --paper: #ffffff; --accent: #b00020; --btn: var(--accent); --edge: #cccccc; }';
  const list = themeVariables({ path: 'src/app.css', content: css });
  const rules = [
    rule(':root', '--ink: #111111; --paper: #ffffff; --accent: #b00020; --btn: var(--accent); --edge: #cccccc;'),
    // One section of the page has its own palette.
    rule('.home', '--ink: #222222; --accent: #1f6f43; --edge: #dddddd;'),
    rule('.home h2', 'color: var(--ink);'),
    rule('.cta', 'background: var(--btn); border-color: var(--edge);'),
    rule('footer p', 'background: var(--paper);'),
  ];
  const body = () => [el('section', { class: 'home' }, [el('h2'), el('a', { class: 'cta' })]), el('footer', {}, [el('p')])];
  const p = page(body(), [sheet(rules)]);
  const use = themeUse(p.doc, list.map((v) => v.name));
  assert.deepEqual([...use.used].sort(), ['--accent', '--btn', '--edge', '--ink', '--paper']);
  // "--ink" and "--edge" are only used inside the section that sets its own. "--accent" is too, but the
  // button color is built from it at the top of the page, so the page-wide value is the one that shows.
  assert.deepEqual([...use.overruled].sort(), ['--edge', '--ink']);
  assert.deepEqual(pageDials(p.doc, list, use).map((d) => d.variable.name), ['--paper', '--accent', '--btn']);
  // The same styles on a page where something outside the section uses it too.
  const wider = page(body(), [sheet([...rules, rule('footer p', 'color: var(--ink);')])]);
  assert.deepEqual([...themeUse(wider.doc).overruled], ['--edge']);
  // Written on an element outside the section.
  const inline = page([...body(), el('hr', { style: 'border-color: var(--edge)' })], [sheet(rules)]);
  assert.deepEqual([...themeUse(inline.doc).overruled], ['--ink']);
});

test('each control is seen to change the page before it is offered, without a flicker', () => {
  const css = ':root { --brand: #1f6f43; --radius: 8px; --ring: #d4a017; --lead: 1.5; --pulse: #b00020; --odd: url(leaf.svg); }';
  const list = themeVariables({ path: 'src/app.css', content: css });
  const p = page(
    [el('a', { class: 'btn' }), el('p')],
    [
      sheet([
        rule(':root', '--brand: #1f6f43; --radius: 8px; --ring: #d4a017; --lead: 1.5; --pulse: #b00020; --odd: url(leaf.svg); --btn-bg: var(--brand);'),
        rule('.btn', 'background: var(--btn-bg); border-radius: var(--radius); animation: 1s ease 0s infinite normal none running pulse;'),
        rule('.btn:hover', 'outline-color: var(--ring);'),
        rule('p', 'line-height: var(--lead); list-style-image: var(--odd);'),
        rule('p::after', 'color: var(--brand);'),
        keyframes('pulse', ['color: var(--pulse);']),
      ]),
    ],
  );
  const probe = () => p.head.children.filter((e) => e.hasAttribute('data-sa-ui')).map((e) => e.textContent).join('');
  const asked: string[] = [];
  p.computed = (e, drawn, prop) => {
    if (e.localName === 'html') {
      asked.push(probe());
      return '';
    }
    if (drawn) return prop === 'content' ? 'none' : '';
    asked.push(`${e.localName} ${prop}`);
    // The button's background follows "--brand" through "--btn-bg". Its corners are set by a stronger rule, so "--radius" changes nothing.
    if (e.localName === 'a' && prop === 'background') return probe().includes('--brand:') ? 'probe' : 'rgb(31, 111, 67)';
    if (e.localName === 'a' && prop === 'border-radius') return '0px';
    if (e.localName === 'p' && prop === 'line-height') return probe().includes('--lead:') ? '10px' : '24px';
    return '';
  };
  const use = themeUse(p.doc, list.map((v) => v.name));
  const dials = pageDials(p.doc, list, use);
  assert.deepEqual(dials.map((d) => d.variable.name), ['--brand', '--radius', '--ring', '--lead', '--pulse', '--odd']);
  const sure = confirmDials(p.doc, dials, use);
  // Seen to change, or motion taken on trust, first. Then what could not be tried: shown on pointing only, or of a kind with no second value.
  assert.deepEqual(sure.map((d) => `${d.variable.name}${d.proven ? ' proven' : ''}`), ['--brand proven', '--lead proven', '--pulse proven', '--ring', '--odd']);
  // Only the elements the rules apply to were asked, and only about the properties that use the variable.
  assert.deepEqual([...new Set(asked.filter((a) => !a.includes('{')))].sort(), ['a background', 'a border-radius', 'p color', 'p line-height']);
  // The values were taken back while easing was still off, and nothing is left on the page.
  assert.deepEqual(asked.filter((a) => a.includes('{')), ['*,*::before,*::after{transition:none!important}']);
  assert.equal(probe(), '');
  assert.equal(dials[0].proven, undefined);
  // Nothing to try: the list comes back as it is.
  assert.deepEqual(confirmDials(p.doc, [], use), []);
});

test('a variable is not credited with a change that another variable made', () => {
  const list = themeVariables({ path: 'src/app.css', content: ':root { --clay: #28513d; --signal: #102b25; --edge: #d5ddd9; }' });
  // One rule builds "--signal" from "--clay", and a later one gives "--signal" a color of its own, which wins.
  const rules = [rule(':root', '--clay: #28513d; --signal: var(--clay); --edge: #d5ddd9;'), rule(':root', '--signal: #102b25;'), rule('a', 'color: var(--signal);')];
  for (let i = 0; i < 9; i++) rules.push(rule(`.row${i}`, 'border-color: var(--edge);'));
  const p = page([el('a'), ...Array.from({ length: 9 }, (_, i) => el('div', { class: `row${i}` }))], [sheet(rules)]);
  const probe = () => p.head.children.filter((e) => e.hasAttribute('data-sa-ui')).map((e) => e.textContent).join('');
  p.computed = (e, drawn, prop) => {
    if (drawn) return prop === 'content' ? 'none' : '';
    if (e.localName === 'a' && prop === 'color') return probe().includes('--signal:') ? 'probe' : 'rgb(16, 43, 37)';
    // Only the last of the nine rows is not overruled by a stronger rule.
    if (e.matches('.row8') && prop === 'border-color') return probe().includes('--edge:') ? 'probe' : 'rgb(213, 221, 217)';
    return 'same';
  };
  const use = themeUse(p.doc, list.map((v) => v.name));
  const dials = pageDials(p.doc, list, use);
  assert.deepEqual(dials.map((d) => d.variable.name), ['--clay', '--signal', '--edge']);
  // "--clay" is tried again on its own and changes nothing. "--edge" shows no change in the first rules, and does in a later one.
  assert.deepEqual(confirmDials(p.doc, dials, use).map((d) => d.variable.name), ['--signal', '--edge']);
  // The color of a border that is not drawn can change without anything to see.
  p.computed = (e, drawn, prop) => {
    if (drawn) return prop === 'content' ? 'none' : '';
    if (prop === 'border-style') return 'none';
    return prop === 'border-color' && probe().includes('--edge:') ? 'probe' : 'same';
  };
  assert.deepEqual(confirmDials(p.doc, dials, use).map((d) => d.variable.name), []);
  assert.equal(probe(), '');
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
  // Selected text is only there while someone selects it.
  assert.deepEqual(searchable('::selection'), { plain: ':not(*)', loose: '*' });
  assert.deepEqual(searchable('p::selection'), { plain: ':not(*)', loose: 'p' });
  assert.deepEqual(searchable('li::marker'), { plain: 'li', loose: 'li' });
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

test('while a value is dragged the page\'s own easing is off, so it shows on the next frame', () => {
  const p = page([el('h1')]);
  const preview = new ThemePreview();
  preview.attach(p.doc);
  const brand = themeVariables({ path: 'src/app.css', content: ':root { --brand: #1f6f43; }' })[0];
  // Nothing is being tried, so nothing is put on the page.
  preview.follow(true);
  assert.equal(tried(p).length, 0);
  assert.equal(preview.set(brand, '#0a4'), null);
  assert.equal(tried(p)[0].textContent, '*,*::before,*::after{transition:none!important}\n:root{--brand: #0a4 !important}');
  preview.follow(false);
  assert.equal(tried(p)[0].textContent, ':root{--brand: #0a4 !important}');
});

/** A page with a button, and a browser that works each property out from the value a variable has last been given. */
function buttonPage() {
  const css = ':root { --brand: #153d35; --accent: #924024; --text: #222222; --radius: 1rem; --time: 300ms; --edge: #cccccc; }';
  const list = themeVariables({ path: 'src/app.css', content: css });
  const button = el('a', { class: 'button' });
  const card = el('article', {}, [el('p'), button]);
  const far = el('a', { class: 'button low' });
  const p = page(
    [el('h1'), card, far],
    [
      sheet([
        rule(':root', '--brand: #153d35; --accent: #924024; --text: #222222; --radius: 1rem; --time: 300ms; --edge: #cccccc;'),
        rule('body', 'color: var(--text);'),
        rule('a', 'color: var(--accent);'),
        rule('.button', 'color: white; background: var(--brand); border-radius: var(--radius); border-color: var(--edge); transition: background var(--time);'),
        rule('.button:hover', 'background: var(--accent);'),
      ]),
    ],
  );
  const last = (name: string): string => {
    const text = p.head.children.filter((e) => e.hasAttribute('data-sa-ui')).map((e) => e.textContent).join('');
    const found = [...text.matchAll(new RegExp(name + ':\\s*([^!}]+)', 'g'))].pop();
    return found ? found[1].trim() : 'own';
  };
  const asked: string[] = [];
  p.computed = (e, drawn, prop) => {
    if (drawn) return prop === 'content' ? 'none' : '';
    asked.push(`${e.localName} ${prop}`);
    if (e.matches('.button')) {
      // The mouse is on the button, so its background is the color it has while pointed at.
      if (prop === 'background') return `hover ${last('--accent')}`;
      if (prop === 'color') return 'white';
      if (prop === 'border-radius') return last('--radius');
      // The border is not drawn, so its color changes nothing to see.
      if (prop === 'border-color') return last('--edge');
      if (prop === 'border-style') return 'none';
    }
    if (prop === 'color') return e.localName === 'a' ? last('--accent') : last('--text');
    return '';
  };
  return { p, list, button, far, asked };
}

test('a tapped thing gets the controls that change it as the page stands, its own first', () => {
  const { p, list, button, asked } = buttonPage();
  const use = themeUse(p.doc, list.map((v) => v.name));
  const dials = pageDials(p.doc, list, use);
  asked.length = 0;
  // The corners and the time of its own rule. Not the link color its own rule overrules, not the text
  // color of the page around it, not a border that is not drawn, and not the color it only has while
  // the mouse is on it, although that is the color showing at this moment.
  assert.deepEqual(dialsFor(p.doc, button, dials, use).map((d) => d.variable.name), ['--radius', '--time']);
  // Only the button was asked, and only about what its rules build from a variable.
  assert.deepEqual([...new Set(asked)].filter((a) => !a.startsWith('html ')).sort(), ['a background', 'a border-color', 'a border-radius', 'a border-style', 'a color']);
  assert.equal(p.head.children.filter((e) => e.hasAttribute('data-sa-ui')).length, 0);
  // A paragraph takes its color from the page around it.
  assert.deepEqual(dialsFor(p.doc, p.body.querySelector('p')! as unknown as Element, dials, use).map((d) => d.variable.name), ['--text']);
  assert.deepEqual(dialsFor(p.doc, button, [], use), []);
});

test('the things one control changes are found, so one of them can be brought into view', () => {
  const { p, list, button, far } = buttonPage();
  const use = themeUse(p.doc, list.map((v) => v.name));
  const dials = pageDials(p.doc, list, use);
  const shows = (name: string) => shownAt(p.doc, dials.find((d) => d.variable.name === name)!, use).map((e) => (e as unknown as { localName: string }).localName + (e === (far as unknown as Element) ? ' low' : ''));
  assert.deepEqual(shows('--radius'), ['a', 'a low']);
  // The page's text color shows on the body. The buttons set their own.
  assert.deepEqual(shows('--text'), ['body']);
  // A border that is not drawn shows nowhere, and a time cannot be seen in one instant.
  assert.deepEqual(shows('--edge'), []);
  assert.deepEqual(shows('--time'), []);
  assert.equal(p.head.children.filter((e) => e.hasAttribute('data-sa-ui')).length, 0);
  assert.equal(button.isConnected, true);
});
