import { describe, expect, it } from 'vitest';
import { boundedEditDistance, editDistance, foldLatin, letterCount, normalize } from './normalize.ts';

describe('normalize', () => {
  it('matches the documented example', () => {
    expect(normalize('  The Café-Racer! ')).toBe('caferacer');
  });

  it('lowercases and keeps only a-z0-9', () => {
    expect(normalize('Mountain Lion')).toBe('mountainlion');
    expect(normalize("T. rex")).toBe('trex');
    expect(normalize('E.T.')).toBe('et');
    expect(normalize("Hawai'i 5-0")).toBe('hawaii50');
    expect(normalize('R2-D2')).toBe('r2d2');
  });

  it('strips accents and folds non-decomposing Latin letters', () => {
    expect(normalize('Amélie')).toBe('amelie');
    expect(normalize('Ångström')).toBe('angstrom');
    expect(normalize('Façade')).toBe('facade');
    expect(normalize('Smørrebrød')).toBe('smorrebrod');
    expect(normalize('Straße')).toBe('strasse');
    expect(normalize('Encyclopædia')).toBe('encyclopaedia');
    expect(normalize('Łódź')).toBe('lodz');
  });

  it('folds compatibility characters (NFKD)', () => {
    expect(normalize('ﬁsh')).toBe('fish'); // ligature
    expect(normalize('Ｌｉｏｎ')).toBe('lion'); // full-width
  });

  it('drops a leading "the " only as a separate word', () => {
    expect(normalize('The Matrix')).toBe('matrix');
    expect(normalize('the   matrix')).toBe('matrix');
    expect(normalize('  "The Matrix"')).toBe('matrix');
    expect(normalize('Theodore')).toBe('theodore');
    expect(normalize('The')).toBe('the');
    expect(normalize('Back to the Future')).toBe('backtothefuture');
    expect(normalize('The The')).toBe('the');
  });

  it('returns "" for input with no letters or digits', () => {
    expect(normalize('')).toBe('');
    expect(normalize('   ')).toBe('');
    expect(normalize('!?-')).toBe('');
    expect(normalize('東京')).toBe('');
  });
});

describe('letterCount', () => {
  it('counts letters and digits only', () => {
    expect(letterCount('T. rex')).toBe(4);
    expect(letterCount('Mountain lion')).toBe(12);
    expect(letterCount('E.T.')).toBe(2);
    expect(letterCount('R2-D2')).toBe(4);
    expect(letterCount('')).toBe(0);
  });

  it('folds accents (one letter each)', () => {
    expect(letterCount('Amélie')).toBe(6);
    expect(letterCount('Straße')).toBe(6);
  });

  it('ignores a leading "the " exactly like normalize', () => {
    expect(letterCount('The Lion King')).toBe(8);
    expect(letterCount('Lion King')).toBe(8);
    expect(letterCount('the   matrix')).toBe(6);
    expect(letterCount('  "The Matrix"')).toBe(6);
    expect(letterCount('The')).toBe(3); // no following word: kept, like normalize("The") === "the"
    expect(letterCount('Theodore')).toBe(8);
    expect(letterCount('Back to the Future')).toBe(15);
    for (const s of ['The Lion King', 'The Matrix', 'Theodore', 'The', 'T. rex', 'R2-D2']) {
      expect(letterCount(s), s).toBe(normalize(s).length);
    }
  });
});

describe('foldLatin', () => {
  it('lowercases, strips accents, folds ß/æ/ø... and keeps spaces and punctuation', () => {
    expect(foldLatin('Strauß Café-Ørsted')).toBe('strauss cafe-orsted');
  });
});

describe('editDistance', () => {
  it('handles identity and empty strings', () => {
    expect(editDistance('lion', 'lion')).toBe(0);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('abc', '')).toBe(3);
    expect(editDistance('', '')).toBe(0);
  });

  it('counts insertions, deletions and substitutions', () => {
    expect(editDistance('kitten', 'sitting')).toBe(3);
    expect(editDistance('giraffe', 'girafe')).toBe(1);
    expect(editDistance('cat', 'cart')).toBe(1);
    expect(editDistance('cat', 'cut')).toBe(1);
  });

  it('counts an adjacent transposition as one edit', () => {
    expect(editDistance('elephant', 'elephnat')).toBe(1);
    expect(editDistance('ab', 'ba')).toBe(1);
    expect(editDistance('lion', 'loin')).toBe(1);
  });

  it('is the optimal string alignment variant (no edits of a transposed pair)', () => {
    // True Damerau-Levenshtein gives 2; OSA gives 3.
    expect(editDistance('ca', 'abc')).toBe(3);
  });

  it('is symmetric', () => {
    const pairs = [['octopus', 'octopi'], ['hippo', 'hipop'], ['abcdef', 'badcfe']] as const;
    for (const [a, b] of pairs) expect(editDistance(a, b)).toBe(editDistance(b, a));
  });
});

describe('boundedEditDistance', () => {
  it('agrees with editDistance when within the bound', () => {
    expect(boundedEditDistance('elephant', 'elephnat', 2)).toBe(1);
    expect(boundedEditDistance('kitten', 'sitting', 3)).toBe(3);
  });

  it('returns more than the bound when the distance exceeds it', () => {
    expect(boundedEditDistance('kitten', 'sitting', 2)).toBeGreaterThan(2);
    expect(boundedEditDistance('a', 'abcdef', 1)).toBeGreaterThan(1);
  });

  it('matches the full distance on random strings', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const word = () => Array.from({ length: 1 + Math.floor(rnd() * 8) }, () => 'abc'[Math.floor(rnd() * 3)]).join('');
    for (let i = 0; i < 500; i++) {
      const a = word();
      const b = word();
      const full = editDistance(a, b);
      for (const max of [0, 1, 2, 3]) {
        const d = boundedEditDistance(a, b, max);
        if (full <= max) expect(d).toBe(full);
        else expect(d).toBeGreaterThan(max);
      }
    }
  });
});
