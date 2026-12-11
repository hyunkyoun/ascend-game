import { describe, expect, it, vi } from 'vitest';
import type { RunResult } from '@ascend/engine';
import type { DataLayer, SubmitOptions, SubmitOutcome } from '../../data/types.ts';
import { memoryStorage } from '../../lib/browserStorage.ts';
import { createLocalStore, GUEST } from '../../storage/localStore.ts';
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

function setup(answer: (r: RunResult, o: SubmitOptions | undefined) => SubmitOutcome) {
  const submit = vi.fn(async (r: RunResult, o?: SubmitOptions) => answer(r, o));
  const recordGuestPlay = vi.fn(async () => {});
  const data = { results: { submit, recordGuestPlay } } as unknown as DataLayer;
  const store = createLocalStore(memoryStorage());
  return { submit, recordGuestPlay, store, sync: createSyncService(data, store) };
}

describe('sync service', () => {
  it('reports guest daily runs with record_guest_play and never submits them', async () => {
    const t = setup(() => ({ ok: true }));
    expect(await t.sync.submitFinished(result(1), GUEST)).toBeNull();
    expect(t.recordGuestPlay).toHaveBeenCalledOnce();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it("submits account runs with the list version and stores the server's copy", async () => {
    const t = setup((r) => ({ ok: true, result: { ...r, score: 77 }, profile: { streak: 1, maxStreak: 1, gamesPlayed: 1, bestScore: 77, lastDailyNumber: 1 } }));
    const stats = vi.fn();
    t.sync.onStats(stats);
    t.store.recordResult(result(1), 'u');
    const out = await t.sync.submitFinished(result(1), 'u', { listVersion: 4 });
    expect(t.submit.mock.calls[0]![1]).toEqual({ listVersion: 4 });
    expect(out?.ok).toBe(true);
    expect(t.store.getResult('p1', 'u')?.score).toBe(77);
    expect(t.store.read().pending).toEqual([]);
    expect(stats).toHaveBeenCalledWith(expect.objectContaining({ bestScore: 77 }));
  });

  it('never submits previews', async () => {
    const t = setup(() => ({ ok: true }));
    expect(await t.sync.submitFinished(result(1), 'u', { preview: true })).toBeNull();
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('keeps offline submissions queued and retries them; gives up after MAX_TRIES', async () => {
    let online = false;
    const t = setup((r) => (online ? { ok: true, result: r } : { ok: false, reason: 'offline' }));
    t.store.recordResult(result(1), 'u');
    await t.sync.submitFinished(result(1), 'u');
    expect(t.store.read().pending).toEqual([{ owner: 'u', puzzleId: 'p1', tries: 1 }]);
    online = true;
    await t.sync.flushPending('u');
    expect(t.store.read().pending).toEqual([]);

    online = false;
    t.store.recordResult(result(2), 'u');
    await t.sync.submitFinished(result(2), 'u');
    for (let i = 0; i < MAX_TRIES; i++) await t.sync.flushPending('u');
    expect(t.store.read().pending).toEqual([]);
  });

  it('drops final rejections from the queue but keeps the local result', async () => {
    const t = setup(() => ({ ok: false, reason: 'rejected', message: 'invalid_run' }));
    t.store.recordResult(result(1), 'u');
    await t.sync.submitFinished(result(1), 'u');
    expect(t.store.read().pending).toEqual([]);
    expect(t.store.getResult('p1', 'u')).not.toBeNull();
  });

  it('claims guest results once with claim + guestStreak, marking expired ones', async () => {
    const t = setup((r) => (r.puzzleNumber === 5 ? { ok: true, result: r, claimed: true } : { ok: false, reason: 'not-live' }));
    t.store.recordResult(result(4));
    t.store.recordResult(result(5));
    const { claimed } = await t.sync.claimGuestResults('u', 4);
    expect(claimed).toBe(1);
    const opts = t.submit.mock.calls.map((c) => c[1]);
    expect(opts[0]).toEqual({ claim: true, guestStreak: { streak: 2, maxStreak: 2 } });
    expect(t.store.read().claims).toEqual({ p5: 'u', p4: 'expired' });
    expect(t.store.getResult('p5', 'u')).not.toBeNull();
    t.submit.mockClear();
    await t.sync.claimGuestResults('u', 4);
    expect(t.submit).not.toHaveBeenCalled();
  });

  it('stops claiming while offline and tries again later', async () => {
    const t = setup(() => ({ ok: false, reason: 'offline' }));
    t.store.recordResult(result(5));
    await t.sync.claimGuestResults('u', 4);
    expect(t.store.read().claims).toEqual({});
  });
});
