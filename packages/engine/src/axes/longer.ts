import type { Answer, Axis, Item } from '../types.ts';
import { letterCount, normalize } from '../validate/normalize.ts';
import { longestChain, scalarDifficultyStats, type ChainOption, type ScalarAxisModel } from './chain.ts';

/** Every usable form of an item with its letter count (forms that normalize to "" can't be typed). */
function lengthOptions(item: Item): ChainOption<number>[] {
  const out: ChainOption<number>[] = [];
  for (const form of [item.name, ...(item.aliases ?? [])]) {
    if (typeof form !== 'string' || !normalize(form)) continue;
    out.push({ form, value: letterCount(form) });
  }
  return out;
}

const model: ScalarAxisModel<number> = { options: lengthOptions, isTight: (a, b) => b - a === 1 };

/**
 * Each answer must have strictly more letters (letterCount(form): letters and digits only).
 * Tight step: exactly 1 letter longer.
 * instruction: "Each answer must have more letters than your last."
 * rejectReason: "Must be longer than '<prev.form>' (<n> letters)"
 */
export const longer: Axis = {
  id: 'longer',
  name: 'Longer',
  requiredFields: [],
  instruction: () => 'Each answer must have more letters than your last.',
  isValidNext: (prev: Answer, next: Answer) => letterCount(next.form) > letterCount(prev.form),
  isTightStep: (prev: Answer, next: Answer) => letterCount(next.form) - letterCount(prev.form) === 1,
  rejectReason: (prev: Answer) => `Must be longer than '${prev.form}' (${letterCount(prev.form)} letters)`,
  maxChainLength: (items: Item[]) => longestChain(items, model).length,
  difficultyStats: (items: Item[]) => scalarDifficultyStats(items, model),
};
