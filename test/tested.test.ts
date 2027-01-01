import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const script = (name: string) => import(new URL(`../scripts/${name}.mjs`, import.meta.url).href);
const { PROOF, SITES, tested, written } = await script('write-tested');
const { checkTable, claimed } = await script('check-systems');

const run = { html_url: 'https://github.example/runs/1', run_started_at: '2026-06-02T03:42:32Z' };
const jobs = ['local try (ubuntu-latest)', 'local try (macos-latest)', 'local try (windows-latest)', 'samples', 'package (24)', 'systems (macos-latest)', 'systems (windows-latest)']
  .map((name, i) => ({ name, conclusion: 'success', html_url: `${run.html_url}/job/${i + 1}` }));
type Job = (typeof jobs)[number];

const stamp = (lines: string[]) => lines.map(l => `2026-06-02T03:43:10.1234567Z ${l}`).join('\r\n');
const part = (name: string, undone = true) => ['', name, '  "npx pagemancer" opened the editor', `  ${PROOF.published}, the Site-Admin line`, ...(undone ? [`  ${PROOF.undone}`] : [])];
const LOGS: Record<string, string[]> = {
  ubuntu: ['> pagemancer@1.2.3 try:local', ...part('plain HTML, a new folder'), ...part('Astro'), ...part('Next.js'), '', 'The local try works on linux: 3 sites'],
  macos: ['> pagemancer@1.2.3 try:local', ...part('plain HTML, a new folder'), ...part('Astro', false), ...part('Next.js'), '', 'The local try works on darwin: 3 sites'],
  // The same words from another system prove nothing about Windows.
  windows: ['> pagemancer@1.2.3 try:local', ...part('plain HTML, a new folder'), '', 'The local try works on linux: 1 site'],
  samples: ['> pagemancer@1.2.3 build', 'Site      Astro', 'Setup wrote 1 file.', '\u001b[32m✓ built in 12ms\u001b[39m', 'Site      Vite and Vue', 'Setup wrote 1 file.', 'Site      SvelteKit', '✓ built in 12ms'],
  tests: ['> pagemancer@1.2.3 release:check', ...SITES.flatMap((s: { edited?: string }) => (s.edited ? [`✔ ${PROOF.edited}${s.edited} (1.5ms)`] : []))],
};
const logs = (job: Job) => stamp(LOGS[/^local try \((\w+)-/.exec(job.name)?.[1] ?? (job.name === 'samples' ? 'samples' : 'tests')]);
const STATUS = '<!-- tested -->\nold\n<!-- /tested -->\n\n- macOS: supported. The full check passed there for 1.2.2. More.\n- Windows: supported. The full check passed there for 1.2.2. More.\n';

test('the table of systems says what each log shows, and no more', () => {
  const table: string = tested('1.2.3', run, jobs, logs);
  const row = (name: string) => table.split('\n').find(l => l.startsWith(`| ${name} |`))!.split(' | ').slice(1).map(c => c.replace(/ \|$/, ''));
  const link = (words: string, job: number) => `[${words}](${run.html_url}/job/${job})`;
  assert.deepEqual(row('Plain HTML'), [link('Published and undone', 1), link('Published and undone', 2), link('Text edit only', 7)]);
  assert.deepEqual(row('Astro'), [link('Published and undone', 1), link('Text edit only', 6), link('Text edit only', 7)]);
  // Setup without a build, and a build without setup, are not "Added and built".
  assert.deepEqual(row('Vite with Vue'), [link('Text edit only', 5), link('Text edit only', 6), link('Text edit only', 7)]);
  assert.deepEqual(row('SvelteKit')[0], link('Text edit only', 5));
  assert.deepEqual(row('Eleventy'), ['Not run', 'Not run', 'Not run']);
  assert.match(table, /^Version 1\.2\.3, checked on June 1, 2026\.$/m);
  assert.doesNotMatch(table, /Added and built/);
});

test('no table comes from a failed job or from another version', () => {
  assert.throws(() => tested('1.2.4', run, jobs, logs), /does not say it ran 1\.2\.4/);
  assert.throws(() => tested('1.2.3', run, jobs.map(j => (j.name === 'local try (macos-latest)' ? { ...j, conclusion: 'failure' } : j)), logs), /ended with failure/);
});

test('writing the table brings the macOS and Windows lines along, and the check compares it with the run', () => {
  const status: string = written(STATUS, '1.2.3', tested('1.2.3', run, jobs, logs));
  assert.equal(claimed('macOS', status), '1.2.3');
  assert.equal(claimed('Windows', status), '1.2.3');
  assert.equal(written(status, '1.2.3', tested('1.2.3', run, jobs, logs)), status);
  checkTable('1.2.3', run, jobs, status);
  assert.throws(() => checkTable('1.2.4', run, jobs, status), /is for 1\.2\.3, not 1\.2\.4/);
  assert.throws(() => checkTable('1.2.3', run, jobs, status.replace('/job/2)', '/job/99)')), /not a passed job/);
  assert.throws(() => checkTable('1.2.3', run, jobs, ''), /no version/);
  assert.throws(() => written('', '1.2.3', ''), /lost the marks/);
});

test('the words the table looks for are the ones the checks print', () => {
  const tried = readFileSync('scripts/try-local.mjs', 'utf8');
  const edits = readFileSync('test/file-editor.test.ts', 'utf8');
  for (const words of [PROOF.published, PROOF.undone, 'The local try works on ']) assert.ok(tried.includes(words), words);
  assert.ok(edits.includes(PROOF.edited));
  for (const site of SITES) {
    if (site.tried) assert.match(tried, new RegExp(`^  '?${site.tried.replaceAll('.', '\\.')}'?: \\{`, 'm'));
    if (site.edited) assert.ok(edits.includes(`'${site.edited}'`), site.edited);
  }
});
