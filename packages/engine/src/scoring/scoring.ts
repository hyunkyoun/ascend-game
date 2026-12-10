import type { PointsBreakdown } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

/**
 * Multiplier for the k-th consecutive tight step: 1 -> 1, 2 -> 1.5, 3 -> 2, 4 -> 2.5, >= 5 -> 3.
 * k <= 0 -> 0 (not tight).
 */
export function comboMultiplier(streak: number): number {
  return notImplemented('comboMultiplier');
}

export interface ScoreInput {
  /** 1-based number of this accepted answer. */
  answerNumber: number;
  tight: boolean;
  /** Consecutive tight steps including this one (0 when not tight). */
  comboStreak: number;
  /** ms since the previous accepted answer, or since run start for the first answer. */
  msSincePrevious: number;
}

/** base = 100 + 10(n-1); tight = round(50 * comboMultiplier(streak)); speed = 25 if <= 3000ms. */
export function scoreAnswer(input: ScoreInput): PointsBreakdown {
  return notImplemented('scoreAnswer');
}
