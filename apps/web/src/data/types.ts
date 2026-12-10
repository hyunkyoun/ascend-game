/**
 * Every server touchpoint of the web app goes through these interfaces.
 * Phase 1 ships fixture/local implementations (data/fixture/); phase 2 adds Supabase ones
 * (data/supabase/) and data/index.ts picks one from VITE_DATA_SOURCE.
 *
 * Rules for implementations:
 * - Never throw for expected failures (offline, not found): return a typed failure instead.
 * - The UI only ever sees a Puzzle plus a mode (PLAN §3).
 */
import type { Puzzle, PuzzleMode, RejectKind, RunResult } from '@ascend/engine';

// ---------------------------------------------------------------- puzzles

export type PuzzleSelector = { kind: 'today' } | { kind: 'number'; number: number };

export type PuzzleLoadFailure = 'archive-locked' | 'not-found' | 'offline';

export type PuzzleLoadResult =
  | { ok: true; puzzle: Puzzle; mode: PuzzleMode }
  | { ok: false; reason: PuzzleLoadFailure };

/** Maps puzzle numbers to local calendar dates. Puzzle #1 is the launch date. */
export interface PuzzleCalendar {
  readonly launchDate: string;
  /** Today's local date key ("YYYY-MM-DD"). */
  today(): string;
  /** Today's puzzle number; <= 0 before launch. */
  todayNumber(): number;
  numberForDate(date: string): number;
  dateForNumber(number: number): string;
}

/**
 * The archive seam (PLAN §3). `today` = the player's local date.
 * - { kind: 'today' }            -> today's puzzle as 'daily', or not-found before launch.
 * - { kind: 'number', number }   -> today's number: 'daily'; a past number: 'archive' if the
 *                                   player has the archive entitlement, else 'archive-locked';
 *                                   a future/invalid number: 'not-found'.
 */
export interface PuzzleSource {
  readonly calendar: PuzzleCalendar;
  loadPuzzle(selector: PuzzleSelector): Promise<PuzzleLoadResult>;
}

// ---------------------------------------------------------------- results

export type SubmitOutcome =
  | { ok: true }
  | { ok: false; reason: 'offline' | 'rejected' | 'not-live' | 'unauthenticated'; message?: string };

/**
 * Where finished runs go. The local copy (storage/localStore.ts) is always written first;
 * submit() is fire-and-forget from the UI's point of view.
 * Phase 2: signed-in -> submit-result Edge Function (server re-validates the attempts);
 * guest -> record_guest_play RPC (puzzle stats only).
 */
export interface ResultsRepo {
  submit(result: RunResult): Promise<SubmitOutcome>;
}

// ---------------------------------------------------------------- profiles / auth

export interface Profile {
  id: string;
  username: string;
  referralCode: string;
  streak: number;
  maxStreak: number;
  gamesPlayed: number;
  bestScore: number;
  lastDailyNumber: number | null;
}

/**
 * The signed-in player, if any. Guests get null. Phase 2 backs this with Supabase Auth
 * plus the `profiles` row; the fixture is always a guest.
 */
export interface ProfileRepo {
  getCurrentProfile(): Promise<Profile | null>;
  /** Called with the new profile whenever sign-in state changes. Returns an unsubscribe. */
  onProfileChange(listener: (profile: Profile | null) => void): () => void;
}

// ---------------------------------------------------------------- referrals / invites

export interface Referrer {
  username: string;
}

export type SendInviteOutcome = { ok: true } | { ok: false; reason: 'unauthenticated' | 'rate-limited' | 'offline' };

export interface ReferralRepo {
  /** `lookup_referrer(code)`: the inviter's username, or null for an unknown code. */
  lookupReferrer(code: string): Promise<Referrer | null>;
  /** `send-invite` Edge Function. Always answers the same way whether or not the email exists. */
  sendInvite(email: string): Promise<SendInviteOutcome>;
}

// ---------------------------------------------------------------- rejection log

export interface RejectionEntry {
  puzzleId: string;
  /** What the player typed. */
  input: string;
  /** engine normalize(input) */
  normalized: string;
  reason: RejectKind;
  /** Form of the previous accepted answer, or null for the first answer. */
  prevForm: string | null;
}

/** `log_rejection()` RPC. Fire-and-forget: must never throw or block the game. */
export interface RejectionLog {
  log(entry: RejectionEntry): void;
}

// ---------------------------------------------------------------- bundle

export interface DataLayer {
  kind: 'fixture' | 'supabase';
  puzzles: PuzzleSource;
  results: ResultsRepo;
  profiles: ProfileRepo;
  referrals: ReferralRepo;
  rejections: RejectionLog;
}
