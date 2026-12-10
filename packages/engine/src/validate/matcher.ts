import type { Item } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

/** Opaque, precomputed lookup structure for one answer list. Build once per run. */
export interface MatchIndex {
  readonly itemCount: number;
}

export type MatchResult =
  | {
      ok: true;
      item: Item;
      /** The name or alias that matched, exactly as written in item.name / item.aliases. */
      form: string;
      via: 'exact' | 'plural' | 'typo';
    }
  | { ok: false };

/**
 * Indexes item.name, item.aliases, item.plurals and rule-based plurals
 * (s, es, ies, ves, plus common irregulars) of the name and each alias.
 * When two items share a key, a canonical-name match wins over an alias match.
 */
export function buildMatchIndex(items: Item[]): MatchIndex {
  return notImplemented('buildMatchIndex');
}

/**
 * Exact key match first (name/alias), then plural, then typo tolerance (see TYPO):
 * a typo match is accepted only if exactly one item is within the allowed distance
 * at the minimum distance found.
 */
export function matchInput(index: MatchIndex, input: string): MatchResult {
  return notImplemented('matchInput');
}
