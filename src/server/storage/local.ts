/**
 * Local backend: the site's files sit in a folder on this machine and Git keeps the history.
 * The folder as it is on disk is the truth, so a file somebody changed by hand shows up at once.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs, type Stats } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { HttpError } from '../errors.ts';
import type { Author, Change, CommitInfo, CommitResult, FileEntry, Storage } from '../types.ts';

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

  /** One Git job at a time. */
  function locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  function git(args: string[], o: { cwd?: string; allowFail?: boolean; env?: Record<string, string> } = {}): Promise<string> {
    return new Promise((res, rej) => {
      execFile(
        'git',
        args,
        { cwd: o.cwd || dir, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...o.env } },
        (err, stdout, stderr) => {
          if (err && !o.allowFail) rej(new Error(`git ${args[0]} failed: ${(stderr || err.message).trim().slice(0, 400)}`));
          else res(err ? '' : stdout);
        },
      );
    });
  }

  async function ensureRepo(): Promise<string> {
    if (repoRoot) return repoRoot;
    await fs.mkdir(dir, { recursive: true });
    let top = (await git(['rev-parse', '--show-toplevel'], { allowFail: true })).trim();
    if (!top) {
      await git(['init', '-q', '-b', opts.branch || 'main']);
      top = dir;
    }
    repoRoot = top;
    return top;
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
      env: identity({ name: 'Code', email: 'code@localhost' }),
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

  async function push(): Promise<void> {
    if (!opts.remote) return;
    const branch = opts.branch || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
    try {
      await git(['push', '-q', opts.remote, `HEAD:${branch}`]);
    } catch {
      // Git's stderr may include credentials from the remote URL.
      throw new HttpError(502, 'The change is saved locally, but Git could not push it to the publishing branch.');
    }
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
          const bytes = await new Promise<Buffer | null>((res) => {
            execFile('git', ['show', `${ref}:${full}`], { cwd: top, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, stdout) =>
              res(err ? null : (stdout as Buffer)),
            );
          });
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
        await snapshot(changes.map((c) => c.path));
        const conflicts: { path: string; sha: string | null }[] = [];
        for (const c of changes) {
          if (c.baseSha === undefined) continue;
          const cur = await currentSha(c.path);
          if (cur !== c.baseSha) conflicts.push({ path: c.path, sha: cur });
        }
        if (conflicts.length) return { conflicts };
        const touched: string[] = [];
        for (const c of changes) {
          const p = await inside(c.path);
          if (c.delete) {
            await fs.rm(p, { force: true });
          } else {
            await fs.mkdir(dirname(p), { recursive: true });
            const data = c.base64 !== undefined ? Buffer.from(c.base64, 'base64') : Buffer.from(c.content ?? '', 'utf8');
            const prev = await fs.stat(p).catch(() => null);
            const tmp = `${p}.sa-tmp-${process.pid}`;
            await fs.writeFile(tmp, data);
            await likeBefore(tmp, prev);
            await fs.rename(tmp, p);
          }
          shaCache.delete(c.path);
          touched.push(c.path);
        }
        await git(['add', '-A', '--', ...touched]);
        const staged = (await git(['diff', '--cached', '--name-only', '--', ...touched])).trim();
        if (staged) {
          await git(['commit', '-q', '-m', `${message}\n\n${TRAILER} ${author.email}`, '--', ...touched], { env: identity(author) });
          await push();
        }
        return { commit: (await git(['rev-parse', 'HEAD'])).trim() };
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
        await snapshot();
        if (!/^[0-9a-f]{7,40}$/.test(id)) throw new Error('not a commit id');
        const subject = (await git(['log', '-1', '--format=%s', id])).trim();
        // Git writes the files it puts back as its own user, so note how each one looked first.
        const top = await ensureRepo();
        const names = (await git(['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', id], { allowFail: true })).split('\0').filter(Boolean);
        const before = await Promise.all(names.map(async (n) => ({ file: join(top, n), prev: await fs.stat(join(top, n)).catch(() => null) })));
        const done = await new Promise<boolean>((res) => {
          execFile('git', ['revert', '--no-commit', id], { cwd: dir, env: { ...process.env, ...identity(author) } }, (err) => res(!err));
        });
        if (!done) {
          await git(['revert', '--abort'], { allowFail: true });
          await git(['reset', '-q', '--hard', 'HEAD'], { allowFail: true });
          return { conflict: true };
        }
        await git(['commit', '-q', '-m', `Undo: ${subject}\n\n${TRAILER} ${author.email}`], { env: identity(author) });
        for (const b of before) if (await fs.stat(b.file).catch(() => null)) await likeBefore(b.file, b.prev);
        shaCache.clear();
        await push();
        return { commit: (await git(['rev-parse', 'HEAD'])).trim() };
      }),

    sync: () =>
      locked(async () => {
        if (!opts.remote) return;
        if (Date.now() - lastSync < 20_000) return;
        lastSync = Date.now();
        await ensureRepo();
        await snapshot();
        const branch = opts.branch || (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
        await git(['pull', '-q', '--rebase', '--autostash', opts.remote, branch], { allowFail: true });
        shaCache.clear();
      }),
  };
  return storage;
}
