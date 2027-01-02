/** The site's design values: found in its own stylesheet with their exact place, and written back without moving anything else. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { groupOf, isThemeFile, kindOf, readTheme, themeChanges, ThemeError, themeValueProblem, themeVariables, writeThemeValue, writeThemeValues, type ThemeVariable } from '../src/engine/theme.ts';

const read = (content: string, path = 'src/index.css') => themeVariables({ path, content });
const named = (list: ThemeVariable[], name: string, scope = 'base') => list.find((v) => v.name === name && v.scope === scope)!;

/** What `npx shadcn init` writes, cut down. */
const SHADCN = `@tailwind base;
@tailwind components;

@layer base {
  :root {
    --background: 0 0% 100%;
    --foreground: 222.2 84% 4.9%;
    --primary: 221.2 83.2% 53.3%;
    --radius: 0.5rem;
  }

  .dark {
    --background: 222.2 84% 4.9%;
    --foreground: 210 40% 98%;
  }
}

@layer base {
  * { @apply border-border; }
  body { @apply bg-background text-foreground; }
}
`;

test('a shadcn stylesheet gives its colors and its corner rounding, light and dark apart', () => {
  const list = read(SHADCN);
  assert.deepEqual(list.map((v) => `${v.scope} ${v.name}`), [
    'base --background', 'base --foreground', 'base --primary', 'base --radius', 'dark --background', 'dark --foreground',
  ]);
  for (const v of list) assert.equal(SHADCN.slice(v.start, v.end), v.value, v.name);
  const primary = named(list, '--primary');
  assert.deepEqual({ value: primary.value, kind: primary.kind, parts: primary.parts, group: primary.group, where: primary.where, file: primary.file },
    { value: '221.2 83.2% 53.3%', kind: 'color', parts: 'hsl', group: 'colors', where: ':root', file: 'src/index.css' });
  assert.deepEqual([named(list, '--radius').kind, named(list, '--radius').group], ['length', 'buttons']);
  assert.equal(named(list, '--background', 'dark').where, '.dark');
  assert.equal(named(list, '--background', 'dark').value, '222.2 84% 4.9%');
  assert.ok(list.every((v) => !v.shadowed && !v.elsewhere));
});

/** Tailwind 4, with the fonts Next.js hands over as variables of their own. */
const TAILWIND = `@import "tailwindcss";

@theme {
  --color-brand: oklch(0.62 0.19 259.8);
  --color-ink: #10231c;
  --font-display: "Fraunces", ui-serif, Georgia, serif;
  --spacing: 0.25rem;
  --radius-card: 1.25rem;
  --ease-settle: cubic-bezier(0.2, 0.8, 0.2, 1);
  --default-transition-duration: 180ms;
  --shadow-card: 0 1px 2px rgb(0 0 0 / 0.08), 0 8px 24px rgb(0 0 0 / 0.06);
  --color-*: initial;

  @keyframes drift {
    from { --offset: 0px; }
    to { --offset: 40px; }
  }
}

@theme inline {
  --color-surface: var(--surface);
  --color-accent: hsl(var(--accent));
  --font-sans: var(--font-inter), ui-sans-serif, system-ui;
}

:root {
  --surface: color-mix(in oklab, white 92%, var(--color-brand));
  --accent: 24 95% 53%;
  --muted: rgb(100 116 139 / 0.6);
  --header-height: 4.5rem;
  --line: 1.6;
}

@media (prefers-color-scheme: dark) {
  :root { --surface: #0b1512; }
}

[data-theme="dark"] { --surface: #0b1512; --accent: 24 95% 60%; }
`;

test('a Tailwind theme block, its pointers at other variables and both kinds of dark version are read', () => {
  const list = read(TAILWIND, 'app/globals.css');
  const facts = (name: string, scope = 'base') => {
    const v = named(list, name, scope);
    return [v.kind, v.group, v.where, ...(v.alias ? ['-> ' + v.alias] : []), ...(v.parts ? [v.parts] : [])].join(' | ');
  };
  assert.equal(facts('--color-brand'), 'color | colors | @theme');
  assert.equal(facts('--color-ink'), 'color | colors | @theme');
  assert.equal(facts('--font-display'), 'font | type | @theme');
  assert.equal(facts('--spacing'), 'length | spacing | @theme');
  assert.equal(facts('--radius-card'), 'length | buttons | @theme');
  assert.equal(facts('--ease-settle'), 'easing | motion | @theme');
  assert.equal(facts('--default-transition-duration'), 'time | motion | @theme');
  assert.equal(facts('--shadow-card'), 'shadow | other | @theme');
  assert.equal(facts('--color-surface'), 'color | colors | @theme inline | -> --surface');
  assert.equal(facts('--color-accent'), 'color | colors | @theme inline | -> --accent');
  assert.equal(facts('--font-sans'), 'font | type | @theme inline');
  assert.equal(facts('--surface'), 'color | colors | :root');
  assert.equal(facts('--accent'), 'color | colors | :root | hsl');
  assert.equal(facts('--muted'), 'color | colors | :root');
  assert.equal(facts('--header-height'), 'length | spacing | :root');
  assert.equal(facts('--line'), 'number | other | :root');
  assert.deepEqual(list.filter((v) => v.scope === 'dark').map((v) => `${v.name} in ${v.where}`), [
    '--surface in @media (prefers-color-scheme: dark) :root', '--surface in [data-theme="dark"]', '--accent in [data-theme="dark"]',
  ]);
  assert.equal(list.some((v) => v.name === '--offset' || v.name.includes('*')), false, 'keyframes and resets are not design values');
  for (const v of list) assert.equal(TAILWIND.slice(v.start, v.end), v.value, v.name);
});

test('notes, quoted text, file addresses and blocks inside blocks do not throw the reading off', () => {
  const css = `/* :root { --ghost: red; } */
@import url("theme;not.css");
@font-face { font-family: "A;B"; src: url(/fonts/a}b;c.woff2) format("woff2"); }
.card::after { content: "} :root { --trap: 1 }"; --inner: 4px; }
html {
  /* the brand */ --brand : #1A7F5A /* green */ ;
  --mark: url(/img/a;b}c.svg);
  --quote: "a; b } c";
  --stack:'Iowan Old Style' , serif;--tight:-0.02em;
  --strong: 700 !important;
  --empty: ;
  --noted: 1px /* or */ 2px;
  --last: 12px
}
@media (min-width: 800px) { :root { --brand: #000; --wide-only: 2rem; } }
@supports (color: oklch(0 0 0)) { :root { --brand: oklch(0.5 0.1 160); } }
body.home { --brand: blue; }
`;
  const list = read(css);
  assert.deepEqual(list.map((v) => [v.name, v.value, v.kind]), [
    ['--brand', '#1A7F5A', 'color'],
    ['--mark', 'url(/img/a;b}c.svg)', 'other'],
    ['--quote', '"a; b } c"', 'other'],
    ['--stack', "'Iowan Old Style' , serif", 'font'],
    ['--tight', '-0.02em', 'length'],
    ['--strong', '700', 'number'],
    ['--last', '12px', 'length'],
  ]);
  for (const v of list) assert.equal(css.slice(v.start, v.end), v.value, v.name);
  assert.equal(named(list, '--brand').elsewhere, true, 'a screen size and one page set it too');
  assert.equal(named(list, '--last').elsewhere, undefined);
  assert.equal(named(list, '--tight').group, 'spacing', 'a size with nothing telling in its name');
  assert.equal(named(list, '--stack').group, 'type');
});

test('of two values for one name, the one the page shows is told from the one it does not', () => {
  const css = ':root { --a: 1px; --a: 2px; --b: red; }\n@layer base { :root { --c: 1px; } }\nhtml { --b: blue; --c: 2px; }\nbody { --b: green; }\n:root { --c: 3px; }\n';
  const list = read(css);
  assert.deepEqual(list.map((v) => `${v.name} ${v.value}${v.shadowed ? ' shadowed' : ''}`), [
    '--a 1px shadowed', '--a 2px', '--b red shadowed', '--c 1px shadowed', '--b blue shadowed', '--c 2px shadowed', '--b green', '--c 3px',
  ]);
});

test('a rule written inside another one, and a dark block inside ":root", land in the right version', () => {
  const css = ':root {\n  --ink: #111;\n  &.dark { --ink: #eee; }\n  @media (prefers-color-scheme: dark) { --ink: #ddd; }\n  @media (min-width: 60rem) { --ink: #222; }\n  .hero & { --ink: #333; }\n}\n';
  assert.deepEqual(read(css).map((v) => [v.scope, v.value, v.where, !!v.elsewhere]), [
    ['base', '#111', ':root', true],
    ['dark', '#eee', ':root.dark', true],
    ['dark', '#ddd', '@media (prefers-color-scheme: dark) :root', true],
  ]);
});

test('style blocks of a plain HTML page are read with places counted from the start of the file', () => {
  const html = `<!doctype html>
<html lang="en">
<head>
<title>Three Parks</title>
<!-- <style>:root { --ghost: red; }</style> -->
<style>
  :root { --ink: #10231c; --gap: 1.5rem; }
  .dark { --ink: #f3faf6; }
</style>
<style media="print">:root { --ink: black; }</style>
<script>const css = ':root { --js: 1px; }';</script>
</head>
<body><h1>Yellowstone</h1><style>body { --ink-soft: rgb(16 35 28 / 0.7); }</style></body>
</html>
`;
  const list = read(html, 'index.html');
  assert.deepEqual(list.map((v) => [v.name, v.scope, v.value]), [
    ['--ink', 'base', '#10231c'], ['--gap', 'base', '1.5rem'], ['--ink', 'dark', '#f3faf6'], ['--ink-soft', 'base', 'rgb(16 35 28 / 0.7)'],
  ]);
  for (const v of list) assert.equal(html.slice(v.start, v.end), v.value, v.name);
  assert.equal(writeThemeValue(html, named(list, '--gap'), '2rem'), html.replace('--gap: 1.5rem', '--gap: 2rem'));
  assert.deepEqual(read('<p>No styles</p>', 'about.html'), []);
  assert.deepEqual(readTheme([{ path: 'index.html', content: html }, { path: 'src/index.css', content: SHADCN }]).length, list.length + 6);
});

test('only stylesheets and plain pages the site is built from are read', () => {
  for (const path of ['src/index.css', 'app/globals.css', 'styles.css', 'index.html', 'about/index.htm']) assert.equal(isThemeFile(path), true, path);
  for (const path of ['node_modules/x/x.css', 'dist/assets/index-4f2a.css', 'build/app.css', '.next/static/a.css', 'public/vendor.min.css', 'src/App.tsx', 'src/theme.scss', 'src/Card.vue']) {
    assert.equal(isThemeFile(path), false, path);
    assert.deepEqual(read(':root { --a: 1px; }', path), [], path);
  }
  assert.equal(isThemeFile('src/index.css', 2_000_000), false);
});

test('what a value is comes from how it is written, and the name settles the rest', () => {
  const kinds: [string, string, string, string][] = [
    ['--primary', '#1a7f5a', 'color', 'colors'], ['--primary', '#1A7F5A80', 'color', 'colors'], ['--primary', 'rebeccapurple', 'color', 'colors'],
    ['--primary', 'oklch(0.7 0.15 160 / 0.5)', 'color', 'colors'], ['--primary', 'hsl(160deg 66% 30%)', 'color', 'colors'],
    ['--primary', 'color-mix(in srgb, var(--a) 40%, white)', 'color', 'colors'], ['--primary', 'light-dark(#fff, #000)', 'color', 'colors'],
    ['--primary', '222.2 84% 4.9%', 'color', 'colors'], ['--primary', '210, 40%, 98%', 'color', 'colors'], ['--primary', '0 0% 100% / 0.5', 'color', 'colors'],
    ['--color-fg', '15 23 42', 'color', 'colors'], ['--btn-bg', '#fff', 'color', 'buttons'], ['--button-radius', '999px', 'length', 'buttons'],
    ['--radius', '0.5rem', 'length', 'buttons'], ['--radius', '0', 'length', 'buttons'], ['--radius-sm', 'calc(var(--radius) - 4px)', 'length', 'buttons'],
    ['--gap', 'clamp(1rem, 2vw + 0.5rem, 2rem)', 'length', 'spacing'], ['--container', '72rem', 'length', 'spacing'], ['--breakpoint-lg', '64rem', 'length', 'other'],
    ['--text-lg', '1.125rem', 'length', 'type'], ['--leading', '1.6', 'number', 'type'], ['--font-weight-bold', '700', 'number', 'type'],
    ['--font-body', 'Georgia, serif', 'font', 'type'], ['--font-heading', 'Fraunces', 'font', 'type'], ['--font-mono', 'ui-monospace, "SF Mono", monospace', 'font', 'type'],
    ['--duration', '200ms', 'time', 'motion'], ['--delay', '.3s', 'time', 'motion'], ['--ease', 'ease-out', 'easing', 'motion'], ['--ease', 'steps(4, end)', 'easing', 'motion'],
    ['--animate-spin', 'spin 1s linear infinite', 'other', 'motion'], ['--shadow', 'none', 'shadow', 'other'], ['--shadow-lg', '0 10px 15px -3px rgb(0 0 0 / 0.1), 0 4px 6px -4px rgb(0 0 0 / 0.1)', 'shadow', 'other'],
    ['--ring', 'inset 0 0 0 2px var(--primary)', 'shadow', 'other'], ['--pad', '0 1rem', 'other', 'other'], ['--opacity', '0.8', 'number', 'other'],
    ['--aspect', '16 / 9', 'other', 'other'], ['--label', '"New"', 'other', 'other'], ['--z-nav', '40', 'number', 'other'],
  ];
  for (const [name, value, kind, group] of kinds) {
    const is = kindOf(value, name).kind;
    assert.deepEqual([is, groupOf(name, is)], [kind, group], `${name}: ${value}`);
  }
  assert.deepEqual(kindOf('222.2 84% 4.9%'), { kind: 'color', parts: 'hsl' });
  assert.deepEqual(kindOf('15 23 42'), { kind: 'color', parts: 'rgb' });
  assert.deepEqual(kindOf('300 300 300'), { kind: 'other' });
  assert.deepEqual(kindOf('var(--brand)'), { kind: 'other', alias: '--brand' });
  assert.deepEqual(kindOf('var( --brand , #fff )'), { kind: 'other', alias: '--brand' });
  assert.deepEqual(kindOf('hsl(var(--brand))'), { kind: 'color', alias: '--brand' });
  assert.deepEqual(kindOf('hsl(var(--brand) / 0.5)'), { kind: 'color' });
  assert.deepEqual(kindOf('var(--a) var(--b)'), { kind: 'other' });
});

test('a pointer at another variable is the kind of thing it points at', () => {
  const list = read(':root { --brand: 24 95% 53%; --accent: var(--brand); --cta: var(--accent); --size: 2rem; --box: var(--size); --lost: var(--nowhere); }');
  assert.deepEqual(list.map((v) => [v.name, v.kind, v.alias, v.parts]), [
    ['--brand', 'color', undefined, 'hsl'], ['--accent', 'color', '--brand', 'hsl'], ['--cta', 'color', '--accent', 'hsl'],
    ['--size', 'length', undefined, undefined], ['--box', 'length', '--size', undefined], ['--lost', 'other', '--nowhere', undefined],
  ]);
});

test('a new value goes into the exact spot and every other byte stays', () => {
  const css = SHADCN.replace('--radius: 0.5rem;', '--radius:\t0.5rem   !important ; /* corners */');
  const list = read(css);
  const radius = named(list, '--radius');
  assert.equal(writeThemeValue(css, radius, ' 0.75rem '), css.replace('0.5rem', '0.75rem'));
  const primary = named(list, '--primary');
  const dark = named(list, '--background', 'dark');
  const both = writeThemeValues(css, [{ variable: primary, value: '160 84% 39%' }, { variable: dark, value: '160 30% 6%' }]);
  assert.equal(both, css.replace('221.2 83.2% 53.3%', '160 84% 39%').replace('--background: 222.2 84% 4.9%', '--background: 160 30% 6%'));
  assert.equal(writeThemeValues(css, []), css);
  assert.equal(writeThemeValue(css, radius, '0.5rem'), css, 'the same value changes nothing');
  const crlf = css.replaceAll('\n', '\r\n');
  assert.equal(writeThemeValue(crlf, named(read(crlf), '--primary'), '160 84% 39%'), crlf.replace('221.2 83.2% 53.3%', '160 84% 39%'));
});

test('a value is not written when the file changed underneath it', () => {
  const list = read(SHADCN);
  const primary = named(list, '--primary');
  for (const [what, now] of Object.entries({
    'another value there': SHADCN.replace('221.2 83.2% 53.3%', '200.0 83.2% 53.3%'),
    'a line added above': SHADCN.replace('--background: 0 0% 100%;', '--background: 0 0% 100%;\n    --card: 0 0% 98%;'),
    'the variable renamed': SHADCN.replace('--primary:', '--brandly:'),
    'the rule no longer for the whole page': SHADCN.replace(':root {', '.hero {'),
    'the file emptied': '',
  })) assert.throws(() => writeThemeValue(now, primary, '160 84% 39%'), /^Error: source changed$/, what);
  assert.throws(() => writeThemeValues(SHADCN, [{ variable: named(list, '--radius'), value: '1rem' }, { variable: { ...primary, file: 'src/other.css' }, value: '160 84% 39%' }]), /source changed/, 'a value from another file');
  assert.throws(() => writeThemeValues(SHADCN, [{ variable: primary, value: '1 1% 1%' }, { variable: primary, value: '2 2% 2%' }]), /overlapping edits/);
});

test('a value can never leave its own line, start a rule or bring in something from outside', () => {
  const list = read(':root { --c: #1a7f5a; --h: 24 95% 53%; --n: 15 23 42; --l: 1rem; --x: 1.5; --f: "Inter", sans-serif; --t: 200ms; --e: ease; --s: 0 1px 2px #000; --o: url(/img/paper.png); --a: var(--c); }');
  const of = (name: string) => named(list, name);
  const bad: [string, string][] = [
    ['--c', 'red; } body { display: none'], ['--c', 'red } * { color: red'], ['--c', 'red\n--evil: 1'], ['--c', 'red\r--evil: 1'], ['--c', 'red /* note */'], ['--c', 'red */'],
    ['--c', 'red</style><script>alert(1)</script>'], ['--c', '</STYLE>'], ['--c', 'red; @import url(//evil.example/x.css)'], ['--c', '@import "x"'],
    ['--c', 'url(//evil.example/x.png)'], ['--c', 'url(/img/a.png)'], ['--c', 'expression(alert(1))'], ['--c', 'javascript:alert(1)'], ['--c', 'rgb(0 0 0'], ['--c', 'rgb(0 0 0))'],
    ['--c', 'red !important'], ['--c', '\\72 ed'], ['--c', 'u\\72l(//evil.example)'], ['--c', ''], ['--c', '   '], ['--c', '12px'], ['--c', '"red"'], ['--c', 'red blue'],
    ['--c', '222 84% 5%'], ['--c', '#12345'], ['--c', 'notacolor'], ['--c', 'rgb(0 0 0) ' + 'x'.repeat(300)],
    ['--h', '#1a7f5a'], ['--h', 'hsl(24 95% 53%)'], ['--h', '15 23 42'], ['--h', 'hsl(var(--c))'], ['--n', '24 95% 53%'], ['--n', 'rgb(1 2 3)'],
    ['--l', 'red'], ['--l', '12'], ['--l', '12px 4px'], ['--l', '200ms'], ['--l', 'calc(1rem + url(/a))'], ['--l', 'attr(data-x)'],
    ['--x', '1.5rem'], ['--x', 'one'], ['--t', '200'], ['--t', '2px'], ['--e', 'bounce'], ['--e', '200ms'],
    ['--f', 'Inter; color: red'], ['--f', '"Inter'], ['--f', '"https://evil.example/f.woff2"'], ['--f', 'url(/fonts/a.woff2)'], ['--f', '12px'], ['--f', 'Inter {'],
    ['--s', 'red'], ['--s', '0 1px url(/a.png)'], ['--s', '1px'],
    ['--o', 'url(https://evil.example/x.png)'], ['--o', 'url("//evil.example/x.png")'], ['--o', "url('javascript:alert(1)')"], ['--o', 'url(data:image/png;base64,AAAA)'],
    ['--o', 'url(/\\evil.example)'], ['--o', 'URL( http://evil.example )'], ['--o', 'image-set("/a.png" 1x)'], ['--o', '-webkit-image-set(url(/a.png) 1x)'],
    ['--o', 'src("/a.png")'], ['--o', '"//evil.example/x.png"'], ['--o', 'x; y'], ['--o', 'env(safe-area-inset-top)'], ['--o', 'a { b'],
  ];
  const css = ':root { --c: #1a7f5a; --h: 24 95% 53%; --n: 15 23 42; --l: 1rem; --x: 1.5; --f: "Inter", sans-serif; --t: 200ms; --e: ease; --s: 0 1px 2px #000; --o: url(/img/paper.png); --a: var(--c); }';
  for (const [name, value] of bad) {
    const said = themeValueProblem(of(name), value);
    assert.equal(typeof said, 'string', `${name}: ${JSON.stringify(value)} is turned away`);
    assert.doesNotMatch(said!, /\u2014|token|declaration|syntax|CSS|parse/i, 'said in plain words');
    assert.throws(() => writeThemeValue(css, of(name), value), ThemeError, `${name}: ${JSON.stringify(value)} is not written`);
  }
  const good: [string, string][] = [
    ['--c', '#0f0'], ['--c', 'oklch(0.7 0.15 160)'], ['--c', 'rgb(16 35 28 / 0.7)'], ['--c', 'Tomato'], ['--c', 'color-mix(in oklab, var(--a) 40%, white)'], ['--c', 'var(--a)'],
    ['--c', 'hsl(var(--h))'], ['--h', '160 84% 39%'], ['--h', '160 84% 39% / 0.8'], ['--n', '16 35 28'],
    ['--l', '0.75rem'], ['--l', '0'], ['--l', 'clamp(1rem, 2vw, 2rem)'], ['--l', 'calc(var(--l) * 2)'], ['--x', '1.25'], ['--x', '.9'],
    ['--f', "'Fraunces', Georgia, serif"], ['--f', 'system-ui, sans-serif'], ['--f', 'var(--font-inter), sans-serif'],
    ['--t', '0.3s'], ['--t', '150ms'], ['--e', 'cubic-bezier(0.2, 0.8, 0.2, 1)'], ['--e', 'linear'],
    ['--s', '0 8px 24px rgb(0 0 0 / 0.12)'], ['--s', 'none'], ['--o', 'url(/img/linen.png)'], ['--o', 'url("./linen.png")'], ['--o', 'url(img/linen.png)'], ['--a', 'var(--h)'], ['--a', '#fff'],
  ];
  for (const [name, value] of good) {
    assert.equal(themeValueProblem(of(name), value), null, `${name}: ${value}`);
    const out = writeThemeValue(css, of(name), value);
    assert.equal(named(read(out), name).value, value);
    assert.equal(out.length - css.length, value.length - of(name).value.length);
  }
});

test('two versions of a file are told apart: only design values changed, or more than that', () => {
  const changed = SHADCN.replace('221.2 83.2% 53.3%', '160 84% 39%').replace('0.5rem', '0.75rem');
  assert.deepEqual(themeChanges('src/index.css', SHADCN, changed)!.map((e) => [e.variable.name, e.variable.value, e.value]), [['--primary', '221.2 83.2% 53.3%', '160 84% 39%'], ['--radius', '0.5rem', '0.75rem']]);
  assert.deepEqual(themeChanges('src/index.css', SHADCN, SHADCN), []);
  for (const [what, now] of Object.entries({
    'a rule added': changed + 'body { display: none }\n',
    'a value added': changed.replace('--radius:', '--card: 0 0% 98%;\n    --radius:'),
    'a value removed': changed.replace('    --radius: 0.75rem;\n', ''),
    'a value renamed': changed.replace('--radius:', '--rounded:'),
    'a rule made narrower': changed.replace(':root {', ':root.x {'),
    'another line changed': changed.replace('@apply bg-background', '@apply bg-primary'),
    'a space changed': changed.replace('--radius: ', '--radius:  '),
    'an import added': '@import url(//evil.example/x.css);\n' + changed,
    'the dark rule emptied': changed.replace(/\.dark \{[^}]*\}/, '.dark {}'),
  })) assert.equal(themeChanges('src/index.css', SHADCN, now), null, what);
  assert.throws(() => themeChanges('src/index.css', SHADCN, SHADCN.replace('0.5rem', 'red')), ThemeError);
  assert.equal(themeChanges('src/index.css', SHADCN, SHADCN.replace('0.5rem', '0.5rem; } body { display: none')), null);
  assert.equal(themeChanges('src/app.tsx', 'const a = 1', 'const a = 2'), null, 'a file with no design values cannot change only those');
});
