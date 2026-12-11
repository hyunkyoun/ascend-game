/**
 * Moves finished runs from local storage to the server (API.md "Today", "Guest -> account"):
 * - signed-in runs go to submit-result for the account that played them, and only while that
 *   account is the one signed in (ResultsRepo.submit checks the session); anything that may
 *   succeed later stays queued in `pending`;
 * - the server's copy replaces the local one (the server is the truth);
 * - guest runs are reported with record_guest_play (fire-and-forget);
 * - after sign-in, unclaimed guest results for still-live puzzles are claimed for the account
 *   (claim: true + guestStreak + the list version they were played with), once per device.
 */
import type { RunResult } from '@ascend/engine';
import type { DataLayer, ProfileStats, SubmitOutcome } from '../../data/types.ts';
import {
  addPending,
  bumpPending,
  claimCandidates,
  expirePending,
  GUEST,
  markClaimed,
  putServerResult,
  removePending,
  resultsFor,
  type LocalStore,
  type Owner,
} from '../../storage/localStore.ts';

/** Give up on a queued submission after this many server (5xx) errors. Network failures don't count. */
export const MAX_TRIES = 8;

export interface SyncService {
  /**
   * Hands a just-finished run to the server. Resolves with the outcome (null for guests and
   * previews). The local copy must already be recorded for `owner`.
   */
  submitFinished(result: RunResult, owner: Owner, opts?: { listVersion?: number; preview?: boolean }): Promise<SubmitOutcome | null>;
  /** Queues a finished run of `owner` without sending it now (e.g. another account is signed in). */
  queue(owner: Owner, puzzleId: string, listVersion?: number): void;
  /** Retries every queued submission of `owner` (who must be the signed-in account). */
  flushPending(owner: Owner): Promise<void>;
  /** Claims unclaimed guest results (puzzles numbered >= minNumber) for `userId`. */
  claimGuestResults(userId: string, minNumber: number, isCurrent?: () => boolean): Promise<{ claimed: number }>;
  /** Called with fresh profile stats (and whose they are) whenever the server returns them. */
  onStats(listener: (stats: ProfileStats, owner: Owner) => void): () => void;
}

export interface SyncDeps {
  /** epoch-ms clock for queue ages (tests pass a fake). */
  now?: () => number;
}

export function createSyncService(data: DataLayer, store: LocalStore, deps: SyncDeps = {}): SyncService {
  const now = deps.now ?? Date.now;
  const listeners = new Set<(s: ProfileStats, owner: Owner) => void>();
  const inFlight = new Map<string, Promise<SubmitOutcome | null>>();
  const emit = (stats: ProfileStats | null | undefined, owner: Owner) => {
    if (stats) listeners.forEach((l) => l(stats, owner));
  };

  async function flushOne(owner: Owner, puzzleId: string): Promise<SubmitOutcome | null> {
    const key = `${owner}:${puzzleId}`;
    const running = inFlight.get(key);
    if (running) return running;
    const job = (async () => {
      const snapshot = store.update((s) => expirePending(s, now()));
      const entry = snapshot.pending.find((p) => p.owner === owner && p.puzzleId === puzzleId);
      const local = resultsFor(snapshot, owner)[puzzleId];
      if (!entry || !local) {
        store.update((s) => removePending(s, owner, puzzleId));
        return null;
      }
      const outcome = await data.results.submit(local, owner, entry.listVersion !== undefined ? { listVersion: entry.listVersion } : {});
      if (outcome.ok) {
        store.update((s) => {
          const withResult = outcome.result ? putServerResult(s, owner, outcome.result) : s;
          return removePending(withResult, owner, puzzleId);
        });
        emit(outcome.profile, owner);
      } else if (outcome.reason === 'server') {
        store.update((s) => (entry.tries + 1 >= MAX_TRIES ? removePending(s, owner, puzzleId) : bumpPending(s, owner, puzzleId)));
      } else if (outcome.reason === 'offline' || outcome.reason === 'unauthenticated') {
        // Not the server's answer about this run: keep it queued as is (it ages out eventually).
      } else {
        // Final answers (rejected / not live / not found): keep the local copy, stop retrying.
        store.update((s) => removePending(s, owner, puzzleId));
      }
      return outcome;
    })();
    inFlight.set(key, job);
    try {
      return await job;
    } finally {
      inFlight.delete(key);
    }
  }

  const queue = (owner: Owner, puzzleId: string, listVersion?: number) => {
    if (owner === GUEST) return;
    store.update((s) => addPending(expirePending(s, now()), { owner, puzzleId, ...(listVersion !== undefined ? { listVersion } : {}) }, now()));
  };

  return {
    async submitFinished(result, owner, opts = {}) {
      if (opts.preview) return null;
      if (owner === GUEST) {
        if (result.mode === 'daily') data.results.recordGuestPlay(result).catch(() => {});
        return null;
      }
      queue(owner, result.puzzleId, opts.listVersion);
      return flushOne(owner, result.puzzleId);
    },

    queue,

    async flushPending(owner) {
      if (owner === GUEST) return;
      const snapshot = store.update((s) => expirePending(s, now()));
      for (const p of snapshot.pending.filter((x) => x.owner === owner)) {
        const outcome = await flushOne(owner, p.puzzleId);
        if (outcome && !outcome.ok && (outcome.reason === 'offline' || outcome.reason === 'unauthenticated')) break;
      }
    },

    async claimGuestResults(userId, minNumber, isCurrent = () => true) {
      let claimed = 0;
      for (const local of claimCandidates(store.read(), minNumber)) {
        if (!isCurrent()) break;
        const s = store.read();
        const listVersion = s.listVersions[local.puzzleId];
        const outcome = await data.results.submit(local, userId, {
          claim: true,
          guestStreak: { streak: s.streak, maxStreak: s.maxStreak },
          ...(listVersion !== undefined ? { listVersion } : {}),
        });
        if (outcome.ok) {
          claimed++;
          store.update((st) => markClaimed(outcome.result ? putServerResult(st, userId, outcome.result) : st, local.puzzleId, userId));
          emit(outcome.profile, userId);
        } else if (outcome.reason === 'offline' || outcome.reason === 'server' || outcome.reason === 'unauthenticated') {
          break; // try again next time
        } else {
          store.update((st) => markClaimed(st, local.puzzleId, 'expired'));
        }
      }
      return { claimed };
    },

    onStats(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
