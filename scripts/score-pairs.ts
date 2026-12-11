/**
 * Score every category x axis pair: playability, difficulty (0..1) and band.
 *
 *   npm run score-pairs                 # Supabase: sync `axes` from the registry, upsert `category_axis_pairs`
 *   npm run score-pairs -- --local      # data/out only: write data/out/pairs.json and print a summary
 *
 * Env (Supabase mode): SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (process env or .env at the repo root).
 *
 * Playable: maxChainCommon >= minMaxChainCommon AND maxChain <= maxMaxChain AND commonCount >= minCommonCount,
 * with thresholds from scheduler_config.config.playable (Supabase mode, when present) or
 * DEFAULT_SCHEDULER_CONFIG.playable.
 *
 * Difficulty (0 easy .. 1 hard), from the axis' DifficultyStats and the playable thresholds T:
 *   chain  = 1 - clamp01(log(maxChainCommon / T.minMaxChainCommon) / log(4))   few well-known chain options -> hard
 *   pool   = 1 - clamp01(log(commonCount / T.minCommonCount) / log(8))         few well-known items -> hard
 *   tight  = 1 - clamp01(tightDensity)                                          few tight (bonus) steps -> hard
 *   difficulty = 0.45 * chain + 0.30 * pool + 0.25 * tight      (alphabetical: 0.55 / 0.40 / 0.05,
 *                                                               since tight density barely varies there)
 * So a pair right at the thresholds with no tight steps scores 1; one with 4x the common chain,
 * 8x the common pool and all-tight steps scores 0.
 *
 * "Well-known" (maxChainCommon, commonCount) uses item popularity >= DIFFICULTY.commonPopularity,
 * and popularity is ABSOLUTE (data/build/build_bank.py: log-scaled sitelinks between fixed global
 * anchors 10 and 200, so 0.5 ~ 46 sitelinks in every category). A big list of obscure items
 * therefore has few well-known items and scores hard; a familiar list (countries) scores easy.
 *
 * Band: tertiles of difficulty within each axis' playable pairs (lowest third easy, middle medium,
 * top hard), so every axis has pairs in every band. Unplayable pairs get the band their difficulty
 * would fall into for their axis, since the column is NOT NULL.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { axisFitsCategory, listAxes } from '@ascend/engine';
import type { Axis, CategoryMeta, DifficultyStats, Item } from '@ascend/engine';
import { DEFAULT_SCHEDULER_CONFIG } from '@ascend/scheduler';
import type { Band, SchedulerConfig } from '@ascend/scheduler';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export type PlayableThresholds = SchedulerConfig['playable'];

export interface ScoredPair {
  categoryId: string;
  axisId: string;
  playable: boolean;
  difficulty: number;
  band: Band;
  stats: DifficultyStats;
}

export interface PairError {
  categoryId: string;
  axisId: string;
  error: string;
}

const clamp01 = (x: number): number => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function isPlayable(stats: DifficultyStats, t: PlayableThresholds): boolean {
  return stats.maxChainCommon >= t.minMaxChainCommon && stats.maxChain <= t.maxMaxChain && stats.commonCount >= t.minCommonCount;
}

export interface DifficultyWeights {
  chain: number;
  pool: number;
  tight: number;
}

/** Default component weights; they sum to 1. */
export const DEFAULT_WEIGHTS: DifficultyWeights = { chain: 0.45, pool: 0.3, tight: 0.25 };

/**
 * Per-axis overrides. Alphabetical: nearly every list has adjacent-letter neighbours, so tight
 * density barely separates categories; its weight goes to the well-known chain and pool.
 */
export const AXIS_WEIGHTS: Record<string, DifficultyWeights> = {
  alphabetical: { chain: 0.55, pool: 0.4, tight: 0.05 },
};

/** Difficulty in 0..1 (see the file header for the formula). Rounded to 3 decimals. */
export function difficultyScore(stats: DifficultyStats, t: PlayableThresholds, axisId?: string): number {
  const w = (axisId && AXIS_WEIGHTS[axisId]) || DEFAULT_WEIGHTS;
  const ratio = (value: number, base: number) => (base > 0 ? Math.max(value, 1e-9) / base : Math.max(value, 1));
  const chain = 1 - clamp01(Math.log(ratio(stats.maxChainCommon, t.minMaxChainCommon)) / Math.log(4));
  const pool = 1 - clamp01(Math.log(ratio(stats.commonCount, t.minCommonCount)) / Math.log(8));
  const tight = 1 - clamp01(stats.tightDensity);
  return Math.round((w.chain * chain + w.pool * pool + w.tight * tight) * 1000) / 1000;
}

/** Tertile cut points of the playable difficulties: [easyMax, mediumMax]. */
export function bandCuts(difficulties: number[]): [number, number] {
  if (difficulties.length === 0) return [1 / 3, 2 / 3];
  const sorted = [...difficulties].sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))]!;
  return [at(1 / 3), at(2 / 3)];
}

export function bandFor(difficulty: number, cuts: [number, number]): Band {
  if (difficulty <= cuts[0]) return 'easy';
  if (difficulty <= cuts[1]) return 'medium';
  return 'hard';
}

/**
 * Assign tertile bands PER AXIS: within each axis, its playable pairs are ranked by difficulty
 * (ties broken by category id, so bands are balanced and deterministic) and split into thirds.
 * Every axis therefore offers easy, medium and hard pairs, so the scheduler can match any weekday
 * band with any axis. Unplayable pairs get the band of their axis' cut their difficulty falls under.
 */
export function assignBands(pairs: Omit<ScoredPair, 'band'>[]): ScoredPair[] {
  const byKey = new Map<string, Band>();
  const cutsByAxis = new Map<string, [number, number]>();
  for (const axisId of new Set(pairs.map((p) => p.axisId))) {
    const playable = pairs
      .filter((p) => p.axisId === axisId && p.playable)
      .sort((a, b) => a.difficulty - b.difficulty || a.categoryId.localeCompare(b.categoryId));
    const n = playable.length;
    playable.forEach((p, i) => {
      const band: Band = i < n / 3 ? 'easy' : i < (2 * n) / 3 ? 'medium' : 'hard';
      byKey.set(`${p.categoryId}\u0000${p.axisId}`, band);
    });
    cutsByAxis.set(axisId, bandCuts(playable.map((p) => p.difficulty)));
  }
  return pairs.map((p) => ({
    ...p,
    band: byKey.get(`${p.categoryId}\u0000${p.axisId}`) ?? bandFor(p.difficulty, cutsByAxis.get(p.axisId)!),
  }));
}

/** Score every fitting category x axis pair. Axis errors are collected, not thrown. */
export function scorePairs(
  categories: CategoryMeta[],
  itemsFor: (categoryId: string) => Item[] | undefined,
  axes: Axis[],
  thresholds: PlayableThresholds,
): { pairs: ScoredPair[]; errors: PairError[]; skipped: number } {
  const scored: Omit<ScoredPair, 'band'>[] = [];
  const errors: PairError[] = [];
  let skipped = 0;
  for (const category of categories) {
    const items = itemsFor(category.id);
    for (const axis of axes) {
      if (!axisFitsCategory(axis, category)) {
        skipped++;
        continue;
      }
      if (!items) {
        errors.push({ categoryId: category.id, axisId: axis.id, error: 'answer list missing' });
        continue;
      }
      try {
        const stats = axis.difficultyStats(items);
        scored.push({
          categoryId: category.id,
          axisId: axis.id,
          playable: isPlayable(stats, thresholds),
          difficulty: difficultyScore(stats, thresholds, axis.id),
          stats,
        });
      } catch (err) {
        errors.push({ categoryId: category.id, axisId: axis.id, error: err instanceof Error ? err.message : String(err) });
      }
    }
  }
  const pairs = assignBands(scored).sort((a, b) => a.categoryId.localeCompare(b.categoryId) || a.axisId.localeCompare(b.axisId));
  return { pairs, errors, skipped };
}

/** Merge a (possibly partial) DB `playable` object over the defaults, ignoring non-numbers. */
export function resolveThresholds(fromDb: unknown): PlayableThresholds {
  const t: PlayableThresholds = { ...DEFAULT_SCHEDULER_CONFIG.playable };
  if (fromDb && typeof fromDb === 'object') {
    for (const key of Object.keys(t) as (keyof PlayableThresholds)[]) {
      const v = (fromDb as Record<string, unknown>)[key];
      if (typeof v === 'number' && Number.isFinite(v)) t[key] = v;
    }
  }
  return t;
}

export function summarize(pairs: ScoredPair[], errors: PairError[], skipped: number, t: PlayableThresholds): string {
  const lines = [`thresholds: ${JSON.stringify(t)}`, `pairs scored: ${pairs.length} (skipped ${skipped} where the axis lacks fields)`];
  const axes = [...new Set(pairs.map((p) => p.axisId))].sort();
  for (const axisId of axes) {
    const rows = pairs.filter((p) => p.axisId === axisId);
    const playable = rows.filter((p) => p.playable);
    const bands = (b: Band) => playable.filter((p) => p.band === b).length;
    lines.push(
      `  ${axisId}: ${playable.length}/${rows.length} playable (easy ${bands('easy')}, medium ${bands('medium')}, hard ${bands('hard')})`,
    );
  }
  lines.push(`playable total: ${pairs.filter((p) => p.playable).length}`);
  if (errors.length > 0) {
    lines.push(`errors: ${errors.length}`);
    const byMessage = new Map<string, number>();
    for (const e of errors) byMessage.set(`${e.axisId}: ${e.error}`, (byMessage.get(`${e.axisId}: ${e.error}`) ?? 0) + 1);
    for (const [msg, n] of [...byMessage.entries()].slice(0, 10)) lines.push(`  ${n} x ${msg}`);
  }
  return lines.join('\n');
}

function loadDotEnv(): void {
  const path = join(ROOT, '.env');
  if (existsSync(path) && typeof process.loadEnvFile === 'function') process.loadEnvFile(path);
}

function runLocal(): number {
  const dir = join(ROOT, 'data', 'out');
  const categories = JSON.parse(readFileSync(join(dir, 'categories.json'), 'utf8')) as CategoryMeta[];
  const itemsFor = (id: string): Item[] | undefined => {
    const path = join(dir, 'lists', `${id}.json`);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Item[]) : undefined;
  };
  const thresholds = resolveThresholds(undefined);
  const { pairs, errors, skipped } = scorePairs(categories, itemsFor, listAxes(), thresholds);
  writeFileSync(join(dir, 'pairs.json'), `${JSON.stringify(pairs, null, 1)}\n`);
  console.log(summarize(pairs, errors, skipped, thresholds));
  console.log(`wrote data/out/pairs.json`);
  return errors.length > 0 ? 1 : 0;
}

async function runSupabase(): Promise<number> {
  loadDotEnv();
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (env or .env); or use --local');
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const check = <T>(res: { data: T; error: { message: string } | null }, what: string): T => {
    if (res.error) throw new Error(`${what}: ${res.error.message}`);
    return res.data;
  };

  // 1. Sync axes from the registry (enabled is admin-owned and left alone).
  const axes = listAxes();
  check(
    await db.from('axes').upsert(
      axes.map((a) => ({ id: a.id, name: a.name, required_fields: a.requiredFields })),
      { onConflict: 'id' },
    ),
    'upsert axes',
  );
  console.log(`axes synced: ${axes.map((a) => a.id).join(', ')}`);

  // 2. Thresholds.
  const cfg = check(await db.from('scheduler_config').select('config').maybeSingle(), 'read scheduler_config');
  const playableCfg = (cfg as { config?: { playable?: unknown } } | null)?.config?.playable;
  const thresholds = resolveThresholds(playableCfg);

  // 3. Categories and answer lists (paged; lists are large).
  const categories = check(
    await db.from('categories').select('id, name, item_count, available_fields, tags').order('id'),
    'read categories',
  ) as CategoryMeta[];
  const lists = new Map<string, Item[]>();
  const pageSize = 25;
  for (let from = 0; ; from += pageSize) {
    const page = check(
      await db.from('answer_lists').select('category_id, items').order('category_id').range(from, from + pageSize - 1),
      'read answer_lists',
    ) as { category_id: string; items: Item[] }[];
    for (const row of page) lists.set(row.category_id, row.items);
    if (page.length < pageSize) break;
  }

  // 4. Score and upsert.
  const { pairs, errors, skipped } = scorePairs(categories, (id) => lists.get(id), axes, thresholds);
  const now = new Date().toISOString();
  const rows = pairs.map((p) => ({
    category_id: p.categoryId,
    axis_id: p.axisId,
    playable: p.playable,
    difficulty: p.difficulty,
    band: p.band,
    stats: p.stats,
    scored_at: now,
  }));
  for (let i = 0; i < rows.length; i += 500) {
    check(await db.from('category_axis_pairs').upsert(rows.slice(i, i + 500), { onConflict: 'category_id,axis_id' }), 'upsert pairs');
  }

  // 5. Pairs that no longer fit (fields removed, axis dropped) are marked unplayable rather than deleted.
  const scoredKeys = new Set(pairs.map((p) => `${p.categoryId}\u0000${p.axisId}`));
  const existing = check(await db.from('category_axis_pairs').select('category_id, axis_id, playable'), 'read pairs') as {
    category_id: string;
    axis_id: string;
    playable: boolean;
  }[];
  const stale = existing.filter((r) => r.playable && !scoredKeys.has(`${r.category_id}\u0000${r.axis_id}`));
  for (const r of stale) {
    check(
      await db.from('category_axis_pairs').update({ playable: false, scored_at: now }).eq('category_id', r.category_id).eq('axis_id', r.axis_id),
      'mark stale pair',
    );
  }
  console.log(summarize(pairs, errors, skipped, thresholds));
  console.log(`upserted ${rows.length} pairs; marked ${stale.length} stale pairs unplayable`);
  return errors.length > 0 ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const local = process.argv.includes('--local');
  Promise.resolve(local ? runLocal() : runSupabase()).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
