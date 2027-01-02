/**
 * Design values as unpublished work.
 *
 * A new value for one of the site's theme variables is kept the way a wording change is: as a draft
 * of the file it is written in, next to every other unpublished change, so it is reviewed, published
 * and undone through the same steps. The draft differs from the published file in that one value only.
 */
import { ThemeError, themeVariables, writeThemeValue, type ThemeVariable } from '../engine/theme.ts';
import { get } from './api.ts';
import { getState, putDraft, type Draft } from './store.ts';

export const STYLES_MOVED = "The site's styles have changed since they were read. Open the page again and make the change once more.";
export const STYLES_BUSY = 'This file has other unpublished changes in the way. Publish or discard them, then make the change once more.';

export interface ThemeList {
  /** The version of the site the list was read from. */
  head: string;
  variables: ThemeVariable[];
}

/** The site's design values, as they are published. */
export const loadTheme = (): Promise<ThemeList> => get<ThemeList>('theme');

/** Where a published variable is in a file with unpublished changes: the same one, counted from the top. */
function sameVariable(path: string, published: string, current: string, variable: ThemeVariable): ThemeVariable {
  const before = themeVariables({ path, content: published });
  const at = before.findIndex((v) => v.start === variable.start && v.end === variable.end && v.name === variable.name && v.value === variable.value);
  if (at < 0) throw new ThemeError(STYLES_MOVED);
  if (current === published) return before[at];
  const now = themeVariables({ path, content: current });
  const found = now[at];
  if (now.length !== before.length || !found || found.name !== variable.name || found.where !== variable.where) throw new ThemeError(STYLES_BUSY);
  return found;
}

/**
 * The draft of a file after one design value is changed in it. `file` is the published file, and
 * `draft` what is already waiting for it, if anything. Every other byte stays as it was. Throws a
 * ThemeError, whose message is a sentence for the person, when the value cannot be used.
 */
export function draftWithValue(file: { path: string; content: string; sha: string }, draft: Draft | undefined, variable: ThemeVariable, value: string): Draft {
  const published = draft ? draft.baseContent : file.content;
  const current = draft ? draft.content : file.content;
  const target = sameVariable(file.path, published, current, variable);
  let content: string;
  try {
    content = writeThemeValue(current, target, value.trim());
  } catch (e) {
    if (e instanceof ThemeError) throw e;
    throw new ThemeError(STYLES_MOVED);
  }
  return { ...(draft ?? { path: file.path, baseSha: file.sha, baseContent: file.content }), content, updatedAt: Date.now() };
}

/** The value a variable has in unpublished work, or undefined while it is as published. */
export function unpublishedValue(variable: ThemeVariable, drafts: Record<string, Draft> = getState().drafts): string | undefined {
  const draft = drafts[variable.file];
  if (!draft) return undefined;
  try {
    const now = sameVariable(variable.file, draft.baseContent, draft.content, variable).value;
    return now === variable.value ? undefined : now;
  } catch {
    return undefined;
  }
}

/**
 * Keep a new value for a design variable as unpublished work. Setting a variable back to its
 * published value takes the change out again. Resolves to null when it is kept, or to a sentence
 * for the person when it is not.
 */
export async function saveThemeValue(variable: ThemeVariable, value: string): Promise<string | null> {
  try {
    let draft: Draft | undefined = getState().drafts[variable.file];
    const file = draft
      ? { path: variable.file, content: draft.baseContent, sha: draft.baseSha ?? '' }
      : { path: variable.file, ...(await get<{ content: string; sha: string }>(`file?path=${encodeURIComponent(variable.file)}`)) };
    // Something else may have been saved for this file while it was being read.
    draft = getState().drafts[variable.file] ?? draft;
    putDraft(draftWithValue(file, draft, variable, value));
    return null;
  } catch (e) {
    return e instanceof Error && e.message ? e.message : 'The change could not be kept. Try again in a minute.';
  }
}
