import { StateBackupError, StateError } from './state/errors.ts';

/** Only errors with a message safe for the editor may cross the API boundary. */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** A request GitHub did not fulfil. `status` is GitHub's own answer, or 0 when there was no answer at all. */
export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers?: Headers,
  ) {
    super(`GitHub ${status}: ${message.slice(0, 180)}`);
  }
}

export interface OwnerError {
  status: number;
  message: string;
  extra?: Record<string, unknown>;
}

/**
 * What the person at the editor is told about a failure, or null when it is not a failure this code knows.
 * This is the one place where another service's answer is turned into a sentence, so none of its own text gets through.
 */
export function ownerError(e: unknown): OwnerError | null {
  if (e instanceof HttpError) return { status: e.status, message: e.message, extra: e.extra };
  if (e instanceof StateError) {
    if (/^(?:users|login-fails|sessions|invites)(?:\/|$)/.test(e.key)) {
      return { status: 503, message: "The saved sign-ins on this site can't be read, so nobody can sign in. Ask your developer to check the editor's data." };
    }
    if (/^requests(?:\/|$)/.test(e.key)) {
      return { status: 503, message: "The saved requests on this site can't be read right now. Ask your developer to check the editor's data." };
    }
    return { status: 503, message: "Some of the editor's saved data can't be read right now. Ask your developer to check it." };
  }
  if (e instanceof StateBackupError) {
    const what = /^(?:users|login-fails|sessions|invites)(?:\/|$)/.test(e.key) ? 'saved sign-ins' : /^requests(?:\/|$)/.test(e.key) ? 'saved requests' : 'saved data';
    return { status: 503, message: `The editor couldn't keep a safety copy of its ${what}, so nothing was changed. Ask your developer to check that the editor's data folder has free space and can be written to, then try again.` };
  }
  if (e instanceof GitHubError) {
    const s = e.status;
    if (s === 401) return { status: 502, message: "GitHub no longer accepts this site's access key. Ask your developer to renew it." };
    if (s === 429 || (s === 403 && (e.headers?.get('x-ratelimit-remaining') === '0' || e.headers?.has('retry-after')))) {
      return { status: 503, message: 'GitHub is limiting requests from this site right now. Try again in a few minutes.' };
    }
    if (s === 403) return { status: 502, message: "GitHub refused this change. Ask your developer to check what the site's access key is allowed to do." };
    if (s === 404) return { status: 502, message: "GitHub can't find this site's repository or branch. Ask your developer to check the editor's settings." };
    if (s === 0 || s >= 500) return { status: 503, message: "GitHub isn't answering right now. Nothing was lost. Try again in a minute." };
    return { status: 502, message: 'GitHub could not save that. Try again in a minute, and if it keeps happening ask your developer.' };
  }
  return null;
}
