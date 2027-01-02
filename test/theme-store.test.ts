/**
 * A design value kept as unpublished work, run without a browser: the draft differs from the
 * published file in that one value, and it is the change the site accepts from an owner.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { themeChanges, themeVariables } from '../src/engine/theme.ts';

// ---------------------------------------------------------------- a browser, as far as the admin needs one

const store = new Map<string, string>();
const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
define('window', globalThis);
(globalThis as unknown as { __SA__: unknown }).__SA__ = { base: '/pagemancer', api: '/pagemancer/api' };
define('location', { host: 'site.test', href: 'http://site.test/pagemancer/', origin: 'http://site.test', hash: '' });
define('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
define('indexedDB', {
  open: () => {
    const r: { error?: unknown; onerror?: () => void } = {};
    queueMicrotask(() => {
      r.error = new Error('no database here');
      r.onerror?.();
    });
    return r;
  },
});

const CSS = `/* Colors of the park pages */
:root {
  --brand: #1f6f43;   /* forest */
  --radius: 8px;
  --font-head: "Fraunces", serif;
}
.dark { --brand: #7bd3a0 }
h1 { color: var(--brand); border-radius: var(--radius) }
`;
const PAGE = `<!doctype html><html><head><style>:root { --ink: #222222; }</style></head><body><h1>Yellowstone was established in 1872.</h1></body></html>`;
const files: Record<string, { content: string; sha: string }> = { 'src/styles.css': { content: CSS, sha: 'sha-css' }, 'index.html': { content: PAGE, sha: 'sha-page' } };
const calls: string[] = [];
define('fetch', async (url: string) => {
  const path = decodeURIComponent(String(url).replace('/pagemancer/api/', ''));
  calls.push(path);
  const file = files[path.replace('file?path=', '')];
  if (path === 'theme') return Response.json({ head: 'abc', variables: Object.entries(files).flatMap(([p, f]) => themeVariables({ path: p, content: f.content })) });
  return file ? Response.json(file) : Response.json({ error: 'File not found.' }, { status: 404 });
});

const theme = await import('../src/admin/theme-store.ts');
const state = await import('../src/admin/store.ts');
const live = await import('../src/admin/live-store.ts');

const fresh = () => {
  state.setState({ drafts: {} });
  calls.length = 0;
};
const draft = (path = 'src/styles.css') => state.getState().drafts[path];

test('a new design value is kept as a draft that differs in that one value', async () => {
  fresh();
  const { head, variables } = await theme.loadTheme();
  assert.equal(head, 'abc');
  const brand = variables.find((v) => v.name === '--brand' && v.scope === 'base')!;
  const radius = variables.find((v) => v.name === '--radius')!;
  assert.equal(await theme.saveThemeValue(brand, ' rgb(20 90 50) '), null);
  assert.equal(draft().content, CSS.replace('#1f6f43', 'rgb(20 90 50)'));
  assert.deepEqual([draft().baseSha, draft().baseContent], ['sha-css', CSS]);
  // A second value in the same file, found again although the first one moved everything after it.
  assert.equal(await theme.saveThemeValue(radius, '12px'), null);
  assert.equal(draft().content, CSS.replace('#1f6f43', 'rgb(20 90 50)').replace('8px', '12px'));
  // The published file is read once. After that the draft is what is built on.
  assert.deepEqual(calls, ['theme', 'file?path=src/styles.css']);
  assert.equal(theme.unpublishedValue(brand), 'rgb(20 90 50)');
  assert.equal(theme.unpublishedValue(radius), '12px');
  assert.equal(theme.unpublishedValue(variables.find((v) => v.name === '--font-head')!), undefined);
  // It is exactly the change the site lets an owner publish: design values and nothing else.
  assert.deepEqual(themeChanges('src/styles.css', CSS, draft().content)!.map((e) => [e.variable.name, e.value]), [['--brand', 'rgb(20 90 50)'], ['--radius', '12px']]);
  // Changed again, then put back: the change is gone, and with the last one the draft is too.
  assert.equal(await theme.saveThemeValue(brand, '#000'), null);
  assert.equal(await theme.saveThemeValue(brand, '#1f6f43'), null);
  assert.equal(draft().content, CSS.replace('8px', '12px'));
  assert.equal(theme.unpublishedValue(brand), undefined);
  assert.equal(await theme.saveThemeValue(radius, '8px'), null);
  assert.equal(draft(), undefined);
});

test('a value that cannot be used, or a list that is out of date, is answered with a sentence and keeps nothing', async () => {
  fresh();
  const { variables } = await theme.loadTheme();
  const brand = variables.find((v) => v.name === '--brand' && v.scope === 'base')!;
  for (const bad of ['red; } body { display: none', 'url(https://other.test/a.png)', '12px']) {
    const said = await theme.saveThemeValue(brand, bad);
    assert.equal(typeof said, 'string', bad);
    assert.doesNotMatch(said!, /\u2014|source changed|undefined/);
  }
  assert.equal(draft(), undefined);
  // The stylesheet was changed on the site after the list was read.
  files['src/styles.css'] = { content: '/* new */\n' + CSS, sha: 'sha-2' };
  assert.equal(await theme.saveThemeValue(brand, 'teal'), theme.STYLES_MOVED);
  files['src/styles.css'] = { content: CSS, sha: 'sha-css' };
  assert.equal(await theme.saveThemeValue({ ...brand, file: 'src/gone.css' }, 'teal'), 'File not found.');
  assert.equal(draft(), undefined);
  assert.deepEqual(state.getState().drafts, {});
});

test('a value in the styles of a plain page is kept with the wording already changed on that page', async () => {
  fresh();
  const { variables } = await theme.loadTheme();
  const ink = variables.find((v) => v.name === '--ink')!;
  const reworded = PAGE.replace('established in 1872', 'established on March 1, 1872');
  state.putDraft({ path: 'index.html', baseSha: 'sha-page', baseContent: PAGE, content: reworded, updatedAt: 1 });
  assert.equal(await theme.saveThemeValue(ink, '#101010'), null);
  assert.equal(draft('index.html').content, reworded.replace('#222222', '#101010'));
  assert.deepEqual(calls, ['theme']);
  // Unpublished work that took the variable away is in the way, and is left as it is.
  state.putDraft({ path: 'index.html', baseSha: 'sha-page', baseContent: PAGE, content: PAGE.replace(/<style>.*<\/style>/, ''), updatedAt: 1 });
  assert.equal(await theme.saveThemeValue(ink, '#101010'), theme.STYLES_BUSY);
  assert.equal(theme.unpublishedValue(ink), undefined);
});

test('a stylesheet draft is not sent to be read back as wording', async () => {
  fresh();
  const { variables } = await theme.loadTheme();
  await theme.saveThemeValue(variables.find((v) => v.name === '--radius')!, '2px');
  calls.length = 0;
  assert.deepEqual(await live.syncDrafts(undefined, true), []);
  assert.deepEqual(calls, []);
  assert.equal(draft().content, CSS.replace('8px', '2px'));
  fresh();
});
