import { describe, expect, it } from 'vitest';
import type { Item } from '../types.ts';
import { animals, films } from '../../../../tests/fixtures/puzzles.ts';
import { alphabetical } from '../axes/alphabetical.ts';
import { buildMatchIndex, charMask, maskBound, matchInput } from './matcher.ts';
import { editDistance } from './normalize.ts';
import { pluralForms } from './plurals.ts';
import { validateAnswer } from './validator.ts';

const item = (id: string, name: string, extra: Partial<Item> = {}): Item => ({ id, name, aliases: [], ...extra });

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

describe('typo allowance never exceeds the candidate key’s own', () => {
  it('short irregular plurals are exact-only', () => {
    const idx = buildMatchIndex([item('m', 'Mouse'), item('d', 'Datum'), item('l', 'Louse')]);
    for (const q of ['ice', 'rice', 'dice', 'nice', 'mic', 'lie', 'lic', 'date', 'dat']) {
      expect(matchInput(idx, q).ok, q).toBe(false);
    }
    expect(matchInput(idx, 'mice')).toMatchObject({ ok: true, via: 'plural', form: 'Mouse' });
    expect(matchInput(idx, 'lice')).toMatchObject({ ok: true, via: 'plural', form: 'Louse' });
    expect(matchInput(idx, 'data')).toMatchObject({ ok: true, via: 'plural', form: 'Datum' });
    expect(matchInput(idx, 'mousr')).toMatchObject({ ok: true, via: 'typo', form: 'Mouse' }); // the name itself still allows 1
  });

  it('long plurals of long names keep their allowance', () => {
    const idx = buildMatchIndex([item('h', 'Hippopotamus', { plurals: ['Hippopotami'] })]);
    expect(matchInput(idx, 'hipopotami')).toMatchObject({ ok: true, via: 'typo', form: 'Hippopotamus' });
  });
});

describe('order independence', () => {
  it('resolves an alias shared by two items by item id', () => {
    const A = item('Q1', 'Cougar', { aliases: ['Puma'] });
    const B = item('Q2', 'Puma concolor x', { aliases: ['Puma'] });
    for (const list of [[A, B], [B, A]]) {
      expect(matchInput(buildMatchIndex(list), 'puma')).toMatchObject({ ok: true, item: { id: 'Q1' }, form: 'Puma' });
    }
  });

  it('still prefers a canonical name over an alias regardless of ids', () => {
    const A = item('Q1', 'Panther', { aliases: ['Jaguar'] });
    const B = item('Q9', 'Jaguar');
    for (const list of [[A, B], [B, A]]) {
      expect(matchInput(buildMatchIndex(list), 'jaguar')).toMatchObject({ ok: true, item: { id: 'Q9' } });
    }
  });

  it('gives identical results for every query whatever the list order', () => {
    const items = [
      ...animals.items,
      ...films.items,
      item('x2', 'Mercury'), item('x1', 'Mercury'), item('x3', 'Planet', { aliases: ['Mercury'] }),
      item('y1', 'Marlin'), item('y2', 'Martin'), item('y3', 'Axis'), item('y4', 'Axe', { plurals: ['Axes'] }),
    ];
    const queries = [
      'lion', 'pumas', 'mountain lions', 'geese', 'elephnat', 'marrin', 'marlinn', 'mercury', 'mercurys', 'axes',
      'octopi', 'the matrix', 'amelie', 'hipopotamus', 'unicorn', 'cat', 'cats', 'planets', 'mercur', 'chimpanze',
    ];
    const describeAll = (list: Item[]) => {
      const idx = buildMatchIndex(list);
      return queries.map((q) => {
        const r = matchInput(idx, q);
        return r.ok ? `${q}:${r.item.id}:${r.form}:${r.via}` : `${q}:-`;
      });
    };
    const base = describeAll(items);
    expect(base).toContain('mercury:x1:Mercury:exact');
    for (let seed = 1; seed <= 30; seed++) expect(describeAll(shuffled(items, seed))).toEqual(base);
  });
});

describe('typo prefilter', () => {
  it('the character-set bound never exceeds the real edit distance', () => {
    let seed = 11;
    const r = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const alphabet = 'abcxyz0123456789';
    const word = () => Array.from({ length: Math.floor(r() * 10) }, () => alphabet[Math.floor(r() * alphabet.length)]).join('');
    for (let k = 0; k < 5000; k++) {
      const a = word();
      const b = word();
      expect(maskBound(charMask(a), charMask(b)), `${a} / ${b}`).toBeLessThanOrEqual(editDistance(a, b));
    }
    expect(maskBound(charMask('zzzz12q'), charMask('kabcalias'))).toBe(7); // k a b c l i s are all missing
  });
});

describe('plurals fold like normalize', () => {
  it('folds ß and friends before pluralizing', () => {
    expect(pluralForms('Strauß')).toEqual(['strausses']);
    expect(pluralForms('Smørrebrød')).toEqual(['smorrebrods']);
    const idx = buildMatchIndex([item('s', 'Strauß')]);
    expect(matchInput(idx, 'strauss')).toMatchObject({ ok: true, via: 'exact', form: 'Strauß' });
    expect(matchInput(idx, 'Strausses')).toMatchObject({ ok: true, via: 'plural', form: 'Strauß' });
  });
});

describe('unknown message truncation', () => {
  const ctx = { category: animals, index: buildMatchIndex(animals.items), axis: alphabetical, prev: null, used: new Map<string, string>() };

  it('cuts the quoted text to 40 characters plus "…"', () => {
    const long = 'x'.repeat(50) + ' unknown';
    const r = validateAnswer(ctx, long);
    expect(r).toEqual({ ok: false, reject: 'unknown', message: `'${'x'.repeat(40)}…' isn't in Animals` });
  });

  it('leaves 40 characters or fewer alone (after trimming)', () => {
    const forty = 'y'.repeat(40);
    expect(validateAnswer(ctx, `  ${forty}  `)).toMatchObject({ message: `'${forty}' isn't in Animals` });
  });

  it('never splits a character made of two UTF-16 units', () => {
    const emoji = '😀'.repeat(45);
    expect(validateAnswer(ctx, emoji)).toMatchObject({ message: `'${'😀'.repeat(40)}…' isn't in Animals` });
  });
});
