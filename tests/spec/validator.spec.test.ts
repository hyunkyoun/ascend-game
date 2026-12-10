import { describe, expect, it } from 'vitest';
import type { Answer, Axis, ItemId, MatchIndex, ValidationContext, ValidationResult } from '@ascend/engine';
import { alphabetical, buildMatchIndex, longer, validateAnswer } from '@ascend/engine';
import { animals } from '../fixtures/puzzles.ts';
import { answer } from './helpers.ts';

let cachedIndex: MatchIndex | undefined;
/** Built lazily so a failure is reported per test, not as a suite error. */
const index = () => (cachedIndex ??= buildMatchIndex(animals.items));
const byId = (id: string) => {
  const found = animals.items.find((x) => x.id === id);
  if (!found) throw new Error(`no fixture item ${id}`);
  return found;
};
const LION = byId('a19');
const BEAR = byId('a3');
const COUGAR = byId('a7');

function ctx(prev: Answer | null, used: Record<ItemId, string> = {}, axis: Axis = alphabetical): ValidationContext {
  return { category: animals, index: index(), axis, prev, used: new Map(Object.entries(used)) };
}

function expectAccepted(result: ValidationResult, itemId: string, form: string) {
  expect(result.ok, JSON.stringify(result)).toBe(true);
  if (!result.ok) throw new Error('unreachable');
  expect(result.answer.item.id).toBe(itemId);
  expect(result.answer.form).toBe(form);
  return result;
}

function expectRejected(result: ValidationResult, reject: 'unknown' | 'duplicate' | 'rule', message: string) {
  expect(result).toEqual({ ok: false, reject, message });
}

/** An axis whose answers are scripted, recording what it was asked about. */
function scriptedAxis(valid: boolean, tight: boolean) {
  const calls: { method: string; prev: string; next: string }[] = [];
  const axis: Axis = {
    id: 'scripted',
    name: 'Scripted',
    requiredFields: [],
    instruction: () => 'scripted',
    isValidNext: (p, n) => (calls.push({ method: 'isValidNext', prev: p.form, next: n.form }), valid),
    isTightStep: (p, n) => (calls.push({ method: 'isTightStep', prev: p.form, next: n.form }), tight),
    rejectReason: (p, n) => (calls.push({ method: 'rejectReason', prev: p.form, next: n.form }), `scripted: ${p.form} -> ${n.form}`),
    maxChainLength: () => 0,
    difficultyStats: () => ({ maxChain: 0, maxChainCommon: 0, commonCount: 0, tightDensity: 0 }),
  };
  return { axis, calls };
}

describe('validateAnswer: first answer', () => {
  it('any item in the category is valid as the first answer', () => {
    expectAccepted(validateAnswer(ctx(null), 'Zebra'), 'a30', 'Zebra');
    expectAccepted(validateAnswer(ctx(null), 'Aardvark'), 'a1', 'Aardvark');
  });

  it('the first answer is never tight, and the axis is not consulted', () => {
    const { axis, calls } = scriptedAxis(false, true);
    const result = expectAccepted(validateAnswer(ctx(null, {}, axis), 'Lion'), 'a19', 'Lion');
    expect(result.tight).toBe(false);
    expect(calls.filter((c) => c.method === 'isValidNext' || c.method === 'rejectReason')).toEqual([]);
  });

  it('records the raw typed text and the resolved form', () => {
    const result = expectAccepted(validateAnswer(ctx(null), 'pumas'), 'a7', 'Puma');
    expect(result.answer.typed).toBe('pumas');
  });
});

describe('validateAnswer: matching', () => {
  it('accepts an alias with the alias as the form ("Puma" -> Cougar)', () => {
    expectAccepted(validateAnswer(ctx(null), 'Puma'), 'a7', 'Puma');
  });

  it('accepts plurals with the singular as the form', () => {
    expectAccepted(validateAnswer(ctx(null), 'Geese'), 'a14', 'Goose');
    expectAccepted(validateAnswer(ctx(null), 'Lions'), 'a19', 'Lion');
  });

  it('accepts a small typo with the correctly spelled form', () => {
    const result = expectAccepted(validateAnswer(ctx(null), 'Zebre'), 'a30', 'Zebra');
    expect(result.answer.typed).toBe('Zebre');
  });
});

describe('validateAnswer: unknown answers', () => {
  it('rejects with "\'<typed>\' isn\'t in <Category>"', () => {
    expectRejected(validateAnswer(ctx(null), 'Unicorn'), 'unknown', "'Unicorn' isn't in Animals");
  });

  it('quotes the typed text trimmed', () => {
    expectRejected(validateAnswer(ctx(null), '   Unicorn  '), 'unknown', "'Unicorn' isn't in Animals");
  });

  it('rejects an ambiguous or too-distant typo as unknown', () => {
    expectRejected(validateAnswer(ctx(null), 'Loin'), 'unknown', "'Loin' isn't in Animals");
  });
});

describe('validateAnswer: duplicates', () => {
  it('rejects the same item by the same name with "Already used \'<form>\'"', () => {
    expectRejected(validateAnswer(ctx(answer(BEAR), { a3: 'Bear', a19: 'Lion' }), 'Lion'), 'duplicate', "Already used 'Lion'");
  });

  it('rejects the same item by an alias, quoting the form used before', () => {
    expectRejected(validateAnswer(ctx(null, { a7: 'Cougar' }), 'Puma'), 'duplicate', "Already used 'Cougar'");
    expectRejected(validateAnswer(ctx(null, { a7: 'Puma' }), 'Cougar'), 'duplicate', "Already used 'Puma'");
    expectRejected(validateAnswer(ctx(null, { a7: 'Puma' }), 'mountain lion'), 'duplicate', "Already used 'Puma'");
  });

  it('rejects the same item by a plural or a typo', () => {
    expectRejected(validateAnswer(ctx(null, { a19: 'Lion' }), 'Lions'), 'duplicate', "Already used 'Lion'");
    expectRejected(validateAnswer(ctx(null, { a30: 'Zebra' }), 'Zebre'), 'duplicate', "Already used 'Zebra'");
  });
});

describe('validateAnswer: axis rule', () => {
  it('rejects a rule-breaking answer with the axis rejectReason', () => {
    expectRejected(
      validateAnswer(ctx(answer(LION), { a19: 'Lion' }), 'Cat'),
      'rule',
      "Must come after 'Lion' alphabetically",
    );
    expectRejected(
      validateAnswer(ctx(answer(LION), { a19: 'Lion' }, longer), 'Cat'),
      'rule',
      "Must be longer than 'Lion' (4 letters)",
    );
  });

  it('delegates the rule message to the axis, passing prev and the matched form', () => {
    const { axis } = scriptedAxis(false, false);
    expectRejected(
      validateAnswer(ctx(answer(COUGAR, 'Puma'), { a7: 'Puma' }, axis), 'Lions'),
      'rule',
      'scripted: Puma -> Lion',
    );
  });

  it('evaluates the rule on the matched form, not the typed text or the canonical name', () => {
    const { axis, calls } = scriptedAxis(true, false);
    expectAccepted(validateAnswer(ctx(answer(LION), { a19: 'Lion' }, axis), 'pumas'), 'a7', 'Puma');
    expect(calls).toContainEqual({ method: 'isValidNext', prev: 'Lion', next: 'Puma' });
  });

  it('reports tight from the axis for a valid step', () => {
    const tight = expectAccepted(validateAnswer(ctx(answer(BEAR), { a3: 'Bear' }), 'Cat'), 'a6', 'Cat');
    expect(tight.tight).toBe(true); // b -> c
    const loose = expectAccepted(validateAnswer(ctx(answer(BEAR), { a3: 'Bear' }), 'Dog'), 'a8', 'Dog');
    expect(loose.tight).toBe(false); // b -> d
  });

  it('uses the previous answer\'s form for the rule ("Puma" then "Dog" breaks alphabetical)', () => {
    expectRejected(
      validateAnswer(ctx(answer(COUGAR, 'Puma'), { a7: 'Puma' }), 'Dog'),
      'rule',
      "Must come after 'Puma' alphabetically",
    );
  });
});

describe('validateAnswer: order of checks is unknown -> duplicate -> rule', () => {
  it('a duplicate that would also break the rule is reported as a duplicate', () => {
    // Bear was used, prev is Lion: "Bear" is both a duplicate and earlier than Lion.
    expectRejected(
      validateAnswer(ctx(answer(LION), { a3: 'Bear', a19: 'Lion' }), 'Bear'),
      'duplicate',
      "Already used 'Bear'",
    );
  });

  it('repeating the previous answer is a duplicate, not a rule break', () => {
    expectRejected(validateAnswer(ctx(answer(LION), { a19: 'Lion' }), 'Lion'), 'duplicate', "Already used 'Lion'");
  });

  it('the axis is not consulted for unknown or duplicate answers', () => {
    const { axis, calls } = scriptedAxis(false, false);
    validateAnswer(ctx(answer(LION), { a19: 'Lion' }, axis), 'Unicorn');
    validateAnswer(ctx(answer(LION), { a19: 'Lion' }, axis), 'Lions');
    expect(calls).toEqual([]);
  });
});
