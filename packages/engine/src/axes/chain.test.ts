import { describe, expect, it } from 'vitest';
import type { Answer, Item } from '../types.ts';
import { animals } from '../../../../tests/fixtures/puzzles.ts';
import { alphabetical, longer, newer } from './index.ts';
import { longestChain, type ScalarAxisModel } from './chain.ts';
import { compareItems, hasField, hasRequiredFields } from './fields.ts';
import { letterCount, normalize } from '../validate/normalize.ts';

declare const console: { log(...args: unknown[]): void };

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });
const ans = (form: string, extra: Partial<Item> = {}): Answer => ({ item: item(form, form, extra), form, typed: form });

const key = (i: number) => {
  let s = '';
  do {
    s = 'abcdefghijklmnopqrstuvwxyz'[i % 26] + s;
    i = Math.floor(i / 26);
  } while (i > 0);
  return 'k' + s;
};

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  let s = seed;
  const r = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const lengthModel: ScalarAxisModel<number> = {
  options: (it) => [it.name, ...it.aliases].filter((f) => normalize(f)).map((form) => ({ form, value: letterCount(form) })),
  isTight: (a, b) => b - a === 1,
};

describe('longer: leading "the" is ignored (lead decision)', () => {
  it('counts "The Lion King" and "Lion King" as 8 letters', () => {
    expect(longer.isValidNext(ans('The Lion King'), ans('Frozen Two'))).toBe(true); // 8 -> 9
    expect(longer.isTightStep(ans('The Lion King'), ans('Frozen Two'))).toBe(true);
    expect(longer.isValidNext(ans('Lion King'), ans('The Lion King'))).toBe(false); // 8 -> 8
    expect(longer.rejectReason(ans('The Lion King'), ans('Up'))).toBe("Must be longer than 'The Lion King' (8 letters)");
  });
});

describe('chains only use forms the matcher resolves to the item', () => {
  it('does not count an item whose only form is owned by another item', () => {
    // "Puma" is a's name, so typing it always gives a; b can never be played.
    const items = [item('a', 'Puma', { aliases: ['Cougar'] }), item('b', 'Puma')];
    expect(alphabetical.maxChainLength(items)).toBe(1);
    expect(longer.maxChainLength(items)).toBe(1);
  });

  it('a name beats another item’s alias', () => {
    // b's alias "Lion" resolves to a, so b only has "Mountain cat" (11 letters)
    const items = [item('a', 'Lion'), item('b', 'Puma', { aliases: ['Lion', 'Mountain cat'] })];
    const chain = longestChain(items, lengthModel);
    expect(chain.map((c) => [c.item.id, c.form])).toEqual([
      ['a', 'Lion'],
      ['b', 'Mountain cat'],
    ]);
  });

  it('resolves against the whole list when computing the well-known subset', () => {
    // b is well-known but its name is owned by a (smaller id); a is not well-known.
    const items = [item('a', 'Mercury', { popularity: 0.1 }), item('b', 'Mercury', { popularity: 0.9 })];
    const s = alphabetical.difficultyStats(items);
    expect(s.maxChain).toBe(1);
    expect(s.maxChainCommon).toBe(0);
  });

  it('newer resolves only among items that have a year', () => {
    // a has no year, so it isn't in a Newer puzzle and b's "Nosferatu" alias is reachable.
    const items = [item('a', 'Nosferatu'), item('b', 'Nosferatu', { year: 1922 }), item('c', 'Metropolis', { year: 1927 })];
    expect(newer.maxChainLength(items)).toBe(2);
  });
});

describe('order independence', () => {
  it('builds the same chain whatever the order of the list', () => {
    const items = [
      ...animals.items,
      item('z1', 'Mercury'), item('z0', 'Mercury', { aliases: ['Quicksilver'] }),
      item('y1', 'Puma'), item('y2', 'Jaguar', { aliases: ['Puma', 'Onca'] }),
    ];
    const base = longestChain(items, lengthModel).map((c) => [c.item.id, c.form, c.value]);
    const baseAlpha = alphabetical.difficultyStats(items);
    for (let seed = 1; seed <= 25; seed++) {
      const s = shuffled(items, seed);
      expect(longestChain(s, lengthModel).map((c) => [c.item.id, c.form, c.value])).toEqual(base);
      expect(alphabetical.difficultyStats(s)).toEqual(baseAlpha);
      expect(longer.difficultyStats(s)).toEqual(longer.difficultyStats(items));
    }
  });
});

describe('longestChain scale', () => {
  it('follows a 20,000-item augmenting path without overflowing the stack', () => {
    // Item i can take value i or i+1 and greedily takes i. The last item (id "z") can only take
    // value 0, which forces one augmenting path that shifts all 20,000 items up by one.
    const n = 20_000;
    const items: Item[] = [];
    for (let i = 0; i < n; i++) items.push(item(`i${String(i).padStart(6, '0')}`, `v${i}`, { v: i }));
    items.push(item('z', 'last', { v: -1 }));
    const model: ScalarAxisModel<number> = {
      options: (it) => ((it.v as number) < 0 ? [{ form: it.name, value: 0 }] : [{ form: 'a', value: it.v as number }, { form: 'b', value: (it.v as number) + 1 }]),
      isTight: (a, b) => b - a === 1,
    };
    const chain = longestChain(items, model, () => true);
    expect(chain).toHaveLength(n + 1);
    expect(chain[0]!.item.id).toBe('z');
    expect(chain[n]!.form).toBe('b');
  });

  it('alphabetical handles 20,000 items with colliding aliases', () => {
    const n = 20_000;
    const items: Item[] = [];
    for (let i = 0; i < n; i++) items.push(item(`i${i}`, key(i), { aliases: [key(i + 1)] }));
    items.push(item('x', key(0)));
    expect(alphabetical.maxChainLength(items)).toBe(n); // "x" shares i0's name and loses on id
  });

  // Target: difficultyStats (two chains + index) < 500ms and maxChainLength < 250ms on 10,000
  // items. Medians of 3 runs after a warm-up are asserted against 3x the target (headroom for
  // parallel test workers).
  it('computes 10,000-item chains and stats quickly', () => {
    const items: Item[] = Array.from({ length: 10_000 }, (_, i) =>
      item(`i${i}`, key(i * 7) + 'name'.slice(0, i % 5), { aliases: i % 3 ? [key(i) + ' alias'] : [], year: 1800 + (i % 225), popularity: (i % 10) / 10 }),
    );
    const medianMs = (fn: () => void) => {
      fn(); // warm-up
      const times: number[] = [];
      for (let k = 0; k < 3; k++) {
        const t0 = Date.now();
        fn();
        times.push(Date.now() - t0);
      }
      return [...times].sort((a, b) => a - b)[1]!;
    };
    for (const axis of [alphabetical, longer, newer]) {
      const s = axis.difficultyStats(items);
      expect(s.maxChain).toBeGreaterThan(0);
      const statsMs = medianMs(() => axis.difficultyStats(items));
      const chainMs = medianMs(() => axis.maxChainLength(items));
      console.log(`[bench] ${axis.id} on 10,000 items: difficultyStats ${statsMs}ms, maxChainLength ${chainMs}ms (maxChain ${s.maxChain})`);
      expect(statsMs).toBeLessThan(500 * 3);
      expect(chainMs).toBeLessThan(250 * 3);
    }
  });
});

describe('fields', () => {
  it('year must be a finite integer', () => {
    expect(hasField(item('a', 'A', { year: 1999 }), 'year')).toBe(true);
    expect(hasField(item('a', 'A', { year: -300 }), 'year')).toBe(true);
    for (const year of [undefined, null, '1999', 1999.5, Number.NaN, Infinity]) {
      expect(hasField(item('a', 'A', { year: year as number }), 'year'), String(year)).toBe(false);
    }
  });

  it('other fields: present, finite if a number, non-blank if a string', () => {
    expect(hasField(item('a', 'A', { height_m: 3.5 }), 'height_m')).toBe(true);
    expect(hasField(item('a', 'A', { height_m: Number.NaN }), 'height_m')).toBe(false);
    expect(hasField(item('a', 'A', { country: 'FR' }), 'country')).toBe(true);
    expect(hasField(item('a', 'A', { country: ' ' }), 'country')).toBe(false);
    expect(hasField(item('a', 'A'), 'country')).toBe(false);
    expect(hasRequiredFields(item('a', 'A', { year: 2000 }), ['year'])).toBe(true);
    expect(hasRequiredFields(item('a', 'A'), [])).toBe(true);
  });

  it('compareItems orders by id, then name, without locale rules', () => {
    const sorted = [item('b', 'X'), item('B', 'X'), item('a', 'Z'), item('a', 'Y')].sort(compareItems);
    expect(sorted.map((i) => `${i.id}:${i.name}`)).toEqual(['B:X', 'a:Y', 'a:Z', 'b:X']);
  });
});
