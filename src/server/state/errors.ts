/** Saved account data that exists but cannot be used. Never treated as "nothing saved yet". */
export class StateError extends Error {
  constructor(
    readonly key: string,
    readonly reason: string,
  ) {
    super(`The saved "${key}" data cannot be used: ${reason}`);
  }
}

/** A save that stopped because the version it replaces could not be kept first. Nothing was changed. */
export class StateBackupError extends Error {
  constructor(
    readonly key: string,
    readonly reason: string,
  ) {
    super(`The saved "${key}" data was not changed, because a copy of it could not be kept first: ${reason}`);
  }
}

type Shape = (value: unknown) => boolean;

const list: Shape = (v) => Array.isArray(v);
const book: Shape = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** What each reader expects to get back. A key that is not listed here takes any value that is not empty. */
const SHAPES: Record<string, Shape> = {
  users: (v) => list(v) && (v as unknown[]).every((u) => book(u) && typeof (u as { email?: unknown }).email === 'string'),
  'login-fails': book,
  requests: list,
};

/** Throws when a stored value is not what its reader expects, so a damaged file is never read as an empty one. */
export function checkState(key: string, value: unknown): void {
  const ok = value !== null && value !== false && value !== 0 && value !== '' && (SHAPES[key] ?? (() => true))(value);
  if (!ok) throw new StateError(key, 'it does not hold what the editor saved there');
}
