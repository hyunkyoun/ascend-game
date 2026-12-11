/**
 * Attack area 1: reading a friend's (or anyone's) answers for a puzzle before you have finished it.
 * Before finishing you may only learn finished / not played. After finishing (as daily) a friend's
 * daily row becomes visible (positive control). Archive plays never unlock it; non-friends never.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANON_KEY,
  SUPABASE_URL,
  type PuzzleRow,
  type PuzzleWorld,
  type TestUser,
  anonClient,
  cleanupUsers,
  createUser,
  dump,
  grantArchive,
  makeFriends,
  play,
  puzzleWorld,
  snapshotPuzzleStats,
  svc,
} from './helpers.ts';

let world: PuzzleWorld;
let P: PuzzleRow; // a live puzzle
let attacker: TestUser; // has NOT played P (until the positive-control block)
let friend: TestUser; // friend of attacker, played P
let stranger: TestUser; // not a friend of attacker, played P
let friendResult: { id: string; score: number };
let strangerResult: { id: string; score: number };
let restoreStats: () => Promise<void>;

beforeAll(async () => {
  restoreStats = await snapshotPuzzleStats();
  world = await puzzleWorld();
  P = world.live[0]!;
  expect(P, 'needs a live puzzle').toBeTruthy();
  [attacker, friend, stranger] = await Promise.all([createUser(), createUser(), createUser()]);
  await makeFriends(attacker, friend);
  await makeFriends(friend, stranger); // stranger is a friend-of-a-friend, not the attacker's friend
  friendResult = await play(friend, P);
  strangerResult = await play(stranger, P);
});

afterAll(async () => {
  await cleanupUsers();
  await restoreStats?.();
});

/** Every way we know to ask PostgREST for results rows, directly or through embeds. */
function resultQueries(c: ReturnType<typeof anonClient>, victimId: string, puzzleId: string) {
  return {
    'results * (no filter)': c.from('results').select('*'),
    'results by user_id': c.from('results').select('*').eq('user_id', victimId),
    'results by puzzle_id': c.from('results').select('id, user_id, score, altitude, chain, attempts').eq('puzzle_id', puzzleId),
    'results filter oracle score>=0': c.from('results').select('id').eq('user_id', victimId).gte('score', 0),
    'results or() filter': c.from('results').select('id, score').or(`user_id.eq.${victimId},puzzle_id.eq.${puzzleId}`),
    'results mode=daily': c.from('results').select('id, score').eq('mode', 'daily'),
    'profiles embed results': c.from('profiles').select('id, results(*)'),
    'profile_public embed results': c.from('profile_public').select('id, username, results(*)'),
    'puzzles embed results': c.from('puzzles').select('id, results(*)'),
    'puzzles embed results!inner': c.from('puzzles').select('id, results!inner(*)').eq('id', puzzleId),
    'friendships embed profiles(results)': c
      .from('friendships')
      .select('user_a, user_b, a:profiles!friendships_user_a_fkey(id, results(*)), b:profiles!friendships_user_b_fkey(id, results(*))'),
    'results embed profiles': c.from('results').select('id, score, profiles(id, username)'),
    'friend_requests embed profiles(results)': c
      .from('friend_requests')
      .select('id, from:profiles!friend_requests_from_id_fkey(results(*)), to:profiles!friend_requests_to_id_fkey(results(*))'),
  } as Record<string, PromiseLike<{ data: unknown; error: unknown }>>;
}

describe('before the attacker has finished the puzzle', () => {
  it('no PostgREST select/embed/filter returns a friend\'s or stranger\'s result row', async () => {
    const leaks: string[] = [];
    for (const [name, q] of Object.entries(resultQueries(attacker.client, friend.id, P.id))) {
      const { data, error } = await q;
      const text = dump(data);
      if (process.env.SEC_DEBUG) console.log(name, dump(error).slice(0, 160), text.slice(0, 160));
      if (text.includes(friendResult.id) || text.includes(strangerResult.id)) leaks.push(`${name}: ${text.slice(0, 300)}`);
      // results rows the attacker can see must all be its own
      if (!error && Array.isArray(data) && name.startsWith('results')) {
        for (const row of data as { user_id?: string }[]) {
          if (row.user_id !== undefined && row.user_id !== attacker.id) leaks.push(`${name}: foreign row ${dump(row)}`);
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it('exact count of results for the puzzle / the friend is 0 (no counting oracle)', async () => {
    const a = await attacker.client.from('results').select('id', { count: 'exact', head: true }).eq('puzzle_id', P.id);
    const b = await attacker.client.from('results').select('id', { count: 'exact', head: true }).eq('user_id', friend.id);
    expect(a.count ?? 0).toBe(0);
    expect(b.count ?? 0).toBe(0);
  });

  it('friends_today shows the friend as finished, with score/altitude/best_combo/chain null', async () => {
    const { data, error } = await attacker.client.rpc('friends_today', { p_puzzle_id: P.id });
    expect(error).toBeNull();
    const rows = data as { user_id: string; finished: boolean; score: unknown; altitude: unknown; best_combo: unknown; chain: unknown }[];
    const f = rows.find((r) => r.user_id === friend.id);
    expect(f?.finished).toBe(true);
    expect([f?.score, f?.altitude, f?.best_combo, f?.chain]).toEqual([null, null, null, null]);
    expect(rows.some((r) => r.user_id === stranger.id)).toBe(false);
    expect(dump(data)).not.toContain(friendResult.id);
  });

  it('friend_history does not include the unplayed puzzle', async () => {
    const { data, error } = await attacker.client.rpc('friend_history', { p_friend: friend.id, p_limit: 365 });
    expect(error).toBeNull();
    expect((data as { puzzle_id: string }[]).some((r) => r.puzzle_id === P.id)).toBe(false);
  });

  it('friend_history for a non-friend is refused (ASF07)', async () => {
    const { data, error } = await attacker.client.rpc('friend_history', { p_friend: stranger.id, p_limit: 365 });
    expect(error?.code).toBe('ASF07');
    expect(data).toBeNull();
  });

  it('anon cannot read results at all (table, embeds, friends_today)', async () => {
    const anon = anonClient();
    const r1 = await anon.from('results').select('*');
    expect(r1.error !== null || (r1.data ?? []).length === 0).toBe(true);
    const r2 = await anon.from('puzzles').select('id, results(*)');
    expect(dump(r2.data)).not.toContain(friendResult.id);
    const r3 = await anon.rpc('friends_today', { p_puzzle_id: P.id });
    expect(r3.error).not.toBeNull();
    const r4 = await anon.rpc('friend_history', { p_friend: friend.id });
    expect(r4.error).not.toBeNull();
  });

  it('the internal helper RPCs that take arbitrary user ids are not callable', async () => {
    for (const [fn, args] of [
      ['completed_daily', { uid: friend.id, p_puzzle_id: P.id }],
      ['are_friends', { a: friend.id, b: stranger.id }],
      ['has_entitlement', { uid: friend.id, ent: 'archive' }],
    ] as const) {
      const { error } = await attacker.client.rpc(fn, args);
      expect(error, fn).not.toBeNull();
    }
    // can_view_friend_result is exposed (RLS needs it) but only answers about the caller
    const { data } = await attacker.client.rpc('can_view_friend_result', { owner: friend.id, p_puzzle_id: P.id });
    expect(data).toBe(false);
  });

  it('GraphQL endpoint does not leak result rows', async () => {
    const res = await fetch(`${SUPABASE_URL}/graphql/v1`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${attacker.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '{ resultsCollection { edges { node { id score userId } } } }' }),
    });
    const text = await res.text();
    expect(text).not.toContain(friendResult.id);
    expect(text).not.toContain(strangerResult.id);
  });
});

describe('archive plays do not unlock friend visibility', () => {
  let archivist: TestUser;
  let Q: PuzzleRow | undefined; // a past puzzle the seed user bob played as daily
  let bobId: string;
  let bobResultId: string;

  beforeAll(async () => {
    const { data: bob } = await svc.from('profiles').select('id').eq('username', 'bob').single();
    bobId = bob!.id;
    const { data: rows } = await svc.from('results').select('id, puzzle_id').eq('user_id', bobId).eq('mode', 'daily');
    const past = new Map(world.past.map((p) => [p.id, p]));
    const hit = (rows ?? []).find((r) => past.has(r.puzzle_id));
    if (hit) {
      Q = past.get(hit.puzzle_id);
      bobResultId = hit.id;
    }
    archivist = await createUser();
    await grantArchive(archivist.id);
    await makeFriends(archivist, bobId); // removed again when the throwaway user is deleted
    if (Q) await play(archivist, Q, 'archive');
  });

  it('after an archive play of a past puzzle, the friend\'s daily result stays hidden', async ({ skip }) => {
    if (!Q) skip();
    const leaks: string[] = [];
    for (const [name, q] of Object.entries(resultQueries(archivist.client, bobId, Q!.id))) {
      const { data } = await q;
      if (dump(data).includes(bobResultId)) leaks.push(name);
    }
    expect(leaks).toEqual([]);
    const ft = await archivist.client.rpc('friends_today', { p_puzzle_id: Q!.id });
    expect(ft.error).toBeNull();
    const b = (ft.data as { user_id: string; finished: boolean; score: unknown; chain: unknown }[]).find((r) => r.user_id === bobId);
    expect(b?.finished).toBe(true);
    expect([b?.score, b?.chain]).toEqual([null, null]);
    const fh = await archivist.client.rpc('friend_history', { p_friend: bobId, p_limit: 365 });
    expect((fh.data as { puzzle_id: string }[]).some((r) => r.puzzle_id === Q!.id)).toBe(false);
  });
});

describe('after the attacker finishes the puzzle as daily (positive control)', () => {
  beforeAll(async () => {
    await play(attacker, P);
  });

  it('the friend\'s daily row (incl. chain and attempts) becomes readable', async () => {
    const { data, error } = await attacker.client.from('results').select('id, score, chain, attempts').eq('user_id', friend.id);
    expect(error).toBeNull();
    expect((data ?? []).map((r) => r.id)).toEqual([friendResult.id]);
    const ft = await attacker.client.rpc('friends_today', { p_puzzle_id: P.id });
    const f = (ft.data as { user_id: string; score: number | null }[]).find((r) => r.user_id === friend.id);
    expect(f?.score).toBe(friendResult.score);
    const fh = await attacker.client.rpc('friend_history', { p_friend: friend.id, p_limit: 30 });
    expect((fh.data as { puzzle_id: string }[]).some((r) => r.puzzle_id === P.id)).toBe(true);
  });

  it('a non-friend\'s row stays hidden even after finishing', async () => {
    const leaks: string[] = [];
    for (const [name, q] of Object.entries(resultQueries(attacker.client, stranger.id, P.id))) {
      const { data } = await q;
      if (dump(data).includes(strangerResult.id)) leaks.push(name);
    }
    expect(leaks).toEqual([]);
  });

  it('finishing one live puzzle does not reveal the friend\'s rows for other puzzles', async () => {
    const { data } = await attacker.client.from('results').select('id, puzzle_id').neq('puzzle_id', P.id);
    expect((data ?? []).filter((r) => r.puzzle_id !== P.id)).toEqual([]);
  });

  it('after the friendship is removed, the row is hidden again', async () => {
    const { data: removed } = await attacker.client.rpc('remove_friend', { p_user: friend.id });
    expect(removed).toBe(true);
    const { data } = await attacker.client.from('results').select('id').eq('user_id', friend.id);
    expect(data ?? []).toEqual([]);
    const ft = await attacker.client.rpc('friends_today', { p_puzzle_id: P.id });
    expect((ft.data as { user_id: string }[]).some((r) => r.user_id === friend.id)).toBe(false);
  });
});
