import { describe, expect, it } from 'vitest';
import type { Axis, CategoryMeta, DifficultyStats, Item } from '@ascend/engine';
import { DEFAULT_SCHEDULER_CONFIG } from '@ascend/scheduler';
import {
  assignBands,
  bandCuts,
  bandFor,
  difficultyScore,
  isPlayable,
  resolveThresholds,
  scorePairs,
} from './score-pairs.ts';
import { batchRows, canonicalJson, validateCategory, validateItem } from './upload-bank.ts';

const T = DEFAULT_SCHEDULER_CONFIG.playable; // { minMaxChainCommon: 15, maxMaxChain: 400, minCommonCount: 20 }

function stats(partial: Partial<DifficultyStats>): DifficultyStats {
  return { maxChain: 100, maxChainCommon: 30, commonCount: 60, tightDensity: 0.5, ...partial };
}

/** A fake axis whose stats are derived from the item count, so tests can steer them. */
function fakeAxis(id: string, requiredFields: string[], fn: (items: Item[]) => DifficultyStats): Axis {
  return {
    id,
    name: id,
    requiredFields,
    instruction: () => '',
    isValidNext: () => true,
    isTightStep: () => false,
    rejectReason: () => '',
    maxChainLength: (items) => items.length,
    difficultyStats: fn,
  };
}

function category(id: string, n: number, available_fields: string[] = []): [CategoryMeta, Item[]] {
  const items = Array.from({ length: n }, (_, i) => ({ id: `${id}-${i}`, name: `Item ${i}`, aliases: [], year: 1900 + i }));
  return [{ id, name: id, item_count: n, available_fields, tags: [] }, items];
}

describe('isPlayable', () => {
  it('requires all three thresholds', () => {
    expect(isPlayable(stats({}), T)).toBe(true);
    expect(isPlayable(stats({ maxChainCommon: 14 }), T)).toBe(false);
    expect(isPlayable(stats({ maxChainCommon: 15 }), T)).toBe(true);
    expect(isPlayable(stats({ maxChain: 401 }), T)).toBe(false);
    expect(isPlayable(stats({ maxChain: 400 }), T)).toBe(true);
    expect(isPlayable(stats({ commonCount: 19 }), T)).toBe(false);
    expect(isPlayable(stats({ commonCount: 20 }), T)).toBe(true);
  });
});

describe('difficultyScore', () => {
  it('is 1 at the thresholds with no tight steps and 0 with plenty of options', () => {
    expect(difficultyScore(stats({ maxChainCommon: 15, commonCount: 20, tightDensity: 0 }), T)).toBe(1);
    expect(difficultyScore(stats({ maxChainCommon: 60, commonCount: 160, tightDensity: 1 }), T)).toBe(0);
  });

  it('stays within 0..1 for out-of-range stats', () => {
    for (const s of [
      stats({ maxChainCommon: 0, commonCount: 0, tightDensity: -1 }),
      stats({ maxChainCommon: 10_000, commonCount: 10_000, tightDensity: 5 }),
      stats({ tightDensity: Number.NaN }),
    ]) {
      const d = difficultyScore(s, T);
      expect(d).toBeGreaterThanOrEqual(0);
      expect(d).toBeLessThanOrEqual(1);
    }
  });

  it('gets harder with fewer common chain options, fewer common items and lower tight density', () => {
    const base = stats({ maxChainCommon: 30, commonCount: 60, tightDensity: 0.5 });
    const d = difficultyScore(base, T);
    expect(difficultyScore({ ...base, maxChainCommon: 20 }, T)).toBeGreaterThan(d);
    expect(difficultyScore({ ...base, commonCount: 30 }, T)).toBeGreaterThan(d);
    expect(difficultyScore({ ...base, tightDensity: 0.2 }, T)).toBeGreaterThan(d);
  });
});

describe('bands', () => {
  it('cuts tertiles', () => {
    expect(bandCuts([0.1, 0.2, 0.3, 0.4, 0.5, 0.6])).toEqual([0.2, 0.4]);
    expect(bandFor(0.2, [0.2, 0.4])).toBe('easy');
    expect(bandFor(0.3, [0.2, 0.4])).toBe('medium');
    expect(bandFor(0.41, [0.2, 0.4])).toBe('hard');
  });

  it('balances playable pairs by rank, even with ties, and bands unplayable ones by cut', () => {
    const rows = Array.from({ length: 9 }, (_, i) => ({
      categoryId: `c${i}`,
      axisId: 'a',
      playable: true,
      difficulty: 0.5,
      stats: stats({}),
    }));
    rows.push({ categoryId: 'z', axisId: 'a', playable: false, difficulty: 0.9, stats: stats({}) });
    const banded = assignBands(rows);
    const count = (b: string) => banded.filter((p) => p.playable && p.band === b).length;
    expect([count('easy'), count('medium'), count('hard')]).toEqual([3, 3, 3]);
    expect(banded.find((p) => p.categoryId === 'z')?.band).toBe('hard');
    // Deterministic: ties broken by id.
    expect(banded.filter((p) => p.band === 'easy').map((p) => p.categoryId)).toEqual(['c0', 'c1', 'c2']);
  });

  it('computes tertiles per axis, so every axis has easy, medium and hard pairs', () => {
    // Axis "low" is uniformly easier than axis "high"; global tertiles would make all "low" easy.
    const mk = (axisId: string, base: number) =>
      Array.from({ length: 6 }, (_, i) => ({
        categoryId: `c${i}`,
        axisId,
        playable: true,
        difficulty: base + i * 0.01,
        stats: stats({}),
      }));
    const unplayable = [
      { categoryId: 'u1', axisId: 'low', playable: false, difficulty: 0.0, stats: stats({}) },
      { categoryId: 'u2', axisId: 'high', playable: false, difficulty: 0.95, stats: stats({}) },
    ];
    const banded = assignBands([...mk('low', 0.1), ...mk('high', 0.8), ...unplayable]);
    for (const axisId of ['low', 'high']) {
      const bands = banded.filter((p) => p.axisId === axisId && p.playable).map((p) => p.band);
      expect(bands.filter((b) => b === 'easy')).toHaveLength(2);
      expect(bands.filter((b) => b === 'medium')).toHaveLength(2);
      expect(bands.filter((b) => b === 'hard')).toHaveLength(2);
    }
    // Unplayable pairs use their own axis' cuts.
    expect(banded.find((p) => p.categoryId === 'u1')?.band).toBe('easy');
    expect(banded.find((p) => p.categoryId === 'u2')?.band).toBe('hard');
  });
});

describe('scorePairs', () => {
  const axisAny = fakeAxis('any', [], (items) =>
    stats({ maxChain: items.length, maxChainCommon: Math.floor(items.length / 2), commonCount: items.length }),
  );
  const axisYear = fakeAxis('year', ['year'], (items) => stats({ maxChain: items.length }));
  const axisBroken = fakeAxis('broken', [], () => {
    throw new Error('not implemented');
  });

  it('only scores axes whose required fields the category has, and collects axis errors', () => {
    const [small, smallItems] = category('small', 20);
    const [big, bigItems] = category('big', 500, ['year']);
    const [mid, midItems] = category('mid', 100, ['year']);
    const lists = new Map([
      ['small', smallItems],
      ['big', bigItems],
      ['mid', midItems],
    ]);
    const { pairs, errors, skipped } = scorePairs([small, big, mid], (id) => lists.get(id), [axisAny, axisYear, axisBroken], T);
    expect(pairs.map((p) => `${p.categoryId}/${p.axisId}`)).toEqual(['big/any', 'big/year', 'mid/any', 'mid/year', 'small/any']);
    expect(skipped).toBe(1); // small x year
    expect(errors).toHaveLength(3);
    expect(errors.every((e) => e.axisId === 'broken')).toBe(true);
    const get = (c: string, a: string) => pairs.find((p) => p.categoryId === c && p.axisId === a)!;
    expect(get('small', 'any').playable).toBe(false); // maxChainCommon 10 < 15
    expect(get('big', 'any').playable).toBe(false); // maxChain 500 > 400
    expect(get('mid', 'any').playable).toBe(true);
    for (const p of pairs) {
      expect(p.difficulty).toBeGreaterThanOrEqual(0);
      expect(p.difficulty).toBeLessThanOrEqual(1);
      expect(['easy', 'medium', 'hard']).toContain(p.band);
    }
  });

  it('reports a missing answer list as an error', () => {
    const [meta] = category('ghost', 50);
    const { pairs, errors } = scorePairs([meta], () => undefined, [axisAny], T);
    expect(pairs).toHaveLength(0);
    expect(errors[0]?.error).toBe('answer list missing');
  });
});

describe('resolveThresholds', () => {
  it('merges numeric DB values over the defaults', () => {
    expect(resolveThresholds(undefined)).toEqual(T);
    expect(resolveThresholds({ minMaxChainCommon: 12, maxMaxChain: 'x' })).toEqual({ ...T, minMaxChainCommon: 12 });
  });
});

describe('upload-bank validation helpers', () => {
  it('validates items against the Item contract', () => {
    expect(validateItem({ id: 'Q1', name: 'Lion', aliases: [], popularity: 0.5, qid: 'Q1', year: 1999 }, 'x')).toEqual([]);
    expect(validateItem({ id: '', name: 'Lion', aliases: [] }, 'x')).toHaveLength(1);
    expect(validateItem({ id: 'a', name: 'Lion', aliases: 'Puma' }, 'x')).toHaveLength(1);
    expect(validateItem({ id: 'a', name: 'Lion', aliases: [], popularity: 2 }, 'x')).toHaveLength(1);
    expect(validateItem({ id: 'a', name: 'Lion', aliases: [], year: 1999.5 }, 'x')).toHaveLength(1);
    expect(validateItem({ id: 'a', name: 'Lion', aliases: [], qid: 'L1' }, 'x')).toHaveLength(1);
  });

  it('checks item_count and available_fields coverage', () => {
    const items: Item[] = [
      { id: 'a', name: 'A', aliases: [], year: 1 },
      { id: 'b', name: 'B', aliases: [] },
    ];
    const ok = validateCategory({ id: 'cat', name: 'Cat', item_count: 2, available_fields: [], tags: [] }, items);
    expect(ok.errors).toEqual([]);
    const bad = validateCategory({ id: 'Cat!', name: 'Cat', item_count: 3, available_fields: ['year'], tags: [] }, items);
    expect(bad.errors).toHaveLength(3);
  });

  it('canonicalJson ignores key order; batchRows respects limits', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }));
    const batches = batchRows(Array.from({ length: 7 }, (_, i) => ({ i })), 3, 1_000_000);
    expect(batches.map((b) => b.length)).toEqual([3, 3, 1]);
    expect(batchRows([{ big: 'x'.repeat(50) }, { big: 'y'.repeat(50) }], 10, 60)).toHaveLength(2);
  });
});
