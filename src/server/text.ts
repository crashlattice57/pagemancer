import { HttpError } from './errors.ts';

const strict = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * A file's bytes as text, for anything that may be shown for editing, checked or written back.
 * Bytes that are not UTF-8 are refused, never guessed at, so saving cannot damage them. A byte order mark stays in the text.
 */
export function readText(bytes: Uint8Array): string {
  try {
    return strict.decode(bytes);
  } catch {
    throw new HttpError(422, "This page is saved in an older text format, so it can't be edited here. Ask your developer to save it as UTF-8.");
  }
}

/** The same, for reading many files at once: one that cannot be read is left out by the caller. */
export function tryText(bytes: Uint8Array): string | null {
  try {
    return strict.decode(bytes);
  } catch {
    return null;
  }
}

/** A commit note as it is stored: line breaks and tabs stay, other control characters go. */
export function cleanNote(text: string): string {
  return text.replace(/[\u0000-\u0008\u000b-\u001f]/g, '');
}

/** A person's name or email as it is stored on a commit: one line, with no control characters. */
export function cleanName(text: string): string {
  return text.replace(/[\u0000-\u001f]/g, '');
}
