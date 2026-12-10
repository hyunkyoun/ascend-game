/** Puzzle stats (admin_puzzle_stats): sortable per-puzzle table + axis × band summary for retuning. */
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchPuzzleStats } from '../adminClient.ts';
import { formatDay, formatDecimal, formatInt } from '../format.ts';
import { compareAxisBandKeys, groupStats, nextSort, sortStats, type StatsSort, type StatsSortKey } from '../stats.ts';
import type { PuzzleStatsRow } from '../types.ts';
import { BandBadge, ErrorBanner, SourceBadge, Spinner } from './ui.tsx';

const COLUMNS: { key: StatsSortKey; label: string; num?: boolean }[] = [
  { key: 'date', label: 'Date' },
  { key: 'number', label: '#', num: true },
  { key: 'category_name', label: 'Category' },
  { key: 'axis_id', label: 'Axis' },
  { key: 'band', label: 'Band' },
  { key: 'plays', label: 'Plays', num: true },
  { key: 'avg_altitude', label: 'Avg alt.', num: true },
  { key: 'avg_score', label: 'Avg score', num: true },
  { key: 'rejections', label: 'Rejections', num: true },
];

export function StatsSection(props: { client: SupabaseClient }) {
  const { client } = props;
  const [range, setRange] = useState<{ from: string; to: string }>({ from: '', to: '' });
  const [rows, setRows] = useState<PuzzleStatsRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sort, setSort] = useState<StatsSort>({ key: 'date', dir: 'desc' });
  const [playedOnly, setPlayedOnly] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setRows(await fetchPuzzleStats(client, { from: range.from || null, to: range.to || null }));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
    } finally {
      setLoading(false);
    }
  }, [client, range]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => (rows ? rows.filter((r) => !playedOnly || r.plays > 0) : []), [rows, playedOnly]);
  const sorted = useMemo(() => sortStats(filtered, sort), [filtered, sort]);
  const groups = useMemo(
    () => groupStats(filtered, (r) => `${r.axis_id} · ${r.band}`).sort((a, b) => compareAxisBandKeys(a.key, b.key)),
    [filtered],
  );
  const overall = useMemo(() => groupStats(filtered, () => 'all')[0] ?? null, [filtered]);

  return (
    <section className="adm-section" aria-labelledby="adm-stats-h">
      <div className="adm-section__head">
        <div>
          <h2 id="adm-stats-h">Puzzle stats</h2>
          <p className="adm-sub">Daily plays (accounts + guests). Default range: last 30 days through the live window.</p>
        </div>
        <div className="adm-toolbar">
          <label className="adm-field adm-field--inline">
            <span>From</span>
            <input type="date" className="adm-input" value={range.from} onChange={(e) => setRange((r) => ({ ...r, from: e.target.value }))} />
          </label>
          <label className="adm-field adm-field--inline">
            <span>To</span>
            <input type="date" className="adm-input" value={range.to} onChange={(e) => setRange((r) => ({ ...r, to: e.target.value }))} />
          </label>
          <label className="adm-field adm-field--inline adm-mobile-only">
            <span>Sort</span>
            <select
              className="adm-input"
              value={`${sort.key}:${sort.dir}`}
              onChange={(e) => {
                const [key, dir] = e.target.value.split(':') as [StatsSortKey, 'asc' | 'desc'];
                setSort({ key, dir });
              }}
            >
              {COLUMNS.flatMap((c) => [
                <option key={`${c.key}:desc`} value={`${c.key}:desc`}>
                  {c.label} ↓
                </option>,
                <option key={`${c.key}:asc`} value={`${c.key}:asc`}>
                  {c.label} ↑
                </option>,
              ])}
            </select>
          </label>
          <label className="adm-check">
            <input type="checkbox" checked={playedOnly} onChange={(e) => setPlayedOnly(e.target.checked)} /> Played only
          </label>
          <button type="button" className="adm-btn" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void load()} />}
      {!rows && !error && <Spinner />}

      {rows && (
        <>
          <div className="adm-summary">
            {overall && (
              <div className="adm-kpi">
                <span className="adm-kpi__label">All · {overall.puzzles} puzzles</span>
                <span className="adm-kpi__value">{formatDecimal(overall.avgAltitude)}</span>
                <span className="adm-kpi__sub">
                  avg altitude · {formatInt(overall.avgScore)} avg score · {formatInt(overall.plays)} plays
                </span>
              </div>
            )}
            {groups.map((g) => (
              <div className="adm-kpi" key={g.key}>
                <span className="adm-kpi__label">
                  {g.key} · {g.puzzles}
                </span>
                <span className="adm-kpi__value">{formatDecimal(g.avgAltitude)}</span>
                <span className="adm-kpi__sub">
                  {formatInt(g.avgScore)} score · {formatInt(g.plays)} plays
                </span>
              </div>
            ))}
          </div>

          <div className="adm-table-wrap">
            <table className="adm-table adm-table--stats">
              <thead>
                <tr>
                  {COLUMNS.map((c) => {
                    const active = sort.key === c.key;
                    return (
                      <th key={c.key} className={c.num ? 'adm-num' : ''} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
                        <button type="button" className={`adm-sort${active ? ' is-active' : ''}`} onClick={() => setSort((s) => nextSort(s, c.key))}>
                          {c.label}
                          <span className="adm-sort__arrow" aria-hidden="true">
                            {active ? (sort.dir === 'asc' ? '▲' : '▼') : '↕'}
                          </span>
                        </button>
                      </th>
                    );
                  })}
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {sorted.length === 0 && (
                  <tr>
                    <td colSpan={COLUMNS.length + 1} className="adm-empty">
                      No puzzles in this range.
                    </td>
                  </tr>
                )}
                {sorted.map((r) => (
                  <tr key={r.puzzle_id} className={r.plays === 0 ? 'is-dim' : ''}>
                    <td data-label="Date">{formatDay(r.date)}</td>
                    <td data-label="#" className="adm-num adm-mono">
                      {r.number}
                    </td>
                    <td data-label="Category" className="adm-span-2">
                      {r.category_name} <code className="adm-id">{r.category_id}</code>
                    </td>
                    <td data-label="Axis">{r.axis_id}</td>
                    <td data-label="Band">
                      <BandBadge band={r.band} />
                    </td>
                    <td data-label="Plays" className="adm-num adm-mono" title={`${r.account_plays} accounts · ${r.guest_plays} guests`}>
                      {formatInt(r.plays)}
                      <span className="adm-small adm-muted"> ({formatInt(r.account_plays)}/{formatInt(r.guest_plays)})</span>
                    </td>
                    <td data-label="Avg alt." className="adm-num adm-mono">
                      {formatDecimal(r.avg_altitude)}
                    </td>
                    <td data-label="Avg score" className="adm-num adm-mono">
                      {formatInt(r.avg_score)}
                    </td>
                    <td data-label="Rejections" className="adm-num adm-mono" title={`${r.distinct_rejections} distinct`}>
                      {formatInt(r.rejections)}
                      <span className="adm-small adm-muted"> ({formatInt(r.distinct_rejections)})</span>
                    </td>
                    <td data-label="Source">
                      <SourceBadge source={r.source} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="adm-muted adm-small">Plays shown as total (accounts/guests). Rejections shown as total (distinct).</p>
        </>
      )}
    </section>
  );
}
