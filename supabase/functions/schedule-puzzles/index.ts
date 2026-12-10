// schedule-puzzles Edge Function (Deno). Thin wrapper: wires real I/O into handler.ts.
import { planSchedule } from '../_shared/scheduler/index.ts';
import type { Band, ScheduledPuzzle } from '../_shared/scheduler/types.ts';
import { bearerToken } from '../_shared/core.ts';
import { corsHeaders, toResponse } from '../_shared/http.ts';
import { createAdminClient, getUser, isAdmin } from '../_shared/supabaseAdmin.ts';
import { type SchedulerInputs, handleSchedulePuzzles } from './handler.ts';

const admin = createAdminClient();

function must<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) throw new Error(`${what}: ${res.error?.message ?? 'no data'}`);
  return res.data;
}

/** Reads every row (PostgREST caps responses at api.max_rows, so page through). */
// deno-lint-ignore no-explicit-any
async function selectAll(table: string, columns: string, orderBy: string[], gteDate?: string): Promise<{ data: any[]; error: null }> {
  const page = 1000;
  // deno-lint-ignore no-explicit-any
  const rows: any[] = [];
  for (let from = 0; ; from += page) {
    let q = admin.from(table).select(columns);
    for (const col of orderBy) q = q.order(col);
    if (gteDate) q = q.gte('date', gteDate);
    const { data, error } = await q.range(from, from + page - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...(data ?? []));
    if (!data || data.length < page) return { data: rows, error: null };
  }
}

async function loadInputs(fromDate: string): Promise<SchedulerInputs> {
  const [settings, config, puzzles, pins, pairs, categories, axes, vetoes] = await Promise.all([
    admin.from('app_settings').select('launch_date').single(),
    admin.from('scheduler_config').select('config').maybeSingle(),
    selectAll('puzzles', 'date, number, category_id, axis_id, band, source', ['date']),
    selectAll('pinned_puzzles', 'date, category_id, axis_id', ['date'], fromDate),
    selectAll('category_axis_pairs', 'category_id, axis_id, playable, difficulty, band', ['category_id', 'axis_id']),
    selectAll('categories', 'id, tags, active', ['id']),
    admin.from('axes').select('id').eq('enabled', true),
    selectAll('puzzle_vetoes', 'date, category_id, axis_id', ['id'], fromDate),
  ]);
  return {
    launchDate: must(settings, 'app_settings').launch_date,
    config: config.data?.config ?? null,
    existing: must(puzzles, 'puzzles').map(
      (p): ScheduledPuzzle => ({
        date: p.date,
        number: p.number,
        categoryId: p.category_id,
        axisId: p.axis_id,
        band: p.band as Band,
        source: p.source as ScheduledPuzzle['source'],
      }),
    ),
    pinned: must(pins, 'pinned_puzzles').map((p) => ({ date: p.date, categoryId: p.category_id, axisId: p.axis_id })),
    pairs: must(pairs, 'category_axis_pairs').map((p) => ({
      categoryId: p.category_id,
      axisId: p.axis_id,
      playable: p.playable,
      difficulty: p.difficulty,
      band: p.band as Band,
    })),
    categories: must(categories, 'categories'),
    axisIds: must(axes, 'axes').map((a) => a.id),
    vetoes: must(vetoes, 'puzzle_vetoes').map((v) => ({ date: v.date, categoryId: v.category_id, axisId: v.axis_id })),
  };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const res = await handleSchedulePuzzles(
      {
        method: req.method,
        secret: req.headers.get('x-scheduler-secret'),
        token: bearerToken(req.headers.get('authorization')),
      },
      {
        now: () => Date.now(),
        schedulerSecret: Deno.env.get('SCHEDULER_SECRET') ?? '',
        getUser: (token) => getUser(admin, token),
        isAdmin: (userId) => isAdmin(admin, userId),
        loadInputs,
        apply: async (upserts, warnings) => {
          const { data, error } = await admin.rpc('scheduler_apply', { p_upserts: upserts, p_warnings: warnings });
          if (error) throw new Error(`scheduler_apply: ${error.message}`);
          return Number(data ?? 0);
        },
        plan: planSchedule,
        nonce: () => crypto.randomUUID(),
      },
    );
    return toResponse(res, cors);
  } catch (e) {
    // Details go to the function logs only; the response never echoes database/internal errors.
    console.error('schedule-puzzles error', e);
    return toResponse({ status: 500, body: { error: 'server_error', message: 'Something went wrong. Please try again.' } }, cors);
  }
});
