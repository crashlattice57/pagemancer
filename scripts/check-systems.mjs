// Prove that macOS passed the full check for a release, and that docs/status.md names that version.
// The same goes for Windows for as long as docs/status.md calls it supported, and the table there has to come from the same run.
//
//   npm run systems:check               checks the commit this folder is on. Needs nothing, but the commit has to be on GitHub.
//   npm run systems:check -- v0.10.2    checks a release that is out.
//
// `npm run systems:write` puts the version and the table there, see write-tested.mjs.
//
// `npm run pack:release`, `npm run npm:publish` and `npm run npm:check` ask the same, so a release can't finish without it.
// GitHub allows 60 questions an hour without a key. Set GH_TOKEN for more.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const REPO = 'https://api.github.com/repos/crashlattice57/pagemancer/';
const HOW = 'Run gh workflow run compatibility.yml -R crashlattice57/pagemancer --ref main, and wait for it';
const WRITE = 'Run npm run systems:write, then commit and push docs/status.md';
/** The part of docs/status.md that write-tested.mjs writes. */
export const TABLE = /(<!-- tested -->\n)([^]*?)(\n<!-- \/tested -->)/;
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

/** The run that was started by hand for this commit or tag, and its jobs. */
export async function releaseRun(version, ref) {
  const { workflow_runs: runs } = await github('actions/workflows/compatibility.yml/runs?event=workflow_dispatch&per_page=10');
  for (const run of runs) if (await covers(run.head_sha, ref)) return { run, jobs: (await github(`actions/runs/${run.id}/jobs`)).jobs };
  throw new Error(`the Compatibility workflow was not started by hand for ${version}. ${HOW}`);
}

/** Throws unless the job of that name has passed. */
export function passed(jobs, name, version, run) {
  const job = jobs.find(j => j.name === name);
  if (!job?.conclusion) throw new Error(`"${name}" for ${version} is still running: ${run.html_url}`);
  if (job.conclusion !== 'success') throw new Error(`"${name}" for ${version} ended with ${job.conclusion}: ${run.html_url}`);
}

/** Throws unless the table names this version and every link in it is a job of this run that passed. */
export function checkTable(version, run, jobs, status) {
  const table = TABLE.exec(status)?.[2] ?? '';
  const links = [...table.matchAll(/\]\((https:[^)]+)\)/g)].map(m => m[1]);
  const named = /^Version (\d+\.\d+\.\d+), checked on /m.exec(table)?.[1];
  if (named !== version || !links.length) throw new Error(`the table in docs/status.md is for ${named || 'no version'}, not ${version}. ${WRITE}`);
  const wrong = links.find(link => jobs.find(j => j.html_url === link)?.conclusion !== 'success');
  if (wrong) throw new Error(`the table in docs/status.md links to ${wrong}, which is not a passed job of ${run.html_url}. ${WRITE}`);
}

/** Throws with the reason and the next step when a system has not passed for this version at this commit or tag. */
export async function checkSystems(version, ref, status = read('docs/status.md')) {
  const { run, jobs } = await releaseRun(version, ref);
  for (const [system, machine] of [['macOS', 'macos-latest'], ['Windows', 'windows-latest']]) {
    const named = claimed(system, status);
    // macOS always has to pass. Windows does while people are told it works.
    if (system === 'Windows' && named === undefined) continue;
    for (const name of [`systems (${machine})`, `local try (${machine})`]) passed(jobs, name, version, run);
    if (named !== version) throw new Error(`${system} passed for ${version}, but docs/status.md names ${named || 'no version'} in its ${system} line. ${WRITE}`);
    console.log(`${system} passed the full check for ${version}, and docs/status.md says so. ${run.html_url}`);
  }
  checkTable(version, run, jobs, status);
  console.log(`The table in docs/status.md is from that run.`);
}

/** The release named on the command line, or else the version and the commit this folder is on. */
export function wanted() {
  const tag = process.argv.slice(2).find(a => /^v\d+\.\d+\.\d+$/.test(a));
  if (tag) return { version: tag.slice(1), ref: tag };
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: new URL('..', import.meta.url), encoding: 'utf8' }).trim();
  return { version: JSON.parse(read('package.json')).version, ref: head };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { version, ref } = wanted();
  await checkSystems(version, ref).catch(error => {
    console.error(`MACOS IS NOT CHECKED: ${error.message}.`);
    process.exit(1);
  });
}
