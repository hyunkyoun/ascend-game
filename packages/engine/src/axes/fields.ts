/**
 * Item field checks shared by the run engine (which items take part in a puzzle) and the axes
 * (which items can be chained). A required field counts as present only if it has the right type.
 */
import type { Item } from '../types.ts';

/** Type checks for known fields. Unknown fields: not null/undefined, finite if a number, non-blank if a string. */
const FIELD_CHECKS: Record<string, (value: unknown) => boolean> = {
  year: (v) => typeof v === 'number' && Number.isInteger(v),
};

export function hasField(item: Item, field: string): boolean {
  const v = item[field];
  if (v === undefined || v === null) return false;
  const check = FIELD_CHECKS[field];
  if (check) return check(v);
  if (typeof v === 'number') return Number.isFinite(v);
  if (typeof v === 'string') return v.trim() !== '';
  return true;
}

export function hasRequiredFields(item: Item, fields: readonly string[]): boolean {
  for (const f of fields) if (!hasField(item, f)) return false;
  return true;
}

/** Deterministic, locale-independent item order: by id, then name. Used for every tie-break. */
export function compareItems(a: Item, b: Item): number {
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return 0;
}
