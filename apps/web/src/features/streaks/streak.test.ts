import { describe, expect, it } from 'vitest';
import { applyResultToStats, currentStreak, EMPTY_STATS, type GuestStats } from './streak.ts';

const daily = (puzzleNumber: number, score = 100) => ({ mode: 'daily' as const, puzzleNumber, score });

function play(...numbers: number[]): GuestStats {
  return numbers.reduce((s, n) => applyResultToStats(s, daily(n, n * 10)), EMPTY_STATS);
}

describe('guest streaks', () => {
  it('counts consecutive daily puzzle numbers', () => {
    const s = play(5, 6, 7);
    expect(s).toMatchObject({ streak: 3, maxStreak: 3, lastDailyNumber: 7, gamesPlayed: 3, bestScore: 70 });
  });

  it('restarts after a gap but keeps the max', () => {
    const s = play(1, 2, 3, 5, 6);
    expect(s).toMatchObject({ streak: 2, maxStreak: 3, lastDailyNumber: 6, gamesPlayed: 5 });
  });

  it('ignores archive runs', () => {
    const s = applyResultToStats(play(3), { mode: 'archive', puzzleNumber: 4, score: 9999 });
    expect(s).toEqual(play(3));
  });

  it('keeps the best score', () => {
    const s = applyResultToStats(applyResultToStats(EMPTY_STATS, daily(1, 500)), daily(2, 200));
    expect(s.bestScore).toBe(500);
  });

  it('shows a live streak only if the last daily was today or yesterday', () => {
    const s = play(9, 10);
    expect(currentStreak(s, 10)).toBe(2);
    expect(currentStreak(s, 11)).toBe(2);
    expect(currentStreak(s, 12)).toBe(0);
    expect(currentStreak(EMPTY_STATS, 1)).toBe(0);
  });
});
