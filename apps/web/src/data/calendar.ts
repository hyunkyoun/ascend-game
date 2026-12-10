import { addDays, dateForPuzzleNumber, isDateKey, puzzleNumberForDate } from '../lib/dates.ts';
import type { PuzzleCalendar } from './types.ts';

export function createCalendar(launchDate: string, today: () => string): PuzzleCalendar {
  return {
    launchDate,
    today,
    todayNumber: () => puzzleNumberForDate(launchDate, today()),
    numberForDate: (date) => puzzleNumberForDate(launchDate, date),
    dateForNumber: (number) => dateForPuzzleNumber(launchDate, number),
  };
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export const FIXTURE_LAUNCH_KEY = 'ascend:fixture:launchDate';

/**
 * Fixture mode without VITE_LAUNCH_DATE: launch "30 days ago", pinned in localStorage on the
 * first visit so puzzle numbers (and therefore streaks and locks) stay stable across days.
 */
export function resolveFixtureLaunchDate(explicit: string | null, today: string, storage: KeyValueStorage | null): string {
  if (explicit) return explicit;
  try {
    const stored = storage?.getItem(FIXTURE_LAUNCH_KEY);
    if (stored && isDateKey(stored) && stored <= today) return stored;
  } catch {
    // storage unavailable: fall through
  }
  const launch = addDays(today, -30);
  try {
    storage?.setItem(FIXTURE_LAUNCH_KEY, launch);
  } catch {
    // ignore
  }
  return launch;
}
