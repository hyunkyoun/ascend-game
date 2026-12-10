/**
 * Pure helpers for one-run-per-day, reload-resume and closing out runs.
 * No React, no DOM: the hook in useRun.ts wires these to the store and the clock.
 */
import {
  ATTEMPT_LIMITS,
  InvalidAttemptsError,
  resumeRun,
  toRunResult,
  type Attempt,
  type Puzzle,
  type PuzzleMode,
  type RunResult,
  type RunState,
} from '@ascend/engine';
import type { InProgressRun, StoreV1 } from '../storage/localStore.ts';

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
  const out: Attempt[] = [];
  let prev = 0;
  for (const a of attempts.slice(0, ATTEMPT_LIMITS.maxAttempts)) {
    if (typeof a !== 'object' || a === null) break;
    const { input, atMs } = a as { input?: unknown; atMs?: unknown };
    if (typeof input !== 'string' || input.length > ATTEMPT_LIMITS.maxInputLength) break;
    if (typeof atMs !== 'number' || !Number.isFinite(atMs) || atMs < prev || atMs > ATTEMPT_LIMITS.maxAtMs) break;
    prev = atMs;
    out.push({ input, atMs });
  }
  return out;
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
 * - attempts the engine refuses are trimmed to the valid prefix; if even that fails the run
 *   is closed out from its last snapshot.
 */
export function restoreRun(puzzle: Puzzle, mode: PuzzleMode, store: StoreV1, nowEpochMs: number): RestoredRun {
  const done = store.results[puzzle.id];
  if (done) return { kind: 'locked', result: done };
  const saved = store.inProgress;
  if (!saved || saved.puzzleId !== puzzle.id) return { kind: 'fresh' };
  const runMode = saved.mode ?? mode;

  const attempt = (attempts: Attempt[]): RunState | null => {
    try {
      return resumeRun(puzzle, attempts, saved.startedAtEpochMs, nowEpochMs);
    } catch (err) {
      if (err instanceof InvalidAttemptsError) return null;
      throw err;
    }
  };
  const state = attempt(saved.attempts) ?? attempt(recoverableAttempts(saved.attempts));
  if (!state) return { kind: 'finished', result: resultFromSnapshot({ ...saved, mode: runMode }, nowEpochMs) };
  if (state.status === 'running') return { kind: 'resumed', state };
  return { kind: 'finished', result: finishRun(puzzle, state, runMode, nowEpochMs) };
}

/**
 * A saved run for a different puzzle (e.g. yesterday's, left open at midnight). Once its time
 * is certainly up it is closed out from its snapshot so it still counts; returns null while it
 * might still be running in another tab.
 */
export function staleRunResult(store: StoreV1, currentPuzzleId: string, nowEpochMs: number): RunResult | null {
  const saved = store.inProgress;
  if (!saved || saved.puzzleId === currentPuzzleId) return null;
  if (store.results[saved.puzzleId]) return null;
  const deadline = saved.snapshot?.deadlineEpochMs ?? saved.startedAtEpochMs + ATTEMPT_LIMITS.maxAtMs;
  const hardStop = saved.startedAtEpochMs + ATTEMPT_LIMITS.maxAtMs;
  if (nowEpochMs < Math.min(deadline, hardStop)) return null;
  return resultFromSnapshot(saved, nowEpochMs);
}

/** What to persist after every submit. */
export function inProgressFrom(puzzle: Puzzle, mode: PuzzleMode, state: RunState): InProgressRun | null {
  if (state.startedAt === null) return null;
  return {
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
