import type { RunResult } from '@ascend/engine';

export interface GuestStats {
  /** Consecutive daily puzzle numbers completed, ending at lastDailyNumber. */
  streak: number;
  maxStreak: number;
  lastDailyNumber: number | null;
  gamesPlayed: number;
  bestScore: number;
}

export const EMPTY_STATS: GuestStats = { streak: 0, maxStreak: 0, lastDailyNumber: null, gamesPlayed: 0, bestScore: 0 };

/**
 * Applies a finished run. Only daily runs count; archive runs leave stats alone.
 * A daily puzzle that directly follows lastDailyNumber extends the streak; any gap restarts it at 1.
 * The caller must not apply the same puzzle twice (localStore guards this by puzzleId).
 */
export function applyResultToStats(stats: GuestStats, result: Pick<RunResult, 'mode' | 'puzzleNumber' | 'score'>): GuestStats {
  if (result.mode !== 'daily') return stats;
  const n = result.puzzleNumber;
  const last = stats.lastDailyNumber;
  let streak: number;
  if (last === n) streak = stats.streak; // already counted (defensive)
  else if (last !== null && last === n - 1) streak = stats.streak + 1;
  else if (last !== null && last > n) streak = stats.streak; // older puzzle finishing late: no change
  else streak = 1;
  return {
    streak,
    maxStreak: Math.max(stats.maxStreak, streak),
    lastDailyNumber: last === null ? n : Math.max(last, n),
    gamesPlayed: stats.gamesPlayed + 1,
    bestScore: Math.max(stats.bestScore, result.score),
  };
}

/**
 * The streak to show today (API.md): still alive if the last daily is yesterday's puzzle or
 * later (`last_daily_number >= todayNumber - 1`), otherwise broken (0). "Later" covers a device
 * a timezone ahead of the calendar used here.
 */
export function currentStreak(stats: GuestStats, todayNumber: number): number {
  const last = stats.lastDailyNumber;
  if (last === null) return 0;
  return last >= todayNumber - 1 ? stats.streak : 0;
}
