/**
 * Builders and rule checks for the scheduler spec tests.
 */
import type { Band, CategoryRow, PairRow, PlanInput, PlanOutput, ScheduledPuzzle } from '@ascend/scheduler';
import { DEFAULT_SCHEDULER_CONFIG } from '@ascend/scheduler';

export const AXES = ['alphabetical', 'longer', 'newer'] as const;
export const BANDS: Band[] = ['easy', 'medium', 'hard'];
const DAY = 86_400_000;

export const LAUNCH = '2027-01-01';
export const FROM = '2027-03-01';

export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
}

export function weekday(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

export function numberFor(date: string, launch = LAUNCH): number {
  return daysBetween(launch, date) + 1;
}

/**
 * `count` active categories c0..c{count-1}, each tagged with two tags from small pools
 * (7 and 5, coprime with the 3 bands so tags and bands don't correlate).
 */
export function makeCategories(count: number): CategoryRow[] {
  return Array.from({ length: count }, (_, i) => ({ id: `c${i}`, tags: [`t${i % 7}`, `u${i % 5}`], active: true }));
}

/** Every category x axis is playable; the band rotates so every category has every band on some axis. */
export function makePairs(categories: { id: string }[], axisIds: readonly string[] = AXES): PairRow[] {
  return categories.flatMap((c, i) =>
    axisIds.map((axisId, j) => {
      const band = BANDS[(i + j) % 3]!;
      return { categoryId: c.id, axisId, playable: true, band, difficulty: band === 'easy' ? 0.2 : band === 'medium' ? 0.5 : 0.8 };
    }),
  );
}

export function row(date: string, categoryId: string, axisId: string, source: ScheduledPuzzle['source'] = 'scheduler'): ScheduledPuzzle {
  return { date, number: numberFor(date), categoryId, axisId, band: DEFAULT_SCHEDULER_CONFIG.weekdayBands[weekday(date)]!, source };
}

export function baseInput(overrides: Partial<PlanInput> = {}): PlanInput {
  const categories = makeCategories(120);
  return {
    fromDate: FROM,
    launchDate: LAUNCH,
    config: DEFAULT_SCHEDULER_CONFIG,
    existing: [],
    pinned: [],
    pairs: makePairs(categories),
    categories,
    axisIds: [...AXES],
    seed: 'spec-seed',
    ...overrides,
  };
}

/** Existing rows and upserts merged by date (upserts replace existing rows), sorted by date. */
export function timeline(input: PlanInput, output: PlanOutput): ScheduledPuzzle[] {
  const byDate = new Map<string, ScheduledPuzzle>();
  for (const r of input.existing) byDate.set(r.date, r);
  for (const r of output.upserts) byDate.set(r.date, r);
  return [...byDate.values()].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
}

export function sortedUpserts(output: PlanOutput): ScheduledPuzzle[] {
  return [...output.upserts].sort((x, y) => (x.date < y.date ? -1 : 1));
}

export function horizonDates(input: PlanInput): string[] {
  return Array.from({ length: input.config.horizonDays }, (_, i) => addDays(input.fromDate, i));
}

/** Violations of "never the same axis as the previous day", for non-pinned upserts. */
export function axisRepeatViolations(input: PlanInput, output: PlanOutput): string[] {
  const all = timeline(input, output);
  const byDate = new Map(all.map((r) => [r.date, r]));
  return output.upserts
    .filter((r) => r.source !== 'pinned')
    .flatMap((r) => {
      const prev = byDate.get(addDays(r.date, -1));
      return prev && prev.axisId === r.axisId ? [`${r.date}: ${r.axisId} repeats ${prev.date}`] : [];
    });
}

/** Violations of the category cooldown (looking back from each non-pinned upsert). */
export function categoryCooldownViolations(input: PlanInput, output: PlanOutput): string[] {
  const all = timeline(input, output);
  const cooldown = input.config.categoryCooldownDays;
  return output.upserts
    .filter((r) => r.source !== 'pinned')
    .flatMap((r) =>
      all
        .filter((o) => o !== r && o.categoryId === r.categoryId && o.date < r.date && daysBetween(o.date, r.date) < cooldown)
        .map((o) => `${r.date}: ${r.categoryId} was used ${daysBetween(o.date, r.date)} days earlier (${o.date})`),
    );
}

/** Violations of "no shared tag with the previous tagCooldownDays days" for non-pinned upserts. */
export function tagViolations(input: PlanInput, output: PlanOutput): string[] {
  const all = timeline(input, output);
  const byDate = new Map(all.map((r) => [r.date, r]));
  const tags = new Map(input.categories.map((c) => [c.id, c.tags]));
  return output.upserts
    .filter((r) => r.source !== 'pinned')
    .flatMap((r) => {
      const mine = tags.get(r.categoryId) ?? [];
      const out: string[] = [];
      for (let d = 1; d <= input.config.tagCooldownDays; d++) {
        const prev = byDate.get(addDays(r.date, -d));
        if (!prev) continue;
        const shared = (tags.get(prev.categoryId) ?? []).filter((t) => mine.includes(t));
        if (shared.length) out.push(`${r.date}: ${r.categoryId} shares ${shared.join(',')} with ${prev.date} (${prev.categoryId})`);
      }
      return out;
    });
}

export function axisCounts(rows: ScheduledPuzzle[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of rows) counts[r.axisId] = (counts[r.axisId] ?? 0) + 1;
  return counts;
}
