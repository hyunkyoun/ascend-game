import { describe, expect, it } from 'vitest';
import type { RunResult } from '@ascend/engine';
import { memoryStorage } from '../lib/browserStorage.ts';
import { createLocalStore, emptyStore, MAX_STORED_RESULTS, parseStore, recordResult, STORE_KEY } from './localStore.ts';

const result = (n: number, over: Partial<RunResult> = {}): RunResult => ({
  puzzleId: `p${n}`,
  puzzleNumber: n,
  mode: 'daily',
  score: 100 * n,
  altitude: 2,
  bestComboStreak: 1,
  chain: [],
  attempts: [],
  startedAt: '2026-12-10T10:00:00.000Z',
  endedAt: '2026-12-10T10:00:30.000Z',
  ...over,
});

describe('parseStore', () => {
  it('falls back to an empty store for missing, corrupt or foreign data', () => {
    expect(parseStore(null)).toEqual(emptyStore());
    expect(parseStore('{not json')).toEqual(emptyStore());
    expect(parseStore('[]')).toEqual(emptyStore());
    expect(parseStore(JSON.stringify({ v: 2, streak: 5 }))).toEqual(emptyStore());
  });

  it('repairs bad fields instead of throwing', () => {
    const s = parseStore(
      JSON.stringify({
        v: 1,
        streak: -3,
        maxStreak: 'x',
        lastDailyNumber: 'y',
        gamesPlayed: 2.7,
        results: { p1: result(1), p2: { puzzleId: 'other' }, p3: 'junk' },
        inProgress: { puzzleId: 'p4', puzzleNumber: 4, startedAtEpochMs: 'soon' },
        referralCode: 42,
      }),
    );
    expect(s.streak).toBe(0);
    expect(s.maxStreak).toBe(0);
    expect(s.lastDailyNumber).toBeNull();
    expect(s.gamesPlayed).toBe(2);
    expect(Object.keys(s.results)).toEqual(['p1']);
    expect(s.inProgress).toBeNull();
    expect(s.referralCode).toBeNull();
  });

  it('round-trips a valid store', () => {
    const s = { ...recordResult(emptyStore(), result(3)), referralCode: 'abc' };
    expect(parseStore(JSON.stringify(s))).toEqual(s);
  });
});

describe('recordResult', () => {
  it('stores the result, updates daily stats and clears the matching in-progress run', () => {
    const base = { ...emptyStore(), inProgress: { puzzleId: 'p7', puzzleNumber: 7, mode: 'daily' as const, startedAtEpochMs: 1, attempts: [] } };
    const s = recordResult(base, result(7));
    expect(s.results.p7?.score).toBe(700);
    expect(s).toMatchObject({ streak: 1, maxStreak: 1, lastDailyNumber: 7, gamesPlayed: 1, bestScore: 700, inProgress: null });
  });

  it('is idempotent per puzzle (one run per day)', () => {
    const once = recordResult(emptyStore(), result(7));
    const twice = recordResult(once, result(7, { score: 99999 }));
    expect(twice).toBe(once);
    expect(twice.gamesPlayed).toBe(1);
  });

  it('builds a streak over consecutive days', () => {
    let s = emptyStore();
    for (const n of [1, 2, 3]) s = recordResult(s, result(n));
    expect(s.streak).toBe(3);
  });

  it('does not count archive runs toward stats', () => {
    const s = recordResult(emptyStore(), result(3, { mode: 'archive' }));
    expect(s.results.p3).toBeDefined();
    expect(s).toMatchObject({ streak: 0, gamesPlayed: 0, bestScore: 0, lastDailyNumber: null });
  });

  it('keeps only the most recent results', () => {
    let s = emptyStore();
    for (let n = 1; n <= MAX_STORED_RESULTS + 5; n++) s = recordResult(s, result(n));
    expect(Object.keys(s.results)).toHaveLength(MAX_STORED_RESULTS);
    expect(s.results.p1).toBeUndefined();
    expect(s.results[`p${MAX_STORED_RESULTS + 5}`]).toBeDefined();
    expect(s.gamesPlayed).toBe(MAX_STORED_RESULTS + 5);
  });
});

describe('createLocalStore', () => {
  it('persists in-progress runs, results and the referral code under ascend:v1', () => {
    const storage = memoryStorage();
    const store = createLocalStore(storage);
    store.saveInProgress({ puzzleId: 'p1', puzzleNumber: 1, mode: 'daily', startedAtEpochMs: 1000, attempts: [{ input: 'Lion', atMs: 900 }] });
    expect(JSON.parse(storage.getItem(STORE_KEY)!).inProgress.attempts).toEqual([{ input: 'Lion', atMs: 900 }]);
    store.clearInProgress('other');
    expect(store.read().inProgress).not.toBeNull();
    store.recordResult(result(1));
    expect(store.read().inProgress).toBeNull();
    expect(store.getResult('p1')?.score).toBe(100);
    store.setReferralCode('abc');
    expect(createLocalStore(storage).read().referralCode).toBe('abc');
  });

  it('keeps working when storage throws', () => {
    const broken = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('quota');
      },
      removeItem: () => {},
    };
    const store = createLocalStore(broken);
    expect(store.read()).toEqual(emptyStore());
    expect(() => store.recordResult(result(1))).not.toThrow();
  });
});
