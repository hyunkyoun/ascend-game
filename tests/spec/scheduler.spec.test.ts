import { describe, expect, it } from 'vitest';
import type { CategoryRow, PlanInput, ScheduledPuzzle } from '@ascend/scheduler';
import { DEFAULT_SCHEDULER_CONFIG, planSchedule } from '@ascend/scheduler';
import {
  AXES,
  FROM,
  addDays,
  axisCounts,
  axisRepeatViolations,
  baseInput,
  categoryCooldownViolations,
  horizonDates,
  makeCategories,
  makePairs,
  numberFor,
  row,
  sortedUpserts,
  tagViolations,
  timeline,
  weekday,
} from './scheduler.fixtures.ts';

/**
 * 60 days of history right before FROM: day k uses category c{k} and axis AXES[k % 3],
 * so the last existing row (FROM - 1) is 'newer', and c0..c59 are still cooling down.
 */
function history60(): ScheduledPuzzle[] {
  return Array.from({ length: 60 }, (_, k) => row(addDays(FROM, -60 + k), `c${k}`, AXES[k % 3]!));
}

const withHistory = (overrides: Partial<PlanInput> = {}) => baseInput({ existing: history60(), ...overrides });
const SEEDS = ['alpha', 'bravo', 'charlie', 'delta', 'echo'];

describe('scheduler defaults', () => {
  it('match the documented defaults', () => {
    expect(DEFAULT_SCHEDULER_CONFIG.horizonDays).toBe(30);
    expect(DEFAULT_SCHEDULER_CONFIG.categoryCooldownDays).toBe(60);
    expect(DEFAULT_SCHEDULER_CONFIG.tagCooldownDays).toBe(2);
  });

  it('weekday bands go Mon easy -> Sun hard', () => {
    const bands = DEFAULT_SCHEDULER_CONFIG.weekdayBands;
    expect(bands[1]).toBe('easy'); // Monday
    expect(bands[0]).toBe('hard'); // Sunday
  });
});

describe('planSchedule: horizon, dates and numbering', () => {
  it('fills every date in [fromDate, fromDate + horizonDays) exactly once, with no warnings', () => {
    const input = withHistory();
    const out = planSchedule(input);
    expect(out.warnings).toEqual([]);
    expect(sortedUpserts(out).map((r) => r.date)).toEqual(horizonDates(input));
  });

  it('respects a custom horizon length', () => {
    const input = withHistory({ config: { ...DEFAULT_SCHEDULER_CONFIG, horizonDays: 7 } });
    const out = planSchedule(input);
    expect(sortedUpserts(out).map((r) => r.date)).toEqual([0, 1, 2, 3, 4, 5, 6].map((i) => addDays(FROM, i)));
  });

  it('never touches dates before fromDate (even if pinned)', () => {
    const input = withHistory({ pinned: [{ date: addDays(FROM, -1), categoryId: 'c100', axisId: 'alphabetical' }] });
    const out = planSchedule(input);
    for (const r of out.upserts) expect(r.date >= FROM, `${r.date} is before ${FROM}`).toBe(true);
    for (const w of out.warnings) expect(w.date >= FROM, `warning for ${w.date}`).toBe(true);
  });

  it('numbers puzzles from the launch date: number = days(date - launchDate) + 1', () => {
    const out = planSchedule(withHistory());
    for (const r of out.upserts) expect(r.number, r.date).toBe(numberFor(r.date));
    expect(sortedUpserts(out)[0]!.number).toBe(60); // 2027-03-01 is day 60 after 2027-01-01 launch
  });

  it('marks generated rows with source "scheduler"', () => {
    const out = planSchedule(withHistory());
    for (const r of out.upserts) expect(r.source).toBe('scheduler');
  });
});

describe('planSchedule: axis rotation', () => {
  it.each(SEEDS)('never uses the same axis on consecutive days (seed %s)', (seed) => {
    const input = withHistory({ seed });
    expect(axisRepeatViolations(input, planSchedule(input))).toEqual([]);
  });

  it.each(SEEDS)('the first new day differs from the last existing row before fromDate (seed %s)', (seed) => {
    for (const lastAxis of AXES) {
      const input = baseInput({ seed, existing: [row(addDays(FROM, -1), 'c0', lastAxis)] });
      const first = sortedUpserts(planSchedule(input))[0]!;
      expect(first.date).toBe(FROM);
      expect(first.axisId, `after ${lastAxis}`).not.toBe(lastAxis);
    }
  });

  it.each(SEEDS)('balances axis usage over the horizon (seed %s)', (seed) => {
    const counts = axisCounts(planSchedule(withHistory({ seed })).upserts);
    const values = AXES.map((a) => counts[a] ?? 0);
    expect(Math.max(...values) - Math.min(...values), JSON.stringify(counts)).toBeLessThanOrEqual(2);
  });

  it('a newly added axis catches up: it is used more than the established axes', () => {
    // 90 days of history using only alphabetical/longer, on (now inactive) old categories.
    const old: CategoryRow[] = Array.from({ length: 90 }, (_, k) => ({ id: `old${k}`, tags: [`old${k}`], active: false }));
    const existing = old.map((c, k) => row(addDays(FROM, -90 + k), c.id, k % 2 === 0 ? 'alphabetical' : 'longer'));
    const active = makeCategories(120);
    const input = baseInput({ existing, categories: [...active, ...old], pairs: makePairs(active) });
    const out = planSchedule(input);
    const counts = axisCounts(out.upserts);
    expect(counts.newer ?? 0, JSON.stringify(counts)).toBeGreaterThan(counts.alphabetical ?? 0);
    expect(counts.newer ?? 0, JSON.stringify(counts)).toBeGreaterThan(counts.longer ?? 0);
    expect(axisRepeatViolations(input, out)).toEqual([]);
  });
});

describe('planSchedule: category cooldown', () => {
  it.each(SEEDS)('no category repeats within 60 days by default, counting existing history (seed %s)', (seed) => {
    const input = withHistory({ seed });
    expect(categoryCooldownViolations(input, planSchedule(input))).toEqual([]);
  });

  it('never uses a category twice within the default 30-day horizon', () => {
    const out = planSchedule(withHistory());
    const ids = out.upserts.map((r) => r.categoryId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('honours a custom cooldown and allows reuse once it has passed', () => {
    // 12 categories, 20 days, cooldown 10: every day is fillable only by reusing categories.
    const categories: CategoryRow[] = Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, tags: [`only${i}`], active: true }));
    const pairs = makePairs(categories).map((p) => ({ ...p, band: 'medium' as const }));
    const config = {
      ...DEFAULT_SCHEDULER_CONFIG,
      horizonDays: 20,
      categoryCooldownDays: 10,
      weekdayBands: Array(7).fill('medium') as typeof DEFAULT_SCHEDULER_CONFIG.weekdayBands,
    };
    const input = baseInput({ categories, pairs, config });
    const out = planSchedule(input);
    expect(categoryCooldownViolations(input, out)).toEqual([]);
    expect(out.warnings).toEqual([]);
    expect(out.upserts).toHaveLength(20);
  });
});

describe('planSchedule: tag cooldown', () => {
  it.each(SEEDS)('no shared tag with the previous 2 days, counting existing rows (seed %s)', (seed) => {
    const input = withHistory({ seed });
    expect(tagViolations(input, planSchedule(input))).toEqual([]);
  });

  it('the first new days avoid the tags of the last two existing rows', () => {
    // c0 = [t0, u0], c1 = [t1, u1]
    const existing = [row(addDays(FROM, -2), 'c1', 'longer'), row(addDays(FROM, -1), 'c0', 'alphabetical')];
    for (const seed of SEEDS) {
      const input = baseInput({ seed, existing });
      const out = planSchedule(input);
      expect(tagViolations(input, out)).toEqual([]);
    }
  });
});

describe('planSchedule: weekday difficulty bands', () => {
  it('each day gets the band configured for its weekday, from a pair in that band', () => {
    const input = withHistory();
    const out = planSchedule(input);
    const pairBand = new Map(input.pairs.map((p) => [`${p.categoryId}|${p.axisId}`, p.band]));
    for (const r of out.upserts) {
      const expected = input.config.weekdayBands[weekday(r.date)];
      expect(r.band, r.date).toBe(expected);
      expect(pairBand.get(`${r.categoryId}|${r.axisId}`), r.date).toBe(expected);
    }
  });

  it('follows a custom weekday pattern', () => {
    const config = { ...DEFAULT_SCHEDULER_CONFIG, weekdayBands: Array(7).fill('hard') as typeof DEFAULT_SCHEDULER_CONFIG.weekdayBands };
    const out = planSchedule(withHistory({ config }));
    expect(out.upserts.length).toBeGreaterThan(0);
    for (const r of out.upserts) expect(r.band).toBe('hard');
  });
});

describe('planSchedule: pinned puzzles', () => {
  const pinDate = addDays(FROM, 3);
  const pinned = [{ date: pinDate, categoryId: 'c100', axisId: 'longer' }];

  it('a pinned date always gets the pinned category and axis, with source "pinned"', () => {
    const out = planSchedule(withHistory({ pinned }));
    const r = out.upserts.find((u) => u.date === pinDate);
    expect(r).toMatchObject({ date: pinDate, number: numberFor(pinDate), categoryId: 'c100', axisId: 'longer', source: 'pinned' });
  });

  it('a pin replaces an existing scheduler row on that date', () => {
    const replaced = addDays(FROM, 5);
    const existing = [...history60(), row(replaced, 'c102', 'alphabetical')];
    const out = planSchedule(withHistory({ existing, pinned: [{ date: replaced, categoryId: 'c101', axisId: 'newer' }] }));
    expect(out.upserts.find((u) => u.date === replaced)).toMatchObject({ categoryId: 'c101', axisId: 'newer', source: 'pinned' });
  });

  it('the days around a pin still follow the rules (no repeated axis after it, pinned category cooling down)', () => {
    for (const seed of SEEDS) {
      const input = withHistory({ seed, pinned });
      const out = planSchedule(input);
      const after = out.upserts.find((u) => u.date === addDays(pinDate, 1));
      expect(after?.axisId).not.toBe('longer');
      expect(axisRepeatViolations(input, out)).toEqual([]);
      expect(categoryCooldownViolations(input, out)).toEqual([]);
      expect(out.upserts.filter((u) => u.categoryId === 'c100')).toHaveLength(1);
    }
  });

  it('pinned rows plus scheduled rows still cover the whole horizon', () => {
    const input = withHistory({ pinned });
    const out = planSchedule(input);
    expect(sortedUpserts(out).map((r) => r.date)).toEqual(horizonDates(input));
  });
});

describe('planSchedule: eligibility', () => {
  it('only uses playable pairs of active categories on enabled axes', () => {
    const categories = makeCategories(120).map((c, i) => (i >= 60 && i < 80 ? { ...c, active: false } : c));
    const pairs = [
      ...makePairs(categories).map((p) => (p.axisId === 'newer' && Number(p.categoryId.slice(1)) < 60 ? { ...p, playable: false } : p)),
      // pairs for an axis that is not enabled
      ...makePairs(categories, ['height']),
    ];
    const input = baseInput({ categories, pairs });
    const out = planSchedule(input);
    const active = new Set(categories.filter((c) => c.active).map((c) => c.id));
    const playable = new Set(pairs.filter((p) => p.playable).map((p) => `${p.categoryId}|${p.axisId}`));

    expect(out.upserts.length).toBe(input.config.horizonDays);
    for (const r of out.upserts) {
      expect(active.has(r.categoryId), `${r.date}: ${r.categoryId} is inactive`).toBe(true);
      expect(input.axisIds, `${r.date}: axis ${r.axisId} not enabled`).toContain(r.axisId);
      expect(playable.has(`${r.categoryId}|${r.axisId}`), `${r.date}: ${r.categoryId}|${r.axisId} not playable`).toBe(true);
    }
  });
});

describe('planSchedule: warnings when a day cannot be filled', () => {
  it('with no playable pairs, schedules nothing and warns for every date', () => {
    const input = baseInput({ pairs: makePairs(makeCategories(120)).map((p) => ({ ...p, playable: false })) });
    const out = planSchedule(input);
    expect(out.upserts).toEqual([]);
    expect(out.warnings.map((w) => w.date).sort()).toEqual(horizonDates(input));
    for (const w of out.warnings) expect(w.reason.length).toBeGreaterThan(0);
  });

  it('with a single category, fills at most one day and warns for every other date instead of breaking the cooldown', () => {
    const categories = makeCategories(1);
    const input = baseInput({ categories, pairs: makePairs(categories), config: { ...DEFAULT_SCHEDULER_CONFIG, horizonDays: 3 } });
    const out = planSchedule(input);
    expect(out.upserts.length).toBeLessThanOrEqual(1);
    const covered = [...out.upserts.map((r) => r.date), ...out.warnings.map((w) => w.date)].sort();
    expect(covered).toEqual(horizonDates(input));
    for (const w of out.warnings) expect(w.reason.length).toBeGreaterThan(0);
  });
});

describe('planSchedule: determinism', () => {
  it('returns identical output for the same input and seed', () => {
    expect(planSchedule(withHistory({ seed: 'same' }))).toEqual(planSchedule(withHistory({ seed: 'same' })));
  });

  it('every seed yields a schedule that satisfies all rules', () => {
    for (const seed of SEEDS) {
      const input = withHistory({ seed });
      const out = planSchedule(input);
      expect(out.warnings, seed).toEqual([]);
      expect(axisRepeatViolations(input, out), seed).toEqual([]);
      expect(categoryCooldownViolations(input, out), seed).toEqual([]);
      expect(tagViolations(input, out), seed).toEqual([]);
      expect(timeline(input, out)).toHaveLength(60 + 30);
    }
  });
});
