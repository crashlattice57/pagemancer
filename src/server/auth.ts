/** Accounts, passwords, invites and signed session cookies. No outside service involved. */
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { HttpError } from './errors.ts';
import { Limiter, waitMessage, type Limit } from './limit.ts';
import type { Role, StateStore, User } from './types.ts';

const SESSION_DAYS = 14;
const LINK_HOURS = 72;
const MAX_FAILS = 6;
/** For one account from every address together, and for the whole site. Each within 15 minutes. */
const MAX_ACCOUNT_FAILS = 30;
const MAX_SITE_FAILS = 300;
const MAX_WAITING = 50;

export interface Session {
  uid: string;
  v: number;
  exp: number;
}

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
  lastLoginAt: string;
  pending: boolean;
}

/** The password provider is the default. Replacements need only its public account operations. */
export interface AuthProvider extends Pick<Auth,
  'users' | 'byId' | 'verify' | 'login' | 'createOwner' | 'invite' | 'newLink' |
  'linkInfo' | 'useLink' | 'changePassword' | 'updateUser' | 'removeUser'
> {
  sessionFor(user: User): string | Promise<string>;
  /** Lifetime of the browser cookie in seconds. */
  maxAge?: number;
  /** Providers with server-side sessions can invalidate the current session on sign-out. */
  logout?(session: string): Promise<void>;
  /** A value kept in the browser after sign-in and handed back to login as its fourth argument. */
  knownFor?(user: User): string;
}

function scrypt(password: string, salt: string): Promise<string> {
  return new Promise((res, rej) => {
    scryptCb(password.normalize('NFKC'), Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 }, (err, key) =>
      err ? rej(err) : res(key.toString('hex')),
    );
  });
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

export function token(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function publicUser(u: User): PublicUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.createdAt, lastLoginAt: u.lastLoginAt, pending: !u.hash };
}

export function validEmail(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length <= 200;
}

export function passwordProblem(p: string): string | null {
  if (typeof p !== 'string' || p.length < 10) return 'Use at least 10 characters.';
  if (p.length > 200) return 'That password is too long.';
  return null;
}

export class Auth {
  private limiter: Limiter;
  private turns = new Map<string, Promise<unknown>>();
  private waiting = 0;

  constructor(
    private state: StateStore,
    private secret: string,
  ) {
    this.limiter = new Limiter(state);
  }

  async users(): Promise<User[]> {
    return (await this.state.get<User[]>('users')) || [];
  }

  async byId(id: string): Promise<User | undefined> {
    return (await this.users()).find((u) => u.id === id);
  }

  // ------------------------------------------------------------ sessions

  sign(s: Session): string {
    const body = Buffer.from(JSON.stringify(s)).toString('base64url');
    const mac = createHmac('sha256', this.secret).update(body).digest('base64url');
    return `${body}.${mac}`;
  }

  async verify(cookie: string | undefined): Promise<User | null> {
    if (!cookie) return null;
    const [body, mac] = cookie.split('.');
    if (!body || !mac) return null;
    const want = createHmac('sha256', this.secret).update(body).digest('base64url');
    if (!safeEqual(mac, want)) return null;
    let s: Session;
    try {
      s = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    } catch {
      return null;
    }
    if (!s || typeof s.exp !== 'number' || s.exp < Date.now()) return null;
    const u = await this.byId(s.uid);
    if (!u || u.tokenVersion !== s.v) return null;
    return u;
  }

  sessionFor(u: User): string {
    return this.sign({ uid: u.id, v: u.tokenVersion, exp: Date.now() + SESSION_DAYS * 86400_000 });
  }

  static maxAge = SESSION_DAYS * 86400;

  // ------------------------------------------------------------ sign in

  /** Proof that this browser signed in as this person before. Guessing by others never locks such a browser out. */
  knownFor(u: User): string {
    return createHmac('sha256', this.secret).update(`known:${u.id}`).digest('base64url');
  }

  /** Returns the user, or a message to show. Locks for a while after repeated misses. */
  async login(email: string, password: string, ip: string, known = ''): Promise<{ user?: User; error?: string }> {
    const name = sha256(email.toLowerCase()).slice(0, 32);
    // Tries for one account are taken one at a time, so a burst sent at once is counted like any other.
    return this.inTurn(name, async () => {
      const u = (await this.users()).find((x) => x.email.toLowerCase() === email.toLowerCase());
      const trusted = !!u && !!known && safeEqual(known, this.knownFor(u));
      const here: Limit = [sha256(`${email.toLowerCase()}|${trusted ? 'known' : ip}`).slice(0, 32), MAX_FAILS];
      // An address can be faked, so the account and the whole site have their own limits.
      const limits: Limit[] = trusted ? [here] : [here, ['account-' + name, MAX_ACCOUNT_FAILS], ['site', MAX_SITE_FAILS]];
      const wait = await this.limiter.wait(limits);
      if (wait) return { error: waitMessage(wait) };
      // Always spend the hashing time so a missing account looks the same as a wrong password.
      const hash = password.length > 200 ? '' : await scrypt(password, u?.salt || '00'.repeat(16));
      if (!u || !u.hash || !safeEqual(hash, u.hash)) {
        await this.limiter.miss(limits);
        return { error: 'That email and password do not match.' };
      }
      await this.limiter.clear(here[0]);
      return this.signedIn(u);
    });
  }

  private async inTurn<T>(name: string, fn: () => Promise<T>): Promise<T> {
    if (this.waiting >= MAX_WAITING) throw new HttpError(429, 'Too many people are signing in right now. Try again in a minute.');
    this.waiting += 1;
    const before = this.turns.get(name) || Promise.resolve();
    const run = before.then(fn, fn);
    const done = run.catch(() => undefined);
    this.turns.set(name, done);
    try {
      return await run;
    } finally {
      this.waiting -= 1;
      if (this.turns.get(name) === done) this.turns.delete(name);
    }
  }

  private async signedIn(u: User): Promise<{ user: User }> {
    await this.state.update<User[]>('users', (cur) => {
      const list = cur || [];
      const me = list.find((x) => x.id === u.id);
      if (me) me.lastLoginAt = new Date().toISOString();
      return list;
    });
    return { user: u };
  }

  // ------------------------------------------------------------ accounts

  async createOwner(email: string, name: string, password: string): Promise<User> {
    const salt = randomBytes(16).toString('hex');
    const hash = await scrypt(password, salt);
    let made: User | null = null;
    await this.state.update<User[]>('users', (cur) => {
      const list = cur || [];
      if (list.length) return undefined;
      made = {
        id: token(9),
        email,
        name,
        role: 'owner',
        hash,
        salt,
        createdAt: new Date().toISOString(),
        lastLoginAt: new Date().toISOString(),
        tokenVersion: 1,
        linkHash: '',
        linkExpires: '',
      };
      list.push(made);
      return list;
    });
    if (!made) throw new HttpError(409, 'An owner account already exists.');
    return made;
  }

  /** Add a person and return the one-time link token they use to choose a password. */
  async invite(email: string, name: string, role: Role): Promise<{ user: User; token: string }> {
    const t = token();
    let made: User | null = null;
    let clash = false;
    await this.state.update<User[]>('users', (cur) => {
      const list = cur || [];
      if (list.some((u) => u.email.toLowerCase() === email.toLowerCase())) {
        clash = true;
        return undefined;
      }
      made = {
        id: token(9),
        email,
        name,
        role,
        hash: '',
        salt: '',
        createdAt: new Date().toISOString(),
        lastLoginAt: '',
        tokenVersion: 1,
        linkHash: sha256(t),
        linkExpires: new Date(Date.now() + LINK_HOURS * 3600_000).toISOString(),
      };
      list.push(made);
      return list;
    });
    if (clash) throw new HttpError(409, 'Someone with that email already has access.');
    return { user: made!, token: t };
  }

  /** New one-time link for an existing person (a fresh invite or a password reset). */
  async newLink(userId: string): Promise<string | null> {
    const t = token();
    let ok = false;
    await this.state.update<User[]>('users', (cur) => {
      const u = (cur || []).find((x) => x.id === userId);
      if (!u) return undefined;
      u.linkHash = sha256(t);
      u.linkExpires = new Date(Date.now() + LINK_HOURS * 3600_000).toISOString();
      ok = true;
      return cur!;
    });
    return ok ? t : null;
  }

  async linkInfo(t: string): Promise<User | null> {
    const h = sha256(t);
    const u = (await this.users()).find((x) => x.linkHash && safeEqual(x.linkHash, h));
    if (!u || new Date(u.linkExpires).getTime() < Date.now()) return null;
    return u;
  }

  /** Use a one-time link to set a password. Signs out every other session of that person. */
  async useLink(t: string, password: string, name?: string): Promise<User | null> {
    const found = await this.linkInfo(t);
    if (!found) return null;
    const salt = randomBytes(16).toString('hex');
    const hash = await scrypt(password, salt);
    let out: User | null = null;
    await this.state.update<User[]>('users', (cur) => {
      const u = (cur || []).find((x) => x.id === found.id);
      // Checked again here, so a link used twice at the same moment works only once.
      if (!u || u.linkHash !== sha256(t)) return undefined;
      u.salt = salt;
      u.hash = hash;
      u.linkHash = '';
      u.linkExpires = '';
      u.tokenVersion += 1;
      u.lastLoginAt = new Date().toISOString();
      if (name) u.name = name;
      out = u;
      return cur!;
    });
    return out;
  }

  async changePassword(userId: string, current: string, next: string): Promise<string | null> {
    const u = await this.byId(userId);
    if (!u) return 'Account not found.';
    if (!safeEqual(await scrypt(current, u.salt || '00'.repeat(16)), u.hash || 'x')) return 'Your current password is not right.';
    const salt = randomBytes(16).toString('hex');
    const hash = await scrypt(next, salt);
    await this.state.update<User[]>('users', (cur) => {
      const me = (cur || []).find((x) => x.id === userId);
      if (!me) return undefined;
      me.salt = salt;
      me.hash = hash;
      me.tokenVersion += 1;
      return cur!;
    });
    return null;
  }

  async updateUser(userId: string, patch: { name?: string; role?: Role }): Promise<string | null> {
    let err: string | null = null;
    await this.state.update<User[]>('users', (cur) => {
      const list = cur || [];
      const u = list.find((x) => x.id === userId);
      if (!u) {
        err = 'Account not found.';
        return undefined;
      }
      if (patch.role && patch.role !== u.role) {
        if (u.role === 'owner' && list.filter((x) => x.role === 'owner').length === 1) {
          err = 'A site needs at least one owner.';
          return undefined;
        }
        u.role = patch.role;
        u.tokenVersion += 1;
      }
      if (patch.name !== undefined) u.name = patch.name;
      return list;
    });
    return err;
  }

  async removeUser(userId: string): Promise<string | null> {
    let err: string | null = null;
    await this.state.update<User[]>('users', (cur) => {
      const list = cur || [];
      const u = list.find((x) => x.id === userId);
      if (!u) {
        err = 'Account not found.';
        return undefined;
      }
      if (u.role === 'owner' && list.filter((x) => x.role === 'owner').length === 1) {
        err = 'A site needs at least one owner.';
        return undefined;
      }
      return list.filter((x) => x.id !== userId);
    });
    return err;
  }
}
