import { promises as fs } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { patient } from '../patient.ts';
import type { StateStore } from '../types.ts';
import { checkState, StateBackupError, StateError } from './errors.ts';

/** Keeps each key as a JSON file in a private folder on this machine. */
export function createFileState(dirPath: string): StateStore {
  const dir = resolve(dirPath);
  const queues = new Map<string, Promise<unknown>>();

  function file(key: string): string {
    if (!/^[\w/-]+$/.test(key) || key.includes('..')) throw new Error('bad state key');
    return join(dir, `${key}.json`);
  }

  /** null only when nothing was ever saved. A file that is there but cannot be used is an error, never an empty start. */
  async function read<T>(key: string): Promise<T | null> {
    const p = file(key);
    let text: string;
    try {
      text = await fs.readFile(p, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new StateError(key, 'the file could not be opened');
    }
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new StateError(key, 'the file is damaged');
    }
    checkState(key, value);
    return value as T;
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
        // The version being replaced is kept for a developer to recover by hand. It is never put back automatically.
        // The copy is made private from the start, and a save that cannot make it stops here with the old file untouched.
        if (cur !== null) {
          const bak = `${p}.bak`;
          const part = `${bak}.tmp-${process.pid}`;
          try {
            await fs.rm(part, { force: true });
            const copy = await fs.open(part, 'wx', 0o600);
            try {
              await copy.writeFile(await fs.readFile(p));
              await copy.sync();
            } finally {
              await copy.close();
            }
            await patient(() => fs.rename(part, bak));
          } catch (e) {
            await fs.rm(part, { force: true }).catch(() => undefined);
            throw new StateBackupError(key, (e as Error).message);
          }
        }
        const tmp = `${p}.tmp-${process.pid}`;
        // Written out in full before it takes the old file's place, so a power cut cannot leave half a file.
        const out = await fs.open(tmp, 'w', 0o600);
        try {
          await out.writeFile(JSON.stringify(next, null, 2));
          await out.sync();
        } finally {
          await out.close();
        }
        await patient(() => fs.rename(tmp, p));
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
