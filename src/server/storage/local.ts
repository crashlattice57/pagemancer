/**
 * Local backend: the site's files sit in a folder on this machine and Git keeps the history.
 * The folder as it is on disk is the truth, so a file somebody changed by hand shows up at once.
 */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs, readFileSync, realpathSync, type Stats } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { HttpError } from '../errors.ts';
import { patient } from '../patient.ts';
import { cleanName, cleanNote } from '../text.ts';
import { isTrailer, TRAILER, trailers, viaEditor } from '../trailers.ts';
import type { Author, Change, CommitInfo, CommitResult, FileEntry, NotSent, Storage } from '../types.ts';

export interface LocalOptions {
  /** Folder that holds the site (absolute). */
  dir: string;
  /** Remote to pull code changes from and push published edits to. Optional. */
  remote?: string;
  branch?: string;
  /** Push a developer's own unpushed work in this folder along with a publish. Left out, such a publish waits for them instead. */
  pushCodeUpdates?: boolean;
  /** Add the line `Published-with: Pagemancer <version>` to each publish and undo. The hosts turn it on unless the settings say otherwise. */
  publishedWith?: boolean;
  /**
   * The folder is a project that is built from source. When it has no history yet, the first commit then holds the whole
   * project and not only the kinds of file a finished website is made of, so the history can rebuild the site.
   */
  wholeProject?: boolean;
}

const SITE_FILE = /\.(html?|css|js|mjs|json|xml|txt|md|png|jpe?g|webp|gif|avif|svg|ico|pdf|mp3|mp4|webm|wav|ogg|woff2?|ttf|otf)$/i;
/** Notes for coding agents that `next dev` writes between these marks, on every start since Next.js 16.5. */
const NEXT_NOTES = /<!-- BEGIN:(nextjs-agent-[\w-]+) -->[\s\S]*?<!-- END:\1 -->/g;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', '.vercel', '.site-admin-data']);
/** Left out of the first commit of a whole project: what a build makes, and files that hold passwords or keys. */
const BUILT_DIRS = new Set([...SKIP_DIRS, 'build', 'out', '.nuxt', '.output', '.svelte-kit', '.astro', '.cache', '.turbo', '.netlify', '.wrangler']);
const PRIVATE_FILE = /^(?:\.env(?:\..*)?|\.npmrc|\.yarnrc\.yml|\.DS_Store|Thumbs\.db|.*\.(?:pem|key|p12|pfx))$/i;
/** The name on commits the admin makes for changes that came from outside it, and on its own pulls. */
const CODE: Author = { name: 'Code', email: 'code@localhost' };
const STAGED = "This site's files have changes a developer has staged but not finished. Nothing was undone. Ask your developer to commit or unstage them.";
/** A note inside the repository's own Git folder: the id of the newest publish or undo made here that has not reached the remote. */
const UNSENT = 'pagemancer-unsent';
/** A list beside that note: the ids of the commits the admin made itself that the remote does not have yet, one on a line. */
const OWN = 'pagemancer-own';
const NOT_PUT_BACK = "The site's files could not be put back after a failed publish. Ask your developer to check the site's folder before publishing again.";
const UNFINISHED = "This site's files are in the middle of a merge that a developer started. Nothing was published. Ask your developer to finish it.";
const TURNED_DOWN = 'A check your developer set up for this site turned the change down, so nothing was saved. Ask your developer to look at that check, then try again.';
/** Git's own words for "somebody else is already in the middle of something here". What it names was not started by the admin. */
const ALREADY = /rebase in progress|unfinished merge|not concluded your merge|is not possible because you have unmerged|index file is unmerged|(revert|cherry-pick) is already in progress/i;

/** A Git job that could not start because another one holds the repository. The files are as they were, so trying again is safe. */
function lockBusy(e: unknown): unknown {
  return /index\.lock/.test((e as Error)?.message || '') ? new HttpError(503, "The site's files are busy with another job. Wait a minute and publish again.") : e;
}

export function blobSha(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
}

/**
 * A file the admin writes keeps the owner and permissions of the file it replaces, and a new file takes its folder's owner.
 * Without this, a site that was copied onto a server by hand ends up with files only the admin's own user can change.
 */
async function likeBefore(file: string, prev: Stats | null): Promise<void> {
  const like = prev || (await fs.stat(dirname(file)).catch(() => null));
  if (!like) return;
  if (prev) await fs.chmod(file, prev.mode & 0o777).catch(() => undefined);
  if (process.getuid?.() === 0 && like.uid !== 0) await fs.chown(file, like.uid, like.gid).catch(() => undefined);
}

/** How the lines of a file end, or '' when it has no lines or they do not all end the same way. */
function lineEnd(bytes: Buffer): '\r\n' | '\n' | '' {
  const text = bytes.toString('latin1');
  const all = text.split('\n').length - 1;
  const crlf = text.split('\r\n').length - 1;
  return !all ? '' : crlf === all ? '\r\n' : crlf === 0 ? '\n' : '';
}

export function createLocalStorage(opts: LocalOptions): Storage {
  const dir = resolve(opts.dir);
  let queue: Promise<unknown> = Promise.resolve();
  let repoRoot = '';
  let lastSync = 0;
  let lastLook = 0;
  /** Where the note of an unsent change is kept, once Git has said where its folder is. */
  let unsentFile = '';
  /** What this process knows when the note could not be written (the commit that waits) or removed (null: sent). */
  let known: string | null | undefined;
  let trusted: string[] | undefined;

  /** One Git job at a time. */
  function locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  /** The first folder, from the site folder upwards, that holds a repository. */
  function findRepo(): string | null {
    for (let at = dir; ; at = dirname(at)) {
      if (existsSync(join(at, '.git'))) return at;
      if (dirname(at) === at) return null;
    }
  }

  /**
   * Settings every Git call gets. The admin often runs as a different user from the one who owns the site's files,
   * and Git refuses such a repository unless it is named as trusted. File names come back as written, accents included.
   */
  function settings(): string[] {
    if (!trusted) {
      const root = findRepo() || dir;
      const names = new Set([root]);
      try {
        names.add(realpathSync(root));
      } catch {
        /* not there yet */
      }
      for (const n of [...names]) names.add(n.split(sep).join('/'));
      trusted = [...names].flatMap((n) => ['-c', `safe.directory=${n}`]);
    }
    return [...trusted, '-c', 'core.quotePath=false'];
  }

  function run(args: string[], o: { cwd?: string; env?: Record<string, string>; input?: Buffer } = {}): Promise<{ ok: boolean; code: unknown; out: Buffer; err: string }> {
    return new Promise((res) => {
      const job = execFile(
        'git',
        [...settings(), ...args],
        {
          cwd: o.cwd || dir, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LANGUAGE: 'en', ...o.env },
          // A remote that never answers must not hold every later publish behind it.
          timeout: ['push', 'fetch', 'ls-remote'].includes(args[0]) ? 90_000 : 0,
        },
        (err, stdout, stderr) => res({ ok: !err, code: err ? err.code : 0, out: stdout, err: stderr.toString() || (err ? err.message : '') }),
      );
      if (o.input) {
        // A command that ends before it has read everything says so in its answer.
        job.stdin!.on('error', () => undefined);
        job.stdin!.end(o.input);
      }
    });
  }

  async function git(args: string[], o: { cwd?: string; allowFail?: boolean; env?: Record<string, string> } = {}): Promise<string> {
    const r = await run(args, o);
    if (!r.ok && !o.allowFail) throw new Error(`git ${args[0]} failed: ${r.err.trim().slice(0, 400)}`);
    return r.ok ? r.out.toString() : '';
  }

  async function ensureRepo(): Promise<string> {
    if (repoRoot) return repoRoot;
    await fs.mkdir(dir, { recursive: true });
    const found = await run(['rev-parse', '--show-toplevel']);
    let top = found.ok ? found.out.toString().trim() : '';
    if (!top) {
      // A repository that is there but will not open must not get a second one started inside it.
      if (findRepo()) {
        const why = found.err.trim().split('\n')[0].replace(/\/\/[^/@\s]+@/g, '//');
        throw new Error(`Git refused to open this site's folder: ${why}`);
      }
      await git(['init', '-q', '-b', opts.branch || 'main']);
      top = dir;
    }
    repoRoot = top;
    return top;
  }

  /** True while a merge, rebase, undo or pick is unfinished in this repository, whoever started it. */
  async function inProgress(): Promise<boolean> {
    const at = resolve(dir, (await git(['rev-parse', '--git-dir'])).trim());
    return ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD'].some((n) => existsSync(join(at, n)));
  }

  /**
   * The note that a publish or an undo made here has not reached the remote. It is a file, so it is still there after
   * a restart, and it holds the id of that commit. Only a push that failed writes it, and nothing is ever sent on its
   * own without it, nor anything newer than the commit it names.
   */
  async function unsentNote(): Promise<string> {
    if (!unsentFile) {
      await ensureRepo();
      unsentFile = join(resolve(dir, (await git(['rev-parse', '--git-dir'])).trim()), UNSENT);
    }
    return unsentFile;
  }

  /** The commit made here that has not reached the remote, or null when nothing waits. */
  function waiting(): string | null {
    if (known !== undefined) return known;
    // Before the first Git job, look where the note is in an ordinary checkout.
    const root = unsentFile ? '' : findRepo();
    const file = unsentFile || (root ? join(root, '.git', UNSENT) : '');
    try {
      return file ? readFileSync(file, 'utf8').trim() : null;
    } catch {
      return null;
    }
  }

  /** True while a commit made here has not reached the remote. */
  function unsent(): boolean {
    return waiting() !== null;
  }

  async function markUnsent(commit: string): Promise<void> {
    // The commit is already made, so a note that cannot be written must not turn the publish into a failure.
    try {
      await fs.writeFile(await unsentNote(), commit + '\n');
      known = undefined;
    } catch (e) {
      known = commit;
      console.error(`[site-admin] The note of a change that is not sent yet could not be written, so it is kept in memory until the admin stops: ${(e as Error).message}`);
    }
  }

  async function markSent(): Promise<void> {
    // The push went through, so a note that cannot be removed must not turn it into a failure.
    try {
      await fs.rm(await unsentNote(), { force: true });
      known = undefined;
    } catch (e) {
      if (known !== null) console.error(`[site-admin] The note of a change that is not sent yet could not be removed after it was sent: ${(e as Error).message}`);
      known = null;
    }
  }

  /** True when the first commit is part of the history of the second. */
  async function within(commit: string, of: string): Promise<boolean> {
    return /^[0-9a-f]{40,64}$/.test(commit) && (await run(['merge-base', '--is-ancestor', commit, of])).ok;
  }

  const WHO = '%an%n%ae%n%at%n%B';

  /**
   * The commits the admin made itself that the remote does not have yet, oldest first. Only these exact commits are ever
   * sent as its own. One that a developer has since changed has a new id, is not in the list, and so is theirs to send.
   */
  async function ownIds(): Promise<string[]> {
    const text = await fs.readFile(join(dirname(await unsentNote()), OWN), 'utf8').catch(() => '');
    return text.split('\n').filter((l) => /^[0-9a-f]{40,64}$/.test(l));
  }

  async function writeOwn(ids: string[]): Promise<void> {
    const file = join(dirname(await unsentNote()), OWN);
    if (ids.length) await fs.writeFile(file, ids.join('\n') + '\n');
    else await fs.rm(file, { force: true });
  }

  /**
   * What the commit about to be made will be: the commit it goes on top of, and Git's id for the files it will hold.
   * With `paths` only those are committed, so they are worked out in an index of their own and nothing a developer has
   * staged elsewhere is counted. '' when there is no remote, so no list to keep, or when it cannot be told.
   */
  async function planned(paths?: string[]): Promise<string> {
    if (!opts.remote) return '';
    let env: { GIT_INDEX_FILE: string } | undefined;
    try {
      if (paths) env = { GIT_INDEX_FILE: join(dirname(await unsentNote()), `pagemancer-index-${process.pid}`) };
      const parent = (await git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).trim();
      if (paths) {
        if (parent) await git(['read-tree', parent], { env });
        await git(['add', '-A', '--', ...paths], { env });
      }
      return `${parent}\n${(await git(['write-tree'], { env })).trim()}`;
    } catch {
      return '';
    } finally {
      if (env) await fs.rm(env.GIT_INDEX_FILE, { force: true }).catch(() => undefined);
    }
  }

  /**
   * Git for Windows writes files with Windows line endings when it puts them back, whatever they had before.
   * A file whose lines all ended one way gets that ending again, as long as Git sees the very same content in it.
   */
  async function sameEndings(before: { name: string; file: string; bytes: Buffer | null }[]): Promise<void> {
    const top = await ensureRepo();
    for (const b of before) {
      const had = b.bytes && lineEnd(b.bytes);
      const now = had ? await fs.readFile(b.file).catch(() => null) : null;
      const has = now && lineEnd(now);
      if (!had || !now || !has || had === has) continue;
      const bytes = Buffer.from(now.toString('latin1').replace(/\r?\n/g, had), 'latin1');
      const saved = (await git(['rev-parse', '--verify', '-q', `:${b.name}`], { cwd: top, allowFail: true })).trim();
      const same = await run(['hash-object', '--stdin', `--path=${b.name}`], { cwd: top, input: bytes });
      if (!saved || !same.ok || same.out.toString().trim() !== saved) continue;
      const tmp = `${b.file}.sa-tmp-${process.pid}`;
      try {
        await fs.writeFile(tmp, bytes);
        await patient(() => fs.rename(tmp, b.file));
        // Git goes by the size it noted and would call the file changed, so it is shown the file once more.
        await git(['add', '--', b.name], { cwd: top, allowFail: true });
      } catch {
        // The undo itself went through. Only the line endings on this disk stay the way Git wrote them.
        await fs.rm(tmp, { force: true }).catch(() => undefined);
      }
    }
  }

  /** The commit that was just made, when it is exactly the planned one. '' when a developer changed it or added to it in the moment since: then it is theirs. */
  async function madeAs(plan: string): Promise<string> {
    const [id, ...was] = (await git(['log', '-1', '--no-show-signature', '--format=%H%n%P%n%T'], { allowFail: true })).trim().split('\n');
    return plan && was.join('\n') === plan ? id : '';
  }

  /** Add the commit that was just made for a person. Without its line it counts as a developer's and waits for them. */
  async function noteOwn(id: string): Promise<void> {
    if (!id) return;
    try {
      await writeOwn([...(await ownIds()), id]);
    } catch (e) {
      console.error(`[site-admin] The list of changes made in the admin could not be written, so this one waits until a developer pushes it: ${(e as Error).message}`);
    }
  }

  /** Drop the commits the remote has by now. A line that stays behind does no harm: nothing the remote has is sent again. */
  async function trimOwn(has: string): Promise<void> {
    const ids = await ownIds();
    const left: string[] = [];
    for (const id of ids) if (!(await within(id, has))) left.push(id);
    if (left.length !== ids.length) await writeOwn(left).catch(() => undefined);
  }

  /**
   * What a commit changes, with who made it, when and why: the same for a commit and for its copy after a rebase, and
   * different once somebody has changed what is in it. '' when it cannot be told.
   */
  async function mark(id: string): Promise<string> {
    const who = (await git(['log', '-1', '--no-show-signature', `--format=${WHO}`, id], { allowFail: true })).trim();
    const diff = await run(['diff-tree', '-p', '--root', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', id]);
    if (!who || !diff.ok) return '';
    const change = (await run(['patch-id', '--stable'], { input: diff.out })).out.toString().split(' ')[0];
    if (!change) return '';
    // Git leaves spaces out of that number, and a missing last line break, so the lines themselves count as well.
    const lines = diff.out.toString('latin1').split('\n').filter((l) => /^[-+\\]/.test(l)).join('\n');
    return [change, blobSha(Buffer.from(lines, 'latin1')), who].join('\n');
  }

  /** The commits here that this commit of the remote does not have, by their mark. Two with the same mark cannot be told apart, so neither is given. */
  async function marked(tip: string): Promise<(mark: string) => string> {
    const ids = new Map<string, string>();
    for (const id of (await git(['rev-list', `${tip}..HEAD`], { allowFail: true })).split('\n').filter(Boolean)) {
      const m = await mark(id);
      ids.set(m, ids.has(m) ? '' : id);
    }
    return (m) => (m && ids.get(m)) || '';
  }

  /** The admin's own commits that a rebase onto this commit of the remote is about to give new ids, each with its mark. */
  async function ownAhead(tip: string): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    if (!tip) return out;
    for (const id of await ownIds()) if ((await within(id, 'HEAD')) && !(await within(id, tip))) out.set(id, await mark(id));
    return out;
  }

  /**
   * After the admin's own rebase, put the new ids of its commits in the list. Only the one commit that makes the same
   * change counts. One that cannot be told for certain is dropped from the list, so it waits for a developer.
   */
  async function follow(mine: Map<string, string>, tip: string): Promise<void> {
    if (!mine.size || (await inProgress())) return;
    const gone: string[] = [];
    for (const id of mine.keys()) if (!(await within(id, 'HEAD'))) gone.push(id);
    if (!gone.length) return;
    const now = await marked(tip);
    const ids = (await ownIds()).map((id) => (gone.includes(id) ? now(mine.get(id)!) : id)).filter(Boolean);
    try {
      await writeOwn(ids);
    } catch (e) {
      console.error(`[site-admin] The list of changes made in the admin could not be written, so they wait until a developer pushes them: ${(e as Error).message}`);
    }
  }

  /** The newest commit the admin made for a person. Commits a developer made after it are theirs to send. */
  async function newestOwn(): Promise<string> {
    const own = (await git(['log', '-1', '--no-show-signature', '--format=%H', `--grep=^${TRAILER} `], { allowFail: true })).trim();
    return own || (await git(['rev-parse', 'HEAD'])).trim();
  }

  /** True while some file still holds both sides of a clash. */
  async function unmerged(): Promise<boolean> {
    return (await git(['ls-files', '-u'], { cwd: await ensureRepo() })).trim() !== '';
  }

  /**
   * Versions before 0.8.1 left an undo marker behind when the same change was undone twice. With nothing staged and
   * no clash in any file there is no work behind that marker, so it is cleared before a publish or an undo.
   */
  async function clearLeftoverUndo(): Promise<void> {
    await ensureRepo();
    const at = resolve(dir, (await git(['rev-parse', '--git-dir'])).trim());
    if (!existsSync(join(at, 'REVERT_HEAD'))) return;
    if (['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some((n) => existsSync(join(at, n)))) return;
    if (await unmerged()) return;
    if (!(await run(['diff', '--cached', '--quiet'], { cwd: await ensureRepo() })).ok) return;
    await git(['revert', '--quit'], { allowFail: true });
  }

  /** Somebody is in the middle of joining two lines of work. That is theirs to finish: nothing here adds to it or cleans it up. */
  async function busy(): Promise<boolean> {
    await ensureRepo();
    return (await inProgress()) || (await unmerged());
  }

  /** Path of the site folder inside the repository ('' when they are the same). */
  async function prefix(): Promise<string> {
    const top = await ensureRepo();
    return relative(await fs.realpath(top), await fs.realpath(dir)).split(sep).join('/');
  }

  function abs(path: string): string {
    const p = resolve(dir, path);
    if (p !== dir && !p.startsWith(dir + sep)) throw new Error('path is outside the site folder');
    return p;
  }

  /** A link inside the site must not lead a read or a write somewhere else on this machine. */
  async function inside(path: string): Promise<string> {
    const p = abs(path);
    const top = await fs.realpath(dir);
    for (let at = p; at !== dir && at.startsWith(dir + sep); at = dirname(at)) {
      const real = await fs.realpath(at).catch(() => null);
      if (real === null) continue;
      if (real !== top && !real.startsWith(top + sep)) throw new Error('path is outside the site folder');
      break;
    }
    return p;
  }

  async function walk(base: string, out: FileEntry[]): Promise<void> {
    let names: import('node:fs').Dirent[];
    try {
      names = await fs.readdir(base, { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of names) {
      if (d.name.startsWith('.')) continue;
      const p = join(base, d.name);
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) await walk(p, out);
      } else if (d.isFile()) {
        const st = await fs.stat(p);
        out.push({ path: relative(dir, p).split(sep).join('/'), sha: `${st.size}-${Math.round(st.mtimeMs)}`, size: st.size });
      }
    }
  }

  const shaCache = new Map<string, { stamp: string; sha: string }>();

  async function currentSha(path: string): Promise<string | null> {
    try {
      const p = abs(path);
      const st = await fs.stat(p);
      if (!st.isFile()) return null;
      const stamp = `${st.size}-${st.mtimeMs}`;
      const hit = shaCache.get(path);
      if (hit && hit.stamp === stamp) return hit.sha;
      const sha = blobSha(await fs.readFile(p));
      shaCache.set(path, { stamp, sha });
      return sha;
    } catch {
      return null;
    }
  }

  async function hasCommits(): Promise<boolean> {
    return (await git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).trim() !== '';
  }

  /** Whether this is an AGENTS.md that Next.js made by itself, with nothing in it that a person wrote. */
  async function onlyNextNotes(file: string): Promise<boolean> {
    if (file.split('/').pop() !== 'AGENTS.md') return false;
    const text = await fs.readFile(join(dir, file), 'utf8').catch(() => '');
    return text.trim() !== '' && text.replace(NEXT_NOTES, '').trim() === '';
  }

  /** New files, but only the kinds a website is made of. Never dotfiles, anything Git ignores, or notes Next.js left there. */
  async function newFiles(about: string[] = []): Promise<string[]> {
    const found = (await git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))
      .split('\0')
      .filter((f) => f && (SITE_FILE.test(f) || about.includes(f)) && !f.split('/').some((part) => part.startsWith('.')));
    const notes = await Promise.all(found.map((f) => !about.includes(f) && onlyNextNotes(f)));
    return found.filter((_, i) => !notes[i]);
  }

  /** Every file of a project that has no history yet, but for what a build makes, what Git ignores and files that hold secrets. */
  async function projectFiles(): Promise<string[]> {
    return (await git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))
      .split('\0')
      .filter((f) => f && !f.split('/').some((part) => BUILT_DIRS.has(part)) && !PRIVATE_FILE.test(f.split('/').pop()!));
  }

  /** True while the repository holds changes nobody has committed. New files the admin never commits do not count. */
  async function uncommitted(): Promise<boolean> {
    return (await git(['status', '--porcelain', '--untracked-files=no'], { cwd: await ensureRepo() })).trim() !== '' || (await newFiles()).length > 0;
  }

  /** Make a commit. A check a developer put in the repository can turn it down, and that is told apart from Git failing. */
  async function record(args: string[], author: Author): Promise<void> {
    const r = await run(['commit', '-q', ...args], { env: identity(author) });
    if (r.ok) return;
    const why = r.err.trim().slice(0, 400);
    if (r.code === 1) {
      const hooks = resolve(dir, (await git(['rev-parse', '--git-path', 'hooks'])).trim());
      if (['pre-commit', 'prepare-commit-msg', 'commit-msg'].some((n) => existsSync(join(hooks, n)))) {
        console.error(`[site-admin] A commit hook in this site's repository turned a change down: ${why}`);
        throw new HttpError(409, TURNED_DOWN);
      }
    }
    throw new Error(`git commit failed: ${why}`);
  }

  /**
   * Commit anything that was changed on disk outside the admin, so history stays complete.
   * Files `about` to change are kept whatever their kind, or undoing their first edit would delete them.
   */
  async function snapshot(about: string[] = []): Promise<void> {
    await ensureRepo();
    if (await busy()) return;
    const dirty = (await git(['status', '--porcelain', '--', '.'])).trim();
    if (!dirty) return;
    // Tracked files that changed or went away. Newer Git versions fail here when nothing is tracked yet.
    if ((await git(['ls-files', '-z', '--', '.'])) !== '') await git(['add', '-u', '--', '.']);
    const usual = await newFiles(about);
    const fresh = opts.wholeProject && !(await hasCommits()) ? [...new Set([...(await projectFiles()), ...usual.filter((f) => about.includes(f))])] : usual;
    for (let i = 0; i < fresh.length; i += 200) await git(['add', '--', ...fresh.slice(i, i + 200)]);
    const staged = (await git(['diff', '--cached', '--name-only', '--', '.'])).trim();
    if (!staged) return;
    await record(['-m', (await hasCommits()) ? 'Code update (files changed outside the admin)' : 'Starting point', '--', '.'], CODE);
  }

  function identity(a: Author): Record<string, string> {
    const email = cleanName(a.email);
    const name = cleanName(a.name) || email;
    return { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  }

  async function branchName(): Promise<string> {
    return opts.branch || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  }

  /**
   * The commit the remote's branch is on, brought in so it can be compared with what is here. '' when the remote has no
   * such branch yet, null when it could not be reached. Nothing in the checkout changes, so there is never anything to clean up.
   * The id comes from the remote's own answer, not from FETCH_HEAD, which a developer's fetch can change at any moment.
   */
  async function remoteTip(branch: string): Promise<string | null> {
    const ref = `refs/heads/${branch}`;
    const r = await run(['ls-remote', opts.remote!, ref]);
    if (!r.ok) return null;
    const id = r.out.toString().split('\n').map((l) => l.split('\t')).find((l) => l[1] === ref)?.[0] ?? '';
    const here = async () => (await run(['cat-file', '-e', `${id}^{commit}`])).ok;
    if (!id || (await here())) return id;
    return (await run(['fetch', '-q', opts.remote!, ref])).ok && (await here()) ? id : null;
  }

  /** Move to a newer commit of the remote when nothing here has to be joined with it. Git refuses anything else and changes nothing. */
  async function forward(tip: string): Promise<boolean> {
    const r = await run(['merge', '-q', '--ff-only', tip], { env: identity(CODE) });
    shaCache.clear();
    return r.ok;
  }

  /**
   * Put the commits made here on top of what the remote has. This is the only rebase the admin starts,
   * and it never leaves one unfinished: when both sides changed the same lines, the checkout goes back to how it was.
   * A rebase, merge or undo that was already there is somebody else's, and is never ended from here.
   */
  async function bring(tip: string): Promise<'ok' | 'clash' | 'failed'> {
    const mine = await ownAhead(tip);
    try {
      return await pull(tip);
    } finally {
      await follow(mine, tip);
    }
  }

  async function pull(tip: string): Promise<'ok' | 'clash' | 'failed'> {
    if (!tip) return 'ok';
    // Looked at again right here: reaching the remote takes time, and a developer may have started something meanwhile.
    if (await inProgress()) return 'failed';
    if (!(await hasCommits())) return (await forward(tip)) ? 'ok' : 'failed';
    if (await within(tip, 'HEAD')) return 'ok';
    // Git writes this name in its log of where the checkout has been when a rebase starts. It is how our own is known.
    const mark = `pagemancer ${randomUUID()}`;
    // Replaying a commit needs a name, and a server often has none set up.
    const r = await run(['-c', 'core.logAllRefUpdates=true', 'rebase', '-q', '--autostash', tip], { env: { ...identity(CODE), GIT_REFLOG_ACTION: mark } });
    shaCache.clear();
    const STASH = '[site-admin] Git brought in the remote changes, but unsaved work in this repository clashes with them. It is kept in the stash (git stash list). Nothing was sent.';
    if (r.ok) {
      // Git can finish and still leave a clash behind: unsaved work it had set aside did not fit back in.
      if (!(await busy())) return 'ok';
      console.error(STASH);
      return 'clash';
    }
    if (await inProgress()) {
      const started = await git(['log', '-g', '-1', '--no-show-signature', '--grep-reflog=(start): ', '--format=%gs', 'HEAD'], { allowFail: true });
      // The last rebase to start here is not the one above, so it began in the moment after the look above. It is not ours.
      if (!started.startsWith(mark)) return 'failed';
      await run(['rebase', '--abort'], { env: identity(CODE) });
      if (await busy()) console.error('[site-admin] The site folder was left in the middle of a Git rebase.');
      return 'clash';
    }
    // No rebase is left, but files can still hold both sides of a clash.
    if (!(await unmerged())) return 'failed';
    console.error(STASH);
    return 'clash';
  }

  /**
   * True when every commit the remote would get along with this one is in the list of the ones the admin made for a person.
   * Anything else is a developer's: a "Code update" commit, which holds files that were changed outside the admin, and
   * also a commit of the admin's that a developer changed afterwards, whatever its note still says.
   */
  async function ownOnly(tip: string, commit: string): Promise<boolean> {
    if (opts.pushCodeUpdates) return true;
    const r = await run(['rev-list', tip ? `${tip}..${commit}` : commit]);
    if (!r.ok) return false;
    const own = new Set(await ownIds());
    return r.out.toString().split('\n').filter(Boolean).every((id) => own.has(id));
  }

  /** Send one exact commit, never whatever the checkout is on by now. Git's stderr may include credentials from the remote URL, so it is never passed on. */
  async function send(commit: string, branch: string): Promise<boolean> {
    return (await run(['push', '-q', opts.remote!, `${commit}:refs/heads/${branch}`])).ok;
  }

  /**
   * Send the newest change made here for a person, and give back its id, which is a new one when it had to be put on top of
   * what the remote has. What is checked and what is sent are the same commit, so work a developer adds meanwhile stays here.
   * `made` is the commit that was just made, '' when a developer changed it at once, and left out when nothing new was made.
   */
  async function push(made?: string): Promise<{ commit: string; notSent?: NotSent }> {
    let commit = made || (await newestOwn());
    if (!opts.remote) return { commit };
    const branch = await branchName();
    const wait = async (notSent: NotSent) => {
      await markUnsent(commit);
      return { commit, notSent };
    };
    // An older change that did go out must not stand in for one a developer has taken over.
    if (made === '') {
      commit = (await git(['rev-parse', 'HEAD'])).trim();
      if (!opts.pushCodeUpdates) return wait('developer');
    }
    const held = made === undefined ? waiting() : null;
    if (held && !(await within(held, 'HEAD'))) return { commit: held, notSent: 'developer' };
    // Twice round is the usual most: put on top of a remote that moved, then sent. The rest is for one that keeps moving.
    for (let round = 0; round < 4; round++) {
      const tip = await remoteTip(branch);
      if (tip === null) break;
      if (tip && (await within(commit, tip))) {
        await markSent();
        await trimOwn(tip);
        return { commit };
      }
      if (!(await ownOnly(tip, commit))) return wait('developer');
      if (!tip || (await within(tip, commit))) {
        if (!(await send(commit, branch))) continue;
        await markSent();
        await trimOwn(commit);
        return { commit };
      }
      if (await busy()) break;
      const was = await mark(commit);
      const brought = await bring(tip);
      if (brought === 'failed') break;
      const now = (await within(commit, 'HEAD')) ? commit : (await marked(tip))(was);
      commit = now || commit;
      if (brought === 'clash') return wait('conflict');
      if (!now) return wait('developer');
    }
    return wait('unreachable');
  }

  /** A path as the site folder knows it. A file elsewhere in the repository starts with "../". */
  const fromRoot = (path: string, pre: string) => (!pre ? path : path.startsWith(pre + '/') ? path.slice(pre.length + 1) : '../' + path);
  const statusOf = (letter: string) => (letter[0] === 'A' ? 'added' : letter[0] === 'D' ? 'removed' : 'modified') as CommitInfo['files'][number]['status'];

  const storage: Storage = {
    kind: 'local',

    head: () =>
      locked(async () => {
        await ensureRepo();
        return (await git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).trim();
      }),

    list: async () => {
      const out: FileEntry[] = [];
      await walk(dir, out);
      await Promise.all(
        out.map(async (f) => {
          f.sha = (await currentSha(f.path)) || f.sha;
        }),
      );
      return out.sort((a, b) => a.path.localeCompare(b.path));
    },

    read: async (path, ref) => {
      if (ref) {
        return locked(async () => {
          const pre = await prefix();
          const full = pre ? `${pre}/${path}` : path;
          const top = await ensureRepo();
          const shown = await run(['show', `${ref}:${full}`], { cwd: top });
          const bytes = shown.ok ? shown.out : null;
          return bytes ? { bytes: new Uint8Array(bytes), sha: blobSha(bytes) } : null;
        });
      }
      try {
        const bytes = await fs.readFile(await inside(path));
        return { bytes: new Uint8Array(bytes), sha: blobSha(bytes) };
      } catch {
        return null;
      }
    },

    commit: ({ message, author, changes }) =>
      locked(async (): Promise<CommitResult> => {
        await ensureRepo();
        await clearLeftoverUndo();
        if (await busy()) throw new HttpError(409, UNFINISHED);
        await snapshot(changes.map((c) => c.path)).catch((e) => {
          throw lockBusy(e);
        });
        const bytes = (c: Change) => (c.base64 !== undefined ? Buffer.from(c.base64, 'base64') : Buffer.from(c.content ?? '', 'utf8'));
        const conflicts: { path: string; sha: string | null }[] = [];
        const applied = new Set<Change>();
        for (const c of changes) {
          if (c.baseSha === undefined) continue;
          const cur = await currentSha(c.path);
          if (cur === c.baseSha) continue;
          // The same publish sent a second time: the file already holds what was asked for.
          if (c.delete ? cur === null : cur === blobSha(bytes(c))) applied.add(c);
          else conflicts.push({ path: c.path, sha: cur });
        }
        if (conflicts.length) return { conflicts };
        const touched: string[] = [];
        // Only files whose change was completed. A file whose replacement never got into place is never written to again.
        const before: { path: string; file: string; bytes: Buffer | null; prev: Stats | null }[] = [];
        let made = false;
        let own = '';
        let tmp = '';
        try {
          for (const c of changes) {
            if (applied.has(c)) continue;
            const p = await inside(c.path);
            const prev = await fs.stat(p).catch(() => null);
            const was = prev ? await fs.readFile(p) : null;
            if (c.delete) {
              await patient(() => fs.rm(p, { force: true }));
            } else {
              await fs.mkdir(dirname(p), { recursive: true });
              tmp = `${p}.sa-tmp-${process.pid}`;
              await fs.writeFile(tmp, bytes(c));
              await likeBefore(tmp, prev);
              await patient(() => fs.rename(tmp, p));
              tmp = '';
            }
            before.push({ path: c.path, file: p, bytes: was, prev });
            shaCache.delete(c.path);
            touched.push(c.path);
          }
          if (touched.length) {
            await git(['add', '-A', '--', ...touched]);
            const staged = (await git(['diff', '--cached', '--name-only', '--', ...touched])).trim();
            if (staged) {
              const plan = await planned(touched);
              await record(['-m', cleanNote(message) + trailers(author.email, opts.publishedWith), '--', ...touched], author);
              made = true;
              own = await madeAs(plan);
              await noteOwn(own);
            }
          }
        } catch (e) {
          // The change was not taken, so every file that was replaced goes back to how it was and a second try starts clean.
          if (tmp) await fs.rm(tmp, { force: true }).catch(() => undefined);
          const lost: string[] = [];
          for (const b of before.reverse()) {
            const back = `${b.file}.sa-tmp-${process.pid}`;
            try {
              if (b.bytes) {
                // Through a file beside it, so the page is whole at every moment.
                await fs.mkdir(dirname(b.file), { recursive: true });
                await fs.writeFile(back, b.bytes);
                await likeBefore(back, b.prev);
                await patient(() => fs.rename(back, b.file));
              } else await fs.rm(b.file, { force: true });
            } catch (err) {
              // Keep going: the other files still need putting back.
              lost.push(`${b.path} (${(err as Error).message})`);
              await fs.rm(back, { force: true }).catch(() => undefined);
            }
          }
          if (before.length) await git(['reset', '-q', '--', ...before.map((b) => b.path)], { allowFail: true });
          shaCache.clear();
          if (lost.length) {
            console.error(`[site-admin] A publish failed (${(e as Error).message}) and these files could not be put back: ${lost.join(', ')}`);
            throw new HttpError(500, NOT_PUT_BACK);
          }
          throw lockBusy(e);
        }
        // A commit that stayed behind earlier goes out with this one, also when this one had nothing new in it.
        return made || applied.size ? push(made ? own : undefined) : { commit: (await git(['rev-parse', 'HEAD'])).trim() };
      }),

    history: ({ path, limit, skip }) =>
      locked(async (): Promise<CommitInfo[]> => {
        await ensureRepo();
        if (!(await hasCommits())) return [];
        const pre = await prefix();
        // Git cannot store a NUL in a note or a name, so nothing anyone typed can pass for the end of a field or of a commit.
        const out = await git([
          'log', '-z', '--no-show-signature', `--max-count=${limit}`, `--skip=${skip || 0}`,
          '--name-status', '--no-renames', '--format=%H%x00%an%x00%ae%x00%aI%x00%B%x00', '--', path || '.',
        ]);
        const parts = out.split('\0');
        const commits: CommitInfo[] = [];
        for (let at = 0; at + 5 < parts.length; ) {
          const [id, author, email, date, body] = parts.slice(at, at + 5);
          // Git closes the commit's own part with one more NUL before its files.
          at += 6;
          const files: CommitInfo['files'] = [];
          for (; at + 1 < parts.length && /^\n?[A-Z]\d*$/.test(parts[at]); at += 2) {
            files.push({ path: fromRoot(parts[at + 1], pre), status: statusOf(parts[at].trim()) });
          }
          const lines = body.split('\n');
          commits.push({
            id, author, email, date, files,
            message: lines.filter((l) => !isTrailer(l)).join('\n').trim(),
            viaEditor: lines.some(viaEditor),
          });
        }
        return commits;
      }),

    filesOf: (id) =>
      locked(async (): Promise<CommitInfo['files']> => {
        await ensureRepo();
        if (!/^[0-9a-f]{7,64}$/.test(id)) return [];
        const full = (await git(['rev-parse', '--verify', '-q', `${id}^{commit}`], { allowFail: true })).trim();
        if (!(await within(full, 'HEAD'))) return [];
        const pre = await prefix();
        const parts = (await git(['diff-tree', '-r', '-z', '--root', '--no-commit-id', '--name-status', '--no-renames', full])).split('\0');
        const files: CommitInfo['files'] = [];
        for (let at = 0; at + 1 < parts.length; at += 2) files.push({ path: fromRoot(parts[at + 1], pre), status: statusOf(parts[at]) });
        return files;
      }),

    revert: (id, author) =>
      locked(async () => {
        await ensureRepo();
        await clearLeftoverUndo();
        if (await busy()) throw new HttpError(409, UNFINISHED);
        await snapshot().catch((e) => {
          throw lockBusy(e);
        });
        if (!/^[0-9a-f]{7,40}$/.test(id)) throw new Error('not a commit id');
        // Anything still staged is a developer's, from outside the site folder. An undo must not carry it along.
        if (!(await run(['diff', '--cached', '--quiet'], { cwd: await ensureRepo() })).ok) throw new HttpError(409, STAGED);
        const subject = (await git(['log', '-1', '--no-show-signature', '--format=%s', id])).trim();
        // Git writes the files it puts back as its own user, so note how each one looked first.
        const top = await ensureRepo();
        const names = (await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', id], { allowFail: true })).split('\0').filter(Boolean);
        const before = await Promise.all(names.map(async (n) => ({ name: n, file: join(top, n), prev: await fs.stat(join(top, n)).catch(() => null), bytes: await fs.readFile(join(top, n)).catch(() => null) })));
        const full = (await git(['rev-parse', '--verify', '-q', `${id}^{commit}`], { allowFail: true })).trim();
        const gitDir = resolve(dir, (await git(['rev-parse', '--git-dir'])).trim());
        /** True when the undo under way is the one started here: it names this commit and nothing else is going on. */
        const ours = async () => {
          if (['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD'].some((n) => existsSync(join(gitDir, n)))) return false;
          const at = await fs.readFile(join(gitDir, 'REVERT_HEAD'), 'utf8').catch(() => '');
          return full !== '' && at.trim() === full;
        };
        // Only what this undo started is put back. Work somebody left unsaved elsewhere in the repository stays.
        const putBack = async () => {
          if ((await ours()) && !(await run(['revert', '--abort'])).ok && (await busy())) await git(['reset', '-q', '--merge'], { allowFail: true });
          await sameEndings(before);
          shaCache.clear();
        };
        // Looked at again right here: a developer may have started something since the check above.
        if (await inProgress()) throw new HttpError(409, UNFINISHED);
        const done = await run(['revert', '--no-commit', id], { env: identity(author) });
        if (!done.ok) {
          // Something that began in the moment before the command is a developer's. It is left exactly as it is.
          if ((await inProgress()) && (ALREADY.test(done.err) || !(await ours()))) {
            shaCache.clear();
            throw new HttpError(409, UNFINISHED);
          }
          await putBack();
          const lock = lockBusy(new Error(done.err));
          if (lock instanceof HttpError) throw lock;
          return { conflict: true };
        }
        if (!(await git(['diff', '--cached', '--name-only'])).trim()) {
          // Nothing to put back: the change was undone before. Git still notes an undo as under way, so that note is dropped.
          await git(['revert', '--quit'], { allowFail: true });
          throw new HttpError(409, 'That change is already undone.');
        }
        const plan = await planned();
        try {
          await record(['-m', `Undo: ${cleanNote(subject)}` + trailers(author.email, opts.publishedWith)], author);
        } catch (e) {
          // Git did not take the undo, so the files it had already put back go to how they were and a second try starts clean.
          await putBack();
          for (const b of before) if (await fs.stat(b.file).catch(() => null)) await likeBefore(b.file, b.prev);
          throw lockBusy(e);
        }
        const own = await madeAs(plan);
        await noteOwn(own);
        await sameEndings(before);
        for (const b of before) if (await fs.stat(b.file).catch(() => null)) await likeBefore(b.file, b.prev);
        shaCache.clear();
        return push(own);
      }),

    refresh: () =>
      locked(async () => {
        if (!opts.remote || Date.now() - lastLook < 20_000) return;
        lastLook = Date.now();
        if ((await busy()) || (await uncommitted())) return;
        const tip = await remoteTip(await branchName());
        if (!tip) return;
        // A developer pushed the waiting change along with their own, so nothing waits any more.
        const commit = waiting();
        if (commit && (await within(commit, tip))) await markSent();
        await trimOwn(tip);
        if ((await hasCommits()) && (await within(tip, 'HEAD'))) return;
        // Looked at again right here: reaching the remote takes time.
        if ((await busy()) || (await uncommitted())) return;
        await forward(tip);
      }),

    snapshot: () => locked(() => snapshot()),

    sync: () =>
      locked(async () => {
        if (!opts.remote) return;
        await unsentNote();
        if (Date.now() - lastSync < 20_000) return;
        lastSync = Date.now();
        // A merge or rebase somebody left unfinished is theirs to finish.
        if (await busy()) return;
        // Without this, files changed here would be set aside and put back around the move below, and could come back clashing.
        await snapshot();
        const branch = await branchName();
        // Sending is only ever catching up on a publish or an undo whose own push failed. Without that note nothing is
        // sent from here, and never more than the commit it names, so work a developer has in this folder never goes
        // out because somebody opened the admin.
        const gone = async () => {
          console.error('[site-admin] The change that was waiting to be sent is no longer part of this branch, so nothing is sent on its own.');
          await markSent();
        };
        let commit = waiting();
        const was = commit ? await mark(commit) : '';
        const tip = await remoteTip(branch);
        const pulled = tip === null ? 'failed' : await bring(tip);
        if (commit === null) return;
        // While something is unfinished the branch is not in a state to read the waiting commit from. The note stays.
        if (pulled !== 'ok' && (await inProgress())) return;
        if (!(await within(commit, 'HEAD'))) {
          // The pull above put the commits made here on top of the remote's, which gave them new ids.
          const now = tip ? (await marked(tip))(was) : '';
          if (!now) {
            // A developer has changed it since, so the note stays until everything in this folder is on the remote.
            if (tip && (await within((await git(['rev-parse', 'HEAD'])).trim(), tip))) await gone();
            return;
          }
          commit = now;
          await markUnsent(commit);
        }
        // Sent only from a checkout that is settled. The note stays, under its new id when the pull changed it.
        if (tip === null || pulled === 'clash' || (await busy())) return;
        // Already there, as after a push that worked and a note that could not be removed.
        if (tip && (await within(commit, tip))) {
          await trimOwn(tip);
          return void (await markSent());
        }
        // A developer's unpushed work under it would go out too, so it waits for them.
        if (!(await ownOnly(tip, commit))) return;
        if (!(await send(commit, branch))) return;
        await markSent();
        await trimOwn(commit);
        return { caughtUp: true, commit };
      }),

    notSent: () => unsent(),
  };
  return storage;
}
