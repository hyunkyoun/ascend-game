import { describe, expect, it } from 'vitest';
import { addDays, dateForPuzzleNumber, isDateKey, localDateKey, puzzleNumberForDate } from './dates.ts';
import { parseEnv } from './env.ts';

describe('dates', () => {
  it('formats local dates', () => {
    expect(localDateKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(localDateKey(new Date(2026, 11, 31, 0, 0))).toBe('2026-12-31');
  });

  it('validates keys', () => {
    expect(isDateKey('2026-02-28')).toBe(true);
    expect(isDateKey('2026-02-30')).toBe(false);
    expect(isDateKey('2026-2-3')).toBe(false);
    expect(isDateKey(42)).toBe(false);
  });

  it('does day arithmetic across months, years and DST', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2026-03-28', 2)).toBe('2026-03-30');
  });

  it('numbers puzzles from the launch date', () => {
    expect(puzzleNumberForDate('2027-01-01', '2027-01-01')).toBe(1);
    expect(puzzleNumberForDate('2027-01-01', '2027-02-01')).toBe(32);
    expect(puzzleNumberForDate('2027-01-01', '2026-12-31')).toBe(0);
    expect(dateForPuzzleNumber('2027-01-01', 32)).toBe('2027-02-01');
  });
});

describe('parseEnv', () => {
  it('defaults to fixture data without a Supabase URL', () => {
    const env = parseEnv({}, 'http://localhost:5173');
    expect(env.dataSource).toBe('fixture');
    expect(env.publicUrl).toBe('http://localhost:5173');
    expect(env.launchDate).toBeNull();
  });

  it('uses Supabase when a URL is set, unless told otherwise', () => {
    expect(parseEnv({ VITE_SUPABASE_URL: 'http://x' }, 'o').dataSource).toBe('supabase');
    expect(parseEnv({ VITE_SUPABASE_URL: 'http://x', VITE_DATA_SOURCE: 'fixture' }, 'o').dataSource).toBe('fixture');
    expect(parseEnv({ VITE_DATA_SOURCE: 'SUPABASE' }, 'o').dataSource).toBe('supabase');
  });

  it('cleans the public URL and ignores a bad launch date', () => {
    const env = parseEnv({ VITE_PUBLIC_URL: 'https://ascend.example/ ', VITE_LAUNCH_DATE: '2027-13-01' }, 'o');
    expect(env.publicUrl).toBe('https://ascend.example');
    expect(env.launchDate).toBeNull();
    expect(parseEnv({ VITE_LAUNCH_DATE: '2027-01-01' }, 'o').launchDate).toBe('2027-01-01');
  });
});

describe('nextActiveDay (review #2: midnight hold)', () => {
  it('follows today only when the screen is not busy', async () => {
    const { nextActiveDay } = await import('./hooks.ts');
    expect(nextActiveDay('2026-12-10', '2026-12-11', true)).toBe('2026-12-10');
    expect(nextActiveDay('2026-12-10', '2026-12-11', false)).toBe('2026-12-11');
  });
});

describe('wallNow (review #5)', () => {
  it('is Date.now()', async () => {
    const { wallNow } = await import('./clock.ts');
    const before = Date.now();
    const t = wallNow();
    expect(t).toBeGreaterThanOrEqual(before);
    expect(t).toBeLessThanOrEqual(Date.now());
  });
});
