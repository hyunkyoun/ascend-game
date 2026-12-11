import { describe, expect, it } from 'vitest';
import type { RunResult } from '@ascend/engine';
import { memoryStorage } from '../lib/browserStorage.ts';
import {
  addPending,
  claimCandidates,
  expirePending,
  forgetAccount,
  PENDING_MAX_AGE_MS,
  PENDING_MAX_PER_OWNER,
  setGuestListVersion,
  createLocalStore,
  emptyStore,
  GUEST,
  markClaimed,
  MAX_STORED_RESULTS,
  parseChain,
  parseStore,
  prune,
  putServerResult,
  recordResult,
  removePending,
  RUN_KEY,
  STORE_KEY,
} from './localStore.ts';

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
  it('persists in-progress runs (own key), results and the referral code', () => {
    const storage = memoryStorage();
    const store = createLocalStore(storage);
    store.saveInProgress({ puzzleId: 'p1', puzzleNumber: 1, mode: 'daily', startedAtEpochMs: 1000, attempts: [{ input: 'Lion', atMs: 900 }] });
    expect(JSON.parse(storage.getItem(RUN_KEY)!).attempts).toEqual([{ input: 'Lion', atMs: 900 }]);
    expect(JSON.parse(storage.getItem(STORE_KEY)!).inProgress).toBeNull();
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

const entry = (n: number) => ({
  itemId: `i${n}`,
  form: `Form ${n}`,
  typed: `form ${n}`,
  atMs: 1000 * n,
  tight: false,
  points: { base: 10, tight: 0, comboMultiplier: 1, speed: 0, total: 10 },
});

describe('corrupted results (review #3)', () => {
  it('drops chain entries with missing or wrong-typed fields', () => {
    expect(parseChain([entry(1), null, { bogus: true }, { ...entry(2), atMs: 'x' }, { ...entry(3), points: { base: 1 } }, entry(4)])).toEqual([
      entry(1),
      entry(4),
    ]);
    expect(parseChain('junk')).toEqual([]);
  });

  it('parses a stored result whose chain is corrupt without throwing', () => {
    const raw = JSON.stringify({ v: 1, results: { p1: result(1, { chain: [null, { bogus: true }, entry(1)] as never }) } });
    expect(parseStore(raw).results.p1!.chain).toEqual([entry(1)]);
  });
});

describe('account ownership', () => {
  it('keeps account results apart from guest results and stats', () => {
    let s = recordResult(emptyStore(), result(5), 'user-a');
    expect(s.results).toEqual({});
    expect(s.gamesPlayed).toBe(0);
    expect(s.accountResults['user-a']!.p5!.score).toBe(500);
    s = recordResult(s, result(5), GUEST);
    expect(s.results.p5).toBeDefined();
    expect(s.gamesPlayed).toBe(1);
  });

  it('only clears the in-progress run of the same owner', () => {
    const run = { puzzleId: 'p5', puzzleNumber: 5, mode: 'daily' as const, startedAtEpochMs: 1, attempts: [], owner: 'user-a' };
    const s = recordResult({ ...emptyStore(), inProgress: run }, result(5), GUEST);
    expect(s.inProgress).toEqual(run);
    expect(recordResult(s, result(5), 'user-a').inProgress).toBeNull();
  });

  it('lets the server copy replace the local one', () => {
    let s = recordResult(emptyStore(), result(5), 'user-a');
    s = putServerResult(s, 'user-a', result(5, { score: 7 }));
    expect(s.accountResults['user-a']!.p5!.score).toBe(7);
    expect(putServerResult(s, GUEST, result(6))).toBe(s);
  });

  it('queues pending submissions once and removes them', () => {
    let s = addPending(emptyStore(), { owner: 'u', puzzleId: 'p5', listVersion: 3 }, 5);
    s = addPending(s, { owner: 'u', puzzleId: 'p5' }, 6);
    expect(s.pending).toEqual([{ owner: 'u', puzzleId: 'p5', listVersion: 3, tries: 0, createdAt: 5 }]);
    expect(removePending(s, 'u', 'p5').pending).toEqual([]);
  });

  it('offers unclaimed guest daily results from the live window, newest first', () => {
    let s = emptyStore();
    for (const n of [3, 4, 5]) s = recordResult(s, result(n));
    s = recordResult(s, result(6, { mode: 'archive' }));
    s = markClaimed(s, 'p5', 'user-a');
    expect(claimCandidates(s, 4).map((r) => r.puzzleNumber)).toEqual([4]);
    expect(claimCandidates(s, 3).map((r) => r.puzzleNumber)).toEqual([4, 3]);
  });

  it('round-trips the new fields and reads phase-1 data', () => {
    let s = recordResult(emptyStore(), result(5), 'user-a');
    s = addPending(markClaimed(s, 'p4', 'expired'), { owner: 'user-a', puzzleId: 'p5' });
    expect(parseStore(JSON.stringify(s))).toEqual(s);
    const phase1 = parseStore(JSON.stringify({ v: 1, streak: 2, results: { p1: result(1) } }));
    expect(phase1.accountResults).toEqual({});
    expect(phase1.pending).toEqual([]);
    expect(phase1.results.p1).toBeDefined();
  });

  it('moves a phase-1 in-progress run out of the main key on the next write', () => {
    const storage = memoryStorage();
    const run = { puzzleId: 'p1', puzzleNumber: 1, mode: 'daily', startedAtEpochMs: 1000, attempts: [] };
    storage.setItem(STORE_KEY, JSON.stringify({ v: 1, inProgress: run }));
    const store = createLocalStore(storage);
    expect(store.read().inProgress?.puzzleId).toBe('p1');
    store.setReferralCode('x');
    expect(JSON.parse(storage.getItem(STORE_KEY)!).inProgress).toBeNull();
    expect(store.read().inProgress?.puzzleId).toBe('p1');
  });
});

describe('prune (storage size)', () => {
  it('drops attempts from results older than two puzzles back, keeping chains', () => {
    const withAttempts = (n: number) => result(n, { attempts: [{ input: 'x', atMs: 1 }], chain: [entry(1)] });
    const pruned = prune({ p1: withAttempts(1), p8: withAttempts(8), p9: withAttempts(9), p10: withAttempts(10) });
    expect(pruned.p1!.attempts).toEqual([]);
    expect(pruned.p1!.chain).toHaveLength(1);
    expect(pruned.p8!.attempts).toHaveLength(1);
    expect(pruned.p10!.attempts).toHaveLength(1);
  });
});

describe('fix2: queue, cleanup and change notifications', () => {
  it('caps the queue per owner and expires old entries', () => {
    let s = emptyStore();
    for (let i = 0; i < PENDING_MAX_PER_OWNER + 3; i++) s = addPending(s, { owner: 'a', puzzleId: `p${i}` }, i);
    s = addPending(s, { owner: 'b', puzzleId: 'x' }, 0);
    expect(s.pending.filter((p) => p.owner === 'a')).toHaveLength(PENDING_MAX_PER_OWNER);
    expect(s.pending.some((p) => p.puzzleId === 'p0')).toBe(false);
    expect(expirePending(s, PENDING_MAX_AGE_MS + 1).pending.map((p) => p.puzzleId)).not.toContain('x');
    expect(expirePending(s, PENDING_MAX_AGE_MS).pending).toHaveLength(PENDING_MAX_PER_OWNER + 1);
  });

  it('never compacts or drops results that are still queued', () => {
    const withAttempts = (n: number) => result(n, { attempts: [{ input: 'x', atMs: 1 }] });
    const pruned = prune({ p1: withAttempts(1), p10: withAttempts(10) }, new Set(['p1']));
    expect(pruned.p1!.attempts).toHaveLength(1);
    let s = emptyStore();
    s = recordResult(s, withAttempts(1), 'u');
    s = addPending(s, { owner: 'u', puzzleId: 'p1' });
    s = recordResult(s, withAttempts(10), 'u');
    expect(s.accountResults.u!.p1!.attempts).toHaveLength(1);
  });

  it('sign-out keeps only queued results of that account; delete removes all of its entries', () => {
    let s = recordResult(emptyStore(), result(1), 'u');
    s = recordResult(s, result(2), 'u');
    s = recordResult(s, result(2), 'other');
    s = recordResult(s, result(3));
    s = addPending(s, { owner: 'u', puzzleId: 'p2' });
    s = markClaimed(s, 'p3', 'u');
    const out = forgetAccount(s, 'u', { keepPending: true });
    expect(Object.keys(out.accountResults.u!)).toEqual(['p2']);
    expect(out.pending).toHaveLength(1);
    expect(out.accountResults.other).toBeDefined();
    expect(out.results.p3).toBeDefined();
    const del = forgetAccount(s, 'u', { keepPending: false });
    expect(del.accountResults.u).toBeUndefined();
    expect(del.pending).toEqual([]);
    expect(del.claims).toEqual({});
    expect(del.accountResults.other).toBeDefined();
    expect(del.results.p3).toBeDefined();
  });

  it('remembers guest list versions and round-trips them', () => {
    let s = recordResult(emptyStore(), result(1));
    s = setGuestListVersion(s, 'p1', 4);
    expect(parseStore(JSON.stringify(s)).listVersions).toEqual({ p1: 4 });
    expect(setGuestListVersion(s, 'p1', undefined)).toBe(s);
  });

  it('I2: notifies same-tab subscribers on every write, not only other tabs', () => {
    const store = createLocalStore(memoryStorage());
    const seen: number[] = [];
    const off = store.subscribe(() => seen.push(1));
    store.recordResult(result(1), 'u');
    store.setReferralCode('abc');
    store.setReferralCode('abc'); // no change, no notification
    off();
    store.setReferralCode('xyz');
    expect(seen).toHaveLength(2);
  });
});
