/**
 * Ascend shared contracts. FROZEN: changes need the lead agent's sign-off,
 * because the web app, scene, Edge Functions, scripts and tests all build on these.
 *
 * Pure types only: no runtime code, no DOM/Node/Deno APIs.
 */

export type ItemId = string; // stable, e.g. "Q140" (Wikidata) or "wn:lion.n.01"

export interface Item {
  id: ItemId;
  /** Canonical display name, singular: "Lion". */
  name: string;
  /** Other real names and spellings: ["Mountain lion", "Puma"]. Not plurals. */
  aliases: string[];
  /** Explicit plural forms of name/aliases. Rule-based plurals are also accepted. */
  plurals?: string[];
  year?: number;
  /** 0..1, from Wikidata sitelinks (log-scaled within the category). */
  popularity?: number;
  qid?: string;
  /** Future axis fields (height_m, population, ...). */
  [field: string]: unknown;
}

export interface CategoryMeta {
  id: string; // "animals"
  name: string; // "Animals"
  item_count: number;
  /** Fields present on >= 90% of items, e.g. ["year"]. */
  available_fields: string[];
  tags: string[];
}

export interface Category extends CategoryMeta {
  /** The answer list, downloaded at run start. */
  items: Item[];
}

export interface Puzzle {
  id: string; // uuid
  number: number; // Ascend #N (1 = launch day)
  date: string; // "YYYY-MM-DD": the calendar day it is the daily puzzle for
  axisId: string;
  category: Category;
}

export type PuzzleMode = 'daily' | 'archive';

/** An accepted answer. Axis rules are evaluated on `form`, not on what was typed. */
export interface Answer {
  item: Item;
  /**
   * The name or alias the player meant, correctly spelled and singular,
   * exactly as it appears in item.name or item.aliases ("Puma" for "pumas").
   */
  form: string;
  /** Raw input. */
  typed: string;
}

export interface DifficultyStats {
  /** Longest valid chain using any items. */
  maxChain: number;
  /** Longest valid chain using only well-known items (popularity >= COMMON_POPULARITY). */
  maxChainCommon: number;
  /** Number of well-known items. */
  commonCount: number;
  /** Average share of steps in a greedy chain that can be tight (0..1). */
  tightDensity: number;
  [stat: string]: number;
}

export interface Axis {
  id: string; // "alphabetical"
  name: string; // "Alphabetical"
  /** Item fields the axis needs. The scheduler only pairs it with categories that have them. */
  requiredFields: string[];
  /** Short instruction shown under the category, e.g. "Each answer must come later in the alphabet than your last." */
  instruction(category: CategoryMeta): string;
  /** Whether `next` satisfies the rule after `prev`. (The first answer is always valid; the engine never calls this for it.) */
  isValidNext(prev: Answer, next: Answer): boolean;
  /** Small, clever step. Only called when isValidNext is true. */
  isTightStep(prev: Answer, next: Answer): boolean;
  /** Short message, e.g. "Must come after 'Lion' alphabetically". */
  rejectReason(prev: Answer, next: Answer): string;
  maxChainLength(items: Item[]): number;
  difficultyStats(items: Item[]): DifficultyStats;
}

export type RejectKind = 'unknown' | 'rule' | 'duplicate';

export interface PointsBreakdown {
  /** 100 + 10 * (n - 1) */
  base: number;
  /** round(50 * comboMultiplier) when tight, else 0 */
  tight: number;
  /** 1, 1.5, 2, 2.5, 3 when tight; 0 when not tight */
  comboMultiplier: number;
  /** 25 or 0 */
  speed: number;
  total: number;
}

export interface ChainEntry {
  itemId: ItemId;
  form: string;
  typed: string;
  /** ms since run start */
  atMs: number;
  tight: boolean;
  points: PointsBreakdown;
}

/** Every submit (accepted or rejected), in order. Replaying these reproduces the run exactly. */
export interface Attempt {
  input: string;
  /** ms since run start */
  atMs: number;
}

export type RunEvent =
  | { kind: 'accepted'; entry: ChainEntry; comboStreak: number }
  | { kind: 'rejected'; reject: RejectKind; message: string; typed: string }
  | { kind: 'ended' };

export interface RunState {
  status: 'ready' | 'running' | 'ended';
  /** epoch ms */
  startedAt: number | null;
  /** epoch ms; time left = deadline - now */
  deadline: number | null;
  chain: ChainEntry[];
  attempts: Attempt[];
  usedItemIds: ReadonlySet<ItemId>;
  score: number;
  /** Consecutive tight steps right now. */
  comboStreak: number;
  bestComboStreak: number;
  wrongCount: number;
  /** Bumped on every event, so UIs can key animations off it. */
  eventSeq: number;
  /** Drives popups, the character and the camera. */
  lastEvent: RunEvent | null;
}

export type RunAction =
  | { type: 'start'; now: number }
  | { type: 'submit'; input: string; now: number }
  | { type: 'tick'; now: number };

/** What gets saved locally and submitted to the server. */
export interface RunResult {
  puzzleId: string;
  puzzleNumber: number;
  mode: PuzzleMode;
  score: number;
  /** = chain.length */
  altitude: number;
  bestComboStreak: number;
  chain: ChainEntry[];
  attempts: Attempt[];
  startedAt: string; // ISO
  endedAt: string; // ISO
}

export type Zone =
  | 'ground'
  | 'skyscrapers'
  | 'clouds'
  | 'atmosphere'
  | 'orbit'
  | 'planets'
  | 'deep-space';
