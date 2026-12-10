import { describe, expect, it } from 'vitest';
import { alphabetical } from '@ascend/engine';
import { animals, films } from '../fixtures/puzzles.ts';
import { a, answer, expectSaneStats, item } from './helpers.ts';

describe('alphabetical axis: identity', () => {
  it('has id "alphabetical" and name "Alphabetical"', () => {
    expect(alphabetical.id).toBe('alphabetical');
    expect(alphabetical.name).toBe('Alphabetical');
  });

  it('requires no item fields', () => {
    expect(alphabetical.requiredFields).toEqual([]);
  });

  it('instruction is "Each answer must come later in the alphabet than your last."', () => {
    expect(alphabetical.instruction(animals)).toBe('Each answer must come later in the alphabet than your last.');
    expect(alphabetical.instruction(films)).toBe('Each answer must come later in the alphabet than your last.');
  });
});

describe('alphabetical axis: isValidNext', () => {
  it('accepts an answer strictly later in the alphabet', () => {
    expect(alphabetical.isValidNext(a('Bear'), a('Cat'))).toBe(true);
    expect(alphabetical.isValidNext(a('Aardvark'), a('Zebra'))).toBe(true);
  });

  it('rejects an answer earlier in the alphabet', () => {
    expect(alphabetical.isValidNext(a('Cat'), a('Bear'))).toBe(false);
    expect(alphabetical.isValidNext(a('Zebra'), a('Aardvark'))).toBe(false);
  });

  it('rejects an answer with an equal key (strictly later required)', () => {
    expect(alphabetical.isValidNext(a('Lion'), answer(item('Lion', { id: 'other-lion' })))).toBe(false);
  });

  it('rejects keys that are equal once case, accents and punctuation are ignored', () => {
    expect(alphabetical.isValidNext(a('E.T.'), a('et'))).toBe(false);
    expect(alphabetical.isValidNext(a('Amelie'), a('Amélie'))).toBe(false);
  });

  it('treats a prefix as earlier than the longer word', () => {
    expect(alphabetical.isValidNext(a('Cat'), a('Catfish'))).toBe(true);
    expect(alphabetical.isValidNext(a('Catfish'), a('Cat'))).toBe(false);
  });

  it('ignores case (a raw code-point comparison would get these wrong)', () => {
    expect(alphabetical.isValidNext(a('aardvark'), a('Bear'))).toBe(true);
    expect(alphabetical.isValidNext(a('Bear'), a('aardvark'))).toBe(false);
  });

  it('ignores accents: "Éland" sorts as "eland"', () => {
    expect(alphabetical.isValidNext(a('Zebra'), a('Éland'))).toBe(false);
    expect(alphabetical.isValidNext(a('Dog'), a('Éland'))).toBe(true);
  });

  it('ignores punctuation and spaces: "T. rex" sorts as "trex"', () => {
    expect(alphabetical.isValidNext(a('Tiger'), a('T. rex'))).toBe(true);
    expect(alphabetical.isValidNext(a('Turtle'), a('T. rex'))).toBe(false);
  });

  it('ignores a leading "The": "The Abyss" sorts as "abyss"', () => {
    expect(alphabetical.isValidNext(a('Sharks'), a('The Abyss'))).toBe(false);
    expect(alphabetical.isValidNext(a('Lion'), a('The Matrix'))).toBe(true);
    expect(alphabetical.isValidNext(a('The Matrix'), a('Up'))).toBe(true);
  });

  it('compares the answer forms, not the canonical item names', () => {
    const cougar = item('Cougar', { aliases: ['Puma', 'Mountain lion'] });
    // By canonical name "Cougar" < "Dog", but the player said "Puma", and "Dog" < "Puma".
    expect(alphabetical.isValidNext(answer(cougar, 'Puma'), a('Dog'))).toBe(false);
    expect(alphabetical.isValidNext(answer(cougar, 'Puma'), a('Quail'))).toBe(true);
    // And on the next side: "Bear" -> "Cougar" is valid, but the form decides.
    expect(alphabetical.isValidNext(a('Rhino'), answer(cougar, 'Puma'))).toBe(false);
  });
});

describe('alphabetical axis: isTightStep', () => {
  it('is tight when the first letter is the same', () => {
    expect(alphabetical.isTightStep(a('Bear'), a('Beaver'))).toBe(true);
    expect(alphabetical.isTightStep(a('Aardvark'), a('Alligator'))).toBe(true);
  });

  it('is tight when the first letter is the next letter', () => {
    expect(alphabetical.isTightStep(a('Bear'), a('Cat'))).toBe(true);
    expect(alphabetical.isTightStep(a('Yak'), a('Zebra'))).toBe(true);
  });

  it('is not tight when the first letter is two or more letters later', () => {
    expect(alphabetical.isTightStep(a('Bear'), a('Dog'))).toBe(false);
    expect(alphabetical.isTightStep(a('Aardvark'), a('Zebra'))).toBe(false);
  });

  it('uses the normalized first letter (case, accents, leading "The" ignored)', () => {
    expect(alphabetical.isTightStep(a('dog'), a('Éland'))).toBe(true); // d -> e
    expect(alphabetical.isTightStep(a('Lion'), a('The Matrix'))).toBe(true); // l -> m
    expect(alphabetical.isTightStep(a('Rhino'), a('The Tiger'))).toBe(false); // r -> t
  });

  it('uses the answer form, not the canonical name', () => {
    const cougar = item('Cougar', { aliases: ['Puma'] });
    expect(alphabetical.isTightStep(answer(cougar, 'Puma'), a('Quail'))).toBe(true); // p -> q
    expect(alphabetical.isTightStep(a('Bear'), answer(cougar, 'Puma'))).toBe(false); // b -> p
  });
});

describe('alphabetical axis: rejectReason', () => {
  it('reads "Must come after \'<prev.form>\' alphabetically"', () => {
    expect(alphabetical.rejectReason(a('Lion'), a('Cat'))).toBe("Must come after 'Lion' alphabetically");
  });

  it('quotes the previous form (alias), not the canonical name', () => {
    const cougar = item('Cougar', { aliases: ['Puma'] });
    expect(alphabetical.rejectReason(answer(cougar, 'Puma', 'pumas'), a('Dog'))).toBe(
      "Must come after 'Puma' alphabetically",
    );
  });
});

describe('alphabetical axis: maxChainLength', () => {
  it('is 0 for an empty list and 1 for a single item', () => {
    expect(alphabetical.maxChainLength([])).toBe(0);
    expect(alphabetical.maxChainLength([item('Lion')])).toBe(1);
  });

  it('uses every item when all keys are distinct, regardless of list order', () => {
    expect(alphabetical.maxChainLength([item('Cat'), item('Ant'), item('Dog')])).toBe(3);
  });

  it('counts items with equal keys only once', () => {
    const list = [item('Lion', { id: 'l1' }), item('Lion', { id: 'l2' }), item('Tiger')];
    expect(alphabetical.maxChainLength(list)).toBe(2);
    expect(alphabetical.maxChainLength([item('E.T.', { id: 'x1' }), item('ET', { id: 'x2' })])).toBe(1);
  });

  it('lets an item fit by using an alias', () => {
    const list = [item('Lion', { id: 'l1' }), item('Lion', { id: 'l2', aliases: ['Panthera leo'] })];
    expect(alphabetical.maxChainLength(list)).toBe(2);
  });

  it('uses each item at most once, even if it has several names', () => {
    expect(alphabetical.maxChainLength([item('Cougar', { aliases: ['Puma', 'Mountain lion'] })])).toBe(1);
  });

  it('assigns names so that the most items fit', () => {
    // X can be "Ant" or "Bee"; Y can only be "Ant". Best: Y=Ant, X=Bee.
    const list = [item('Bee', { id: 'x', aliases: ['Ant'] }), item('Ant', { id: 'y' })];
    expect(alphabetical.maxChainLength(list)).toBe(2);
  });

  it('chains all 34 distinct animals in the fixture', () => {
    expect(alphabetical.maxChainLength(animals.items)).toBe(34);
  });
});

describe('alphabetical axis: difficultyStats', () => {
  const list = [
    item('Ant', { popularity: 0.9 }),
    item('Bee', { popularity: 0.9 }),
    item('Cat', { popularity: 0.5 }),
    item('Dog', { popularity: 0.49 }),
    item('Eel'),
  ];

  it('returns the required numeric fields within sane bounds', () => {
    expectSaneStats(alphabetical.difficultyStats(list));
    expectSaneStats(alphabetical.difficultyStats(animals.items));
  });

  it('maxChain equals maxChainLength of the whole list', () => {
    expect(alphabetical.difficultyStats(list).maxChain).toBe(alphabetical.maxChainLength(list));
  });

  it('counts items with popularity >= 0.5 as well-known (missing popularity is not)', () => {
    expect(alphabetical.difficultyStats(list).commonCount).toBe(3);
  });

  it('maxChainCommon is the longest chain using only well-known items', () => {
    expect(alphabetical.difficultyStats(list).maxChainCommon).toBe(3);
  });
});
