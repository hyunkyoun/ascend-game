import { describe, expect, it, vi } from 'vitest';
import type { Attempt, ChainEntry, Puzzle, RunState } from '../_shared/engine/types.ts';
import { InvalidAttemptsError, replayRun } from '../_shared/engine/index.ts';
import { type InsertOutcome, type NewResultRow, type StoredResult, type SubmitDeps, handleSubmitResult } from './handler.ts';

// Most tests use a small fake replay with the engine's timer semantics (so they don't depend on
// matching/scoring details); one block at the end runs the real engine (synced into _shared): start at 0 with 20s, +5s per accepted answer,
// -1s per rejection; an attempt at/after the deadline ends the run and is discarded.
function fakeReplay(puzzle: Puzzle, attempts: Attempt[]): RunState {
  let deadline = 20_000;
  const chain: ChainEntry[] = [];
  const recorded: Attempt[] = [];
  const used = new Set<string>();
  let score = 0;
  for (const a of attempts) {
    if (a.atMs >= deadline) break;
    recorded.push(a);
    const item = puzzle.category.items.find((i) => i.name.toLowerCase() === a.input.trim().toLowerCase());
    if (item && !used.has(item.id)) {
      used.add(item.id);
      const base = 100 + 10 * chain.length;
      chain.push({ itemId: item.id, form: item.name, typed: a.input, atMs: a.atMs, tight: false, points: { base, tight: 0, comboMultiplier: 0, speed: 0, total: base } });
      score += base;
      deadline += 5_000;
    } else {
      deadline -= 1_000;
      if (a.atMs >= deadline) break;
    }
  }
  return {
    status: 'ended', startedAt: 0, deadline, chain, attempts: recorded, usedItemIds: used, score,
    comboStreak: 0, bestComboStreak: 2, wrongCount: 0, eventSeq: 0, lastEvent: { kind: 'ended' },
  };
}

const NOW = Date.parse('2027-02-01T12:00:00Z'); // live window: 2027-02-01 .. 2027-02-02
const USER = { id: 'u-1', email: 'alice@ascend.test', isAnonymous: false };
const PUZZLE_ID = '00000000-0000-4000-8000-000000000001';
const PAST_ID = '00000000-0000-4000-8000-000000000002';
const FUTURE_ID = '00000000-0000-4000-8000-000000000003';

const category = {
  id: 'test-animals', name: 'Animals', item_count: 3, available_fields: [], tags: ['nature'],
  items: [{ id: 'a1', name: 'Aardvark', aliases: [] }, { id: 'a3', name: 'Bear', aliases: [] }, { id: 'a5', name: 'Camel', aliases: [] }],
};
const puzzles: Record<string, Puzzle> = {
  [PUZZLE_ID]: { id: PUZZLE_ID, number: 32, date: '2027-02-01', axisId: 'alphabetical', category },
  [PAST_ID]: { id: PAST_ID, number: 20, date: '2027-01-20', axisId: 'alphabetical', category },
  [FUTURE_ID]: { id: FUTURE_ID, number: 40, date: '2027-02-09', axisId: 'alphabetical', category },
};

function makeDeps(over: Partial<SubmitDeps> = {}) {
  const inserted: NewResultRow[] = [];
  const deps: SubmitDeps = {
    now: () => NOW,
    getUser: async (t) => (t === 'good' ? USER : t === 'anon' ? { ...USER, isAnonymous: true } : null),
    // Versions 2 and 3 exist in answer_list_versions; 3 is current.
    loadPuzzle: async (id, v) => (puzzles[id] ? { puzzle: puzzles[id]!, listVersion: v === 2 ? 2 : 3 } : null),
    hasEntitlement: async () => false,
    insertResult: async (row): Promise<InsertOutcome> => {
      inserted.push(row);
      const stored: StoredResult = { id: 'r-1', created_at: new Date(NOW).toISOString(), ...row };
      return { ok: true, row: stored };
    },
    claimGuestStreak: vi.fn(async () => {}),
    getProfileStats: async () => ({ streak: 1, max_streak: 1, games_played: 1, best_score: 210, last_daily_number: 32 }),
    replay: fakeReplay,
    log: vi.fn(),
    ...over,
  };
  return { deps, inserted };
}

const attempts: Attempt[] = [
  { input: 'Aardvark', atMs: 2_000 },
  { input: 'Zzz', atMs: 3_000 },
  { input: 'Bear', atMs: 5_000 },
];
const startedAt = new Date(NOW - 10 * 60_000).toISOString();
const body = (over: Record<string, unknown> = {}) => ({ puzzleId: PUZZLE_ID, mode: 'daily', attempts, startedAt, ...over });
const post = (b: unknown, token: string | null = 'good') => ({ method: 'POST', token, bodyBytes: JSON.stringify(b ?? null).length, body: b });

describe('submit-result: auth and input', () => {
  it('rejects non-POST, missing/invalid tokens and anonymous users', async () => {
    const { deps } = makeDeps();
    expect((await handleSubmitResult({ method: 'GET', token: 'good', bodyBytes: 10, body: body() }, deps)).status).toBe(405);
    expect((await handleSubmitResult(post(body(), null), deps)).status).toBe(401);
    expect((await handleSubmitResult(post(body(), 'bad'), deps)).status).toBe(401);
    expect((await handleSubmitResult(post(body(), 'anon'), deps)).status).toBe(403);
  });

  it.each([
    ['not an object', 'x'],
    ['bad uuid', body({ puzzleId: 'nope' })],
    ['bad mode', body({ mode: 'practice' })],
    ['attempts not array', body({ attempts: {} })],
    ['unsorted attempts', body({ attempts: [{ input: 'Bear', atMs: 5000 }, { input: 'Camel', atMs: 4000 }] })],
    ['empty input', body({ attempts: [{ input: '  ', atMs: 1000 }] })],
    ['negative atMs', body({ attempts: [{ input: 'Bear', atMs: -1 }] })],
    ['non-finite atMs', body({ attempts: [{ input: 'Bear', atMs: null }] })],
    ['long input', body({ attempts: [{ input: 'x'.repeat(101), atMs: 1000 }] })],
    ['too many attempts', body({ attempts: Array.from({ length: 401 }, (_, i) => ({ input: 'Bear', atMs: i })) })],
    ['implausible atMs', body({ attempts: [{ input: 'Bear', atMs: 26_000 }] })],
    ['bad startedAt', body({ startedAt: 'yesterday' })],
    ['bad guestStreak', body({ claim: true, guestStreak: { streak: 'many' } })],
    ['bad listVersion', body({ listVersion: 'v2' })],
  ])('400 for %s', async (_name, b) => {
    const { deps, inserted } = makeDeps();
    const res = await handleSubmitResult(post(b), deps);
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'invalid_request' });
    expect(inserted).toHaveLength(0);
  });
});

describe('submit-result: access rules', () => {
  it('404 for unknown and future puzzles', async () => {
    const { deps } = makeDeps();
    expect((await handleSubmitResult(post(body({ puzzleId: '00000000-0000-4000-8000-0000000000ff' })), deps)).status).toBe(404);
    expect((await handleSubmitResult(post(body({ puzzleId: FUTURE_ID })), deps)).status).toBe(404);
    expect((await handleSubmitResult(post(body({ puzzleId: FUTURE_ID, mode: 'archive' })), deps)).status).toBe(404);
  });

  it('daily: only live puzzles', async () => {
    const { deps } = makeDeps();
    const res = await handleSubmitResult(post(body({ puzzleId: PAST_ID, startedAt: new Date(NOW - 3600_000).toISOString() })), deps);
    expect(res).toMatchObject({ status: 403, body: { error: 'puzzle_not_live' } });
  });

  it('archive: needs the entitlement and a past puzzle', async () => {
    const past = body({ puzzleId: PAST_ID, mode: 'archive' });
    expect((await handleSubmitResult(post(past), makeDeps().deps)).body).toMatchObject({ error: 'archive_locked' });
    const entitled = makeDeps({ hasEntitlement: async () => true });
    expect((await handleSubmitResult(post(past), entitled.deps)).status).toBe(200);
    expect(entitled.inserted[0]).toMatchObject({ mode: 'archive', puzzle_id: PAST_ID });
    const live = await handleSubmitResult(post(body({ mode: 'archive' })), entitled.deps);
    expect(live).toMatchObject({ status: 400, body: { error: 'invalid_mode' } });
  });
});

describe('submit-result: replay is authoritative', () => {
  it('stores the replayed chain/score/altitude, ignoring client-provided numbers', async () => {
    const { deps, inserted } = makeDeps();
    const res = await handleSubmitResult(post(body({ score: 999_999, altitude: 99, chain: [] })), deps);
    expect(res.status).toBe(200);
    expect(inserted[0]).toMatchObject({ user_id: 'u-1', puzzle_id: PUZZLE_ID, mode: 'daily', score: 210, altitude: 2, best_combo: 2 });
    expect(inserted[0]!.attempts).toEqual(attempts);
    // deadline = 20s + 2*5s - 1s = 29s after start
    expect(Date.parse(inserted[0]!.ended_at) - Date.parse(inserted[0]!.started_at)).toBe(29_000);
    expect(res.body).toMatchObject({ result: { score: 210, altitude: 2, bestCombo: 2, puzzleId: PUZZLE_ID }, profile: { streak: 1, gamesPlayed: 1 }, claimed: false });
  });

  it('drops attempts after the replayed deadline and stores the rest', async () => {
    const { deps, inserted } = makeDeps();
    const late = [{ input: 'Aardvark', atMs: 1_000 }, { input: 'Bear', atMs: 24_500 }, { input: 'Camel', atMs: 25_500 }];
    // deadline after Aardvark = 25s, so Bear at 24.5s counts, Camel at 25.5s < 30s counts too.
    const res1 = await handleSubmitResult(post(body({ attempts: late })), deps);
    expect(res1.status).toBe(200);
    expect(inserted[0]!.attempts).toEqual(late);
    // Zzz is wrong (deadline 19s), so Bear at 19.5s is after the timer: dropped, not a 400.
    const tooLate = [{ input: 'Zzz', atMs: 1_000 }, { input: 'Bear', atMs: 19_500 }];
    const res2 = await handleSubmitResult(post(body({ attempts: tooLate })), deps);
    expect(res2.status).toBe(200);
    expect(inserted[1]!.attempts).toEqual([{ input: 'Zzz', atMs: 1_000 }]);
    expect(inserted[1]).toMatchObject({ score: 0, altitude: 0 });
    expect(deps.log).toHaveBeenCalledWith('submit-result: dropped attempts after the deadline', expect.objectContaining({ dropped: 1 }));
  });

  it('403 puzzle_not_live when the database window guard refuses the insert', async () => {
    const { deps } = makeDeps({ insertResult: async () => ({ ok: false, notLive: true }) });
    expect(await handleSubmitResult(post(body()), deps)).toMatchObject({ status: 403, body: { error: 'puzzle_not_live' } });
  });

  it('rejects runs that have not finished, started in the future, or are too old', async () => {
    const { deps } = makeDeps();
    // deadline is 29s after start: submitting 25s after start means the run can't have ended (> 5s slack)
    expect((await handleSubmitResult(post(body({ startedAt: new Date(NOW - 23_000).toISOString() })), deps)).body).toMatchObject({ error: 'invalid_run' });
    expect((await handleSubmitResult(post(body({ startedAt: new Date(NOW - 25_000).toISOString() })), deps)).status).toBe(200); // ends at +4s
    expect((await handleSubmitResult(post(body({ startedAt: new Date(NOW + 6_000).toISOString() })), deps)).status).toBe(400);
    expect((await handleSubmitResult(post(body({ startedAt: new Date(NOW - 37 * 3600_000).toISOString() })), deps)).status).toBe(400);
  });

  it('rejects attempt times later than the time elapsed since startedAt (+5s slack)', async () => {
    const { deps } = makeDeps({ replay: () => { throw new Error('must not replay'); } });
    const res = await handleSubmitResult(post(body({ startedAt: new Date(NOW - 2_000).toISOString(), attempts: [{ input: 'Bear', atMs: 7_500 }] })), deps);
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_run' } });
  });

  it('400 payload_too_large above 256 KB, before anything else', async () => {
    const { deps } = makeDeps({ getUser: async () => { throw new Error('must not be called'); } });
    const res = await handleSubmitResult({ method: 'POST', token: 'good', bodyBytes: 256 * 1024 + 1, body: undefined }, deps);
    expect(res).toMatchObject({ status: 400, body: { error: 'payload_too_large' } });
  });

  it('maps InvalidAttemptsError from the engine to 400, other replay errors propagate', async () => {
    const bad = makeDeps({ replay: () => { throw new InvalidAttemptsError('bad attempts'); } });
    expect(await handleSubmitResult(post(body()), bad.deps)).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    const boom = makeDeps({ replay: () => { throw new Error('boom'); } });
    await expect(handleSubmitResult(post(body()), boom.deps)).rejects.toThrow('boom');
  });

  it('replays against the client\'s list version when it exists, else the current one (logged)', async () => {
    const same = makeDeps();
    await handleSubmitResult(post(body({ listVersion: 3 })), same.deps);
    expect(same.inserted[0]).toMatchObject({ list_version: 3, client_list_version: 3 });
    expect(same.deps.log).not.toHaveBeenCalled();
    const older = makeDeps();
    await handleSubmitResult(post(body({ listVersion: 2 })), older.deps);
    expect(older.inserted[0]).toMatchObject({ list_version: 2, client_list_version: 2 });
    expect(older.deps.log).not.toHaveBeenCalled();
    const old = makeDeps();
    await handleSubmitResult(post(body({ listVersion: 1 })), old.deps);
    expect(old.inserted[0]).toMatchObject({ list_version: 3, client_list_version: 1 });
    expect(old.deps.log).toHaveBeenCalledTimes(1);
    const none = makeDeps();
    await handleSubmitResult(post(body()), none.deps);
    expect(none.inserted[0]).toMatchObject({ list_version: 3, client_list_version: null });
  });

  it('rejects a daily run that started before the puzzle could be live', async () => {
    const { deps } = makeDeps();
    // 2027-02-01 is first live at 2027-01-31T10:00Z.
    const res = await handleSubmitResult(post(body({ startedAt: '2027-01-31T09:00:00Z' })), deps);
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_run' } });
  });

  it('accepts an empty run (no answers) as score 0', async () => {
    const { deps, inserted } = makeDeps();
    expect((await handleSubmitResult(post(body({ attempts: [] })), deps)).status).toBe(200);
    expect(inserted[0]).toMatchObject({ score: 0, altitude: 0 });
  });

  it('409 already_played returns the stored result', async () => {
    const existing: StoredResult = {
      id: 'r-0', user_id: 'u-1', puzzle_id: PUZZLE_ID, mode: 'daily', score: 100, altitude: 1, best_combo: 0, chain: [],
      started_at: startedAt, ended_at: startedAt, created_at: startedAt,
    };
    const { deps } = makeDeps({ insertResult: async () => ({ ok: false, conflict: true, existing }) });
    const res = await handleSubmitResult(post(body()), deps);
    expect(res).toMatchObject({ status: 409, body: { error: 'already_played', result: { id: 'r-0', score: 100 } } });
  });
});

describe('submit-result: guest claim', () => {
  it('migrates the guest streak only in claim mode', async () => {
    const a = makeDeps();
    await handleSubmitResult(post(body({ claim: true, guestStreak: { streak: 5, maxStreak: 9 } })), a.deps);
    expect(a.deps.claimGuestStreak).toHaveBeenCalledWith('u-1', PUZZLE_ID, 5, 9);
    const b = makeDeps();
    await handleSubmitResult(post(body({ guestStreak: { streak: 5, maxStreak: 9 } })), b.deps);
    expect(b.deps.claimGuestStreak).not.toHaveBeenCalled();
  });

  it('claim mode is validated exactly like a normal submission', async () => {
    const { deps } = makeDeps();
    const res = await handleSubmitResult(post(body({ claim: true, puzzleId: PAST_ID, startedAt: new Date(NOW - 3600_000).toISOString() })), deps);
    expect(res.status).toBe(403);
  });
});

describe('submit-result: with the real engine', () => {
  it('replays the attempts and stores the engine\'s score', async () => {
    const { deps, inserted } = makeDeps({ replay: replayRun });
    const res = await handleSubmitResult(
      post(body({ attempts: [{ input: 'aardvark', atMs: 1_000 }, { input: 'Bears', atMs: 2_500 }, { input: 'Aardvark', atMs: 4_000 }, { input: 'Camel', atMs: 9_000 }] })),
      deps,
    );
    expect(res.status).toBe(200);
    const row = inserted[0]!;
    expect(row.altitude).toBe(3);
    expect((row.chain as { itemId: string }[]).map((c) => c.itemId)).toEqual(['a1', 'a3', 'a5']);
    const expected = replayRun(puzzles[PUZZLE_ID]!, row.attempts);
    expect(row.score).toBe(expected.score);
    expect(row.score).toBeGreaterThan(0);
  });

  it('stores only the attempts the engine used when some came after the deadline', async () => {
    const { deps, inserted } = makeDeps({ replay: replayRun });
    const sent = [{ input: 'Zzz', atMs: 1_000 }, { input: 'Bear', atMs: 19_500 }, { input: 'Camel', atMs: 19_800 }];
    expect((await handleSubmitResult(post(body({ attempts: sent })), deps)).status).toBe(200);
    expect(inserted[0]!.attempts).toEqual([{ input: 'Zzz', atMs: 1_000 }]);
    expect(inserted[0]!.score).toBe(0);
  });
});

