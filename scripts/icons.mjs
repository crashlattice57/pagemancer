// Writes src/admin/icons.gen.ts from the Phosphor icon set (MIT, see src/admin/icons-LICENSE.txt).
// Run with `npm run icons` after changing the list below. The result is committed, so a normal build does not need this.
import { readFileSync, writeFileSync } from 'node:fs';

const dir = new URL('../node_modules/@phosphor-icons/core/assets/', import.meta.url);

// Things you can point at are drawn in two tones. Small controls are drawn heavier so they stay sharp at 14px.
const two = {
  home: 'house',
  pages: 'files',
  image: 'image',
  search: 'magnifying-glass',
  history: 'clock-counter-clockwise',
  people: 'users',
  chat: 'chat-circle-text',
  gear: 'gear-six',
  copy: 'copy',
  trash: 'trash',
  link: 'link',
  desktop: 'desktop',
  tablet: 'device-tablet',
  phone: 'device-mobile',
  upload: 'upload-simple',
  eye: 'eye',
  eyeoff: 'eye-slash',
  pencil: 'pencil-simple',
  list: 'list-bullets',
  sliders: 'sliders-horizontal',
  alert: 'warning',
  logout: 'sign-out',
  globe: 'globe',
  code: 'code',
  sparkle: 'sparkle',
  lock: 'lock',
  info: 'info',
  clock: 'clock',
  send: 'paper-plane-tilt',
};
const heavy = {
  back: 'caret-left',
  plus: 'plus',
  x: 'x',
  check: 'check',
  undo: 'arrow-u-up-left',
  redo: 'arrow-u-up-right',
  up: 'arrow-up',
  down: 'arrow-down',
  arrow: 'arrow-right',
  external: 'arrow-square-out',
  more: 'dots-three',
  bold: 'text-b',
  italic: 'text-italic',
  swap: 'swap',
  parent: 'arrow-bend-left-up',
};

function inner(weight, name) {
  const svg = readFileSync(new URL(`${weight}/${name}-${weight}.svg`, dir), 'utf8');
  return svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/ opacity="0\.2"/g, ' class="t"');
}

const out = {};
for (const [k, v] of Object.entries(two)) out[k] = inner('duotone', v);
for (const [k, v] of Object.entries(heavy)) out[k] = inner('bold', v);

const lines = Object.keys(out).sort().map((k) => `  ${k}: ${JSON.stringify(out[k])},`);
writeFileSync(
  new URL('../src/admin/icons.gen.ts', import.meta.url),
  `// Made by scripts/icons.mjs from the Phosphor icon set (MIT). Do not edit by hand.\nexport const ICONS: Record<string, string> = {\n${lines.join('\n')}\n};\n`,
);
console.log(`${lines.length} icons written`);
