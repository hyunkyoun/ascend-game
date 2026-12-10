import { describe, expect, it } from 'vitest';
import type { RunEngine, RunState } from '@ascend/engine';
import { createRunEngine, getAxis, replayRun, toRunResult } from '@ascend/engine';
import { animals, films, makePuzzle } from '../fixtures/puzzles.ts';

/** Run start, as epoch ms. Every `now` in these tests is T0 + an offset. */
const T0 = Date.UTC(2027, 0, 1, 12, 0, 0);
const at = (ms: number) => T0 + ms;

const puzzle = makePuzzle(animals, 'alphabetical');

function started(engine: RunEngine = createRunEngine(puzzle)): RunState {
  return engine.reduce(engine.initialState(), { type: 'start', now: T0 });
}

/** Submit a sequence of [input, msSinceStart] pairs, starting from a fresh started run. */
function play(steps: [string, number][], engine: RunEngine = createRunEngine(puzzle)): RunState {
  let s = started(engine);
  for (const [input, ms] of steps) s = engine.reduce(s, { type: 'submit', input, now: at(ms) });
  return s;
}

function submit(engine: RunEngine, s: RunState, input: string, ms: number): RunState {
  return engine.reduce(s, { type: 'submit', input, now: at(ms) });
}

const remaining = (s: RunState) => (s.deadline ?? NaN) - T0; // deadline as ms after start

describe('createRunEngine', () => {
  it('exposes the puzzle and its registered axis', () => {
    const engine = createRunEngine(puzzle);
    expect(engine.puzzle).toBe(puzzle);
    expect(engine.axis).toBe(getAxis('alphabetical'));
  });

  it('initial state is ready and empty', () => {
    const s = createRunEngine(puzzle).initialState();
    expect(s.status).toBe('ready');
    expect(s.startedAt).toBeNull();
    expect(s.deadline).toBeNull();
    expect(s.chain).toEqual([]);
    expect(s.attempts).toEqual([]);
    expect(s.usedItemIds.size).toBe(0);
    expect(s.score).toBe(0);
    expect(s.comboStreak).toBe(0);
    expect(s.bestComboStreak).toBe(0);
    expect(s.wrongCount).toBe(0);
    expect(s.eventSeq).toBe(0);
    expect(s.lastEvent).toBeNull();
  });
});

describe('run: start and timer', () => {
  it('start sets status running, startedAt = now and a 20s deadline', () => {
    const s = started();
    expect(s.status).toBe('running');
    expect(s.startedAt).toBe(T0);
    expect(s.deadline).toBe(at(20_000));
  });

  it('a second start while running is ignored', () => {
    const engine = createRunEngine(puzzle);
    const s = engine.reduce(started(engine), { type: 'start', now: at(5_000) });
    expect(s.startedAt).toBe(T0);
    expect(s.deadline).toBe(at(20_000));
  });

  it('submits before start are ignored', () => {
    const engine = createRunEngine(puzzle);
    const s = engine.reduce(engine.initialState(), { type: 'submit', input: 'Lion', now: T0 });
    expect(s.status).toBe('ready');
    expect(s.chain).toEqual([]);
    expect(s.attempts).toEqual([]);
  });

  it('each correct answer adds 5 seconds', () => {
    const s = play([['Aardvark', 1_000], ['Bear', 2_000]]);
    expect(remaining(s)).toBe(30_000);
  });

  it('there is no cap on the time bank', () => {
    const ten = ['Aardvark', 'Alligator', 'Bear', 'Beaver', 'Butterfly', 'Camel', 'Cat', 'Chimpanzee', 'Cougar', 'Crocodile'];
    const engine = createRunEngine(puzzle);
    const s = play(ten.map((name, i) => [name, 100 * (i + 1)]), engine);
    expect(s.chain).toHaveLength(10);
    expect(remaining(s)).toBe(20_000 + 10 * 5_000);
    expect(engine.timeLeftMs(s, at(1_000))).toBe(69_000);
  });

  it('a tick just before the deadline keeps the run going; a tick at the deadline ends it', () => {
    const engine = createRunEngine(puzzle);
    const s1 = engine.reduce(started(engine), { type: 'tick', now: at(19_999) });
    expect(s1.status).toBe('running');
    const s2 = engine.reduce(s1, { type: 'tick', now: at(20_000) });
    expect(s2.status).toBe('ended');
    expect(s2.lastEvent).toEqual({ kind: 'ended' });
  });

  it('a submit at exactly the deadline ends the run and discards the input', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Lion', 20_000);
    expect(s.status).toBe('ended');
    expect(s.chain).toEqual([]);
    expect(s.attempts).toEqual([]);
    expect(s.score).toBe(0);
    expect(s.lastEvent).toEqual({ kind: 'ended' });
  });

  it('a submit after the deadline (without a tick) ends the run and discards the input', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Lion', 25_000);
    expect(s.status).toBe('ended');
    expect(s.chain).toEqual([]);
    expect(s.attempts).toEqual([]);
  });

  it('submits after the run has ended are ignored', () => {
    const engine = createRunEngine(puzzle);
    const ended = engine.reduce(started(engine), { type: 'tick', now: at(20_000) });
    const after = submit(engine, ended, 'Lion', 20_500);
    expect(after.status).toBe('ended');
    expect(after.chain).toEqual([]);
    expect(after.attempts).toEqual([]);
    expect(after.eventSeq).toBe(ended.eventSeq);
  });

  it('the deadline is wall-clock based: time passes between submits without ticks', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Aardvark', 19_000); // deadline -> 25s
    expect(engine.timeLeftMs(s, at(19_000))).toBe(6_000);
    expect(submit(engine, s, 'Bear', 24_999).status).toBe('running');
    expect(submit(engine, s, 'Bear', 25_000).status).toBe('ended');
  });
});

describe('run: wrong answers', () => {
  it('an unknown answer costs 1 second and is reported', () => {
    const s = play([['Unicorn', 1_000]]);
    expect(remaining(s)).toBe(19_000);
    expect(s.wrongCount).toBe(1);
    expect(s.chain).toEqual([]);
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'unknown', message: "'Unicorn' isn't in Animals", typed: 'Unicorn' });
  });

  it('a rule-breaking answer costs 1 second and is reported', () => {
    const s = play([['Lion', 1_000], ['Cat', 2_000]]);
    expect(remaining(s)).toBe(20_000 + 5_000 - 1_000);
    expect(s.wrongCount).toBe(1);
    expect(s.chain).toHaveLength(1);
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'rule', message: "Must come after 'Lion' alphabetically", typed: 'Cat' });
  });

  it('a duplicate (same item by another name) costs 1 second and is reported', () => {
    const s = play([['Cougar', 1_000], ['Puma', 2_000]]);
    expect(remaining(s)).toBe(20_000 + 5_000 - 1_000);
    expect(s.wrongCount).toBe(1);
    expect(s.chain).toHaveLength(1);
    expect(s.lastEvent).toEqual({ kind: 'rejected', reject: 'duplicate', message: "Already used 'Cougar'", typed: 'Puma' });
  });

  it('wrong answers cost no points', () => {
    const right = play([['Aardvark', 5_000], ['Bear', 10_000]]);
    const withWrongs = play([['Aardvark', 5_000], ['Unicorn', 6_000], ['Aardvark', 7_000], ['Bear', 10_000]]);
    expect(withWrongs.score).toBe(right.score);
    expect(withWrongs.wrongCount).toBe(2);
  });

  it('a wrong answer that pushes the deadline to or past now ends the run', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Unicorn', 19_500); // deadline 20s -> 19s <= now
    expect(s.status).toBe('ended');
    expect(s.wrongCount).toBe(1);
    expect(s.attempts).toHaveLength(1);
    expect(engine.timeLeftMs(s, at(19_500))).toBe(0);
  });

  it('a wrong answer landing the deadline exactly on now ends the run', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Unicorn', 19_000); // deadline 20s -> 19s == now
    expect(s.status).toBe('ended');
  });

  it('a wrong answer that leaves time on the clock does not end the run', () => {
    const engine = createRunEngine(puzzle);
    const s = submit(engine, started(engine), 'Unicorn', 18_999); // deadline 19s > now
    expect(s.status).toBe('running');
  });
});

describe('run: empty input', () => {
  it.each([[''], ['   '], ['\t']])('submitting %j is ignored: no penalty, no attempt, no event', (input) => {
    const engine = createRunEngine(puzzle);
    const before = submit(engine, started(engine), 'Aardvark', 1_000);
    const after = submit(engine, before, input, 2_000);
    expect(after.deadline).toBe(before.deadline);
    expect(after.wrongCount).toBe(0);
    expect(after.attempts).toHaveLength(1);
    expect(after.chain).toHaveLength(1);
    expect(after.eventSeq).toBe(before.eventSeq);
    expect(after.lastEvent).toEqual(before.lastEvent);
  });
});

describe('run: accepted answers', () => {
  it('records a chain entry with item id, form, typed text and atMs since start', () => {
    const s = play([['Pumas', 1_234]]);
    expect(s.chain).toHaveLength(1);
    const entry = s.chain[0]!;
    expect(entry.itemId).toBe('a7');
    expect(entry.form).toBe('Puma');
    expect(entry.typed).toBe('Pumas');
    expect(entry.atMs).toBe(1_234);
    expect(entry.tight).toBe(false);
    expect([...s.usedItemIds]).toEqual(['a7']);
    expect(s.lastEvent).toEqual({ kind: 'accepted', entry, comboStreak: 0 });
  });

  it('records every non-empty submit as an attempt with atMs since start', () => {
    const s = play([['Lion', 1_000], ['Cat', 1_500], ['Unicorn', 2_000], ['Tiger', 2_500]]);
    expect(s.attempts).toEqual([
      { input: 'Lion', atMs: 1_000 },
      { input: 'Cat', atMs: 1_500 },
      { input: 'Unicorn', atMs: 2_000 },
      { input: 'Tiger', atMs: 2_500 },
    ]);
  });

  it('applies the axis rule to the form the player used ("Puma" then "Dog" breaks alphabetical)', () => {
    const s = play([['Puma', 1_000], ['Dog', 2_000]]);
    expect(s.chain).toHaveLength(1);
    expect(s.lastEvent).toMatchObject({ kind: 'rejected', reject: 'rule', message: "Must come after 'Puma' alphabetically" });
  });

  it('reports a duplicate before a rule break ("Cougar" after "Puma")', () => {
    const s = play([['Puma', 1_000], ['Cougar', 2_000]]);
    expect(s.lastEvent).toMatchObject({ kind: 'rejected', reject: 'duplicate', message: "Already used 'Puma'" });
  });

  it('altitude is the chain length, and usedItemIds holds the accepted items', () => {
    const s = play([['Bear', 1_000], ['Unicorn', 2_000], ['Lion', 3_000], ['Zebra', 4_000]]);
    expect(s.chain.map((e) => e.itemId)).toEqual(['a3', 'a19', 'a30']);
    expect(new Set(s.usedItemIds)).toEqual(new Set(['a3', 'a19', 'a30']));
  });
});

describe('run: scoring, combo and speed through a full run', () => {
  // Alphabetical: tight = same first letter or the next letter.
  const steps: [string, number][] = [
    ['Aardvark', 1_000], //  1st: not tight; 1000ms from start -> speed. 100 + 25            = 125
    ['Alligator', 2_000], // tight x1 (a->a); 1000ms -> speed.      110 + 50 + 25             = 185
    ['Bear', 6_000], //      tight x1.5 (a->b); 4000ms -> no speed. 120 + 75                  = 195
    ['Beaver', 9_000], //    tight x2; exactly 3000ms -> speed.     130 + 100 + 25            = 255
    ['Camel', 12_001], //    tight x2.5; 3001ms -> no speed.        140 + 125                 = 265
    ['Cat', 13_000], //      tight x3; speed.                       150 + 150 + 25            = 325
    ['Cougar', 14_000], //   tight x3 (capped); speed.              160 + 150 + 25            = 335
    ['Elephant', 15_000], // c->e not tight: combo resets; speed.  170 + 25                  = 195
  ];
  const expectedTotals = [125, 185, 195, 255, 265, 325, 335, 195];

  it('scores each entry by base, combo tight bonus and speed bonus', () => {
    const s = play(steps);
    expect(s.chain.map((e) => e.points.total)).toEqual(expectedTotals);
    expect(s.chain.map((e) => e.points.base)).toEqual([100, 110, 120, 130, 140, 150, 160, 170]);
    expect(s.chain.map((e) => e.points.comboMultiplier)).toEqual([0, 1, 1.5, 2, 2.5, 3, 3, 0]);
    expect(s.chain.map((e) => e.points.tight)).toEqual([0, 50, 75, 100, 125, 150, 150, 0]);
    expect(s.chain.map((e) => e.points.speed)).toEqual([25, 25, 0, 25, 0, 25, 25, 25]);
    expect(s.chain.map((e) => e.tight)).toEqual([false, true, true, true, true, true, true, false]);
  });

  it('score is the sum of the chain entries', () => {
    const s = play(steps);
    expect(s.score).toBe(1880);
    expect(s.score).toBe(s.chain.reduce((sum, e) => sum + e.points.total, 0));
  });

  it('a non-tight correct answer resets the combo; best combo keeps the longest streak', () => {
    const s = play(steps);
    expect(s.comboStreak).toBe(0);
    expect(s.bestComboStreak).toBe(6);
  });

  it('the accepted event carries the current combo streak', () => {
    const engine = createRunEngine(puzzle);
    let s = started(engine);
    const streaks: number[] = [];
    for (const [input, ms] of steps) {
      s = submit(engine, s, input, ms);
      expect(s.lastEvent?.kind).toBe('accepted');
      if (s.lastEvent?.kind === 'accepted') streaks.push(s.lastEvent.comboStreak);
      expect(s.comboStreak).toBe(streaks.at(-1));
    }
    expect(streaks).toEqual([0, 1, 2, 3, 4, 5, 6, 0]);
  });

  it('wrong answers do not reset the combo', () => {
    const s = play([
      ['Aardvark', 1_000],
      ['Alligator', 5_000], // streak 1
      ['Unicorn', 6_000], //   unknown
      ['Aardvark', 6_500], //  duplicate
      ['Ant', 7_000], //       unknown
      ['Aardvark', 7_500], //  duplicate
      ['Bear', 12_000], //     streak 2 -> x1.5
    ]);
    expect(s.wrongCount).toBe(4);
    expect(s.comboStreak).toBe(2);
    expect(s.chain.at(-1)!.points.comboMultiplier).toBe(1.5);
  });

  it('a rule-breaking answer does not reset the combo either', () => {
    const s = play([
      ['Bear', 1_000],
      ['Beaver', 5_000], // streak 1
      ['Ant', 6_000], //    unknown
      ['Alligator', 7_000], // rule break (before Beaver)
      ['Camel', 12_000], // streak 2
    ]);
    expect(s.comboStreak).toBe(2);
    expect(s.bestComboStreak).toBe(2);
  });

  it('speed bonus for the first answer is measured from the run start (3000ms inclusive)', () => {
    expect(play([['Lion', 3_000]]).chain[0]!.points.speed).toBe(25);
    expect(play([['Lion', 3_001]]).chain[0]!.points.speed).toBe(0);
  });

  it('speed bonus is measured from the previous accepted answer, not from a wrong attempt', () => {
    // Lion at 10s, a wrong answer at 12s, Tiger at 13.5s: 3500ms since Lion -> no speed bonus.
    const s = play([['Lion', 10_000], ['Unicorn', 12_000], ['Tiger', 13_500]]);
    expect(s.chain[1]!.points.speed).toBe(0);
  });

  it('works with the Newer axis on item years', () => {
    const engine = createRunEngine(makePuzzle(films, 'newer'));
    let s = engine.reduce(engine.initialState(), { type: 'start', now: T0 });
    s = submit(engine, s, 'Jaws', 1_000); // 1975
    s = submit(engine, s, 'Alien', 2_000); // 1979: tight
    s = submit(engine, s, 'ET', 3_000); // 1982: tight, alias
    s = submit(engine, s, 'Psycho', 4_000); // 1960: rule break
    s = submit(engine, s, 'Titanic', 9_000); // 1997: not tight
    expect(s.chain.map((e) => e.form)).toEqual(['Jaws', 'Alien', 'E.T.', 'Titanic']);
    expect(s.chain.map((e) => e.tight)).toEqual([false, true, true, false]);
    expect(s.bestComboStreak).toBe(2);
    expect(s.wrongCount).toBe(1);
    expect(s.lastEvent).toMatchObject({ kind: 'accepted' });
  });
});

describe('run: eventSeq', () => {
  it('increments on every accepted, rejected and ended event', () => {
    const engine = createRunEngine(puzzle);
    const s0 = started(engine);
    const s1 = submit(engine, s0, 'Lion', 1_000);
    expect(s1.eventSeq).toBe(s0.eventSeq + 1);
    const s2 = submit(engine, s1, 'Unicorn', 2_000);
    expect(s2.eventSeq).toBe(s1.eventSeq + 1);
    const s3 = submit(engine, s2, 'Cat', 3_000);
    expect(s3.eventSeq).toBe(s2.eventSeq + 1);
    const s4 = engine.reduce(s3, { type: 'tick', now: at(60_000) });
    expect(s4.status).toBe('ended');
    expect(s4.eventSeq).toBeGreaterThan(s3.eventSeq);
  });

  it('a tick that does not end the run is not an event', () => {
    const engine = createRunEngine(puzzle);
    const s0 = submit(engine, started(engine), 'Lion', 1_000);
    const s1 = engine.reduce(s0, { type: 'tick', now: at(2_000) });
    expect(s1.status).toBe('running');
    expect(s1.eventSeq).toBe(s0.eventSeq);
    expect(s1.lastEvent).toEqual(s0.lastEvent);
  });
});

describe('run: timeLeftMs', () => {
  it('is 20s before the run starts', () => {
    const engine = createRunEngine(puzzle);
    expect(engine.timeLeftMs(engine.initialState(), T0)).toBe(20_000);
    expect(engine.timeLeftMs(engine.initialState(), at(999_999))).toBe(20_000);
  });

  it('is deadline - now while running', () => {
    const engine = createRunEngine(puzzle);
    const s = started(engine);
    expect(engine.timeLeftMs(s, T0)).toBe(20_000);
    expect(engine.timeLeftMs(s, at(7_250))).toBe(12_750);
  });

  it('never goes below 0, even if no tick has ended the run yet', () => {
    const engine = createRunEngine(puzzle);
    expect(engine.timeLeftMs(started(engine), at(25_000))).toBe(0);
  });

  it('is 0 after the run has ended', () => {
    const engine = createRunEngine(puzzle);
    const ended = engine.reduce(started(engine), { type: 'tick', now: at(20_000) });
    expect(engine.timeLeftMs(ended, at(20_000))).toBe(0);
    expect(engine.timeLeftMs(ended, T0)).toBe(0);
  });
});

describe('replayRun', () => {
  const liveSteps: [string, number][] = [
    ['Aardvark', 900],
    ['Alligator', 2_100],
    ['Unicorn', 2_600],
    ['Bear', 4_000],
    ['Bear', 4_500],
    ['Aardvark', 5_000],
    ['', 5_200],
    ['Dog', 9_000],
    ['Dolphin', 11_000],
    ['Puma', 12_500],
    ['Zebra', 30_000],
  ];

  function live(): RunState {
    const engine = createRunEngine(puzzle);
    const s = play(liveSteps, engine);
    return engine.reduce(s, { type: 'tick', now: s.deadline! });
  }

  it('reproduces the same ended state as live play', () => {
    const l = live();
    const r = replayRun(puzzle, l.attempts);
    expect(l.status).toBe('ended');
    expect(r.status).toBe('ended');
    expect(r.chain).toEqual(l.chain);
    expect(r.attempts).toEqual(l.attempts);
    expect(r.score).toBe(l.score);
    expect(r.bestComboStreak).toBe(l.bestComboStreak);
    expect(r.comboStreak).toBe(l.comboStreak);
    expect(r.wrongCount).toBe(l.wrongCount);
    expect(new Set(r.usedItemIds)).toEqual(new Set(l.usedItemIds));
    expect(r.deadline! - r.startedAt!).toBe(l.deadline! - l.startedAt!);
  });

  it('is deterministic', () => {
    const attempts = live().attempts;
    const a = replayRun(puzzle, attempts);
    const b = replayRun(puzzle, attempts);
    expect(a.chain).toEqual(b.chain);
    expect(a.score).toBe(b.score);
  });

  it('ignores attempts made after the deadline', () => {
    const attempts = [
      { input: 'Lion', atMs: 1_000 },
      { input: 'Tiger', atMs: 26_000 }, // deadline was 25s
    ];
    const r = replayRun(puzzle, attempts);
    expect(r.status).toBe('ended');
    expect(r.chain.map((e) => e.form)).toEqual(['Lion']);
  });

  it('leaves the run running when nowMs is before the final deadline (resume after reload)', () => {
    const attempts = [{ input: 'Lion', atMs: 1_000 }];
    const r = replayRun(puzzle, attempts, 10_000);
    expect(r.status).toBe('running');
    expect(r.chain).toHaveLength(1);
    expect(r.deadline! - r.startedAt!).toBe(25_000);
  });
});

describe('toRunResult', () => {
  it('builds the result to save from an ended run', () => {
    const engine = createRunEngine(puzzle);
    let s = play([['Bear', 1_000], ['Unicorn', 2_000], ['Beaver', 3_000], ['Cat', 4_000]], engine);
    s = engine.reduce(s, { type: 'tick', now: s.deadline! });
    const endedAt = s.deadline!;
    const result = toRunResult(puzzle, s, 'daily', endedAt);
    expect(result).toEqual({
      puzzleId: puzzle.id,
      puzzleNumber: puzzle.number,
      mode: 'daily',
      score: s.score,
      altitude: 3,
      bestComboStreak: s.bestComboStreak,
      chain: s.chain,
      attempts: s.attempts,
      startedAt: new Date(T0).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
    });
  });

  it('passes the archive mode through', () => {
    const engine = createRunEngine(puzzle);
    const s = engine.reduce(started(engine), { type: 'tick', now: at(20_000) });
    const result = toRunResult(makePuzzle(animals, 'alphabetical'), s, 'archive', at(20_000));
    expect(result.mode).toBe('archive');
    expect(result.altitude).toBe(0);
    expect(result.score).toBe(0);
  });
});
