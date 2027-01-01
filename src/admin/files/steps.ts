import { exportPage, type Document } from './document.ts';
import type { Files, Site } from './archive.ts';

export type TextEdit = { path: string; index: number; text: string };
export type Edit = TextEdit | { path: string; bytes: Uint8Array };
/** One press of Undo. `was` is the wording a text edit replaced, so the same words can be found on other pages. */
export type Step = { edits: Edit[]; was?: string };
export type Docs = Map<string, Document>;

/** What differs from the original files after these steps, one entry for each field and picture. */
export function changesAfter(steps: Step[], docs: Docs, files: Files): Map<string, Edit> {
  const changes = new Map<string, Edit>();
  for (const change of steps.flatMap((s) => s.edits)) {
    const key = JSON.stringify([change.path, 'index' in change ? change.index : null]);
    const original =
      'index' in change
        ? docs.get(change.path)!.values[change.index] === change.text
        : change.bytes === files.get(change.path);
    if (original) changes.delete(key);
    else changes.set(key, change);
  }
  return changes;
}
/** The current wording of every page that has a text change. */
export function wordingAfter(changes: Iterable<Edit>, docs: Docs): Map<string, string[]> {
  const pages = new Map<string, string[]>();
  for (const c of changes) {
    if (!('index' in c)) continue;
    if (!pages.has(c.path)) pages.set(c.path, [...docs.get(c.path)!.values]);
    pages.get(c.path)![c.index] = c.text;
  }
  return pages;
}
export function changedFiles(changes: Iterable<Edit>, docs: Docs): Files {
  const list = [...changes];
  const updates: Files = new Map();
  for (const c of list) if ('bytes' in c) updates.set(c.path, c.bytes);
  for (const [path, words] of wordingAfter(list, docs))
    updates.set(path, new TextEncoder().encode(exportPage(docs.get(path)!, words)));
  return updates;
}
/** Add the same new wording in other places to an edit. The result is still one step, so one Undo takes it all back. */
export function together(step: Step, places: { path: string; index: number }[]): Step {
  const first = step.edits[0] as TextEdit;
  return { ...step, edits: [...step.edits, ...places.map(({ path, index }) => ({ path, index, text: first.text }))] };
}
export const pagesIn = (step: Step) => new Set(step.edits.map((e) => e.path)).size;
