import type {
  Answer,
  Attempt,
  Axis,
  ChainEntry,
  Item,
  ItemId,
  Puzzle,
  PuzzleMode,
  RunAction,
  RunEvent,
  RunResult,
  RunState,
} from '../types.ts';
import '../axes/index.ts'; // registers the built-in axes
import { getAxis } from '../axes/registry.ts';
import { TIMER } from '../scoring/config.ts';
import { scoreAnswer } from '../scoring/scoring.ts';
import { buildMatchIndex } from '../validate/matcher.ts';
import { validateAnswer } from '../validate/validator.ts';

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
   *
   * Notes:
   * - `start` is not a RunEvent: it changes status but leaves eventSeq/lastEvent alone.
   * - A rejection that runs the clock out produces two events (rejected, then ended):
   *   eventSeq goes up by 2 and lastEvent is { kind: 'ended' }.
   * - Ignored actions return the same state object.
   */
  reduce(state: RunState, action: RunAction): RunState;
  /** max(0, deadline - now); 20s before start; 0 after end. */
  timeLeftMs(state: RunState, now: number): number;
}

function freshState(): RunState {
  return {
    status: 'ready',
    startedAt: null,
    deadline: null,
    chain: [],
    attempts: [],
    usedItemIds: new Set<ItemId>(),
    score: 0,
    comboStreak: 0,
    bestComboStreak: 0,
    wrongCount: 0,
    eventSeq: 0,
    lastEvent: null,
  };
}

function ended(state: RunState, extraEvents = 0): RunState {
  const lastEvent: RunEvent = { kind: 'ended' };
  return { ...state, status: 'ended', eventSeq: state.eventSeq + 1 + extraEvents, lastEvent };
}

/**
 * Builds the reducer for one puzzle. Only items that have every field in axis.requiredFields
 * (not null/undefined) are part of the puzzle's answer list; the rest are rejected as 'unknown',
 * so e.g. a film without a year can never start a "Newer" chain it couldn't continue.
 */
export function createRunEngine(puzzle: Puzzle): RunEngine {
  const axis = getAxis(puzzle.axisId);
  const items = puzzle.category.items.filter((item) =>
    axis.requiredFields.every((f) => item[f] !== undefined && item[f] !== null),
  );
  const index = buildMatchIndex(items);
  const byId = new Map<ItemId, Item>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);

  function submit(state: RunState, input: string, now: number): RunState {
    const startedAt = state.startedAt!;
    const deadline = state.deadline!;
    if (now >= deadline) return ended(state);
    if (input.trim() === '') return state;

    const attempts: Attempt[] = [...state.attempts, { input, atMs: now - startedAt }];
    const used = new Map<ItemId, string>();
    for (const e of state.chain) used.set(e.itemId, e.form);
    const last = state.chain[state.chain.length - 1];
    const lastItem = last ? byId.get(last.itemId) : undefined;
    const prev: Answer | null = last && lastItem ? { item: lastItem, form: last.form, typed: last.typed } : null;

    const result = validateAnswer({ category: puzzle.category, index, axis, prev, used }, input);

    if (!result.ok) {
      const lastEvent: RunEvent = { kind: 'rejected', reject: result.reject, message: result.message, typed: input };
      const next: RunState = {
        ...state,
        deadline: deadline - TIMER.wrongPenaltyMs,
        attempts,
        wrongCount: state.wrongCount + 1,
        eventSeq: state.eventSeq + 1,
        lastEvent,
      };
      return now >= next.deadline! ? ended(next) : next;
    }

    const comboStreak = result.tight ? state.comboStreak + 1 : 0;
    const previousAt = last ? last.atMs : 0;
    const atMs = now - startedAt;
    const points = scoreAnswer({
      answerNumber: state.chain.length + 1,
      tight: result.tight,
      comboStreak,
      msSincePrevious: atMs - previousAt,
    });
    const entry: ChainEntry = {
      itemId: result.answer.item.id,
      form: result.answer.form,
      typed: input,
      atMs,
      tight: result.tight,
      points,
    };
    const usedItemIds = new Set(state.usedItemIds);
    usedItemIds.add(entry.itemId);
    return {
      ...state,
      deadline: deadline + TIMER.perCorrectMs,
      chain: [...state.chain, entry],
      attempts,
      usedItemIds,
      score: state.score + points.total,
      comboStreak,
      bestComboStreak: Math.max(state.bestComboStreak, comboStreak),
      eventSeq: state.eventSeq + 1,
      lastEvent: { kind: 'accepted', entry, comboStreak },
    };
  }

  return {
    puzzle,
    axis,
    initialState: freshState,
    reduce(state, action) {
      switch (action.type) {
        case 'start':
          if (state.status !== 'ready') return state;
          return { ...state, status: 'running', startedAt: action.now, deadline: action.now + TIMER.startMs };
        case 'submit':
          if (state.status !== 'running') return state;
          return submit(state, action.input, action.now);
        case 'tick':
          if (state.status !== 'running' || action.now < state.deadline!) return state;
          return ended(state);
        default:
          return state;
      }
    },
    timeLeftMs(state, now) {
      if (state.status === 'ready') return TIMER.startMs;
      if (state.status === 'ended' || state.deadline === null) return 0;
      return Math.max(0, state.deadline - now);
    },
  };
}

/**
 * Deterministically replays attempts from t=0 (start at 0, submit each at atMs,
 * then tick at the final deadline). Used by the server to verify submitted runs
 * and by the client to resume after a reload.
 *
 * All times in the returned state are relative to run start (startedAt = 0).
 * With `nowMs` (ms since run start) the final tick happens at nowMs instead, so a run
 * with time left stays 'running'; to keep playing live, add the real start epoch to
 * startedAt and deadline. Attempts are processed in the order given; callers that
 * accept attempts from outside (the server) should check that atMs never decreases.
 */
export function replayRun(puzzle: Puzzle, attempts: Attempt[], nowMs?: number): RunState {
  const engine = createRunEngine(puzzle);
  let state = engine.reduce(engine.initialState(), { type: 'start', now: 0 });
  for (const a of attempts) {
    if (state.status !== 'running') break;
    state = engine.reduce(state, { type: 'submit', input: a.input, now: a.atMs });
  }
  const tickAt = nowMs ?? state.deadline ?? 0;
  return engine.reduce(state, { type: 'tick', now: tickAt });
}

/**
 * Reload-resume: replays `attempts` and returns the state on the real clock, with startedAt and
 * deadline in epoch ms (chain/attempt atMs stay relative to run start, as always). The result
 * is 'running' if time remains at `nowEpochMs`, otherwise 'ended'. Feed it straight back into
 * the live reducer.
 */
export function resumeRun(puzzle: Puzzle, attempts: Attempt[], startedAtEpochMs: number, nowEpochMs: number): RunState {
  const state = replayRun(puzzle, attempts, nowEpochMs - startedAtEpochMs);
  return {
    ...state,
    startedAt: startedAtEpochMs,
    deadline: state.deadline === null ? null : state.deadline + startedAtEpochMs,
  };
}

/** Builds the result to save/submit from an ended (or ending) run. */
export function toRunResult(puzzle: Puzzle, state: RunState, mode: PuzzleMode, endedAt: number): RunResult {
  return {
    puzzleId: puzzle.id,
    puzzleNumber: puzzle.number,
    mode,
    score: state.score,
    altitude: state.chain.length,
    bestComboStreak: state.bestComboStreak,
    chain: state.chain,
    attempts: state.attempts,
    startedAt: new Date(state.startedAt ?? endedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
  };
}
