import { describe, expect, it } from 'vitest';
import {
  affectedIds,
  initialRejectionsState,
  rejectionsReducer,
  resolveNotice,
  visibleRejections,
  type RejectionsState,
} from './rejectionsState.ts';
import { applyQueueEdit, mergePuzzle, neighbourAxes, summarizeQueue } from './queueState.ts';
import { categoriesWithOptions, categoryHasYear, filterOptions, pairOptions } from './pairs.ts';
import { compareAxisBandKeys, groupStats, nextSort, sortStats } from './stats.ts';
import type { Catalog, PuzzleStatsRow, RejectionRow, UpcomingRow } from './types.ts';

const rej = (id: number, over: Partial<RejectionRow> = {}): RejectionRow => ({
  id,
  puzzle_id: 'p1',
  puzzle_number: 10,
  puzzle_date: '2026-12-01',
  category_id: 'animals',
  category_name: 'Animals',
  axis_id: 'alphabetical',
  normalized: `n${id}`,
  reason: 'unknown',
  example_input: `input ${id}`,
  prev_form: null,
  count: 10 - id,
  first_seen: '2026-12-01T00:00:00Z',
  last_seen: '2026-12-02T00:00:00Z',
  reviewed: false,
  resolution: null,
  ...over,
});

describe('rejectionsReducer', () => {
  const loaded = (): RejectionsState =>
    rejectionsReducer(initialRejectionsState, {
      type: 'loaded',
      rows: [rej(1, { normalized: 'girafe' }), rej(2, { normalized: 'girafe', puzzle_id: 'p2' }), rej(3), rej(4, { normalized: 'girafe', category_id: 'films' })],
    });

  it('affects the row and unreviewed siblings with the same category + normalized only', () => {
    const s = loaded();
    expect(affectedIds(s.rows, s.rows[0]!)).toEqual([1, 2]);
  });

  it('optimistically resolves (siblings too) and hides them in the unreviewed view', () => {
    const s = rejectionsReducer(loaded(), { type: 'resolve-start', id: 1, resolution: 'ignored' });
    expect(s.pending[1]).toBeDefined();
    expect(s.rows.filter((r) => r.reviewed).map((r) => r.id)).toEqual([1, 2]);
    expect(visibleRejections(s, true).map((r) => r.id)).toEqual([3, 4]);
    expect(visibleRejections(s, false)).toHaveLength(4);
  });

  it('ignores a second start while pending', () => {
    const s1 = rejectionsReducer(loaded(), { type: 'resolve-start', id: 1, resolution: 'ignored' });
    const s2 = rejectionsReducer(s1, { type: 'resolve-start', id: 1, resolution: 'added_item' });
    expect(s2).toBe(s1);
  });

  it('success clears pending and keeps the optimistic rows', () => {
    let s = rejectionsReducer(loaded(), { type: 'resolve-start', id: 1, resolution: 'added_alias' });
    s = rejectionsReducer(s, { type: 'resolve-success', id: 1, result: { resolved: 2, changed: true, version: 4, item_count: 13 }, notice: 'ok' });
    expect(s.pending).toEqual({});
    expect(s.notice).toBe('ok');
    expect(s.rows[1]!.resolution).toBe('added_alias');
  });

  it('failure rolls back exactly the touched rows and records the error', () => {
    const base = rejectionsReducer(initialRejectionsState, {
      type: 'loaded',
      rows: [rej(1, { normalized: 'x' }), rej(2, { normalized: 'x', reviewed: true, resolution: 'ignored' }), rej(3, { normalized: 'x' })],
    });
    let s = rejectionsReducer(base, { type: 'resolve-start', id: 1, resolution: 'added_item' });
    expect(s.rows.map((r) => r.resolution)).toEqual(['added_item', 'ignored', 'added_item']);
    s = rejectionsReducer(s, { type: 'resolve-failure', id: 1, message: 'An item with that id already exists.' });
    expect(s.rows).toEqual(base.rows);
    expect(s.errors[1]).toMatch(/already exists/);
    expect(s.pending).toEqual({});
    expect(visibleRejections(s, true).map((r) => r.id)).toEqual([1, 3]);
    s = rejectionsReducer(s, { type: 'dismiss-error', id: 1 });
    expect(s.errors).toEqual({});
  });

  it('reload clears pending and errors', () => {
    let s = rejectionsReducer(loaded(), { type: 'resolve-start', id: 3, resolution: 'ignored' });
    s = rejectionsReducer(s, { type: 'resolve-failure', id: 3, message: 'x' });
    s = rejectionsReducer(s, { type: 'loaded', rows: [] });
    expect(s).toMatchObject({ rows: [], pending: {}, errors: {} });
  });

  it('notice text', () => {
    const row = { example_input: 'girafe', category_name: 'Animals' };
    expect(resolveNotice(row, 'ignored', { resolved: 1, changed: false, version: 3, item_count: 9 })).toBe('Ignored "girafe".');
    expect(resolveNotice(row, 'added_alias', { resolved: 3, changed: true, version: 4, item_count: 9 }, 'Giraffe')).toBe(
      'Added "girafe" as an alias of Giraffe (+2 matching) (Animals list v4, 9 items).',
    );
    expect(resolveNotice(row, 'added_alias', { resolved: 1, changed: false, version: 3, item_count: 9 })).toMatch(/list unchanged/);
  });
});

const up = (date: string, over: Partial<UpcomingRow> = {}): UpcomingRow => ({
  date,
  number: 40,
  puzzle_id: `id-${date}`,
  category_id: 'animals',
  category_name: 'Animals',
  axis_id: 'alphabetical',
  band: 'easy',
  source: 'scheduler',
  pinned: false,
  pin_note: null,
  live: false,
  editable: true,
  ...over,
});

describe('queueState', () => {
  const rows = [
    up('2026-12-10', { live: true, editable: false }),
    up('2026-12-11', { axis_id: 'longer' }),
    up('2026-12-12', { source: 'pinned', pinned: true, pin_note: 'n' }),
    up('2026-12-13', { puzzle_id: null, number: null, category_id: null, category_name: null, axis_id: null, band: null, source: null }),
  ];

  it('set replaces the pair, marks source admin and drops the pin', () => {
    const next = applyQueueEdit(rows, { kind: 'set', date: '2026-12-12', categoryId: 'films', categoryName: 'Films', axisId: 'newer', band: null });
    expect(next[2]).toMatchObject({ category_id: 'films', axis_id: 'newer', band: 'medium', source: 'admin', pinned: false, pin_note: null });
    expect(next[1]).toBe(rows[1]);
  });

  it('pin sets source pinned with the note', () => {
    const next = applyQueueEdit(rows, { kind: 'pin', date: '2026-12-13', categoryId: 'films', categoryName: 'Films', axisId: 'newer', band: 'hard', note: 'x' });
    expect(next[3]).toMatchObject({ source: 'pinned', pinned: true, pin_note: 'x', band: 'hard' });
  });

  it('veto empties the row; unpin empties a pinned row', () => {
    expect(applyQueueEdit(rows, { kind: 'veto', date: '2026-12-11' })[1]).toMatchObject({ puzzle_id: null, category_id: null, source: null });
    expect(applyQueueEdit(rows, { kind: 'unpin', date: '2026-12-12' })[2]).toMatchObject({ category_id: null, pinned: false });
    expect(applyQueueEdit(rows, { kind: 'unpin', date: '2026-12-11' })[1]).toMatchObject({ category_id: 'animals', pinned: false });
  });

  it('mergePuzzle fills id and number from the server', () => {
    const next = mergePuzzle(rows, { id: 'new', number: 44, date: '2026-12-13', category_id: 'films', axis_id: 'newer', band: 'hard', source: 'admin' });
    expect(next[3]).toMatchObject({ puzzle_id: 'new', number: 44, source: 'admin' });
  });

  it('summary and neighbours', () => {
    expect(summarizeQueue(rows)).toEqual({ total: 4, live: 1, empty: 1, pinned: 1, admin: 0, scheduler: 2 });
    expect(neighbourAxes(rows, '2026-12-11')).toEqual(['alphabetical', 'alphabetical']);
    expect(neighbourAxes(rows, '2026-12-13')).toEqual(['alphabetical']);
    expect(neighbourAxes(rows, '1999-01-01')).toEqual([]);
  });
});

describe('pairOptions', () => {
  const catalog: Catalog = {
    categories: [
      { id: 'animals', name: 'Animals', item_count: 10, available_fields: [], tags: [], active: true },
      { id: 'films', name: 'Films', item_count: 10, available_fields: ['year'], tags: [], active: true },
      { id: 'old', name: 'Old', item_count: 10, available_fields: ['year'], tags: [], active: false },
    ],
    axes: [
      { id: 'alphabetical', name: 'Alphabetical', required_fields: [], enabled: true },
      { id: 'newer', name: 'Newer', required_fields: ['year'], enabled: true },
      { id: 'off', name: 'Off', required_fields: [], enabled: false },
    ],
    pairs: [
      { category_id: 'animals', axis_id: 'alphabetical', playable: true, difficulty: 0.2, band: 'easy' },
      { category_id: 'films', axis_id: 'alphabetical', playable: false, difficulty: 0.9, band: 'hard' },
      { category_id: 'films', axis_id: 'newer', playable: true, difficulty: 0.7, band: 'hard' },
      { category_id: 'old', axis_id: 'newer', playable: true, difficulty: 0.5, band: 'medium' },
      { category_id: 'animals', axis_id: 'off', playable: true, difficulty: 0.5, band: 'medium' },
    ],
  };

  it('default: playable, active category, enabled axis', () => {
    expect(pairOptions(catalog).map((o) => `${o.categoryId}/${o.axisId}`)).toEqual(['animals/alphabetical', 'films/newer']);
  });

  it('includeAll: every pair whose required fields fit (never newer on a yearless category)', () => {
    const all = pairOptions(catalog, { includeAll: true }).map((o) => `${o.categoryId}/${o.axisId}`);
    expect(all).toEqual(['animals/alphabetical', 'animals/off', 'films/alphabetical', 'films/newer', 'films/off', 'old/alphabetical', 'old/newer', 'old/off']);
    expect(all).not.toContain('animals/newer');
    const unscored = pairOptions(catalog, { includeAll: true }).find((o) => o.categoryId === 'old' && o.axisId === 'alphabetical')!;
    expect(unscored).toMatchObject({ scored: false, band: null, playable: false, inactive: true });
  });

  it('per category, categories with options, year check, text filter', () => {
    expect(pairOptions(catalog, { categoryId: 'films' }).map((o) => o.axisId)).toEqual(['newer']);
    expect(categoriesWithOptions(catalog, false).map((c) => c.id)).toEqual(['animals', 'films']);
    expect(categoryHasYear(catalog, 'films')).toBe(true);
    expect(categoryHasYear(catalog, 'animals')).toBe(false);
    expect(categoryHasYear(null, 'films')).toBe(false);
    expect(filterOptions(pairOptions(catalog, { includeAll: true }), 'fil new').map((o) => o.axisId)).toEqual(['newer']);
  });
});

describe('stats', () => {
  const s = (n: number, over: Partial<PuzzleStatsRow> = {}): PuzzleStatsRow => ({
    puzzle_id: `p${n}`,
    number: n,
    date: `2026-11-${String(n).padStart(2, '0')}`,
    category_id: 'animals',
    category_name: 'Animals',
    axis_id: 'alphabetical',
    band: 'easy',
    source: 'scheduler',
    plays: 10,
    account_plays: 4,
    guest_plays: 6,
    avg_altitude: 10,
    avg_score: 1000,
    rejections: 0,
    distinct_rejections: 0,
    ...over,
  });
  const rows = [
    s(1, { avg_altitude: 5, plays: 100, band: 'hard' }),
    s(2, { avg_altitude: null, avg_score: null, plays: 0 }),
    s(3, { avg_altitude: 12, plays: 50, category_name: 'birds' }),
  ];

  it('sorts numbers both ways with nulls last', () => {
    expect(sortStats(rows, { key: 'avg_altitude', dir: 'desc' }).map((r) => r.number)).toEqual([3, 1, 2]);
    expect(sortStats(rows, { key: 'avg_altitude', dir: 'asc' }).map((r) => r.number)).toEqual([1, 3, 2]);
  });
  it('sorts text case-insensitively and bands by difficulty', () => {
    expect(sortStats(rows, { key: 'category_name', dir: 'asc' }).map((r) => r.number)).toEqual([1, 2, 3]);
    expect(sortStats(rows, { key: 'category_name', dir: 'asc' })[2]!.category_name).toBe('birds');
    expect(sortStats(rows, { key: 'band', dir: 'desc' }).map((r) => r.number)).toEqual([1, 2, 3]);
  });
  it('nextSort toggles and picks sensible defaults', () => {
    expect(nextSort({ key: 'date', dir: 'desc' }, 'date')).toEqual({ key: 'date', dir: 'asc' });
    expect(nextSort({ key: 'date', dir: 'desc' }, 'plays')).toEqual({ key: 'plays', dir: 'desc' });
    expect(nextSort({ key: 'date', dir: 'desc' }, 'category_name')).toEqual({ key: 'category_name', dir: 'asc' });
  });
  it('groups with play-weighted averages, skipping unplayed puzzles', () => {
    const g = groupStats(rows, (r) => r.band);
    expect(g).toEqual([
      { key: 'easy', puzzles: 2, played: 1, plays: 50, avgAltitude: 12, avgScore: 1000 },
      { key: 'hard', puzzles: 1, played: 1, plays: 100, avgAltitude: 5, avgScore: 1000 },
    ]);
    const all = groupStats(rows, () => 'all')[0]!;
    expect(all.avgAltitude).toBeCloseTo((5 * 100 + 12 * 50) / 150);
  });
  it('orders axis · band keys', () => {
    expect(['newer · easy', 'alphabetical · hard', 'alphabetical · easy'].sort(compareAxisBandKeys)).toEqual([
      'alphabetical · easy',
      'alphabetical · hard',
      'newer · easy',
    ]);
  });
});
