/**
 * schedule-puzzles core (pure: I/O, clock and nonce are injected). See docs/API.md.
 *
 * Auth: the `x-scheduler-secret` header (pg_cron) or an admin's bearer token ("run now").
 * Fills [fromDate, fromDate + horizonDays) where fromDate is the first date after the live window.
 */
import type { PinnedPuzzle, PairRow, CategoryRow, PlanInput, PlanOutput, ScheduledPuzzle, SchedulerConfig } from '../_shared/scheduler/types.ts';
import { DEFAULT_SCHEDULER_CONFIG } from '../_shared/scheduler/types.ts';
import { type AuthUser, type HandlerResponse, addDays, fail, liveWindow, ok, safeEqual } from '../_shared/core.ts';

export interface SchedulerInputs {
  launchDate: string;
  /** scheduler_config.config as stored (may be partial; merged over the defaults). */
  config: Partial<SchedulerConfig> | null;
  existing: ScheduledPuzzle[];
  pinned: PinnedPuzzle[];
  pairs: PairRow[];
  categories: CategoryRow[];
  axisIds: string[];
  /** Admin vetoes on or after fromDate: never put this (category, axis) back on this date. */
  vetoes: { date: string; categoryId: string; axisId: string }[];
}

export interface ScheduleDeps {
  now(): number;
  /** SCHEDULER_SECRET; an empty string disables secret auth. */
  schedulerSecret: string;
  getUser(token: string): Promise<AuthUser | null>;
  isAdmin(userId: string): Promise<boolean>;
  loadInputs(fromDate: string): Promise<SchedulerInputs>;
  /** scheduler_apply SQL function: upserts rows and records a scheduler_runs row. Returns rows written. */
  apply(upserts: ScheduledPuzzle[], warnings: PlanOutput['warnings']): Promise<number>;
  plan(input: PlanInput): PlanOutput;
  /** Varies the seed between runs so a vetoed date gets a fresh pick. */
  nonce(): string;
}

export interface ScheduleRequest {
  method: string;
  secret: string | null;
  token: string | null;
}

const MAX_VETO_RETRIES = 8;

export function mergeConfig(stored: Partial<SchedulerConfig> | null): SchedulerConfig {
  const s = stored ?? {};
  const merged: SchedulerConfig = {
    ...DEFAULT_SCHEDULER_CONFIG,
    ...s,
    playable: { ...DEFAULT_SCHEDULER_CONFIG.playable, ...(s.playable ?? {}) },
  };
  const bands = merged.weekdayBands;
  if (!Array.isArray(bands) || bands.length !== 7 || !bands.every((b) => b === 'easy' || b === 'medium' || b === 'hard')) {
    merged.weekdayBands = DEFAULT_SCHEDULER_CONFIG.weekdayBands;
  }
  for (const k of ['horizonDays', 'categoryCooldownDays', 'tagCooldownDays', 'axisBalanceWindowDays'] as const) {
    const v = merged[k];
    if (!Number.isInteger(v) || v < 0 || v > 366) merged[k] = DEFAULT_SCHEDULER_CONFIG[k];
  }
  return merged;
}

export async function handleSchedulePuzzles(req: ScheduleRequest, deps: ScheduleDeps): Promise<HandlerResponse> {
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');

  let trigger: 'cron' | 'admin';
  if (req.secret && deps.schedulerSecret && safeEqual(req.secret, deps.schedulerSecret)) {
    trigger = 'cron';
  } else if (req.token) {
    const user = await deps.getUser(req.token);
    if (!user) return fail(401, 'unauthorized', 'Your session has expired. Please sign in again.');
    if (!(await deps.isAdmin(user.id))) return fail(403, 'forbidden', 'Admins only.');
    trigger = 'admin';
  } else {
    return fail(401, 'unauthorized', 'Missing scheduler secret or admin token.');
  }

  const now = deps.now();
  const fromDate = addDays(liveWindow(now).end, 1);
  const inputs = await deps.loadInputs(fromDate);
  const config = mergeConfig(inputs.config);
  const vetoed = new Set(inputs.vetoes.map((v) => `${v.date}|${v.categoryId}|${v.axisId}`));
  const nonce = deps.nonce();

  let out: PlanOutput = { upserts: [], warnings: [] };
  for (let attempt = 0; attempt < MAX_VETO_RETRIES; attempt++) {
    out = deps.plan({
      fromDate,
      launchDate: inputs.launchDate,
      config,
      existing: inputs.existing,
      pinned: inputs.pinned,
      pairs: inputs.pairs,
      categories: inputs.categories,
      axisIds: inputs.axisIds,
      seed: `${fromDate}:${nonce}:${attempt}`,
    });
    if (!out.upserts.some((u) => u.source !== 'pinned' && vetoed.has(`${u.date}|${u.categoryId}|${u.axisId}`))) break;
  }
  const warnings = [...out.warnings];
  const upserts = out.upserts.filter((u) => {
    const hit = u.source !== 'pinned' && vetoed.has(`${u.date}|${u.categoryId}|${u.axisId}`);
    if (hit) warnings.push({ date: u.date, reason: 'Only a vetoed category/axis was available; left unfilled' });
    return !hit;
  });

  const inserted = await deps.apply(upserts, warnings);
  return ok({ ok: true, trigger, fromDate, horizonDays: config.horizonDays, inserted, warnings });
}
