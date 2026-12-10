/**
 * Small builders shared by the spec tests. Written from the spec only.
 */
import type { Answer, CategoryMeta, Item } from '@ascend/engine';

/** Build an item. `id` defaults to a slug of the name. */
export function item(name: string, extra: Partial<Item> = {}): Item {
  return { id: extra.id ?? `t:${name.toLowerCase()}`, name, aliases: [], ...extra };
}

/** Build an accepted answer. `form` defaults to the item's canonical name. */
export function answer(it: Item, form: string = it.name, typed: string = form): Answer {
  return { item: it, form, typed };
}

/** Shorthand: an answer for a fresh item with the given name (and optional extra fields). */
export function a(name: string, extra: Partial<Item> = {}): Answer {
  return answer(item(name, extra));
}

export function meta(name: string, available_fields: string[] = [], extra: Partial<CategoryMeta> = {}): CategoryMeta {
  return { id: name.toLowerCase(), name, item_count: 0, available_fields, tags: [], ...extra };
}

/** Assert the DifficultyStats contract that holds for any axis and any list. */
export function expectSaneStats(stats: Record<string, number>): void {
  for (const key of ['maxChain', 'maxChainCommon', 'commonCount', 'tightDensity']) {
    if (typeof stats[key] !== 'number' || Number.isNaN(stats[key])) {
      throw new Error(`difficultyStats.${key} must be a number, got ${String(stats[key])}`);
    }
  }
  const { maxChain, maxChainCommon, commonCount, tightDensity } = stats as {
    maxChain: number;
    maxChainCommon: number;
    commonCount: number;
    tightDensity: number;
  };
  if (!(maxChain >= maxChainCommon)) throw new Error(`maxChain (${maxChain}) < maxChainCommon (${maxChainCommon})`);
  if (!(maxChainCommon >= 0)) throw new Error(`maxChainCommon must be >= 0, got ${maxChainCommon}`);
  if (!(commonCount >= 0)) throw new Error(`commonCount must be >= 0, got ${commonCount}`);
  if (!(tightDensity >= 0 && tightDensity <= 1)) throw new Error(`tightDensity must be in [0, 1], got ${tightDensity}`);
}
