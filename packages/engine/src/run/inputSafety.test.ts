import { describe, expect, it } from 'vitest';
import type { RunState } from '../types.ts';
import { animals, makePuzzle } from '../../../../tests/fixtures/puzzles.ts';
import { InvalidAttemptsError, hasUnpairedSurrogate, sanitizeInput, validateAttempts } from './attempts.ts';
import { createRunEngine, replayRun } from './runEngine.ts';
import { buildMatchIndex } from '../validate/matcher.ts';
import { validateAnswer } from '../validate/validator.ts';
import { alphabetical } from '../axes/alphabetical.ts';

const puzzle = makePuzzle(animals, 'alphabetical');
const HIGH = '\uD83D';
const LOW = '\uDE00';

function comparable(s: RunState) {
  return {
    status: s.status,
    chain: s.chain,
    attempts: s.attempts,
    score: s.score,
    wrongCount: s.wrongCount,
    comboStreak: s.comboStreak,
    bestComboStreak: s.bestComboStreak,
    used: [...s.usedItemIds].sort(),
    eventSeq: s.eventSeq,
    lastEvent: s.lastEvent,
  };
}

describe('unpaired surrogates', () => {
  it('hasUnpairedSurrogate detects lone high and low surrogates only', () => {
    expect(hasUnpairedSurrogate('')).toBe(false);
    expect(hasUnpairedSurrogate('Lion 😀 Café')).toBe(false);
    expect(hasUnpairedSurrogate('😀😀')).toBe(false);
    expect(hasUnpairedSurrogate(`x${HIGH}`)).toBe(true);
    expect(hasUnpairedSurrogate(`${HIGH}x`)).toBe(true);
    expect(hasUnpairedSurrogate(`${LOW}x`)).toBe(true);
    expect(hasUnpairedSurrogate(`😀${LOW}`)).toBe(true);
    expect(hasUnpairedSurrogate(`${HIGH}${HIGH}${LOW}`)).toBe(true);
  });

  it('validateAttempts rejects inputs with unpaired surrogates', () => {
    expect(validateAttempts([{ input: 'ok', atMs: 0 }, { input: `x${HIGH}`, atMs: 1 }])).toEqual({
      ok: false,
      reason: 'attempts[1].input has an unpaired surrogate',
    });
    expect(validateAttempts([{ input: LOW, atMs: 0 }]).ok).toBe(false);
    expect(validateAttempts([{ input: '😀', atMs: 0 }]).ok).toBe(true);
    expect(() => replayRun(puzzle, [{ input: `Lion${HIGH}`, atMs: 0 }])).toThrow(InvalidAttemptsError);
  });

  it('sanitizeInput never splits a pair and replaces lone surrogates', () => {
    expect(sanitizeInput('x'.repeat(99) + '😀', 100)).toBe('x'.repeat(99));
    expect(sanitizeInput('x'.repeat(98) + '😀', 100)).toBe('x'.repeat(98) + '😀');
    expect(sanitizeInput('x'.repeat(150), 100)).toBe('x'.repeat(100));
    expect(sanitizeInput(`a${HIGH}b${LOW}c`, 100)).toBe('a�b�c');
    expect(sanitizeInput('Lion', 100)).toBe('Lion');
    for (let n = 0; n < 120; n++) {
      const out = sanitizeInput('x'.repeat(n) + '😀'.repeat(60), 100);
      expect(out.length).toBeLessThanOrEqual(100);
      expect(hasUnpairedSurrogate(out)).toBe(false);
    }
  });

  it('the live reducer records only well-formed input, and replay matches', () => {
    const S = 1_765_400_000_000;
    const e = createRunEngine(puzzle);
    let s = e.reduce(e.initialState(), { type: 'start', now: S });
    s = e.reduce(s, { type: 'submit', input: 'x'.repeat(99) + '😀', now: S + 100 });
    s = e.reduce(s, { type: 'submit', input: `Lion${HIGH}`, now: S + 200 });
    expect(s.attempts.map((a) => a.input)).toEqual(['x'.repeat(99), 'Lion�']);
    expect(validateAttempts(s.attempts).ok).toBe(true);
    expect(comparable(replayRun(puzzle, s.attempts, 300))).toEqual(comparable(s));
  });
});

describe('non-finite times', () => {
  const e = createRunEngine(puzzle);

  it('ignores start, submit and tick when now is not a finite number', () => {
    const ready = e.initialState();
    for (const now of [Number.NaN, Infinity, -Infinity, '5' as unknown as number, undefined as unknown as number]) {
      expect(e.reduce(ready, { type: 'start', now }), String(now)).toBe(ready);
    }
    const running = e.reduce(ready, { type: 'start', now: 1000 });
    for (const now of [Number.NaN, Infinity, -Infinity]) {
      expect(e.reduce(running, { type: 'submit', input: 'Lion', now }), String(now)).toBe(running);
      expect(e.reduce(running, { type: 'tick', now }), String(now)).toBe(running);
    }
    expect(e.reduce(running, { type: 'tick', now: 21_000 }).status).toBe('ended');
  });
});

describe('ValidationContext.used', () => {
  it('accepts any object with get(), as well as a Map', () => {
    const index = buildMatchIndex(animals.items);
    const lion = animals.items.find((i) => i.id === 'a19')!;
    const prev = { item: lion, form: 'Lion', typed: 'lion' };
    const base = { category: animals, index, axis: alphabetical, prev };
    const viaGet = validateAnswer({ ...base, used: { get: (id: string) => (id === 'a19' ? 'Lion' : undefined) } }, 'lions');
    const viaMap = validateAnswer({ ...base, used: new Map([['a19', 'Lion']]) }, 'lions');
    expect(viaGet).toEqual({ ok: false, reject: 'duplicate', message: "Already used 'Lion'" });
    expect(viaMap).toEqual(viaGet);
  });
});
