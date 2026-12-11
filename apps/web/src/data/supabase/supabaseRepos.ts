import type { Session, SupabaseClient, User } from '@supabase/supabase-js';
import type { ChainEntry, Puzzle, PuzzleMode, RunResult } from '@ascend/engine';
import {
  RepoError,
  type AuthEvent,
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
  type ProfileStats,
  type ReferralRepo,
  type Referrer,
  type RejectionEntry,
  type RejectionLog,
  type ResultsRepo,
  type ResultSummary,
  type SendInviteOutcome,
  type SignUpInput,
  type SubmitOptions,
  type SubmitOutcome,
} from '../types.ts';
import { functionFailure, isNetworkError, OFFLINE_MESSAGE, repoError, type PgError } from './errors.ts';
import { parseChain } from '../../storage/localStore.ts';

// ------------------------------------------------------------------ helpers

function toAuthUser(u: User): AuthUser {
  return {
    id: u.id,
    email: u.email ?? null,
    createdAt: u.created_at,
    provider: (u.app_metadata?.provider as string | undefined) ?? 'email',
  };
}

async function currentUserId(sb: SupabaseClient): Promise<string | null> {
  const { data } = await sb.auth.getSession();
  return data.session?.user.id ?? null;
}

async function requireUserId(sb: SupabaseClient): Promise<string> {
  const id = await currentUserId(sb);
  if (!id) throw new RepoError('ASA01', 'Sign in first.');
  return id;
}

/** Runs an RPC and returns its data, throwing RepoError on failure. */
async function rpc<T>(sb: SupabaseClient, name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb.rpc(name, args);
  if (error) throw repoError(error);
  return data as T;
}

const n = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

function authMessage(error: { message?: string; code?: string; status?: number } | null): string {
  if (!error) return 'Something went wrong. Try again.';
  if (isNetworkError(error as PgError)) return OFFLINE_MESSAGE;
  const m = error.message ?? '';
  if (/invalid login credentials/i.test(m)) return 'That email and password don’t match an account.';
  if (/already registered|already been registered|user_already_exists/i.test(m)) return 'An account with that email already exists. Sign in instead.';
  if (/email not confirmed/i.test(m)) return 'Confirm your email first: check your inbox for the link.';
  if (/password should be at least|weak/i.test(m)) return m.replace(/^.*?(Password)/i, '$1');
  if (/rate limit|too many/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  if (/valid email|invalid email|unable to validate email/i.test(m)) return 'That doesn’t look like an email address.';
  if (/same.*password|different from the old/i.test(m)) return 'Choose a password you haven’t used for this account.';
  // Anything else: a fixed message, never the server's text.
  return 'Something went wrong. Try again.';
}

/** Which kind of email link landed on /auth/callback (set in the redirect URL we ask for). */
export type CallbackFlow = 'recovery' | 'signup' | 'oauth';

/**
 * Fixed, user-facing text for an auth redirect that failed. Never echoes error_description from
 * the URL: anyone can craft a link to /auth/callback with arbitrary text in it.
 */
export function callbackErrorMessage(input: { errorCode?: string | null; error?: string | null; message?: string | null; flow: CallbackFlow }): string {
  const code = (input.errorCode ?? input.error ?? '').toLowerCase();
  const msg = input.message ?? '';
  // PKCE: the link was opened in a different browser (or after clearing site data).
  if (/code verifier|code_verifier|flow_state_not_found|bad_code_verifier/i.test(msg + ' ' + code)) {
    if (input.flow === 'recovery') return 'Open the reset link in the browser where you asked for it, or ask for a new one here.';
    if (input.flow === 'signup') return 'Your email is confirmed. Sign in to continue.';
    return 'Sign-in didn’t finish in this browser. Start again here.';
  }
  if (code === 'otp_expired' || /expired|flow_state_expired/i.test(code + ' ' + msg)) {
    return input.flow === 'recovery' ? 'That reset link has expired. Ask for a new one.' : 'That link has expired or was already used.';
  }
  if (code === 'access_denied') return input.flow === 'oauth' ? 'Sign-in was cancelled.' : 'That link has expired or was already used.';
  if (code === 'email_not_confirmed') return 'Confirm your email first: check your inbox for the link.';
  return 'Sign-in didn’t work. Try again.';
}

// ------------------------------------------------------------------ auth

export class SupabaseAuthRepo implements AuthRepo {
  readonly available = true;
  constructor(
    private readonly sb: SupabaseClient,
    private readonly supabaseUrl: string,
    private readonly anonKey: string,
  ) {}

  async getUser(): Promise<AuthUser | null> {
    const { data } = await this.sb.auth.getSession();
    return data.session ? toAuthUser(data.session.user) : null;
  }

  onAuthChange(listener: (event: AuthEvent, user: AuthUser | null) => void): () => void {
    const { data } = this.sb.auth.onAuthStateChange((event, session: Session | null) => {
      const map: Record<string, AuthEvent | undefined> = {
        SIGNED_IN: 'signed-in',
        SIGNED_OUT: 'signed-out',
        PASSWORD_RECOVERY: 'password-recovery',
        USER_UPDATED: 'user-updated',
      };
      const ev = map[event];
      if (!ev) return;
      const user = session ? toAuthUser(session.user) : null;
      // Never call back into supabase-js synchronously from this callback (it holds a lock).
      setTimeout(() => listener(ev, user), 0);
    });
    return () => data.subscription.unsubscribe();
  }

  async signUp(input: SignUpInput) {
    const { data, error } = await this.sb.auth.signUp({
      email: input.email.trim(),
      password: input.password,
      options: {
        data: { username: input.username.trim(), ...(input.referralCode ? { referral_code: input.referralCode } : {}) },
        emailRedirectTo: `${window.location.origin}/auth/callback?flow=signup`,
      },
    });
    if (error) return { ok: false as const, message: authMessage(error), code: error.code ?? '' };
    // With confirmations on, an existing address comes back as a user with no identities. Answer
    // exactly as for a new address ("check your email") so sign-up can't be used to probe accounts.
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return { ok: true as const, needsConfirmation: true };
    }
    return { ok: true as const, needsConfirmation: !data.session };
  }

  async signIn(email: string, password: string): Promise<AuthOutcome> {
    const { error } = await this.sb.auth.signInWithPassword({ email: email.trim(), password });
    return error ? { ok: false, message: authMessage(error) } : { ok: true };
  }

  async signInWithGoogle(redirectTo: string): Promise<AuthOutcome> {
    // Check the provider first: an unconfigured provider would otherwise strand the player on a
    // raw JSON error page.
    try {
      const res = await fetch(`${this.supabaseUrl}/auth/v1/settings`, { headers: { apikey: this.anonKey } });
      const settings = (await res.json()) as { external?: Record<string, boolean> };
      if (!settings.external?.google) return { ok: false, message: 'Google sign-in isn’t set up on this server yet. Use email instead.' };
    } catch {
      return { ok: false, message: OFFLINE_MESSAGE };
    }
    const { error } = await this.sb.auth.signInWithOAuth({ provider: 'google', options: { redirectTo } });
    return error ? { ok: false, message: authMessage(error) } : { ok: true };
  }

  async signOut(): Promise<void> {
    const { error } = await this.sb.auth.signOut();
    // Offline or an already-revoked token: still drop the local session.
    if (error) await this.sb.auth.signOut({ scope: 'local' });
  }

  async requestPasswordReset(email: string, redirectTo: string): Promise<AuthOutcome> {
    const { error } = await this.sb.auth.resetPasswordForEmail(email.trim(), { redirectTo });
    return error ? { ok: false, message: authMessage(error) } : { ok: true };
  }

  async updatePassword(password: string): Promise<AuthOutcome> {
    const { error } = await this.sb.auth.updateUser({ password });
    return error ? { ok: false, message: authMessage(error) } : { ok: true };
  }

  async completeRedirect() {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
    const recovery = url.searchParams.get('next') === '/auth/update-password' || hash.get('type') === 'recovery';
    const flow: CallbackFlow = recovery ? 'recovery' : url.searchParams.get('flow') === 'signup' || hash.get('type') === 'signup' ? 'signup' : 'oauth';
    const param = (k: string) => url.searchParams.get(k) ?? hash.get(k);
    if (param('error') || param('error_code') || param('error_description')) {
      return { ok: false as const, message: callbackErrorMessage({ errorCode: param('error_code'), error: param('error'), message: param('error_description'), flow }), flow };
    }
    // detectSessionInUrl exchanges ?code= during client start-up; getSession waits for that.
    let { data } = await this.sb.auth.getSession();
    const code = url.searchParams.get('code');
    if (!data.session && code) {
      const ex = await this.sb.auth.exchangeCodeForSession(code);
      if (ex.error) {
        const e = ex.error as { code?: string; message?: string };
        return { ok: false as const, message: callbackErrorMessage({ errorCode: e.code ?? null, message: e.message ?? null, flow }), flow };
      }
      data = { session: ex.data.session };
    }
    if (!data.session) return { ok: false as const, message: 'That sign-in link has expired or was already used.', flow };
    return { ok: true as const, user: toAuthUser(data.session.user), recovery };
  }

  async deleteAccount(): Promise<AuthOutcome> {
    const { error } = await this.sb.functions.invoke('delete-account', { body: { confirm: true } });
    if (error) {
      const f = await functionFailure(error);
      return { ok: false, message: f.message };
    }
    await this.sb.auth.signOut({ scope: 'local' });
    return { ok: true };
  }
}

// ------------------------------------------------------------------ profiles

const PROFILE_COLUMNS = 'id, username, referral_code, referred_by, is_admin, streak, max_streak, games_played, best_score, last_daily_number';

export function profileFromRow(r: Record<string, unknown>): Profile {
  return {
    id: String(r.id),
    username: typeof r.username === 'string' ? r.username : null,
    referralCode: String(r.referral_code ?? ''),
    referredBy: typeof r.referred_by === 'string' ? r.referred_by : null,
    isAdmin: r.is_admin === true,
    streak: n(r.streak),
    maxStreak: n(r.max_streak),
    gamesPlayed: n(r.games_played),
    bestScore: n(r.best_score),
    lastDailyNumber: typeof r.last_daily_number === 'number' ? r.last_daily_number : null,
  };
}

export class SupabaseProfileRepo implements ProfileRepo {
  constructor(private readonly sb: SupabaseClient) {}

  async getCurrentProfile(): Promise<Profile | null> {
    const uid = await currentUserId(this.sb);
    if (!uid) return null;
    const { data, error } = await this.sb.from('profiles').select(PROFILE_COLUMNS).eq('id', uid).maybeSingle();
    if (error) throw repoError(error);
    return data ? profileFromRow(data) : null;
  }

  onProfileChange(listener: (profile: Profile | null) => void): () => void {
    const { data } = this.sb.auth.onAuthStateChange((event) => {
      if (event !== 'SIGNED_IN' && event !== 'SIGNED_OUT' && event !== 'USER_UPDATED') return;
      setTimeout(() => {
        this.getCurrentProfile().then(listener, () => {});
      }, 0);
    });
    return () => data.subscription.unsubscribe();
  }

  setUsername(name: string): Promise<string> {
    return rpc<string>(this.sb, 'set_username', { p_name: name.trim() });
  }

  async claimReferral(code: string): Promise<string | null> {
    const res = await rpc<{ ok: boolean; referrer: string | null }>(this.sb, 'claim_referral', { p_code: code });
    return res?.referrer ?? null;
  }

  async referralCount(): Promise<number> {
    return n(await rpc<number>(this.sb, 'my_referral_count'));
  }

  async listInvites(): Promise<InviteRow[]> {
    // Named columns only: select('*') is refused on invites (API.md).
    const { data, error } = await this.sb
      .from('invites')
      .select('id, email, status, created_at, joined_user_id')
      .order('created_at', { ascending: false })
      .limit(50);
    if (error) throw repoError(error);
    return (data ?? []).map((r) => ({
      id: String(r.id),
      email: (r.email as string | null) ?? null,
      status: r.status === 'joined' ? 'joined' : 'sent',
      createdAt: String(r.created_at),
    }));
  }

  async myResults(limit: number): Promise<ResultSummary[]> {
    const uid = await requireUserId(this.sb);
    const { data, error } = await this.sb
      .from('results')
      .select('puzzle_id, mode, score, altitude, best_combo, started_at, puzzles(number, date)')
      .eq('user_id', uid)
      .order('started_at', { ascending: false })
      .limit(limit);
    if (error) throw repoError(error);
    return (data ?? []).map((r) => {
      const pz = (Array.isArray(r.puzzles) ? r.puzzles[0] : r.puzzles) as { number?: number; date?: string } | null;
      return {
        puzzleId: String(r.puzzle_id),
        puzzleNumber: typeof pz?.number === 'number' ? pz.number : null,
        puzzleDate: typeof pz?.date === 'string' ? pz.date : null,
        mode: r.mode as PuzzleMode,
        score: n(r.score),
        altitude: n(r.altitude),
        bestCombo: n(r.best_combo),
        startedAt: String(r.started_at),
      };
    });
  }

  async getMyDailyResult(puzzle: Puzzle): Promise<RunResult | null> {
    const uid = await currentUserId(this.sb);
    if (!uid) return null;
    const { data, error } = await this.sb
      .from('results')
      .select('puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at')
      .eq('user_id', uid)
      .eq('puzzle_id', puzzle.id)
      .eq('mode', 'daily')
      .maybeSingle();
    if (error) throw repoError(error);
    if (!data) return null;
    return {
      puzzleId: puzzle.id,
      puzzleNumber: puzzle.number,
      mode: 'daily',
      score: n(data.score),
      altitude: n(data.altitude),
      bestComboStreak: n(data.best_combo),
      chain: (Array.isArray(data.chain) ? data.chain : []) as ChainEntry[],
      attempts: Array.isArray(data.attempts) ? data.attempts : [],
      startedAt: String(data.started_at),
      endedAt: String(data.ended_at),
    };
  }

  async myEntitlements(): Promise<string[]> {
    if (!(await currentUserId(this.sb))) return [];
    const data = await rpc<unknown>(this.sb, 'my_entitlements');
    return Array.isArray(data) ? data.filter((x): x is string => typeof x === 'string') : [];
  }
}

// ------------------------------------------------------------------ results

interface ServerResult {
  id: string;
  puzzleId: string;
  mode: PuzzleMode;
  score: number;
  altitude: number;
  bestCombo: number;
  chain: ChainEntry[];
  startedAt: string;
  endedAt: string;
}

/** The server's copy, merged into the local RunResult shape (attempts stay local). */
export function mergeServerResult(local: RunResult, server: ServerResult | undefined | null): RunResult {
  if (!server) return local;
  return {
    ...local,
    mode: server.mode ?? local.mode,
    score: n(server.score, local.score),
    altitude: n(server.altitude, local.altitude),
    bestComboStreak: n(server.bestCombo, local.bestComboStreak),
    chain: Array.isArray(server.chain) ? parseChain(server.chain) : local.chain,
    startedAt: server.startedAt ?? local.startedAt,
    endedAt: server.endedAt ?? local.endedAt,
  };
}

function statsFrom(p: unknown): ProfileStats | null {
  if (!p || typeof p !== 'object') return null;
  const r = p as Record<string, unknown>;
  return {
    streak: n(r.streak),
    maxStreak: n(r.maxStreak),
    gamesPlayed: n(r.gamesPlayed),
    bestScore: n(r.bestScore),
    lastDailyNumber: typeof r.lastDailyNumber === 'number' ? r.lastDailyNumber : null,
  };
}

export class SupabaseResultsRepo implements ResultsRepo {
  constructor(private readonly sb: SupabaseClient) {}

  async submit(result: RunResult, userId: string, opts: SubmitOptions = {}): Promise<SubmitOutcome> {
    // The function uses whatever session this client holds: make sure it is the run's owner.
    let sessionUser: string | null = null;
    try {
      const { data } = await this.sb.auth.getSession();
      sessionUser = data.session?.user.id ?? null;
    } catch {
      sessionUser = null;
    }
    if (sessionUser !== userId) return { ok: false, reason: 'unauthenticated', message: 'Signed in as someone else.' };
    const body = {
      puzzleId: result.puzzleId,
      mode: result.mode,
      attempts: result.attempts,
      startedAt: result.startedAt,
      ...(opts.listVersion !== undefined ? { listVersion: opts.listVersion } : {}),
      ...(opts.claim ? { claim: true } : {}),
      ...(opts.claim && opts.guestStreak ? { guestStreak: opts.guestStreak } : {}),
    };
    const { data, error } = await this.sb.functions.invoke('submit-result', { body });
    if (!error) {
      const d = data as { result?: ServerResult; profile?: unknown; claimed?: boolean };
      return { ok: true, result: mergeServerResult(result, d.result), profile: statsFrom(d.profile), claimed: d.claimed === true };
    }
    const f = await functionFailure(error);
    if (f.status === 409 && f.error === 'already_played') {
      return { ok: true, alreadyPlayed: true, result: mergeServerResult(result, f.body?.result as ServerResult | undefined) };
    }
    if (f.status === 0) return { ok: false, reason: 'offline', message: f.message };
    if (f.status === 401 || f.error === 'account_required') return { ok: false, reason: 'unauthenticated', message: f.message };
    if (f.error === 'puzzle_not_live' || f.error === 'archive_locked') return { ok: false, reason: 'not-live', message: f.message };
    if (f.status === 404) return { ok: false, reason: 'not-found', message: f.message };
    if (f.status >= 500) return { ok: false, reason: 'server', message: f.message };
    return { ok: false, reason: 'rejected', message: f.message };
  }

  async recordGuestPlay(result: RunResult): Promise<void> {
    await this.sb.rpc('record_guest_play', { p_puzzle_id: result.puzzleId, p_score: result.score, p_altitude: result.altitude });
  }
}

// ------------------------------------------------------------------ friends

export class SupabaseFriendsRepo implements FriendsRepo {
  constructor(private readonly sb: SupabaseClient) {}

  async list(): Promise<Friend[]> {
    const rows = await rpc<Record<string, unknown>[]>(this.sb, 'list_friends');
    return (rows ?? []).map((r) => ({
      userId: String(r.user_id),
      username: (r.username as string | null) ?? null,
      since: String(r.since),
      source: r.source === 'referral' ? 'referral' : 'request',
    }));
  }

  async requests(): Promise<FriendRequest[]> {
    const rows = await rpc<Record<string, unknown>[]>(this.sb, 'list_friend_requests');
    return (rows ?? []).map((r) => ({
      id: String(r.id),
      direction: r.direction === 'outgoing' ? 'outgoing' : 'incoming',
      userId: String(r.user_id),
      username: (r.username as string | null) ?? null,
      createdAt: String(r.created_at),
      origin: r.origin === 'invite' ? 'invite' : 'direct',
    }));
  }

  async send(username: string): Promise<FriendRequestStatus> {
    const res = await rpc<{ status: FriendRequestStatus }>(this.sb, 'send_friend_request', { p_username: username.trim() });
    return res.status;
  }

  async respond(requestId: string, accept: boolean): Promise<'accepted' | 'declined'> {
    const res = await rpc<{ status: 'accepted' | 'declined' }>(this.sb, 'respond_friend_request', { p_id: requestId, p_accept: accept });
    return res.status;
  }

  cancel(requestId: string): Promise<boolean> {
    return rpc<boolean>(this.sb, 'cancel_friend_request', { p_id: requestId });
  }

  remove(userId: string): Promise<boolean> {
    return rpc<boolean>(this.sb, 'remove_friend', { p_user: userId });
  }

  async today(puzzleId: string): Promise<FriendToday[]> {
    const rows = await rpc<Record<string, unknown>[]>(this.sb, 'friends_today', { p_puzzle_id: puzzleId });
    return (rows ?? []).map((r) => ({
      userId: String(r.user_id),
      username: (r.username as string | null) ?? null,
      finished: r.finished === true,
      score: typeof r.score === 'number' ? r.score : null,
      altitude: typeof r.altitude === 'number' ? r.altitude : null,
      bestCombo: typeof r.best_combo === 'number' ? r.best_combo : null,
      chain: Array.isArray(r.chain) ? (r.chain as ChainEntry[]) : null,
    }));
  }

  async history(friendId: string, limit = 30): Promise<FriendHistoryRow[]> {
    const rows = await rpc<Record<string, unknown>[]>(this.sb, 'friend_history', { p_friend: friendId, p_limit: limit });
    return (rows ?? []).map((r) => ({
      puzzleId: String(r.puzzle_id),
      puzzleNumber: n(r.puzzle_number),
      puzzleDate: String(r.puzzle_date),
      myScore: n(r.my_score),
      myAltitude: n(r.my_altitude),
      myBestCombo: n(r.my_best_combo),
      friendScore: n(r.friend_score),
      friendAltitude: n(r.friend_altitude),
      friendBestCombo: n(r.friend_best_combo),
    }));
  }
}

// ------------------------------------------------------------------ referrals

export class SupabaseReferralRepo implements ReferralRepo {
  constructor(private readonly sb: SupabaseClient) {}

  async lookupReferrer(code: string): Promise<Referrer | null> {
    const { data, error } = await this.sb.rpc('lookup_referrer', { p_code: code });
    if (error) throw repoError(error);
    return typeof data === 'string' && data ? { username: data } : null;
  }

  async sendInvite(email: string): Promise<SendInviteOutcome> {
    const { error } = await this.sb.functions.invoke('send-invite', { body: { email: email.trim() } });
    if (!error) return { ok: true };
    const f = await functionFailure(error);
    if (f.status === 0) return { ok: false, reason: 'offline', message: f.message };
    if (f.status === 429) return { ok: false, reason: 'rate-limited', message: f.message };
    if (f.error === 'invalid_email') return { ok: false, reason: 'invalid-email', message: 'That doesn’t look like an email address.' };
    if (f.error === 'username_required') return { ok: false, reason: 'username-required', message: 'Choose a username before inviting friends.' };
    if (f.status === 401 || f.status === 403) return { ok: false, reason: 'unauthenticated', message: 'Sign in to invite friends.' };
    return { ok: false, reason: 'server', message: f.message };
  }
}

// ------------------------------------------------------------------ rejection log

export class SupabaseRejectionLog implements RejectionLog {
  constructor(private readonly sb: SupabaseClient) {}
  log(e: RejectionEntry): void {
    // The query builder is lazy: .then() sends it. Errors are ignored by design.
    void this.sb
      .rpc('log_rejection', {
        p_puzzle_id: e.puzzleId,
        p_input: e.input,
        p_normalized: e.normalized,
        p_reason: e.reason,
        p_prev_form: e.prevForm,
      })
      .then(
        () => {},
        () => {},
      );
  }
}
