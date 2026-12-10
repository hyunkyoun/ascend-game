import type { RunResult } from '@ascend/engine';
import type {
  Profile,
  ProfileRepo,
  ReferralRepo,
  Referrer,
  RejectionEntry,
  RejectionLog,
  ResultsRepo,
  SendInviteOutcome,
  SubmitOutcome,
} from '../types.ts';
import type { KeyValueStorage } from '../calendar.ts';

/** Accepts everything. Keeps what it got so tests and the dev console can inspect it. */
export class FixtureResultsRepo implements ResultsRepo {
  readonly submitted: RunResult[] = [];
  async submit(result: RunResult): Promise<SubmitOutcome> {
    this.submitted.push(result);
    return { ok: true };
  }
}

/**
 * Set localStorage `ascend:fixture:signedIn` to "1" to pretend to be signed in (to see the
 * account-holder UI without a backend). Otherwise the fixture player is always a guest.
 */
export const FIXTURE_SIGNED_IN_KEY = 'ascend:fixture:signedIn';

export const FIXTURE_PROFILE: Profile = {
  id: '00000000-0000-4000-8000-00000000f1f1',
  username: 'fixture_player',
  referralCode: 'FIXTURE123',
  streak: 0,
  maxStreak: 0,
  gamesPlayed: 0,
  bestScore: 0,
  lastDailyNumber: null,
};

export class FixtureProfileRepo implements ProfileRepo {
  constructor(private readonly storage: KeyValueStorage | null) {}
  async getCurrentProfile(): Promise<Profile | null> {
    try {
      return this.storage?.getItem(FIXTURE_SIGNED_IN_KEY) === '1' ? FIXTURE_PROFILE : null;
    } catch {
      return null;
    }
  }
  onProfileChange(): () => void {
    return () => {};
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
