/**
 * Local backend: the site's files sit in a folder on this machine and Git keeps the history.
 * The folder as it is on disk is the truth, so a file somebody changed by hand shows up at once.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, promises as fs, readFileSync, realpathSync, type Stats } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { HttpError } from '../errors.ts';
import type { Author, Change, CommitInfo, CommitResult, FileEntry, NotSent, Storage } from '../types.ts';

export interface LocalOptions {
  /** Folder that holds the site (absolute). */
  dir: string;
  /** Remote to pull code changes from and push published edits to. Optional. */
  remote?: string;
  branch?: string;
}

const TRAILER = 'Site-Admin:';
const SITE_FILE = /\.(html?|css|js|mjs|json|xml|txt|md|png|jpe?g|webp|gif|avif|svg|ico|pdf|mp3|mp4|webm|wav|ogg|woff2?|ttf|otf)$/i;
const SKIP_DIRS = new Set(['node_modules', '.git', '.next', 'dist', '.vercel', '.site-admin-data']);
/** The name on commits the admin makes for changes that came from outside it, and on its own pulls. */
const CODE: Author = { name: 'Code', email: 'code@localhost' };
const STAGED = "This site's files have changes a developer has staged but not finished. Nothing was undone. Ask your developer to commit or unstage them.";
/** A note inside the repository's own Git folder: the id of the newest publish or undo made here that has not reached the remote. */
const UNSENT = 'pagemancer-unsent';
const NOT_PUT_BACK = "The site's files could not be put back after a failed publish. Ask your developer to check the site's folder before publishing again.";
const UNFINISHED = "This site's files are in the middle of a merge that a developer started. Nothing was published. Ask your developer to finish it.";
/** Git's own words for "somebody else is already in the middle of something here". What it names was not started by the admin. */
const ALREADY = /already a rebase|rebase-(merge|apply) directory|rebase in progress|unfinished merge|not concluded your merge|is not possible because you have unmerged|index file is unmerged|(revert|cherry-pick) is already in progress/i;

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

export function createLocalStorage(opts: LocalOptions): Storage {
  const dir = resolve(opts.dir);
  let queue: Promise<unknown> = Promise.resolve();
  let repoRoot = '';
  let lastSync = 0;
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

  function run(args: string[], o: { cwd?: string; env?: Record<string, string> } = {}): Promise<{ ok: boolean; out: Buffer; err: string }> {
    return new Promise((res) => {
      execFile(
        'git',
        [...settings(), ...args],
        {
          cwd: o.cwd || dir, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...o.env },
          // A remote that never answers must not hold every later publish behind it.
          timeout: ['push', 'pull', 'fetch'].includes(args[0]) ? 90_000 : 0,
        },
        (err, stdout, stderr) => res({ ok: !err, out: stdout, err: stderr.toString() || (err ? err.message : '') }),
      );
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

  const WHO = '%an%x1f%ae%x1f%at%x1f%B';

  /** The newest commit the admin made for a person. Commits a developer made after it are theirs to send. */
  async function newestOwn(): Promise<string> {
    const own = (await git(['log', '-1', '--format=%H', `--grep=^${TRAILER} `], { allowFail: true })).trim();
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
    // New files, but only the kinds a website is made of. Never dotfiles or anything Git ignores.
    const fresh = (await git(['ls-files', '--others', '--exclude-standard', '-z', '--', '.']))
      .split('\0')
      .filter((f) => f && (SITE_FILE.test(f) || about.includes(f)) && !f.split('/').some((part) => part.startsWith('.')));
    for (let i = 0; i < fresh.length; i += 200) await git(['add', '--', ...fresh.slice(i, i + 200)]);
    const staged = (await git(['diff', '--cached', '--name-only', '--', '.'])).trim();
    if (!staged) return;
    await git(['commit', '-q', '-m', (await hasCommits()) ? 'Code update (files changed outside the admin)' : 'Starting point', '--', '.'], {
      env: identity(CODE),
    });
  }

  function identity(a: Author): Record<string, string> {
    return {
      GIT_AUTHOR_NAME: a.name || a.email,
      GIT_AUTHOR_EMAIL: a.email,
      GIT_COMMITTER_NAME: a.name || a.email,
      GIT_COMMITTER_EMAIL: a.email,
    };
  }

  /**
   * Bring in what the remote has and put the commits made here on top of it. This is the only rebase the admin starts,
   * and it never leaves one unfinished: when both sides changed the same lines, the checkout goes back to how it was.
   * A rebase, merge or undo that was already there is somebody else's, and is never ended from here.
   */
  async function pull(branch: string): Promise<'ok' | 'clash' | 'failed'> {
    // Looked at again right here: a developer may have started something since the caller checked.
    if (await inProgress()) return 'failed';
    // Replaying a commit needs a name, and a server often has none set up.
    const r = await run(['pull', '-q', '--rebase', '--autostash', opts.remote!, branch], { env: identity(CODE) });
    shaCache.clear();
    const STASH = '[site-admin] Git brought in the remote changes, but unsaved work in this repository clashes with them. It is kept in the stash (git stash list). Nothing was sent.';
    if (r.ok) {
      // Git can finish and still leave a clash behind: unsaved work it had set aside did not fit back in.
      if (!(await busy())) return 'ok';
      console.error(STASH);
      return 'clash';
    }
    if (await inProgress()) {
      // Git said something was already under way, so what is there now began in the moment after the look above. It is not ours.
      if (ALREADY.test(r.err)) return 'failed';
      await run(['rebase', '--abort'], { env: identity(CODE) });
      if (await busy()) console.error('[site-admin] The site folder was left in the middle of a Git rebase.');
      return 'clash';
    }
    // No rebase is left, but files can still hold both sides of a clash.
    if (!(await unmerged())) return 'failed';
    console.error(STASH);
    return 'clash';
  }

  /** Send the commits made here. A push that is turned away is tried once more on top of what the remote has. */
  async function push(): Promise<NotSent | undefined> {
    if (!opts.remote) return undefined;
    const branch = opts.branch || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    // Git's stderr may include credentials from the remote URL, so it is never passed on.
    const send = async () => (await run(['push', '-q', opts.remote!, `HEAD:${branch}`])).ok;
    let why: NotSent = 'unreachable';
    if (!(await send())) {
      // Found now, while the branch is still as this publish left it.
      const mine = await newestOwn();
      const pulled = (await busy()) ? 'failed' : await pull(branch);
      if (pulled === 'clash') why = 'conflict';
      if (pulled !== 'ok' || !(await send())) {
        await markUnsent(pulled === 'failed' ? mine : await newestOwn());
        return why;
      }
    }
    await markSent();
    return undefined;
  }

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
        let tmp = '';
        try {
          for (const c of changes) {
            if (applied.has(c)) continue;
            const p = await inside(c.path);
            const prev = await fs.stat(p).catch(() => null);
            const was = prev ? await fs.readFile(p) : null;
            if (c.delete) {
              await fs.rm(p, { force: true });
            } else {
              await fs.mkdir(dirname(p), { recursive: true });
              tmp = `${p}.sa-tmp-${process.pid}`;
              await fs.writeFile(tmp, bytes(c));
              await likeBefore(tmp, prev);
              await fs.rename(tmp, p);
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
              await git(['commit', '-q', '-m', `${message}\n\n${TRAILER} ${author.email}`, '--', ...touched], { env: identity(author) });
              made = true;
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
                await fs.rename(back, b.file);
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
        const notSent = made || applied.size ? await push() : undefined;
        const commit = (await git(['rev-parse', 'HEAD'])).trim();
        return notSent ? { commit, notSent } : { commit };
      }),

    history: ({ path, limit, skip }) =>
      locked(async (): Promise<CommitInfo[]> => {
        await ensureRepo();
        await snapshot();
        if (!(await hasCommits())) return [];
        const pre = await prefix();
        const SEP = '\x1e';
        const FIELD = '\x1f';
        const out = await git([
          'log',
          `--max-count=${limit}`,
          `--skip=${skip || 0}`,
          '--name-status',
          '--no-renames',
          `--format=${SEP}%H${FIELD}%an${FIELD}%ae${FIELD}%aI${FIELD}%B${FIELD}`,
          '--',
          path || '.',
        ]);
        const commits: CommitInfo[] = [];
        for (const chunk of out.split(SEP)) {
          if (!chunk.trim()) continue;
          const [id, an, ae, date, body, rest] = chunk.split(FIELD);
          const lines = (body || '').split('\n');
          const viaEditor = lines.some((l) => l.startsWith(TRAILER));
          const message = lines.filter((l) => !l.startsWith(TRAILER)).join('\n').trim();
          const files: CommitInfo['files'] = [];
          for (const line of (rest || '').split('\n')) {
            const m = /^([AMD])\t(.+)$/.exec(line.trim());
            if (!m) continue;
            let p = m[2];
            if (pre) {
              if (!p.startsWith(pre + '/')) continue;
              p = p.slice(pre.length + 1);
            }
            files.push({ path: p, status: m[1] === 'A' ? 'added' : m[1] === 'D' ? 'removed' : 'modified' });
          }
          commits.push({ id, author: an, email: ae, date, message, viaEditor, files });
        }
        return commits;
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
        const subject = (await git(['log', '-1', '--format=%s', id])).trim();
        // Git writes the files it puts back as its own user, so note how each one looked first.
        const top = await ensureRepo();
        const names = (await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', id], { allowFail: true })).split('\0').filter(Boolean);
        const before = await Promise.all(names.map(async (n) => ({ file: join(top, n), prev: await fs.stat(join(top, n)).catch(() => null) })));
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
        try {
          await git(['commit', '-q', '-m', `Undo: ${subject}\n\n${TRAILER} ${author.email}`], { env: identity(author) });
        } catch (e) {
          // Git did not take the undo, so the files it had already put back go to how they were and a second try starts clean.
          await putBack();
          for (const b of before) if (await fs.stat(b.file).catch(() => null)) await likeBefore(b.file, b.prev);
          throw lockBusy(e);
        }
        for (const b of before) if (await fs.stat(b.file).catch(() => null)) await likeBefore(b.file, b.prev);
        shaCache.clear();
        const notSent = await push();
        const commit = (await git(['rev-parse', 'HEAD'])).trim();
        return notSent ? { commit, notSent } : { commit };
      }),

    sync: () =>
      locked(async () => {
        if (!opts.remote) return;
        await unsentNote();
        if (Date.now() - lastSync < 20_000) return;
        lastSync = Date.now();
        // A merge or rebase somebody left unfinished is theirs to finish.
        if (await busy()) return;
        await snapshot();
        const branch = opts.branch || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
        // Sending is only ever catching up on a publish or an undo whose own push failed. Without that note nothing is
        // sent from here, and never more than the commit it names, so work a developer has in this folder never goes
        // out because somebody opened the admin.
        const gone = async () => {
          console.error('[site-admin] The change that was waiting to be sent is no longer part of this branch, so nothing is sent on its own.');
          await markSent();
        };
        let commit = waiting();
        if (commit !== null && !(await within(commit, 'HEAD'))) {
          await gone();
          commit = null;
        }
        const who = commit ? await git(['log', '-1', `--format=${WHO}`, commit], { allowFail: true }) : '';
        const pulled = await pull(branch);
        if (commit === null) return;
        // While something is unfinished the branch is not in a state to read the waiting commit from. The note stays.
        if (pulled !== 'ok' && (await inProgress())) return;
        if (!(await within(commit, 'HEAD'))) {
          // The pull above put the commits made here on top of the remote's, which gave them new ids.
          const mine = (await git(['log', `--format=%H%x1f${WHO}%x1e`, 'FETCH_HEAD..HEAD'], { allowFail: true })).split('\x1e').map((c) => c.replace(/^\n/, ''));
          const moved = mine.find((c) => c.includes('\x1f') && c.slice(c.indexOf('\x1f') + 1).trim() === who.trim())?.split('\x1f')[0];
          if (!moved) return void (await gone());
          commit = moved;
          await markUnsent(commit);
        }
        // Sent only from a checkout that is settled. The note stays, under its new id when the pull changed it.
        if (pulled === 'clash' || (await busy())) return;
        // Already there, as after a push that worked and a note that could not be removed.
        if (pulled === 'ok' && (await within(commit, 'FETCH_HEAD'))) return void (await markSent());
        if (!(await run(['push', '-q', opts.remote, `${commit}:refs/heads/${branch}`])).ok) return;
        await markSent();
        return { caughtUp: true, commit };
      }),

    notSent: () => unsent(),
  };
  return storage;
}
