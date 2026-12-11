import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useServices } from '../../app/services.tsx';
import type { AuthUser, Profile, ProfileStats } from '../../data/types.ts';
import { clearEntitlementCache } from '../../entitlements/hasEntitlement.ts';
import { forgetAccount, GUEST, type Owner } from '../../storage/localStore.ts';
import { createSignInSync } from './signInSync.ts';

export interface AuthContextValue {
  /** 'loading' until the persisted session has been read. */
  status: 'loading' | 'guest' | 'signed-in';
  user: AuthUser | null;
  /** The server profile (the truth for signed-in stats); null for guests or while loading. */
  profile: Profile | null;
  /** Whose runs the game reads and writes: the user id, or 'guest'. */
  owner: Owner;
  /** False in fixture mode (no backend): sign-in UI is hidden. */
  authAvailable: boolean;
  refreshProfile(): Promise<Profile | null>;
  /** Resolves once this session's guest results have been claimed (or that step gave up). */
  whenClaimed(): Promise<void>;
  /** Resolves once all post-sign-in work (referral, claim, retries) is done. */
  whenSynced(): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/** Supabase keeps the session in localStorage under `sb-<ref>-auth-token`. */
const isSessionKey = (key: string | null) => key === null || (key.startsWith('sb-') && key.includes('auth-token'));

/**
 * Session state for the whole app. Follows the session wherever it changes: this tab, a reset
 * link opened in another tab (PASSWORD_RECOVERY), or a sign-in/out in another tab. When the
 * user changes, in-flight post-sign-in work for the previous user is abandoned, entitlements are
 * forgotten and that account's submitted results leave this device (queued ones stay).
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const { data, store, sync } = useServices();
  const [status, setStatus] = useState<AuthContextValue['status']>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const userRef = useRef<AuthUser | null>(null);

  const loadProfile = useCallback(async (): Promise<Profile | null> => {
    const asked = userRef.current?.id;
    try {
      const p = await data.profiles.getCurrentProfile();
      // Only show it if it is still the signed-in user's (a switch may have happened meanwhile).
      if (p && asked && p.id === asked && userRef.current?.id === asked) setProfile(p);
      return p;
    } catch {
      return null;
    }
  }, [data]);

  const signInSync = useMemo(
    () =>
      createSignInSync({
        loadProfile,
        claimReferral: (code) => data.profiles.claimReferral(code),
        readReferralCode: () => store.read().referralCode,
        clearReferralCode: () => store.clearReferralCode(),
        ready: () => data.ready(),
        todayNumber: () => data.puzzles.calendar.todayNumber(),
        sync,
        currentUserId: () => userRef.current?.id ?? null,
      }),
    [data, store, sync, loadProfile],
  );

  const applyUser = useCallback(
    (u: AuthUser | null) => {
      const prev = userRef.current;
      const changed = prev?.id !== u?.id;
      userRef.current = u;
      setUser(u);
      if (changed) {
        signInSync.reset();
        clearEntitlementCache();
        setProfile(null);
        // The previous account's submitted results leave this device; queued ones wait for it.
        if (prev) store.update((s) => forgetAccount(s, prev.id, { keepPending: true }));
      }
      if (!u) {
        setStatus('guest');
        return;
      }
      setStatus('signed-in');
      void signInSync.start(u.id);
      if (!changed) void loadProfile();
    },
    [signInSync, store, loadProfile],
  );

  useEffect(() => {
    let alive = true;
    const resync = () => {
      data.auth
        .getUser()
        .then((u) => {
          if (alive && (u?.id ?? null) !== (userRef.current?.id ?? null)) applyUser(u);
        })
        .catch(() => {});
    };
    data.auth
      .getUser()
      .then((u) => alive && applyUser(u))
      .catch(() => alive && applyUser(null));
    const off = data.auth.onAuthChange((event, u) => {
      if (!alive) return;
      if (event === 'signed-out') applyUser(null);
      // A reset link signs that user in too (possibly a different user than before).
      else if ((event === 'signed-in' || event === 'password-recovery') && u && u.id !== userRef.current?.id) applyUser(u);
      else if (event === 'user-updated' && u) void loadProfile();
    });
    const offStats = sync.onStats((stats: ProfileStats, owner: Owner) => {
      if (owner === userRef.current?.id) setProfile((p) => (p && p.id === owner ? { ...p, ...stats } : p));
    });
    const onOnline = () => {
      if (userRef.current) void sync.flushPending(userRef.current.id);
    };
    // Another tab signed in, out, or as someone else: the shared session changed under us.
    const onStorage = (e: StorageEvent) => {
      if (isSessionKey(e.key)) resync();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') resync();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', resync);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      off();
      offStats();
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', resync);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [data, sync, applyUser, loadProfile]);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      profile,
      owner: user?.id ?? GUEST,
      authAvailable: data.auth.available,
      refreshProfile: loadProfile,
      whenClaimed: () => signInSync.whenClaimed(),
      whenSynced: () => signInSync.whenSynced(),
      signOut: async () => {
        await data.auth.signOut();
        applyUser(null);
      },
    }),
    [status, user, profile, data, loadProfile, applyUser, signInSync],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth() needs an <AuthProvider>');
  return v;
}
