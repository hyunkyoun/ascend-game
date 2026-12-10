import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRunEngine, normalize, type Puzzle, type PuzzleMode, type RunEngine, type RunResult, type RunState } from '@ascend/engine';
import { useServices } from '../app/services.tsx';
import { finishRun, inProgressFrom, restoreRun, staleRunResult } from './runSession.ts';

export interface RunController {
  engine: RunEngine;
  state: RunState;
  /** Set once the run has ended (or the puzzle was already played). */
  result: RunResult | null;
  /** True when the puzzle was finished on an earlier visit. */
  wasLocked: boolean;
  start(): void;
  submit(input: string): void;
  /** Time left right now, for rAF-driven displays. */
  timeLeftMs(): number;
}

/**
 * One run of one puzzle: engine state, persistence after every submit, reload-resume,
 * one-run-per-day locking, result recording and the rejection log.
 * Mount it under a component keyed by puzzle.id.
 */
export function useRun(puzzle: Puzzle, mode: PuzzleMode): RunController {
  const { data, store, now } = useServices();
  const engine = useMemo(() => createRunEngine(puzzle), [puzzle]);

  // Restore once on mount (lazy state init runs before first paint, no flash of pre-run UI).
  const [initial] = useState(() => {
    const t = now();
    const snapshot = store.read();
    const stale = staleRunResult(snapshot, puzzle.id, t);
    if (stale) store.recordResult(stale);
    return restoreRun(puzzle, mode, store.read(), t);
  });

  const stateRef = useRef<RunState>(initial.kind === 'resumed' ? initial.state : engine.initialState());
  const [state, setState] = useState<RunState>(stateRef.current);
  const [result, setResult] = useState<RunResult | null>(
    initial.kind === 'locked' || initial.kind === 'finished' ? initial.result : null,
  );
  const finalizedRef = useRef(result !== null);
  const loggedRef = useRef(new Set<string>());

  const submitResult = useCallback(
    (r: RunResult) => {
      data.results.submit(r).catch(() => {
        // Phase 2 will retry from the stored copy; never surface this mid-game.
      });
    },
    [data],
  );

  // A run that finished while away still has to be recorded and submitted (once).
  useEffect(() => {
    if (initial.kind !== 'finished') return;
    if (!store.getResult(initial.result.puzzleId)) {
      store.recordResult(initial.result);
      submitResult(initial.result);
    }
  }, [initial, store, submitResult]);

  const finalize = useCallback(
    (s: RunState) => {
      if (finalizedRef.current) return;
      finalizedRef.current = true;
      const r = finishRun(puzzle, s, mode, now());
      store.recordResult(r);
      setResult(r);
      submitResult(r);
    },
    [puzzle, mode, now, store, submitResult],
  );

  const logRejection = useCallback(
    (prev: RunState, next: RunState) => {
      const ev = next.lastEvent;
      if (ev?.kind !== 'rejected' || ev.reject === 'duplicate') return;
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
    [data, puzzle.id],
  );

  const dispatch = useCallback(
    (action: Parameters<RunEngine['reduce']>[1]) => {
      const prev = stateRef.current;
      const next = engine.reduce(prev, action);
      if (next === prev) return;
      stateRef.current = next;
      setState(next);
      if (next.attempts !== prev.attempts || (prev.status === 'ready' && next.status === 'running')) {
        const saved = inProgressFrom(puzzle, mode, next);
        if (saved && next.status === 'running') store.saveInProgress(saved);
      }
      if (next.eventSeq !== prev.eventSeq) logRejection(prev, next);
      if (next.status === 'ended' && prev.status !== 'ended') finalize(next);
    },
    [engine, puzzle, mode, store, logRejection, finalize],
  );

  const start = useCallback(() => {
    if (finalizedRef.current) return;
    dispatch({ type: 'start', now: now() });
  }, [dispatch, now]);

  const submit = useCallback((input: string) => dispatch({ type: 'submit', input, now: now() }), [dispatch, now]);

  const timeLeftMs = useCallback(() => engine.timeLeftMs(stateRef.current, now()), [engine, now]);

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

  return { engine, state, result, wasLocked: initial.kind === 'locked', start, submit, timeLeftMs };
}
