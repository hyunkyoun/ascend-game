import type { Item } from '../types.ts';
import { TYPO } from '../scoring/config.ts';
import { boundedEditDistance, editDistance, normalize } from './normalize.ts';
import { pluralForms } from './plurals.ts';
import { compareItems } from '../axes/fields.ts';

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

/** One lookup key. Lower rank wins when two items share a key; ties keep the earlier item. */
interface Entry {
  item: Item;
  itemIdx: number;
  /** The original name or alias string. */
  form: string;
  /** Normalized length of `form`; drives the typo allowance. */
  formKeyLen: number;
  /**
   * exact: 0 = name, 1 = alias. plural: 0 = explicit plural, 1 = rule plural of name, 2 = of alias.
   * Remaining ties go to the smaller item id (items are indexed in id order, first one wins).
   */
  rank: number;
}

interface Candidate {
  key: string;
  entry: Entry;
  /** Max edit distance allowed for this candidate. */
  allowed: number;
  /** Tie-break within one item: name before alias, exact key before plural key. */
  pref: number;
  /** charMask(key), for a cheap lower bound on the edit distance. */
  mask: number;
  /** The key's digits in order ("playstation4" -> "4"); a typo match needs identical digits. */
  digits: string;
}

/** Digits of a normalized key, in order. Typos never change them: "Halo" is not "Halo 3". */
function digitsOf(key: string): string {
  return key.replace(/[^0-9]/g, '');
}

/** Bit set of the characters in a key: a-z -> bits 0..25, digits share bits 26..31. */
/** @internal exported for tests */
export function charMask(key: string): number {
  let m = 0;
  for (let i = 0; i < key.length; i++) {
    const c = key.charCodeAt(i);
    m |= 1 << (c >= 97 ? c - 97 : 26 + ((c - 48) % 6));
  }
  return m;
}

function popcount(x: number): number {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}

/**
 * Lower bound on the edit distance between two keys: every character present in one key and
 * absent from the other needs its own edit (transpositions never add or remove characters).
 */
export function maskBound(a: number, b: number): number {
  const x = popcount(a & ~b);
  const y = popcount(b & ~a);
  return x > y ? x : y;
}

/** Edit distance allowed by TYPO for a candidate whose normalized name has `len` characters. */
function allowedTypos(len: number): number {
  if (len <= TYPO.exactMaxLen) return 0;
  if (len <= TYPO.oneEditMaxLen) return 1;
  return 2;
}
const MAX_TYPOS = 2;

class Index implements MatchIndex {
  readonly itemCount: number;
  readonly exact = new Map<string, Entry>();
  readonly plural = new Map<string, Entry>();
  /** Typo candidates bucketed by key length. */
  readonly byLength = new Map<number, Candidate[]>();

  constructor(items: Item[]) {
    this.itemCount = items.length;
    const put = (map: Map<string, Entry>, key: string, entry: Entry) => {
      if (!key) return;
      const prev = map.get(key);
      if (!prev || entry.rank < prev.rank) map.set(key, entry);
    };

    // Index in id order so every tie-break is independent of the list order.
    const sorted = [...items].sort(compareItems);
    sorted.forEach((item, itemIdx) => {
      const forms: { form: string; key: string; rank: number }[] = [];
      for (const [form, rank] of [[item.name, 0] as const, ...(item.aliases ?? []).map((a) => [a, 1] as const)]) {
        if (typeof form !== 'string') continue;
        const key = normalize(form);
        if (key) forms.push({ form, key, rank });
      }
      if (forms.length === 0) return;
      for (const f of forms) put(this.exact, f.key, { item, itemIdx, form: f.form, formKeyLen: f.key.length, rank: f.rank });

      // Explicit plurals: attribute each to the closest name/alias (the name on ties).
      for (const p of item.plurals ?? []) {
        if (typeof p !== 'string') continue;
        const key = normalize(p);
        if (!key) continue;
        let best = forms[0]!;
        let bestD = Infinity;
        for (const f of forms) {
          const d = editDistance(key, f.key);
          if (d < bestD) {
            bestD = d;
            best = f;
          }
        }
        put(this.plural, key, { item, itemIdx, form: best.form, formKeyLen: best.key.length, rank: 0 });
      }
      // Rule-based plurals of the name and each alias.
      for (const f of forms) {
        for (const p of pluralForms(f.form)) {
          const key = normalize(p);
          if (key === f.key) continue;
          put(this.plural, key, { item, itemIdx, form: f.form, formKeyLen: f.key.length, rank: f.rank + 1 });
        }
      }
    });

    const addCandidate = (key: string, entry: Entry, isPlural: boolean) => {
      // Never more tolerance than the key itself allows: a short irregular plural ("mice")
      // is exact-only even though its singular ("mouse") allows one edit.
      const allowed = Math.min(allowedTypos(entry.formKeyLen), allowedTypos(key.length));
      if (allowed === 0) return;
      let bucket = this.byLength.get(key.length);
      if (!bucket) this.byLength.set(key.length, (bucket = []));
      const pref = (entry.form === entry.item.name ? 0 : 2) + (isPlural ? 1 : 0);
      bucket.push({ key, entry, allowed, pref, mask: charMask(key), digits: digitsOf(key) });
    };
    for (const [key, entry] of this.exact) addCandidate(key, entry, false);
    for (const [key, entry] of this.plural) if (!this.exact.has(key)) addCandidate(key, entry, true);
  }

  /**
   * Unique closest item within its allowed distance, or null when none or ambiguous.
   * Candidates whose digits differ from the input's are never considered, so a typo can't
   * credit a different numbered item ("playstation 4" vs "PlayStation 3", "doom" vs "Doom 3").
   */
  typo(key: string): Entry | null {
    const len = key.length;
    const mask = charMask(key);
    const digits = digitsOf(key);
    let best = MAX_TYPOS + 1;
    let winner: Candidate | null = null;
    let ambiguous = false;
    for (let l = len - MAX_TYPOS; l <= len + MAX_TYPOS; l++) {
      const bucket = this.byLength.get(l);
      if (!bucket) continue;
      const lenDiff = Math.abs(l - len);
      for (const c of bucket) {
        if (lenDiff > c.allowed || c.digits !== digits) continue;
        const limit = c.allowed < best ? c.allowed : best;
        if (lenDiff > limit || maskBound(mask, c.mask) > limit) continue;
        const d = boundedEditDistance(key, c.key, limit);
        if (d > limit) continue;
        if (d < best) {
          best = d;
          winner = c;
          ambiguous = false;
        } else if (winner && c.entry.item !== winner.entry.item) {
          ambiguous = true;
        } else if (winner && (c.pref < winner.pref || (c.pref === winner.pref && c.key < winner.key))) {
          winner = c; // same item via several keys: prefer its name, then a fixed key order
        }
      }
    }
    return ambiguous || !winner ? null : winner.entry;
  }
}

/**
 * Indexes item.name, item.aliases, item.plurals and rule-based plurals
 * (s, es, ies, ves, plus common irregulars) of the name and each alias.
 * When two items share a key, a canonical-name match wins over an alias match.
 */
export function buildMatchIndex(items: Item[]): MatchIndex {
  return new Index(items);
}

/**
 * Exact key match first (name/alias), then plural, then typo tolerance (see TYPO):
 * a typo match is accepted only if exactly one item is within the allowed distance
 * at the minimum distance found. A typo match also needs the same digits as the input
 * ("playstation 4" never matches "PlayStation 3", "halo" never matches "Halo 3").
 */
export function matchInput(index: MatchIndex, input: string): MatchResult {
  if (!(index instanceof Index)) throw new Error('matchInput: index was not built by buildMatchIndex');
  const key = normalize(input);
  if (!key) return { ok: false };
  const exact = index.exact.get(key);
  if (exact) return { ok: true, item: exact.item, form: exact.form, via: 'exact' };
  const plural = index.plural.get(key);
  if (plural) return { ok: true, item: plural.item, form: plural.form, via: 'plural' };
  const typo = index.typo(key);
  if (typo) return { ok: true, item: typo.item, form: typo.form, via: 'typo' };
  return { ok: false };
}
