/** Searchable list of (category, axis) pairs, playable ones by default. */
import { useMemo, useState } from 'react';
import { filterOptions, pairOptions, type PairOption } from '../pairs.ts';
import type { Catalog } from '../types.ts';
import { BandBadge } from './ui.tsx';

export interface PairChoice {
  categoryId: string;
  axisId: string;
}

export function PairPicker(props: {
  catalog: Catalog;
  value: PairChoice | null;
  onChange: (choice: PairOption) => void;
  /** Current pair on the date (highlighted, not selectable as a "change"). */
  current?: PairChoice | null;
  /** Axes of the neighbouring days: picking one is allowed but flagged (the scheduler avoids it). */
  neighbourAxes?: string[];
}) {
  const [query, setQuery] = useState('');
  const [includeAll, setIncludeAll] = useState(false);
  const all = useMemo(() => pairOptions(props.catalog, { includeAll }), [props.catalog, includeAll]);
  const shown = useMemo(() => filterOptions(all, query), [all, query]);
  const neighbours = new Set(props.neighbourAxes ?? []);
  const isSel = (o: PairOption) => props.value?.categoryId === o.categoryId && props.value?.axisId === o.axisId;
  const isCur = (o: PairOption) => props.current?.categoryId === o.categoryId && props.current?.axisId === o.axisId;

  return (
    <div className="adm-picker">
      <div className="adm-picker__bar">
        <input
          type="search"
          className="adm-input"
          placeholder="Search category or axis…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search pairs"
          autoFocus
        />
        <label className="adm-check" title="The server accepts any pair whose axis fields the category has">
          <input type="checkbox" checked={includeAll} onChange={(e) => setIncludeAll(e.target.checked)} />
          Include unplayable / unscored
        </label>
      </div>
      <div className="adm-picker__list" role="listbox" aria-label="Category and axis">
        {shown.length === 0 && <div className="adm-empty">No pairs match.</div>}
        {shown.map((o) => (
          <button
            type="button"
            role="option"
            aria-selected={isSel(o)}
            key={`${o.categoryId}|${o.axisId}`}
            className={`adm-picker__opt${isSel(o) ? ' is-selected' : ''}${isCur(o) ? ' is-current' : ''}`}
            onClick={() => props.onChange(o)}
          >
            <span className="adm-picker__cat">
              {o.categoryName} <code>{o.categoryId}</code>
            </span>
            <span className="adm-picker__axis">{o.axisName}</span>
            <span className="adm-picker__meta">
              <BandBadge band={o.band} />
              {!o.scored && <span className="adm-tag">unscored</span>}
              {o.scored && !o.playable && <span className="adm-tag adm-tag--warn">unplayable</span>}
              {o.inactive && <span className="adm-tag adm-tag--warn">inactive</span>}
              {neighbours.has(o.axisId) && <span className="adm-tag adm-tag--warn" title="Same axis as an adjacent day">adjacent axis</span>}
              {isCur(o) && <span className="adm-tag">current</span>}
            </span>
          </button>
        ))}
      </div>
      <div className="adm-picker__count adm-muted">
        {shown.length} of {all.length} {includeAll ? 'accepted' : 'playable'} pairs
      </div>
    </div>
  );
}
