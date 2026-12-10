import { describe, expect, it } from 'vitest';
import type { Attempt, Category, Item, Puzzle, RunState } from '../types.ts';
import { animals, films, makePuzzle } from '../../../../tests/fixtures/puzzles.ts';
import { ATTEMPT_LIMITS, InvalidAttemptsError, validateAttempts } from './attempts.ts';
import { createRunEngine, replayRun, resumeRun, toRunResult } from './runEngine.ts';

// The engine compiles without DOM/Node typings; the test runner provides console.
declare const console: { log(...args: unknown[]): void };

// ---- helpers ------------------------------------------------------------------------------

/** Unique letters-only key for i: "ka", "kb", ... */
const key = (i: number) => {
  let s = '';
  do {
    s = 'abcdefghijklmnopqrstuvwxyz'[i % 26] + s;
    i = Math.floor(i / 26);
  } while (i > 0);
  return 'k' + s;
};

function bigCategory(n: number): Category {
  const items: Item[] = Array.from({ length: n }, (_, i) => ({ id: `i${i}`, name: key(i), aliases: i % 3 ? [`${key(i)} alias`] : [], year: 1800 + (i % 225) }));
  return { id: 'big', name: 'Big', item_count: n, available_fields: ['year'], tags: [], items };
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const r = rng(seed);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function comparable(s: RunState) {
  return {
    status: s.status,
    chain: s.chain,
    attempts: s.attempts,
    score: s.score,
    wrongCount: s.wrongCount,
    comboStreak: s.comboStreak,
    bestComboStreak: s.bestComboStreak,
    used: [...s.usedItemIds].sort(),
    eventSeq: s.eventSeq,
    lastEvent: s.lastEvent,
  };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

const puzzle = makePuzzle(animals, 'alphabetical');

// ---- validateAttempts ---------------------------------------------------------------------

describe('validateAttempts', () => {
  const bad = (attempts: unknown, limits?: Parameters<typeof validateAttempts>[1]) => {
    const r = validateAttempts(attempts, limits);
    expect(r.ok).toBe(false);
    return r.ok ? '' : r.reason;
  };

  it('accepts well-formed attempts and returns clean copies', () => {
    const input = [{ input: 'Lion', atMs: 0, extra: 'x' }, { input: '', atMs: 0 }, { input: 'Tiger', atMs: 1500.5 }];
    const r = validateAttempts(input);
    expect(r).toEqual({ ok: true, attempts: [{ input: 'Lion', atMs: 0 }, { input: '', atMs: 0 }, { input: 'Tiger', atMs: 1500.5 }] });
    if (r.ok) expect(r.attempts[0]).not.toBe(input[0]);
    expect(validateAttempts([])).toEqual({ ok: true, attempts: [] });
  });

  it('has the documented defaults', () => {
    expect(ATTEMPT_LIMITS).toEqual({ maxAttempts: 2000, maxInputLength: 100, maxAtMs: 3_600_000 });
  });

  it('requires an array of objects', () => {
    expect(bad(null)).toMatch(/array/);
    expect(bad({ length: 0 })).toMatch(/array/);
    expect(bad('[]')).toMatch(/array/);
    expect(bad([null])).toMatch(/attempts\[0\]/);
    expect(bad([['Lion', 0]])).toMatch(/attempts\[0\]/);
    expect(bad([{ input: 'Lion', atMs: 0 }, 5])).toMatch(/attempts\[1\]/);
  });

  it('requires string input within the length limit', () => {
    expect(bad([{ input: null, atMs: 0 }])).toMatch(/input/);
    expect(bad([{ input: 5, atMs: 0 }])).toMatch(/input/);
    expect(bad([{ atMs: 0 }])).toMatch(/input/);
    expect(validateAttempts([{ input: 'x'.repeat(100), atMs: 0 }]).ok).toBe(true);
    expect(bad([{ input: 'x'.repeat(101), atMs: 0 }])).toMatch(/longer/);
    expect(bad([{ input: 'abcd', atMs: 0 }], { maxInputLength: 3 })).toMatch(/longer/);
  });

  it('requires finite, non-negative, non-decreasing atMs within the limit', () => {
    for (const atMs of ['x', '100', null, undefined, Number.NaN, Infinity, -Infinity]) {
      expect(bad([{ input: 'Lion', atMs }])).toMatch(/finite/);
    }
    expect(bad([{ input: 'Lion', atMs: -1 }])).toMatch(/negative/);
    expect(bad([{ input: 'Lion', atMs: 3_600_001 }])).toMatch(/later/);
    expect(validateAttempts([{ input: 'Lion', atMs: 3_600_000 }]).ok).toBe(true);
    expect(bad([{ input: 'Lion', atMs: 500 }], { maxAtMs: 499 })).toMatch(/later/);
    expect(bad([{ input: 'Lion', atMs: 2000 }, { input: 'Tiger', atMs: 1999 }])).toMatch(/attempts\[1\].*back/);
    expect(validateAttempts([{ input: 'Lion', atMs: 2000 }, { input: 'Tiger', atMs: 2000 }]).ok).toBe(true);
  });

  it('limits the number of attempts', () => {
    const many = (n: number) => Array.from({ length: n }, () => ({ input: 'x', atMs: 0 }));
    expect(validateAttempts(many(2000)).ok).toBe(true);
    expect(bad(many(2001))).toMatch(/too many/);
    expect(bad(many(11), { maxAttempts: 10 })).toMatch(/too many/);
  });
});

// ---- replayRun / resumeRun reject bad data -------------------------------------------------

describe('replayRun with invalid attempts', () => {
  it('throws InvalidAttemptsError with the reason', () => {
    const cases: unknown[] = [
      [{ input: 'Lion', atMs: 'x' }],
      [{ input: 'Lion', atMs: -1e12 }],
      [{ input: 'Lion', atMs: Number.NaN }],
      [{ input: null, atMs: 10 }],
      [{ input: 'Bear', atMs: 15000 }, { input: 'Cat', atMs: 14500 }],
      Array.from({ length: 50_000 }, () => ({ input: 'zzz', atMs: 0 })),
    ];
    for (const attempts of cases) {
      let caught: unknown;
      try {
        replayRun(puzzle, attempts as Attempt[]);
      } catch (e) {
        caught = e;
      }
      expect(caught).toBeInstanceOf(InvalidAttemptsError);
      expect(caught).toBeInstanceOf(Error);
      expect((caught as InvalidAttemptsError).name).toBe('InvalidAttemptsError');
      expect((caught as InvalidAttemptsError).reason).toBe((validateAttempts(attempts) as { reason: string }).reason);
    }
  });

  it('resumeRun throws too', () => {
    expect(() => resumeRun(puzzle, [{ input: 'Lion', atMs: -5 }], 0, 1000)).toThrow(InvalidAttemptsError);
  });
});

// ---- the live reducer only records valid attempts -----------------------------------------

describe('live reducer keeps attempts valid', () => {
  const S = 1_765_400_000_000;
  const engine = createRunEngine(puzzle);
  const start = () => engine.reduce(engine.initialState(), { type: 'start', now: S });

  it('cuts input longer than maxInputLength before recording it', () => {
    const long = 'Unicorn ' + 'x'.repeat(200);
    const s = engine.reduce(start(), { type: 'submit', input: long, now: S + 100 });
    expect(s.attempts[0]!.input).toBe(long.slice(0, 100));
    expect(s.lastEvent).toMatchObject({ kind: 'rejected', reject: 'unknown', typed: long.slice(0, 100) });
    expect(validateAttempts(s.attempts).ok).toBe(true);
  });

  it('never lets atMs go below 0 or back in time when the clock jumps back', () => {
    let s = start();
    s = engine.reduce(s, { type: 'submit', input: 'Aardvark', now: S + 2_000 });
    s = engine.reduce(s, { type: 'submit', input: 'Bear', now: S + 1_000 }); // clock went back 1s
    s = engine.reduce(s, { type: 'submit', input: 'Unicorn', now: S - 5_000 }); // before the start
    expect(s.attempts.map((a) => a.atMs)).toEqual([2_000, 2_000, 2_000]);
    expect(s.chain[1]!.points.speed).toBe(25); // 0ms since the previous answer
    expect(validateAttempts(s.attempts).ok).toBe(true);
    expect(comparable(replayRun(puzzle, s.attempts, 2_000))).toEqual(comparable(s));
  });

  it('makes the same decision as replay with fractional epoch timestamps', () => {
    const r = rng(99);
    for (let k = 0; k < 2000; k++) {
      const startAt = 1_765_400_000_000 + r() * 1e6;
      let live = engine.reduce(engine.initialState(), { type: 'start', now: startAt });
      const now = live.deadline! - r() * 1e-3; // right at the boundary
      live = engine.reduce(live, { type: 'submit', input: 'Ant', now });
      if (live.attempts.length === 0) continue;
      const replayed = replayRun(puzzle, live.attempts, now - startAt);
      expect(comparable(replayed)).toEqual(comparable(live));
    }
  });

  it('ignores submits beyond maxAttempts and ends the run past maxAtMs', () => {
    const cat = bigCategory(2_100);
    const p = makePuzzle(cat, 'alphabetical');
    const e = createRunEngine(p);
    const names = cat.items.map((i) => i.name).sort();
    let s = e.reduce(e.initialState(), { type: 'start', now: 0 });
    for (let k = 0; k < 2_000; k++) s = e.reduce(s, { type: 'submit', input: names[k]!, now: 0 });
    expect(s.attempts).toHaveLength(2_000);
    expect(s.chain).toHaveLength(2_000);
    expect(e.reduce(s, { type: 'submit', input: names[2_000]!, now: 1 })).toBe(s);
    expect(validateAttempts(s.attempts).ok).toBe(true);
    // the time budget is now 20s + 2000 * 5s > 1 hour, but the run still ends after maxAtMs
    expect(s.deadline).toBeGreaterThan(3_600_000);
    expect(e.reduce(s, { type: 'tick', now: 3_600_000 }).status).toBe('running');
    expect(e.reduce(s, { type: 'tick', now: 3_600_001 }).status).toBe('ended');
    expect(e.reduce(s, { type: 'submit', input: 'Unicorn', now: 3_600_001 }).status).toBe('ended');
  });
});

// ---- performance ------------------------------------------------------------------------------

describe('replay performance', () => {
  // Target < 200ms. The median of 7 runs after 2 warm-ups is asserted against 3x the target
  // (headroom for parallel test workers); the old quadratic replay took tens of seconds.
  it('replays 2,000 attempts on a 10,000-item list (target < 200ms)', () => {
    const cat = bigCategory(10_000);
    const p = makePuzzle(cat, 'alphabetical');
    const sorted = cat.items.map((i) => i.name).sort();
    const attempts: Attempt[] = [];
    for (let k = 0; attempts.length < 2_000; k++) {
      attempts.push({ input: sorted[k]!, atMs: 0 }); // accepted
      attempts.push({ input: sorted[0]!, atMs: 0 }); // duplicate of the first answer
      attempts.push({ input: 'qqqqqqqqqqqqqq', atMs: 0 }); // unknown
      attempts.push({ input: `zzzz${k}q`, atMs: 0 }); // unknown (typo search runs)
    }
    attempts.length = 2_000;
    replayRun(p, attempts); // warm-up
    replayRun(p, attempts);
    const times: number[] = [];
    let s: RunState | null = null;
    for (let k = 0; k < 7; k++) {
      const t0 = Date.now();
      s = replayRun(p, attempts);
      times.push(Date.now() - t0);
    }
    expect(s!.chain.length).toBe(500);
    expect(s!.wrongCount).toBe(1_500);
    console.log(`[bench] replayRun(10,000 items, 2,000 attempts): median ${median(times)}ms (runs: ${times.join(', ')})`);
    expect(median(times)).toBeLessThan(200 * 3);
  });
});

// ---- order independence -------------------------------------------------------------------

describe('order independence', () => {
  it('replays identically whatever the order of the answer list', () => {
    const attempts: Attempt[] = [
      'Aardvark', 'Alligator', 'pumas', 'Cougar', 'Elephnat', 'Goose', 'geese', 'hippos', 'Hippopotamus', 'Kangaro',
      'Lion', 'mice', 'Octopi', 'Penguin', 'Rhino', 'Tiger', 'Wolves', 'Zebra',
    ].map((input, k) => ({ input, atMs: k * 700 }));
    const base = replayRun(puzzle, attempts);
    for (let seed = 1; seed <= 20; seed++) {
      const cat = { ...animals, items: shuffled(animals.items, seed) };
      expect(comparable(replayRun(makePuzzle(cat, 'alphabetical'), attempts))).toEqual(comparable(base));
    }
  });

  it('resolves shared keys by item id, not list position', () => {
    const items: Item[] = [
      { id: 'b', name: 'Mercury', aliases: [] },
      { id: 'a', name: 'Mercury', aliases: [] },
    ];
    const cat: Category = { id: 'c', name: 'Things', item_count: 2, available_fields: [], tags: [], items };
    for (const order of [items, [...items].reverse()]) {
      const s = replayRun(makePuzzle({ ...cat, items: order }, 'alphabetical'), [{ input: 'mercury', atMs: 0 }]);
      expect(s.chain[0]!.itemId).toBe('a');
    }
  });
});

// ---- required field types -----------------------------------------------------------------

describe('required fields must have the right type', () => {
  it('leaves out items whose year is not a finite integer', () => {
    const items: Item[] = [
      { id: 'f1', name: 'Gattaca', aliases: [], year: '1997' as unknown as number },
      { id: 'f2', name: 'Brazil', aliases: [], year: 1985 },
      { id: 'f3', name: 'Avatar', aliases: [], year: 2009.5 },
      { id: 'f4', name: 'Arrival', aliases: [], year: Number.POSITIVE_INFINITY },
      { id: 'f5', name: 'Amadeus', aliases: [], year: 1984 },
    ];
    const p: Puzzle = makePuzzle({ ...films, items }, 'newer');
    const s = replayRun(p, ['Gattaca', 'Avatar', 'Arrival', 'Amadeus', 'Brazil'].map((input, k) => ({ input, atMs: k * 100 })));
    expect(s.chain.map((c) => c.form)).toEqual(['Amadeus', 'Brazil']);
    expect(s.wrongCount).toBe(3);
    expect(s.attempts.slice(0, 3).length).toBe(3);
  });
});

// ---- toRunResult --------------------------------------------------------------------------

describe('toRunResult for replayed states', () => {
  it('uses startedAtEpochMs when given', () => {
    const s = replayRun(puzzle, [{ input: 'Lion', atMs: 1000 }]);
    const start = Date.UTC(2027, 0, 1);
    const r = toRunResult(puzzle, s, 'daily', start + s.deadline!, start);
    expect(r.startedAt).toBe(new Date(start).toISOString());
    expect(r.endedAt).toBe(new Date(start + 25_000).toISOString());
    // a resumed state already carries the real start
    const resumed = resumeRun(puzzle, [{ input: 'Lion', atMs: 1000 }], start, start + 60_000);
    expect(toRunResult(puzzle, resumed, 'daily', start + 25_000).startedAt).toBe(new Date(start).toISOString());
  });
});
