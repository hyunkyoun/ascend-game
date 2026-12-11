import type { Answer, Axis, CategoryMeta, Item } from '../types.ts';
import { normalize } from '../validate/normalize.ts';
import { longestChain, scalarDifficultyStats, type ChainOption, type ScalarAxisModel } from './chain.ts';
import { hasField } from './fields.ts';

/** The item's year if it has a valid one (an integer), else null. */
function yearOf(item: Item): number | null {
  return hasField(item, 'year') ? (item.year as number) : null;
}

/** An item has one year whichever form is used; items without a year can't be chained. */
function yearOptions(item: Item): ChainOption<number>[] {
  const year = yearOf(item);
  if (year === null) return [];
  for (const form of [item.name, ...(item.aliases ?? [])]) {
    if (typeof form === 'string' && normalize(form)) return [{ form, value: year }];
  }
  return [];
}

const model: ScalarAxisModel<number> = { options: yearOptions, isTight: (a, b) => b - a <= 5 };

/**
 * Each answer must be from a strictly later year (item.year). Requires `year`.
 * Tight step: within 5 years (next.year - prev.year <= 5).
 * instruction: "Each answer must be newer than your last." For categories tagged 'people'
 *   (year = birth year): "Each person must be born later than your last."; tagged
 *   'office-holders' (year = start of office): "Each answer must have taken office later than
 *   your last." ('people' wins if both tags are present.)
 * rejectReason: "Must be newer than '<prev.form>' (<prev.year>)" in every category (it
 *   receives no category; the year in brackets keeps it clear).
 * Items without a year are never a valid next answer.
 */
export const newer: Axis = {
  id: 'newer',
  name: 'Newer',
  requiredFields: ['year'],
  instruction: (category: CategoryMeta) => {
    const tags = category.tags ?? [];
    if (tags.includes('people')) return 'Each person must be born later than your last.';
    if (tags.includes('office-holders')) return 'Each answer must have taken office later than your last.';
    return 'Each answer must be newer than your last.';
  },
  isValidNext: (prev: Answer, next: Answer) => {
    const p = yearOf(prev.item);
    const n = yearOf(next.item);
    return p !== null && n !== null && n > p;
  },
  isTightStep: (prev: Answer, next: Answer) => {
    const p = yearOf(prev.item);
    const n = yearOf(next.item);
    return p !== null && n !== null && n - p <= 5;
  },
  rejectReason: (prev: Answer) => {
    const p = yearOf(prev.item);
    return p === null ? `Must be newer than '${prev.form}'` : `Must be newer than '${prev.form}' (${p})`;
  },
  maxChainLength: (items: Item[]) => longestChain(items, model).length,
  difficultyStats: (items: Item[]) => scalarDifficultyStats(items, model),
};
