import { describe, expect, it } from 'vitest';
import { planSchedule, toDay } from './planSchedule.ts';
import {
  DEFAULT_SCHEDULER_CONFIG,
  type Band,
  type CategoryRow,
  type PairRow,
  type PlanInput,
  type ScheduledPuzzle,
  type SchedulerConfig,
} from './types.ts';

// ------------------------------------------------------------------ fixtures

const DAY = 86_400_000;
const addDays = (date: string, n: number) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) + n * DAY).toISOString().slice(0, 10);
const diffDays = (a: string, b: string) => toDay(a) - toDay(b);
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

const LAUNCH = '2027-01-01'; // a Friday
const FROM = '2027-02-01'; // a Monday

const AXES = ['alphabetical', 'longer', 'newer'];
const BANDS: Band[] = ['easy', 'medium', 'hard'];

/** n categories, each with its own tag, playable on every axis in every band (band by index). */
function bigBank(n = 120, axes = AXES) {
  const categories: CategoryRow[] = [];
  const pairs: PairRow[] = [];
  for (let i = 0; i < n; i++) {
    const id = `cat-${String(i).padStart(3, '0')}`;
    categories.push({ id, tags: [`tag-${i}`], active: true });
    for (const axisId of axes) {
      const band = BANDS[(i + axes.indexOf(axisId)) % 3]!;
      pairs.push({ categoryId: id, axisId, playable: true, difficulty: BANDS.indexOf(band) / 2, band });
    }
  }
  return { categories, pairs };
}

function input(over: Partial<PlanInput> = {}, cfg: Partial<SchedulerConfig> = {}): PlanInput {
  const bank = bigBank();
  return {
    fromDate: FROM,
    launchDate: LAUNCH,
    config: { ...DEFAULT_SCHEDULER_CONFIG, ...cfg },
    existing: [],
    pinned: [],
    pairs: bank.pairs,
    categories: bank.categories,
    axisIds: AXES,
    seed: 'test-seed',
    ...over,
  };
}

/** Merge existing rows with upserts (upserts replace by date). */
function merged(existing: ScheduledPuzzle[], upserts: ScheduledPuzzle[]): ScheduledPuzzle[] {
  const m = new Map(existing.map((r) => [r.date, r]));
  for (const r of upserts) m.set(r.date, r);
  return [...m.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

function row(date: string, categoryId: string, axisId: string, extra: Partial<ScheduledPuzzle> = {}): ScheduledPuzzle {
  return { date, number: diffDays(date, LAUNCH) + 1, categoryId, axisId, band: 'medium', source: 'scheduler', ...extra };
}

/** History for the 31 days before FROM: rotating axes and distinct categories. */
function history(days = 31, startCat = 200): ScheduledPuzzle[] {
  const out: ScheduledPuzzle[] = [];
  for (let k = days; k >= 1; k--) {
    const date = addDays(FROM, -k);
    out.push(row(date, `hist-${startCat + k}`, AXES[k % 3]!));
  }
  return out;
}

// ------------------------------------------------------------------ tests

describe('planSchedule: basics', () => {
  it('fills every date in [fromDate, fromDate + horizonDays) with sequential numbers from launchDate', () => {
    const { upserts, warnings } = planSchedule(input());
    expect(warnings).toEqual([]);
    expect(upserts).toHaveLength(30);
    upserts.forEach((r, i) => {
      expect(r.date).toBe(addDays(FROM, i));
      expect(r.number).toBe(diffDays(r.date, LAUNCH) + 1);
      expect(r.source).toBe('scheduler');
    });
    expect(upserts[0]!.number).toBe(32); // Feb 1 is day 32 after Jan 1
  });

  it('respects horizonDays', () => {
    expect(planSchedule(input({}, { horizonDays: 7 })).upserts).toHaveLength(7);
    expect(planSchedule(input({}, { horizonDays: 0 })).upserts).toHaveLength(0);
  });

  it('numbers puzzle #1 on launch day and never schedules before launch', () => {
    const { upserts } = planSchedule(input({ fromDate: '2026-12-29', launchDate: LAUNCH }, { horizonDays: 7 }));
    expect(upserts.map((r) => r.date)).toEqual(['2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04']);
    expect(upserts[0]!.number).toBe(1);
  });

  it('never returns dates before fromDate, even with history and pins before it', () => {
    const existing = history();
    const pinned = [{ date: addDays(FROM, -1), categoryId: 'cat-001', axisId: 'longer' }];
    const { upserts } = planSchedule(input({ existing, pinned }));
    for (const r of upserts) expect(r.date >= FROM).toBe(true);
    expect(upserts.every((r) => diffDays(r.date, FROM) < 30)).toBe(true);
  });

  it('is deterministic for the same seed and input order, and differs for another seed', () => {
    const a = planSchedule(input());
    const b = planSchedule(input());
    expect(b).toEqual(a);
    const shuffled = input();
    shuffled.pairs = [...shuffled.pairs].reverse();
    shuffled.categories = [...shuffled.categories].reverse();
    expect(planSchedule(shuffled)).toEqual(a);
    const c = planSchedule(input({ seed: 'another-seed' }));
    expect(c.upserts.map((r) => r.categoryId)).not.toEqual(a.upserts.map((r) => r.categoryId));
  });

  it('is stable when re-run the next day on its own output (nothing changes)', () => {
    const first = planSchedule(input());
    const next = planSchedule(input({ fromDate: addDays(FROM, 1), existing: first.upserts }));
    // Only the newly exposed last day is new.
    expect(next.upserts.map((r) => r.date)).toEqual([addDays(FROM, 30)]);
  });
});

describe('planSchedule: axis rules', () => {
  it('never uses the same axis on consecutive days', () => {
    const { upserts } = planSchedule(input({}, { horizonDays: 60 }));
    for (let i = 1; i < upserts.length; i++) expect(upserts[i]!.axisId).not.toBe(upserts[i - 1]!.axisId);
  });

  it('never repeats the axis across the fromDate boundary (existing live row)', () => {
    for (const axisId of AXES) {
      const existing = [row(addDays(FROM, -1), 'hist-1', axisId)];
      const { upserts } = planSchedule(input({ existing, seed: `s-${axisId}` }));
      expect(upserts[0]!.axisId).not.toBe(axisId);
    }
  });

  it('avoids the axis of a pinned next day', () => {
    const pinDate = addDays(FROM, 5);
    for (const axisId of AXES) {
      const { upserts } = planSchedule(input({ pinned: [{ date: pinDate, categoryId: 'cat-050', axisId }] }));
      const all = merged([], upserts);
      expect(all.find((r) => r.date === addDays(pinDate, -1))!.axisId).not.toBe(axisId);
      expect(all.find((r) => r.date === addDays(pinDate, 1))!.axisId).not.toBe(axisId);
    }
  });

  it('only uses enabled axes', () => {
    const { upserts } = planSchedule(input({ axisIds: ['alphabetical', 'longer'] }));
    expect(new Set(upserts.map((r) => r.axisId))).toEqual(new Set(['alphabetical', 'longer']));
  });

  it('a new axis with zero history is picked whenever allowed until it catches up', () => {
    const bank = bigBank(150, [...AXES, 'shorter']);
    // 90 days of history using only the three old axes.
    const existing: ScheduledPuzzle[] = [];
    for (let k = 90; k >= 1; k--) existing.push(row(addDays(FROM, -k), `hist-${k}`, AXES[k % 3]!));
    const { upserts } = planSchedule(
      input({ existing, pairs: bank.pairs, categories: bank.categories, axisIds: [...AXES, 'shorter'] }, { horizonDays: 30 }),
    );
    // While far behind it is used every other day (it can't be used two days in a row).
    const first20 = upserts.slice(0, 20);
    first20.forEach((r, i) => {
      if (i % 2 === 0) expect(r.axisId).toBe('shorter');
      else expect(r.axisId).not.toBe('shorter');
    });
  });

  it('balances axes over time with no history', () => {
    const { upserts } = planSchedule(input({}, { horizonDays: 90 }));
    const counts = AXES.map((a) => upserts.filter((r) => r.axisId === a).length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(3);
  });
});

describe('planSchedule: category and tag cooldowns', () => {
  it('never repeats a category within categoryCooldownDays', () => {
    const existing = history(31);
    const { upserts } = planSchedule(input({ existing }, { horizonDays: 90 }));
    const all = merged(existing, upserts);
    const lastSeen = new Map<string, string>();
    for (const r of all) {
      const prev = lastSeen.get(r.categoryId);
      if (prev) expect(diffDays(r.date, prev)).toBeGreaterThan(60);
      lastSeen.set(r.categoryId, r.date);
    }
  });

  it('respects the category cooldown against history before fromDate', () => {
    const cats = bigBank(5);
    // Only cat-000 is playable on every axis; cats 1..4 too. History used cat-000 59 days ago.
    const existing = [row(addDays(FROM, -59), 'cat-000', 'newer')];
    const { upserts } = planSchedule(
      input({ existing, pairs: cats.pairs, categories: cats.categories }, { horizonDays: 1, categoryCooldownDays: 60, tagCooldownDays: 0 }),
    );
    expect(upserts[0]!.categoryId).not.toBe('cat-000');
  });

  it('allows a category again exactly categoryCooldownDays + 1 days later', () => {
    const one = { categories: [{ id: 'only', tags: [], active: true }], pairs: [{ categoryId: 'only', axisId: 'longer', playable: true, difficulty: 0.5, band: 'medium' as Band }] };
    const blocked = planSchedule(
      input({ existing: [row(addDays(FROM, -10), 'only', 'alphabetical')], ...one }, { horizonDays: 1, categoryCooldownDays: 10, tagCooldownDays: 0 }),
    );
    expect(blocked.upserts).toEqual([]);
    expect(blocked.warnings).toHaveLength(1);
    const ok = planSchedule(
      input({ existing: [row(addDays(FROM, -11), 'only', 'alphabetical')], ...one }, { horizonDays: 1, categoryCooldownDays: 10, tagCooldownDays: 0 }),
    );
    expect(ok.upserts[0]!.categoryId).toBe('only');
  });

  it('never shares a tag with the previous tagCooldownDays days', () => {
    // 30 categories over only 6 tags, so tag collisions are likely if unchecked.
    const categories: CategoryRow[] = [];
    const pairs: PairRow[] = [];
    for (let i = 0; i < 90; i++) {
      const id = `c${i}`;
      categories.push({ id, tags: [`t${i % 6}`, i % 2 ? 'odd' : 'even'], active: true });
      for (const axisId of AXES) pairs.push({ categoryId: id, axisId, playable: true, difficulty: 0.5, band: BANDS[i % 3]! });
    }
    // 'odd'/'even' alternate, so with tagCooldownDays 2 the 'odd'/'even' tag alone forbids
    // everything on day 3; use tagCooldownDays 1 for this shape.
    const { upserts, warnings } = planSchedule(input({ categories, pairs }, { horizonDays: 40, tagCooldownDays: 1, categoryCooldownDays: 30 }));
    const tags = new Map(categories.map((c) => [c.id, c.tags]));
    for (let i = 1; i < upserts.length; i++) {
      const a = tags.get(upserts[i]!.categoryId)!;
      const b = tags.get(upserts[i - 1]!.categoryId)!;
      if (diffDays(upserts[i]!.date, upserts[i - 1]!.date) === 1) expect(a.some((t) => b.includes(t))).toBe(false);
    }
    expect(warnings.filter((w) => w.reason.startsWith('No playable'))).toEqual([]);
  });

  it('checks tags across the fromDate boundary for tagCooldownDays days back', () => {
    const categories: CategoryRow[] = [
      { id: 'hist-a', tags: ['film'], active: true },
      { id: 'hist-b', tags: ['music'], active: true },
      { id: 'film-x', tags: ['film'], active: true },
      { id: 'music-x', tags: ['music'], active: true },
      { id: 'sport-x', tags: ['sport'], active: true },
    ];
    const pairs: PairRow[] = ['film-x', 'music-x', 'sport-x'].map((categoryId) => ({ categoryId, axisId: 'longer', playable: true, difficulty: 0.5, band: 'easy' }));
    const existing = [row(addDays(FROM, -2), 'hist-a', 'newer'), row(addDays(FROM, -1), 'hist-b', 'alphabetical')];
    const { upserts } = planSchedule(input({ existing, categories, pairs }, { horizonDays: 1, tagCooldownDays: 2 }));
    expect(upserts[0]!.categoryId).toBe('sport-x');
  });

  it('leaves a date unfilled with a warning when no pair satisfies the hard rules', () => {
    const categories: CategoryRow[] = [{ id: 'a', tags: [], active: true }];
    const pairs: PairRow[] = [{ categoryId: 'a', axisId: 'longer', playable: true, difficulty: 0.5, band: 'easy' }];
    const { upserts, warnings } = planSchedule(input({ categories, pairs }, { horizonDays: 3 }));
    expect(upserts).toHaveLength(1);
    expect(warnings.map((w) => w.date)).toEqual([addDays(FROM, 1), addDays(FROM, 2)]);
  });

  it('only uses playable pairs of active categories', () => {
    const bank = bigBank(90);
    const inactive = new Set(bank.categories.filter((_, i) => i % 2 === 0).map((c) => c.id));
    bank.categories.forEach((c) => (c.active = !inactive.has(c.id)));
    bank.pairs.forEach((p, i) => (p.playable = i % 5 !== 0));
    const { upserts } = planSchedule(input({ pairs: bank.pairs, categories: bank.categories }));
    for (const r of upserts) {
      expect(inactive.has(r.categoryId)).toBe(false);
      expect(bank.pairs.find((p) => p.categoryId === r.categoryId && p.axisId === r.axisId)!.playable).toBe(true);
    }
  });

  it('ignores pairs whose category is unknown', () => {
    const pairs: PairRow[] = [{ categoryId: 'ghost', axisId: 'longer', playable: true, difficulty: 0.5, band: 'easy' }];
    const { upserts, warnings } = planSchedule(input({ pairs, categories: [] }, { horizonDays: 1 }));
    expect(upserts).toEqual([]);
    expect(warnings).toHaveLength(1);
  });
});

describe('planSchedule: weekday bands', () => {
  it('uses the weekday band when available', () => {
    const { upserts, warnings } = planSchedule(input({}, { horizonDays: 28 }));
    expect(warnings).toEqual([]);
    for (const r of upserts) expect(r.band).toBe(DEFAULT_SCHEDULER_CONFIG.weekdayBands[weekdayOf(r.date)]);
  });

  it('falls back to the nearest band and records a warning', () => {
    // Only easy and medium pairs exist; hard days (Fri/Sat/Sun) must fall back to medium.
    const bank = bigBank(120);
    const pairs = bank.pairs.filter((p) => p.band !== 'hard');
    const { upserts, warnings } = planSchedule(input({ pairs }, { horizonDays: 14 }));
    expect(upserts).toHaveLength(14);
    for (const r of upserts) {
      const want = DEFAULT_SCHEDULER_CONFIG.weekdayBands[weekdayOf(r.date)];
      if (want === 'hard') {
        expect(r.band).toBe('medium');
        expect(warnings.find((w) => w.date === r.date)?.reason).toMatch(/hard.*medium/);
      } else {
        expect(r.band).toBe(want);
        expect(warnings.find((w) => w.date === r.date)).toBeUndefined();
      }
    }
  });

  it('falls back from easy to medium before hard', () => {
    const bank = bigBank(120);
    const pairs = bank.pairs.filter((p) => p.band !== 'easy');
    const { upserts } = planSchedule(input({ pairs }, { horizonDays: 14 }));
    for (const r of upserts) {
      if (DEFAULT_SCHEDULER_CONFIG.weekdayBands[weekdayOf(r.date)] === 'easy') expect(r.band).toBe('medium');
    }
  });

  it('honours a custom weekday pattern', () => {
    const weekdayBands: SchedulerConfig['weekdayBands'] = ['easy', 'easy', 'easy', 'easy', 'easy', 'easy', 'easy'];
    const { upserts } = planSchedule(input({}, { weekdayBands, horizonDays: 10 }));
    expect(upserts.every((r) => r.band === 'easy')).toBe(true);
  });
});

describe('planSchedule: pins and existing rows', () => {
  it('pinned dates win, replacing an existing scheduler row', () => {
    const date = addDays(FROM, 3);
    const existing = [row(date, 'cat-001', 'longer')];
    const pinned = [{ date, categoryId: 'cat-099', axisId: 'newer' }];
    const { upserts } = planSchedule(input({ existing, pinned }));
    const r = upserts.find((u) => u.date === date)!;
    expect(r).toMatchObject({ categoryId: 'cat-099', axisId: 'newer', source: 'pinned', number: diffDays(date, LAUNCH) + 1 });
  });

  it('a pin wins even if it breaks the rules (same axis as the live day, unplayable pair)', () => {
    const existing = [row(addDays(FROM, -1), 'hist', 'longer')];
    const pinned = [{ date: FROM, categoryId: 'not-a-pair', axisId: 'longer' }];
    const { upserts } = planSchedule(input({ existing, pinned }));
    expect(upserts[0]).toMatchObject({ date: FROM, categoryId: 'not-a-pair', axisId: 'longer', source: 'pinned' });
  });

  it('pinned row takes its band from the pair', () => {
    const date = addDays(FROM, 2);
    const pair = bigBank().pairs.find((p) => p.categoryId === 'cat-010' && p.axisId === 'newer')!;
    const { upserts } = planSchedule(input({ pinned: [{ date, categoryId: 'cat-010', axisId: 'newer' }] }));
    expect(upserts.find((u) => u.date === date)!.band).toBe(pair.band);
  });

  it('does not return an existing pinned row that already matches its pin', () => {
    const date = addDays(FROM, 2);
    const pair = bigBank().pairs.find((p) => p.categoryId === 'cat-010' && p.axisId === 'newer')!;
    const existing = [row(date, 'cat-010', 'newer', { source: 'pinned', band: pair.band })];
    const { upserts } = planSchedule(input({ existing, pinned: [{ date, categoryId: 'cat-010', axisId: 'newer' }] }));
    expect(upserts.find((u) => u.date === date)).toBeUndefined();
  });

  it('ignores pins outside the range', () => {
    const pinned = [
      { date: addDays(FROM, -1), categoryId: 'cat-001', axisId: 'longer' },
      { date: addDays(FROM, 30), categoryId: 'cat-002', axisId: 'longer' },
    ];
    const { upserts } = planSchedule(input({ pinned }));
    expect(upserts.some((r) => r.source === 'pinned')).toBe(false);
  });

  it('keeps valid existing scheduler rows in range and does not return them', () => {
    const first = planSchedule(input()).upserts;
    const again = planSchedule(input({ existing: first, seed: 'different-seed' }));
    expect(again.upserts).toEqual([]);
  });

  it('replaces an existing row that now violates a rule (axis disabled / category inactive)', () => {
    const first = planSchedule(input()).upserts;
    const target = first[10]!;
    const bank = bigBank();
    bank.categories.find((c) => c.id === target.categoryId)!.active = false;
    const res = planSchedule(input({ existing: first, categories: bank.categories }));
    expect(res.upserts.map((r) => r.date)).toContain(target.date);
    expect(res.upserts.find((r) => r.date === target.date)!.categoryId).not.toBe(target.categoryId);
  });

  it('replaces an existing row whose axis matches a newly pinned next day', () => {
    const first = planSchedule(input()).upserts;
    const day5 = first[5]!;
    const pinned = [{ date: first[6]!.date, categoryId: 'cat-119', axisId: day5.axisId }];
    const res = planSchedule(input({ existing: first, pinned }));
    const all = merged(first, res.upserts);
    for (let i = 1; i < all.length; i++) expect(all[i]!.axisId).not.toBe(all[i - 1]!.axisId);
  });

  it('keeps existing admin rows in range as they are', () => {
    const date = addDays(FROM, 4);
    const existing = [row(date, 'cat-007', 'newer', { source: 'admin', band: 'hard' })];
    const { upserts } = planSchedule(input({ existing }));
    expect(upserts.find((r) => r.date === date)).toBeUndefined();
    const all = merged(existing, upserts);
    const i = all.findIndex((r) => r.date === date);
    expect(all[i - 1]!.axisId).not.toBe('newer');
    expect(all[i + 1]!.axisId).not.toBe('newer');
    expect(all.filter((r) => r.categoryId === 'cat-007')).toHaveLength(1);
  });

  it('a removed pin leaves an orphan pinned row that is re-validated like a scheduler row', () => {
    const first = planSchedule(input()).upserts;
    const orphan = { ...first[3]!, source: 'pinned' as const };
    const existing = first.map((r) => (r.date === orphan.date ? orphan : r));
    expect(planSchedule(input({ existing })).upserts).toEqual([]);
  });

  it('fixes the number of an existing row if it is wrong', () => {
    const existing = [row(FROM, 'cat-005', 'longer', { number: 999 })];
    const { upserts } = planSchedule(input({ existing }));
    expect(upserts[0]).toMatchObject({ date: FROM, categoryId: 'cat-005', number: 32 });
  });

  it('rejects malformed dates', () => {
    expect(() => planSchedule(input({ fromDate: '2027-2-1' }))).toThrow();
    expect(() => planSchedule(input({ fromDate: '2027-02-30' }))).toThrow();
  });
});
