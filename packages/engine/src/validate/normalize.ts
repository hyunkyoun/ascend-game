import { notImplemented } from '../notImplemented.ts';

/**
 * Matching key: NFKD, strip accents/diacritics, lowercase, drop a leading "the ",
 * remove every character that is not a-z or 0-9.
 * normalize("  The Café-Racer! ") === "caferacer"
 */
export function normalize(input: string): string {
  return notImplemented('normalize');
}

/** Letters and digits in the form, ignoring spaces and punctuation (accents folded). letterCount("T. rex") === 4 */
export function letterCount(form: string): number {
  return notImplemented('letterCount');
}

/** Damerau-Levenshtein (optimal string alignment) distance. */
export function editDistance(a: string, b: string): number {
  return notImplemented('editDistance');
}
