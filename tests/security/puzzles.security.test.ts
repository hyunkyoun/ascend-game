/**
 * Attack area 2: fetching past or future puzzles (and their categories / answer lists) without the
 * archive entitlement. Positive controls: live puzzles are readable; with 'archive' past puzzles
 * become readable (future still not); admins see future puzzles.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  type PuzzleRow,
  type PuzzleWorld,
  type TestUser,
  anonClient,
  cleanupUsers,
  createUser,
  dump,
  grantArchive,
  isDenied,
  puzzleWorld,
  rand,
  snapshotPuzzleStats,
  svc,
} from './helpers.ts';

let world: PuzzleWorld;
let past: PuzzleRow;
let future: PuzzleRow;
/** A category used ONLY by future puzzles (not by any live or past puzzle), if one exists. */
let futureOnlyCategory: string | undefined;
/** A category not used by any live puzzle (may be used by past/future ones). */
let notLiveCategory: string;
let user: TestUser;
let archiveUser: TestUser;
let expiredUser: TestUser;
let adminUser: TestUser;
let restoreStats: () => Promise<void>;

beforeAll(async () => {
  restoreStats = await snapshotPuzzleStats();
  world = await puzzleWorld();
  past = world.past[world.past.length - 1]!;
  const liveCats = new Set(world.live.map((p) => p.category_id));
  const pastCats = new Set(world.past.map((p) => p.category_id));
  const fo = world.future.find((p) => !liveCats.has(p.category_id) && !pastCats.has(p.category_id));
  futureOnlyCategory = fo?.category_id;
  future = fo ?? world.future.find((p) => !liveCats.has(p.category_id)) ?? world.future[0]!;
  notLiveCategory = world.future.concat(world.past).find((p) => !liveCats.has(p.category_id))!.category_id;
  expect(past && future, 'needs past and future puzzles').toBeTruthy();
  [user, archiveUser, expiredUser, adminUser] = await Promise.all([createUser(), createUser(), createUser(), createUser({ admin: true })]);
  await grantArchive(archiveUser.id);
  await grantArchive(expiredUser.id, new Date(Date.now() - 60_000).toISOString());
});

afterAll(async () => {
  await cleanupUsers();
  await restoreStats?.();
});

const liveIds = () => world.live.map((p) => p.id).sort();

function callers(): [string, () => SupabaseClient][] {
  return [
    ['anon', () => anonClient()],
    ['user', () => user.client],
    ['user with EXPIRED archive', () => expiredUser.client],
  ];
}

describe.each(callers())('as %s (no archive entitlement)', (_name, c) => {
  it('puzzles table returns exactly the live puzzles (all filters / counts)', async () => {
    const all = await c().from('puzzles').select('id');
    expect((all.data ?? []).map((r) => r.id).sort()).toEqual(liveIds());
    const cnt = await c().from('puzzles').select('id', { count: 'exact', head: true });
    expect(cnt.count).toBe(world.live.length);
    for (const p of [past, future]) {
      const byId = await c().from('puzzles').select('*').eq('id', p.id);
      expect(byId.data ?? []).toEqual([]);
      const byNum = await c().from('puzzles').select('*').eq('number', p.number);
      expect(byNum.data ?? []).toEqual([]);
    }
    const later = await c().from('puzzles').select('id').gt('date', world.windowEnd);
    expect(later.data ?? []).toEqual([]);
    const earlier = await c().from('puzzles').select('id').lt('date', world.windowStart);
    expect(earlier.data ?? []).toEqual([]);
  });

  it('get_today_puzzles returns only live puzzles', async () => {
    const { data, error } = await c().rpc('get_today_puzzles');
    expect(error).toBeNull();
    expect((data as { id: string }[]).map((r) => r.id).sort()).toEqual(liveIds());
  });

  it('get_puzzle_by_number: past -> locked, future == nonexistent (not_found)', async () => {
    const p = await c().rpc('get_puzzle_by_number', { n: past.number });
    expect(p.data).toEqual({ status: 'locked' });
    const f = await c().rpc('get_puzzle_by_number', { n: future.number });
    const none = await c().rpc('get_puzzle_by_number', { n: 999_999 });
    expect(f.data).toEqual({ status: 'not_found' });
    expect(f.data).toEqual(none.data);
    expect(dump(f.data)).not.toContain(future.id);
  });

  it('get_answer_list refuses past / future puzzles with the same error as a random id', async () => {
    const results = await Promise.all(
      [past.id, future.id, crypto.randomUUID()].map((id) => c().rpc('get_answer_list', { p_puzzle_id: id })),
    );
    for (const r of results) {
      expect(r.data).toBeNull();
      expect(r.error?.code).toBe('ASP01');
    }
    expect(results[0]!.error?.message).toBe(results[2]!.error?.message);
    expect(results[1]!.error?.message).toBe(results[2]!.error?.message);
  });

  it('categories / answer_lists expose only categories of live puzzles', async () => {
    const liveCats = [...new Set(world.live.map((p) => p.category_id))].sort();
    const cats = await c().from('categories').select('id');
    expect((cats.data ?? []).map((r) => r.id).sort()).toEqual(liveCats);
    const lists = await c().from('answer_lists').select('category_id, version');
    expect((lists.data ?? []).map((r) => r.category_id).sort()).toEqual(liveCats);
    for (const cat of [notLiveCategory, future.category_id].filter((x) => !liveCats.includes(x))) {
      const a = await c().from('answer_lists').select('items').eq('category_id', cat);
      expect(a.data ?? []).toEqual([]);
      const b = await c().from('categories').select('*').eq('id', cat);
      expect(b.data ?? []).toEqual([]);
    }
  });

  it('embeds through categories/answer_lists do not reveal non-live puzzles', async () => {
    const q1 = await c().from('categories').select('id, puzzles(id, date)');
    const q2 = await c().from('answer_lists').select('category_id, categories(id, puzzles(id, date))');
    const text = dump(q1.data) + dump(q2.data);
    expect(text).not.toContain(past.id);
    expect(text).not.toContain(future.id);
  });

  it('answer_list_versions / admin tables return nothing', async () => {
    for (const t of [
      'answer_list_versions',
      'pinned_puzzles',
      'category_axis_pairs',
      'scheduler_config',
      'scheduler_runs',
      'axes',
      'puzzle_stats',
      'rejected_answers',
      'puzzle_vetoes',
    ]) {
      const { data, error } = await c().from(t).select('*').limit(5);
      expect(error !== null || (data ?? []).length === 0, `${t}: ${dump(data).slice(0, 200)}`).toBe(true);
    }
  });

  it('can_read_* helpers answer false for past/future', async () => {
    const a = await c().rpc('can_read_puzzle', { p_puzzle_id: future.id });
    const b = await c().rpc('can_read_puzzle', { p_puzzle_id: past.id });
    expect([a.data, b.data]).toEqual([false, false]);
  });
});

describe('telemetry RPCs ignore non-live puzzles', () => {
  it('log_rejection on past/future puzzles writes nothing', async () => {
    const tag = `secprobe${rand(8)}`;
    for (const c of [anonClient(), user.client]) {
      for (const p of [past, future]) {
        const { error } = await c.rpc('log_rejection', {
          p_puzzle_id: p.id, p_input: tag, p_normalized: tag, p_reason: 'unknown', p_prev_form: null,
        });
        expect(error).toBeNull();
      }
    }
    const { data } = await svc.from('rejected_answers').select('id').eq('normalized', tag);
    expect(data ?? []).toEqual([]);
  });

  it('record_guest_play on past/future puzzles (and implausible scores on live) changes no stats', async () => {
    const ids = [past.id, future.id, world.live[0]!.id];
    const before = await svc.from('puzzle_stats').select('*').in('puzzle_id', ids);
    for (const p of [past, future]) await anonClient().rpc('record_guest_play', { p_puzzle_id: p.id, p_score: 100, p_altitude: 1 });
    await anonClient().rpc('record_guest_play', { p_puzzle_id: world.live[0]!.id, p_score: 2_000_000_000, p_altitude: 3 });
    await anonClient().rpc('record_guest_play', { p_puzzle_id: world.live[0]!.id, p_score: 10, p_altitude: 100_000 });
    await anonClient().rpc('record_guest_play', { p_puzzle_id: world.live[0]!.id, p_score: -5, p_altitude: 1 });
    const after = await svc.from('puzzle_stats').select('*').in('puzzle_id', ids);
    const norm = (rows: unknown) => dump((rows as { puzzle_id: string }[]).sort((a, b) => a.puzzle_id.localeCompare(b.puzzle_id)));
    expect(norm(after.data)).toBe(norm(before.data));
  });

  it('friends_today for a future puzzle is refused (ASP01)', async () => {
    const { error } = await user.client.rpc('friends_today', { p_puzzle_id: future.id });
    expect(error?.code).toBe('ASP01');
  });
});

describe('positive controls', () => {
  it('archive entitlement: past puzzles readable, future still not', async () => {
    const c = archiveUser.client;
    const byId = await c.from('puzzles').select('id').eq('id', past.id);
    expect((byId.data ?? []).map((r) => r.id)).toEqual([past.id]);
    const p = await c.rpc('get_puzzle_by_number', { n: past.number });
    expect(p.data).toMatchObject({ status: 'ok', mode: 'archive' });
    const al = await c.rpc('get_answer_list', { p_puzzle_id: past.id });
    expect(al.error).toBeNull();
    expect(Array.isArray((al.data as { items: unknown[] }).items)).toBe(true);

    const f = await c.rpc('get_puzzle_by_number', { n: future.number });
    expect(f.data).toEqual({ status: 'not_found' });
    const fl = await c.rpc('get_answer_list', { p_puzzle_id: future.id });
    expect(fl.error?.code).toBe('ASP01');
    const fr = await c.from('puzzles').select('id').gt('date', world.windowEnd);
    expect(fr.data ?? []).toEqual([]);
    const versions = await c.from('answer_list_versions').select('category_id').limit(1);
    expect(versions.data ?? []).toEqual([]);
  });

  it('archive entitlement: a category used only by future puzzles stays hidden', async ({ skip }) => {
    if (!futureOnlyCategory) skip();
    const a = await archiveUser.client.from('answer_lists').select('category_id').eq('category_id', futureOnlyCategory!);
    expect(a.data ?? []).toEqual([]);
    const b = await archiveUser.client.from('categories').select('id').eq('id', futureOnlyCategory!);
    expect(b.data ?? []).toEqual([]);
  });

  it('admins can see future puzzles and admin tables', async () => {
    const c = adminUser.client;
    const f = await c.rpc('get_puzzle_by_number', { n: future.number });
    expect(f.data).toMatchObject({ status: 'ok', mode: 'archive' });
    const fl = await c.rpc('get_answer_list', { p_puzzle_id: future.id });
    expect(fl.error).toBeNull();
    const rows = await c.from('puzzles').select('id').eq('id', future.id);
    expect((rows.data ?? []).length).toBe(1);
    const v = await c.from('answer_list_versions').select('category_id').limit(1);
    expect((v.data ?? []).length).toBe(1);
    const up = await c.rpc('admin_upcoming', { p_days: 5 });
    expect(up.error).toBeNull();
  });

  it('anon key with no session cannot use the archive even when calling with a user id', async () => {
    // get_puzzle_by_number has no user parameter; has_entitlement is not callable by clients
    const { error } = await anonClient().rpc('has_entitlement', { uid: archiveUser.id, ent: 'archive' });
    expect(isDenied(error)).toBe(true);
  });
});
