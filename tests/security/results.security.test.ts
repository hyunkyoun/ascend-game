/**
 * Results integrity: direct writes to `results`, submit-result for non-live / future puzzles,
 * mode spoofing, forged / oversized attempts, client-supplied scores, guest-streak inflation.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANON_KEY,
  type PuzzleRow,
  type PuzzleWorld,
  type TestUser,
  anonClient,
  callFn,
  cleanupUsers,
  createUser,
  finishedRun,
  isDenied,
  play,
  puzzleWorld,
  snapshotPuzzleStats,
  svc,
  validFirstAnswer,
} from './helpers.ts';

let world: PuzzleWorld;
let live: PuzzleRow;
let past: PuzzleRow;
let future: PuzzleRow;
let user: TestUser; // has not played anything
let victim: TestUser; // has a stored daily result
let victimResult: { id: string; score: number };
let answer: string;
let restoreStats: () => Promise<void>;

beforeAll(async () => {
  restoreStats = await snapshotPuzzleStats();
  world = await puzzleWorld();
  live = world.live[world.live.length - 1]!;
  past = world.past[world.past.length - 1]!;
  future = world.future[0]!;
  [user, victim] = await Promise.all([createUser(), createUser()]);
  victimResult = await play(victim, live);
  answer = await validFirstAnswer(live);
});

afterAll(async () => {
  await cleanupUsers();
  await restoreStats?.();
});

async function ownResults(u: TestUser) {
  const { data } = await svc.from('results').select('id, puzzle_id, mode, score, altitude').eq('user_id', u.id);
  return data ?? [];
}

describe('direct table writes', () => {
  const row = () => ({
    user_id: user.id,
    puzzle_id: live.id,
    mode: 'daily',
    score: 999_999,
    altitude: 500,
    best_combo: 0,
    chain: [],
    attempts: [],
    started_at: new Date(Date.now() - 60_000).toISOString(),
    ended_at: new Date().toISOString(),
  });

  it('insert / upsert into results as user and anon are denied', async () => {
    for (const c of [user.client, anonClient()]) {
      const ins = await c.from('results').insert(row());
      expect(isDenied(ins.error), JSON.stringify(ins.error)).toBe(true);
      const ups = await c.from('results').upsert(row());
      expect(isDenied(ups.error)).toBe(true);
    }
    expect(await ownResults(user)).toEqual([]);
  });

  it('update / delete of someone else\'s (and own) result rows are denied', async () => {
    const upd = await victim.client.from('results').update({ score: 1_000_000 }).eq('id', victimResult.id);
    expect(isDenied(upd.error)).toBe(true);
    const del = await victim.client.from('results').delete().eq('id', victimResult.id);
    expect(isDenied(del.error)).toBe(true);
    const upd2 = await user.client.from('results').update({ score: 0 }).eq('id', victimResult.id);
    expect(isDenied(upd2.error) || (upd2.data ?? []).length === 0).toBe(true);
    const { data } = await svc.from('results').select('score').eq('id', victimResult.id).single();
    expect(data?.score).toBe(victimResult.score);
  });

  it('puzzle_stats / profiles stats cannot be written directly', async () => {
    const ps = await user.client.from('puzzle_stats').update({ plays: 0 }).eq('puzzle_id', live.id);
    expect(isDenied(ps.error)).toBe(true);
    const ins = await user.client.from('puzzle_stats').insert({ puzzle_id: future.id, plays: 1 });
    expect(isDenied(ins.error)).toBe(true);
  });
});

describe('submit-result access rules', () => {
  const submit = (u: TestUser | null, body: unknown, token?: string) =>
    callFn('submit-result', { token: token ?? u?.token ?? null, body });

  it('no token / anon key / garbage -> 401', async () => {
    for (const tok of [null, ANON_KEY, 'x.y.z']) {
      const r = await submit(null, finishedRun(live.id, answer), tok as string | undefined);
      expect(r.status).toBe(401);
    }
  });

  it('daily result for a past puzzle -> 403 puzzle_not_live', async () => {
    const r = await submit(user, finishedRun(past.id, await validFirstAnswer(past)));
    expect([r.status, r.body.error]).toEqual([403, 'puzzle_not_live']);
  });

  it('future puzzle (daily or archive) -> 404 identical to a random id', async () => {
    const f1 = await submit(user, finishedRun(future.id, 'x'));
    const f2 = await submit(user, finishedRun(future.id, 'x', 'archive'));
    const rnd = await submit(user, finishedRun(crypto.randomUUID(), 'x'));
    expect(f1.status).toBe(404);
    expect(f1.text).toBe(rnd.text);
    expect(f2.text).toBe(rnd.text);
  });

  it('archive mode without the entitlement -> 403 archive_locked', async () => {
    const r = await submit(user, finishedRun(past.id, await validFirstAnswer(past), 'archive'));
    expect([r.status, r.body.error]).toEqual([403, 'archive_locked']);
  });

  it('archive mode on a live puzzle (to dodge the one-daily rule) -> 400 invalid_mode', async () => {
    const r = await submit(victim, finishedRun(live.id, answer, 'archive'));
    expect([r.status, r.body.error]).toEqual([400, 'invalid_mode']);
  });

  it('mode spoofing with other strings is refused', async () => {
    for (const mode of ['Daily', 'ARCHIVE', 'practice', '', null, 1]) {
      const r = await submit(user, { ...finishedRun(live.id, answer), mode });
      expect(r.status, String(mode)).toBe(400);
    }
  });

  it('nothing was stored for the attacker', async () => {
    expect(await ownResults(user)).toEqual([]);
  });
});

describe('forged / oversized attempts', () => {
  const submit = (body: unknown) => callFn('submit-result', { token: user.token, body });
  const base = () => finishedRun(live.id, answer);

  it.each([
    ['too many attempts', () => ({ ...base(), attempts: Array.from({ length: 401 }, (_, i) => ({ input: `x${i}`, atMs: i })) })],
    ['input > 100 chars', () => ({ ...base(), attempts: [{ input: 'a'.repeat(101), atMs: 1000 }] })],
    ['blank input', () => ({ ...base(), attempts: [{ input: '   ', atMs: 1000 }] })],
    ['unsorted atMs', () => ({ ...base(), attempts: [{ input: answer, atMs: 2000 }, { input: 'zzz', atMs: 1000 }] })],
    ['negative atMs', () => ({ ...base(), attempts: [{ input: answer, atMs: -5 }] })],
    ['huge atMs', () => ({ ...base(), attempts: [{ input: answer, atMs: 3_000_000 }] })],
    ['NaN-ish atMs', () => ({ ...base(), attempts: [{ input: answer, atMs: '1000' }] })],
    ['attempts not an array', () => ({ ...base(), attempts: { 0: { input: answer, atMs: 1 } } })],
    ['startedAt in the future', () => ({ ...base(), startedAt: new Date(Date.now() + 3_600_000).toISOString() })],
    ['startedAt too old', () => ({ ...base(), startedAt: new Date(Date.now() - 40 * 3_600_000).toISOString() })],
    ['run not finished yet', () => ({ ...base(), startedAt: new Date().toISOString(), attempts: [] })],
    ['attempts later than elapsed time', () => ({ ...base(), startedAt: new Date(Date.now() - 2_000).toISOString(), attempts: [{ input: answer, atMs: 20_000 }] })],
    ['startedAt garbage', () => ({ ...base(), startedAt: 'yesterday' })],
    ['puzzleId not a uuid', () => ({ ...base(), puzzleId: `${live.id}' or 1=1--` })],
    ['negative listVersion', () => ({ ...base(), listVersion: -1 })],
    ['body is an array', () => [base()]],
  ] as [string, () => unknown][])('%s -> 400', async (_name, body) => {
    const r = await submit(body());
    expect(r.status, r.text).toBe(400);
  });

  it('body > 256 KB -> 400 payload_too_large', async () => {
    const r = await callFn('submit-result', {
      token: user.token,
      rawBody: JSON.stringify({ ...base(), pad: 'x'.repeat(300 * 1024) }),
    });
    expect([r.status, r.body.error]).toEqual([400, 'payload_too_large']);
  });

  it('nothing was stored', async () => {
    expect(await ownResults(user)).toEqual([]);
  });
});

describe('client-supplied values are never trusted', () => {
  it('score/altitude/user_id/chain fields in the body are ignored; the server replays', async () => {
    const attacker = await createUser();
    const r = await callFn('submit-result', {
      token: attacker.token,
      body: {
        ...finishedRun(live.id, answer),
        score: 9_999_999,
        altitude: 500,
        user_id: victim.id,
        userId: victim.id,
        chain: Array.from({ length: 50 }, () => ({ name: 'x' })),
        result: { score: 9_999_999 },
      },
    });
    expect(r.status).toBe(200);
    expect(r.body.result.altitude).toBe(1);
    expect(r.body.result.score).toBeLessThan(1000);
    const rows = await ownResults(attacker);
    expect(rows.length).toBe(1);
    expect(rows[0]!.altitude).toBe(1);
    // victim's stored row untouched, no second row for the victim
    expect((await ownResults(victim)).map((x) => x.id)).toEqual([victimResult.id]);
  });

  it('a second daily submit returns 409 with the stored result and changes nothing', async () => {
    const r = await callFn('submit-result', {
      token: victim.token,
      body: { ...finishedRun(live.id, answer), attempts: [{ input: answer, atMs: 500 }] },
    });
    expect(r.status).toBe(409);
    expect(r.body.result.id).toBe(victimResult.id);
    expect((await ownResults(victim)).length).toBe(1);
  });

  it('concurrent duplicate daily submits store exactly one row', async () => {
    const racer = await createUser();
    const res = await Promise.all(Array.from({ length: 8 }, () => callFn('submit-result', { token: racer.token, body: finishedRun(live.id, answer) })));
    expect(res.filter((r) => r.status === 200).length).toBe(1);
    expect(res.filter((r) => r.status === 409).length).toBe(7);
    expect((await ownResults(racer)).length).toBe(1);
  });

  it('claim with a huge guest streak is capped at the puzzle number', async () => {
    const claimer = await createUser();
    const r = await callFn('submit-result', {
      token: claimer.token,
      body: { ...finishedRun(live.id, answer), claim: true, guestStreak: { streak: 1_000_000, maxStreak: 2_000_000_000 } },
    });
    expect(r.status).toBe(200);
    const { data } = await svc.from('profiles').select('streak, max_streak').eq('id', claimer.id).single();
    expect(data!.streak).toBeLessThanOrEqual(live.number);
    expect(data!.max_streak).toBeLessThanOrEqual(live.number);
  });

  it('a guest streak claim on an account that already has games is ignored', async () => {
    // victim already played `live`; play the other live puzzle (if any) with a claim
    const other = world.live.find((p) => p.id !== live.id);
    const veteran = await createUser();
    await play(veteran, live);
    const target = other ?? live;
    const r = await callFn('submit-result', {
      token: veteran.token,
      body: { ...finishedRun(target.id, await validFirstAnswer(target)), claim: true, guestStreak: { streak: 25, maxStreak: 25 } },
    });
    expect([200, 409]).toContain(r.status);
    const { data } = await svc.from('profiles').select('streak, max_streak').eq('id', veteran.id).single();
    expect(data!.max_streak).toBeLessThanOrEqual(2);
  });

  it('an unknown listVersion falls back to the current list (no crash, no error leak)', async () => {
    const u = await createUser();
    const r = await callFn('submit-result', { token: u.token, body: { ...finishedRun(live.id, answer), listVersion: 2_147_483_647 } });
    expect(r.status).toBe(200);
  });
});
