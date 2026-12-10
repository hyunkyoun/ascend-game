import type { Attempt, Axis, Puzzle, PuzzleMode, RunAction, RunResult, RunState } from '../types.ts';
import { notImplemented } from '../notImplemented.ts';

export interface RunEngine {
  readonly puzzle: Puzzle;
  readonly axis: Axis;
  initialState(): RunState;
  /**
   * Pure reducer. Semantics:
   * - start:  ready -> running; startedAt = now; deadline = now + 20s. Ignored otherwise.
   * - submit: ignored unless running. If now >= deadline the run ends and the input is discarded.
   *           Empty/whitespace input is a no-op (not recorded, no penalty).
   *           Otherwise the attempt is recorded (atMs = now - startedAt) and validated:
   *             accepted -> deadline += 5s, points scored, comboStreak updated (non-tight resets to 0)
   *             rejected -> deadline -= 1s, wrongCount++, comboStreak unchanged
   *           If now >= deadline after a rejection, the run ends.
   * - tick:   if running and now >= deadline, the run ends.
   * Every event increments eventSeq and sets lastEvent.
   */
  reduce(state: RunState, action: RunAction): RunState;
  /** max(0, deadline - now); 20s before start; 0 after end. */
  timeLeftMs(state: RunState, now: number): number;
}

export function createRunEngine(puzzle: Puzzle): RunEngine {
  return notImplemented('createRunEngine');
}

/**
 * Deterministically replays attempts from t=0 (start at 0, submit each at atMs,
 * then tick at the final deadline). Used by the server to verify submitted runs
 * and by the client to resume after a reload.
 */
export function replayRun(puzzle: Puzzle, attempts: Attempt[], nowMs?: number): RunState {
  return notImplemented('replayRun');
}

/** Builds the result to save/submit from an ended (or ending) run. */
export function toRunResult(puzzle: Puzzle, state: RunState, mode: PuzzleMode, endedAt: number): RunResult {
  return notImplemented('toRunResult');
}
