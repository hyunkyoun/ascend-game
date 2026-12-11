/**
 * Versioned local state in localStorage under `ascend:v1` (PLAN §5 "Guest -> account").
 * Guest runs live in `results` (with the guest stats); runs played while signed in live in
 * `accountResults[userId]`, so switching accounts on one device never mixes locks or stats.
 * Everything read back is treated as untrusted: bad or missing fields fall back to defaults,
 * so a corrupted entry can never crash the app.
 */
import type { Attempt, ChainEntry, PuzzleMode, RunResult } from '@ascend/engine';
import type { StorageLike } from '../lib/browserStorage.ts';
import { applyResultToStats, EMPTY_STATS, type GuestStats } from '../features/streaks/streak.ts';

export const STORE_KEY = 'ascend:v1';
/** Oldest results are dropped beyond this many, to stay well inside localStorage quotas. */
export const MAX_STORED_RESULTS = 120;
/** The run in progress lives under its own key: it is rewritten after every answer. */
export const RUN_KEY = 'ascend:v1:run';
/** Results more than this many puzzles older than the newest keep their chain but drop attempts. */
export const KEEP_ATTEMPTS_FOR = 2;
/** Queued submissions older than this can't be accepted any more (puzzles are live ~2 days). */
export const PENDING_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
/** At most this many queued submissions per account. */
export const PENDING_MAX_PER_OWNER = 10;

/** Last known progress, so a run can be closed out even if it can't be replayed. */
export interface RunSnapshot {
  score: number;
  bestComboStreak: number;
  chain: ChainEntry[];
  /** epoch ms */
  deadlineEpochMs: number;
}

/** Who played a run: 'guest', or the signed-in user's id. */
export type Owner = string;
export const GUEST: Owner = 'guest';

export interface InProgressRun {
  puzzleId: string;
  puzzleNumber: number;
  mode: PuzzleMode;
  startedAtEpochMs: number;
  attempts: Attempt[];
  snapshot?: RunSnapshot;
  /** Defaults to GUEST (phase-1 saves). */
  owner?: Owner;
  listVersion?: number;
}

/** A signed-in run that still has to reach submit-result. */
export interface PendingSubmit {
  owner: Owner;
  puzzleId: string;
  listVersion?: number;
  /** Server errors so far (network failures are not counted). */
  tries: number;
  /** epoch ms when queued; entries older than PENDING_MAX_AGE_MS are dropped. */
  createdAt: number;
}

export interface StoreV1 extends GuestStats {
  v: 1;
  /** Guest runs by puzzleId. */
  results: Record<string, RunResult>;
  /** Signed-in runs: userId -> puzzleId -> result (the server's copy once synced). */
  accountResults: Record<string, Record<string, RunResult>>;
  pending: PendingSubmit[];
  /** Guest results already claimed by an account (puzzleId -> userId, or 'expired'). */
  claims: Record<string, string>;
  /** get_answer_list version each guest result was played with (RunResult itself is frozen). */
  listVersions: Record<string, number>;
  inProgress: InProgressRun | null;
  referralCode: string | null;
}

export function emptyStore(): StoreV1 {
  return {
    v: 1,
    ...EMPTY_STATS,
    results: {},
    accountResults: {},
    pending: [],
    claims: {},
    listVersions: {},
    inProgress: null,
    referralCode: null,
  };
}

// ------------------------------------------------------------------ parsing

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const nonNeg = (v: unknown): number => Math.max(0, Math.floor(num(v, 0)));
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const isMode = (v: unknown): v is PuzzleMode => v === 'daily' || v === 'archive';

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One chain entry, or null if any field is missing or the wrong type. */
export function parseChainEntry(v: unknown): ChainEntry | null {
  if (!isObj(v)) return null;
  const p = v.points;
  if (typeof v.itemId !== 'string' || typeof v.form !== 'string' || typeof v.typed !== 'string' || !finite(v.atMs)) return null;
  if (!isObj(p) || !finite(p.base) || !finite(p.tight) || !finite(p.comboMultiplier) || !finite(p.speed) || !finite(p.total)) return null;
  return {
    itemId: v.itemId,
    form: v.form,
    typed: v.typed,
    atMs: v.atMs,
    tight: v.tight === true,
    points: { base: p.base, tight: p.tight, comboMultiplier: p.comboMultiplier, speed: p.speed, total: p.total },
  };
}

/** Valid chain entries only: a corrupted entry is dropped rather than crashing the screen. */
export function parseChain(v: unknown): ChainEntry[] {
  if (!Array.isArray(v)) return [];
  const out: ChainEntry[] = [];
  for (const e of v) {
    const parsed = parseChainEntry(e);
    if (parsed) out.push(parsed);
  }
  return out;
}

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
    chain: parseChain(v.chain),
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
    chain: parseChain(v.chain),
    deadlineEpochMs: num(v.deadlineEpochMs, 0),
  };
}

export function parseInProgress(v: unknown): InProgressRun | null {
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
  if (str(v.owner)) run.owner = v.owner as string;
  if (typeof v.listVersion === 'number' && Number.isFinite(v.listVersion)) run.listVersion = v.listVersion;
  return run;
}

function parseResultMap(v: unknown): Record<string, RunResult> {
  const out: Record<string, RunResult> = {};
  if (!isObj(v)) return out;
  for (const [id, r] of Object.entries(v)) {
    const parsed = parseResult(r);
    if (parsed && parsed.puzzleId === id) out[id] = parsed;
  }
  return out;
}

function parsePending(v: unknown): PendingSubmit[] {
  if (!Array.isArray(v)) return [];
  const out: PendingSubmit[] = [];
  for (const p of v) {
    if (!isObj(p) || !str(p.owner) || !str(p.puzzleId)) continue;
    const item: PendingSubmit = {
      owner: p.owner as string,
      puzzleId: p.puzzleId as string,
      tries: nonNeg(p.tries),
      // Phase-2 entries had no timestamp: treat them as queued now (they still age out).
      createdAt: typeof p.createdAt === 'number' && Number.isFinite(p.createdAt) ? p.createdAt : Date.now(),
    };
    if (typeof p.listVersion === 'number') item.listVersion = p.listVersion;
    out.push(item);
  }
  return out.slice(-50);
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
  const results = parseResultMap(data.results);
  const accountResults: Record<string, Record<string, RunResult>> = {};
  if (isObj(data.accountResults)) {
    for (const [uid, m] of Object.entries(data.accountResults)) accountResults[uid] = parseResultMap(m);
  }
  const claims: Record<string, string> = {};
  if (isObj(data.claims)) for (const [k, v] of Object.entries(data.claims)) if (str(v)) claims[k] = v as string;
  const listVersions: Record<string, number> = {};
  if (isObj(data.listVersions)) {
    for (const [k, v] of Object.entries(data.listVersions)) if (typeof v === 'number' && Number.isFinite(v)) listVersions[k] = v;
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
    accountResults,
    pending: parsePending(data.pending),
    claims,
    listVersions,
    inProgress: parseInProgress(data.inProgress),
    referralCode: str(data.referralCode),
  };
}

// ------------------------------------------------------------------ pure updates

/**
 * Caps the number of stored results and drops the attempt logs of old ones (only needed to
 * submit or claim a result, which the server allows for today and yesterday only). Results in
 * `keep` (still queued for submission) are never dropped or compacted.
 */
export function prune(results: Record<string, RunResult>, keep: ReadonlySet<string> = new Set()): Record<string, RunResult> {
  let list = Object.values(results);
  if (list.length === 0) return results;
  list.sort((a, b) => b.puzzleNumber - a.puzzleNumber);
  const keepFrom = list[0]!.puzzleNumber - KEEP_ATTEMPTS_FOR;
  const compact = (r: RunResult) => r.puzzleNumber < keepFrom && r.attempts.length > 0 && !keep.has(r.puzzleId);
  const needsCompaction = list.some(compact);
  if (list.length <= MAX_STORED_RESULTS && !needsCompaction) return results;
  const kept = list.filter((r, i) => i < MAX_STORED_RESULTS || keep.has(r.puzzleId));
  list = kept.map((r) => (compact(r) ? { ...r, attempts: [] } : r));
  return Object.fromEntries(list.map((r) => [r.puzzleId, r]));
}

/** Puzzle ids still queued for `owner`. */
export function pendingIds(store: StoreV1, owner: Owner): Set<string> {
  return new Set(store.pending.filter((p) => p.owner === owner).map((p) => p.puzzleId));
}

/** The finished runs of one owner. */
export function resultsFor(store: StoreV1, owner: Owner): Record<string, RunResult> {
  return owner === GUEST ? store.results : (store.accountResults[owner] ?? {});
}

const inProgressOwner = (run: InProgressRun | null): Owner => run?.owner ?? GUEST;

/**
 * Records a finished run: saves the result, updates the guest stats once per puzzle (guest daily
 * runs only; account stats come from the server) and clears the matching in-progress run.
 * Recording the same puzzle again for the same owner is a no-op.
 */
export function recordResult(store: StoreV1, result: RunResult, owner: Owner = GUEST): StoreV1 {
  const ip = store.inProgress;
  const inProgress = ip?.puzzleId === result.puzzleId && inProgressOwner(ip) === owner ? null : ip;
  if (resultsFor(store, owner)[result.puzzleId]) return inProgress === ip ? store : { ...store, inProgress };
  if (owner === GUEST) {
    const stats = applyResultToStats(store, result);
    return { ...store, ...stats, results: prune({ ...store.results, [result.puzzleId]: result }), inProgress };
  }
  const mine = prune({ ...resultsFor(store, owner), [result.puzzleId]: result }, pendingIds(store, owner));
  return { ...store, accountResults: { ...store.accountResults, [owner]: mine }, inProgress };
}

/** Remembers which answer-list version a guest result was played with (sent when it's claimed). */
export function setGuestListVersion(store: StoreV1, puzzleId: string, version: number | undefined): StoreV1 {
  if (version === undefined || store.listVersions[puzzleId] === version) return store;
  const entries = Object.entries({ ...store.listVersions, [puzzleId]: version }).filter(([id]) => id === puzzleId || store.results[id]);
  return { ...store, listVersions: Object.fromEntries(entries) };
}

/** Replaces an account's local copy with the server's (the server is the truth). */
export function putServerResult(store: StoreV1, owner: Owner, result: RunResult): StoreV1 {
  if (owner === GUEST) return store;
  const ip = store.inProgress;
  const inProgress = ip?.puzzleId === result.puzzleId && inProgressOwner(ip) === owner ? null : ip;
  const mine = prune({ ...resultsFor(store, owner), [result.puzzleId]: result }, pendingIds(store, owner));
  return { ...store, accountResults: { ...store.accountResults, [owner]: mine }, inProgress };
}

/** Queues a submission (once per owner + puzzle), keeping at most PENDING_MAX_PER_OWNER per owner. */
export function addPending(store: StoreV1, p: Omit<PendingSubmit, 'tries' | 'createdAt'>, now = Date.now()): StoreV1 {
  if (store.pending.some((x) => x.owner === p.owner && x.puzzleId === p.puzzleId)) return store;
  let pending = [...store.pending, { ...p, tries: 0, createdAt: now }];
  const mine = pending.filter((x) => x.owner === p.owner);
  if (mine.length > PENDING_MAX_PER_OWNER) {
    const drop = new Set(mine.slice(0, mine.length - PENDING_MAX_PER_OWNER));
    pending = pending.filter((x) => !drop.has(x));
  }
  return { ...store, pending };
}

/** Drops queued submissions that are too old for the server to accept. */
export function expirePending(store: StoreV1, now = Date.now()): StoreV1 {
  const pending = store.pending.filter((x) => now - x.createdAt <= PENDING_MAX_AGE_MS);
  return pending.length === store.pending.length ? store : { ...store, pending };
}

export function removePending(store: StoreV1, owner: Owner, puzzleId: string): StoreV1 {
  const pending = store.pending.filter((x) => !(x.owner === owner && x.puzzleId === puzzleId));
  return pending.length === store.pending.length ? store : { ...store, pending };
}

export function bumpPending(store: StoreV1, owner: Owner, puzzleId: string): StoreV1 {
  return { ...store, pending: store.pending.map((x) => (x.owner === owner && x.puzzleId === puzzleId ? { ...x, tries: x.tries + 1 } : x)) };
}

export function markClaimed(store: StoreV1, puzzleId: string, by: string): StoreV1 {
  return store.claims[puzzleId] === by ? store : { ...store, claims: { ...store.claims, [puzzleId]: by } };
}

/**
 * After sign-out: the account's finished results leave this device, except the ones still
 * queued for submission (kept so they can be sent when that account signs in again).
 */
export function forgetAccount(store: StoreV1, owner: Owner, { keepPending }: { keepPending: boolean }): StoreV1 {
  if (owner === GUEST) return store;
  const keep = keepPending ? pendingIds(store, owner) : new Set<string>();
  const mine = resultsFor(store, owner);
  const left = Object.fromEntries(Object.entries(mine).filter(([id]) => keep.has(id)));
  const accountResults = { ...store.accountResults };
  if (Object.keys(left).length) accountResults[owner] = left;
  else delete accountResults[owner];
  const pending = keepPending ? store.pending : store.pending.filter((p) => p.owner !== owner);
  const claims = keepPending ? store.claims : Object.fromEntries(Object.entries(store.claims).filter(([, by]) => by !== owner));
  const inProgress = !keepPending && store.inProgress?.owner === owner ? null : store.inProgress;
  return { ...store, accountResults, pending, claims, inProgress };
}

/** Guest daily results not yet claimed by any account, newest first, from `minNumber` on. */
export function claimCandidates(store: StoreV1, minNumber: number): RunResult[] {
  return Object.values(store.results)
    .filter((r) => r.mode === 'daily' && r.puzzleNumber >= minNumber && !store.claims[r.puzzleId])
    .sort((a, b) => b.puzzleNumber - a.puzzleNumber);
}

// ------------------------------------------------------------------ store object

export interface LocalStore {
  read(): StoreV1;
  update(fn: (s: StoreV1) => StoreV1): StoreV1;
  getResult(puzzleId: string, owner?: Owner): RunResult | null;
  saveInProgress(run: InProgressRun): void;
  clearInProgress(puzzleId?: string): void;
  recordResult(result: RunResult, owner?: Owner): StoreV1;
  setReferralCode(code: string): void;
  clearReferralCode(): void;
  /**
   * Called after every write made through this store (same tab) and whenever another tab
   * changes it (storage event). Returns an unsubscribe.
   */
  subscribe(listener: () => void): () => void;
}

export function createLocalStore(storage: StorageLike): LocalStore {
  // Parsed copies, keyed by the raw strings they came from: reads stay cheap until storage
  // changes (including changes made by another tab).
  let mainCache: { raw: string | null; value: StoreV1 } | null = null;
  let runCache: { raw: string; value: InProgressRun | null } | null = null;

  const get = (key: string): string | null => {
    try {
      return storage.getItem(key);
    } catch {
      return null;
    }
  };
  const set = (key: string, value: string) => {
    try {
      storage.setItem(key, value);
    } catch {
      // Quota or blocked storage: the game keeps working, it just won't persist.
    }
  };

  const read = (): StoreV1 => {
    const mainRaw = get(STORE_KEY);
    if (!mainCache || mainCache.raw !== mainRaw) mainCache = { raw: mainRaw, value: parseStore(mainRaw) };
    const runRaw = get(RUN_KEY);
    if (runRaw === null) return mainCache.value; // phase-1 data keeps its run in the main key
    if (!runCache || runCache.raw !== runRaw) {
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(runRaw);
      } catch {
        parsed = null;
      }
      runCache = { raw: runRaw, value: parseInProgress(parsed) };
    }
    return { ...mainCache.value, inProgress: runCache.value };
  };

  const write = (before: StoreV1, after: StoreV1) => {
    const runMissing = get(RUN_KEY) === null;
    if (after.inProgress !== before.inProgress || runMissing) {
      set(RUN_KEY, JSON.stringify(after.inProgress));
    }
    const mainChanged = (Object.keys(after) as (keyof StoreV1)[]).some((k) => k !== 'inProgress' && after[k] !== before[k]);
    // Also rewrite once to move a phase-1 in-progress run out of the main key.
    if (mainChanged || runMissing || get(STORE_KEY) === null) {
      set(STORE_KEY, JSON.stringify({ ...after, inProgress: null }));
    }
  };

  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) {
      try {
        l();
      } catch {
        // a listener's failure must not break the write path
      }
    }
  };
  let watchingTabs = false;
  const onStorage = (e: StorageEvent) => {
    if (e.key === null || e.key === STORE_KEY || e.key === RUN_KEY) notify();
  };

  const update = (fn: (s: StoreV1) => StoreV1) => {
    const before = read();
    const after = fn(before);
    if (after !== before) {
      write(before, after);
      notify();
    }
    return after;
  };

  return {
    read,
    update,
    getResult: (id, owner = GUEST) => resultsFor(read(), owner)[id] ?? null,
    saveInProgress: (run) => void update((s) => ({ ...s, inProgress: run })),
    clearInProgress: (puzzleId) =>
      void update((s) => (s.inProgress && (!puzzleId || s.inProgress.puzzleId === puzzleId) ? { ...s, inProgress: null } : s)),
    recordResult: (result, owner = GUEST) => update((s) => recordResult(s, result, owner)),
    setReferralCode: (code) => void update((s) => (s.referralCode === code ? s : { ...s, referralCode: code })),
    clearReferralCode: () => void update((s) => (s.referralCode === null ? s : { ...s, referralCode: null })),
    subscribe: (listener) => {
      listeners.add(listener);
      if (!watchingTabs && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('storage', onStorage);
        watchingTabs = true;
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && watchingTabs) {
          window.removeEventListener('storage', onStorage);
          watchingTabs = false;
        }
      };
    },
  };
}
