import { describe, expect, it } from 'vitest';
import { comboMultiplier, scoreAnswer } from './scoring.ts';

describe('comboMultiplier', () => {
  it('follows 1, 1.5, 2, 2.5, 3 and caps at 3', () => {
    expect([1, 2, 3, 4, 5, 6, 10, 100].map(comboMultiplier)).toEqual([1, 1.5, 2, 2.5, 3, 3, 3, 3]);
  });

  it('is 0 when not tight', () => {
    expect(comboMultiplier(0)).toBe(0);
    expect(comboMultiplier(-1)).toBe(0);
    expect(comboMultiplier(Number.NaN)).toBe(0);
  });
});

describe('scoreAnswer', () => {
  const base = { answerNumber: 1, tight: false, comboStreak: 0, msSincePrevious: 10_000 };

  it('base = 100 + 10 * (n - 1)', () => {
    expect(scoreAnswer({ ...base, answerNumber: 1 }).base).toBe(100);
    expect(scoreAnswer({ ...base, answerNumber: 2 }).base).toBe(110);
    expect(scoreAnswer({ ...base, answerNumber: 17 }).base).toBe(260);
  });

  it('non-tight answers get no tight bonus and a 0 multiplier', () => {
    expect(scoreAnswer(base)).toEqual({ base: 100, tight: 0, comboMultiplier: 0, speed: 0, total: 100 });
  });

  it('tight bonus = round(50 * multiplier)', () => {
    const t = (streak: number) => scoreAnswer({ ...base, tight: true, comboStreak: streak });
    expect([1, 2, 3, 4, 5, 6].map((k) => t(k).tight)).toEqual([50, 75, 100, 125, 150, 150]);
    expect([1, 2, 3, 4, 5, 6].map((k) => t(k).comboMultiplier)).toEqual([1, 1.5, 2, 2.5, 3, 3]);
  });

  it('treats a tight answer with streak 0 as the first of a streak', () => {
    expect(scoreAnswer({ ...base, tight: true, comboStreak: 0 })).toMatchObject({ tight: 50, comboMultiplier: 1 });
  });

  it('speed bonus = 25 when <= 3000ms since the previous answer (inclusive)', () => {
    expect(scoreAnswer({ ...base, msSincePrevious: 0 }).speed).toBe(25);
    expect(scoreAnswer({ ...base, msSincePrevious: 2999 }).speed).toBe(25);
    expect(scoreAnswer({ ...base, msSincePrevious: 3000 }).speed).toBe(25);
    expect(scoreAnswer({ ...base, msSincePrevious: 3001 }).speed).toBe(0);
  });

  it('total = base + tight + speed', () => {
    expect(scoreAnswer({ answerNumber: 5, tight: true, comboStreak: 4, msSincePrevious: 1200 })).toEqual({
      base: 140,
      tight: 125,
      comboMultiplier: 2.5,
      speed: 25,
      total: 290,
    });
  });
});
