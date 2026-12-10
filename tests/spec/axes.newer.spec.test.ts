import { describe, expect, it } from 'vitest';
import { newer } from '@ascend/engine';
import { films } from '../fixtures/puzzles.ts';
import { answer, expectSaneStats, item } from './helpers.ts';

const film = (name: string, year: number | undefined, extra: Parameters<typeof item>[1] = {}) =>
  answer(item(name, year === undefined ? extra : { year, ...extra }));

describe('newer axis: identity', () => {
  it('has id "newer" and name "Newer"', () => {
    expect(newer.id).toBe('newer');
    expect(newer.name).toBe('Newer');
  });

  it('requires the "year" field', () => {
    expect(newer.requiredFields).toEqual(['year']);
  });

  it('instruction is "Each answer must be newer than your last."', () => {
    expect(newer.instruction(films)).toBe('Each answer must be newer than your last.');
  });
});

describe('newer axis: isValidNext', () => {
  it('accepts an answer from a strictly later year', () => {
    expect(newer.isValidNext(film('Jaws', 1975), film('Alien', 1979))).toBe(true);
    expect(newer.isValidNext(film('Metropolis', 1927), film('Parasite', 2019))).toBe(true);
  });

  it('rejects an answer from the same year', () => {
    expect(newer.isValidNext(film('Alien', 1979), film('Apocalypse Now', 1979))).toBe(false);
  });

  it('rejects an answer from an earlier year', () => {
    expect(newer.isValidNext(film('Titanic', 1997), film('Jaws', 1975))).toBe(false);
  });

  it('rejects a next answer whose item has no year', () => {
    expect(newer.isValidNext(film('Jaws', 1975), film('Mystery Film', undefined))).toBe(false);
  });

  it('compares item years, whichever name the player used', () => {
    const et = item('E.T. the Extra-Terrestrial', { aliases: ['E.T.'], year: 1982 });
    expect(newer.isValidNext(answer(et, 'E.T.'), film('Back to the Future', 1985))).toBe(true);
    expect(newer.isValidNext(film('Alien', 1979), answer(et, 'E.T.'))).toBe(true);
    expect(newer.isValidNext(answer(et, 'E.T.'), film('Alien', 1979))).toBe(false);
  });
});

describe('newer axis: isTightStep', () => {
  it('is tight within 5 years (difference of 1 and of exactly 5)', () => {
    expect(newer.isTightStep(film('A', 1975), film('B', 1976))).toBe(true);
    expect(newer.isTightStep(film('A', 1975), film('B', 1980))).toBe(true);
  });

  it('is not tight at 6 or more years', () => {
    expect(newer.isTightStep(film('A', 1975), film('B', 1981))).toBe(false);
    expect(newer.isTightStep(film('Metropolis', 1927), film('Parasite', 2019))).toBe(false);
  });
});

describe('newer axis: rejectReason', () => {
  it('reads "Must be newer than \'<prev.form>\' (<prev.year>)"', () => {
    expect(newer.rejectReason(film('Alien', 1979), film('Jaws', 1975))).toBe("Must be newer than 'Alien' (1979)");
  });

  it('quotes the previous form (alias), not the canonical name', () => {
    const et = item('E.T. the Extra-Terrestrial', { aliases: ['E.T.'], year: 1982 });
    expect(newer.rejectReason(answer(et, 'E.T.', 'ET'), film('Alien', 1979))).toBe("Must be newer than 'E.T.' (1982)");
  });
});

describe('newer axis: maxChainLength', () => {
  it('is 0 for an empty list and 1 for a single dated item', () => {
    expect(newer.maxChainLength([])).toBe(0);
    expect(newer.maxChainLength([item('Jaws', { year: 1975 })])).toBe(1);
  });

  it('counts one item per distinct year', () => {
    const list = [
      item('A', { year: 1990 }),
      item('B', { year: 1990 }),
      item('C', { year: 1991 }),
      item('D', { year: 2005 }),
    ];
    expect(newer.maxChainLength(list)).toBe(3);
  });

  it('ignores items without a year', () => {
    const list = [item('A', { year: 1990 }), item('B'), item('C')];
    expect(newer.maxChainLength(list)).toBe(1);
    expect(newer.maxChainLength([item('B'), item('C')])).toBe(0);
  });

  it('is not changed by aliases (the year belongs to the item)', () => {
    const list = [item('A', { year: 1990, aliases: ['Alpha'] }), item('B', { year: 1990, aliases: ['Beta'] })];
    expect(newer.maxChainLength(list)).toBe(1);
  });

  it('chains all 14 fixture films (all years distinct)', () => {
    expect(newer.maxChainLength(films.items)).toBe(14);
  });
});

describe('newer axis: difficultyStats', () => {
  const list = [
    item('A', { year: 1990, popularity: 0.9 }),
    item('B', { year: 1995, popularity: 0.7 }),
    item('C', { year: 1995, popularity: 0.5 }),
    item('D', { year: 2000, popularity: 0.1 }),
    item('E', { year: 2010 }),
  ];

  it('returns the required numeric fields within sane bounds', () => {
    expectSaneStats(newer.difficultyStats(list));
    expectSaneStats(newer.difficultyStats(films.items));
  });

  it('maxChain equals maxChainLength of the whole list', () => {
    expect(newer.difficultyStats(list).maxChain).toBe(newer.maxChainLength(list));
  });

  it('counts items with popularity >= 0.5 as well-known', () => {
    expect(newer.difficultyStats(list).commonCount).toBe(3);
  });

  it('maxChainCommon is the longest chain using only well-known items', () => {
    // well-known: 1990, 1995, 1995 -> 2
    expect(newer.difficultyStats(list).maxChainCommon).toBe(2);
  });
});
