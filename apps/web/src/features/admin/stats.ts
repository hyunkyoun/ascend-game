/** Sorting and aggregation for the puzzle-stats table. Pure. */
import type { Band, PuzzleStatsRow } from './types.ts';

export type StatsSortKey =
  | 'date'
  | 'number'
  | 'category_name'
  | 'axis_id'
  | 'band'
  | 'plays'
  | 'avg_altitude'
  | 'avg_score'
  | 'rejections';

export type SortDir = 'asc' | 'desc';

export interface StatsSort {
  key: StatsSortKey;
  dir: SortDir;
}

const BAND_ORDER: Record<Band, number> = { easy: 0, medium: 1, hard: 2 };

function sortValue(r: PuzzleStatsRow, key: StatsSortKey): number | string | null {
  switch (key) {
    case 'band':
      return BAND_ORDER[r.band] ?? null;
    case 'category_name':
      return r.category_name.toLowerCase();
    default:
      return r[key];
  }
}

/** Stable sort; nulls (no plays yet) always sink to the bottom whichever the direction. */
export function sortStats(rows: PuzzleStatsRow[], sort: StatsSort): PuzzleStatsRow[] {
  const sign = sort.dir === 'asc' ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i }))
    .sort((a, b) => {
      const va = sortValue(a.row, sort.key);
      const vb = sortValue(b.row, sort.key);
      if (va === null && vb === null) return a.i - b.i;
      if (va === null) return 1;
      if (vb === null) return -1;
      const cmp = typeof va === 'string' && typeof vb === 'string' ? va.localeCompare(vb) : (va as number) - (vb as number);
      return cmp !== 0 ? cmp * sign : a.i - b.i;
    })
    .map((x) => x.row);
}

/** Clicking a header: same key flips direction; a new key starts descending (text/date keys ascending). */
export function nextSort(current: StatsSort, key: StatsSortKey): StatsSort {
  if (current.key === key) return { key, dir: current.dir === 'asc' ? 'desc' : 'asc' };
  const ascFirst = key === 'category_name' || key === 'axis_id' || key === 'band';
  return { key, dir: ascFirst ? 'asc' : 'desc' };
}

export interface GroupStats {
  key: string;
  puzzles: number;
  played: number;
  plays: number;
  /** Play-weighted means over puzzles with plays. */
  avgAltitude: number | null;
  avgScore: number | null;
}

/**
 * Play-weighted averages per group (e.g. axis × band) to see whether a band is too easy/hard.
 * Puzzles without plays count in `puzzles` but not in the averages.
 */
export function groupStats(rows: PuzzleStatsRow[], keyOf: (r: PuzzleStatsRow) => string): GroupStats[] {
  const acc = new Map<string, { puzzles: number; played: number; plays: number; alt: number; score: number }>();
  for (const r of rows) {
    const k = keyOf(r);
    const g = acc.get(k) ?? { puzzles: 0, played: 0, plays: 0, alt: 0, score: 0 };
    g.puzzles++;
    if (r.plays > 0 && r.avg_altitude !== null && r.avg_score !== null) {
      g.played++;
      g.plays += r.plays;
      g.alt += r.avg_altitude * r.plays;
      g.score += r.avg_score * r.plays;
    }
    acc.set(k, g);
  }
  return [...acc.entries()]
    .map(([key, g]) => ({
      key,
      puzzles: g.puzzles,
      played: g.played,
      plays: g.plays,
      avgAltitude: g.plays > 0 ? g.alt / g.plays : null,
      avgScore: g.plays > 0 ? g.score / g.plays : null,
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Ordering for "axis · band" group keys: by axis, then easy < medium < hard. */
export function compareAxisBandKeys(a: string, b: string): number {
  const [aa = '', ab = ''] = a.split(' · ');
  const [ba = '', bb = ''] = b.split(' · ');
  return aa.localeCompare(ba) || (BAND_ORDER[ab as Band] ?? 9) - (BAND_ORDER[bb as Band] ?? 9);
}
