/** Accounts, passwords, invites and signed session cookies. No outside service involved. */
import { createHash, createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import type { Role, StateStore, User } from './types.ts';

const SESSION_DAYS = 14;
const LINK_HOURS = 72;
const MAX_FAILS = 6;
const LOCK_MINUTES = 15;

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

function safeEqual(a: string, b: string): boolean {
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
  constructor(
    private state: StateStore,
    private secret: string,
  ) {}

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

  /** Returns the user, or a message to show. Slows down guessing by locking after repeated misses. */
  async login(email: string, password: string, ip: string): Promise<{ user?: User; error?: string }> {
    const key = sha256(`${email.toLowerCase()}|${ip}`).slice(0, 32);
    const now = Date.now();
    const fails = (await this.state.get<Record<string, { n: number; until: number }>>('login-fails')) || {};
    const f = fails[key];
    if (f && f.until > now) {
      const mins = Math.ceil((f.until - now) / 60000);
      return { error: `Too many tries. Wait ${mins} minute${mins === 1 ? '' : 's'} and try again.` };
    }
    const u = (await this.users()).find((x) => x.email.toLowerCase() === email.toLowerCase());
    // Always spend the hashing time so a missing account looks the same as a wrong password.
    const hash = await scrypt(password, u?.salt || '00'.repeat(16));
    if (!u || !u.hash || !safeEqual(hash, u.hash)) {
      await this.state.update<Record<string, { n: number; until: number }>>('login-fails', (cur) => {
        const all = cur || {};
        for (const k of Object.keys(all)) if (all[k].until < now - 3600_000 && all[k].n < MAX_FAILS) delete all[k];
        const e = all[key] || { n: 0, until: 0 };
        e.n += 1;
        if (e.n >= MAX_FAILS) {
          e.until = now + LOCK_MINUTES * 60000;
          e.n = 0;
        }
        all[key] = e;
        return all;
      });
      return { error: 'That email and password do not match.' };
    }
    if (f) {
      await this.state.update<Record<string, unknown>>('login-fails', (cur) => {
        if (!cur || !(key in cur)) return undefined;
        delete cur[key];
        return cur;
      });
    }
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
    if (!made) throw new Error('An owner account already exists.');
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
    if (clash) throw new Error('Someone with that email already has access.');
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
      if (!u || !u.linkHash) return undefined;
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
