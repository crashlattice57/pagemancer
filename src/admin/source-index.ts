import type { EditableComponent } from '../engine/components.ts';
import type { ImpactMap } from '../engine/impact.ts';
import type { SourceEntry } from '../engine/live-types.ts';
import { get } from './api.ts';

interface SourceIndex {
  head: string;
  entries: SourceEntry[];
  impact?: ImpactMap;
  components?: EditableComponent[];
}

let pending: Promise<SourceIndex> | undefined;
let cached: { index: SourceIndex; until: number } | undefined;

export function clearIndex() {
  pending = undefined;
  cached = undefined;
}

/** Coalesce dashboard prefetch and editor entry. Never persist source in browser storage. */
export function readIndex(head?: string, refresh = false): Promise<SourceIndex> {
  if (refresh) clearIndex();
  if (pending) {
    const inFlight = pending;
    return inFlight.then(index => head && head !== index.head ? readIndex(head, true) : index);
  }
  if (head && cached?.index.head === head && cached.until > Date.now()) return Promise.resolve(cached.index);
  const request = get<SourceIndex>('source/index').then(index => {
    if (pending === request) cached = { index, until: Date.now() + 20000 };
    return index;
  }).finally(() => {
    if (pending === request) pending = undefined;
  });
  pending = request;
  return request;
}
