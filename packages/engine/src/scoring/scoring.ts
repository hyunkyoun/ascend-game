import type { PointsBreakdown } from '../types.ts';
import { SCORING } from './config.ts';

/**
 * Multiplier for the k-th consecutive tight step: 1 -> 1, 2 -> 1.5, 3 -> 2, 4 -> 2.5, >= 5 -> 3.
 * k <= 0 -> 0 (not tight).
 */
export function comboMultiplier(streak: number): number {
  if (!(streak >= 1)) return 0;
  const steps = SCORING.comboMultipliers;
  const k = Math.min(Math.floor(streak), steps.length);
  return steps[k - 1]!;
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
  const base = SCORING.basePoints + SCORING.perAnswerIncrement * (input.answerNumber - 1);
  // A tight step is at least the 1st of its streak, even if the caller passed 0.
  const multiplier = input.tight ? comboMultiplier(Math.max(1, input.comboStreak)) : 0;
  const tight = input.tight ? Math.round(SCORING.tightBonus * multiplier) : 0;
  const speed = input.msSincePrevious <= SCORING.speedWindowMs ? SCORING.speedBonus : 0;
  return { base, tight, comboMultiplier: multiplier, speed, total: base + tight + speed };
}
