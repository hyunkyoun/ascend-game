import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRunEngine, normalize, type Puzzle, type PuzzleMode, type RunEngine, type RunResult, type RunState } from '@ascend/engine';
import { useServices } from '../app/services.tsx';
import { GUEST, type Owner } from '../storage/localStore.ts';
import type { ProfileStats } from '../data/types.ts';
import { finishRun, inProgressFrom } from './runSession.ts';
import { createRunStore } from './runStore.ts';

/** submit-result accepts at most this many attempts per run (API.md). */
export const SERVER_ATTEMPT_CAP = 400;

export interface RunOptions {
  /** Whose run this is: the signed-in user id, or 'guest'. */
  owner?: Owner;
  /** get_answer_list().version, sent with the result. */
  listVersion?: number;
  /** Admin preview of a future puzzle: never saved, recorded or submitted. */
  preview?: boolean;
  /** Fresh profile stats from the server after a submit. */
  onStats?: (stats: ProfileStats) => void;
}

export interface RunController {
  engine: RunEngine;
  state: RunState;
  /** Set once the run has ended (or the puzzle was already played). */
  result: RunResult | null;
  /** True when the puzzle was finished on an earlier visit (or in another tab). */
  wasLocked: boolean;
  /** True when this screen picked up a run already in progress. */
  resumed: boolean;
  /** The run hit the server's attempt cap: input is closed. */
  attemptLimitReached: boolean;
  /** Bumped when the server has confirmed this result (friends' scores can be fetched then). */
  syncSeq: number;
  start(): void;
  submit(input: string): void;
  /** Time left right now, for rAF-driven displays. */
  timeLeftMs(): number;
}

/**
 * One run of one puzzle: engine state, persistence after every submit, reload-resume,
 * one-run-per-day locking (across tabs and same-tab writes), result recording, server sync and
 * the rejection log. Mount it under a component keyed by puzzle.id + owner.
 */
export function useRun(puzzle: Puzzle, mode: PuzzleMode, opts: RunOptions = {}): RunController {
  const { data, store, sync, now } = useServices();
  const owner = opts.owner ?? GUEST;
  const preview = opts.preview === true;
  const onStatsRef = useRef(opts.onStats);
  onStatsRef.current = opts.onStats;
  const engine = useMemo(() => createRunEngine(puzzle), [puzzle]);
  const runs = useMemo(() => createRunStore({ store, owner, preview, queue: sync.queue }), [store, owner, preview, sync]);

  // Restore once on mount (lazy state init runs before first paint, no flash of pre-run UI).
  const [boot] = useState(() => runs.boot(puzzle, mode, now()));
  const initial = boot.initial;

  const stateRef = useRef<RunState>(initial.kind === 'resumed' ? initial.state : engine.initialState());
  const [state, setState] = useState<RunState>(stateRef.current);
  const [result, setResult] = useState<RunResult | null>(
    initial.kind === 'locked' || initial.kind === 'finished' ? initial.result : null,
  );
  const [wasLocked, setWasLocked] = useState(initial.kind === 'locked');
  const [resumed, setResumed] = useState(initial.kind === 'resumed');
  const [syncSeq, setSyncSeq] = useState(0);
  const finalizedRef = useRef(result !== null);
  const loggedRef = useRef(new Set<string>());

  /** The list version the run was started with (saved with it), else the one just loaded. */
  const listVersionRef = useRef<number | undefined>(
    (initial.kind === 'resumed' ? runs.savedListVersion(puzzle.id) : undefined) ?? opts.listVersion,
  );

  // Local copy first, then the server; the server's copy replaces ours when it answers.
  const submitResult = useCallback(
    (r: RunResult) => {
      if (preview) return;
      const lv = listVersionRef.current;
      sync
        .submitFinished(r, owner, lv !== undefined ? { listVersion: lv } : {})
        .then((outcome) => {
          if (!outcome?.ok) return;
          if (outcome.result) setResult(outcome.result);
          setSyncSeq((n) => n + 1);
          if (outcome.profile) onStatsRef.current?.(outcome.profile);
        })
        .catch(() => {
          // queued for retry by the sync service; never surface this mid-game
        });
    },
    [sync, owner, preview],
  );

  // A run that finished while away still has to be recorded and submitted (once). A stale run
  // closed out on mount is sent only if it is this owner's; other owners' runs wait in the queue
  // until that account signs in again.
  useEffect(() => {
    if (boot.closed?.mine && owner !== GUEST) void sync.flushPending(owner);
    if (initial.kind !== 'finished') return;
    if (!runs.existing(initial.result.puzzleId)) {
      runs.record(initial.result, listVersionRef.current);
      submitResult(initial.result);
    }
  }, [boot, initial, runs, owner, submitResult, sync]);

  /** Shows a result stored elsewhere (another tab, an earlier visit, a claim) and stops this run. */
  const lockTo = useCallback((stored: RunResult) => {
    finalizedRef.current = true;
    setResult(stored);
    setWasLocked(true);
  }, []);

  const finalize = useCallback(
    (s: RunState) => {
      if (finalizedRef.current) return;
      finalizedRef.current = true;
      // Another tab may have finished this puzzle first: its stored result wins, never sent twice.
      const existing = runs.existing(puzzle.id);
      if (existing) {
        runs.clear(puzzle.id);
        setResult(existing);
        return;
      }
      const r = finishRun(puzzle, s, mode, now());
      runs.record(r, listVersionRef.current);
      setResult(r);
      submitResult(r);
    },
    [puzzle, mode, now, runs, submitResult],
  );

  const logRejection = useCallback(
    (prev: RunState, next: RunState) => {
      const ev = next.lastEvent;
      if (ev?.kind !== 'rejected' || preview) return;
      // One log per (input, reason) per run; the server also caps it with a counter.
      const normalized = normalize(ev.typed);
      const key = `${normalized}|${ev.reject}`;
      if (loggedRef.current.has(key)) return;
      loggedRef.current.add(key);
      const last = prev.chain[prev.chain.length - 1];
      try {
        data.rejections.log({ puzzleId: puzzle.id, input: ev.typed, normalized, reason: ev.reject, prevForm: last?.form ?? null });
      } catch {
        // fire-and-forget
      }
    },
    [data, puzzle.id, preview],
  );

  const dispatch = useCallback(
    (action: Parameters<RunEngine['reduce']>[1]) => {
      const prev = stateRef.current;
      const next = engine.reduce(prev, action);
      if (next === prev) return;
      stateRef.current = next;
      setState(next);
      if (next.attempts !== prev.attempts || (prev.status === 'ready' && next.status === 'running')) {
        const saved = inProgressFrom(puzzle, mode, next, owner, listVersionRef.current);
        if (saved && next.status === 'running') runs.save(saved);
      }
      if (next.eventSeq !== prev.eventSeq) logRejection(prev, next);
      if (next.status === 'ended' && prev.status !== 'ended') finalize(next);
    },
    [engine, puzzle, mode, runs, owner, logRejection, finalize],
  );

  const start = useCallback(() => {
    if (finalizedRef.current) return;
    const t = now();
    // The single run slot may hold another account's run (signed in/out in between): close it
    // out under its owner first, so it is never resumed or submitted as this player's.
    const closed = runs.closeOtherOwnersRun(t);
    if (closed?.mine && owner !== GUEST) void sync.flushPending(owner);
    // Re-read: another tab may have finished or started this puzzle since this screen loaded.
    const restored = runs.restore(puzzle, mode, t);
    if (restored.kind === 'locked') return lockTo(restored.result);
    if (restored.kind === 'finished') {
      runs.record(restored.result, runs.savedListVersion(puzzle.id) ?? listVersionRef.current);
      lockTo(runs.existing(puzzle.id) ?? restored.result);
      submitResult(restored.result);
      return;
    }
    if (restored.kind === 'resumed') {
      listVersionRef.current = runs.savedListVersion(puzzle.id) ?? listVersionRef.current;
      stateRef.current = restored.state;
      setState(restored.state);
      setResumed(true);
      return;
    }
    dispatch({ type: 'start', now: t });
  }, [dispatch, now, puzzle, mode, runs, owner, sync, lockTo, submitResult]);

  const submit = useCallback(
    (input: string) => {
      if (stateRef.current.attempts.length >= SERVER_ATTEMPT_CAP) return;
      dispatch({ type: 'submit', input, now: now() });
    },
    [dispatch, now],
  );

  const timeLeftMs = useCallback(() => engine.timeLeftMs(stateRef.current, now()), [engine, now]);

  // Any store change (this tab, e.g. a guest claim landing after sign-in, or another tab): a
  // result stored for this puzzle locks this screen too, unless a run is going here, in which
  // case finalize() shows the stored result when it ends.
  useEffect(() => {
    if (preview) return;
    let alive = true;
    const off = store.subscribe(() =>
      // Deferred: writes can happen while another component renders (e.g. a mount-time close-out).
      queueMicrotask(() => {
        if (!alive || finalizedRef.current || stateRef.current.status === 'running') return;
        const stored = runs.existing(puzzle.id);
        if (stored) lockTo(stored);
      }),
    );
    return () => {
      alive = false;
      off();
    };
  }, [store, runs, puzzle.id, preview, lockTo]);

  // rAF clock: ends the run the moment time runs out. (Displays read timeLeftMs themselves.)
  useEffect(() => {
    if (state.status !== 'running') return;
    let raf = 0;
    const loop = () => {
      const s = stateRef.current;
      if (s.status !== 'running') return;
      if (engine.timeLeftMs(s, now()) <= 0) dispatch({ type: 'tick', now: now() });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    // rAF stops in background tabs; catch up as soon as the tab is visible again.
    const onVisible = () => {
      if (document.visibilityState === 'visible') dispatch({ type: 'tick', now: now() });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [state.status, engine, dispatch, now]);

  return {
    engine,
    state,
    result,
    wasLocked,
    resumed,
    attemptLimitReached: state.attempts.length >= SERVER_ATTEMPT_CAP,
    syncSeq,
    start,
    submit,
    timeLeftMs,
  };
}
