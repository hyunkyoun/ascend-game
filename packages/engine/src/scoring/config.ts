/** Spec constants. The spec is the source of truth; don't change these without the lead. */
export const TIMER = {
  startMs: 20_000,
  perCorrectMs: 5_000,
  wrongPenaltyMs: 1_000,
} as const;

export const SCORING = {
  basePoints: 100,
  perAnswerIncrement: 10, // answer n is worth 100 + 10 * (n - 1)
  tightBonus: 50,
  speedBonus: 25,
  speedWindowMs: 3_000, // inclusive: <= 3000ms since previous accepted (or run start)
  /** Multiplier for the k-th consecutive tight step (k = 1, 2, 3, ...); capped at the last value. */
  comboMultipliers: [1, 1.5, 2, 2.5, 3],
} as const;

/** Typo tolerance by normalized length of the candidate name. */
export const TYPO = {
  exactMaxLen: 4, // <= 4 chars: no typos allowed
  oneEditMaxLen: 8, // 5..8 chars: Damerau-Levenshtein <= 1; 9+ chars: <= 2
} as const;

export const DIFFICULTY = {
  /** Items with popularity >= this count as "well-known" in DifficultyStats. */
  commonPopularity: 0.5,
} as const;
