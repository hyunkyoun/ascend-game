// submit-result Edge Function (Deno). Thin wrapper: wires real I/O into handler.ts.
import { replayRun } from '../_shared/engine/index.ts';
import type { Item, Puzzle } from '../_shared/engine/types.ts';
import { bearerToken } from '../_shared/core.ts';
import { corsHeaders, readJson, toResponse } from '../_shared/http.ts';
import { createAdminClient, getUser } from '../_shared/supabaseAdmin.ts';
import { type InsertOutcome, type StoredResult, handleSubmitResult } from './handler.ts';

const admin = createAdminClient();
const RESULT_COLUMNS = 'id, user_id, puzzle_id, mode, score, altitude, best_combo, chain, started_at, ended_at, created_at';

async function loadPuzzle(puzzleId: string): Promise<Puzzle | null> {
  const { data: p, error } = await admin
    .from('puzzles')
    .select('id, number, date, axis_id, category_id')
    .eq('id', puzzleId)
    .maybeSingle();
  if (error) throw new Error(`load puzzle: ${error.message}`);
  if (!p) return null;
  const [{ data: c, error: ce }, { data: list, error: le }] = await Promise.all([
    admin.from('categories').select('id, name, item_count, available_fields, tags').eq('id', p.category_id).single(),
    admin.from('answer_lists').select('items').eq('category_id', p.category_id).single(),
  ]);
  if (ce || le || !c || !list) throw new Error(`load category ${p.category_id}: ${(ce ?? le)?.message ?? 'missing'}`);
  return {
    id: p.id,
    number: p.number,
    date: p.date,
    axisId: p.axis_id,
    category: { ...c, items: list.items as Item[] },
  };
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const res = await handleSubmitResult(
      { method: req.method, token: bearerToken(req.headers.get('authorization')), body: await readJson(req) },
      {
        now: () => Date.now(),
        getUser: (token) => getUser(admin, token),
        loadPuzzle,
        hasEntitlement: async (userId, ent) => {
          const { data, error } = await admin.rpc('has_entitlement', { uid: userId, ent });
          if (error) throw new Error(`has_entitlement: ${error.message}`);
          return data === true;
        },
        insertResult: async (row): Promise<InsertOutcome> => {
          const { data, error } = await admin.from('results').insert(row).select(RESULT_COLUMNS).single();
          if (!error) return { ok: true, row: data as StoredResult };
          if (error.code === '23505') {
            const { data: existing } = await admin
              .from('results')
              .select(RESULT_COLUMNS)
              .eq('user_id', row.user_id)
              .eq('puzzle_id', row.puzzle_id)
              .eq('mode', 'daily')
              .maybeSingle();
            return { ok: false, conflict: true, existing: (existing as StoredResult | null) ?? null };
          }
          throw new Error(`insert result: ${error.message}`);
        },
        claimGuestStreak: async (userId, puzzleId, streak, maxStreak) => {
          const { error } = await admin.rpc('claim_guest_streak', {
            p_user: userId,
            p_puzzle_id: puzzleId,
            p_streak: streak,
            p_max_streak: maxStreak,
          });
          if (error) console.error('claim_guest_streak failed', error.message);
        },
        getProfileStats: async (userId) => {
          const { data } = await admin
            .from('profiles')
            .select('streak, max_streak, games_played, best_score, last_daily_number')
            .eq('id', userId)
            .maybeSingle();
          return data ?? null;
        },
        replay: (puzzle, attempts) => replayRun(puzzle, attempts),
      },
    );
    return toResponse(res, cors);
  } catch (e) {
    console.error('submit-result error', e);
    return toResponse({ status: 500, body: { error: 'server_error', message: 'Something went wrong. Please try again.' } }, cors);
  }
});
