import { describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { RunResult } from '@ascend/engine';
import { callbackErrorMessage, SupabaseAuthRepo, SupabaseResultsRepo } from './supabaseRepos.ts';
import { currentStreak } from '../../features/streaks/streak.ts';
import { clearEntitlementCache, ENTITLEMENT_TTL_MS, hasEntitlement } from '../../entitlements/hasEntitlement.ts';
import type { ProfileRepo } from '../types.ts';

const run: RunResult = {
  puzzleId: 'p1',
  puzzleNumber: 1,
  mode: 'daily',
  score: 100,
  altitude: 2,
  bestComboStreak: 0,
  chain: [],
  attempts: [{ input: 'Lion', atMs: 900 }],
  startedAt: '2026-12-10T10:00:00.000Z',
  endedAt: '2026-12-10T10:00:30.000Z',
};

function fakeClient(sessionUser: string | null) {
  const invoke = vi.fn(async () => ({ data: { result: null, profile: null }, error: null }));
  const sb = {
    auth: { getSession: async () => ({ data: { session: sessionUser ? { user: { id: sessionUser } } : null } }) },
    functions: { invoke },
  } as unknown as SupabaseClient;
  return { sb, invoke };
}

describe('C1: submit-result only for the run owner', () => {
  it('refuses (unauthenticated, nothing sent) when the session is another user or nobody', async () => {
    for (const session of ['B', null]) {
      const { sb, invoke } = fakeClient(session);
      const out = await new SupabaseResultsRepo(sb).submit(run, 'A', { claim: true });
      expect(out).toMatchObject({ ok: false, reason: 'unauthenticated' });
      expect(invoke).not.toHaveBeenCalled();
    }
  });

  it("sends when the session is the run's owner", async () => {
    const { sb, invoke } = fakeClient('A');
    const out = await new SupabaseResultsRepo(sb).submit(run, 'A', { listVersion: 3 });
    expect(out.ok).toBe(true);
    expect(invoke).toHaveBeenCalledWith('submit-result', { body: expect.objectContaining({ puzzleId: 'p1', listVersion: 3 }) });
  });
});

describe('I4 / minor: auth callback messages', () => {
  it('explains a missing PKCE verifier per flow', () => {
    const msg = 'PKCE code verifier not found in storage. This can happen if the auth flow was initiated in a different browser';
    expect(callbackErrorMessage({ message: msg, flow: 'recovery' })).toMatch(/browser where you asked/);
    expect(callbackErrorMessage({ message: msg, flow: 'signup' })).toMatch(/email is confirmed/i);
  });

  it('never echoes text from the URL', () => {
    const evil = 'Call +1-555 now to verify your account';
    for (const flow of ['recovery', 'signup', 'oauth'] as const) {
      expect(callbackErrorMessage({ message: evil, flow })).not.toContain('555');
      expect(callbackErrorMessage({ error: 'server_error', message: evil, flow })).not.toContain('555');
    }
    expect(callbackErrorMessage({ errorCode: 'otp_expired', flow: 'recovery' })).toMatch(/expired/);
  });

  it('sign-up answers an existing address like a new one (no account probing)', async () => {
    const sb = {
      auth: { signUp: async () => ({ data: { user: { id: 'x', identities: [] }, session: null }, error: null }) },
    } as unknown as SupabaseClient;
    vi.stubGlobal('window', { location: { origin: 'http://localhost:5173' } });
    const r = await new SupabaseAuthRepo(sb, 'http://x', 'k').signUp({ email: 'a@b.test', password: 'secret1', username: 'abc', referralCode: null });
    vi.unstubAllGlobals();
    expect(r).toEqual({ ok: true, needsConfirmation: true });
  });
});

describe('streak display rule (API.md)', () => {
  it('is alive while last_daily_number >= today - 1', () => {
    const stats = { streak: 4, maxStreak: 4, gamesPlayed: 4, bestScore: 1, lastDailyNumber: 0 };
    expect(currentStreak({ ...stats, lastDailyNumber: 31 }, 32)).toBe(4);
    expect(currentStreak({ ...stats, lastDailyNumber: 32 }, 32)).toBe(4);
    expect(currentStreak({ ...stats, lastDailyNumber: 33 }, 32)).toBe(4);
    expect(currentStreak({ ...stats, lastDailyNumber: 30 }, 32)).toBe(0);
    expect(currentStreak({ ...stats, lastDailyNumber: null }, 32)).toBe(0);
  });
});

describe('entitlement cache', () => {
  it('expires after the TTL and is cleared on demand', async () => {
    clearEntitlementCache();
    const myEntitlements = vi.fn(async () => ['archive']);
    const profiles = { myEntitlements } as unknown as ProfileRepo;
    const user = { id: 'u', email: null, createdAt: '', provider: 'email' };
    let t = 0;
    const now = () => t;
    expect(await hasEntitlement(user, 'archive', profiles, now)).toBe(true);
    expect(await hasEntitlement(user, 'archive', profiles, now)).toBe(true);
    expect(myEntitlements).toHaveBeenCalledTimes(1);
    t = ENTITLEMENT_TTL_MS + 1;
    await hasEntitlement(user, 'archive', profiles, now);
    expect(myEntitlements).toHaveBeenCalledTimes(2);
    clearEntitlementCache();
    await hasEntitlement(user, 'archive', profiles, now);
    expect(myEntitlements).toHaveBeenCalledTimes(3);
    expect(await hasEntitlement(null, 'archive', profiles, now)).toBe(false);
  });
});
