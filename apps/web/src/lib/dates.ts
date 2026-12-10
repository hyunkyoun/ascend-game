/**
 * Calendar helpers. Dates are "YYYY-MM-DD" keys in the player's local time zone.
 * Day arithmetic goes through UTC so DST changes never shift a day.
 */

const DAY_MS = 86_400_000;
const KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Local calendar date of `d` as "YYYY-MM-DD". */
export function localDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isDateKey(s: unknown): s is string {
  if (typeof s !== 'string') return false;
  const m = KEY_RE.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === mo - 1 && t.getUTCDate() === d;
}

/** Days since 1970-01-01 for a date key. */
export function dayIndex(key: string): number {
  const m = KEY_RE.exec(key);
  if (!m) throw new Error(`Bad date key: ${key}`);
  return Math.round(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY_MS);
}

export function keyFromDayIndex(index: number): string {
  const d = new Date(index * DAY_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function addDays(key: string, days: number): string {
  return keyFromDayIndex(dayIndex(key) + days);
}

/** Puzzle #1 is the launch date, #2 the day after, and so on. May be <= 0 before launch. */
export function puzzleNumberForDate(launchDate: string, date: string): number {
  return dayIndex(date) - dayIndex(launchDate) + 1;
}

export function dateForPuzzleNumber(launchDate: string, number: number): string {
  return addDays(launchDate, number - 1);
}

/** "Thursday 10 December" for a date key, in the player's locale. */
export function formatLongDate(key: string, locale?: string): string {
  const d = new Date(dayIndex(key) * DAY_MS);
  return d.toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
