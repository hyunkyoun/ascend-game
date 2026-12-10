/** Row shapes returned by the admin RPCs and admin-readable tables (see docs/API.md, Admin). */

export type Band = 'easy' | 'medium' | 'hard';
export type PuzzleSource = 'scheduler' | 'pinned' | 'admin';
export type RejectReason = 'unknown' | 'rule' | 'duplicate';
export type Resolution = 'added_item' | 'added_alias' | 'ignored';

/** admin_upcoming(p_days) */
export interface UpcomingRow {
  date: string;
  number: number | null;
  puzzle_id: string | null;
  category_id: string | null;
  category_name: string | null;
  axis_id: string | null;
  band: Band | null;
  source: PuzzleSource | null;
  pinned: boolean;
  pin_note: string | null;
  live: boolean;
  editable: boolean;
}

/** admin_set_puzzle / admin_pin return value */
export interface PuzzleJson {
  id: string;
  number: number;
  date: string;
  category_id: string;
  axis_id: string;
  band: Band;
  source: PuzzleSource;
}

/** admin_rejections(...) */
export interface RejectionRow {
  id: number;
  puzzle_id: string;
  puzzle_number: number;
  puzzle_date: string;
  category_id: string;
  category_name: string;
  axis_id: string;
  normalized: string;
  reason: RejectReason;
  example_input: string;
  prev_form: string | null;
  count: number;
  first_seen: string;
  last_seen: string;
  reviewed: boolean;
  resolution: Resolution | null;
}

/** admin_resolve_rejection return value */
export interface ResolveResult {
  resolved: number;
  changed: boolean;
  version: number;
  item_count: number;
}

/** admin_puzzle_stats(...) */
export interface PuzzleStatsRow {
  puzzle_id: string;
  number: number;
  date: string;
  category_id: string;
  category_name: string;
  axis_id: string;
  band: Band;
  source: PuzzleSource;
  plays: number;
  account_plays: number;
  guest_plays: number;
  avg_altitude: number | null;
  avg_score: number | null;
  rejections: number;
  distinct_rejections: number;
}

/** schedule-puzzles 200 body */
export interface SchedulerRunResult {
  ok: true;
  trigger: 'cron' | 'admin';
  fromDate: string;
  horizonDays: number;
  inserted: number;
  warnings: SchedulerWarning[];
}

export interface SchedulerWarning {
  date: string;
  reason: string;
}

/** scheduler_runs table (admin read) */
export interface SchedulerRunRow {
  id: number;
  ran_at: string;
  inserted: number;
  warnings: SchedulerWarning[];
}

/** categories table (admin reads all rows) */
export interface CategoryRow {
  id: string;
  name: string;
  item_count: number;
  available_fields: string[];
  tags: string[];
  active: boolean;
}

/** axes table (admin read) */
export interface AxisRow {
  id: string;
  name: string;
  required_fields: string[];
  enabled: boolean;
}

/** category_axis_pairs table (admin read) */
export interface PairRow {
  category_id: string;
  axis_id: string;
  playable: boolean;
  difficulty: number;
  band: Band;
}

/** One entry of an answer list (engine Item, loosely typed). */
export interface AnswerItem {
  id: string;
  name: string;
  aliases?: string[];
  plurals?: string[];
  year?: number;
  [field: string]: unknown;
}

export interface AnswerList {
  items: AnswerItem[];
  version: number;
}

/** Everything the pickers need, loaded once per page visit. */
export interface Catalog {
  categories: CategoryRow[];
  axes: AxisRow[];
  pairs: PairRow[];
}
