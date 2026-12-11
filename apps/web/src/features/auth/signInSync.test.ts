import { describe, expect, it, vi } from 'vitest';
import type { Profile } from '../../data/types.ts';
import { settleWithin } from '../../lib/async.ts';
import { createSignInSync, type SignInSyncDeps } from './signInSync.ts';

const profile = (id: string, over: Partial<Profile> = {}): Profile => ({
  id,
  username: id,
  referralCode: 'code',
  referredBy: null,
  isAdmin: false,
  streak: 0,
  maxStreak: 0,
  gamesPlayed: 0,
  bestScore: 0,
  lastDailyNumber: null,
  ...over,
});

function setup() {
  const session = { user: null as string | null };
  let code: string | null = 'REF';
  const deps = {
    loadProfile: vi.fn(async () => (session.user ? profile(session.user) : null)),
    claimReferral: vi.fn(async () => 'alice'),
    readReferralCode: () => code,
    clearReferralCode: () => {
      code = null;
    },
    ready: async () => {},
    todayNumber: () => 32,
    sync: {
      claimGuestResults: vi.fn(async (_userId: string, _min: number, _isCurrent?: () => boolean) => ({ claimed: 0 })),
      flushPending: vi.fn(async (_owner: string) => {}),
    },
    currentUserId: () => session.user,
  } satisfies SignInSyncDeps;
  return { session, deps, sync: createSignInSync(deps) };
}

describe('post-sign-in sync', () => {
  it('runs referral claim, guest claim and queue flush for the signed-in user', async () => {
    const t = setup();
    t.session.user = 'A';
    await t.sync.start('A');
    expect(t.deps.claimReferral).toHaveBeenCalledWith('REF');
    expect(t.deps.sync.claimGuestResults).toHaveBeenCalledWith('A', 31, expect.any(Function));
    expect(t.deps.sync.flushPending).toHaveBeenCalledWith('A');
    expect(t.deps.loadProfile).toHaveBeenCalledTimes(2);
  });

  it('I1: signing out and back in as the same user runs it again (profile reloads)', async () => {
    const t = setup();
    t.session.user = 'A';
    await t.sync.start('A');
    t.sync.reset();
    t.session.user = null;
    t.session.user = 'A';
    await t.sync.start('A');
    expect(t.deps.loadProfile).toHaveBeenCalledTimes(4);
    expect(t.deps.sync.flushPending).toHaveBeenCalledTimes(2);
  });

  it('C1: a fast switch to another account abandons the previous user’s work', async () => {
    const t = setup();
    let release: () => void = () => {};
    t.deps.loadProfile.mockImplementationOnce(
      () =>
        new Promise<Profile | null>((resolve) => {
          release = () => resolve(profile('A'));
        }),
    );
    t.session.user = 'A';
    const a = t.sync.start('A');
    // Switch to B before A's first step finishes.
    t.sync.reset();
    t.session.user = 'B';
    const b = t.sync.start('B');
    release();
    await Promise.all([a, b]);
    expect(t.deps.sync.claimGuestResults.mock.calls.map((c) => c[0])).toEqual(['B']);
    expect(t.deps.sync.flushPending.mock.calls.map((c) => c[0])).toEqual(['B']);
    expect(t.deps.claimReferral).toHaveBeenCalledTimes(1);
  });

  it('I2: whenClaimed resolves after the guest claim, before the queue flush', async () => {
    const t = setup();
    const order: string[] = [];
    t.deps.sync.claimGuestResults.mockImplementation(async () => {
      order.push('claim');
      return { claimed: 1 };
    });
    t.deps.sync.flushPending.mockImplementation(async () => {
      order.push('flush');
    });
    t.session.user = 'A';
    void t.sync.start('A');
    await t.sync.whenClaimed();
    order.push('claimed-signal');
    await t.sync.whenSynced();
    expect(order.indexOf('claim')).toBeLessThan(order.indexOf('claimed-signal'));
  });

  it('I2: settleWithin bounds the wait and never rejects', async () => {
    expect(await settleWithin(Promise.resolve(), 50)).toBe(true);
    expect(await settleWithin(Promise.reject(new Error('x')), 50)).toBe(true);
    expect(await settleWithin(new Promise(() => {}), 10)).toBe(false);
  });
});
