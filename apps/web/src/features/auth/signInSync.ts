/**
 * The work done after each sign-in (or app start with a session), per session rather than per
 * user id, so signing out and back in as the same user runs it again:
 * 1. load the profile;
 * 2. claim_referral with a stored invite code (OAuth sign-ups; email sign-ups apply it at
 *    sign-up), then forget the code unless we were offline;
 * 3. claim unclaimed guest results for still-live puzzles (guest -> account);
 * 4. retry queued submissions;
 * 5. reload the profile.
 * Every step first checks that the same session is still current: a fast switch to another
 * account (or a sign-out) abandons the rest, so nothing is done for the wrong account.
 */
import { RepoError, type Profile } from '../../data/types.ts';
import type { SyncService } from '../sync/syncService.ts';

export interface SignInSyncDeps {
  /** Loads the current session's profile (and shows it if still current). */
  loadProfile(): Promise<Profile | null>;
  claimReferral(code: string): Promise<unknown>;
  readReferralCode(): string | null;
  clearReferralCode(): void;
  /** Resolves once the puzzle calendar is known (may reject offline). */
  ready(): Promise<void>;
  todayNumber(): number;
  sync: Pick<SyncService, 'claimGuestResults' | 'flushPending'>;
  /** The user id of the session signed in right now (the source of truth for "still current"). */
  currentUserId(): string | null;
}

export interface SignInSync {
  /** Starts (or returns the running) post-sign-in work for `userId`'s current session. */
  start(userId: string): Promise<void>;
  /** Signed out or switched: abandon the running work; the next start() runs it again. */
  reset(): void;
  /** Resolves when the guest-claim step of the current session is done (or abandoned). */
  whenClaimed(): Promise<void>;
  /** Resolves when all post-sign-in work of the current session is done (or abandoned). */
  whenSynced(): Promise<void>;
}

export function createSignInSync(deps: SignInSyncDeps): SignInSync {
  let seq = 0;
  let current: { userId: string; seq: number; claimed: Promise<void>; done: Promise<void> } | null = null;

  return {
    start(userId) {
      if (current && current.userId === userId) return current.done;
      const mine = ++seq;
      const isCurrent = () => seq === mine && deps.currentUserId() === userId;
      let markClaimed: () => void = () => {};
      const claimed = new Promise<void>((resolve) => {
        markClaimed = resolve;
      });
      const done = (async () => {
        try {
          const p = await deps.loadProfile();
          if (!isCurrent()) return;
          const code = deps.readReferralCode();
          if (code && p && p.id === userId && !p.referredBy) {
            try {
              await deps.claimReferral(code);
              deps.clearReferralCode();
            } catch (err) {
              // ASR02 (already referred), ASR03 (too old), ASR05 (unconfirmed), ASR01/04: final.
              if (!(err instanceof RepoError) || err.code !== 'offline') deps.clearReferralCode();
            }
          } else if (code && p?.referredBy) {
            deps.clearReferralCode();
          }
          if (!isCurrent()) return;
          try {
            await deps.ready();
          } catch {
            // offline: the claim below fails softly too
          }
          if (!isCurrent()) return;
          await deps.sync.claimGuestResults(userId, deps.todayNumber() - 1, isCurrent).catch(() => ({ claimed: 0 }));
          markClaimed();
          if (!isCurrent()) return;
          await deps.sync.flushPending(userId).catch(() => {});
          if (!isCurrent()) return;
          await deps.loadProfile();
        } finally {
          markClaimed();
        }
      })();
      current = { userId, seq: mine, claimed, done };
      return done;
    },
    reset() {
      seq++;
      current = null;
    },
    whenClaimed() {
      return current?.claimed ?? Promise.resolve();
    },
    whenSynced() {
      return current?.done ?? Promise.resolve();
    },
  };
}
