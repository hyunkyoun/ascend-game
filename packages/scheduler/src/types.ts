/** Scheduler contracts (FROZEN, like packages/engine/src/types.ts). Pure data, no I/O. */

export type Band = 'easy' | 'medium' | 'hard';

export interface SchedulerConfig {
  horizonDays: number; // default 30
  categoryCooldownDays: number; // default 60
  tagCooldownDays: number; // default 2: no shared tag with the previous N days
  axisBalanceWindowDays: number; // default 90: axis usage counted over this trailing window
  /** Index 0 = Sunday ... 6 = Saturday (JS getUTCDay on the puzzle date). Default Mon easy -> Sun hard. */
  weekdayBands: [Band, Band, Band, Band, Band, Band, Band];
  playable: {
    minMaxChainCommon: number; // default 15
    maxMaxChain: number; // default 400 ("not trivially long")
    minCommonCount: number; // default 20
  };
}

export const DEFAULT_SCHEDULER_CONFIG: SchedulerConfig = {
  horizonDays: 30,
  categoryCooldownDays: 60,
  tagCooldownDays: 2,
  axisBalanceWindowDays: 90,
  weekdayBands: ['hard', 'easy', 'easy', 'medium', 'medium', 'hard', 'hard'],
  playable: { minMaxChainCommon: 15, maxMaxChain: 400, minCommonCount: 20 },
};

export interface PairRow {
  categoryId: string;
  axisId: string;
  playable: boolean;
  difficulty: number; // 0 (easy) .. 1 (hard)
  band: Band;
}

export interface CategoryRow {
  id: string;
  tags: string[];
  active: boolean;
}

export interface ScheduledPuzzle {
  date: string; // YYYY-MM-DD
  number: number;
  categoryId: string;
  axisId: string;
  band: Band;
  source: 'scheduler' | 'pinned' | 'admin';
}

export interface PinnedPuzzle {
  date: string;
  categoryId: string;
  axisId: string;
}

export interface PlanInput {
  /** First date the scheduler may fill (normally the first date after the live window). */
  fromDate: string;
  /** Puzzle #1's date. number = days(date - launchDate) + 1. */
  launchDate: string;
  config: SchedulerConfig;
  /** Every existing puzzle (past, live and future), used for history rules. */
  existing: ScheduledPuzzle[];
  pinned: PinnedPuzzle[];
  pairs: PairRow[];
  categories: CategoryRow[];
  /** Enabled axis ids from the `axes` table (synced from the engine registry). */
  axisIds: string[];
  seed: string;
}

export interface PlanOutput {
  /** Rows to insert or replace for dates in [fromDate, fromDate + horizonDays). */
  upserts: ScheduledPuzzle[];
  /** Dates the scheduler could not fill, with a reason (shown on the admin page). */
  warnings: { date: string; reason: string }[];
}
