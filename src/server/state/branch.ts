import type { StateStore } from '../types.ts';
import { HttpError } from '../errors.ts';
import { githubClient } from '../storage/github.ts';

export function createBranchState(opts: {
  repo: string; branch: string; token: string; apiUrl?: string; fetch?: typeof fetch;
}): StateStore {
  const api = githubClient(opts);

  async function snapshot<T>(key: string) {
    if (!/^[\w-]+(?:\/[\w-]+)*$/.test(key)) throw new Error('Invalid state key');
    const path = key + '.json';
    const parent = await api.head(true);
    const entry = parent && (await api.tree(parent)).find(file => file.path === path);
    const value: T | null = entry ? JSON.parse((await api.blob(entry.sha)).toString('utf8')) : null;
    return { path, parent, value };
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
        if (!parent && (await api.isPublic())) {
          throw new HttpError(409, `${opts.repo} is public on GitHub, so sign-ins kept there could be read by anyone. Make the repository private, or keep sign-ins somewhere else. The settings guide shows how.`);
        }
        const content = JSON.stringify(next);
        const sha = await api.upload(content);
        const result = await api.publish(parent, [{ path, mode: '100644', type: 'blob', sha }], 'Update ' + path);
        if (typeof result === 'string') return JSON.parse(content) as T;
        if (attempt >= 5) throw result;
      }
    },
  };
}
