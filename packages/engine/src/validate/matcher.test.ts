import { describe, expect, it } from 'vitest';
import type { Item } from '../types.ts';
import { animals, films } from '../../../../tests/fixtures/puzzles.ts';
import { buildMatchIndex, matchInput, type MatchResult } from './matcher.ts';

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });

const animalIndex = buildMatchIndex(animals.items);
const filmIndex = buildMatchIndex(films.items);

function expectMatch(r: MatchResult, id: string, form: string, via: 'exact' | 'plural' | 'typo') {
  expect(r.ok).toBe(true);
  if (!r.ok) return;
  expect({ id: r.item.id, form: r.form, via: r.via }).toEqual({ id, form, via });
}

describe('buildMatchIndex', () => {
  it('reports the item count', () => {
    expect(animalIndex.itemCount).toBe(animals.items.length);
    expect(buildMatchIndex([]).itemCount).toBe(0);
  });

  it('rejects indexes it did not build', () => {
    expect(() => matchInput({ itemCount: 0 }, 'lion')).toThrow();
  });
});

describe('matchInput: exact', () => {
  it('matches names regardless of case, spacing and punctuation', () => {
    expectMatch(matchInput(animalIndex, 'Lion'), 'a19', 'Lion', 'exact');
    expectMatch(matchInput(animalIndex, '  LION  '), 'a19', 'Lion', 'exact');
    expectMatch(matchInput(animalIndex, 'l-i-o-n!'), 'a19', 'Lion', 'exact');
  });

  it('matches aliases and reports the alias as the form', () => {
    expectMatch(matchInput(animalIndex, 'puma'), 'a7', 'Puma', 'exact');
    expectMatch(matchInput(animalIndex, 'mountain lion'), 'a7', 'Mountain lion', 'exact');
    expectMatch(matchInput(animalIndex, 'MountainLion'), 'a7', 'Mountain lion', 'exact');
    expectMatch(matchInput(animalIndex, 'hippo'), 'a15', 'Hippo', 'exact');
  });

  it('folds accents and drops a leading "the"', () => {
    expectMatch(matchInput(filmIndex, 'amelie'), 'f11', 'Amélie', 'exact');
    expectMatch(matchInput(filmIndex, 'AMÉLIE'), 'f11', 'Amélie', 'exact');
    expectMatch(matchInput(filmIndex, 'matrix'), 'f10', 'The Matrix', 'exact');
    expectMatch(matchInput(filmIndex, 'the matrix'), 'f10', 'The Matrix', 'exact');
    expectMatch(matchInput(filmIndex, 'ET'), 'f7', 'E.T.', 'exact');
    expectMatch(matchInput(filmIndex, 'e.t. the extra terrestrial'), 'f7', 'E.T. the Extra-Terrestrial', 'exact');
    expectMatch(matchInput(filmIndex, 'back to the future'), 'f8', 'Back to the Future', 'exact');
  });

  it('returns not-ok for empty, punctuation-only and unknown input', () => {
    expect(matchInput(animalIndex, '')).toEqual({ ok: false });
    expect(matchInput(animalIndex, '   ')).toEqual({ ok: false });
    expect(matchInput(animalIndex, '?!')).toEqual({ ok: false });
    expect(matchInput(animalIndex, 'unicorn')).toEqual({ ok: false });
  });

  it('prefers a canonical-name match over an alias match on key collisions', () => {
    const items = [item('x1', 'Panther', { aliases: ['Jaguar'] }), item('x2', 'Jaguar')];
    expectMatch(matchInput(buildMatchIndex(items), 'jaguar'), 'x2', 'Jaguar', 'exact');
    // order-independent
    expectMatch(matchInput(buildMatchIndex([...items].reverse()), 'jaguar'), 'x2', 'Jaguar', 'exact');
  });

  it('keeps the first item when two names collide', () => {
    const items = [item('m1', 'Mercury'), item('m2', 'Mercury')];
    expectMatch(matchInput(buildMatchIndex(items), 'mercury'), 'm1', 'Mercury', 'exact');
  });

  it('prefers an exact match over another item’s plural', () => {
    const items = [item('c1', 'Cat'), item('c2', 'Cats')];
    expectMatch(matchInput(buildMatchIndex(items), 'cats'), 'c2', 'Cats', 'exact');
  });
});

describe('matchInput: plurals', () => {
  it('accepts rule-based plurals and reports the singular form', () => {
    expectMatch(matchInput(animalIndex, 'lions'), 'a19', 'Lion', 'plural');
    expectMatch(matchInput(animalIndex, 'pumas'), 'a7', 'Puma', 'plural');
    expectMatch(matchInput(animalIndex, 'cougars'), 'a7', 'Cougar', 'plural');
    expectMatch(matchInput(animalIndex, 'Mountain lions'), 'a7', 'Mountain lion', 'plural');
    expectMatch(matchInput(animalIndex, 'butterflies'), 'a34', 'Butterfly', 'plural');
    expectMatch(matchInput(animalIndex, 'ibises'), 'a16', 'Ibis', 'plural');
    expectMatch(matchInput(animalIndex, 'giraffes'), 'a13', 'Giraffe', 'plural');
    expectMatch(matchInput(animalIndex, 'rhinos'), 'a25', 'Rhino', 'plural');
    expectMatch(matchInput(animalIndex, 'hippos'), 'a15', 'Hippo', 'plural');
  });

  it('accepts explicit plurals, attributed to the closest name/alias', () => {
    expectMatch(matchInput(animalIndex, 'geese'), 'a14', 'Goose', 'plural');
    expectMatch(matchInput(animalIndex, 'mice'), 'a20', 'Mouse', 'plural');
    expectMatch(matchInput(animalIndex, 'foxes'), 'a12', 'Fox', 'plural');
    expectMatch(matchInput(animalIndex, 'wolves'), 'a28', 'Wolf', 'plural');
    expectMatch(matchInput(animalIndex, 'oxen'), 'a31', 'Ox', 'plural');
    expectMatch(matchInput(animalIndex, 'hippopotami'), 'a15', 'Hippopotamus', 'plural');
    expectMatch(matchInput(animalIndex, 'Hippopotamuses'), 'a15', 'Hippopotamus', 'plural');
  });

  it('accepts irregular plurals with no explicit list', () => {
    expectMatch(matchInput(animalIndex, 'octopi'), 'a22', 'Octopus', 'plural');
    expectMatch(matchInput(animalIndex, 'octopuses'), 'a22', 'Octopus', 'plural');
    const idx = buildMatchIndex([item('p', 'Person'), item('t', 'Tooth'), item('d', 'Red deer'), item('k', 'Knife')]);
    expectMatch(matchInput(idx, 'people'), 'p', 'Person', 'plural');
    expectMatch(matchInput(idx, 'teeth'), 't', 'Tooth', 'plural');
    expectMatch(matchInput(idx, 'red deer'), 'd', 'Red deer', 'exact');
    expectMatch(matchInput(idx, 'knives'), 'k', 'Knife', 'plural');
  });

  it('prefers an explicit plural over another item’s rule-based plural', () => {
    // "Axis" rule plural "axes" vs "Axe" explicit plural "axes"
    const items = [item('a1', 'Axis'), item('a2', 'Axe', { plurals: ['Axes'] })];
    expectMatch(matchInput(buildMatchIndex(items), 'axes'), 'a2', 'Axe', 'plural');
  });
});

describe('matchInput: typos', () => {
  it('allows no typos for names of 4 or fewer characters', () => {
    expect(matchInput(animalIndex, 'lino').ok).toBe(false); // lion
    expect(matchInput(animalIndex, 'dgo').ok).toBe(false); // dog
    expect(matchInput(animalIndex, 'beer').ok).toBe(false); // bear
  });

  it('allows one edit for names of 5..8 characters', () => {
    expectMatch(matchInput(animalIndex, 'elephnat'), 'a11', 'Elephant', 'typo'); // transposition
    expectMatch(matchInput(animalIndex, 'girafe'), 'a13', 'Giraffe', 'typo'); // deletion
    expectMatch(matchInput(animalIndex, 'kangarooo'), 'a18', 'Kangaroo', 'typo'); // insertion
    expectMatch(matchInput(animalIndex, 'zebre'), 'a30', 'Zebra', 'typo'); // substitution
    expect(matchInput(animalIndex, 'elefent').ok).toBe(false); // 2 edits from an 8-letter name
  });

  it('allows two edits for names of 9+ characters', () => {
    expectMatch(matchInput(animalIndex, 'crocodle'), 'a32', 'Crocodile', 'typo');
    expectMatch(matchInput(animalIndex, 'chimpanze'), 'a33', 'Chimpanzee', 'typo');
    expectMatch(matchInput(animalIndex, 'chimpanzy'), 'a33', 'Chimpanzee', 'typo');
    expectMatch(matchInput(animalIndex, 'hipopotamus'), 'a15', 'Hippopotamus', 'typo');
    expect(matchInput(animalIndex, 'chmpnzy').ok).toBe(false); // 3 edits
  });

  it('reports the name/alias (never the typo) as the form', () => {
    expectMatch(matchInput(animalIndex, 'mountian lion'), 'a7', 'Mountain lion', 'typo');
    expectMatch(matchInput(filmIndex, 'amelei'), 'f11', 'Amélie', 'typo');
  });

  it('matches typos of plurals, reporting the singular form', () => {
    expectMatch(matchInput(animalIndex, 'elephnats'), 'a11', 'Elephant', 'typo');
    expectMatch(matchInput(animalIndex, 'butterflys'), 'a34', 'Butterfly', 'typo');
  });

  it('rejects ambiguous typos (two items at the same minimum distance)', () => {
    const idx = buildMatchIndex([item('m1', 'Marlin'), item('m2', 'Martin')]);
    expect(matchInput(idx, 'marrin').ok).toBe(false);
    expectMatch(matchInput(idx, 'marlinn'), 'm1', 'Marlin', 'typo');
  });

  it('accepts the unique closest item when another is further away', () => {
    // "panthr" is 1 from Panther and 2 from Pantera (too far for a 7-letter name)
    const idx = buildMatchIndex([item('p1', 'Panther'), item('p2', 'Pantera')]);
    expectMatch(matchInput(idx, 'panthr'), 'p1', 'Panther', 'typo');
    // 9+ letters: closest unique item wins even when another is 2 away
    const idx2 = buildMatchIndex([item('s1', 'Stegosaurus'), item('s2', 'Stegosaurid')]);
    expectMatch(matchInput(idx2, 'stegosaurs'), 's1', 'Stegosaurus', 'typo');
  });

  it('treats two keys of the same item at the same distance as unambiguous', () => {
    const idx = buildMatchIndex([item('g', 'Grey wolf', { aliases: ['Gray wolf'] })]);
    expectMatch(matchInput(idx, 'grxy wolf'), 'g', 'Grey wolf', 'typo');
  });
});
