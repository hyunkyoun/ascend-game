import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRunEngine, normalize, type Puzzle, type PuzzleMode, type RunEngine, type RunResult, type RunState } from '@ascend/engine';
import { useServices } from '../app/services.tsx';
import { addPending, GUEST, resultsFor, STORE_KEY, type Owner } from '../storage/localStore.ts';
import type { ProfileStats } from '../data/types.ts';
import { finishRun, inProgressFrom, restoreRun, staleRunResult, type RestoredRun } from './runSession.ts';

/** submit-result accepts at most this many attempts per run (API.md). */
export const SERVER_ATTEMPT_CAP = 400;

export interface RunOptions {
  /** Whose run this is: the signed-in user id, or 'guest'. */
  owner?: Owner;
  /** get_answer_list().version, sent with the result. */
  listVersion?: number;
  /** Admin preview of a future puzzle: never saved to the server. */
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
 * one-run-per-day locking (across tabs too), result recording, server sync and the rejection log.
 * Mount it under a component keyed by puzzle.id + owner.
 */
export function useRun(puzzle: Puzzle, mode: PuzzleMode, opts: RunOptions = {}): RunController {
  const { data, store, sync, now } = useServices();
  const owner = opts.owner ?? GUEST;
  const { preview } = opts;
  const onStatsRef = useRef(opts.onStats);
  onStatsRef.current = opts.onStats;
  const engine = useMemo(() => createRunEngine(puzzle), [puzzle]);

  /** Closes out a saved run of an earlier puzzle (left open at midnight) and queues it. */
  const closeStale = (t: number): string | null => {
    const snapshot = store.read();
    const stale = staleRunResult(snapshot, puzzle.id, t);
    if (!stale) return null;
    const staleOwner = snapshot.inProgress?.owner ?? GUEST;
    const lv = snapshot.inProgress?.listVersion;
    store.recordResult(stale, staleOwner);
    if (staleOwner !== GUEST) {
      store.update((s) => addPending(s, { owner: staleOwner, puzzleId: stale.puzzleId, ...(lv !== undefined ? { listVersion: lv } : {}) }));
    }
    return staleOwner;
  };

  // Restore once on mount (lazy state init runs before first paint, no flash of pre-run UI).
  const [boot] = useState(() => {
    const t = now();
    const staleOwner = closeStale(t);
    return { initial: restoreRun(puzzle, mode, store.read(), t, owner) as RestoredRun, staleOwner };
  });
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
    (initial.kind === 'resumed' ? store.read().inProgress?.listVersion : undefined) ?? opts.listVersion,
  );

  // Local copy first, then the server; the server's copy replaces ours when it answers.
  const submitResult = useCallback(
    (r: RunResult) => {
      const lv = listVersionRef.current;
      sync
        .submitFinished(r, owner, { ...(lv !== undefined ? { listVersion: lv } : {}), ...(preview ? { preview } : {}) })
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

  // A run that finished while away still has to be recorded and submitted (once); a stale run
  // of an earlier puzzle closed out on mount is queued for its owner.
  useEffect(() => {
    if (boot.staleOwner && boot.staleOwner !== GUEST) void sync.flushPending(boot.staleOwner);
    if (initial.kind !== 'finished') return;
    if (!store.getResult(initial.result.puzzleId, owner)) {
      store.recordResult(initial.result, owner);
      submitResult(initial.result);
    }
  }, [boot, initial, store, owner, submitResult, sync]);

  /** Shows a result stored elsewhere (another tab, an earlier visit) and stops this run. */
  const lockTo = useCallback((stored: RunResult) => {
    finalizedRef.current = true;
    setResult(stored);
    setWasLocked(true);
  }, []);

  const finalize = useCallback(
    (s: RunState) => {
      if (finalizedRef.current) return;
      finalizedRef.current = true;
      // Another tab may have finished this puzzle first: its stored result wins, unsent twice never.
      const existing = store.getResult(puzzle.id, owner);
      if (existing) {
        store.clearInProgress(puzzle.id);
        setResult(existing);
        return;
      }
      const r = finishRun(puzzle, s, mode, now());
      store.recordResult(r, owner);
      setResult(r);
      submitResult(r);
    },
    [puzzle, mode, now, store, owner, submitResult],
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
        if (saved && next.status === 'running') store.saveInProgress(saved);
      }
      if (next.eventSeq !== prev.eventSeq) logRejection(prev, next);
      if (next.status === 'ended' && prev.status !== 'ended') finalize(next);
    },
    [engine, puzzle, mode, store, owner, logRejection, finalize],
  );

  const start = useCallback(() => {
    if (finalizedRef.current) return;
    // Re-read: another tab may have finished or started this puzzle since this screen loaded.
    const t = now();
    const restored = restoreRun(puzzle, mode, store.read(), t, owner);
    if (restored.kind === 'locked' || restored.kind === 'finished') {
      if (restored.kind === 'finished') store.recordResult(restored.result, owner);
      lockTo(restored.kind === 'finished' ? (store.getResult(puzzle.id, owner) ?? restored.result) : restored.result);
      if (restored.kind === 'finished') submitResult(restored.result);
      return;
    }
    if (restored.kind === 'resumed') {
      listVersionRef.current = store.read().inProgress?.listVersion ?? listVersionRef.current;
      stateRef.current = restored.state;
      setState(restored.state);
      setResumed(true);
      return;
    }
    dispatch({ type: 'start', now: t });
  }, [dispatch, now, puzzle, mode, store, owner, lockTo, submitResult]);

  const submit = useCallback(
    (input: string) => {
      if (stateRef.current.attempts.length >= SERVER_ATTEMPT_CAP) return;
      dispatch({ type: 'submit', input, now: now() });
    },
    [dispatch, now],
  );

  const timeLeftMs = useCallback(() => engine.timeLeftMs(stateRef.current, now()), [engine, now]);

  // Other tabs: a result stored for this puzzle locks this screen too (unless a run is going
  // here, in which case finalize() will show the stored result when it ends).
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== null && e.key !== STORE_KEY) return;
      if (finalizedRef.current || stateRef.current.status === 'running') return;
      const stored = resultsFor(store.read(), owner)[puzzle.id];
      if (stored) lockTo(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [store, owner, puzzle.id, lockTo]);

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
