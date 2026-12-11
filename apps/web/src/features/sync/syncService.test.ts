import { describe, expect, it, vi } from 'vitest';
import type { RunResult } from '@ascend/engine';
import type { DataLayer, SubmitOptions, SubmitOutcome } from '../../data/types.ts';
import { memoryStorage } from '../../lib/browserStorage.ts';
import { createLocalStore, GUEST, PENDING_MAX_AGE_MS, setGuestListVersion } from '../../storage/localStore.ts';
import { createSyncService, MAX_TRIES } from './syncService.ts';

const result = (n: number, over: Partial<RunResult> = {}): RunResult => ({
  puzzleId: `p${n}`,
  puzzleNumber: n,
  mode: 'daily',
  score: 100,
  altitude: 2,
  bestComboStreak: 0,
  chain: [],
  attempts: [{ input: 'Lion', atMs: 900 }],
  startedAt: '2026-12-10T10:00:00.000Z',
  endedAt: '2026-12-10T10:00:30.000Z',
  ...over,
});

function setup(answer: (r: RunResult, userId: string, o: SubmitOptions | undefined) => SubmitOutcome, clock = { t: 1_000_000 }) {
  const submit = vi.fn(async (r: RunResult, userId: string, o?: SubmitOptions) => answer(r, userId, o));
  const recordGuestPlay = vi.fn(async () => {});
  const data = { results: { submit, recordGuestPlay } } as unknown as DataLayer;
  const store = createLocalStore(memoryStorage());
  return { submit, recordGuestPlay, store, clock, sync: createSyncService(data, store, { now: () => clock.t }) };
}

describe('sync service', () => {
  it('reports guest daily runs with record_guest_play and never submits them', async () => {
    const t = setup(() => ({ ok: true }));
    expect(await t.sync.submitFinished(result(1), GUEST)).toBeNull();
    expect(t.recordGuestPlay).toHaveBeenCalledOnce();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it("submits account runs for their owner with the list version and stores the server's copy", async () => {
    const t = setup((r) => ({ ok: true, result: { ...r, score: 77 }, profile: { streak: 1, maxStreak: 1, gamesPlayed: 1, bestScore: 77, lastDailyNumber: 1 } }));
    const stats = vi.fn();
    t.sync.onStats(stats);
    t.store.recordResult(result(1), 'u');
    const out = await t.sync.submitFinished(result(1), 'u', { listVersion: 4 });
    expect(t.submit.mock.calls[0]![1]).toBe('u');
    expect(t.submit.mock.calls[0]![2]).toEqual({ listVersion: 4 });
    expect(out?.ok).toBe(true);
    expect(t.store.getResult('p1', 'u')?.score).toBe(77);
    expect(t.store.read().pending).toEqual([]);
    expect(stats).toHaveBeenCalledWith(expect.objectContaining({ bestScore: 77 }), 'u');
  });

  it('never submits previews', async () => {
    const t = setup(() => ({ ok: true }));
    expect(await t.sync.submitFinished(result(1), 'u', { preview: true })).toBeNull();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('C1: keeps a run queued for its owner when another account is signed in', async () => {
    // The repo answers 'unauthenticated' when the session isn't the run's owner.
    let signedIn = 'B';
    const t = setup((r, userId) => (userId === signedIn ? { ok: true, result: r } : { ok: false, reason: 'unauthenticated' }));
    t.store.recordResult(result(1), 'A');
    t.sync.queue('A', 'p1', 2);
    await t.sync.flushPending('A');
    expect(t.submit.mock.calls.every((c) => c[1] === 'A')).toBe(true);
    expect(t.store.read().pending).toEqual([{ owner: 'A', puzzleId: 'p1', listVersion: 2, tries: 0, createdAt: t.clock.t }]);
    signedIn = 'A';
    await t.sync.flushPending('A');
    expect(t.store.read().pending).toEqual([]);
  });

  it('I5: network failures never use up tries; server errors do, up to MAX_TRIES', async () => {
    let mode: 'offline' | 'server' | 'ok' = 'offline';
    const t = setup((r) => (mode === 'ok' ? { ok: true, result: r } : { ok: false, reason: mode }));
    t.store.recordResult(result(1), 'u');
    await t.sync.submitFinished(result(1), 'u');
    for (let i = 0; i < MAX_TRIES * 2; i++) await t.sync.flushPending('u');
    expect(t.store.read().pending).toHaveLength(1);
    expect(t.store.read().pending[0]!.tries).toBe(0);
    mode = 'ok';
    await t.sync.flushPending('u');
    expect(t.store.read().pending).toEqual([]);

    mode = 'server';
    t.store.recordResult(result(2), 'u');
    await t.sync.submitFinished(result(2), 'u');
    for (let i = 0; i < MAX_TRIES; i++) await t.sync.flushPending('u');
    expect(t.store.read().pending).toEqual([]);
  });

  it('I5: drops queued entries by age, and on final errors', async () => {
    const clock = { t: 1_000_000 };
    const t = setup(() => ({ ok: false, reason: 'offline' }), clock);
    t.store.recordResult(result(1), 'u');
    await t.sync.submitFinished(result(1), 'u');
    expect(t.store.read().pending).toHaveLength(1);
    clock.t += PENDING_MAX_AGE_MS + 1;
    await t.sync.flushPending('u');
    expect(t.store.read().pending).toEqual([]);

    const r = setup(() => ({ ok: false, reason: 'not-live', message: 'puzzle_not_live' }));
    r.store.recordResult(result(1), 'u');
    await r.sync.submitFinished(result(1), 'u');
    expect(r.store.read().pending).toEqual([]);
    expect(r.store.getResult('p1', 'u')).not.toBeNull();
  });

  it('claims guest results once with claim + guestStreak + list version, marking expired ones', async () => {
    const t = setup((r) => (r.puzzleNumber === 5 ? { ok: true, result: r, claimed: true } : { ok: false, reason: 'not-live' }));
    t.store.recordResult(result(4));
    t.store.recordResult(result(5));
    t.store.update((s) => setGuestListVersion(s, 'p5', 7));
    const { claimed } = await t.sync.claimGuestResults('u', 4);
    expect(claimed).toBe(1);
    expect(t.submit.mock.calls[0]![1]).toBe('u');
    expect(t.submit.mock.calls[0]![2]).toEqual({ claim: true, guestStreak: { streak: 2, maxStreak: 2 }, listVersion: 7 });
    expect(t.store.read().claims).toEqual({ p5: 'u', p4: 'expired' });
    expect(t.store.getResult('p5', 'u')).not.toBeNull();
    t.submit.mockClear();
    await t.sync.claimGuestResults('u', 4);
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('C1: stops claiming as soon as the session is no longer current', async () => {
    let current = true;
    const t = setup((r) => {
      current = false; // the user switches accounts while the first claim is in flight
      return { ok: true, result: r };
    });
    t.store.recordResult(result(4));
    t.store.recordResult(result(5));
    await t.sync.claimGuestResults('u', 4, () => current);
    expect(t.submit).toHaveBeenCalledTimes(1);
  });

  it('stops claiming while offline and tries again later', async () => {
    const t = setup(() => ({ ok: false, reason: 'offline' }));
    t.store.recordResult(result(5));
    await t.sync.claimGuestResults('u', 4);
    expect(t.store.read().claims).toEqual({});
  });
});
