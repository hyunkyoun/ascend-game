// submit-result Edge Function (Deno). Thin wrapper: wires real I/O into handler.ts.
import { replayRun } from '../_shared/engine/index.ts';
import type { Item, Puzzle } from '../_shared/engine/types.ts';
import { bearerToken } from '../_shared/core.ts';
import { corsHeaders, toResponse } from '../_shared/http.ts';
import { createAdminClient, getUser } from '../_shared/supabaseAdmin.ts';
import { type InsertOutcome, LIMITS, type LoadedPuzzle, type StoredResult, handleSubmitResult } from './handler.ts';

const admin = createAdminClient();
const RESULT_COLUMNS = 'id, user_id, puzzle_id, mode, score, altitude, best_combo, chain, started_at, ended_at, created_at';

async function loadPuzzle(puzzleId: string, clientVersion: number | null): Promise<LoadedPuzzle | null> {
  const { data: p, error } = await admin
    .from('puzzles')
    .select('id, number, date, axis_id, category_id')
    .eq('id', puzzleId)
    .maybeSingle();
  if (error) throw new Error(`load puzzle: ${error.message}`);
  if (!p) return null;
  const [{ data: c, error: ce }, { data: current, error: le }, { data: versioned, error: ve }] = await Promise.all([
    admin.from('categories').select('id, name, item_count, available_fields, tags').eq('id', p.category_id).single(),
    admin.from('answer_lists').select('items, version').eq('category_id', p.category_id).single(),
    clientVersion === null
      ? Promise.resolve({ data: null, error: null })
      : admin
          .from('answer_list_versions')
          .select('items, version')
          .eq('category_id', p.category_id)
          .eq('version', clientVersion)
          .maybeSingle(),
  ]);
  if (ce || le || !c || !current) throw new Error(`load category ${p.category_id}: ${(ce ?? le)?.message ?? 'missing'}`);
  if (ve) throw new Error(`load answer list version: ${ve.message}`);
  const list = (versioned as { items: unknown; version: number } | null) ?? current;
  const items = list.items as Item[];
  const puzzle: Puzzle = {
    id: p.id,
    number: p.number,
    date: p.date,
    axisId: p.axis_id,
    category: { ...c, item_count: items.length, items },
  };
  return { puzzle, listVersion: list.version };
}

/** Reads the body with a size cap; oversized bodies are reported by size and not parsed. */
async function readBody(req: Request): Promise<{ bytes: number; body: unknown }> {
  const declared = Number(req.headers.get('content-length') ?? '0');
  if (declared > LIMITS.maxBodyBytes) return { bytes: declared, body: undefined };
  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > LIMITS.maxBodyBytes) return { bytes: buf.byteLength, body: undefined };
  try {
    return { bytes: buf.byteLength, body: buf.byteLength ? JSON.parse(new TextDecoder().decode(buf)) : undefined };
  } catch {
    return { bytes: buf.byteLength, body: undefined };
  }
}

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const { bytes, body } = await readBody(req);
    const res = await handleSubmitResult(
      { method: req.method, token: bearerToken(req.headers.get('authorization')), bodyBytes: bytes, body },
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
          if (error.code === 'ASX02') return { ok: false, notLive: true };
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
        log: (message, extra) => console.warn(message, extra ?? ''),
      },
    );
    return toResponse(res, cors);
  } catch (e) {
    console.error('submit-result error', e);
    return toResponse({ status: 500, body: { error: 'server_error', message: 'Something went wrong. Please try again.' } }, cors);
  }
});
