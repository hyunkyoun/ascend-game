import { describe, expect, it } from 'vitest';
import { longer } from '@ascend/engine';
import { animals, films } from '../fixtures/puzzles.ts';
import { a, answer, expectSaneStats, item } from './helpers.ts';

describe('longer axis: identity', () => {
  it('has id "longer" and name "Longer"', () => {
    expect(longer.id).toBe('longer');
    expect(longer.name).toBe('Longer');
  });

  it('requires no item fields', () => {
    expect(longer.requiredFields).toEqual([]);
  });

  it('instruction is "Each answer must have more letters than your last."', () => {
    expect(longer.instruction(animals)).toBe('Each answer must have more letters than your last.');
    expect(longer.instruction(films)).toBe('Each answer must have more letters than your last.');
  });
});

describe('longer axis: isValidNext', () => {
  it('accepts an answer with strictly more letters', () => {
    expect(longer.isValidNext(a('Cat'), a('Bear'))).toBe(true);
    expect(longer.isValidNext(a('Ox'), a('Hippopotamus'))).toBe(true);
  });

  it('rejects an answer with the same number of letters', () => {
    expect(longer.isValidNext(a('Bear'), a('Lion'))).toBe(false);
  });

  it('rejects an answer with fewer letters', () => {
    expect(longer.isValidNext(a('Lion'), a('Cat'))).toBe(false);
  });

  it('ignores spaces and punctuation when counting ("T. rex" has 4 letters)', () => {
    expect(longer.isValidNext(a('Lion'), a('T. rex'))).toBe(false);
    expect(longer.isValidNext(a('Cat'), a('T. rex'))).toBe(true);
    expect(longer.isValidNext(a('T. rex'), a('Tiger'))).toBe(true);
    expect(longer.isValidNext(a('Up'), a('E.T.'))).toBe(false); // 2 letters vs 2 letters
  });

  it('counts an accented letter as one letter ("Amélie" has 6)', () => {
    expect(longer.isValidNext(a('Psycho'), a('Amélie'))).toBe(false);
    expect(longer.isValidNext(a('Alien'), a('Amélie'))).toBe(true);
  });

  it('counts digits as letters', () => {
    expect(longer.isValidNext(a('Jaws'), a('R2-D2'))).toBe(false); // 4 vs 4
    expect(longer.isValidNext(a('Jaws'), a('WALL-E 2'))).toBe(true); // 4 vs 6
  });

  it('measures the answer forms, not the canonical item names', () => {
    const cougar = item('Cougar', { aliases: ['Puma', 'Mountain lion'] });
    // "Cougar" has 6 letters, but the player said "Puma" (4).
    expect(longer.isValidNext(answer(cougar, 'Puma'), a('Tiger'))).toBe(true);
    expect(longer.isValidNext(a('Tiger'), answer(cougar, 'Puma'))).toBe(false);
    expect(longer.isValidNext(a('Tiger'), answer(cougar, 'Mountain lion'))).toBe(true);
  });
});

describe('longer axis: isTightStep', () => {
  it('is tight when exactly 1 letter longer', () => {
    expect(longer.isTightStep(a('Cat'), a('Bear'))).toBe(true);
    expect(longer.isTightStep(a('Ox'), a('Yak'))).toBe(true);
  });

  it('is not tight when 2 or more letters longer', () => {
    expect(longer.isTightStep(a('Cat'), a('Zebra'))).toBe(false);
    expect(longer.isTightStep(a('Ox'), a('Hippopotamus'))).toBe(false);
  });

  it('counts letters the same way as isValidNext', () => {
    expect(longer.isTightStep(a('Cat'), a('T. rex'))).toBe(true); // 3 -> 4
    expect(longer.isTightStep(a('Up'), a('Amélie'))).toBe(false); // 2 -> 6
    expect(longer.isTightStep(a('Psycho'), a('Vertigo'))).toBe(true); // 6 -> 7
  });

  it('uses the answer form, not the canonical name', () => {
    const cougar = item('Cougar', { aliases: ['Puma'] });
    expect(longer.isTightStep(answer(cougar, 'Puma'), a('Tiger'))).toBe(true); // 4 -> 5
    expect(longer.isTightStep(a('Cat'), answer(cougar, 'Puma'))).toBe(true); // 3 -> 4
  });
});

describe('longer axis: rejectReason', () => {
  it('reads "Must be longer than \'<prev.form>\' (<n> letters)"', () => {
    expect(longer.rejectReason(a('Lion'), a('Cat'))).toBe("Must be longer than 'Lion' (4 letters)");
  });

  it('counts letters of the previous form, ignoring punctuation', () => {
    expect(longer.rejectReason(a('T. rex'), a('Ox'))).toBe("Must be longer than 'T. rex' (4 letters)");
    expect(longer.rejectReason(a('Mountain lion'), a('Ox'))).toBe("Must be longer than 'Mountain lion' (12 letters)");
  });

  it('quotes the previous form (alias), not the canonical name', () => {
    const cougar = item('Cougar', { aliases: ['Puma'] });
    expect(longer.rejectReason(answer(cougar, 'Puma', 'pumas'), a('Cat'))).toBe(
      "Must be longer than 'Puma' (4 letters)",
    );
  });
});

describe('longer axis: maxChainLength', () => {
  it('is 0 for an empty list and 1 for a single item', () => {
    expect(longer.maxChainLength([])).toBe(0);
    expect(longer.maxChainLength([item('Lion')])).toBe(1);
  });

  it('counts one item per distinct letter count', () => {
    // 3, 3, 4, 5 -> chain of 3
    expect(longer.maxChainLength([item('Cat'), item('Dog'), item('Bear'), item('Eagle')])).toBe(3);
  });

  it('counts letters ignoring punctuation', () => {
    // "T. rex" (4) and "Bear" (4) collide
    expect(longer.maxChainLength([item('T. rex'), item('Bear')])).toBe(1);
  });

  it('lets an item fit by using an alias of a different length', () => {
    // Cat 3, Dog 3 (or "Hound" 5), Bear 4 -> Cat, Bear, Hound
    const list = [item('Cat'), item('Dog', { aliases: ['Hound'] }), item('Bear')];
    expect(longer.maxChainLength(list)).toBe(3);
    expect(longer.maxChainLength([item('Cat'), item('Dog'), item('Bear')])).toBe(2);
  });

  it('uses each item at most once, even if it has several names', () => {
    expect(longer.maxChainLength([item('Cougar', { aliases: ['Puma', 'Mountain lion'] })])).toBe(1);
  });

  it('computes the fixture animals: one item per distinct letter count', () => {
    // Distinct counts available in the fixture (names and aliases):
    // 2 Ox, 3 Cat, 4 Bear, 5 Camel, 6 Beaver, 7 Giraffe, 8 Aardvark, 9 Alligator,
    // 10 Chimpanzee, 12 Hippopotamus / Mountain lion -> 10 distinct counts (no 11-letter name).
    expect(longer.maxChainLength(animals.items)).toBe(10);
  });
});

describe('longer axis: difficultyStats', () => {
  const list = [
    item('Ox', { popularity: 0.9 }),
    item('Cat', { popularity: 0.6 }),
    item('Bear', { popularity: 0.5 }),
    item('Eagle', { popularity: 0.2 }),
    item('Beaver'),
  ];

  it('returns the required numeric fields within sane bounds', () => {
    expectSaneStats(longer.difficultyStats(list));
    expectSaneStats(longer.difficultyStats(animals.items));
  });

  it('maxChain equals maxChainLength of the whole list', () => {
    expect(longer.difficultyStats(list).maxChain).toBe(longer.maxChainLength(list));
  });

  it('counts items with popularity >= 0.5 as well-known', () => {
    expect(longer.difficultyStats(list).commonCount).toBe(3);
  });

  it('maxChainCommon is the longest chain using only well-known items', () => {
    expect(longer.difficultyStats(list).maxChainCommon).toBe(3);
  });
});
