import type { StateStore } from '../types.ts';
import { HttpError } from '../errors.ts';
import { githubClient } from '../storage/github.ts';
import { checkState, StateError } from './errors.ts';

export function createBranchState(opts: {
  repo: string; branch: string; token: string; apiUrl?: string; fetch?: typeof fetch;
}): StateStore {
  const api = githubClient(opts);
  /** GitHub said the repository is private. Asked before the first save after each start, because that can change. */
  let isPrivate = false;

  async function snapshot<T>(key: string) {
    if (!/^[\w-]+(?:\/[\w-]+)*$/.test(key)) throw new Error('Invalid state key');
    const path = key + '.json';
    const parent = await api.head(true);
    const entry = parent && (await api.tree(parent)).find(file => file.path === path);
    // null only when the branch or the file is not there. A file that is there but cannot be used is an error.
    if (!entry) return { path, parent, value: null as T | null };
    const text = (await api.blob(entry.sha)).toString('utf8');
    let value: T;
    try {
      value = JSON.parse(text);
    } catch {
      throw new StateError(key, 'the file is damaged');
    }
    checkState(key, value);
    return { path, parent, value: value as T | null };
  }

  return {
    async get<T>(key: string) {
      return (await snapshot<T>(key)).value;
    },
    async update<T>(key: string, fn: (cur: T | null) => T | undefined) {
      for (let attempt = 0; ; attempt++) {
        const { path, parent, value } = await snapshot<T>(key);
        const next = fn(structuredClone(value));
        if (next === undefined) return value;
        // Names, emails and password hashes must not land where anyone can read them.
        if (!isPrivate && (await api.isPublic())) {
          throw new HttpError(409, `${opts.repo} is public on GitHub, so sign-ins kept there could be read by anyone. Make the repository private, or keep sign-ins somewhere else. The settings guide shows how.`);
        }
        isPrivate = true;
        const content = JSON.stringify(next);
        const sha = await api.upload(content);
        const result = await api.publish(parent, [{ path, mode: '100644', type: 'blob', sha }], 'Update ' + path);
        if (typeof result === 'string') return JSON.parse(content) as T;
        if (attempt >= 5) throw result;
      }
    },
  };
}
