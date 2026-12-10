import { localDateKey } from './dates.ts';

/**
 * Monotonic epoch-ms clock for run timing. Unlike Date.now() it never jumps when the
 * device clock is adjusted mid-run, but it still lines up with epoch time across reloads.
 */
export function monotonicNow(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function' && performance.timeOrigin) {
    return performance.timeOrigin + performance.now();
  }
  return Date.now();
}

/** Today's local calendar date ("YYYY-MM-DD"). The daily puzzle resets at local midnight. */
export function todayKey(): string {
  return localDateKey(new Date());
}
