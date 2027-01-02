import { test } from 'node:test';
import assert from 'node:assert/strict';
import { changeName, colorDial, designChanges, dialName, fontFamilies, fontLabel, builtFont, movementChoices, rangeFor, rgbToOklch, oklchToRgb, tabOf, thingName, TABS } from '../src/admin/dials.ts';
import { themeValueProblem, themeVariables } from '../src/engine/theme.ts';

const names = 'variable|token|css|property|selector';

test('a design value gets a plain name from the name the site gave it', () => {
  const said: Record<string, string> = {
    '--brand': 'Brand',
    '--background': 'Background',
    '--bg': 'Background',
    '--signal-rgb': 'Signal',
    '--text': 'Text',
    '--foreground': 'Text',
    '--radius': 'Corners',
    '--heading-font': 'Heading font',
    '--font-display': 'Heading font',
    '--font-sans': 'Body font',
    '--space': 'Spacing',
    '--space-4': 'Spacing 4',
    '--motion-time': 'Motion time',
    '--primary-foreground': 'Text on primary',
    '--color-brand': 'Brand',
    '--brandColor': 'Brand',
    '--btn-radius': 'Button corners',
    '--radius-lg': 'Large corners',
    '--duration-fast': 'Fast time',
    '--font-size-lg': 'Large text size',
    '--card_bg': 'Card background',
    '--text-2xl': '2x large text',
  };
  for (const [name, plain] of Object.entries(said)) assert.equal(dialName(name), plain, name);
  for (const name of Object.keys(said)) assert.doesNotMatch(dialName(name), new RegExp(names, 'i'));
});

test('a change is listed by its name and what it is', () => {
  assert.equal(changeName({ name: '--brand', kind: 'color' }), 'Brand color');
  assert.equal(changeName({ name: '--background', kind: 'color' }), 'Background color');
  assert.equal(changeName({ name: '--heading-font', kind: 'font' }), 'Heading font');
  assert.equal(changeName({ name: '--display', kind: 'font' }), 'Display font');
  assert.equal(changeName({ name: '--radius', kind: 'length' }), 'Corners');
});

test('every value lands on one of the five tabs, and shadows and unknown kinds on none', () => {
  assert.deepEqual(TABS.map((t) => t.label), ['Colors', 'Type', 'Space', 'Buttons', 'Motion']);
  const css = ':root{--brand:#153d35;--heading-font:Georgia, serif;--radius:1rem;--space:1rem;--motion-time:300ms;--ease:ease-out;--shadow:0 2px 8px rgb(0 0 0 / .2);--logo:url(/a.svg);--page-width:1100px;--columns:3}';
  const tabs = Object.fromEntries(themeVariables({ path: 'a.css', content: css }).map((v) => [v.name, tabOf(v)]));
  assert.deepEqual(tabs, {
    '--brand': 'colors', '--heading-font': 'type', '--radius': 'buttons', '--space': 'space', '--motion-time': 'motion',
    '--ease': 'motion', '--shadow': null, '--logo': null, '--page-width': 'space', '--columns': null,
  });
});

test('what was tapped is named the way a person would name it', () => {
  assert.equal(thingName('A', 'button'), 'Button');
  assert.equal(thingName('BUTTON'), 'Button');
  assert.equal(thingName('A'), 'Link');
  assert.equal(thingName('H2'), 'Heading');
  assert.equal(thingName('IMG'), 'Picture');
  assert.equal(thingName('INPUT', '', '', 'search'), 'Form field');
  assert.equal(thingName('INPUT', '', '', 'submit'), 'Button');
  assert.equal(thingName('NAV'), 'Menu');
  assert.equal(thingName('P'), 'Text');
  assert.equal(thingName('ARTICLE'), 'Card');
  assert.equal(thingName('DIV', 'price-card'), 'Card');
  assert.equal(thingName('DIV'), 'Section');
});

const range = (name: string, value: string, kind: 'length' | 'number' | 'time') => rangeFor({ name, value, kind })!;

test('a size keeps its unit, and its slider reaches a sensible way around the published value', () => {
  const r = range('--radius', '1rem', 'length');
  assert.deepEqual([r.min, r.max, r.step, r.value], [0, 2.5, 0.05, 1]);
  assert.equal(r.write(1.25), '1.25rem');
  assert.equal(r.write(0), '0rem');
  assert.equal(r.write(99), '2.5rem');
  assert.equal(r.read('1.25rem'), 1.25);
  const px = range('--gap', '12px', 'length');
  assert.deepEqual([px.min, px.max, px.step], [0, 30, 1]);
  assert.equal(px.write(13.4), '13px');
  // Written without its zero, it stays without.
  assert.equal(range('--pad', '.7rem', 'length').write(0.85), '.85rem');
  // Nothing has no unit until it becomes something.
  const none = range('--gap', '0', 'length');
  assert.equal(none.write(0), '0');
  assert.equal(none.write(4), '4px');
  // The size of text never goes to nothing.
  const text = range('--text-lg', '1.125rem', 'length');
  assert.ok(text.min > 0.5 && text.max === 2.25);
  // Below nothing, as the room between letters often is.
  const tight = range('--tracking', '-0.04em', 'length');
  assert.ok(tight.min < -0.04 && tight.max > 0);
  assert.equal(tight.write(-0.02), '-0.02em');
});

test('a corner that is as round as it goes keeps its own value at the top of the slider', () => {
  const r = range('--radius-full', '9999px', 'length');
  assert.equal(r.max, 48);
  assert.equal(r.read('9999px'), 48);
  assert.equal(r.write(48), '9999px');
  assert.equal(r.write(20), '20px');
});

test('times and plain numbers get sliders too, and what is not one plain number gets none', () => {
  const t = range('--motion-time', '300ms', 'time');
  assert.deepEqual([t.min, t.max, t.step], [0, 900, 10]);
  assert.equal(t.write(450), '450ms');
  const s = range('--fade', '.3s', 'time');
  assert.equal(s.write(0.45), '.45s');
  const w = range('--font-weight-bold', '700', 'number');
  assert.deepEqual([w.min, w.max, w.step], [100, 900, 100]);
  assert.equal(w.write(600), '600');
  const lh = range('--leading', '1.6', 'number');
  assert.deepEqual([lh.min, lh.max, lh.step], [0.8, 2.6, 0.05]);
  assert.equal(rangeFor({ name: '--space', value: 'clamp(1rem, 2vw, 2rem)', kind: 'length' }), null);
  assert.equal(rangeFor({ name: '--pad', value: '1rem 2rem', kind: 'length' }), null);
  assert.equal(rangeFor({ name: '--z-index', value: '10', kind: 'number' }), null);
  assert.equal(rangeFor({ name: '--brand', value: '#fff', kind: 'color' as 'length' }), null);
});

test('every value a slider writes is one the site accepts', () => {
  for (const [name, value, kind] of [['--radius', '1rem', 'length'], ['--gap', '12px', 'length'], ['--t', '300ms', 'time'], ['--lh', '1.6', 'number'], ['--w', '50%', 'length'], ['--x', '-0.04em', 'length']] as const) {
    const r = range(name, value, kind);
    for (let at = r.min; at <= r.max + 1e-9; at += r.step) assert.equal(themeValueProblem({ name, kind }, r.write(at)), null, `${name} ${r.write(at)}`);
  }
});

const close = (a: number[], b: number[], by: number) => a.every((x, i) => Math.abs(x - b[i]) <= by);

test('a hex color stays hex, in the letters it was written in', () => {
  const d = colorDial('#153D35')!;
  assert.equal(d.write(d.at), '#153D35');
  const lower = colorDial('#924024')!;
  assert.equal(lower.write(lower.at), '#924024');
  // Turning only the color keeps it as light and as strong as it was.
  const turned = lower.write([200, lower.at[1], lower.at[2]]);
  assert.match(turned, /^#[0-9a-f]{6}$/);
  assert.notEqual(turned, '#924024');
  // Three letters become six, and a see-through part stays.
  assert.equal(colorDial('#fa0')!.write(colorDial('#fa0')!.at), '#ffaa00');
  const clear = colorDial('#15403580')!;
  assert.match(clear.write([0, 100, 50]), /^#ff000080$/);
});

test('rgb and hsl keep their brackets, their commas and their see-through part', () => {
  const rgb = colorDial('rgb(21, 61, 53)')!;
  assert.equal(rgb.write(rgb.at), 'rgb(21, 61, 53)');
  const spaced = colorDial('rgb(21 61 53 / 0.5)')!;
  assert.equal(spaced.write(spaced.at), 'rgb(21 61 53 / 0.5)');
  const hsl = colorDial('hsl(168, 49%, 16%)')!;
  assert.equal(hsl.write([10, 80, 40]), 'hsl(10, 80%, 40%)');
  const modern = colorDial('hsla(168deg 49% 16% / 80%)')!;
  assert.equal(modern.write([10.25, 80, 40]), 'hsla(10.3deg 80% 40% / 80%)');
});

test('three bare numbers stay three bare numbers', () => {
  const shad = colorDial('222.2 84% 4.9%', 'hsl')!;
  assert.deepEqual(shad.at, [222.2, 84, 4.9]);
  assert.equal(shad.write(shad.at), '222.2 84% 4.9%');
  assert.equal(shad.write([222.2, 84, 12.5]), '222.2 84% 12.5%');
  assert.equal(themeValueProblem({ name: '--background', kind: 'color', parts: 'hsl' }, shad.write([10, 20, 30])), null);
  const bare = colorDial('26, 127, 90', 'rgb')!;
  assert.equal(bare.write(bare.at), '26, 127, 90');
  assert.equal(themeValueProblem({ name: '--brand', kind: 'color', parts: 'rgb' }, bare.write([0, 100, 50])), null);
  // A color with brackets is not three bare numbers.
  assert.equal(colorDial('hsl(1 2% 3%)', 'hsl'), null);
});

test('oklch stays oklch, and its sliders move its own three numbers', () => {
  const d = colorDial('oklch(0.62 0.19 259.8)')!;
  assert.ok(close(d.at, [259.8, 0.19, 62], 1e-9));
  assert.equal(d.write(d.at), 'oklch(0.62 0.19 259.8)');
  assert.equal(d.write([259.8, 0.19, 70]), 'oklch(0.7 0.19 259.8)');
  const pct = colorDial('oklch(62% 0.19 259.8deg / 0.4)')!;
  assert.equal(pct.write([100, 0.1, 50]), 'oklch(50% 0.1 100deg / 0.4)');
  assert.match(d.show(d.at), /^oklch\(62% 0\.19 259\.8\)$/);
});

test('a color typed in another form is taken into the form the site uses', () => {
  const hex = colorDial('#153d35')!;
  const fromHsl = hex.take('hsl(0 100% 50%)')!;
  assert.equal(hex.write(fromHsl), '#ff0000');
  const ok = colorDial('oklch(0.5 0.1 100)')!;
  const red = ok.take('#ff0000')!;
  // Red is known in oklch as about 62.8% light, 0.258 strong, at 29.2 degrees.
  assert.ok(close(red, [29.23, 0.2577, 62.8], 0.05), String(red));
  assert.match(ok.write(red), /^oklch\(0\.628 0\.258 29\.2\)$/);
  assert.equal(hex.take('not a color'), null);
  assert.equal(hex.take('tomato'), null);
  // With a way to look color words up, a word works too.
  const worded = colorDial('tomato', undefined, (w) => (w === 'tomato' ? '#ff6347' : null))!;
  assert.equal(worded.write(worded.at), '#ff6347');
  assert.equal(colorDial('#fff', undefined, () => null)!.take('tomato'), null);
});

test('going to oklch and back lands on the same color', () => {
  for (const rgb of [[1, 0, 0], [0, 0.5, 0.25], [0.08, 0.24, 0.21], [1, 1, 1], [0, 0, 0]] as [number, number, number][]) {
    assert.ok(close(oklchToRgb(rgbToOklch(rgb)), rgb, 0.002), String(rgb));
  }
});

test('colors there are no sliders for get none', () => {
  for (const value of ['var(--brand)', 'hsl(var(--brand))', 'color-mix(in srgb, red 40%, blue)', 'lab(50% 40 59.5)', 'transparent', 'currentColor', 'hsl(0.5turn 50% 50%)', 'rgb(none 0 0)']) {
    assert.equal(colorDial(value), null, value);
  }
});

test('every color the sliders write is one the site accepts', () => {
  for (const [value, parts] of [['#153d35'], ['rgb(21 61 53)'], ['hsl(168 49% 16%)'], ['oklch(0.62 0.19 259.8)'], ['222.2 84% 4.9%', 'hsl'], ['26 127 90', 'rgb']] as [string, ('hsl' | 'rgb')?][]) {
    const d = colorDial(value, parts)!;
    for (const at of [[0, 0, 0], d.max, d.at, [d.max[0] / 3, d.max[1] / 2, d.max[2] / 2]] as [number, number, number][]) {
      assert.equal(themeValueProblem({ name: '--c', kind: 'color', parts }, d.write(at)), null, `${value} ${d.write(at)}`);
    }
  }
});

test('fonts are called by the name a person knows', () => {
  assert.deepEqual(fontFamilies('"Source Serif 4", Georgia, serif'), ['Source Serif 4', 'Georgia', 'serif']);
  assert.equal(fontLabel('Georgia, serif'), 'Georgia');
  assert.equal(fontLabel('system-ui, sans-serif'), 'System');
  assert.equal(fontLabel('var(--font-inter), "Helvetica Neue", sans-serif'), 'Helvetica Neue');
  assert.equal(fontLabel("'__Playfair_Display_a1b2c3', serif"), 'Playfair Display');
  assert.equal(builtFont("'__Inter_5c2d1e', '__Inter_Fallback_5c2d1e'"), true);
  assert.equal(builtFont('Inter, sans-serif'), false);
});

test('a kind of movement is chosen by what it looks like, and the site\'s own stays a choice', () => {
  assert.equal(movementChoices('ease-out').length, 5);
  const own = movementChoices('cubic-bezier(0.2, 0.7, 0.2, 1)');
  assert.deepEqual(own[0], { label: 'As published', value: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
  for (const c of own) {
    assert.equal(themeValueProblem({ name: '--ease', kind: 'easing' }, c.value), null);
    assert.doesNotMatch(c.label, /ease|bezier|linear/i);
  }
});

test('a change to a stylesheet is read back as named design values, with a dot for each color', () => {
  const before = ':root {\n  --brand: #153d35;\n  --radius: 1rem;\n  --card: 210 40% 98%;\n}\n@media (prefers-color-scheme: dark) {\n  :root { --brand: #7fd1b9; }\n}\nh1 { color: var(--brand) }\n';
  const after = before.replace('#153d35', '#151e3d').replace('1rem', '0.8rem').replace('210 40% 98%', '210 40% 90%').replace('#7fd1b9', '#9fe0cc');
  const changes = designChanges('src/style.css', before, after)!;
  assert.deepEqual(changes.map((c) => `${c.name}: ${c.was} to ${c.now}`), ['Brand color: #153d35 to #151e3d', 'Corners: 1rem to 0.8rem', 'Card color: 210 40% 98% to 210 40% 90%', 'Brand color, dark: #7fd1b9 to #9fe0cc']);
  // Each color comes with something a browser can draw, also when the site writes three bare numbers.
  assert.deepEqual(changes.map((c) => [c.wasColor, c.nowColor]), [['hsl(168 48.78% 16.08%)', 'hsl(226.5 48.78% 16.08%)'], [undefined, undefined], ['hsl(210 40% 98%)', 'hsl(210 40% 90%)'], ['hsl(162.44 47.13% 65.88%)', 'hsl(161.54 51.18% 75.1%)']]);
  assert.equal(before.slice(changes[1].start, changes[1].start + 4), '1rem');
  for (const c of changes) assert.doesNotMatch(c.name, new RegExp(names, 'i'));
  // Anything else changed too, or nothing at all: not a design change.
  assert.equal(designChanges('src/style.css', before, after.replace('h1 {', 'h2 {')), null);
  assert.equal(designChanges('src/style.css', before, before), null);
  assert.equal(designChanges('src/style.css', before, before.replace('#153d35', 'red; } body { display: none')), null);
});
