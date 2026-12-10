import { describe, expect, it } from 'vitest';
import { SCORING, TIMER, TYPO, comboMultiplier, scoreAnswer } from '@ascend/engine';

describe('spec constants', () => {
  it('timer: 20s start, +5s per correct answer, -1s per wrong answer', () => {
    expect(TIMER.startMs).toBe(20_000);
    expect(TIMER.perCorrectMs).toBe(5_000);
    expect(TIMER.wrongPenaltyMs).toBe(1_000);
  });

  it('scoring: base 100, +10 per answer, tight +50, speed +25 within 3000ms, combo 1/1.5/2/2.5/3', () => {
    expect(SCORING.basePoints).toBe(100);
    expect(SCORING.perAnswerIncrement).toBe(10);
    expect(SCORING.tightBonus).toBe(50);
    expect(SCORING.speedBonus).toBe(25);
    expect(SCORING.speedWindowMs).toBe(3_000);
    expect([...SCORING.comboMultipliers]).toEqual([1, 1.5, 2, 2.5, 3]);
  });

  it('typos: exact up to 4 chars, 1 edit up to 8 chars, 2 edits beyond', () => {
    expect(TYPO.exactMaxLen).toBe(4);
    expect(TYPO.oneEditMaxLen).toBe(8);
  });
});

describe('comboMultiplier', () => {
  it('follows 1, 1.5, 2, 2.5, 3 for the 1st..5th consecutive tight step', () => {
    expect([1, 2, 3, 4, 5].map(comboMultiplier)).toEqual([1, 1.5, 2, 2.5, 3]);
  });

  it('is capped at x3 from the 5th tight step on', () => {
    expect(comboMultiplier(6)).toBe(3);
    expect(comboMultiplier(10)).toBe(3);
    expect(comboMultiplier(100)).toBe(3);
  });

  it('is 0 when there is no tight streak', () => {
    expect(comboMultiplier(0)).toBe(0);
    expect(comboMultiplier(-1)).toBe(0);
  });
});

const SLOW = 10_000; // well outside the speed window

describe('scoreAnswer: base points', () => {
  it('is 100 + 10 x (answer number - 1): 100, 110, 120, ...', () => {
    const bases = [1, 2, 3, 4, 10, 30].map(
      (n) => scoreAnswer({ answerNumber: n, tight: false, comboStreak: 0, msSincePrevious: SLOW }).base,
    );
    expect(bases).toEqual([100, 110, 120, 130, 190, 390]);
  });

  it('a plain answer (not tight, not fast) is worth only its base', () => {
    expect(scoreAnswer({ answerNumber: 3, tight: false, comboStreak: 0, msSincePrevious: SLOW })).toEqual({
      base: 120,
      tight: 0,
      comboMultiplier: 0,
      speed: 0,
      total: 120,
    });
  });
});

describe('scoreAnswer: tight bonus with combo', () => {
  it.each([
    [1, 1, 50],
    [2, 1.5, 75],
    [3, 2, 100],
    [4, 2.5, 125],
    [5, 3, 150],
    [8, 3, 150],
  ])('streak %i -> multiplier %d, tight bonus %i', (streak, mult, bonus) => {
    const p = scoreAnswer({ answerNumber: 9, tight: true, comboStreak: streak, msSincePrevious: SLOW });
    expect(p.comboMultiplier).toBe(mult);
    expect(p.tight).toBe(bonus);
    expect(Number.isInteger(p.tight)).toBe(true);
    expect(p.total).toBe(180 + bonus);
  });

  it('a non-tight answer has tight bonus 0 and multiplier 0', () => {
    const p = scoreAnswer({ answerNumber: 2, tight: false, comboStreak: 0, msSincePrevious: SLOW });
    expect(p.tight).toBe(0);
    expect(p.comboMultiplier).toBe(0);
  });
});

describe('scoreAnswer: speed bonus', () => {
  const speed = (ms: number) => scoreAnswer({ answerNumber: 1, tight: false, comboStreak: 0, msSincePrevious: ms }).speed;

  it('is +25 within 3 seconds, inclusive of exactly 3000ms', () => {
    expect(speed(0)).toBe(25);
    expect(speed(1500)).toBe(25);
    expect(speed(3000)).toBe(25);
  });

  it('is 0 from 3001ms on', () => {
    expect(speed(3001)).toBe(0);
    expect(speed(60_000)).toBe(0);
  });
});

describe('scoreAnswer: total', () => {
  it('total = base + tight + speed', () => {
    expect(scoreAnswer({ answerNumber: 4, tight: true, comboStreak: 3, msSincePrevious: 1000 })).toEqual({
      base: 130,
      tight: 100,
      comboMultiplier: 2,
      speed: 25,
      total: 255,
    });
    expect(scoreAnswer({ answerNumber: 1, tight: false, comboStreak: 0, msSincePrevious: 3000 })).toEqual({
      base: 100,
      tight: 0,
      comboMultiplier: 0,
      speed: 25,
      total: 125,
    });
  });
});
