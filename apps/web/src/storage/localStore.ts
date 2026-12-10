/**
 * Versioned guest state in localStorage under `ascend:v1` (PLAN §5 "Guest -> account").
 * Everything read back is treated as untrusted: bad or missing fields fall back to defaults,
 * so a corrupted entry can never crash the app.
 */
import type { Attempt, ChainEntry, PuzzleMode, RunResult } from '@ascend/engine';
import type { StorageLike } from '../lib/browserStorage.ts';
import { applyResultToStats, EMPTY_STATS, type GuestStats } from '../features/streaks/streak.ts';

export const STORE_KEY = 'ascend:v1';
/** Oldest results are dropped beyond this many, to stay well inside localStorage quotas. */
export const MAX_STORED_RESULTS = 120;

/** Last known progress, so a run can be closed out even if it can't be replayed. */
export interface RunSnapshot {
  score: number;
  bestComboStreak: number;
  chain: ChainEntry[];
  /** epoch ms */
  deadlineEpochMs: number;
}

export interface InProgressRun {
  puzzleId: string;
  puzzleNumber: number;
  mode: PuzzleMode;
  startedAtEpochMs: number;
  attempts: Attempt[];
  snapshot?: RunSnapshot;
}

export interface StoreV1 extends GuestStats {
  v: 1;
  /** Finished runs by puzzleId. */
  results: Record<string, RunResult>;
  inProgress: InProgressRun | null;
  referralCode: string | null;
}

export function emptyStore(): StoreV1 {
  return { v: 1, ...EMPTY_STATS, results: {}, inProgress: null, referralCode: null };
}

// ------------------------------------------------------------------ parsing

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const nonNeg = (v: unknown): number => Math.max(0, Math.floor(num(v, 0)));
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const isMode = (v: unknown): v is PuzzleMode => v === 'daily' || v === 'archive';

function parseResult(v: unknown): RunResult | null {
  if (!isObj(v)) return null;
  if (!str(v.puzzleId) || !isMode(v.mode) || !Array.isArray(v.chain)) return null;
  if (typeof v.puzzleNumber !== 'number' || typeof v.score !== 'number') return null;
  return {
    puzzleId: v.puzzleId as string,
    puzzleNumber: v.puzzleNumber,
    mode: v.mode,
    score: v.score,
    altitude: nonNeg(v.altitude),
    bestComboStreak: nonNeg(v.bestComboStreak),
    chain: v.chain as ChainEntry[],
    attempts: Array.isArray(v.attempts) ? (v.attempts as Attempt[]) : [],
    startedAt: str(v.startedAt) ?? new Date(0).toISOString(),
    endedAt: str(v.endedAt) ?? new Date(0).toISOString(),
  };
}

function parseSnapshot(v: unknown): RunSnapshot | undefined {
  if (!isObj(v) || !Array.isArray(v.chain)) return undefined;
  return {
    score: num(v.score, 0),
    bestComboStreak: nonNeg(v.bestComboStreak),
    chain: v.chain as ChainEntry[],
    deadlineEpochMs: num(v.deadlineEpochMs, 0),
  };
}

function parseInProgress(v: unknown): InProgressRun | null {
  if (!isObj(v)) return null;
  const puzzleId = str(v.puzzleId);
  if (!puzzleId || typeof v.puzzleNumber !== 'number' || typeof v.startedAtEpochMs !== 'number') return null;
  if (!Number.isFinite(v.startedAtEpochMs)) return null;
  const run: InProgressRun = {
    puzzleId,
    puzzleNumber: v.puzzleNumber,
    mode: isMode(v.mode) ? v.mode : 'daily',
    startedAtEpochMs: v.startedAtEpochMs,
    // Left as-is: the engine's validateAttempts decides whether these can be replayed.
    attempts: Array.isArray(v.attempts) ? (v.attempts as Attempt[]) : [],
  };
  const snapshot = parseSnapshot(v.snapshot);
  if (snapshot) run.snapshot = snapshot;
  return run;
}

export function parseStore(raw: string | null): StoreV1 {
  if (!raw) return emptyStore();
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return emptyStore();
  }
  if (!isObj(data) || data.v !== 1) return emptyStore();
  const results: Record<string, RunResult> = {};
  if (isObj(data.results)) {
    for (const [id, r] of Object.entries(data.results)) {
      const parsed = parseResult(r);
      if (parsed && parsed.puzzleId === id) results[id] = parsed;
    }
  }
  const last = data.lastDailyNumber;
  return {
    v: 1,
    streak: nonNeg(data.streak),
    maxStreak: nonNeg(data.maxStreak),
    lastDailyNumber: typeof last === 'number' && Number.isFinite(last) ? last : null,
    gamesPlayed: nonNeg(data.gamesPlayed),
    bestScore: nonNeg(data.bestScore),
    results,
    inProgress: parseInProgress(data.inProgress),
    referralCode: str(data.referralCode),
  };
}

// ------------------------------------------------------------------ pure updates

/**
 * Records a finished run: saves the result, updates daily stats once per puzzle and clears the
 * in-progress run for that puzzle. Recording the same puzzle again is a no-op.
 */
export function recordResult(store: StoreV1, result: RunResult): StoreV1 {
  const inProgress = store.inProgress?.puzzleId === result.puzzleId ? null : store.inProgress;
  if (store.results[result.puzzleId]) return inProgress === store.inProgress ? store : { ...store, inProgress };
  const stats = applyResultToStats(store, result);
  let results = { ...store.results, [result.puzzleId]: result };
  const ids = Object.keys(results);
  if (ids.length > MAX_STORED_RESULTS) {
    const keep = Object.values(results)
      .sort((a, b) => b.puzzleNumber - a.puzzleNumber)
      .slice(0, MAX_STORED_RESULTS);
    results = Object.fromEntries(keep.map((r) => [r.puzzleId, r]));
  }
  return { ...store, ...stats, results, inProgress };
}

// ------------------------------------------------------------------ store object

export interface LocalStore {
  read(): StoreV1;
  update(fn: (s: StoreV1) => StoreV1): StoreV1;
  getResult(puzzleId: string): RunResult | null;
  saveInProgress(run: InProgressRun): void;
  clearInProgress(puzzleId?: string): void;
  recordResult(result: RunResult): StoreV1;
  setReferralCode(code: string): void;
}

export function createLocalStore(storage: StorageLike): LocalStore {
  const read = () => {
    try {
      return parseStore(storage.getItem(STORE_KEY));
    } catch {
      return emptyStore();
    }
  };
  const write = (s: StoreV1) => {
    try {
      storage.setItem(STORE_KEY, JSON.stringify(s));
    } catch {
      // Quota or blocked storage: the game keeps working, it just won't persist.
    }
  };
  const update = (fn: (s: StoreV1) => StoreV1) => {
    const before = read();
    const after = fn(before);
    if (after !== before) write(after);
    return after;
  };
  return {
    read,
    update,
    getResult: (id) => read().results[id] ?? null,
    saveInProgress: (run) => void update((s) => ({ ...s, inProgress: run })),
    clearInProgress: (puzzleId) =>
      void update((s) => (s.inProgress && (!puzzleId || s.inProgress.puzzleId === puzzleId) ? { ...s, inProgress: null } : s)),
    recordResult: (result) => update((s) => recordResult(s, result)),
    setReferralCode: (code) => void update((s) => (s.referralCode === code ? s : { ...s, referralCode: code })),
  };
}
