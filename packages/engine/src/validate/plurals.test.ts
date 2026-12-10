import { describe, expect, it } from 'vitest';
import { pluralForms, pluralizeWord } from './plurals.ts';

describe('pluralizeWord', () => {
  it.each([
    ['lion', ['lions']],
    ['fox', ['foxes']],
    ['bus', ['buses', 'busses']],
    ['glass', ['glasses']],
    ['finch', ['finches']],
    ['fish', ['fish', 'fishes']],
    ['buzz', ['buzzes']],
    ['butterfly', ['butterflies']],
    ['monkey', ['monkeys']],
    ['giraffe', ['giraffes']],
    ['cliff', ['cliffs']],
    ['roof', ['roofs']],
    ['cafe', ['cafes']],
    ['wife', ['wives', 'wifes']],
  ])('%s -> %j', (word, expected) => {
    expect(pluralizeWord(word)).toEqual(expected);
  });

  it('turns f / fe into ves (and also accepts +s)', () => {
    expect(pluralizeWord('wolf')).toContain('wolves');
    expect(pluralizeWord('knife')).toContain('knives');
    expect(pluralizeWord('leaf')).toContain('leaves');
    expect(pluralizeWord('calf')).toContain('calves');
  });

  it('accepts both -s and -es after a consonant + o', () => {
    expect(pluralizeWord('potato')).toEqual(expect.arrayContaining(['potatoes', 'potatos']));
    expect(pluralizeWord('rhino')).toContain('rhinos');
    expect(pluralizeWord('kangaroo')).toEqual(['kangaroos']);
  });

  it('knows common irregulars', () => {
    const cases: [string, string][] = [
      ['mouse', 'mice'], ['goose', 'geese'], ['ox', 'oxen'], ['person', 'people'], ['man', 'men'],
      ['woman', 'women'], ['child', 'children'], ['foot', 'feet'], ['tooth', 'teeth'], ['cactus', 'cacti'],
      ['fungus', 'fungi'], ['octopus', 'octopi'], ['octopus', 'octopuses'], ['hippopotamus', 'hippopotami'],
      ['hippopotamus', 'hippopotamuses'], ['louse', 'lice'], ['criterion', 'criteria'], ['index', 'indices'],
      ['axis', 'axes'], ['quiz', 'quizzes'], ['analysis', 'analyses'], ['larva', 'larvae'],
    ];
    for (const [s, p] of cases) expect(pluralizeWord(s), s).toContain(p);
    expect(pluralizeWord('mouse')).not.toContain('mouses');
    expect(pluralizeWord('ox')).not.toContain('oxes');
  });

  it('keeps invariant nouns unchanged', () => {
    for (const w of ['deer', 'sheep', 'moose', 'bison', 'species', 'aircraft', 'salmon']) {
      expect(pluralizeWord(w), w).toContain(w);
    }
  });

  it('handles irregular endings of compound words', () => {
    expect(pluralizeWord('dormouse')).toContain('dormice');
    expect(pluralizeWord('fireman')).toContain('firemen');
    expect(pluralizeWord('policewoman')).toContain('policewomen');
    expect(pluralizeWord('goldfish')).toContain('goldfish');
    expect(pluralizeWord('reindeer')).toContain('reindeer');
    expect(pluralizeWord('human')).toEqual(['humans']);
    expect(pluralizeWord('mongoose')).toEqual(['mongooses']);
    expect(pluralizeWord('box')).toEqual(['boxes']);
  });

  it('is case-insensitive', () => {
    expect(pluralizeWord('Goose')).toContain('geese');
  });
});

describe('pluralForms', () => {
  it('pluralizes the last word of a multi-word name', () => {
    expect(pluralForms('Mountain lion')).toEqual(['mountain lions']);
    expect(pluralForms('Musk ox')).toEqual(['musk oxen']);
    expect(pluralForms('Polar bear')).toEqual(['polar bears']);
  });

  it('folds accents and ignores trailing punctuation', () => {
    expect(pluralForms('Café')).toEqual(['cafes']);
    expect(pluralForms('Cat!')).toEqual(['cats']);
  });

  it('gives no plural to names ending in a number or without letters', () => {
    expect(pluralForms('Apollo 11')).toEqual([]);
    expect(pluralForms('42')).toEqual([]);
    expect(pluralForms('')).toEqual([]);
  });
});
