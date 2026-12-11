/**
 * Where one screen's run is persisted, for one owner. Plain functions over the LocalStore so the
 * rules are unit-testable without a DOM:
 * - admin previews are never saved, recorded or locked (a preview must not lock the real daily);
 * - runs of another owner found on this device are closed out under THAT owner and queued for
 *   it, never submitted under the account signed in now;
 * - guest results remember their answer-list version (sent when the result is claimed).
 */
import type { Puzzle, PuzzleMode, RunResult } from '@ascend/engine';
import {
  GUEST,
  resultsFor,
  setGuestListVersion,
  type InProgressRun,
  type LocalStore,
  type Owner,
} from '../storage/localStore.ts';
import { resultFromSnapshot, restoreRun, staleRunResult, type RestoredRun } from './runSession.ts';

export interface RunStoreDeps {
  store: LocalStore;
  owner: Owner;
  preview: boolean;
  /** Queue a finished account run for later submission (SyncService.queue). */
  queue(owner: Owner, puzzleId: string, listVersion?: number): void;
}

export interface ClosedRun {
  owner: Owner;
  result: RunResult;
  /** True when it belongs to the current owner, so it may be submitted right away. */
  mine: boolean;
}

export interface RunStore {
  /** On mount: closes a stale run of an earlier puzzle, then restores this puzzle's run. */
  boot(puzzle: Puzzle, mode: PuzzleMode, now: number): { initial: RestoredRun; closed: ClosedRun | null };
  /** Re-read before starting: another tab may have finished or started this puzzle. */
  restore(puzzle: Puzzle, mode: PuzzleMode, now: number): RestoredRun;
  /** A run of another owner still in the run slot is closed out under its owner. */
  closeOtherOwnersRun(now: number): ClosedRun | null;
  existing(puzzleId: string): RunResult | null;
  /** listVersion saved with this owner's in-progress run of `puzzleId`, if any. */
  savedListVersion(puzzleId: string): number | undefined;
  save(run: InProgressRun): void;
  clear(puzzleId: string): void;
  /** Records a finished run; returns false for previews (nothing stored). */
  record(result: RunResult, listVersion?: number): boolean;
}

export function createRunStore({ store, owner, preview, queue }: RunStoreDeps): RunStore {
  const closeOut = (saved: InProgressRun, result: RunResult): ClosedRun => {
    const runOwner = saved.owner ?? GUEST;
    store.recordResult(result, runOwner);
    if (runOwner === GUEST) store.update((s) => setGuestListVersion(s, result.puzzleId, saved.listVersion));
    else queue(runOwner, result.puzzleId, saved.listVersion);
    return { owner: runOwner, result, mine: runOwner === owner };
  };

  const self: RunStore = {
    boot(puzzle, mode, now) {
      if (preview) return { initial: { kind: 'fresh' }, closed: null };
      const snapshot = store.read();
      const stale = staleRunResult(snapshot, puzzle.id, now);
      const closed = stale && snapshot.inProgress ? closeOut(snapshot.inProgress, stale) : null;
      return { initial: self.restore(puzzle, mode, now), closed };
    },
    restore(puzzle, mode, now) {
      if (preview) return { kind: 'fresh' };
      return restoreRun(puzzle, mode, store.read(), now, owner);
    },
    closeOtherOwnersRun(now) {
      if (preview) return null;
      const saved = store.read().inProgress;
      if (!saved || (saved.owner ?? GUEST) === owner) return null;
      if (resultsFor(store.read(), saved.owner ?? GUEST)[saved.puzzleId]) {
        store.update((s) => (s.inProgress === saved ? { ...s, inProgress: null } : s));
        return null;
      }
      return closeOut(saved, resultFromSnapshot(saved, now));
    },
    existing(puzzleId) {
      return preview ? null : store.getResult(puzzleId, owner);
    },
    savedListVersion(puzzleId) {
      if (preview) return undefined;
      const ip = store.read().inProgress;
      return ip && ip.puzzleId === puzzleId && (ip.owner ?? GUEST) === owner ? ip.listVersion : undefined;
    },
    save(run) {
      if (!preview) store.saveInProgress(run);
    },
    clear(puzzleId) {
      if (!preview) store.clearInProgress(puzzleId);
    },
    record(result, listVersion) {
      if (preview) return false;
      store.recordResult(result, owner);
      if (owner === GUEST) store.update((s) => setGuestListVersion(s, result.puzzleId, listVersion));
      return true;
    },
  };
  return self;
}
