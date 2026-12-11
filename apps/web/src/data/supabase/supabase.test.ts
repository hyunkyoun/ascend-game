import { describe, expect, it } from 'vitest';
import type { RunResult } from '@ascend/engine';
import { repoError } from './errors.ts';
import { parseAnswerList, pickTodayRow } from './supabasePuzzleSource.ts';
import { mergeServerResult, profileFromRow } from './supabaseRepos.ts';

const local: RunResult = {
  puzzleId: 'p1',
  puzzleNumber: 1,
  mode: 'daily',
  score: 100,
  altitude: 2,
  bestComboStreak: 1,
  chain: [],
  attempts: [{ input: 'Lion', atMs: 900 }],
  startedAt: '2026-12-10T10:00:00.000Z',
  endedAt: '2026-12-10T10:00:30.000Z',
};

describe('parseAnswerList', () => {
  it('accepts { items, version } and a bare array', () => {
    expect(parseAnswerList({ items: [{ id: 'a' }], version: 3 })).toEqual({ items: [{ id: 'a' }], version: 3 });
    expect(parseAnswerList([{ id: 'a' }])).toEqual({ items: [{ id: 'a' }], version: undefined });
    expect(parseAnswerList({ items: [], version: 'x' })).toEqual({ items: [], version: undefined });
    expect(parseAnswerList(null)).toBeNull();
    expect(parseAnswerList({ nope: 1 })).toBeNull();
  });
});

describe('pickTodayRow', () => {
  const rows = [{ date: '2026-12-09' }, { date: '2026-12-10' }, { date: '2026-12-11' }];
  it("prefers the local date, else the latest earlier one, never tomorrow's", () => {
    expect(pickTodayRow(rows, '2026-12-10')).toEqual({ date: '2026-12-10' });
    expect(pickTodayRow([rows[0]!, rows[2]!], '2026-12-10')).toEqual({ date: '2026-12-09' });
    expect(pickTodayRow([rows[2]!], '2026-12-10')).toBeNull();
  });
});

describe('profileFromRow', () => {
  it('maps snake_case columns with safe defaults', () => {
    expect(profileFromRow({ id: 'u', username: null, referral_code: 'K7', is_admin: true, streak: 3, max_streak: 5, games_played: 9, best_score: 1200, last_daily_number: 31 })).toEqual({
      id: 'u',
      username: null,
      referralCode: 'K7',
      referredBy: null,
      isAdmin: true,
      streak: 3,
      maxStreak: 5,
      gamesPlayed: 9,
      bestScore: 1200,
      lastDailyNumber: 31,
    });
  });
});

describe('mergeServerResult', () => {
  it("takes the server's numbers and chain, keeps local attempts", () => {
    const chainEntry = { itemId: 'i', form: 'Lion', typed: 'lion', atMs: 900, tight: false, points: { base: 10, tight: 0, comboMultiplier: 1, speed: 0, total: 10 } };
    const merged = mergeServerResult(local, {
      id: 'r',
      puzzleId: 'p1',
      mode: 'daily',
      score: 90,
      altitude: 1,
      bestCombo: 0,
      chain: [chainEntry, { bogus: true } as never],
      startedAt: local.startedAt,
      endedAt: '2026-12-10T10:00:29.000Z',
    });
    expect(merged.score).toBe(90);
    expect(merged.chain).toEqual([chainEntry]);
    expect(merged.attempts).toEqual(local.attempts);
    expect(mergeServerResult(local, null)).toBe(local);
  });
});

describe('repoError', () => {
  it('keeps API messages, maps RLS and network failures', () => {
    expect(repoError({ code: 'ASU02', message: 'Username taken' }).message).toBe('Username taken');
    expect(repoError({ code: '42501', message: 'permission denied' }).message).toMatch(/signed in/);
    expect(repoError(new Error('Failed to fetch')).code).toBe('offline');
    expect(repoError({ code: 'XX000', message: 'internal detail' }).message).not.toMatch(/internal/);
  });
});
