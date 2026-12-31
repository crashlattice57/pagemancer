import { Buffer } from 'node:buffer';
import { gunzipSync } from 'node:zlib';
import { GitHubError } from '../errors.ts';
import { cleanName, cleanNote } from '../text.ts';
import { isTrailer, trailers, viaEditor } from '../trailers.ts';
import type { Author, Change, CommitInfo, CommitResult, Storage } from '../types.ts';

type Options = {
  repo: string; branch: string; token: string; apiUrl?: string; fetch?: typeof fetch;
  /** How long to wait for GitHub to answer one request, in milliseconds. */
  timeout?: number;
};
type Id = { sha: string };
type Entry = Id & { path: string; type: string; mode: string; size: number };
type TreeChange = { path: string; mode: string; type: 'blob'; sha: string | null };
type Revision = Id & {
  commit: { message: string; author: Author & { date: string } };
  parents: Id[];
  files: { filename: string; status: string; previous_filename?: string }[];
};

export { GitHubError };

const TIMEOUT = 20_000;
const RETRY_AFTER = 500;

async function parallel<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  return results;
}

export function githubClient(opts: Options) {
  const url = (opts.apiUrl ?? 'https://api.github.com').replace(/\/+$/, '') + '/repos/' + opts.repo;
  const ref = 'heads/' + opts.branch.split('/').map(encodeURIComponent).join('/');
  const headers = {
    Authorization: 'Bearer ' + opts.token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'site-admin',
    'Content-Type': 'application/json',
  };

  /**
   * One call to GitHub that always ends: with an answer that was read to its end, or with a GitHubError of status 0
   * when none came in time or it broke off partway. Reading is tried once more after a short wait. Writing is not,
   * because the first try may have gone through.
   */
  async function send<T>(path: string, init: RequestInit, again: boolean, read: (response: Response) => Promise<T>, limit = opts.timeout ?? TIMEOUT): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const retry = again && attempt === 0;
      try {
        let response: Response;
        try {
          response = await (opts.fetch ?? fetch)(url + path, { ...init, signal: AbortSignal.timeout(limit) });
        } catch {
          throw new GitHubError(0, 'No answer');
        }
        if (!retry || ![502, 503, 504].includes(response.status)) return await read(response);
      } catch (error) {
        // What GitHub answered in full is passed on. Anything else is an answer that never came, or started and then stopped.
        if (error instanceof GitHubError && error.status !== 0) throw error;
        if (!retry) throw new GitHubError(0, 'No answer');
      }
      await new Promise(done => setTimeout(done, RETRY_AFTER));
    }
  }

  async function request<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    return send<T>(path, { method, headers, body: JSON.stringify(body) }, method === 'GET', async response => {
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new GitHubError(response.status, error?.message || response.statusText || 'Request failed', response.headers);
      }
      return await response.json();
    });
  }

  async function head(allowMissing = false) {
    try {
      return (await request<{ object: Id }>('/git/ref/' + ref)).object.sha;
    } catch (error) {
      if (allowMissing && error instanceof GitHubError && error.status === 404) return '';
      throw error;
    }
  }

  async function isPublic() {
    return (await request<{ private?: boolean }>('')).private === false;
  }

  async function tree(id: string) {
    const data = await request<{ tree: Entry[]; truncated: boolean }>(
      '/git/trees/' + encodeURIComponent(id) + '?recursive=1',
    );
    if (data.truncated) throw new Error('GitHub returned an incomplete file list');
    return data.tree.filter(entry => entry.type === 'blob');
  }

  async function blob(sha: string) {
    const data = await request<{ content: string }>('/git/blobs/' + sha);
    return Buffer.from(data.content, 'base64');
  }

  /** Every file of one commit in a single download, for reading many files without one request each. */
  async function archive(id: string): Promise<Map<string, Buffer>> {
    // A whole site in one download takes longer than one small answer.
    // Unpacking is part of reading the answer, so a download that arrives cut short or damaged is asked for once more.
    const tar = await send('/tarball/' + encodeURIComponent(id), { headers }, true, async response => {
      if (!response.ok) throw new GitHubError(response.status, response.statusText || 'Download failed', response.headers);
      return gunzipSync(Buffer.from(await response.arrayBuffer()));
    }, (opts.timeout ?? TIMEOUT) * 3);
    const out = new Map<string, Buffer>();
    let long = '';
    for (let at = 0; at + 512 <= tar.length; ) {
      const header = tar.subarray(at, at + 512);
      if (header.every(b => b === 0)) break;
      const text = (from: number, to: number) => header.subarray(from, to).toString('utf8').replace(/\0.*$/, '');
      const size = parseInt(text(124, 136).trim() || '0', 8) || 0;
      const type = String.fromCharCode(header[156] || 48);
      const body = tar.subarray(at + 512, at + 512 + size);
      at += 512 + Math.ceil(size / 512) * 512;
      if (type === 'x') {
        // A long file name is carried in a note placed before the file.
        const found = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8'));
        long = found ? found[1] : '';
        continue;
      }
      if (type === 'L') {
        long = body.toString('utf8').replace(/\0.*$/, '');
        continue;
      }
      const name = long || (text(345, 500) ? text(345, 500) + '/' : '') + text(0, 100);
      long = '';
      if (type !== '0' && type !== '\0') continue;
      // GitHub wraps everything in one folder named after the repository and commit.
      out.set(name.slice(name.indexOf('/') + 1), Buffer.from(body));
    }
    return out;
  }

  async function upload(content: string, encoding = 'utf-8') {
    return (await request<Id>('/git/blobs', { content, encoding })).sha;
  }

  // Only the final ref operation can be retried as a race. Other failures must surface.
  async function publish(parent: string, tree: TreeChange[], message: string, author?: Author) {
    const base = parent ? await request<{ tree: Id }>('/git/commits/' + parent) : undefined;
    const created = await request<Id>('/git/trees', { base_tree: base?.tree.sha, tree });
    const identity = author && { ...author, date: new Date().toISOString() };
    const { sha } = await request<Id>('/git/commits', {
      message, tree: created.sha, parents: parent ? [parent] : [], author: identity, committer: identity,
    });
    try {
      if (parent) await request('/git/refs/' + ref, { sha, force: false }, 'PATCH');
      else await request('/git/refs', { ref: 'refs/heads/' + opts.branch, sha });
      return sha;
    } catch (error) {
      if (error instanceof GitHubError && [409, 422].includes(error.status)) return error;
      throw error;
    }
  }

  return { request, head, tree, blob, upload, publish, archive, isPublic };
}

export function createGitHubStorage(opts: Options & {
  root: string;
  /** Add the line `Published-with: Pagemancer <version>` to each publish and undo. The hosts turn it on unless the settings say otherwise. */
  publishedWith?: boolean;
}): Storage {
  const api = githubClient(opts);
  const root = opts.root.replace(/^\.\//, '').replace(/^\/+|\/+$/g, '');
  const prefix = root && root !== '.' ? root + '/' : '';
  const trees = new Map<string, Promise<Map<string, Entry>>>();
  const blobs = new Map<string, Buffer>();
  let bytes = 0;
  /** How many files to keep in memory. Grows to hold a whole site's wording when the index asks for it. */
  let keep = 200;
  let current: Promise<string> | undefined;

  function head() {
    return current ??= api.head().catch(error => {
      current = undefined;
      throw error;
    });
  }

  function files(id: string) {
    const cached = trees.get(id);
    if (cached) return cached;
    const pending = api.tree(id).then(entries => {
      const result = new Map<string, Entry>();
      for (const entry of entries) {
        if (entry.path.startsWith(prefix)) result.set(entry.path.slice(prefix.length), entry);
      }
      return result;
    }).catch(error => {
      trees.delete(id);
      throw error;
    });
    if (trees.size >= 8) trees.delete(trees.keys().next().value!);
    trees.set(id, pending);
    return pending;
  }

  async function read(path: string, ref?: string) {
    const entry = (await files(ref ?? await head())).get(path);
    if (!entry) return null;
    const { sha } = entry;
    const data = blobs.get(sha) ?? await api.blob(sha);
    if (!blobs.delete(sha)) bytes += data.length;
    blobs.set(sha, data);
    while (blobs.size > keep || bytes > 60 * 1024 * 1024) {
      const oldest = blobs.keys().next().value!;
      bytes -= blobs.get(oldest)!.length;
      blobs.delete(oldest);
    }
    return { sha, bytes: new Uint8Array(data) };
  }

  type Edit = Change & { restore?: Entry };
  async function write(message: string, by: Author, changes: Edit[]): Promise<CommitResult> {
    const email = cleanName(by.email);
    const author = { name: cleanName(by.name) || email, email };
    for (const { path } of changes) {
      if (path.includes('\\') || path.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error('Invalid site path');
      }
    }
    for (let attempt = 0; ; attempt++) {
      const parent = await api.head();
      current = Promise.resolve(parent);
      const before = await files(parent);
      const conflicts = [];
      for (const { path, baseSha } of changes) {
        const sha = before.get(path)?.sha ?? null;
        if (baseSha !== undefined && sha !== baseSha) conflicts.push({ path, sha });
      }
      if (conflicts.length) return { conflicts };
      const edits = changes.filter(change => !change.delete || before.has(change.path));
      if (!edits.length) return { commit: parent };
      const tree = await parallel(edits, async (change): Promise<TreeChange> => {
        const mode = change.restore?.mode ?? before.get(change.path)?.mode ?? '100644';
        const sha = change.delete ? null : change.restore?.sha ?? await api.upload(
          change.base64 ?? change.content ?? '', change.base64 === undefined ? 'utf-8' : 'base64',
        );
        return { path: prefix + change.path, type: 'blob', mode, sha };
      });
      const result = await api.publish(parent, tree, cleanNote(message).trimEnd() + trailers(author.email, opts.publishedWith), author);
      if (typeof result === 'string') {
        current = Promise.resolve(result);
        return { commit: result };
      }
      current = undefined;
      if (attempt >= 3) throw result;
    }
  }

  async function details(id: string) {
    const path = '/commits/' + encodeURIComponent(id);
    const revision = await api.request<Revision>(path + '?per_page=100');
    for (let page = 2; revision.files.length === (page - 1) * 100; page++) {
      const more = await api.request<Revision>(path + '?per_page=100&page=' + page);
      revision.files.push(...more.files);
    }
    return revision;
  }

  async function info({ sha }: Id): Promise<CommitInfo> {
    const { files, commit } = await details(sha);
    const lines = commit.message.split(/\r?\n/);
    const changes: CommitInfo['files'] = [];
    for (const { filename, previous_filename, status } of files) {
      const path = filename.startsWith(prefix) ? filename : previous_filename;
      if (!path?.startsWith(prefix)) continue;
      changes.push({
        path: path.slice(prefix.length),
        status: status === 'added' || status === 'removed' ? status : 'modified',
      });
    }
    return {
      id: sha, author: commit.author.name, email: commit.author.email, date: commit.author.date,
      message: lines.filter(line => !isTrailer(line)).join('\n').trimEnd(),
      viaEditor: lines.some(viaEditor), files: changes,
    };
  }

  /** Every file one commit changed. One outside the site root starts with "../", and a moved file counts at both addresses. */
  async function filesOf(id: string): Promise<CommitInfo['files']> {
    if (!/^[0-9a-f]{7,64}$/.test(id)) return [];
    // GitHub answers for a commit on any branch, and even in someone else's copy. Only one the site's own branch holds counts.
    const branch = opts.branch.split('/').map(encodeURIComponent).join('/');
    try {
      const { status } = await api.request<{ status: string }>(`/compare/${id}...${branch}?per_page=1`);
      if (status !== 'ahead' && status !== 'identical') return [];
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return [];
      throw error;
    }
    const at = (path: string) => (path.startsWith(prefix) ? path.slice(prefix.length) : '../' + path);
    const revision = await details(id);
    // Joining two lines of work is never one change to undo. Git's own answer for it is empty as well.
    // GitHub lists at most 3,000 files, so a longer list may be missing some and is not one to judge by.
    if (revision.parents.length > 1 || revision.files.length >= 3000) return [];
    return revision.files.flatMap(({ filename, previous_filename, status }): CommitInfo['files'] => [
      ...(status === 'renamed' && previous_filename ? [{ path: at(previous_filename), status: 'removed' as const }] : []),
      { path: at(filename), status: status === 'renamed' || status === 'copied' ? 'added' : status === 'added' || status === 'removed' ? status : 'modified' },
    ]);
  }

  /** Read the branch again the next time something is asked for. */
  async function refresh() {
    current = undefined;
    trees.clear();
  }

  /** Fetch many files at once. One download replaces one request per file. */
  async function warm(paths: string[]) {
    const id = await head();
    const map = await files(id);
    const missing = paths.filter(path => {
      const entry = map.get(path);
      return entry && !blobs.has(entry.sha);
    });
    if (missing.length < 25) return;
    keep = Math.max(keep, paths.length + 100);
    const wanted = new Set(missing);
    for (const [name, data] of await api.archive(id)) {
      if (prefix && !name.startsWith(prefix)) continue;
      const path = name.slice(prefix.length);
      const entry = map.get(path);
      if (!entry || !wanted.has(path) || blobs.has(entry.sha) || data.length !== entry.size) continue;
      blobs.set(entry.sha, data);
      bytes += data.length;
    }
  }

  return {
    kind: 'github',
    head, read, warm, filesOf, refresh,
    // Every change is a commit on GitHub already, so there is nothing to collect and nothing waiting to be sent.
    async snapshot() {},
    sync: refresh,
    async list() {
      return Array.from(await files(await head()), ([path, { sha, size }]) => ({ path, sha, size }));
    },
    commit: ({ message, author, changes }) => write(message, author, changes),
    async history({ path, limit, skip = 0 }) {
      if (limit <= 0) return [];
      const size = Math.min(100, limit);
      const query = new URLSearchParams({ sha: opts.branch, per_page: String(size) });
      if (path || prefix) query.set('path', path ? prefix + path : prefix.slice(0, -1));
      const ids: Id[] = [];
      let offset = skip % size;
      for (let page = Math.floor(skip / size) + 1; ids.length < limit; page++) {
        query.set('page', String(page));
        const batch = await api.request<Id[]>('/commits?' + query);
        ids.push(...batch.slice(offset, offset + limit - ids.length));
        if (batch.length < size) break;
        offset = 0;
      }
      return parallel(ids, info);
    },
    async revert(id, author) {
      const revision = await api.request<Revision>('/commits/' + encodeURIComponent(id));
      const parent = revision.parents[0];
      const before = parent ? await files(parent.sha) : new Map<string, Entry>();
      const after = await files(revision.sha);
      const changes: Edit[] = [];
      for (const path of new Set([...before.keys(), ...after.keys()])) {
        const old = before.get(path);
        const next = after.get(path);
        if (old?.sha === next?.sha && old?.mode === next?.mode) continue;
        changes.push({ path, restore: old, delete: !old, baseSha: next?.sha ?? null });
      }
      const result = await write('Undo: ' + revision.commit.message.split(/\r?\n/)[0], author, changes);
      return result.conflicts ? { conflict: true } : { commit: result.commit };
    },
  };
}
