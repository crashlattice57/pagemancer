/** Failures told in words the person using the admin can act on. */
import { ApiError } from './api.ts';

export interface ErrorAction {
  label: string;
  run: () => void | Promise<void>;
}

/** A failure whose sentence is ready to show as it is, sometimes with a way out. */
export class Said extends Error {
  constructor(
    message: string,
    public actions: ErrorAction[] = [],
  ) {
    super(message);
  }
}

export const TRY_AGAIN = 'That did not work. Try again.';

/** The sentence to show for a failure. Text the admin did not write itself is never shown. */
export function say(e: unknown): string {
  return e instanceof ApiError || e instanceof Said ? e.message : TRY_AGAIN;
}
