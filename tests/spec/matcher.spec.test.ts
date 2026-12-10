import { describe, expect, it } from 'vitest';
import type { Item, MatchResult } from '@ascend/engine';
import { buildMatchIndex, matchInput } from '@ascend/engine';
import { animals, films } from '../fixtures/puzzles.ts';
import { item } from './helpers.ts';

type Via = 'exact' | 'plural' | 'typo';

function expectMatch(result: MatchResult, itemId: string, form: string, via?: Via): void {
  expect(result.ok, `expected a match for ${itemId} (${form})`).toBe(true);
  if (!result.ok) return;
  expect(result.item.id).toBe(itemId);
  expect(result.form).toBe(form);
  if (via) expect(result.via).toBe(via);
}

function expectNoMatch(result: MatchResult): void {
  expect(result).toEqual({ ok: false });
}

const match = (items: Item[], input: string) => matchInput(buildMatchIndex(items), input);
const animal = (input: string) => match(animals.items, input);
const film = (input: string) => match(films.items, input);

describe('buildMatchIndex', () => {
  it('reports the number of indexed items', () => {
    expect(buildMatchIndex(animals.items).itemCount).toBe(animals.items.length);
    expect(buildMatchIndex([]).itemCount).toBe(0);
  });
});

describe('matchInput: exact names', () => {
  it('matches the canonical name, returning it as the form', () => {
    expectMatch(animal('Lion'), 'a19', 'Lion', 'exact');
  });

  it('ignores case and surrounding whitespace', () => {
    expectMatch(animal('lion'), 'a19', 'Lion', 'exact');
    expectMatch(animal('  LION  '), 'a19', 'Lion', 'exact');
  });

  it('returns no match for something not in the list', () => {
    expectNoMatch(animal('Unicorn'));
    expectNoMatch(animal('Spaceship'));
  });
});

describe('matchInput: aliases', () => {
  it('"Puma" matches Cougar with form "Puma"', () => {
    expectMatch(animal('Puma'), 'a7', 'Puma', 'exact');
  });

  it('multi-word aliases match regardless of spacing and case', () => {
    expectMatch(animal('mountain lion'), 'a7', 'Mountain lion', 'exact');
    expectMatch(animal('MountainLion'), 'a7', 'Mountain lion', 'exact');
  });

  it('when a canonical name and another item\'s alias collide, the canonical name wins', () => {
    const items = [item('Cougar', { id: 'c', aliases: ['Puma'] }), item('Puma', { id: 'p' })];
    expectMatch(match(items, 'Puma'), 'p', 'Puma');
  });
});

describe('matchInput: accents, punctuation and leading "The"', () => {
  it('"Amelie" matches "Amélie" with the accented form', () => {
    expectMatch(film('Amelie'), 'f11', 'Amélie', 'exact');
    expectMatch(film('AMÉLIE'), 'f11', 'Amélie', 'exact');
  });

  it('"ET" matches the alias "E.T."', () => {
    expectMatch(film('ET'), 'f7', 'E.T.', 'exact');
    expectMatch(film('e.t.'), 'f7', 'E.T.', 'exact');
  });

  it('punctuation-free full title matches the canonical name', () => {
    expectMatch(film('et the extra terrestrial'), 'f7', 'E.T. the Extra-Terrestrial', 'exact');
  });

  it('a leading "The" is optional', () => {
    expectMatch(film('Matrix'), 'f10', 'The Matrix', 'exact');
    expectMatch(film('the matrix'), 'f10', 'The Matrix', 'exact');
  });
});

describe('matchInput: plurals (form is always singular)', () => {
  it.each([
    ['Geese', 'a14', 'Goose'],
    ['Mice', 'a20', 'Mouse'],
    ['Oxen', 'a31', 'Ox'],
    ['Wolves', 'a28', 'Wolf'],
    ['Hippopotami', 'a15', 'Hippopotamus'],
  ])('explicit plural "%s" matches %s with form "%s"', (input, id, form) => {
    expectMatch(animal(input), id, form, 'plural');
  });

  describe('rule-based plurals (items with no explicit plurals)', () => {
    const items = [item('Lion'), item('Fox'), item('Butterfly'), item('Wolf'), item('Cougar', { aliases: ['Puma', 'Mountain lion'] })];

    it.each([
      ['Lions', 't:lion', 'Lion'],
      ['Foxes', 't:fox', 'Fox'],
      ['Butterflies', 't:butterfly', 'Butterfly'],
      ['Wolves', 't:wolf', 'Wolf'],
    ])('"%s" matches %s with form "%s"', (input, id, form) => {
      expectMatch(match(items, input), id, form, 'plural');
    });

    it('plurals of aliases match with the alias as the form', () => {
      expectMatch(match(items, 'Pumas'), 't:cougar', 'Puma', 'plural');
      expectMatch(match(items, 'mountain lions'), 't:cougar', 'Mountain lion', 'plural');
    });
  });

  it('a plural of an alias in the fixture keeps the alias form ("Hippos" -> "Hippo")', () => {
    expectMatch(animal('Hippos'), 'a15', 'Hippo', 'plural');
  });

  it('plural matching ignores case', () => {
    expectMatch(animal('GEESE'), 'a14', 'Goose', 'plural');
    expectMatch(animal('lions'), 'a19', 'Lion', 'plural');
  });
});

describe('matchInput: typo tolerance', () => {
  it('names of 4 characters or fewer need an exact match', () => {
    expectNoMatch(animal('Loin')); // Lion, transposition
    expectNoMatch(animal('Lino')); // Lion, transposition
    expectNoMatch(animal('Yek')); // Yak, substitution
    expectNoMatch(animal('Wulf')); // Wolf, substitution
  });

  it('names of 5 characters allow one edit (and the form is the correct spelling)', () => {
    expectMatch(animal('Zebre'), 'a30', 'Zebra', 'typo');
    expectMatch(animal('Tigr'), 'a27', 'Tiger', 'typo');
  });

  it('names of 5 characters reject two edits', () => {
    expectNoMatch(animal('Zabre'));
  });

  it('a transposition counts as one edit', () => {
    expectMatch(animal('Tigre'), 'a27', 'Tiger', 'typo');
    expectMatch(animal('Pengiun'), 'a23', 'Penguin', 'typo');
  });

  it('names of 8 characters allow one edit but not two', () => {
    expectMatch(animal('Kangeroo'), 'a18', 'Kangaroo', 'typo');
    expectNoMatch(animal('Elefant')); // Elephant: p->f and drop h
  });

  it('names of 9 or more characters allow two edits but not three', () => {
    expectMatch(animal('Crokodil'), 'a32', 'Crocodile', 'typo'); // 9 chars, 2 edits
    expectNoMatch(animal('Krokodil')); // 3 edits
    expectMatch(animal('Chimpanze'), 'a33', 'Chimpanzee', 'typo'); // 10 chars, 1 edit
    expectMatch(animal('Chimpenzie'), 'a33', 'Chimpanzee', 'typo'); // 2 edits
    expectNoMatch(animal('Chempenzie')); // 3 edits
  });

  it('typos of aliases resolve to the alias form', () => {
    expectMatch(animal('Mountain lino'), 'a7', 'Mountain lion', 'typo');
  });

  it('an exact match wins over a typo match of another item', () => {
    const items = [item('Mouse'), item('Moose')];
    expectMatch(match(items, 'Moose'), 't:moose', 'Moose', 'exact');
    expectMatch(match(items, 'Mouse'), 't:mouse', 'Mouse', 'exact');
  });

  it('rejects a typo that is equally close to two different items', () => {
    const items = [item('Mouse'), item('Moose')];
    expectNoMatch(match(items, 'Moxse')); // 1 edit from both
  });

  it('accepts a typo when exactly one item is at the minimum distance', () => {
    const items = [item('Mouse'), item('Moose')];
    expectMatch(match(items, 'Mousa'), 't:mouse', 'Mouse', 'typo'); // Mouse 1, Moose 2
    const fish = [item('Butterfly'), item('Butterfish')];
    expectMatch(match(fish, 'Butterfis'), 't:butterfish', 'Butterfish', 'typo'); // 1 vs 2
  });
});
