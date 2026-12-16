import { sectionOrder } from './section-order.ts';
import type { SourceEntry } from './live-types.ts';

/** A component owns one flat JSON file. Its site controls how the values are rendered. */
export interface ComponentField {
  key: string;
  label: string;
  type?: 'text' | 'textarea' | 'time' | 'select' | 'order';
  options?: readonly { value: string; label: string }[];
  maxLength?: number;
  group?: string;
}

export interface EditableComponent {
  id: string;
  label: string;
  file: string;
  fields: readonly ComponentField[];
}

export function validField(field: ComponentField, value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > (field.maxLength ?? 20000)) return false;
  if (field.type === 'order') return !!sectionOrder(value, field.options?.map(item => item.value) ?? []);
  if (field.type === 'time') return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (field.type === 'select') return !!field.options?.some(item => item.value === value);
  return true;
}

export function componentValues(spec: EditableComponent, content: string): Record<string, string> | null {
  try {
    const data = JSON.parse(content.charCodeAt(0) === 0xfeff ? content.slice(1) : content);
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== spec.fields.length) return null;
    if (!spec.fields.every(f => Object.hasOwn(data, f.key) && validField(f, data[f.key]))) return null;
    return Object.fromEntries(spec.fields.map(f => [f.key, data[f.key]]));
  } catch {
    return null;
  }
}

export interface BoundComponent extends EditableComponent {
  controls: { field: ComponentField; entry: SourceEntry }[];
}

/** Bind by key, never by visible wording. An ambiguous or missing key disables the whole panel. */
export function bindComponents(specs: readonly EditableComponent[], entries: SourceEntry[]): Map<string, BoundComponent> {
  const result = new Map<string, BoundComponent>();
  for (const spec of specs) {
    const values = entries.filter(e => e.file === spec.file && e.kind === 'json-string');
    if (values.length !== spec.fields.length) continue;
    const controls = spec.fields.flatMap(field => {
      const hits = values.filter(e => e.attr === field.key);
      return hits.length === 1 && validField(field, hits[0].text) ? [{ field, entry: hits[0] }] : [];
    });
    if (controls.length === spec.fields.length) result.set(spec.id, { ...spec, controls });
  }
  return result;
}
