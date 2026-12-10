import { describe, expect, it } from 'vitest';
import { editDistance, letterCount, normalize } from '@ascend/engine';

describe('normalize (matching key)', () => {
  it('matches the documented example', () => {
    expect(normalize('  The Café-Racer! ')).toBe('caferacer');
  });

  it('lowercases', () => {
    expect(normalize('LION')).toBe('lion');
    expect(normalize('Lion')).toBe(normalize('lion'));
  });

  it('strips accents', () => {
    expect(normalize('Amélie')).toBe('amelie');
    expect(normalize('Éland')).toBe('eland');
    expect(normalize('Pokémon')).toBe(normalize('Pokemon'));
  });

  it('applies NFKD compatibility folding (ligatures)', () => {
    expect(normalize('ﬁsh')).toBe('fish');
  });

  it('drops punctuation and spaces', () => {
    expect(normalize('E.T.')).toBe('et');
    expect(normalize('Mountain lion')).toBe('mountainlion');
    expect(normalize("Hunter's-Moon")).toBe('huntersmoon');
  });

  it('keeps digits', () => {
    expect(normalize('R2-D2')).toBe('r2d2');
    expect(normalize('2001: A Space Odyssey')).toBe('2001aspaceodyssey');
  });

  it('drops a leading "The " in any case', () => {
    expect(normalize('The Matrix')).toBe('matrix');
    expect(normalize('THE MATRIX')).toBe('matrix');
    expect(normalize('the matrix')).toBe('matrix');
  });

  it('does not drop "the" when it is part of the first word or not leading', () => {
    expect(normalize('Theodore')).toBe('theodore');
    expect(normalize('Back to the Future')).toBe('backtothefuture');
  });
});

describe('letterCount', () => {
  it('matches the documented example: "T. rex" has 4', () => {
    expect(letterCount('T. rex')).toBe(4);
  });

  it('ignores spaces and punctuation', () => {
    expect(letterCount('Mountain lion')).toBe(12);
    expect(letterCount('E.T.')).toBe(2);
  });

  it('counts an accented letter once', () => {
    expect(letterCount('Amélie')).toBe(6);
  });

  it('counts digits', () => {
    expect(letterCount('R2-D2')).toBe(4);
  });
});

describe('editDistance (Damerau-Levenshtein, optimal string alignment)', () => {
  it('is 0 for equal strings', () => {
    expect(editDistance('lion', 'lion')).toBe(0);
  });

  it('counts insertions, deletions and substitutions as 1 each', () => {
    expect(editDistance('girafe', 'giraffe')).toBe(1);
    expect(editDistance('giraffe', 'girafe')).toBe(1);
    expect(editDistance('zebre', 'zebra')).toBe(1);
    expect(editDistance('', 'abc')).toBe(3);
    expect(editDistance('kitten', 'sitting')).toBe(3);
  });

  it('counts an adjacent transposition as 1', () => {
    expect(editDistance('loin', 'lion')).toBe(1);
    expect(editDistance('tigre', 'tiger')).toBe(1);
  });

  it('is the restricted (OSA) variant: no edits inside a transposed pair', () => {
    expect(editDistance('ca', 'abc')).toBe(3);
  });

  it('is symmetric', () => {
    expect(editDistance('elephant', 'elefant')).toBe(editDistance('elefant', 'elephant'));
    expect(editDistance('elephant', 'elefant')).toBe(2);
  });
});
