import { describe, expect, it } from 'vitest';
import type { RunState } from '../types.ts';
import { animals, films, makePuzzle } from '../../../../tests/fixtures/puzzles.ts';
import { createRunEngine, replayRun, resumeRun, toRunResult } from './runEngine.ts';

const S = 1_700_000_000_000; // epoch ms of the run start
const puzzle = makePuzzle(animals, 'alphabetical');
const engine = createRunEngine(puzzle);

const started = (): RunState => engine.reduce(engine.initialState(), { type: 'start', now: S });
/** Submit at `t` ms since run start. */
const submit = (s: RunState, input: string, t: number) => engine.reduce(s, { type: 'submit', input, now: S + t });
const tick = (s: RunState, t: number) => engine.reduce(s, { type: 'tick', now: S + t });
/** Submit each input 100ms apart starting at t0. */
function play(inputs: string[], t0 = 100, step = 100, s = started()): RunState {
  inputs.forEach((input, k) => (s = submit(s, input, t0 + k * step)));
  return s;
}

describe('createRunEngine', () => {
  it('exposes the puzzle and its axis', () => {
    expect(engine.puzzle).toBe(puzzle);
    expect(engine.axis.id).toBe('alphabetical');
  });

  it('throws for an unknown axis', () => {
    expect(() => createRunEngine(makePuzzle(animals, 'nope'))).toThrow();
  });

  it('starts in the ready state', () => {
    const s = engine.initialState();
    expect(s).toMatchObject({
      status: 'ready',
      startedAt: null,
      deadline: null,
      chain: [],
      attempts: [],
      score: 0,
      comboStreak: 0,
      bestComboStreak: 0,
      wrongCount: 0,
      eventSeq: 0,
      lastEvent: null,
    });
    expect(s.usedItemIds.size).toBe(0);
    expect(engine.timeLeftMs(s, S)).toBe(20_000);
  });
});

describe('start', () => {
  it('starts the clock at 20s', () => {
    const s = started();
    expect(s.status).toBe('running');
    expect(s.startedAt).toBe(S);
    expect(s.deadline).toBe(S + 20_000);
    expect(engine.timeLeftMs(s, S)).toBe(20_000);
    expect(engine.timeLeftMs(s, S + 1_500)).toBe(18_500);
    expect(s.eventSeq).toBe(0);
    expect(s.lastEvent).toBeNull();
  });

  it('is ignored once started or ended', () => {
    const s = started();
    expect(engine.reduce(s, { type: 'start', now: S + 5_000 })).toBe(s);
    const e = tick(s, 20_000);
    expect(engine.reduce(e, { type: 'start', now: S + 30_000 })).toBe(e);
  });

  it('submit and tick before start are ignored', () => {
    const r = engine.initialState();
    expect(engine.reduce(r, { type: 'submit', input: 'Lion', now: S })).toBe(r);
    expect(engine.reduce(r, { type: 'tick', now: S + 999_999 })).toBe(r);
  });
});

describe('submit: accepted', () => {
  it('records the entry, scores it and adds 5s', () => {
    const s = submit(started(), ' aardvark ', 500);
    expect(s.chain).toEqual([
      {
        itemId: 'a1',
        form: 'Aardvark',
        typed: ' aardvark ',
        atMs: 500,
        tight: false,
        points: { base: 100, tight: 0, comboMultiplier: 0, speed: 25, total: 125 },
      },
    ]);
    expect(s.attempts).toEqual([{ input: ' aardvark ', atMs: 500 }]);
    expect(s.deadline).toBe(S + 25_000);
    expect(s.score).toBe(125);
    expect([...s.usedItemIds]).toEqual(['a1']);
    expect(s.eventSeq).toBe(1);
    expect(s.lastEvent).toEqual({ kind: 'accepted', entry: s.chain[0], comboStreak: 0 });
  });

  it('first answer: never tight, speed measured from run start', () => {
    expect(submit(started(), 'Aardvark', 3_000).chain[0]!.points.speed).toBe(25);
    expect(submit(started(), 'Aardvark', 3_001).chain[0]!.points.speed).toBe(0);
    expect(submit(started(), 'Aardvark', 100).chain[0]!.tight).toBe(false);
  });

  it('speed is measured from the previous accepted answer (3000 in, 3001 out), ignoring rejections', () => {
    let s = submit(started(), 'Aardvark', 5_000);
    s = submit(s, 'unicorn', 6_000);
    s = submit(s, 'Alligator', 8_000); // 3000 after Aardvark
    s = submit(s, 'Bear', 11_001); // 3001 after Alligator
    expect(s.chain.map((e) => e.points.speed)).toEqual([0, 25, 0]);
  });

  it('base points grow by 10 per answer and the score is the sum of totals', () => {
    const s = play(['Aardvark', 'Camel', 'Eagle', 'Giraffe'], 100, 4_000); // non-tight, no speed after first
    expect(s.chain.map((e) => e.points.base)).toEqual([100, 110, 120, 130]);
    expect(s.score).toBe(s.chain.reduce((sum, e) => sum + e.points.total, 0));
    expect(s.score).toBe(125 + 110 + 120 + 130);
  });

  it('builds combos on tight steps, caps at ×3 and resets on a non-tight answer', () => {
    const s = play(['Aardvark', 'Alligator', 'Bear', 'Beaver', 'Camel', 'Cat', 'Chimpanzee', 'Dog', 'Eagle', 'Giraffe']);
    expect(s.chain.map((e) => e.tight)).toEqual([false, true, true, true, true, true, true, true, true, false]);
    expect(s.chain.map((e) => e.points.comboMultiplier)).toEqual([0, 1, 1.5, 2, 2.5, 3, 3, 3, 3, 0]);
    expect(s.chain.map((e) => e.points.tight)).toEqual([0, 50, 75, 100, 125, 150, 150, 150, 150, 0]);
    expect(s.comboStreak).toBe(0);
    expect(s.bestComboStreak).toBe(8);
  });

  it('reports the streak after each answer in the accepted event', () => {
    let s = play(['Aardvark', 'Alligator', 'Bear']);
    expect(s.lastEvent).toMatchObject({ kind: 'accepted', comboStreak: 2 });
    s = submit(s, 'Dog', 1_000);
    expect(s.lastEvent).toMatchObject({ kind: 'accepted', comboStreak: 0 });
  });

  it('rejections do not reset the combo', () => {
    let s = play(['Aardvark', 'Alligator']);
    s = submit(s, 'Unicorn', 500);
    s = submit(s, 'Aardvark', 600); // duplicate
    s = submit(s, 'Aardwolf', 700); // unknown
    expect(s.comboStreak).toBe(1);
    s = submit(s, 'Bear', 800);
    expect(s.chain[2]!.points.comboMultiplier).toBe(1.5);
    expect(s.comboStreak).toBe(2);
  });

  it('accepts plurals, aliases and typos, storing the matched form', () => {
    const s = play(['Cougars', 'Elephnat', 'Mountain lion']);
    expect(s.chain.map((e) => [e.form, e.typed])).toEqual([
      ['Cougar', 'Cougars'],
      ['Elephant', 'Elephnat'],
    ]);
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'duplicate', message: "Already used 'Cougar'", typed: 'Mountain lion' });
  });
});

describe('submit: rejected', () => {
  it('unknown: -1s, wrongCount++, recorded, chain unchanged', () => {
    const s0 = submit(started(), 'Lion', 100);
    const s = submit(s0, '  Unicorn ', 1_000);
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'unknown', message: "'Unicorn' isn't in Animals", typed: '  Unicorn ' });
    expect(s.deadline).toBe(s0.deadline! - 1_000);
    expect(s.wrongCount).toBe(1);
    expect(s.chain).toBe(s0.chain);
    expect(s.score).toBe(s0.score);
    expect(s.attempts).toEqual([...s0.attempts, { input: '  Unicorn ', atMs: 1_000 }]);
    expect(s.eventSeq).toBe(2);
  });

  it('rule and duplicate rejections carry their messages', () => {
    let s = submit(started(), 'Lion', 100);
    s = submit(s, 'Cat', 200);
    expect(s.lastEvent).toMatchObject({ reject: 'rule', message: "Must come after 'Lion' alphabetically" });
    s = submit(s, 'lions', 300);
    expect(s.lastEvent).toMatchObject({ reject: 'duplicate', message: "Already used 'Lion'" });
    expect(s.wrongCount).toBe(2);
    expect(s.deadline).toBe(S + 20_000 + 5_000 - 2_000);
  });

  it('a rejection that runs out the clock ends the run', () => {
    const s = submit(started(), 'Unicorn', 19_500);
    expect(s.status).toBe('ended');
    expect(s.deadline).toBe(S + 19_000);
    expect(s.wrongCount).toBe(1);
    expect(s.attempts).toHaveLength(1);
    expect(s.lastEvent).toEqual({ kind: 'ended' });
    expect(s.eventSeq).toBe(2); // rejected + ended
  });

  it('a rejection with time left keeps the run going', () => {
    const s = submit(started(), 'Unicorn', 18_999);
    expect(s.status).toBe('running');
    expect(engine.timeLeftMs(s, S + 18_999)).toBe(1);
  });
});

describe('submit: ignored input', () => {
  it('empty and whitespace input is a no-op', () => {
    const s = submit(started(), 'Lion', 100);
    expect(submit(s, '', 200)).toBe(s);
    expect(submit(s, '   \t ', 200)).toBe(s);
  });

  it('a submit at or after the deadline ends the run and discards the input', () => {
    const s = started();
    const e = submit(s, 'Lion', 20_000);
    expect(e.status).toBe('ended');
    expect(e.chain).toHaveLength(0);
    expect(e.attempts).toHaveLength(0);
    expect(e.lastEvent).toEqual({ kind: 'ended' });
    expect(e.eventSeq).toBe(1);
    expect(submit(e, 'Tiger', 20_001)).toBe(e);
  });

  it('a submit just before the deadline counts', () => {
    const s = submit(started(), 'Lion', 19_999);
    expect(s.chain).toHaveLength(1);
    expect(s.deadline).toBe(S + 25_000);
  });
});

describe('tick and timer', () => {
  it('ends the run exactly at the deadline', () => {
    const s = started();
    expect(tick(s, 19_999)).toBe(s);
    const e = tick(s, 20_000);
    expect(e.status).toBe('ended');
    expect(e.lastEvent).toEqual({ kind: 'ended' });
    expect(e.eventSeq).toBe(1);
    expect(engine.timeLeftMs(e, S + 20_000)).toBe(0);
    expect(engine.timeLeftMs(e, S)).toBe(0);
    expect(tick(e, 30_000)).toBe(e);
  });

  it('correct answers add 5s, wrong ones take 1s', () => {
    let s = submit(started(), 'Aardvark', 1_000);
    s = submit(s, 'Bear', 2_000);
    s = submit(s, 'Ant', 3_000);
    expect(s.deadline).toBe(S + 20_000 + 10_000 - 1_000);
    expect(tick(s, 28_999).status).toBe('running');
    expect(tick(s, 29_000).status).toBe('ended');
  });

  it('timeLeftMs never goes negative', () => {
    expect(engine.timeLeftMs(started(), S + 60_000)).toBe(0);
  });
});

describe('immutability', () => {
  it('never mutates the previous state', () => {
    const s0 = started();
    const snapshot = JSON.stringify({ ...s0, usedItemIds: [...s0.usedItemIds] });
    const s1 = submit(s0, 'Lion', 100);
    const s2 = submit(s1, 'Cat', 200);
    expect(JSON.stringify({ ...s0, usedItemIds: [...s0.usedItemIds] })).toBe(snapshot);
    expect(s1.usedItemIds).not.toBe(s0.usedItemIds);
    expect(s0.usedItemIds.size).toBe(0);
    expect(s1.chain).toHaveLength(1);
    expect(s1.attempts).toHaveLength(1);
    expect(s2.attempts).toHaveLength(2);
    expect(s1.wrongCount).toBe(0);
  });
});

describe('newer axis', () => {
  it('runs a films puzzle', () => {
    const e = createRunEngine(makePuzzle(films, 'newer'));
    let s = e.reduce(e.initialState(), { type: 'start', now: 0 });
    s = e.reduce(s, { type: 'submit', input: 'jaws', now: 1_000 });
    s = e.reduce(s, { type: 'submit', input: 'alien', now: 2_000 });
    s = e.reduce(s, { type: 'submit', input: 'psycho', now: 3_000 });
    expect(s.chain.map((c) => c.form)).toEqual(['Jaws', 'Alien']);
    expect(s.chain[1]!.tight).toBe(true);
    expect(s.lastEvent).toMatchObject({ reject: 'rule', message: "Must be newer than 'Alien' (1979)" });
  });

  const withYearless = {
    ...films,
    items: [
      ...films.items,
      { id: 'n1', name: 'Nosferatu', aliases: [] },
      { id: 'n2', name: 'Napoleon', aliases: [], year: null as unknown as number },
    ],
  };

  it('leaves items without the required fields out of the puzzle (rejected as unknown)', () => {
    const e = createRunEngine(makePuzzle(withYearless, 'newer'));
    let s = e.reduce(e.initialState(), { type: 'start', now: 0 });
    s = e.reduce(s, { type: 'submit', input: 'Nosferatu', now: 1_000 });
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'unknown', message: "'Nosferatu' isn't in Films", typed: 'Nosferatu' });
    expect(s.chain).toHaveLength(0);
    s = e.reduce(s, { type: 'submit', input: 'Napoleon', now: 2_000 });
    expect(s.lastEvent).toMatchObject({ reject: 'unknown' });
    s = e.reduce(s, { type: 'submit', input: 'Jaws', now: 3_000 });
    expect(s.chain.map((c) => c.form)).toEqual(['Jaws']);
  });

  it('keeps every item for axes without required fields', () => {
    const e = createRunEngine(makePuzzle(withYearless, 'alphabetical'));
    let s = e.reduce(e.initialState(), { type: 'start', now: 0 });
    s = e.reduce(s, { type: 'submit', input: 'Nosferatu', now: 1_000 });
    expect(s.chain.map((c) => c.form)).toEqual(['Nosferatu']);
  });

  it('replayRun applies the same filter', () => {
    const s = replayRun(makePuzzle(withYearless, 'newer'), [
      { input: 'Nosferatu', atMs: 1_000 },
      { input: 'Jaws', atMs: 2_000 },
    ]);
    expect(s.chain.map((c) => c.form)).toEqual(['Jaws']);
    expect(s.wrongCount).toBe(1);
  });
});

// ---- replay ------------------------------------------------------------------------------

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

const POOL = [
  ...animals.items.flatMap((i) => [i.name, ...i.aliases, ...(i.plurals ?? [])]),
  'lions', 'tigers', 'elephnat', 'girafe', 'unicorn', 'dragon', 'AARDVARK', ' zebra ', '', '   ', 'x',
];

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

describe('replayRun', () => {
  it('reproduces live runs exactly (randomized)', () => {
    let longest = 0;
    let rejections = 0;
    let tights = 0;
    for (let seed = 1; seed <= 300; seed++) {
      const r = rng(seed);
      const axisId = ['alphabetical', 'longer'][seed % 2]!;
      const p = makePuzzle(animals, axisId);
      const e = createRunEngine(p);
      const epoch = Math.floor(r() * 1e12);
      let live = e.reduce(e.initialState(), { type: 'start', now: epoch });
      let t = 0;
      const n = Math.floor(r() * 45);
      for (let k = 0; k < n; k++) {
        t += r() < 0.15 ? 0 : Math.floor(r() * 4_000);
        if (r() < 0.2) live = e.reduce(live, { type: 'tick', now: epoch + t });
        live = e.reduce(live, { type: 'submit', input: POOL[Math.floor(r() * POOL.length)]!, now: epoch + t });
      }
      live = e.reduce(live, { type: 'tick', now: epoch + 10_000_000 });
      expect(live.status).toBe('ended');

      const replayed = replayRun(p, live.attempts);
      const a = comparable(live);
      const b = comparable(replayed);
      // A live run can end via tick (eventSeq + 1) or via a late submit (also + 1): same count.
      expect(b, `seed ${seed}`).toEqual(a);
      expect(replayed.deadline! - replayed.startedAt!).toBe(live.deadline! - live.startedAt!);
      longest = Math.max(longest, live.chain.length);
      rejections += live.wrongCount;
      tights += live.chain.filter((c) => c.tight).length;
    }
    // the random runs really exercised the engine
    expect(longest).toBeGreaterThanOrEqual(5);
    expect(rejections).toBeGreaterThan(100);
    expect(tights).toBeGreaterThan(20);
  }, 30_000); // 300 live runs + replays: generous timeout for loaded machines

  it('starts at 0 and ends at the final deadline', () => {
    const s = replayRun(puzzle, [
      { input: 'Lion', atMs: 1_000 },
      { input: 'Unicorn', atMs: 2_000 },
    ]);
    expect(s.startedAt).toBe(0);
    expect(s.deadline).toBe(24_000);
    expect(s.status).toBe('ended');
    expect(s.chain.map((c) => c.form)).toEqual(['Lion']);
    expect(s.wrongCount).toBe(1);
  });

  it('ignores attempts after the run has ended', () => {
    const s = replayRun(puzzle, [
      { input: 'Lion', atMs: 1_000 },
      { input: 'Tiger', atMs: 60_000 },
    ]);
    expect(s.chain.map((c) => c.form)).toEqual(['Lion']);
    expect(s.attempts).toEqual([{ input: 'Lion', atMs: 1_000 }]);
  });

  it('with nowMs, resumes a run that still has time left', () => {
    let live = started();
    live = submit(live, 'Aardvark', 2_000);
    live = submit(live, 'Bear', 4_000);
    live = submit(live, 'Dragon', 5_000);
    const resumed = replayRun(puzzle, live.attempts, 6_000);
    expect(resumed.status).toBe('running');
    expect(comparable(resumed)).toEqual(comparable(live));
    expect(resumed.deadline).toBe(live.deadline! - S);
    expect(replayRun(puzzle, live.attempts, 29_000).status).toBe('ended');
  });

  it('replays an empty run to an ended run with nothing in it', () => {
    const s = replayRun(puzzle, []);
    expect(s.status).toBe('ended');
    expect(s.chain).toEqual([]);
    expect(s.deadline).toBe(20_000);
  });
});

describe('resumeRun', () => {
  function liveRun() {
    let live = started();
    live = submit(live, 'Aardvark', 2_000);
    live = submit(live, 'Bear', 4_000);
    live = submit(live, 'Dragon', 5_000); // deadline S + 29_000
    return live;
  }

  it('returns the live state on the real clock when time remains', () => {
    const live = liveRun();
    const resumed = resumeRun(puzzle, live.attempts, S, S + 6_000);
    expect(resumed.status).toBe('running');
    expect(resumed.startedAt).toBe(S);
    expect(resumed.deadline).toBe(live.deadline);
    expect(comparable(resumed)).toEqual(comparable(live));
    expect(engine.timeLeftMs(resumed, S + 6_000)).toBe(23_000);
  });

  it('can be fed back into the live reducer and continues identically', () => {
    const live = liveRun();
    const resumed = resumeRun(puzzle, live.attempts, S, S + 6_000);
    const a = submit(live, 'Camel', 7_000);
    const b = submit(resumed, 'Camel', 7_000);
    expect(comparable(b)).toEqual(comparable(a));
    expect(b.deadline).toBe(a.deadline);
    expect(b.chain[2]!.atMs).toBe(7_000);
  });

  it('ends the run if the deadline has passed (now >= deadline)', () => {
    const live = liveRun();
    const atDeadline = resumeRun(puzzle, live.attempts, S, S + 29_000);
    expect(atDeadline.status).toBe('ended');
    expect(atDeadline.startedAt).toBe(S);
    expect(atDeadline.deadline).toBe(S + 29_000);
    expect(atDeadline.chain).toHaveLength(2);
    expect(engine.timeLeftMs(atDeadline, S + 29_000)).toBe(0);
    expect(resumeRun(puzzle, live.attempts, S, S + 28_999).status).toBe('running');
    expect(resumeRun(puzzle, live.attempts, S, S + 999_999).status).toBe('ended');
  });

  it('resumes a run with no attempts yet', () => {
    const s = resumeRun(puzzle, [], S, S + 5_000);
    expect(s.status).toBe('running');
    expect(s.deadline).toBe(S + 20_000);
    expect(engine.timeLeftMs(s, S + 5_000)).toBe(15_000);
  });
});

describe('toRunResult', () => {
  it('builds the saved/submitted result', () => {
    let s = play(['Aardvark', 'Alligator', 'unicorn']);
    s = tick(s, 60_000);
    const r = toRunResult(puzzle, s, 'daily', S + 60_000);
    expect(r).toEqual({
      puzzleId: puzzle.id,
      puzzleNumber: 1,
      mode: 'daily',
      score: s.score,
      altitude: 2,
      bestComboStreak: 1,
      chain: s.chain,
      attempts: s.attempts,
      startedAt: new Date(S).toISOString(),
      endedAt: new Date(S + 60_000).toISOString(),
    });
    expect(toRunResult(puzzle, s, 'archive', S + 60_000).mode).toBe('archive');
  });
});
