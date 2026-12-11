/**
 * Moves finished runs from local storage to the server (API.md "Today", "Guest -> account"):
 * - signed-in runs go to submit-result; failures that may succeed later stay queued in
 *   `pending` and are retried on the next start, sign-in or reconnect;
 * - the server's copy replaces the local one (the server is the truth);
 * - guest runs are reported with record_guest_play (fire-and-forget);
 * - after sign-in, unclaimed guest results for still-live puzzles are claimed for the account
 *   (claim: true + guestStreak), once per device.
 */
import type { RunResult } from '@ascend/engine';
import type { DataLayer, ProfileStats, SubmitOutcome } from '../../data/types.ts';
import {
  addPending,
  bumpPending,
  claimCandidates,
  GUEST,
  markClaimed,
  putServerResult,
  removePending,
  resultsFor,
  type LocalStore,
  type Owner,
} from '../../storage/localStore.ts';

/** Give up on a queued submission after this many transient failures. */
export const MAX_TRIES = 8;

export interface SyncService {
  /**
   * Hands a just-finished run to the server. Resolves with the outcome (null for guests and
   * previews). The local copy must already be recorded for `owner`.
   */
  submitFinished(result: RunResult, owner: Owner, opts?: { listVersion?: number; preview?: boolean }): Promise<SubmitOutcome | null>;
  /** Retries every queued submission of `owner`. */
  flushPending(owner: Owner): Promise<void>;
  /** Claims unclaimed guest results (puzzles numbered >= minNumber) for `userId`. */
  claimGuestResults(userId: string, minNumber: number): Promise<{ claimed: number }>;
  /** Called with fresh profile stats whenever the server returns them. */
  onStats(listener: (stats: ProfileStats) => void): () => void;
}

export function createSyncService(data: DataLayer, store: LocalStore): SyncService {
  const listeners = new Set<(s: ProfileStats) => void>();
  const inFlight = new Map<string, Promise<SubmitOutcome | null>>();
  const emit = (stats: ProfileStats | null | undefined) => {
    if (stats) listeners.forEach((l) => l(stats));
  };

  async function flushOne(owner: Owner, puzzleId: string): Promise<SubmitOutcome | null> {
    const key = `${owner}:${puzzleId}`;
    const running = inFlight.get(key);
    if (running) return running;
    const job = (async () => {
      const snapshot = store.read();
      const entry = snapshot.pending.find((p) => p.owner === owner && p.puzzleId === puzzleId);
      const local = resultsFor(snapshot, owner)[puzzleId];
      if (!entry || !local) {
        store.update((s) => removePending(s, owner, puzzleId));
        return null;
      }
      const outcome = await data.results.submit(local, entry.listVersion !== undefined ? { listVersion: entry.listVersion } : {});
      if (outcome.ok) {
        store.update((s) => {
          const withResult = outcome.result ? putServerResult(s, owner, outcome.result) : s;
          return removePending(withResult, owner, puzzleId);
        });
        emit(outcome.profile);
      } else if (outcome.reason === 'offline' || outcome.reason === 'server') {
        store.update((s) => (entry.tries + 1 >= MAX_TRIES ? removePending(s, owner, puzzleId) : bumpPending(s, owner, puzzleId)));
      } else if (outcome.reason !== 'unauthenticated') {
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

  return {
    async submitFinished(result, owner, opts = {}) {
      if (opts.preview) return null;
      if (owner === GUEST) {
        if (result.mode === 'daily') data.results.recordGuestPlay(result).catch(() => {});
        return null;
      }
      store.update((s) => addPending(s, { owner, puzzleId: result.puzzleId, ...(opts.listVersion !== undefined ? { listVersion: opts.listVersion } : {}) }));
      return flushOne(owner, result.puzzleId);
    },

    async flushPending(owner) {
      if (owner === GUEST) return;
      for (const p of store.read().pending.filter((x) => x.owner === owner)) {
        const outcome = await flushOne(owner, p.puzzleId);
        if (outcome && !outcome.ok && outcome.reason === 'offline') break;
      }
    },

    async claimGuestResults(userId, minNumber) {
      let claimed = 0;
      for (const local of claimCandidates(store.read(), minNumber)) {
        const s = store.read();
        const outcome = await data.results.submit(local, { claim: true, guestStreak: { streak: s.streak, maxStreak: s.maxStreak } });
        if (outcome.ok) {
          claimed++;
          store.update((st) => markClaimed(outcome.result ? putServerResult(st, userId, outcome.result) : st, local.puzzleId, userId));
          emit(outcome.profile);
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
