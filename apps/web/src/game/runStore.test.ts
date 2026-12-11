import { describe, expect, it, vi } from 'vitest';
import { createRunEngine, type Puzzle, type RunState } from '@ascend/engine';
import { animals } from '../data/fixtures/categories.ts';
import { memoryStorage } from '../lib/browserStorage.ts';
import { createLocalStore, GUEST, RUN_KEY, STORE_KEY } from '../storage/localStore.ts';
import { finishRun, inProgressFrom } from './runSession.ts';
import { createRunStore } from './runStore.ts';

const today: Puzzle = { id: 'p32', number: 32, date: '2026-12-11', axisId: 'alphabetical', category: animals };
const yesterday: Puzzle = { ...today, id: 'p31', number: 31, date: '2026-12-10' };
const T0 = 1_765_000_000_000;

function play(puzzle: Puzzle, answers: string[]): RunState {
  const engine = createRunEngine(puzzle);
  let s = engine.reduce(engine.initialState(), { type: 'start', now: T0 });
  answers.forEach((a, k) => {
    s = engine.reduce(s, { type: 'submit', input: a, now: T0 + 1000 * (k + 1) });
  });
  return s;
}

describe('runStore', () => {
  it('I3: an admin preview never saves, records or locks anything', () => {
    const storage = memoryStorage();
    const store = createLocalStore(storage);
    const queue = vi.fn();
    const runs = createRunStore({ store, owner: 'admin', preview: true, queue });
    const state = play(today, ['Lion']);
    runs.save(inProgressFrom(today, 'daily', state, 'admin')!);
    expect(runs.record(finishRun(today, state, 'daily', T0 + 5000), 3)).toBe(false);
    expect(storage.getItem(STORE_KEY)).toBeNull();
    expect(storage.getItem(RUN_KEY)).toBeNull();
    // The real daily is still playable for the same account afterwards.
    const real = createRunStore({ store, owner: 'admin', preview: false, queue });
    expect(real.restore(today, 'daily', T0 + 6000).kind).toBe('fresh');
    expect(queue).not.toHaveBeenCalled();
  });

  it("C1: a stale run of another account is recorded and queued for THAT account, not sent now", () => {
    const store = createLocalStore(memoryStorage());
    const state = play(yesterday, ['Lion']);
    store.saveInProgress(inProgressFrom(yesterday, 'daily', state, 'A', 1)!);
    const queue = vi.fn();
    const runs = createRunStore({ store, owner: 'B', preview: false, queue });
    const { closed, initial } = runs.boot(today, 'daily', T0 + 24 * 3600_000);
    expect(closed).toMatchObject({ owner: 'A', mine: false });
    expect(queue).toHaveBeenCalledWith('A', 'p31', 1);
    expect(store.getResult('p31', 'A')).not.toBeNull();
    expect(store.getResult('p31', 'B')).toBeNull();
    expect(initial.kind).toBe('fresh');
  });

  it("closes out another owner's run of the same puzzle before this owner starts", () => {
    const store = createLocalStore(memoryStorage());
    const state = play(today, ['Lion']);
    store.saveInProgress(inProgressFrom(today, 'daily', state, GUEST, 2)!);
    const queue = vi.fn();
    const runs = createRunStore({ store, owner: 'B', preview: false, queue });
    expect(runs.restore(today, 'daily', T0 + 3000).kind).toBe('fresh');
    const closed = runs.closeOtherOwnersRun(T0 + 3000);
    expect(closed).toMatchObject({ owner: GUEST, mine: false });
    expect(store.getResult('p32', GUEST)).not.toBeNull();
    expect(store.read().listVersions.p32).toBe(2);
    expect(store.read().inProgress).toBeNull();
    expect(queue).not.toHaveBeenCalled(); // guest results are claimed, never queued
  });

  it('records guest results with their list version; account results without touching guest stats', () => {
    const store = createLocalStore(memoryStorage());
    const r = finishRun(today, play(today, ['Lion']), 'daily', T0 + 5000);
    createRunStore({ store, owner: GUEST, preview: false, queue: vi.fn() }).record(r, 9);
    expect(store.read().listVersions.p32).toBe(9);
    expect(store.read().gamesPlayed).toBe(1);
    const other = createLocalStore(memoryStorage());
    createRunStore({ store: other, owner: 'u', preview: false, queue: vi.fn() }).record(r, 9);
    expect(other.read().gamesPlayed).toBe(0);
    expect(other.read().listVersions).toEqual({});
  });
});
