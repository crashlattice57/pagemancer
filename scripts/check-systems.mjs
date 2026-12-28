// Prove that macOS passed the full check for a release, and that docs/status.md names that version.
// The same goes for Windows for as long as docs/status.md calls it supported.
//
//   npm run systems:check   checks the commit this folder is on. Needs nothing, but the commit has to be on GitHub.
//
// `npm run pack:release`, `npm run npm:publish` and `npm run npm:check` ask the same, so a release can't finish without it.
// GitHub allows 60 questions an hour without a key. Set GH_TOKEN for more.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'https://api.github.com/repos/crashlattice57/pagemancer/';
const HOW = 'Run gh workflow run compatibility.yml -R crashlattice57/pagemancer --ref main, and wait for it';
// The version goes into docs/status.md after macOS passed, so the release may be ahead of the run by words like these.
const WORDS_ONLY = /^(docs\/[^/]+\.md|[A-Z_]+\.md|website\/.+)$/;

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');

async function github(path) {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const res = await fetch(REPO + path, { signal: AbortSignal.timeout(60_000), headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${path}`);
  return res.json();
}

async function covers(commit, ref) {
  const { status, files } = await github(`compare/${commit}...${ref}`);
  return status === 'identical' || (status === 'ahead' && files.every(f => WORDS_ONLY.test(f.filename)));
}

/** What docs/status.md says about a system: the version named there, '' when it names none, undefined when the system is not called supported. */
export function claimed(system, status) {
  const line = status.split(/\r?\n/).find(l => l.startsWith(`- ${system}: supported.`));
  return line && (/^[^:]+: supported\. The full check passed there for (\d+\.\d+\.\d+)\./.exec(line)?.[1] || '');
}

/** Throws with the reason and the next step when a system has not passed for this version at this commit or tag. */
export async function checkSystems(version, ref, status = read('docs/status.md')) {
  const { workflow_runs: runs } = await github('actions/workflows/compatibility.yml/runs?event=workflow_dispatch&per_page=10');
  let run;
  for (const candidate of runs) if (await covers(candidate.head_sha, ref)) { run = candidate; break; }
  if (!run) throw new Error(`the Compatibility workflow was not started by hand for ${version}. ${HOW}`);
  const { jobs } = await github(`actions/runs/${run.id}/jobs`);
  for (const [system, machine] of [['macOS', 'macos-latest'], ['Windows', 'windows-latest']]) {
    const named = claimed(system, status);
    // macOS always has to pass. Windows does while people are told it works.
    if (system === 'Windows' && named === undefined) continue;
    for (const name of [`systems (${machine})`, `local try (${machine})`]) {
      const job = jobs.find(j => j.name === name);
      if (!job?.conclusion) throw new Error(`"${name}" for ${version} is still running: ${run.html_url}`);
      if (job.conclusion !== 'success') throw new Error(`"${name}" for ${version} ended with ${job.conclusion}: ${run.html_url}`);
    }
    if (named !== version) throw new Error(`${system} passed for ${version}, but docs/status.md names ${named || 'no version'}. Put ${version} in its ${system} line`);
    console.log(`${system} passed the full check for ${version}, and docs/status.md says so. ${run.html_url}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim();
  await checkSystems(JSON.parse(read('package.json')).version, head).catch(error => {
    console.error(`MACOS IS NOT CHECKED: ${error.message}.`);
    process.exit(1);
  });
}
