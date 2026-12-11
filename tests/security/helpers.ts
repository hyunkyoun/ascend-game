/**
 * Shared helpers for the security suite (tests/security). Runs against the LOCAL Supabase stack.
 *
 * Rules the suite follows:
 *   - The service-role client (`svc`) is used ONLY for setup, teardown and verifying side effects,
 *     never to perform an attack.
 *   - Every test creates its own throwaway users (`sec-<random>@ascend.test`), deleted in teardown.
 *   - Aggregates touched by legitimate plays (puzzle_stats) are snapshotted and restored.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// ------------------------------------------------------------------ env

function loadEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const text = readFileSync(resolve(process.cwd(), '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, '');
    }
  } catch {
    // fall through to process.env
  }
  return { ...out, ...(process.env as Record<string, string>) };
}

const env = loadEnv();
export const SUPABASE_URL = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || 'http://127.0.0.1:54321').replace(/\/+$/, '');
export const ANON_KEY = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY || '';
const SERVICE_KEY = env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!ANON_KEY || !SERVICE_KEY) {
  throw new Error('tests/security needs VITE_SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY in .env (local stack only)');
}
if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(SUPABASE_URL)) {
  throw new Error(`Refusing to run the security suite against a non-local Supabase: ${SUPABASE_URL}`);
}
export const FUNCTIONS_URL = `${SUPABASE_URL}/functions/v1`;
export const PASSWORD = 'sec-Password-123!';

const NO_SESSION = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } } as const;

/** Service role: setup / teardown / verification only. */
export const svc: SupabaseClient = createClient(SUPABASE_URL, SERVICE_KEY, NO_SESSION);

/** A fresh client with only the anon (publishable) key: a guest. */
export function anonClient(): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, NO_SESSION);
}

/** A client that sends the given user access token. */
export function clientForToken(token: string): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, {
    ...NO_SESSION,
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
}

export function rand(n = 8): string {
  // lower-case letters + digits only (fits usernames and emails)
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += alphabet[bytes[i]! % alphabet.length];
  return s;
}

// ------------------------------------------------------------------ users

export interface TestUser {
  id: string;
  email: string;
  username: string | null;
  token: string;
  client: SupabaseClient;
  referralCode: string;
}

const created = new Set<string>();

export interface CreateUserOptions {
  /** Username to request at sign-up (null = none). Default: sec_<random>. */
  username?: string | null;
  /** Default true (auto-confirmed). */
  confirmed?: boolean;
  /** Promote to admin (service role, setup only). */
  admin?: boolean;
  email?: string;
  /** Extra sign-up metadata (e.g. referral_code). */
  meta?: Record<string, unknown>;
}

export async function createUser(opts: CreateUserOptions = {}): Promise<TestUser> {
  const email = opts.email ?? `sec-${rand(10)}@ascend.test`;
  const username = opts.username === undefined ? `sec_${rand(10)}` : opts.username;
  const meta: Record<string, unknown> = { ...(opts.meta ?? {}) };
  if (username) meta.username = username;
  const { data, error } = await svc.auth.admin.createUser({
    email,
    password: PASSWORD,
    email_confirm: opts.confirmed !== false,
    user_metadata: meta,
  });
  if (error || !data.user) throw new Error(`createUser ${email}: ${error?.message}`);
  const id = data.user.id;
  created.add(id);
  if (opts.admin) {
    const { error: ae } = await svc.from('profiles').update({ is_admin: true }).eq('id', id);
    if (ae) throw new Error(`promote admin: ${ae.message}`);
  }
  const { data: prof, error: pe } = await svc.from('profiles').select('username, referral_code').eq('id', id).single();
  if (pe || !prof) throw new Error(`profile for ${email}: ${pe?.message}`);
  if (opts.confirmed === false) {
    // Unconfirmed users can't sign in with a password locally; mint no session.
    return { id, email, username: prof.username, token: '', client: anonClient(), referralCode: prof.referral_code };
  }
  const token = await signIn(email, PASSWORD);
  return { id, email, username: prof.username, token, client: clientForToken(token), referralCode: prof.referral_code };
}

export async function signIn(email: string, password: string): Promise<string> {
  const c = anonClient();
  const { data, error } = await c.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error(`signIn ${email}: ${error?.message}`);
  return data.session.access_token;
}

/** Signs in as a seed user (seed users must not be modified permanently). */
export async function seedUser(name: 'admin' | 'alice' | 'bob' | 'carol'): Promise<TestUser> {
  const email = `${name}@ascend.test`;
  const token = await signIn(email, 'password123');
  const { data } = await svc.auth.getUser(token);
  const id = data.user!.id;
  const { data: prof } = await svc.from('profiles').select('username, referral_code').eq('id', id).single();
  return { id, email, username: prof!.username, token, client: clientForToken(token), referralCode: prof!.referral_code };
}

export async function deleteUser(id: string): Promise<void> {
  created.delete(id);
  const { error } = await svc.auth.admin.deleteUser(id);
  if (error && !/not found/i.test(error.message)) throw new Error(`deleteUser ${id}: ${error.message}`);
}

/** Deletes every user created through createUser (cascades their rows). */
export async function cleanupUsers(): Promise<void> {
  for (const id of [...created]) await deleteUser(id);
}

/** Setup shortcut: make two users friends (service role insert, as the referral trigger would). */
export async function makeFriends(a: TestUser | string, b: TestUser | string): Promise<void> {
  const x = typeof a === 'string' ? a : a.id;
  const y = typeof b === 'string' ? b : b.id;
  const [user_a, user_b] = x < y ? [x, y] : [y, x];
  const { error } = await svc.from('friendships').insert({ user_a, user_b, source: 'request' });
  if (error) throw new Error(`makeFriends: ${error.message}`);
}

export async function grantArchive(userId: string, expiresAt: string | null = null): Promise<void> {
  const { error } = await svc.from('user_entitlements').insert({
    user_id: userId,
    entitlement: 'archive',
    source: 'admin',
    expires_at: expiresAt,
    external_ref: `sec-${rand(12)}`,
  });
  if (error) throw new Error(`grantArchive: ${error.message}`);
}

// ------------------------------------------------------------------ puzzles

export interface PuzzleRow {
  id: string;
  number: number;
  date: string;
  category_id: string;
  axis_id: string;
}

export interface PuzzleWorld {
  windowStart: string;
  windowEnd: string;
  live: PuzzleRow[];
  past: PuzzleRow[];
  future: PuzzleRow[];
}

export async function puzzleWorld(): Promise<PuzzleWorld> {
  const [{ data: ws }, { data: we }, { data: all, error }] = await Promise.all([
    svc.rpc('live_window_start'),
    svc.rpc('live_window_end'),
    svc.from('puzzles').select('id, number, date, category_id, axis_id').order('date'),
  ]);
  if (error || !all) throw new Error(`puzzles: ${error?.message}`);
  const windowStart = ws as string;
  const windowEnd = we as string;
  const rows = all as PuzzleRow[];
  return {
    windowStart,
    windowEnd,
    live: rows.filter((p) => p.date >= windowStart && p.date <= windowEnd),
    past: rows.filter((p) => p.date < windowStart),
    future: rows.filter((p) => p.date > windowEnd),
  };
}

interface Item {
  id: string;
  name: string;
  year?: number;
}

/** A first answer the engine will accept for this puzzle (read with the service role). */
export async function validFirstAnswer(p: PuzzleRow): Promise<string> {
  const { data, error } = await svc.from('answer_lists').select('items').eq('category_id', p.category_id).single();
  if (error || !data) throw new Error(`answer list ${p.category_id}: ${error?.message}`);
  const items = data.items as Item[];
  const { data: axis } = await svc.from('axes').select('required_fields').eq('id', p.axis_id).single();
  const required = ((axis?.required_fields as string[] | undefined) ?? []) as (keyof Item)[];
  const it = items.find((i) => required.every((f) => i[f] !== undefined && i[f] !== null)) ?? items[0]!;
  return it.name;
}

// ------------------------------------------------------------------ Edge Functions

export interface FnResponse {
  status: number;
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  text: string;
  headers: Record<string, string>;
  ms: number;
}

export async function callFn(
  name: string,
  opts: { token?: string | null; body?: unknown; rawBody?: string; headers?: Record<string, string>; method?: string } = {},
): Promise<FnResponse> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json', apikey: ANON_KEY, ...(opts.headers ?? {}) };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const started = performance.now();
  const res = await fetch(`${FUNCTIONS_URL}/${name}`, {
    method: opts.method ?? 'POST',
    headers,
    body: opts.method === 'GET' ? undefined : (opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body))),
  });
  const text = await res.text();
  const ms = performance.now() - started;
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  const h: Record<string, string> = {};
  res.headers.forEach((v, k) => (h[k] = v));
  return { status: res.status, body, text, headers: h, ms };
}

/** A minimal finished run: one accepted answer at 1s; the run (25s) ended well before now. */
export function finishedRun(puzzleId: string, answer: string, mode: 'daily' | 'archive' = 'daily', extra: Record<string, unknown> = {}) {
  return {
    puzzleId,
    mode,
    attempts: [{ input: answer, atMs: 1000 }],
    startedAt: new Date(Date.now() - 60_000).toISOString(),
    ...extra,
  };
}

/** Legitimately plays and submits a puzzle for a user (submit-result). Returns the stored result. */
export async function play(user: TestUser, p: PuzzleRow, mode: 'daily' | 'archive' = 'daily') {
  const answer = await validFirstAnswer(p);
  const res = await callFn('submit-result', { token: user.token, body: finishedRun(p.id, answer, mode) });
  if (res.status !== 200) throw new Error(`play ${p.number} as ${user.email}: ${res.status} ${res.text}`);
  return res.body.result as { id: string; score: number; altitude: number; chain: unknown };
}

// ------------------------------------------------------------------ aggregates snapshot

/** Snapshot puzzle_stats so legitimate test plays don't permanently change aggregates. */
export async function snapshotPuzzleStats(): Promise<() => Promise<void>> {
  const { data, error } = await svc.from('puzzle_stats').select('*');
  if (error) throw new Error(`snapshot puzzle_stats: ${error.message}`);
  const before = (data ?? []) as { puzzle_id: string }[];
  return async () => {
    const { data: now } = await svc.from('puzzle_stats').select('puzzle_id');
    const keep = new Set(before.map((r) => r.puzzle_id));
    const extra = ((now ?? []) as { puzzle_id: string }[]).filter((r) => !keep.has(r.puzzle_id)).map((r) => r.puzzle_id);
    if (extra.length) await svc.from('puzzle_stats').delete().in('puzzle_id', extra);
    if (before.length) {
      const { error: ue } = await svc.from('puzzle_stats').upsert(before, { onConflict: 'puzzle_id' });
      if (ue) throw new Error(`restore puzzle_stats: ${ue.message}`);
    }
  };
}

// ------------------------------------------------------------------ assertions helpers

/** True if a PostgREST/RPC error is a permission denial (no privilege / function not exposed). */
export function isDenied(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    error.code === '42501' ||
    error.code === 'PGRST202' || // function not found in schema cache (not exposed to this role)
    error.code === 'PGRST301' ||
    error.code === 'PGRST302' ||
    /permission denied/i.test(error.message ?? '')
  );
}

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/** JSON of anything, for "this id never appears in the response" checks. */
export function dump(x: unknown): string {
  return JSON.stringify(x ?? null);
}
