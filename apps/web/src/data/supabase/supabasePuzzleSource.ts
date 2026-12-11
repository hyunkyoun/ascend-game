import type { SupabaseClient } from '@supabase/supabase-js';
import type { CategoryMeta, Item, Puzzle, PuzzleMode } from '@ascend/engine';
import type { PuzzleCalendar, PuzzleLoadResult, PuzzleSelector, PuzzleSource } from '../types.ts';
import { isNetworkError, type PgError } from './errors.ts';

interface PuzzleRow {
  id: string;
  number: number;
  date: string;
  axis_id: string;
  category: CategoryMeta;
}

type ByNumber = { status: 'ok'; mode: PuzzleMode; puzzle: PuzzleRow } | { status: 'locked' } | { status: 'not_found' };

export interface AnswerList {
  items: Item[];
  version: number | undefined;
}

/**
 * get_answer_list returns `{ items, version }` (API.md); older stacks returned a bare `Item[]`,
 * with the version in `answer_lists.version`. Accepts both.
 */
export function parseAnswerList(data: unknown): { items: Item[]; version: number | undefined } | null {
  if (Array.isArray(data)) return { items: data as Item[], version: undefined };
  if (data && typeof data === 'object' && Array.isArray((data as { items?: unknown }).items)) {
    const v = (data as { version?: unknown }).version;
    return { items: (data as { items: Item[] }).items, version: typeof v === 'number' ? v : undefined };
  }
  return null;
}

/** Today's row: the live puzzle for the local date, else the latest one not after it. */
export function pickTodayRow<T extends { date: string }>(rows: T[], localDate: string): T | null {
  const exact = rows.find((r) => r.date === localDate);
  if (exact) return exact;
  const earlier = rows.filter((r) => r.date <= localDate).sort((a, b) => (a.date < b.date ? 1 : -1));
  return earlier[0] ?? null;
}

class Offline extends Error {}

export function createSupabasePuzzleSource(sb: SupabaseClient, calendar: PuzzleCalendar): PuzzleSource {
  const lists = new Map<string, AnswerList>();

  const check = (error: PgError | null): void => {
    if (error && isNetworkError(error)) throw new Offline();
  };

  async function answerList(row: PuzzleRow): Promise<AnswerList | null> {
    const cached = lists.get(row.id);
    if (cached) return cached;
    const { data, error } = await sb.rpc('get_answer_list', { p_puzzle_id: row.id });
    check(error);
    if (error) return null;
    const parsed = parseAnswerList(data);
    if (!parsed) return null;
    let version = parsed.version;
    if (version === undefined) {
      const v = await sb.from('answer_lists').select('version').eq('category_id', row.category.id).maybeSingle();
      check(v.error);
      if (typeof v.data?.version === 'number') version = v.data.version;
    }
    const list = { items: parsed.items, version };
    lists.set(row.id, list);
    return list;
  }

  async function build(row: PuzzleRow, mode: PuzzleMode): Promise<PuzzleLoadResult> {
    const list = await answerList(row);
    if (!list) return { ok: false, reason: 'not-found' };
    const puzzle: Puzzle = {
      id: row.id,
      number: row.number,
      date: row.date,
      axisId: row.axis_id,
      category: { ...row.category, items: list.items },
    };
    const preview = row.date > calendar.today();
    return { ok: true, puzzle, mode, ...(list.version !== undefined ? { listVersion: list.version } : {}), ...(preview ? { preview } : {}) };
  }

  return {
    calendar,
    async loadPuzzle(selector: PuzzleSelector): Promise<PuzzleLoadResult> {
      try {
        if (selector.kind === 'today') {
          const { data, error } = await sb.rpc('get_today_puzzles');
          check(error);
          if (error || !Array.isArray(data)) return { ok: false, reason: 'offline' };
          const row = pickTodayRow(data as PuzzleRow[], calendar.today());
          return row ? await build(row, 'daily') : { ok: false, reason: 'not-found' };
        }
        if (!Number.isSafeInteger(selector.number) || selector.number < 1) return { ok: false, reason: 'not-found' };
        const { data, error } = await sb.rpc('get_puzzle_by_number', { n: selector.number });
        check(error);
        if (error) return { ok: false, reason: 'offline' };
        const res = data as ByNumber | null;
        if (res?.status === 'ok') return await build(res.puzzle, res.mode);
        if (res?.status === 'locked') return { ok: false, reason: 'archive-locked' };
        return { ok: false, reason: 'not-found' };
      } catch (err) {
        if (err instanceof Offline || err instanceof TypeError) return { ok: false, reason: 'offline' };
        throw err;
      }
    },
  };
}
