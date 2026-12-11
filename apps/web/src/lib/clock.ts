import { localDateKey } from './dates.ts';

/**
 * Epoch-ms clock for run timing. Date.now(), not performance.timeOrigin + performance.now():
 * the latter can stop while the device sleeps, so a resumed run would end at once or the
 * server would see an impossible timeline. The engine already tolerates a clock that jumps back.
 */
export function wallNow(): number {
  return Date.now();
}

/** Today's local calendar date ("YYYY-MM-DD"). The daily puzzle resets at local midnight. */
export function todayKey(): string {
  return localDateKey(new Date());
}
