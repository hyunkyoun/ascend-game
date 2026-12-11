/**
 * Pure helpers for one-run-per-day, reload-resume and closing out runs.
 * No React, no DOM: the hook in useRun.ts wires these to the store and the clock.
 */
import {
  ATTEMPT_LIMITS,
  InvalidAttemptsError,
  resumeRun,
  toRunResult,
  validateAttempts,
  type Attempt,
  type Puzzle,
  type PuzzleMode,
  type RunResult,
  type RunState,
} from '@ascend/engine';
import { GUEST, resultsFor, type InProgressRun, type Owner, type StoreV1 } from '../storage/localStore.ts';

/** How far in the future a saved start time may be before it counts as corrupt. */
export const FUTURE_SLACK_MS = 5_000;

export type RestoredRun =
  /** Already finished: show results, no replay. */
  | { kind: 'locked'; result: RunResult }
  /** Nothing saved for this puzzle. */
  | { kind: 'fresh' }
  /** Time remains: continue on the real clock. */
  | { kind: 'resumed'; state: RunState }
  /** The deadline passed while away (or the save was unusable): record this result. */
  | { kind: 'finished'; result: RunResult };

/**
 * The longest prefix of `attempts` that the engine's validateAttempts would accept.
 * Used when a saved run was tampered with or corrupted.
 */
export function recoverableAttempts(attempts: unknown): Attempt[] {
  if (!Array.isArray(attempts)) return [];
  const list = attempts.slice(0, ATTEMPT_LIMITS.maxAttempts);
  // Prefix validity is monotone (a valid prefix's prefixes are valid), so binary-search the
  // longest one, letting the engine own the rules.
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (validateAttempts(list.slice(0, mid)).ok) lo = mid;
    else hi = mid - 1;
  }
  const checked = validateAttempts(list.slice(0, lo));
  return checked.ok ? checked.attempts : [];
}

/** Closes out a saved run from its snapshot (no replay). Used for unreplayable or stale saves. */
export function resultFromSnapshot(run: InProgressRun, nowEpochMs: number): RunResult {
  const snap = run.snapshot;
  const chain = snap?.chain ?? [];
  const endedAt = snap && snap.deadlineEpochMs > 0 ? Math.min(nowEpochMs, snap.deadlineEpochMs) : nowEpochMs;
  return {
    puzzleId: run.puzzleId,
    puzzleNumber: run.puzzleNumber,
    mode: run.mode,
    score: snap?.score ?? 0,
    altitude: chain.length,
    bestComboStreak: snap?.bestComboStreak ?? 0,
    chain,
    attempts: recoverableAttempts(run.attempts),
    startedAt: new Date(run.startedAtEpochMs).toISOString(),
    endedAt: new Date(Math.max(endedAt, run.startedAtEpochMs)).toISOString(),
  };
}

/** When a run ended: the deadline if it ran out, else now (never before start). */
export function endedAtFor(state: RunState, nowEpochMs: number): number {
  const deadline = state.deadline ?? nowEpochMs;
  return Math.max(state.startedAt ?? nowEpochMs, Math.min(nowEpochMs, deadline));
}

export function finishRun(puzzle: Puzzle, state: RunState, mode: PuzzleMode, nowEpochMs: number): RunResult {
  return toRunResult(puzzle, state, mode, endedAtFor(state, nowEpochMs));
}

/**
 * Decides what to show when a puzzle screen opens, given the saved guest state.
 * - a stored daily result locks the puzzle;
 * - a saved in-progress run for this puzzle resumes, or finishes if its time ran out;
 * - attempts the engine refuses (tampering, corruption) end the run with the valid prefix;
 *   if even that can't be replayed the run is closed out from its last snapshot.
 */
export function restoreRun(puzzle: Puzzle, mode: PuzzleMode, store: StoreV1, nowEpochMs: number, owner: Owner = GUEST): RestoredRun {
  const done = resultsFor(store, owner)[puzzle.id];
  if (done) return { kind: 'locked', result: done };
  const saved = store.inProgress;
  if (!saved || saved.puzzleId !== puzzle.id || (saved.owner ?? GUEST) !== owner) return { kind: 'fresh' };
  const runMode = saved.mode ?? mode;
  // A start time in the future can only be corruption (or a clock set back a lot): it would
  // give an endless run. Close it out from the snapshot instead.
  if (saved.startedAtEpochMs > nowEpochMs + FUTURE_SLACK_MS) {
    return { kind: 'finished', result: resultFromSnapshot({ ...saved, mode: runMode, startedAtEpochMs: nowEpochMs }, nowEpochMs) };
  }

  const attempt = (attempts: Attempt[], at: number): RunState | null => {
    try {
      return resumeRun(puzzle, attempts, saved.startedAtEpochMs, at);
    } catch (err) {
      if (err instanceof InvalidAttemptsError) return null;
      throw err;
    }
  };
  const state = attempt(saved.attempts, nowEpochMs);
  if (state) {
    if (state.status === 'running') return { kind: 'resumed', state };
    return { kind: 'finished', result: finishRun(puzzle, state, runMode, nowEpochMs) };
  }
  // The save was tampered with or corrupted: end the run with what can be recovered
  // (the valid prefix, replayed to its own deadline) rather than letting it continue.
  const recovered = attempt(recoverableAttempts(saved.attempts), saved.startedAtEpochMs + ATTEMPT_LIMITS.maxAtMs + 1);
  if (recovered) return { kind: 'finished', result: finishRun(puzzle, recovered, runMode, nowEpochMs) };
  return { kind: 'finished', result: resultFromSnapshot({ ...saved, mode: runMode }, nowEpochMs) };
}

/**
 * A saved run for a different puzzle (e.g. yesterday's, left open at midnight). Once its time
 * is certainly up it is closed out from its snapshot so it still counts; returns null while it
 * might still be running in another tab.
 */
export function staleRunResult(store: StoreV1, currentPuzzleId: string, nowEpochMs: number): RunResult | null {
  const saved = store.inProgress;
  if (!saved || saved.puzzleId === currentPuzzleId) return null;
  if (resultsFor(store, saved.owner ?? GUEST)[saved.puzzleId]) return null;
  const deadline = saved.snapshot?.deadlineEpochMs ?? saved.startedAtEpochMs + ATTEMPT_LIMITS.maxAtMs;
  const hardStop = saved.startedAtEpochMs + ATTEMPT_LIMITS.maxAtMs;
  if (nowEpochMs < Math.min(deadline, hardStop)) return null;
  return resultFromSnapshot(saved, nowEpochMs);
}

/** What to persist after every submit. */
export function inProgressFrom(
  puzzle: Puzzle,
  mode: PuzzleMode,
  state: RunState,
  owner: Owner = GUEST,
  listVersion?: number,
): InProgressRun | null {
  if (state.startedAt === null) return null;
  return {
    owner,
    ...(listVersion !== undefined ? { listVersion } : {}),
    puzzleId: puzzle.id,
    puzzleNumber: puzzle.number,
    mode,
    startedAtEpochMs: state.startedAt,
    attempts: state.attempts,
    snapshot: {
      score: state.score,
      bestComboStreak: state.bestComboStreak,
      chain: state.chain,
      deadlineEpochMs: state.deadline ?? state.startedAt,
    },
  };
}
