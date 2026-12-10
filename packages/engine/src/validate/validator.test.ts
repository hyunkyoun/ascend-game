import { describe, expect, it } from 'vitest';
import type { Answer, Axis, ItemId } from '../types.ts';
import { animals, films } from '../../../../tests/fixtures/puzzles.ts';
import { alphabetical } from '../axes/alphabetical.ts';
import { newer } from '../axes/newer.ts';
import { buildMatchIndex } from './matcher.ts';
import { validateAnswer, type ValidationContext } from './validator.ts';

const animalIndex = buildMatchIndex(animals.items);
const byId = new Map(animals.items.map((i) => [i.id, i]));

function ctx(prev: Answer | null, used: Record<ItemId, string> = {}, axis: Axis = alphabetical): ValidationContext {
  return { category: animals, index: animalIndex, axis, prev, used: new Map(Object.entries(used)) };
}
const answer = (id: string, form: string): Answer => ({ item: byId.get(id)!, form, typed: form });

describe('validateAnswer', () => {
  it('accepts any known first answer, never tight', () => {
    const r = validateAnswer(ctx(null), 'Zebra');
    expect(r).toEqual({ ok: true, answer: { item: byId.get('a30'), form: 'Zebra', typed: 'Zebra' }, tight: false });
    const r2 = validateAnswer(ctx(null), 'aardvark');
    expect(r2.ok && r2.tight).toBe(false);
  });

  it('keeps the raw typed input and the matched form', () => {
    const r = validateAnswer(ctx(null), '  pumas ');
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.answer.form).toBe('Puma');
      expect(r.answer.typed).toBe('  pumas ');
    }
  });

  it('rejects unknown answers with the trimmed input and category name', () => {
    expect(validateAnswer(ctx(null), '  Unicorn  ')).toEqual({ ok: false, reject: 'unknown', message: "'Unicorn' isn't in Animals" });
  });

  it('rejects duplicates by any name, quoting the form used before', () => {
    const prev = answer('a7', 'Cougar');
    expect(validateAnswer(ctx(prev, { a7: 'Cougar' }), 'Puma')).toEqual({ ok: false, reject: 'duplicate', message: "Already used 'Cougar'" });
    expect(validateAnswer(ctx(prev, { a7: 'Cougar' }), 'mountain lions')).toEqual({
      ok: false,
      reject: 'duplicate',
      message: "Already used 'Cougar'",
    });
  });

  it('checks unknown before duplicate before rule', () => {
    const prev = answer('a30', 'Zebra');
    // unknown wins even though everything would break the rule
    expect(validateAnswer(ctx(prev, { a30: 'Zebra' }), 'Aardwolf')).toMatchObject({ reject: 'unknown' });
    // duplicate wins over rule ("Lion" < "Zebra" would also break the rule)
    expect(validateAnswer(ctx(prev, { a19: 'Lion', a30: 'Zebra' }), 'lion')).toMatchObject({ reject: 'duplicate' });
    expect(validateAnswer(ctx(prev, { a30: 'Zebra' }), 'lion')).toEqual({
      ok: false,
      reject: 'rule',
      message: "Must come after 'Zebra' alphabetically",
    });
  });

  it('reports tightness from the axis', () => {
    const prev = answer('a1', 'Aardvark');
    expect(validateAnswer(ctx(prev, { a1: 'Aardvark' }), 'Alligator')).toMatchObject({ ok: true, tight: true });
    expect(validateAnswer(ctx(prev, { a1: 'Aardvark' }), 'Bear')).toMatchObject({ ok: true, tight: true });
    expect(validateAnswer(ctx(prev, { a1: 'Aardvark' }), 'Camel')).toMatchObject({ ok: true, tight: false });
  });

  it('evaluates the rule on the matched form, not on what was typed', () => {
    // "Mountain lion" (form) comes after "Lion"; "Cougar" would not.
    const prev = answer('a19', 'Lion');
    const r = validateAnswer(ctx(prev, { a19: 'Lion' }), 'mountain lions');
    expect(r).toMatchObject({ ok: true, answer: { form: 'Mountain lion' } });
    expect(validateAnswer(ctx(prev, { a19: 'Lion' }), 'cougar')).toMatchObject({ reject: 'rule' });
  });

  it('works with other axes and categories', () => {
    const filmIndex = buildMatchIndex(films.items);
    const jaws = films.items.find((i) => i.id === 'f5')!;
    const c: ValidationContext = { category: films, index: filmIndex, axis: newer, prev: { item: jaws, form: 'Jaws', typed: 'jaws' }, used: new Map([['f5', 'Jaws']]) };
    expect(validateAnswer(c, 'Alien')).toMatchObject({ ok: true, tight: true });
    expect(validateAnswer(c, 'psycho')).toEqual({ ok: false, reject: 'rule', message: "Must be newer than 'Jaws' (1975)" });
    expect(validateAnswer(c, 'Gladiator')).toEqual({ ok: false, reject: 'unknown', message: "'Gladiator' isn't in Films" });
  });
});
