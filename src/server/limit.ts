/** Slows down guessing. Counts misses in the same private place as the accounts, so a restart does not forget them. */
import type { StateStore } from './types.ts';

const WINDOW = 15 * 60_000;
const KEY = 'login-fails';

interface Misses {
  n: number;
  until: number;
  /** When the first miss of this round happened. */
  at?: number;
}
type Book = Record<string, Misses>;

/** [name, how many misses are allowed within 15 minutes] */
export type Limit = [key: string, max: number];

export class Limiter {
  constructor(private state: StateStore) {}

  /** Minutes left to wait, or 0. */
  async wait(limits: Limit[]): Promise<number> {
    const now = Date.now();
    const book = (await this.state.get<Book>(KEY)) || {};
    const until = Math.max(0, ...limits.map(([k]) => (Object.hasOwn(book, k) ? book[k].until : 0)));
    return until > now ? Math.ceil((until - now) / 60_000) : 0;
  }

  async miss(limits: Limit[]): Promise<void> {
    const now = Date.now();
    await this.state.update<Book>(KEY, (cur) => {
      const book: Book = {};
      // Rounds that are over are forgotten, which also keeps the list short.
      for (const [k, m] of Object.entries(cur || {})) if (m.until > now || (m.at ?? 0) + WINDOW > now) book[k] = m;
      for (const [k, max] of limits) {
        const m = Object.hasOwn(book, k) ? book[k] : { n: 0, until: 0, at: now };
        m.n += 1;
        if (m.n >= max) {
          m.until = now + WINDOW;
          m.n = 0;
          m.at = now;
        }
        book[k] = m;
      }
      return book;
    });
  }

  async clear(key: string): Promise<void> {
    if (!Object.hasOwn((await this.state.get<Book>(KEY)) || {}, key)) return;
    await this.state.update<Book>(KEY, (cur) => {
      if (!cur || !Object.hasOwn(cur, key)) return undefined;
      delete cur[key];
      return cur;
    });
  }
}

/**
 * How often one address may ask for something that needs no sign-in, within a minute. Kept in this process only:
 * a count saved with the accounts would turn every visit by a stranger into a write.
 */
export class Window {
  private seen = new Map<string, number>();
  private until = 0;

  constructor(private max: number) {}

  /** Counts one request. True while the address is within its share. */
  take(address: string): boolean {
    const now = Date.now();
    if (now >= this.until) {
      this.seen.clear();
      this.until = now + 60_000;
    }
    // A flood from made-up addresses shares one count, so the list stays short.
    const key = this.seen.has(address) || this.seen.size < 5000 ? address : '';
    const n = (this.seen.get(key) ?? 0) + 1;
    this.seen.set(key, n);
    return n <= this.max;
  }
}

export function waitMessage(mins: number): string {
  return `Too many tries. Wait ${mins} minute${mins === 1 ? '' : 's'} and try again.`;
}
