// Write the table in docs/status.md that says what ran on each system, from the Compatibility run of a release.
//
//   npm run systems:write                          for the commit this folder is on, after that run has passed
//   npm run systems:write -- v0.10.2               for a release that is out
//   npm run systems:write -- v0.10.2 --dry-run     prints the table and changes nothing
//
// It reads the log of every job it links to, and a cell says only what that log shows. Logs need the GitHub CLI, signed in.
// The version in the macOS and Windows lines is written along with it. `npm run systems:check` compares both with the run.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { claimed, passed, releaseRun, TABLE, wanted } from './check-systems.mjs';

const SYSTEMS = [
  { name: 'Linux', platform: 'linux', tried: 'local try (ubuntu-latest)', built: 'samples', tested: 'package (24)' },
  { name: 'macOS', platform: 'darwin', tried: 'local try (macos-latest)', tested: 'systems (macos-latest)' },
  { name: 'Windows', platform: 'win32', tried: 'local try (windows-latest)', tested: 'systems (windows-latest)' },
];

// `tried` is the name scripts/try-local.mjs prints, `built` the one setup prints, `edited` the file in test/file-editor.test.ts.
export const SITES = [
  { name: 'Plain HTML', tried: 'plain HTML, a new folder', edited: 'static-html/site/index.html' },
  { name: 'Next.js (App Router)', tried: 'Next.js', built: 'Next.js', edited: 'next-app/app/page.tsx' },
  { name: 'Astro', tried: 'Astro', built: 'Astro', edited: 'astro/src/pages/index.astro' },
  { name: 'SvelteKit', built: 'SvelteKit', edited: 'sveltekit/src/routes/+page.svelte' },
  { name: 'Vite with React', tried: 'Vite with React', built: 'Vite and React', edited: 'vite-react/src/Home.tsx' },
  { name: 'Vite with Vue', built: 'Vite and Vue', edited: 'vite-vue/src/Home.vue' },
  // No run has an Eleventy site in it.
  { name: 'Eleventy' },
];

export const PROOF = {
  published: 'one heading changed and published: one commit, one line',
  undone: 'Undo put the file back to the byte',
  edited: 'wording sheet round trip with exact bytes for ',
};

// The strongest result comes first. A cell gets the first one its log proves.
const RESULTS = [
  {
    job: 'tried', words: 'Published and undone',
    means: 'we ran `npx pagemancer` in the site’s folder, changed a heading in Chrome, published it as one commit with one changed line, and undid it.',
    proves(lines, name, { platform }) {
      if (!lines.some(l => l.startsWith(`The local try works on ${platform}:`))) return false;
      const part = after(lines, l => l === name, l => l === '');
      return [PROOF.published, PROOF.undone].every(text => part.some(l => l.trim().startsWith(text)));
    },
  },
  {
    job: 'built', words: 'Added and built',
    means: 'we added the editor to the site and built the site. Nothing was edited or published.',
    proves(lines, name) {
      const part = after(lines, l => /^Site {2,}/.test(l) && l.replace(/^Site +/, '') === name, l => /^Site {2,}/.test(l));
      return part.some(l => /^Setup wrote \d+ files?\.$/.test(l)) && part.some(l => /✓ built in |✓ Compiled successfully|\bComplete!/.test(l));
    },
  },
  {
    job: 'tested', words: 'Text edit only',
    means: 'a test changed the heading in the home page’s file the way the [free browser editor](#free-browser-editor) does, and the rest of the file stayed the same. The installed editor didn’t open the site, and nothing was published.',
    key: 'edited',
    proves: (lines, file) => lines.some(l => l.startsWith(`✔ ${PROOF.edited}${file} (`)),
  },
];
const NOT_RUN = { words: 'Not run', means: 'no check on this version opened such a site.' };

/** The lines after the one that starts a part, up to the one that ends it. */
function after(lines, starts, ends) {
  const from = lines.findIndex(starts);
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex(ends);
  return to < 0 ? rest : rest.slice(0, to);
}

/** A job's log without the times and colors. */
const clean = log => log.replace(/^﻿/, '').split(/\r?\n/).map(l => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '').replace(/\u001b\[[\d;]*m/g, '').trimEnd());

/** The table and the words under it. `logs` holds the text of each job by its name. */
export function tested(version, run, jobs, logs) {
  const read = new Map();
  const linesOf = name => {
    if (!read.has(name)) {
      passed(jobs, name, version, run);
      const lines = clean(logs(jobs.find(j => j.name === name)));
      if (!lines.some(l => l.startsWith(`> pagemancer@${version} `))) throw new Error(`the log of "${name}" does not say it ran ${version}: ${run.html_url}`);
      read.set(name, lines);
    }
    return read.get(name);
  };
  const used = new Set();
  const cell = (site, system) => {
    const result = RESULTS.find(r => site[r.key ?? r.job] && system[r.job] && r.proves(linesOf(system[r.job]), site[r.key ?? r.job], system));
    used.add(result ?? NOT_RUN);
    return result ? `[${result.words}](${jobs.find(j => j.name === system[result.job]).html_url})` : NOT_RUN.words;
  };
  const rows = SITES.map(site => `| ${[site.name, ...SYSTEMS.map(system => cell(site, system))].join(' | ')} |`);
  const date = new Date(run.run_started_at).toLocaleDateString('en-US', { dateStyle: 'long', timeZone: 'America/Denver' });
  return [
    `| The site is built with | ${SYSTEMS.map(s => s.name).join(' | ')} |`, `| ${Array(SYSTEMS.length + 1).fill('---').join(' | ')} |`, ...rows, '',
    `Version ${version}, checked on ${date}.`, '',
    ...[...RESULTS, NOT_RUN].filter(r => used.has(r)).map(r => `- **${r.words}:** ${r.means}`),
  ].join('\n');
}

/** docs/status.md with this table in it, and with this version in the lines of the systems it calls supported. */
export function written(status, version, table) {
  if (!TABLE.test(status)) throw new Error('docs/status.md has lost the marks around the table');
  let text = status.replace(TABLE, (_, open, _old, close) => open + table + close);
  for (const system of ['macOS', 'Windows']) {
    if (claimed(system, text)) text = text.replace(new RegExp(`^(- ${system}: supported\\. The full check passed there for )\\d+\\.\\d+\\.\\d+`, 'm'), `$1${version}`);
  }
  return text;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { version, ref } = wanted();
    const { run, jobs } = await releaseRun(version, ref);
    const table = tested(version, run, jobs, job => execFileSync('gh', ['api', `repos/crashlattice57/pagemancer/actions/jobs/${job.id}/logs`], { encoding: 'utf8', maxBuffer: 1 << 28 }));
    const file = new URL('../docs/status.md', import.meta.url);
    const before = readFileSync(file, 'utf8');
    const now = written(before, version, table);
    console.log(`From ${run.html_url}\n\n${table}\n`);
    if (process.argv.includes('--dry-run')) console.log(now === before ? 'docs/status.md already says this.' : 'docs/status.md would change. Nothing was written.');
    else {
      writeFileSync(file, now);
      console.log(now === before ? 'docs/status.md already said this.' : 'docs/status.md is written. Read it, then commit and push it.');
    }
  } catch (error) {
    console.error(`THE TABLE IS NOT WRITTEN: ${error.message}.`);
    process.exit(1);
  }
}
