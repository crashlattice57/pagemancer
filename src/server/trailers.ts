/** The lines a publish adds at the end of its commit message, and how History tells them from a person's own words. */
import pkg from '../../package.json' with { type: 'json' };
import { cleanName } from './text.ts';

/** Marks a commit made from the editor. The rest of the line is the email of the person who pressed Publish or Undo. */
export const TRAILER = 'Site-Admin:';
const MADE_WITH = 'Published-with: Pagemancer';

/** The release this copy belongs to, such as 0.9.0. */
export const RELEASE: string = pkg.version;

/** The end of a commit message made for a person. `publishedWith` adds the line that names Pagemancer and its version. */
export function trailers(email: string, publishedWith = false): string {
  return `\n\n${TRAILER} ${cleanName(email)}` + (publishedWith ? `\n${MADE_WITH} ${RELEASE}` : '');
}

/** Whether a line of a commit message says the commit was made from the editor. */
export const viaEditor = (line: string): boolean => line.startsWith(TRAILER);

/** Whether a line of a commit message was added by the editor, so History leaves it out. */
export const isTrailer = (line: string): boolean => viaEditor(line) || /^Published-with: Pagemancer(\s|$)/.test(line);
