/**
 * Admin data access. Every call takes the SupabaseClient explicitly (no global client), so the
 * App/UI agent can pass its shared, signed-in client and tests can pass a fake.
 *
 * Contract: docs/API.md (Admin section). Access is enforced server-side (is_admin() inside every
 * admin_* RPC, RLS on the admin tables); nothing here is a security boundary.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  AnswerItem,
  AnswerList,
  AxisRow,
  Catalog,
  CategoryRow,
  PairRow,
  PuzzleJson,
  PuzzleStatsRow,
  RejectionRow,
  ResolveResult,
  SchedulerRunResult,
  SchedulerRunRow,
  SchedulerWarning,
  UpcomingRow,
} from './types.ts';

/** A failed admin call. `code` is the SQLSTATE / Edge Function error code when known. */
export class AdminError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AdminError';
    this.code = code;
  }
}

interface PgErrorLike {
  code?: string | null;
  message?: string | null;
}

const FALLBACK_MESSAGES: Record<string, string> = {
  ASA01: 'Please sign in.',
  ASA03: 'Admins only.',
  ASD01: "Live and past puzzles can't be changed.",
  ASD02: 'That date is before launch.',
  ASD03: 'Unknown category or axis, or the category has no answer list.',
  ASD04: "That axis needs data this category doesn't have.",
  ASD05: 'That rejection was not found (it may have been resolved already).',
  ASD06: 'Invalid item, or an item with that id already exists.',
  ASD07: 'Pick an existing item for the alias.',
  '42501': 'Permission denied.',
};

/** Normalizes a PostgREST error into an AdminError (server messages are user-facing already). */
export function toAdminError(err: unknown): AdminError {
  if (err instanceof AdminError) return err;
  const e = (err ?? {}) as PgErrorLike;
  const code = typeof e.code === 'string' && e.code ? e.code : 'unknown';
  const message = (typeof e.message === 'string' && e.message.trim()) || FALLBACK_MESSAGES[code] || 'Something went wrong.';
  return new AdminError(code, message);
}

async function rpc<T>(client: SupabaseClient, name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args ?? {});
  if (error) throw toAdminError(error);
  return data as T;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : Number(v));
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));

// ---------------------------------------------------------------- session / admin check

export type AccessState = 'signed-out' | 'not-admin' | 'admin';

/** Cosmetic UI gate: signed in (getSession) and is_admin() true. */
export async function checkAdminAccess(client: SupabaseClient): Promise<AccessState> {
  const { data } = await client.auth.getSession();
  if (!data.session) return 'signed-out';
  try {
    const isAdmin = await rpc<boolean>(client, 'is_admin');
    return isAdmin === true ? 'admin' : 'not-admin';
  } catch {
    return 'not-admin';
  }
}

// ---------------------------------------------------------------- schedule

export async function fetchUpcoming(client: SupabaseClient, days = 30): Promise<UpcomingRow[]> {
  const rows = await rpc<UpcomingRow[] | null>(client, 'admin_upcoming', { p_days: days });
  return (rows ?? []).map((r) => ({ ...r, number: numOrNull(r.number) }));
}

export function setPuzzle(client: SupabaseClient, date: string, categoryId: string, axisId: string): Promise<PuzzleJson> {
  return rpc<PuzzleJson>(client, 'admin_set_puzzle', { p_date: date, p_category_id: categoryId, p_axis_id: axisId });
}

export function vetoPuzzle(client: SupabaseClient, date: string): Promise<{ deleted: boolean }> {
  return rpc<{ deleted: boolean }>(client, 'admin_veto', { p_date: date });
}

export function pinPuzzle(
  client: SupabaseClient,
  date: string,
  categoryId: string,
  axisId: string,
  note: string | null,
): Promise<PuzzleJson> {
  const trimmed = note?.trim() ?? '';
  return rpc<PuzzleJson>(client, 'admin_pin', {
    p_date: date,
    p_category_id: categoryId,
    p_axis_id: axisId,
    p_note: trimmed === '' ? null : trimmed,
  });
}

export function unpinPuzzle(client: SupabaseClient, date: string): Promise<{ unpinned: boolean }> {
  return rpc<{ unpinned: boolean }>(client, 'admin_unpin', { p_date: date });
}

/** "Run scheduler now": schedule-puzzles with the admin's JWT (supabase-js attaches it). */
export async function runScheduler(client: SupabaseClient): Promise<SchedulerRunResult> {
  const { data, error } = await client.functions.invoke('schedule-puzzles', { method: 'POST' });
  if (error) {
    const ctx = (error as { context?: unknown }).context;
    if (ctx && typeof (ctx as Response).json === 'function') {
      try {
        const body = (await (ctx as Response).json()) as { error?: string; message?: string };
        throw new AdminError(body.error ?? 'server_error', body.message ?? error.message);
      } catch (e) {
        if (e instanceof AdminError) throw e;
      }
    }
    throw new AdminError('function_error', error.message || 'The scheduler could not be reached.');
  }
  const body = data as SchedulerRunResult;
  return { ...body, warnings: normalizeWarnings(body?.warnings) };
}

export function normalizeWarnings(raw: unknown): SchedulerWarning[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((w): w is Record<string, unknown> => !!w && typeof w === 'object')
    .map((w) => ({ date: String(w.date ?? ''), reason: String(w.reason ?? '') }));
}

/** Most recent scheduler_runs rows (admin-readable table). */
export async function fetchSchedulerRuns(client: SupabaseClient, limit = 1): Promise<SchedulerRunRow[]> {
  const { data, error } = await client
    .from('scheduler_runs')
    .select('id, ran_at, inserted, warnings')
    .order('ran_at', { ascending: false })
    .limit(limit);
  if (error) throw toAdminError(error);
  return ((data ?? []) as SchedulerRunRow[]).map((r) => ({
    ...r,
    id: num(r.id),
    inserted: num(r.inserted),
    warnings: normalizeWarnings(r.warnings),
  }));
}

// ---------------------------------------------------------------- catalog (pickers)

export async function fetchCatalog(client: SupabaseClient): Promise<Catalog> {
  const [cats, axes, pairs] = await Promise.all([
    client.from('categories').select('id, name, item_count, available_fields, tags, active').order('name'),
    client.from('axes').select('id, name, required_fields, enabled').order('id'),
    client.from('category_axis_pairs').select('category_id, axis_id, playable, difficulty, band'),
  ]);
  if (cats.error) throw toAdminError(cats.error);
  if (axes.error) throw toAdminError(axes.error);
  if (pairs.error) throw toAdminError(pairs.error);
  return {
    categories: (cats.data ?? []) as CategoryRow[],
    axes: (axes.data ?? []) as AxisRow[],
    pairs: (pairs.data ?? []) as PairRow[],
  };
}

/** A category's answer list (admins can read every answer_lists row). */
export async function fetchAnswerList(client: SupabaseClient, categoryId: string): Promise<AnswerList> {
  const { data, error } = await client
    .from('answer_lists')
    .select('items, version')
    .eq('category_id', categoryId)
    .maybeSingle();
  if (error) throw toAdminError(error);
  if (!data) throw new AdminError('ASD03', 'That category has no answer list.');
  const row = data as { items: unknown; version: unknown };
  return { items: Array.isArray(row.items) ? (row.items as AnswerItem[]) : [], version: num(row.version) };
}

// ---------------------------------------------------------------- rejected answers

export async function fetchRejections(
  client: SupabaseClient,
  opts: { limit: number; offset: number; onlyUnreviewed: boolean },
): Promise<RejectionRow[]> {
  const rows = await rpc<RejectionRow[] | null>(client, 'admin_rejections', {
    p_limit: opts.limit,
    p_offset: opts.offset,
    p_only_unreviewed: opts.onlyUnreviewed,
  });
  return (rows ?? []).map((r) => ({ ...r, id: num(r.id), count: num(r.count), puzzle_number: num(r.puzzle_number) }));
}

export type ResolveAction =
  | { action: 'added_item'; item: AnswerItem }
  | { action: 'added_alias'; itemId: string; alias?: string }
  | { action: 'ignored' };

export function resolveRejection(client: SupabaseClient, id: number, a: ResolveAction): Promise<ResolveResult> {
  const args: Record<string, unknown> = { p_id: id, p_action: a.action };
  if (a.action === 'added_item') args.p_item = a.item;
  if (a.action === 'added_alias') {
    args.p_alias_for_item_id = a.itemId;
    if (a.alias && a.alias.trim()) args.p_item = { alias: a.alias.trim() };
  }
  return rpc<ResolveResult>(client, 'admin_resolve_rejection', args);
}

// ---------------------------------------------------------------- stats

export async function fetchPuzzleStats(
  client: SupabaseClient,
  range: { from?: string | null; to?: string | null } = {},
): Promise<PuzzleStatsRow[]> {
  const args: Record<string, unknown> = {};
  if (range.from) args.p_from = range.from;
  if (range.to) args.p_to = range.to;
  const rows = await rpc<PuzzleStatsRow[] | null>(client, 'admin_puzzle_stats', args);
  return (rows ?? []).map((r) => ({
    ...r,
    number: num(r.number),
    plays: num(r.plays),
    account_plays: num(r.account_plays),
    guest_plays: num(r.guest_plays),
    avg_altitude: numOrNull(r.avg_altitude),
    avg_score: numOrNull(r.avg_score),
    rejections: num(r.rejections),
    distinct_rejections: num(r.distinct_rejections),
  }));
}
