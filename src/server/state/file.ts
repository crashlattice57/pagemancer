import { promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { StateStore } from '../types.ts';

/** Keeps each key as a JSON file in a private folder on this machine. */
export function createFileState(dirPath: string): StateStore {
  const dir = resolve(dirPath);
  const queues = new Map<string, Promise<unknown>>();

  function file(key: string): string {
    if (!/^[\w/-]+$/.test(key) || key.includes('..')) throw new Error('bad state key');
    return join(dir, `${key}.json`);
  }

  async function read<T>(key: string): Promise<T | null> {
    try {
      return JSON.parse(await fs.readFile(file(key), 'utf8')) as T;
    } catch {
      return null;
    }
  }

  return {
    get: read,
    update<T>(key: string, fn: (cur: T | null) => T | undefined): Promise<T | null> {
      const prev = queues.get(key) || Promise.resolve();
      const run = prev.then(async () => {
        const cur = await read<T>(key);
        const next = fn(cur);
        if (next === undefined) return cur;
        const p = file(key);
        await fs.mkdir(dirname(p), { recursive: true, mode: 0o700 });
        const tmp = `${p}.tmp-${process.pid}`;
        await fs.writeFile(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
        await fs.rename(tmp, p);
        return next;
      });
      queues.set(
        key,
        run.catch(() => undefined),
      );
      return run;
    },
  };
}
