import type { Puzzle, RunResult } from '@ascend/engine';
import {
  RepoError,
  type AuthOutcome,
  type AuthRepo,
  type AuthUser,
  type Friend,
  type FriendHistoryRow,
  type FriendRequest,
  type FriendRequestStatus,
  type FriendsRepo,
  type FriendToday,
  type InviteRow,
  type Profile,
  type ProfileRepo,
  type ReferralRepo,
  type Referrer,
  type RejectionEntry,
  type RejectionLog,
  type ResultsRepo,
  type ResultSummary,
  type SendInviteOutcome,
  type SubmitOutcome,
} from '../types.ts';
import type { KeyValueStorage } from '../calendar.ts';

const NO_BACKEND = 'Accounts need the online version of Ascend.';

/** Accepts everything. Keeps what it got so tests and the dev console can inspect it. */
export class FixtureResultsRepo implements ResultsRepo {
  readonly submitted: RunResult[] = [];
  readonly guestPlays: RunResult[] = [];
  async submit(result: RunResult, _userId: string): Promise<SubmitOutcome> {
    void _userId;
    this.submitted.push(result);
    return { ok: true };
  }
  async recordGuestPlay(result: RunResult): Promise<void> {
    this.guestPlays.push(result);
  }
}

/**
 * Set localStorage `ascend:fixture:signedIn` to "1" to pretend to be signed in (to see the
 * account-holder UI without a backend). Otherwise the fixture player is always a guest.
 */
export const FIXTURE_SIGNED_IN_KEY = 'ascend:fixture:signedIn';

export const FIXTURE_USER: AuthUser = {
  id: '00000000-0000-4000-8000-00000000f1f1',
  email: 'fixture@ascend.test',
  createdAt: '2026-01-01T00:00:00.000Z',
  provider: 'email',
};

export const FIXTURE_PROFILE: Profile = {
  id: FIXTURE_USER.id,
  username: 'fixture_player',
  referralCode: 'FIXTURE123',
  referredBy: null,
  isAdmin: false,
  streak: 0,
  maxStreak: 0,
  gamesPlayed: 0,
  bestScore: 0,
  lastDailyNumber: null,
};

function fixtureSignedIn(storage: KeyValueStorage | null): boolean {
  try {
    return storage?.getItem(FIXTURE_SIGNED_IN_KEY) === '1';
  } catch {
    return false;
  }
}

const unavailable = async (): Promise<AuthOutcome> => ({ ok: false, message: NO_BACKEND });

export class FixtureAuthRepo implements AuthRepo {
  readonly available = false;
  constructor(private readonly storage: KeyValueStorage | null) {}
  async getUser(): Promise<AuthUser | null> {
    return fixtureSignedIn(this.storage) ? FIXTURE_USER : null;
  }
  onAuthChange(): () => void {
    return () => {};
  }
  async signUp() {
    return { ok: false as const, message: NO_BACKEND };
  }
  signIn = unavailable;
  signInWithGoogle = unavailable;
  requestPasswordReset = unavailable;
  updatePassword = unavailable;
  deleteAccount = unavailable;
  async signOut(): Promise<void> {
    try {
      (this.storage as Storage | null)?.removeItem?.(FIXTURE_SIGNED_IN_KEY);
    } catch {
      // ignore
    }
  }
  async completeRedirect() {
    return { ok: false as const, message: NO_BACKEND };
  }
}

export class FixtureProfileRepo implements ProfileRepo {
  constructor(private readonly storage: KeyValueStorage | null) {}
  async getCurrentProfile(): Promise<Profile | null> {
    return fixtureSignedIn(this.storage) ? FIXTURE_PROFILE : null;
  }
  onProfileChange(): () => void {
    return () => {};
  }
  async setUsername(): Promise<string> {
    throw new RepoError('offline', NO_BACKEND);
  }
  async claimReferral(): Promise<string | null> {
    throw new RepoError('offline', NO_BACKEND);
  }
  async referralCount(): Promise<number> {
    return 0;
  }
  async listInvites(): Promise<InviteRow[]> {
    return [];
  }
  async myResults(): Promise<ResultSummary[]> {
    return [];
  }
  async getMyDailyResult(_puzzle: Puzzle): Promise<RunResult | null> {
    return null;
  }
  async myEntitlements(): Promise<string[]> {
    return [];
  }
}

export class FixtureFriendsRepo implements FriendsRepo {
  async list(): Promise<Friend[]> {
    return [];
  }
  async requests(): Promise<FriendRequest[]> {
    return [];
  }
  async send(): Promise<FriendRequestStatus> {
    throw new RepoError('offline', NO_BACKEND);
  }
  async respond(): Promise<'accepted' | 'declined'> {
    throw new RepoError('offline', NO_BACKEND);
  }
  async cancel(): Promise<boolean> {
    return false;
  }
  async remove(): Promise<boolean> {
    return false;
  }
  async today(): Promise<FriendToday[]> {
    return [];
  }
  async history(): Promise<FriendHistoryRow[]> {
    return [];
  }
}

const FAKE_NAMES = ['juniper', 'marlowe', 'quinn', 'rosalind', 'tobias', 'wren', 'ezra', 'noor'];

/** A stable fake inviter name for any code, e.g. "wren_42". */
export function fakeReferrerName(code: string): string {
  let h = 0;
  for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return `${FAKE_NAMES[h % FAKE_NAMES.length]}_${(h >>> 8) % 100}`;
}

export class FixtureReferralRepo implements ReferralRepo {
  async lookupReferrer(code: string): Promise<Referrer | null> {
    const c = code.trim();
    if (!c) return null;
    return { username: fakeReferrerName(c) };
  }
  async sendInvite(): Promise<SendInviteOutcome> {
    return { ok: true };
  }
}

export class FixtureRejectionLog implements RejectionLog {
  readonly entries: RejectionEntry[] = [];
  log(entry: RejectionEntry): void {
    this.entries.push(entry);
  }
}
