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
import { compareItems, hasRequiredFields } from '../axes/fields.ts';
import { TIMER } from '../scoring/config.ts';
import { scoreAnswer } from '../scoring/scoring.ts';
import { buildMatchIndex } from '../validate/matcher.ts';
import { validateAnswer } from '../validate/validator.ts';
import { ATTEMPT_LIMITS, InvalidAttemptsError, sanitizeInput, validateAttempts } from './attempts.ts';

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
   * - Time is compared as ms since start against the time budget
   *   (20s + 5s per correct - 1s per wrong), so a replay from t=0 makes exactly the same
   *   decisions as the live run, even with fractional epoch timestamps.
   * - Recorded attempts always pass validateAttempts: atMs never goes below 0 or below the
   *   previous attempt (a clock that jumps back counts as "no time passed"), unpaired
   *   surrogates become U+FFFD, input longer than ATTEMPT_LIMITS.maxInputLength is cut to that
   *   length without splitting a surrogate pair, submits beyond maxAttempts are ignored, and the
   *   run ends once atMs passes maxAtMs.
   * - Any action whose `now` is not a finite number is ignored.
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

const ENDED: RunEvent = { kind: 'ended' };

function ended(state: RunState): RunState {
  return { ...state, status: 'ended', eventSeq: state.eventSeq + 1, lastEvent: ENDED };
}

/** ms after start at which the run ends: 20s + 5s per correct answer - 1s per wrong one. */
function budgetMs(chainLength: number, wrongCount: number): number {
  return TIMER.startMs + TIMER.perCorrectMs * chainLength - TIMER.wrongPenaltyMs * wrongCount;
}

/** True when a running run is out of time at `atMs` (ms since start). */
function outOfTime(atMs: number, chainLength: number, wrongCount: number): boolean {
  return atMs >= budgetMs(chainLength, wrongCount) || atMs > ATTEMPT_LIMITS.maxAtMs;
}

/** What a running run needs to decide a submit. Read-only. */
interface RunView {
  readonly startedAt: number;
  readonly chain: readonly ChainEntry[];
  readonly attempts: readonly Attempt[];
  readonly wrongCount: number;
  readonly comboStreak: number;
  /** The form used for an item already in the chain, else undefined. */
  usedForm(id: ItemId): string | undefined;
}

/** The outcome of one submit, applied immutably by the live reducer and in place by replay. */
type Decision =
  | { kind: 'ignore' }
  | { kind: 'end' }
  | { kind: 'reject'; attempt: Attempt; event: RunEvent; ends: boolean }
  | { kind: 'accept'; attempt: Attempt; entry: ChainEntry; comboStreak: number };

interface RunContext {
  axis: Axis;
  decide(view: RunView, input: string, now: number): Decision;
}

/**
 * The per-puzzle core shared by the live reducer and replay. Only items that have every field
 * in axis.requiredFields, with the right type (see axes/fields.ts), are part of the puzzle's
 * answer list; the rest are rejected as 'unknown', so e.g. a film without a year can never
 * start a "Newer" chain it couldn't continue.
 */
function buildRunContext(puzzle: Puzzle): RunContext {
  const axis = getAxis(puzzle.axisId);
  const items = puzzle.category.items.filter((item) => hasRequiredFields(item, axis.requiredFields));
  const index = buildMatchIndex(items);
  const byId = new Map<ItemId, Item>();
  for (const item of [...items].sort(compareItems)) if (!byId.has(item.id)) byId.set(item.id, item);

  function decide(view: RunView, rawInput: string, now: number): Decision {
    if (typeof now !== 'number' || !Number.isFinite(now)) return { kind: 'ignore' };
    const lastAttempt = view.attempts[view.attempts.length - 1];
    const atMs = Math.max(0, now - view.startedAt, lastAttempt ? lastAttempt.atMs : 0);
    if (outOfTime(atMs, view.chain.length, view.wrongCount)) return { kind: 'end' };
    if (typeof rawInput !== 'string' || rawInput.trim() === '') return { kind: 'ignore' };
    if (view.attempts.length >= ATTEMPT_LIMITS.maxAttempts) return { kind: 'ignore' };
    // Identity for attempts that passed validateAttempts, so replay sees the same input.
    const input = sanitizeInput(rawInput, ATTEMPT_LIMITS.maxInputLength);
    const attempt: Attempt = { input, atMs };

    const last = view.chain[view.chain.length - 1];
    const lastItem = last ? byId.get(last.itemId) : undefined;
    const prev: Answer | null = last && lastItem ? { item: lastItem, form: last.form, typed: last.typed } : null;
    // A lookup view avoids building a Map from the whole chain.
    const used = { get: (id: ItemId) => view.usedForm(id) };
    const result = validateAnswer({ category: puzzle.category, index, axis, prev, used }, input);

    if (!result.ok) {
      const event: RunEvent = { kind: 'rejected', reject: result.reject, message: result.message, typed: input };
      return { kind: 'reject', attempt, event, ends: outOfTime(atMs, view.chain.length, view.wrongCount + 1) };
    }
    const comboStreak = result.tight ? view.comboStreak + 1 : 0;
    const points = scoreAnswer({
      answerNumber: view.chain.length + 1,
      tight: result.tight,
      comboStreak,
      msSincePrevious: atMs - (last ? last.atMs : 0),
    });
    const entry: ChainEntry = { itemId: result.answer.item.id, form: result.answer.form, typed: input, atMs, tight: result.tight, points };
    return { kind: 'accept', attempt, entry, comboStreak };
  }

  return { axis, decide };
}

/** Builds the reducer for one puzzle (see buildRunContext for which items take part). */
export function createRunEngine(puzzle: Puzzle): RunEngine {
  const { axis, decide } = buildRunContext(puzzle);

  function submit(state: RunState, input: string, now: number): RunState {
    const startedAt = state.startedAt!;
    const view: RunView = {
      startedAt,
      chain: state.chain,
      attempts: state.attempts,
      wrongCount: state.wrongCount,
      comboStreak: state.comboStreak,
      usedForm(id) {
        if (!state.usedItemIds.has(id)) return undefined;
        for (let k = state.chain.length - 1; k >= 0; k--) if (state.chain[k]!.itemId === id) return state.chain[k]!.form;
        return undefined;
      },
    };
    const d = decide(view, input, now);
    switch (d.kind) {
      case 'ignore':
        return state;
      case 'end':
        return ended(state);
      case 'reject': {
        const wrongCount = state.wrongCount + 1;
        const next: RunState = {
          ...state,
          deadline: startedAt + budgetMs(state.chain.length, wrongCount),
          attempts: [...state.attempts, d.attempt],
          wrongCount,
          eventSeq: state.eventSeq + 1,
          lastEvent: d.event,
        };
        return d.ends ? ended(next) : next;
      }
      case 'accept': {
        const usedItemIds = new Set(state.usedItemIds);
        usedItemIds.add(d.entry.itemId);
        return {
          ...state,
          deadline: startedAt + budgetMs(state.chain.length + 1, state.wrongCount),
          chain: [...state.chain, d.entry],
          attempts: [...state.attempts, d.attempt],
          usedItemIds,
          score: state.score + d.entry.points.total,
          comboStreak: d.comboStreak,
          bestComboStreak: Math.max(state.bestComboStreak, d.comboStreak),
          eventSeq: state.eventSeq + 1,
          lastEvent: { kind: 'accepted', entry: d.entry, comboStreak: d.comboStreak },
        };
      }
    }
  }

  return {
    puzzle,
    axis,
    initialState: freshState,
    reduce(state, action) {
      if (typeof action.now !== 'number' || !Number.isFinite(action.now)) return state;
      switch (action.type) {
        case 'start':
          if (state.status !== 'ready') return state;
          return { ...state, status: 'running', startedAt: action.now, deadline: action.now + TIMER.startMs };
        case 'submit':
          if (state.status !== 'running') return state;
          return submit(state, action.input, action.now);
        case 'tick':
          if (state.status !== 'running') return state;
          if (!outOfTime(action.now - state.startedAt!, state.chain.length, state.wrongCount)) return state;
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
 * Throws InvalidAttemptsError unless validateAttempts accepts `attempts` (default limits);
 * the live reducer never records attempts that fail it. Runs in linear time: it makes the
 * same decisions as the live reducer but updates one state in place.
 *
 * All times in the returned state are relative to run start (startedAt = 0). With `nowMs`
 * (ms since run start) the final tick happens at nowMs instead, so a run with time left stays
 * 'running'. To continue on the real clock use resumeRun.
 */
export function replayRun(puzzle: Puzzle, attempts: Attempt[], nowMs?: number): RunState {
  const checked = validateAttempts(attempts);
  if (!checked.ok) throw new InvalidAttemptsError(checked.reason);
  const { decide } = buildRunContext(puzzle);

  const chain: ChainEntry[] = [];
  const recorded: Attempt[] = [];
  const usedForms = new Map<ItemId, string>();
  const usedItemIds = new Set<ItemId>();
  let status: RunState['status'] = 'running';
  let score = 0;
  let bestComboStreak = 0;
  let eventSeq = 0;
  let lastEvent: RunEvent | null = null;
  const view = {
    startedAt: 0,
    chain,
    attempts: recorded,
    wrongCount: 0,
    comboStreak: 0,
    usedForm: (id: ItemId) => usedForms.get(id),
  };

  for (const a of checked.attempts) {
    const d = decide(view, a.input, a.atMs);
    if (d.kind === 'ignore') continue;
    if (d.kind === 'end') {
      status = 'ended';
      eventSeq++;
      lastEvent = ENDED;
      break;
    }
    recorded.push(d.attempt);
    eventSeq++;
    if (d.kind === 'reject') {
      view.wrongCount++;
      lastEvent = d.event;
      if (d.ends) {
        status = 'ended';
        eventSeq++;
        lastEvent = ENDED;
        break;
      }
    } else {
      chain.push(d.entry);
      usedForms.set(d.entry.itemId, d.entry.form);
      usedItemIds.add(d.entry.itemId);
      score += d.entry.points.total;
      view.comboStreak = d.comboStreak;
      bestComboStreak = Math.max(bestComboStreak, d.comboStreak);
      lastEvent = { kind: 'accepted', entry: d.entry, comboStreak: d.comboStreak };
    }
  }

  const budget = budgetMs(chain.length, view.wrongCount);
  if (status === 'running' && outOfTime(nowMs ?? budget, chain.length, view.wrongCount)) {
    status = 'ended';
    eventSeq++;
    lastEvent = ENDED;
  }
  return {
    status,
    startedAt: 0,
    deadline: budget,
    chain,
    attempts: recorded,
    usedItemIds,
    score,
    comboStreak: view.comboStreak,
    bestComboStreak,
    wrongCount: view.wrongCount,
    eventSeq,
    lastEvent,
  };
}

/**
 * Reload-resume: replays `attempts` and returns the state on the real clock, with startedAt and
 * deadline in epoch ms (chain/attempt atMs stay relative to run start, as always). The result
 * is 'running' if time remains at `nowEpochMs`, otherwise 'ended'. Feed it straight back into
 * the live reducer. Throws InvalidAttemptsError like replayRun.
 */
export function resumeRun(puzzle: Puzzle, attempts: Attempt[], startedAtEpochMs: number, nowEpochMs: number): RunState {
  const state = replayRun(puzzle, attempts, nowEpochMs - startedAtEpochMs);
  return {
    ...state,
    startedAt: startedAtEpochMs,
    deadline: state.deadline === null ? null : state.deadline + startedAtEpochMs,
  };
}

/**
 * Builds the result to save/submit from an ended (or ending) run. `endedAt` is epoch ms.
 * Live and resumeRun states carry the real start time; for a replayRun state (startedAt = 0,
 * relative) pass the real start as `startedAtEpochMs`, which always wins when given.
 */
export function toRunResult(
  puzzle: Puzzle,
  state: RunState,
  mode: PuzzleMode,
  endedAt: number,
  startedAtEpochMs?: number,
): RunResult {
  return {
    puzzleId: puzzle.id,
    puzzleNumber: puzzle.number,
    mode,
    score: state.score,
    altitude: state.chain.length,
    bestComboStreak: state.bestComboStreak,
    chain: state.chain,
    attempts: state.attempts,
    startedAt: new Date(startedAtEpochMs ?? state.startedAt ?? endedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
  };
}
