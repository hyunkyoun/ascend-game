import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useServices } from '../../app/services.tsx';
import { RepoError, type AuthUser, type Profile, type ProfileStats } from '../../data/types.ts';
import { GUEST, type Owner } from '../../storage/localStore.ts';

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
  /** Resolves once post-sign-in work (referral claim, guest claim, retries) is done. */
  whenSynced(): Promise<void>;
  signOut(): Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * After a sign-in (or app start with a session), once per user per tab:
 * 1. claim_referral with a stored invite code (OAuth sign-ups; email sign-ups apply it at sign-up),
 *    then forget the code unless we were offline;
 * 2. claim unclaimed guest results for still-live puzzles (guest -> account);
 * 3. retry queued submissions.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const { data, store, sync } = useServices();
  const [status, setStatus] = useState<AuthContextValue['status']>('loading');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const userRef = useRef<AuthUser | null>(null);
  const synced = useRef(new Map<string, Promise<void>>());

  const loadProfile = useCallback(async (): Promise<Profile | null> => {
    try {
      const p = await data.profiles.getCurrentProfile();
      if (userRef.current && p && p.id === userRef.current.id) setProfile(p);
      return p;
    } catch {
      return null;
    }
  }, [data]);

  const postSignIn = useCallback(
    (u: AuthUser): Promise<void> => {
      const existing = synced.current.get(u.id);
      if (existing) return existing;
      const job = (async () => {
        const p = await loadProfile();
        const code = store.read().referralCode;
        if (code && p && !p.referredBy) {
          try {
            await data.profiles.claimReferral(code);
            store.clearReferralCode();
          } catch (err) {
            // ASR02 (already referred), ASR03 (account too old), ASR01/04: final. Offline: keep it.
            if (!(err instanceof RepoError) || err.code !== 'offline') store.clearReferralCode();
          }
        } else if (code && p?.referredBy) {
          store.clearReferralCode();
        }
        try {
          await data.ready();
        } catch {
          // offline: the claim below fails softly too
        }
        const todayNumber = data.puzzles.calendar.todayNumber();
        await sync.claimGuestResults(u.id, todayNumber - 1).catch(() => ({ claimed: 0 }));
        await sync.flushPending(u.id).catch(() => {});
        await loadProfile();
      })();
      synced.current.set(u.id, job);
      return job;
    },
    [data, store, sync, loadProfile],
  );

  const applyUser = useCallback(
    (u: AuthUser | null) => {
      const prev = userRef.current;
      userRef.current = u;
      setUser(u);
      if (!u) {
        setProfile(null);
        setStatus('guest');
        return;
      }
      if (prev?.id !== u.id) setProfile(null);
      setStatus('signed-in');
      void postSignIn(u);
    },
    [postSignIn],
  );

  useEffect(() => {
    let alive = true;
    data.auth
      .getUser()
      .then((u) => alive && applyUser(u))
      .catch(() => alive && applyUser(null));
    const off = data.auth.onAuthChange((event, u) => {
      if (!alive) return;
      if (event === 'signed-out') applyUser(null);
      else if (event === 'signed-in' && u && u.id !== userRef.current?.id) applyUser(u);
      else if (event === 'user-updated' && u) void loadProfile();
    });
    const offStats = sync.onStats((stats: ProfileStats) => setProfile((p) => (p ? { ...p, ...stats } : p)));
    const onOnline = () => {
      if (userRef.current) void sync.flushPending(userRef.current.id);
    };
    window.addEventListener('online', onOnline);
    return () => {
      alive = false;
      off();
      offStats();
      window.removeEventListener('online', onOnline);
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
      whenSynced: () => (userRef.current ? (synced.current.get(userRef.current.id) ?? Promise.resolve()) : Promise.resolve()),
      signOut: async () => {
        await data.auth.signOut();
        applyUser(null);
      },
    }),
    [status, user, profile, data, loadProfile, applyUser],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const v = useContext(AuthContext);
  if (!v) throw new Error('useAuth() needs an <AuthProvider>');
  return v;
}
