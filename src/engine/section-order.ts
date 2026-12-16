/** Accept only a complete permutation. Labels and section contents never come from a drop. */
export function sectionOrder(value: string, allowed: readonly string[]): string[] | null {
  const ids = value.split(',');
  if (allowed.length < 2 || ids.length !== allowed.length || new Set(ids).size !== ids.length) return null;
  if (!allowed.every(id => /^[a-zA-Z0-9_-]+$/.test(id) && ids.includes(id)) || new Set(allowed).size !== ids.length) return null;
  return ids;
}

/** The insertion slot counts the remaining sections, excluding the section being moved. */
export function moveSection(order: readonly string[], id: string, slot: number): string[] {
  const result = order.filter(item => item !== id);
  if (result.length !== order.length - 1 || !Number.isInteger(slot) || slot < 0 || slot > result.length) return [...order];
  result.splice(slot, 0, id);
  return result;
}

export function dropSlot(rows: readonly { id: string; top: number; height: number }[], id: string, y: number) {
  const others = rows.filter(row => row.id !== id);
  const index = others.findIndex(row => y < row.top + row.height / 2);
  return index === -1 ? others.length : index;
}

/**
 * How far to scroll while something is held near the top or bottom edge, for the time since the last frame.
 * It depends on time, never on the number of frames, so a slow screen covers the page as fast as a quick one.
 */
export function edgeScroll(y: number, top: number, bottom: number, ms: number, zone = 64, speed = 1500): number {
  const depth = y < top + zone ? (y - top - zone) / zone : y > bottom - zone ? (y - bottom + zone) / zone : 0;
  // A long pause must not throw the page past the place being aimed at.
  return Math.sign(depth) * Math.max(0.2, Math.min(1, depth * depth)) * speed * Math.min(120, Math.max(0, ms)) / 1000;
}
