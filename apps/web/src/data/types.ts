/**
 * Every server touchpoint of the web app goes through these interfaces.
 * Fixture/local implementations live in data/fixture/, Supabase ones in data/supabase/
 * (built from docs/API.md); data/index.ts picks one from VITE_DATA_SOURCE.
 *
 * Conventions:
 * - Expected outcomes of game-critical calls (puzzles, results) are returned as typed values,
 *   never thrown, so the game keeps working offline.
 * - Account/social calls (profile, friends, referrals) throw `RepoError` with a stable `code`
 *   and a friendly `message` that the UI may show as-is.
 * - The UI only ever sees a Puzzle plus a mode (PLAN §3).
 */
import type { ChainEntry, Puzzle, PuzzleMode, RejectKind, RunResult } from '@ascend/engine';

/** A failed account/social call. `code` is the API's SQLSTATE / Edge Function error, or 'offline'. */
export class RepoError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'RepoError';
    this.code = code;
  }
}

// ---------------------------------------------------------------- puzzles

export type PuzzleSelector = { kind: 'today' } | { kind: 'number'; number: number };

export type PuzzleLoadFailure = 'archive-locked' | 'not-found' | 'offline';

export type PuzzleLoadResult =
  | {
      ok: true;
      puzzle: Puzzle;
      mode: PuzzleMode;
      /** get_answer_list().version: sent back with the result so the server replays the same list. */
      listVersion?: number;
      /** Admin preview of a future puzzle: playable, but never submitted. */
      preview?: boolean;
    }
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

// ---------------------------------------------------------------- auth

export interface AuthUser {
  id: string;
  email: string | null;
  /** ISO */
  createdAt: string;
  /** 'email', 'google', ... */
  provider: string;
}

export type AuthEvent = 'signed-in' | 'signed-out' | 'password-recovery' | 'user-updated';

export type AuthOutcome = { ok: true } | { ok: false; message: string; code?: string };

export interface SignUpInput {
  email: string;
  password: string;
  username: string;
  /** Stored invite code, applied by the sign-up trigger. */
  referralCode: string | null;
}

export interface AuthRepo {
  /** False when there is no backend (fixture mode): the UI hides sign-in. */
  readonly available: boolean;
  /** The signed-in user from the persisted session, or null. */
  getUser(): Promise<AuthUser | null>;
  onAuthChange(listener: (event: AuthEvent, user: AuthUser | null) => void): () => void;
  signUp(input: SignUpInput): Promise<{ ok: true; needsConfirmation: boolean } | { ok: false; message: string; code?: string }>;
  signIn(email: string, password: string): Promise<AuthOutcome>;
  /** Redirects away to Google; resolves only if starting the redirect failed. */
  signInWithGoogle(redirectTo: string): Promise<AuthOutcome>;
  signOut(): Promise<void>;
  requestPasswordReset(email: string, redirectTo: string): Promise<AuthOutcome>;
  updatePassword(password: string): Promise<AuthOutcome>;
  /** On /auth/callback: finishes the OAuth / email-link redirect in the current URL. */
  completeRedirect(): Promise<
    | { ok: true; user: AuthUser; recovery: boolean }
    /** `message` is always fixed app text (never copied from the URL). */
    | { ok: false; message: string; flow?: 'recovery' | 'signup' | 'oauth' }
  >;
  /** delete-account Edge Function, then local sign-out. */
  deleteAccount(): Promise<AuthOutcome>;
}

// ---------------------------------------------------------------- results

export interface ProfileStats {
  streak: number;
  maxStreak: number;
  gamesPlayed: number;
  bestScore: number;
  lastDailyNumber: number | null;
}

export interface SubmitOptions {
  listVersion?: number;
  /** Guest -> account claim (API.md "Guest -> account"). */
  claim?: boolean;
  guestStreak?: { streak: number; maxStreak: number };
}

export type SubmitOutcome =
  | {
      ok: true;
      /** The server's copy (the truth); absent for fixture/no-op submits. */
      result?: RunResult;
      /** Profile stats after the server's triggers ran. */
      profile?: ProfileStats | null;
      alreadyPlayed?: boolean;
      claimed?: boolean;
    }
  | {
      ok: false;
      /** offline/server: retry later; the rest are final. */
      reason: 'offline' | 'server' | 'rejected' | 'not-live' | 'not-found' | 'unauthenticated';
      message?: string;
    };

/**
 * Where finished runs go. The local copy (storage/localStore.ts) is always written first.
 * - submit(): signed-in players, `submit-result` (the server replays the attempts). `userId` is
 *   the account the run belongs to: if the current session is anyone else (or nobody), nothing is
 *   sent and the outcome is 'unauthenticated', so a run can never land on the wrong account.
 * - recordGuestPlay(): guests, `record_guest_play` (puzzle stats only). Fire-and-forget.
 */
export interface ResultsRepo {
  submit(result: RunResult, userId: string, opts?: SubmitOptions): Promise<SubmitOutcome>;
  recordGuestPlay(result: RunResult): Promise<void>;
}

// ---------------------------------------------------------------- profiles

export interface Profile extends ProfileStats {
  id: string;
  /** Null until chosen (OAuth sign-ups, or a taken name at sign-up). */
  username: string | null;
  referralCode: string;
  referredBy: string | null;
  isAdmin: boolean;
}

export interface ResultSummary {
  puzzleId: string;
  /** Null when the puzzle isn't readable any more (past puzzles need the archive entitlement). */
  puzzleNumber: number | null;
  puzzleDate: string | null;
  mode: PuzzleMode;
  score: number;
  altitude: number;
  bestCombo: number;
  startedAt: string;
}

export interface InviteRow {
  id: string;
  email: string | null;
  status: 'sent' | 'joined';
  createdAt: string;
}

/**
 * The signed-in player's own data. Guests get null / empty values; methods that need an account
 * throw RepoError('ASA01') for guests.
 */
export interface ProfileRepo {
  getCurrentProfile(): Promise<Profile | null>;
  /** Called with the new profile whenever sign-in state changes. Returns an unsubscribe. */
  onProfileChange(listener: (profile: Profile | null) => void): () => void;
  /** set_username: returns the stored name. Errors ASU01/02/03. */
  setUsername(name: string): Promise<string>;
  /** claim_referral: the referrer's username. Errors ASR01-05. */
  claimReferral(code: string): Promise<string | null>;
  referralCount(): Promise<number>;
  listInvites(): Promise<InviteRow[]>;
  myResults(limit: number): Promise<ResultSummary[]>;
  /** The server's daily result for this puzzle, if any (the one-run lock across devices). */
  getMyDailyResult(puzzle: Puzzle): Promise<RunResult | null>;
  myEntitlements(): Promise<string[]>;
}

// ---------------------------------------------------------------- friends

export interface Friend {
  userId: string;
  username: string | null;
  since: string;
  source: 'request' | 'referral';
}

export interface FriendRequest {
  id: string;
  direction: 'incoming' | 'outgoing';
  userId: string;
  username: string | null;
  createdAt: string;
  origin: 'direct' | 'invite';
}

export type FriendRequestStatus = 'sent' | 'pending' | 'accepted' | 'already_friends';

export interface FriendToday {
  userId: string;
  username: string | null;
  finished: boolean;
  /** null until you have finished the puzzle yourself (spoiler protection). */
  score: number | null;
  altitude: number | null;
  bestCombo: number | null;
  chain: ChainEntry[] | null;
}

export interface FriendHistoryRow {
  puzzleId: string;
  puzzleNumber: number;
  puzzleDate: string;
  myScore: number;
  myAltitude: number;
  myBestCombo: number;
  friendScore: number;
  friendAltitude: number;
  friendBestCombo: number;
}

export interface FriendsRepo {
  list(): Promise<Friend[]>;
  requests(): Promise<FriendRequest[]>;
  send(username: string): Promise<FriendRequestStatus>;
  respond(requestId: string, accept: boolean): Promise<'accepted' | 'declined'>;
  cancel(requestId: string): Promise<boolean>;
  remove(userId: string): Promise<boolean>;
  today(puzzleId: string): Promise<FriendToday[]>;
  history(friendId: string, limit?: number): Promise<FriendHistoryRow[]>;
}

// ---------------------------------------------------------------- referrals / invites

export interface Referrer {
  username: string;
}

export type SendInviteOutcome =
  | { ok: true }
  | { ok: false; reason: 'invalid-email' | 'username-required' | 'unauthenticated' | 'rate-limited' | 'offline' | 'server'; message: string };

export interface ReferralRepo {
  /** `lookup_referrer(code)`: the inviter's username, or null for an unknown code. */
  lookupReferrer(code: string): Promise<Referrer | null>;
  /** `send-invite`: always "Invite sent" for an accepted request, whether or not the email exists. */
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
  /** Resolves once the layer is usable (e.g. the launch date is known). Rejects if offline. */
  ready(): Promise<void>;
  puzzles: PuzzleSource;
  auth: AuthRepo;
  results: ResultsRepo;
  profiles: ProfileRepo;
  friends: FriendsRepo;
  referrals: ReferralRepo;
  rejections: RejectionLog;
}
