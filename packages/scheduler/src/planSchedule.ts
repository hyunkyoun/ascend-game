import type { PlanInput, PlanOutput } from './types.ts';

/**
 * Rules (all from config): pinned dates win; existing scheduler rows in range are kept unless
 * a pin replaces them or they now violate a rule; never the same axis as the previous day;
 * prefer the least-used axis over the trailing window (so new axes catch up); no category
 * within categoryCooldownDays; band follows weekdayBands; no shared tag with the previous
 * tagCooldownDays; only playable pairs of active categories; deterministic for a given seed.
 */
export function planSchedule(input: PlanInput): PlanOutput {
  throw new Error('planSchedule is not implemented yet');
}
