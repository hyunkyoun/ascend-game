import { describe, expect, it } from 'vitest';
import type { Answer, CategoryMeta, Item } from '../types.ts';
import { animals, films } from '../../../../tests/fixtures/puzzles.ts';
import { alphabetical, longer, newer } from './index.ts';
import { axisFitsCategory, getAxis, hasAxis, listAxes } from './registry.ts';
import { longestChain } from './chain.ts';

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });
const ans = (form: string, extra: Partial<Item> = {}): Answer => ({ item: item(form, form, extra), form, typed: form });
const meta: CategoryMeta = { id: 'x', name: 'X', item_count: 0, available_fields: [], tags: [] };

describe('registry', () => {
  it('registers the three built-in axes in order', () => {
    expect(listAxes().map((a) => a.id)).toEqual(['alphabetical', 'longer', 'newer']);
    expect(getAxis('newer')).toBe(newer);
    expect(hasAxis('longer')).toBe(true);
    expect(hasAxis('nope')).toBe(false);
    expect(() => getAxis('nope')).toThrow();
  });

  it('pairs axes only with categories that have the required fields', () => {
    expect(axisFitsCategory(newer, films)).toBe(true);
    expect(axisFitsCategory(newer, animals)).toBe(false);
    expect(axisFitsCategory(alphabetical, animals)).toBe(true);
  });

  it('has the documented ids, names and required fields', () => {
    expect([alphabetical.name, longer.name, newer.name]).toEqual(['Alphabetical', 'Longer', 'Newer']);
    expect(alphabetical.requiredFields).toEqual([]);
    expect(longer.requiredFields).toEqual([]);
    expect(newer.requiredFields).toEqual(['year']);
  });
});

describe('alphabetical', () => {
  it('instruction', () => {
    expect(alphabetical.instruction(meta)).toBe('Each answer must come later in the alphabet than your last.');
  });

  it('requires a strictly later normalized form', () => {
    expect(alphabetical.isValidNext(ans('Lion'), ans('Tiger'))).toBe(true);
    expect(alphabetical.isValidNext(ans('Tiger'), ans('Lion'))).toBe(false);
    expect(alphabetical.isValidNext(ans('Lion'), ans('lion'))).toBe(false); // equal is not later
    expect(alphabetical.isValidNext(ans('Lion'), ans('Lionfish'))).toBe(true); // prefix comes first
    expect(alphabetical.isValidNext(ans('Mountain lion'), ans('Mountainous'))).toBe(true); // spaces ignored
  });

  it('ignores case, accents, punctuation and a leading "the"', () => {
    expect(alphabetical.isValidNext(ans('alien'), ans('Amélie'))).toBe(true);
    expect(alphabetical.isValidNext(ans('Titanic'), ans('The Matrix'))).toBe(false); // "matrix"
    expect(alphabetical.isValidNext(ans('Jaws'), ans('The Matrix'))).toBe(true);
    expect(alphabetical.isValidNext(ans('E.T.'), ans('Eagle'))).toBe(false); // "eagle" < "et"
  });

  it('tight = same first letter or the next letter', () => {
    expect(alphabetical.isTightStep(ans('Aardvark'), ans('Alligator'))).toBe(true);
    expect(alphabetical.isTightStep(ans('Alligator'), ans('Bear'))).toBe(true);
    expect(alphabetical.isTightStep(ans('Alligator'), ans('Camel'))).toBe(false);
    expect(alphabetical.isTightStep(ans('Yak'), ans('Zebra'))).toBe(true);
    expect(alphabetical.isTightStep(ans('The Matrix'), ans('Nemo'))).toBe(true); // m -> n
    expect(alphabetical.isTightStep(ans('Ant'), ans('Zebra'))).toBe(false);
  });

  it('tight with digits: same digit or the next digit, but never digit -> letter', () => {
    expect(alphabetical.isTightStep(ans('9 to 5'), ans('Alien'))).toBe(false);
    expect(alphabetical.isTightStep(ans('1917'), ans('2001: A Space Odyssey'))).toBe(true);
    expect(alphabetical.isTightStep(ans('1917'), ans('12 Angry Men'))).toBe(true);
    expect(alphabetical.isTightStep(ans('1917'), ans('300'))).toBe(false);
    expect(alphabetical.isTightStep(ans('8 Mile'), ans('9 to 5'))).toBe(true);
    expect(alphabetical.isTightStep(ans('Zebra'), ans('Zorro'))).toBe(true);
  });

  it('rejectReason', () => {
    expect(alphabetical.rejectReason(ans('Lion'), ans('Cat'))).toBe("Must come after 'Lion' alphabetically");
  });

  it('maxChainLength counts items with distinct keys, each once', () => {
    expect(alphabetical.maxChainLength(animals.items)).toBe(animals.items.length);
    expect(alphabetical.maxChainLength([])).toBe(0);
    // Two items with the same name: only one can be used...
    expect(alphabetical.maxChainLength([item('1', 'Mercury'), item('2', 'Mercury')])).toBe(1);
    // ...unless one has an alias to fall back on
    expect(alphabetical.maxChainLength([item('1', 'Mercury'), item('2', 'Mercury', { aliases: ['Quicksilver'] })])).toBe(2);
    // an item appears at most once even with many aliases
    expect(alphabetical.maxChainLength([item('1', 'A', { aliases: ['B', 'C', 'D'] })])).toBe(1);
    // forms that can't be typed don't count
    expect(alphabetical.maxChainLength([item('1', '東京')])).toBe(0);
  });

  it('difficultyStats', () => {
    const items = [
      item('1', 'Ant', { popularity: 0.9 }),
      item('2', 'Bee', { popularity: 0.8 }),
      item('3', 'Cat', { popularity: 0.5 }),
      item('4', 'Eel', { popularity: 0.2 }),
      item('5', 'Emu'),
    ];
    const s = alphabetical.difficultyStats(items);
    expect(s.maxChain).toBe(5);
    expect(s.commonCount).toBe(3); // >= 0.5
    expect(s.maxChainCommon).toBe(3);
    // chain: ant bee cat eel emu -> a>b tight, b>c tight, c>e not, e>e tight = 3/4
    expect(s.tightDensity).toBe(0.75);
    expect(s.itemCount).toBe(5);
    expect(s.distinctValues).toBe(5);
    expect(alphabetical.difficultyStats([]).tightDensity).toBe(0);
  });
});

describe('longer', () => {
  it('instruction', () => {
    expect(longer.instruction(meta)).toBe('Each answer must have more letters than your last.');
  });

  it('requires strictly more letters and digits', () => {
    expect(longer.isValidNext(ans('Cat'), ans('Lion'))).toBe(true);
    expect(longer.isValidNext(ans('Lion'), ans('Bear'))).toBe(false); // equal
    expect(longer.isValidNext(ans('Tiger'), ans('Lion'))).toBe(false);
    expect(longer.isValidNext(ans('T. rex'), ans('Hyena'))).toBe(true); // 4 -> 5, punctuation and spaces ignored
    expect(longer.isValidNext(ans('Amélie'), ans('Psycho'))).toBe(false); // accents count as one letter
  });

  it('tight = exactly one letter longer', () => {
    expect(longer.isTightStep(ans('Cat'), ans('Lion'))).toBe(true);
    expect(longer.isTightStep(ans('Cat'), ans('Tiger'))).toBe(false);
    expect(longer.isTightStep(ans('Mountain lion'), ans('Mountain lions'))).toBe(true);
  });

  it('rejectReason includes the letter count', () => {
    expect(longer.rejectReason(ans('Lion'), ans('Cat'))).toBe("Must be longer than 'Lion' (4 letters)");
    expect(longer.rejectReason(ans('T. rex'), ans('Cat'))).toBe("Must be longer than 'T. rex' (4 letters)");
  });

  it('maxChainLength = distinct letter counts, using each item’s best form', () => {
    // animals: lengths 2(Ox) 3 4 5 6 7 8 9 10 11? (Mountain lion = 12, Hippopotamus = 12, Chimpanzee = 10)
    const lens = new Set(animals.items.flatMap((i) => [i.name, ...i.aliases]).map((f) => f.replace(/[^a-z]/gi, '').length));
    expect(longer.maxChainLength(animals.items)).toBe(lens.size);
    // two 3-letter items, but one has a 5-letter alias
    expect(longer.maxChainLength([item('1', 'Cat'), item('2', 'Dog', { aliases: ['Hound'] })])).toBe(2);
    expect(longer.maxChainLength([item('1', 'Cat'), item('2', 'Dog')])).toBe(1);
    // an item may only be used once even if it has forms of many lengths
    expect(longer.maxChainLength([item('1', 'Ab', { aliases: ['Abc', 'Abcd'] })])).toBe(1);
    // needs augmenting: item 1 can take 3 or 4, item 2 only 3
    expect(longer.maxChainLength([item('1', 'Cat', { aliases: ['Lion'] }), item('2', 'Dog')])).toBe(2);
  });

  it('difficultyStats', () => {
    const items = [item('1', 'Ox', { popularity: 1 }), item('2', 'Cat', { popularity: 1 }), item('3', 'Lion'), item('4', 'Zebra'), item('5', 'Giraffe')];
    const s = longer.difficultyStats(items);
    expect(s.maxChain).toBe(5); // 2 3 4 5 7
    expect(s.maxChainCommon).toBe(2);
    expect(s.commonCount).toBe(2);
    expect(s.tightDensity).toBe(0.75); // 2-3, 3-4, 4-5 tight; 5-7 not
  });
});

describe('newer', () => {
  const y = (form: string, year?: number) => ans(form, year === undefined ? {} : { year });

  it('instruction', () => {
    expect(newer.instruction(meta)).toBe('Each answer must be newer than your last.');
  });

  it('requires a strictly later year', () => {
    expect(newer.isValidNext(y('Jaws', 1975), y('Alien', 1979))).toBe(true);
    expect(newer.isValidNext(y('Alien', 1979), y('Jaws', 1975))).toBe(false);
    expect(newer.isValidNext(y('A', 1979), y('B', 1979))).toBe(false);
  });

  it('never accepts an item without a year', () => {
    expect(newer.isValidNext(y('Jaws', 1975), y('Mystery'))).toBe(false);
    expect(newer.isValidNext(y('Mystery'), y('Jaws', 1975))).toBe(false);
    expect(newer.isValidNext(y('Jaws', 1975), ans('Odd', { year: 'soon' as unknown as number }))).toBe(false);
  });

  it('tight = within 5 years', () => {
    expect(newer.isTightStep(y('A', 1975), y('B', 1980))).toBe(true);
    expect(newer.isTightStep(y('A', 1975), y('B', 1976))).toBe(true);
    expect(newer.isTightStep(y('A', 1975), y('B', 1981))).toBe(false);
  });

  it('rejectReason includes the previous year', () => {
    expect(newer.rejectReason(y('Jaws', 1975), y('Psycho', 1960))).toBe("Must be newer than 'Jaws' (1975)");
    expect(newer.rejectReason(y('Mystery'), y('Psycho', 1960))).toBe("Must be newer than 'Mystery'");
  });

  it('maxChainLength = distinct years among items that have one', () => {
    expect(newer.maxChainLength(films.items)).toBe(14);
    expect(newer.maxChainLength([item('1', 'A', { year: 2000 }), item('2', 'B', { year: 2000 }), item('3', 'C')])).toBe(1);
    expect(newer.maxChainLength([item('1', 'A')])).toBe(0);
  });

  it('difficultyStats', () => {
    const s = newer.difficultyStats(films.items);
    expect(s.maxChain).toBe(14);
    expect(s.commonCount).toBe(0);
    expect(s.maxChainCommon).toBe(0);
    // years: 1927 1942 1958 1960 1975 1979 1982 1985 1997 1999 2001 2009 2010 2019
    // tight (<=5): 58-60, 75-79, 79-82, 82-85, 97-99, 99-01, 09-10 = 7 of 13
    expect(s.tightDensity).toBeCloseTo(7 / 13, 10);
    expect(s.playableCount).toBe(14);
    const withMissing = newer.difficultyStats([...films.items, item('x', 'Untitled')]);
    expect(withMissing.playableCount).toBe(14);
    expect(withMissing.itemCount).toBe(15);
  });
});

describe('longestChain', () => {
  it('returns a valid ascending chain with each item at most once', () => {
    const chain = longestChain(animals.items, {
      options: (it) => [it.name, ...it.aliases].map((form) => ({ form, value: form.replace(/[^a-z]/gi, '').length })),
      isTight: (a, b) => b - a === 1,
    });
    const ids = chain.map((c) => c.item.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (let k = 1; k < chain.length; k++) expect(chain[k]!.value).toBeGreaterThan(chain[k - 1]!.value);
    for (const c of chain) expect([c.item.name, ...c.item.aliases]).toContain(c.form);
  });

  // Correctness at a realistic list size. Scaling is asserted in chain.test.ts; here only a
  // loose backstop on a warm run (typically ~50ms), with a generous timeout for loaded machines.
  it('handles 3,000 items', () => {
    const items = Array.from({ length: 3000 }, (_, i) => item(`i${i}`, `Name${i.toString(36)}x`, { aliases: [`Alias ${i}`], year: 1900 + (i % 120) }));
    expect(alphabetical.maxChainLength(items)).toBe(3000);
    expect(longer.maxChainLength(items)).toBeGreaterThan(0);
    expect(newer.maxChainLength(items)).toBe(120);
    const t0 = Date.now(); // warm run
    alphabetical.maxChainLength(items);
    longer.maxChainLength(items);
    newer.maxChainLength(items);
    expect(Date.now() - t0).toBeLessThan(5_000);
  }, 30_000);
});
