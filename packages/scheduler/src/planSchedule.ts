import type { Band, PairRow, PlanInput, PlanOutput, ScheduledPuzzle } from './types.ts';

/**
 * Rules (all from config): pinned dates win; existing scheduler rows in range are kept unless
 * a pin replaces them or they now violate a rule; never the same axis as the previous day;
 * prefer the least-used axis over the trailing window (so new axes catch up); no category
 * within categoryCooldownDays; band follows weekdayBands; no shared tag with the previous
 * tagCooldownDays; only playable pairs of active categories; deterministic for a given seed.
 *
 * Implementation notes (the precise semantics, so callers and tests can rely on them):
 * - Range: dates in [max(fromDate, launchDate), fromDate + horizonDays). Nothing outside it is
 *   ever returned. Every existing row dated before the range is history.
 * - `upserts` contains only rows that are new or changed. An existing row that is kept
 *   unchanged is not returned.
 * - Fixed rows: a pin for the date (always wins; source 'pinned') and an existing row with
 *   source 'admin' (an admin's explicit choice; kept as is). Other existing rows (source
 *   'scheduler', or 'pinned' whose pin was removed) are re-validated and replaced if invalid.
 * - Hard rules for scheduler-chosen rows (never relaxed; if nothing satisfies them the date is
 *   left unfilled and a warning is recorded):
 *     * the pair is playable, its category is active and its axis is enabled;
 *     * axis differs from the previous day's axis and from the next day's axis if that day is fixed;
 *     * category not used on any day d +- k for 1 <= k <= categoryCooldownDays
 *       (history and decided days before, fixed days after);
 *     * no shared tag with any day d +- k for 1 <= k <= tagCooldownDays (same sources).
 * - Soft rules, in priority order:
 *     1. band = weekdayBands[getUTCDay(date)]; if no candidate has it, the nearest band(s)
 *        (easy < medium < hard) are used and a warning is recorded for the date;
 *     2. least-used axis among the remaining candidates, counting days d-k for
 *        1 <= k <= axisBalanceWindowDays (ties broken by the seeded RNG);
 *     3. category picked by the seeded RNG (seeded per date, so a date's pick does not depend
 *        on how many dates were planned before it in this call).
 * - number = days(date - launchDate) + 1.
 */
export function planSchedule(input: PlanInput): PlanOutput {
  const { config } = input;
  const fromDay = toDay(input.fromDate);
  const launchDay = toDay(input.launchDate);
  const startDay = Math.max(fromDay, launchDay);
  const endDay = fromDay + Math.max(0, Math.floor(config.horizonDays)); // exclusive

  const axisEnabled = new Set(input.axisIds);
  const categoryById = new Map(input.categories.map((c) => [c.id, c]));
  const pairByKey = new Map<string, PairRow>();
  for (const p of input.pairs) pairByKey.set(pairKey(p.categoryId, p.axisId), p);

  const isUsablePair = (categoryId: string, axisId: string): boolean => {
    const pair = pairByKey.get(pairKey(categoryId, axisId));
    return !!pair && pair.playable && axisEnabled.has(axisId) && categoryById.get(categoryId)?.active === true;
  };

  // Candidate pool, deduplicated and sorted so RNG picks don't depend on input order.
  const candidates = [...pairByKey.values()]
    .filter((p) => isUsablePair(p.categoryId, p.axisId))
    .sort((a, b) => cmp(a.categoryId, b.categoryId) || cmp(a.axisId, b.axisId));

  const pinByDay = new Map<number, { categoryId: string; axisId: string }>();
  for (const p of input.pinned) {
    const d = toDay(p.date);
    if (d >= startDay && d < endDay) pinByDay.set(d, p);
  }

  const existingByDay = new Map<number, ScheduledPuzzle>();
  for (const r of input.existing) existingByDay.set(toDay(r.date), r);

  // decided: history (before the range) plus every date in the range planned so far.
  const decided = new Map<number, { categoryId: string; axisId: string }>();
  for (const [d, r] of existingByDay) if (d < startDay) decided.set(d, r);

  // fixed: rows in the range that the scheduler must not change (pins, admin rows).
  const fixed = new Map<number, { categoryId: string; axisId: string }>();
  for (let d = startDay; d < endDay; d++) {
    const pin = pinByDay.get(d);
    const ex = existingByDay.get(d);
    if (pin) fixed.set(d, pin);
    else if (ex && ex.source === 'admin') fixed.set(d, ex);
  }

  const tagsOf = (categoryId: string): string[] => categoryById.get(categoryId)?.tags ?? [];

  const upserts: ScheduledPuzzle[] = [];
  const warnings: PlanOutput['warnings'] = [];

  for (let d = startDay; d < endDay; d++) {
    const date = dayToDate(d);
    const number = d - launchDay + 1;
    const targetBand = config.weekdayBands[weekday(d)] ?? 'medium';
    const ex = existingByDay.get(d);
    const pin = pinByDay.get(d);

    if (pin) {
      const band = pairByKey.get(pairKey(pin.categoryId, pin.axisId))?.band ?? targetBand;
      const row: ScheduledPuzzle = { date, number, categoryId: pin.categoryId, axisId: pin.axisId, band, source: 'pinned' };
      if (!ex || !sameRow(ex, row)) upserts.push(row);
      decided.set(d, row);
      continue;
    }

    if (ex && ex.source === 'admin') {
      if (ex.number !== number || ex.date !== date) upserts.push({ ...ex, date, number });
      decided.set(d, ex);
      continue;
    }

    // Constraints for this date.
    const forbiddenAxes = new Set<string>();
    const prev = decided.get(d - 1);
    if (prev) forbiddenAxes.add(prev.axisId);
    const nextFixed = fixed.get(d + 1);
    if (nextFixed) forbiddenAxes.add(nextFixed.axisId);

    const forbiddenCategories = new Set<string>();
    for (let k = 1; k <= config.categoryCooldownDays; k++) {
      const before = decided.get(d - k);
      if (before) forbiddenCategories.add(before.categoryId);
      const after = fixed.get(d + k);
      if (after) forbiddenCategories.add(after.categoryId);
    }

    const forbiddenTags = new Set<string>();
    for (let k = 1; k <= config.tagCooldownDays; k++) {
      const before = decided.get(d - k);
      if (before) for (const t of tagsOf(before.categoryId)) forbiddenTags.add(t);
      const after = fixed.get(d + k);
      if (after) for (const t of tagsOf(after.categoryId)) forbiddenTags.add(t);
    }

    const allowed = (categoryId: string, axisId: string): boolean =>
      isUsablePair(categoryId, axisId) &&
      !forbiddenAxes.has(axisId) &&
      !forbiddenCategories.has(categoryId) &&
      !tagsOf(categoryId).some((t) => forbiddenTags.has(t));

    if (ex && allowed(ex.categoryId, ex.axisId)) {
      if (ex.number !== number || ex.date !== date) upserts.push({ ...ex, date, number });
      decided.set(d, ex);
      continue;
    }

    const pool = candidates.filter((p) => allowed(p.categoryId, p.axisId));
    if (pool.length === 0) {
      if (ex) {
        warnings.push({ date, reason: 'Existing puzzle breaks a scheduling rule but no valid replacement is available; kept it' });
        decided.set(d, ex);
      } else {
        warnings.push({ date, reason: 'No playable category/axis pair satisfies the axis, category and tag cooldown rules' });
      }
      continue;
    }

    // 1. Band: the weekday's band, else the nearest available band(s).
    let banded = pool.filter((p) => p.band === targetBand);
    if (banded.length === 0) {
      const t = BAND_INDEX[targetBand];
      const minDist = Math.min(...pool.map((p) => Math.abs(BAND_INDEX[p.band] - t)));
      banded = pool.filter((p) => Math.abs(BAND_INDEX[p.band] - t) === minDist);
    }

    // 2. Least-used axis over the trailing window.
    const usage = new Map<string, number>();
    for (const p of banded) usage.set(p.axisId, 0);
    for (let k = 1; k <= config.axisBalanceWindowDays; k++) {
      const r = decided.get(d - k);
      if (r && usage.has(r.axisId)) usage.set(r.axisId, (usage.get(r.axisId) ?? 0) + 1);
    }
    const minUse = Math.min(...usage.values());
    const leastUsedAxes = [...usage.entries()].filter(([, n]) => n === minUse).map(([a]) => a).sort(cmp);

    const rng = mulberry32(hashString(`${input.seed}|${date}`));
    const axisId = pick(leastUsedAxes, rng);

    // 3. Category, by seeded RNG.
    const chosen = pick(banded.filter((p) => p.axisId === axisId), rng);
    const row: ScheduledPuzzle = {
      date,
      number,
      categoryId: chosen.categoryId,
      axisId: chosen.axisId,
      band: chosen.band,
      source: 'scheduler',
    };
    if (chosen.band !== targetBand) {
      warnings.push({ date, reason: `No ${targetBand} pair available; used ${chosen.band}` });
    }
    upserts.push(row);
    decided.set(d, row);
  }

  return { upserts, warnings };
}

// ------------------------------------------------------------------ helpers

const BAND_INDEX: Record<Band, number> = { easy: 0, medium: 1, hard: 2 };
const DAY_MS = 86_400_000;

function pairKey(categoryId: string, axisId: string): string {
  return `${categoryId}\u0000${axisId}`;
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function sameRow(a: ScheduledPuzzle, b: ScheduledPuzzle): boolean {
  return (
    a.date === b.date &&
    a.number === b.number &&
    a.categoryId === b.categoryId &&
    a.axisId === b.axisId &&
    a.band === b.band &&
    a.source === b.source
  );
}

/** 'YYYY-MM-DD' -> whole days since 1970-01-01 (UTC). Throws on malformed input. */
export function toDay(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Invalid date "${date}" (expected YYYY-MM-DD)`);
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const back = new Date(ms);
  if (back.getUTCMonth() !== Number(m[2]) - 1 || back.getUTCDate() !== Number(m[3])) {
    throw new Error(`Invalid date "${date}"`);
  }
  return Math.round(ms / DAY_MS);
}

function dayToDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday. 1970-01-01 was a Thursday (4). */
function weekday(day: number): number {
  return (((day + 4) % 7) + 7) % 7;
}

/** 32-bit FNV-1a followed by a murmur3 finalizer. */
function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

/** Small, fast, deterministic PRNG returning floats in [0, 1). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(items: readonly T[], rng: () => number): T {
  const item = items[Math.floor(rng() * items.length)];
  if (item === undefined) throw new Error('pick() from an empty list');
  return item;
}
