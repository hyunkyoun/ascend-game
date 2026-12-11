import { describe, expect, it } from 'vitest';
import { createRunEngine, type Puzzle, type RunState } from '@ascend/engine';
import { animals } from '../data/fixtures/categories.ts';
import { emptyStore, recordResult, type InProgressRun, type StoreV1 } from '../storage/localStore.ts';
import { endedAtFor, finishRun, FUTURE_SLACK_MS, inProgressFrom, recoverableAttempts, restoreRun, staleRunResult } from './runSession.ts';

const puzzle: Puzzle = { id: 'p31', number: 31, date: '2026-12-10', axisId: 'alphabetical', category: animals };
const T0 = 1_765_000_000_000;

/** Plays `answers` live (one per second from T0) and returns the state. */
function play(answers: string[]): RunState {
  const engine = createRunEngine(puzzle);
  let s = engine.reduce(engine.initialState(), { type: 'start', now: T0 });
  answers.forEach((a, k) => {
    s = engine.reduce(s, { type: 'submit', input: a, now: T0 + 1000 * (k + 1) });
  });
  return s;
}

function storeWith(run: InProgressRun | null): StoreV1 {
  return { ...emptyStore(), inProgress: run };
}

describe('restoreRun', () => {
  it('starts fresh with nothing saved', () => {
    expect(restoreRun(puzzle, 'daily', emptyStore(), T0)).toEqual({ kind: 'fresh' });
  });

  it('ignores a saved run for another puzzle', () => {
    const saved = inProgressFrom({ ...puzzle, id: 'other' }, 'daily', play(['Aardvark']))!;
    expect(restoreRun(puzzle, 'daily', storeWith(saved), T0 + 3000).kind).toBe('fresh');
  });

  it('locks a puzzle that already has a result', () => {
    const r = finishRun(puzzle, play(['Aardvark']), 'daily', T0 + 60_000);
    const res = restoreRun(puzzle, 'daily', recordResult(emptyStore(), r), T0);
    expect(res).toEqual({ kind: 'locked', result: r });
  });

  it('resumes a run with time left, on the real clock', () => {
    const live = play(['Aardvark', 'Bear', 'zzz']);
    const saved = inProgressFrom(puzzle, 'daily', live)!;
    const res = restoreRun(puzzle, 'daily', storeWith(saved), T0 + 10_000);
    expect(res.kind).toBe('resumed');
    if (res.kind !== 'resumed') return;
    expect(res.state.status).toBe('running');
    expect(res.state.chain.map((c) => c.form)).toEqual(['Aardvark', 'Bear']);
    expect(res.state.score).toBe(live.score);
    expect(res.state.deadline).toBe(live.deadline);
    expect(res.state.startedAt).toBe(T0);
  });

  it('ends with what you had if the deadline passed while away', () => {
    const live = play(['Aardvark', 'Bear']);
    const saved = inProgressFrom(puzzle, 'daily', live)!;
    const res = restoreRun(puzzle, 'daily', storeWith(saved), T0 + 3_600_000);
    expect(res.kind).toBe('finished');
    if (res.kind !== 'finished') return;
    expect(res.result.altitude).toBe(2);
    expect(res.result.score).toBe(live.score);
    // ended at the deadline, not when the player came back
    expect(res.result.endedAt).toBe(new Date(live.deadline!).toISOString());
  });

  it('ends a tampered run with its valid prefix', () => {
    const saved = inProgressFrom(puzzle, 'daily', play(['Aardvark', 'Bear']))!;
    saved.attempts = [...saved.attempts, { input: 'Cat', atMs: -5 }, { input: 'Dog', atMs: 4000 }];
    const res = restoreRun(puzzle, 'daily', storeWith(saved), T0 + 5000);
    expect(res.kind).toBe('finished');
    if (res.kind === 'finished') expect(res.result.chain.map((c) => c.form)).toEqual(['Aardvark', 'Bear']);
  });

  it('discards unreadable attempts gracefully (ended, nothing replayed)', () => {
    const saved = inProgressFrom(puzzle, 'daily', play(['Aardvark']))!;
    saved.attempts = 'garbage' as never;
    const res = restoreRun(puzzle, 'daily', storeWith(saved), T0 + 5000);
    expect(res.kind).toBe('finished');
    if (res.kind === 'finished') expect(res.result.altitude).toBe(0);
  });
});

describe('recoverableAttempts', () => {
  it('keeps the longest valid prefix', () => {
    expect(recoverableAttempts([{ input: 'a', atMs: 1 }, { input: 'b', atMs: 0 }, { input: 'c', atMs: 5 }])).toEqual([{ input: 'a', atMs: 1 }]);
    expect(recoverableAttempts([{ input: 'a', atMs: 1, extra: true }])).toEqual([{ input: 'a', atMs: 1 }]);
    expect(recoverableAttempts([{ input: 'x'.repeat(101), atMs: 1 }])).toEqual([]);
    expect(recoverableAttempts(null)).toEqual([]);
  });
});

describe('staleRunResult', () => {
  it("closes out yesterday's abandoned run from its snapshot once time is up", () => {
    const live = play(['Aardvark', 'Bear']);
    const saved = inProgressFrom({ ...puzzle, id: 'yesterday', number: 30 }, 'daily', live)!;
    const store = storeWith(saved);
    expect(staleRunResult(store, 'p31', T0 + 5000)).toBeNull(); // might still be running
    const r = staleRunResult(store, 'p31', T0 + 86_400_000);
    expect(r).toMatchObject({ puzzleId: 'yesterday', puzzleNumber: 30, altitude: 2, score: live.score });
    expect(staleRunResult(store, 'yesterday', T0 + 86_400_000)).toBeNull();
  });
});

describe('endedAtFor', () => {
  it('uses the deadline when the run timed out, otherwise now', () => {
    const s = play(['Aardvark']);
    expect(endedAtFor(s, s.deadline! + 10_000)).toBe(s.deadline);
    expect(endedAtFor(s, T0 + 2000)).toBe(T0 + 2000);
  });
});

describe('restoreRun edge cases (review #1, #4)', () => {
  it('treats a start time in the future as corrupt and closes the run', () => {
    const saved = inProgressFrom(puzzle, 'daily', play(['Lion']))!;
    const future = { ...saved, startedAtEpochMs: T0 + 60 * 60_000 };
    expect(restoreRun(puzzle, 'daily', storeWith(future), T0 + 2000).kind).toBe('finished');
    // A start just inside the slack is still trusted.
    const near = { ...saved, startedAtEpochMs: T0 + 2000 + FUTURE_SLACK_MS - 1 };
    expect(restoreRun(puzzle, 'daily', storeWith(near), T0 + 2000).kind).not.toBe('finished');
  });

  it("locks a second tab to the first tab's result and resumes another tab's run (start re-reads)", () => {
    const state = play(['Lion']);
    const saved = inProgressFrom(puzzle, 'daily', state)!;
    expect(restoreRun(puzzle, 'daily', storeWith(saved), T0 + 2000).kind).toBe('resumed');
    const done = recordResult(emptyStore(), finishRun(puzzle, state, 'daily', T0 + 3000));
    expect(restoreRun(puzzle, 'daily', done, T0 + 4000).kind).toBe('locked');
  });

  it('keeps owners apart: a guest run is not resumed or locked for an account', () => {
    const state = play(['Lion']);
    const saved = inProgressFrom(puzzle, 'daily', state)!;
    expect(restoreRun(puzzle, 'daily', storeWith(saved), T0 + 2000, 'user-a').kind).toBe('fresh');
    const done = recordResult(emptyStore(), finishRun(puzzle, state, 'daily', T0 + 3000));
    expect(restoreRun(puzzle, 'daily', done, T0 + 4000, 'user-a').kind).toBe('fresh');
    const mine = recordResult(emptyStore(), finishRun(puzzle, state, 'daily', T0 + 3000), 'user-a');
    expect(restoreRun(puzzle, 'daily', mine, T0 + 4000, 'user-a').kind).toBe('locked');
  });

  it('saves the owner and list version with the run', () => {
    const saved = inProgressFrom(puzzle, 'daily', play(['Lion']), 'user-a', 4)!;
    expect(saved.owner).toBe('user-a');
    expect(saved.listVersion).toBe(4);
  });
});
