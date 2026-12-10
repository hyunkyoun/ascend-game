import type { Answer, Axis, Item } from '../types.ts';
import { normalize } from '../validate/normalize.ts';
import { longestChain, scalarDifficultyStats, type ChainOption, type ScalarAxisModel } from './chain.ts';

/** Order of the characters a normalized key can start with. */
const ORDER = '0123456789abcdefghijklmnopqrstuvwxyz';

/** Tight between two normalized keys: same first character, or the next one. */
function tightKeys(prev: string, next: string): boolean {
  const p = ORDER.indexOf(prev.charAt(0));
  const n = ORDER.indexOf(next.charAt(0));
  if (p < 0 || n < 0) return false;
  return n === p || n === p + 1;
}

/** Every usable form of an item as an alphabetical key (forms that normalize to "" can't be typed). */
function keyOptions(item: Item): ChainOption<string>[] {
  const out: ChainOption<string>[] = [];
  for (const form of [item.name, ...(item.aliases ?? [])]) {
    if (typeof form !== 'string') continue;
    const value = normalize(form);
    if (value) out.push({ form, value });
  }
  return out;
}

const model: ScalarAxisModel<string> = { options: keyOptions, isTight: tightKeys };

/**
 * Each answer must come strictly later in the alphabet (compare normalize(form)).
 * Tight step: same first letter, or the next letter.
 * instruction: "Each answer must come later in the alphabet than your last."
 * rejectReason: "Must come after '<prev.form>' alphabetically"
 */
export const alphabetical: Axis = {
  id: 'alphabetical',
  name: 'Alphabetical',
  requiredFields: [],
  instruction: () => 'Each answer must come later in the alphabet than your last.',
  isValidNext: (prev: Answer, next: Answer) => normalize(next.form) > normalize(prev.form),
  isTightStep: (prev: Answer, next: Answer) => tightKeys(normalize(prev.form), normalize(next.form)),
  rejectReason: (prev: Answer) => `Must come after '${prev.form}' alphabetically`,
  maxChainLength: (items: Item[]) => longestChain(items, model).length,
  difficultyStats: (items: Item[]) => scalarDifficultyStats(items, model),
};
