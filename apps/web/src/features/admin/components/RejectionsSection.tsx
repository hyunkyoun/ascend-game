/**
 * Rejected answers log (admin_rejections) with Add-as-item / Add-as-alias / Ignore.
 *
 * Player input is untrusted: "Add" actions always open a dialog that shows the exact text to be
 * added in an editable field and need an explicit confirm click. "Ignore" changes no list, so it
 * is one click. Resolves are optimistic and roll back on error.
 */
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchRejections, resolveRejection, type ResolveAction } from '../adminClient.ts';
import { buildNewItem, formatDayWithYear, formatInt, formatTimestamp, relativeTime, searchItems, suggestItemId, titleCase } from '../format.ts';
import type { ListCache } from '../listCache.ts';
import { categoryHasYear } from '../pairs.ts';
import {
  initialRejectionsState,
  rejectionsReducer,
  resolutionLabel,
  resolveNotice,
  visibleRejections,
} from '../rejectionsState.ts';
import type { AnswerItem, AnswerList, Catalog, RejectionRow } from '../types.ts';
import { Dialog, ErrorBanner, Notice, Spinner } from './ui.tsx';

const PAGE_SIZES = [25, 50, 100];
const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

type DialogState = { kind: 'item' | 'alias'; row: RejectionRow } | null;

export function RejectionsSection(props: { client: SupabaseClient; catalog: Catalog | null; lists: ListCache; nowMs: number }) {
  const { client } = props;
  const [state, dispatch] = useReducer(rejectionsReducer, initialRejectionsState);
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(true);
  const [pageSize, setPageSize] = useState(50);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadedCount, setLoadedCount] = useState(0);
  const [dialog, setDialog] = useState<DialogState>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await fetchRejections(client, { limit: pageSize, offset: page * pageSize, onlyUnreviewed });
      dispatch({ type: 'loaded', rows });
      setLoadedCount(rows.length);
      setLoadError(null);
    } catch (e) {
      setLoadError(errMsg(e));
    } finally {
      setLoading(false);
    }
  }, [client, pageSize, page, onlyUnreviewed]);

  useEffect(() => {
    void load();
  }, [load]);

  async function resolve(row: RejectionRow, action: ResolveAction, targetName?: string) {
    dispatch({ type: 'resolve-start', id: row.id, resolution: action.action });
    try {
      const result = await resolveRejection(client, row.id, action);
      if (result.changed) props.lists.invalidate(row.category_id);
      // Name the text that was actually added (the admin may have edited the player's input).
      const added =
        action.action === 'added_item' ? action.item.name : action.action === 'added_alias' ? (action.alias ?? row.example_input) : row.example_input;
      const notice = resolveNotice({ example_input: added, category_name: row.category_name }, action.action, result, targetName);
      dispatch({ type: 'resolve-success', id: row.id, result, notice });
    } catch (e) {
      dispatch({ type: 'resolve-failure', id: row.id, message: errMsg(e) });
    }
  }

  const dismissNotice = useCallback(() => dispatch({ type: 'dismiss-notice' }), []);
  const rows = visibleRejections(state, onlyUnreviewed);
  const from = page * pageSize;

  return (
    <section className="adm-section" aria-labelledby="adm-rej-h">
      <div className="adm-section__head">
        <div>
          <h2 id="adm-rej-h">Rejected answers</h2>
          <p className="adm-sub">Most frequent first. Resolving one also resolves unreviewed duplicates (same category + normalized text).</p>
        </div>
        <div className="adm-toolbar">
          <label className="adm-check">
            <input
              type="checkbox"
              checked={onlyUnreviewed}
              onChange={(e) => {
                setOnlyUnreviewed(e.target.checked);
                setPage(0);
              }}
            />
            Unreviewed only
          </label>
          <label className="adm-field adm-field--inline">
            <span>Per page</span>
            <select
              className="adm-input"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(0);
              }}
            >
              {PAGE_SIZES.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="adm-btn" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
        </div>
      </div>

      {state.notice && <Notice message={state.notice} onDismiss={dismissNotice} />}
      {loadError && <ErrorBanner message={loadError} onRetry={() => void load()} />}
      {loading && state.rows.length === 0 && !loadError && <Spinner />}

      {!loadError && (state.rows.length > 0 || !loading) && (
        <div className="adm-table-wrap">
          <table className="adm-table adm-table--rej">
            <thead>
              <tr>
                <th>Input</th>
                <th>Normalized</th>
                <th>Reason</th>
                <th className="adm-num">Count</th>
                <th>Puzzle</th>
                <th>Prev form</th>
                <th>Seen</th>
                <th className="adm-actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="adm-empty">
                    {onlyUnreviewed ? 'Nothing left to review on this page.' : 'No rejected answers.'}
                  </td>
                </tr>
              )}
              {rows.map((r) => {
                const pending = !!state.pending[r.id];
                const error = state.errors[r.id];
                return (
                  <tr key={r.id} className={`${pending ? 'is-busy' : ''}${r.reviewed ? ' is-reviewed' : ''}`} aria-busy={pending}>
                    <td data-label="Input" className="adm-input-cell">
                      <span className="adm-player-text">{r.example_input}</span>
                    </td>
                    <td data-label="Normalized" className="adm-mono adm-small">
                      {r.normalized}
                    </td>
                    <td data-label="Reason">
                      <span className={`adm-badge adm-reason-${r.reason}`}>{r.reason}</span>
                    </td>
                    <td data-label="Count" className="adm-num adm-mono">
                      {formatInt(r.count)}
                    </td>
                    <td data-label="Puzzle">
                      <div>
                      <div>
                        <span className="adm-mono">#{r.puzzle_number}</span> {r.category_name} <span className="adm-muted">× {r.axis_id}</span>
                      </div>
                      <div className="adm-small adm-muted">
                        <code className="adm-id">{r.category_id}</code> · {formatDayWithYear(r.puzzle_date)}
                      </div>
                      </div>
                    </td>
                    <td data-label="Prev form">{r.prev_form ?? <span className="adm-muted">—</span>}</td>
                    <td data-label="Seen" className="adm-small">
                      <div>
                      <div title={formatTimestamp(r.last_seen)}>last {relativeTime(r.last_seen, props.nowMs)}</div>
                      <div className="adm-muted" title={formatTimestamp(r.first_seen)}>
                        first {relativeTime(r.first_seen, props.nowMs)}
                      </div>
                      </div>
                    </td>
                    <td data-label="" className="adm-actions-col">
                      {r.reviewed ? (
                        <span className="adm-muted adm-small">
                          {pending ? 'Saving… ' : ''}
                          {resolutionLabel(r.resolution)}
                        </span>
                      ) : (
                        <div className="adm-actions">
                          <button type="button" className="adm-btn adm-btn--small" disabled={pending} onClick={() => setDialog({ kind: 'item', row: r })}>
                            Add as item…
                          </button>
                          <button type="button" className="adm-btn adm-btn--small" disabled={pending} onClick={() => setDialog({ kind: 'alias', row: r })}>
                            Add as alias…
                          </button>
                          <button type="button" className="adm-btn adm-btn--small adm-btn--ghost" disabled={pending} onClick={() => void resolve(r, { action: 'ignored' })}>
                            Ignore
                          </button>
                        </div>
                      )}
                      {error && (
                        <div className="adm-row-error" role="alert">
                          {error}{' '}
                          <button type="button" className="adm-link" onClick={() => dispatch({ type: 'dismiss-error', id: r.id })}>
                            dismiss
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="adm-pager">
        <button type="button" className="adm-btn adm-btn--small" disabled={page === 0 || loading} onClick={() => setPage((p) => Math.max(0, p - 1))}>
          ← Prev
        </button>
        <span className="adm-muted adm-small">
          {loadedCount > 0 ? `Rows ${from + 1}–${from + loadedCount}` : `Page ${page + 1}`}
          {loading ? ' · loading…' : ''}
        </span>
        <button type="button" className="adm-btn adm-btn--small" disabled={loadedCount < pageSize || loading} onClick={() => setPage((p) => p + 1)}>
          Next →
        </button>
      </div>

      {dialog?.kind === 'item' && (
        <AddItemDialog
          row={dialog.row}
          allowYear={categoryHasYear(props.catalog, dialog.row.category_id)}
          lists={props.lists}
          onClose={() => setDialog(null)}
          onConfirm={(item) => {
            setDialog(null);
            void resolve(dialog.row, { action: 'added_item', item });
          }}
        />
      )}
      {dialog?.kind === 'alias' && (
        <AddAliasDialog
          row={dialog.row}
          lists={props.lists}
          onClose={() => setDialog(null)}
          onConfirm={(item, alias) => {
            setDialog(null);
            void resolve(dialog.row, { action: 'added_alias', itemId: item.id, alias }, item.name);
          }}
        />
      )}
    </section>
  );
}

function useAnswerList(lists: ListCache, row: RejectionRow) {
  const [list, setList] = useState<AnswerList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    lists.get(row.category_id, row.puzzle_id).then(
      (l) => alive && setList(l),
      (e) => alive && setError(errMsg(e)),
    );
    return () => {
      alive = false;
    };
  }, [lists, row.category_id, row.puzzle_id]);
  return { list, error };
}

function PlayerTextHint({ row }: { row: RejectionRow }) {
  return (
    <p className="adm-alert adm-alert--warn adm-small">
      Typed by players {formatInt(row.count)}×: <span className="adm-player-text">{row.example_input}</span>. Check spelling and wording; the
      text below is exactly what will be added to <strong>{row.category_name}</strong>.
    </p>
  );
}

function AddItemDialog(props: {
  row: RejectionRow;
  allowYear: boolean;
  lists: ListCache;
  onClose: () => void;
  onConfirm: (item: AnswerItem) => void;
}) {
  const { list, error: listError } = useAnswerList(props.lists, props.row);
  const initialName = titleCase(props.row.example_input);
  const [name, setName] = useState(initialName);
  const [id, setId] = useState('');
  const [idTouched, setIdTouched] = useState(false);
  const [year, setYear] = useState('');
  const ids = useMemo(() => list?.items.map((i) => i.id) ?? [], [list]);
  const effectiveId = idTouched ? id : suggestItemId(name, ids);
  const check = buildNewItem({ id: effectiveId, name, year }, { allowYear: props.allowYear, existingIds: ids });
  const similar = useMemo(() => (list && name.trim() ? searchItems(list.items, name, 4).filter((m) => m.rank <= 1) : []), [list, name]);

  return (
    <Dialog
      open
      title={`Add as item · ${props.row.category_name}`}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="adm-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="adm-btn adm-btn--primary"
            disabled={!check.ok || !list}
            onClick={() => check.ok && props.onConfirm(check.item)}
          >
            Confirm: add item
          </button>
        </>
      }
    >
      <PlayerTextHint row={props.row} />
      <div className="adm-form-grid">
        <label className="adm-field">
          <span>Name (as it will appear)</span>
          <input type="text" className="adm-input" value={name} maxLength={200} onChange={(e) => setName(e.target.value)} autoFocus />
        </label>
        <label className="adm-field">
          <span>Item id</span>
          <input
            type="text"
            className="adm-input adm-mono"
            value={effectiveId}
            maxLength={100}
            onChange={(e) => {
              setIdTouched(true);
              setId(e.target.value);
            }}
          />
        </label>
        {props.allowYear && (
          <label className="adm-field">
            <span>Year (optional)</span>
            <input type="text" inputMode="numeric" className="adm-input" value={year} placeholder="e.g. 1997" onChange={(e) => setYear(e.target.value)} />
          </label>
        )}
      </div>
      {similar.length > 0 && (
        <p className="adm-alert adm-alert--warn adm-small">
          Similar existing item{similar.length > 1 ? 's' : ''}: {similar.map((m) => `${m.item.name}${m.matched !== m.item.name ? ` (alias ${m.matched})` : ''}`).join(', ')}.
          Consider “Add as alias” instead.
        </p>
      )}
      {!list && !listError && <Spinner label="Loading answer list…" />}
      {listError && <ErrorBanner message={`Couldn't load the answer list: ${listError}`} />}
      {check.ok ? (
        <div className="adm-field">
          <span>Will be stored as</span>
          <pre className="adm-preview">{JSON.stringify(check.item)}</pre>
        </div>
      ) : (
        <p className="adm-row-error">{check.error}</p>
      )}
    </Dialog>
  );
}

function AddAliasDialog(props: {
  row: RejectionRow;
  lists: ListCache;
  onClose: () => void;
  onConfirm: (item: AnswerItem, alias: string) => void;
}) {
  const { list, error: listError } = useAnswerList(props.lists, props.row);
  const [alias, setAlias] = useState(props.row.example_input.trim());
  const [query, setQuery] = useState(props.row.example_input);
  const [target, setTarget] = useState<AnswerItem | null>(null);
  const matches = useMemo(() => (list ? searchItems(list.items, query, 30) : []), [list, query]);
  const cleanAlias = alias.trim().replace(/\s+/g, ' ');
  const already =
    !!target && [target.name, ...(target.aliases ?? [])].some((n) => n.toLowerCase() === cleanAlias.toLowerCase());
  const valid = !!target && cleanAlias.length > 0 && cleanAlias.length <= 200;

  return (
    <Dialog
      open
      wide
      title={`Add as alias · ${props.row.category_name}`}
      onClose={props.onClose}
      footer={
        <>
          {target && valid && (
            <span className="adm-grow adm-small">
              Adds “<strong>{cleanAlias}</strong>” to <strong>{target.name}</strong> <code className="adm-id">{target.id}</code>
            </span>
          )}
          <button type="button" className="adm-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className="adm-btn adm-btn--primary" disabled={!valid} onClick={() => target && props.onConfirm(target, cleanAlias)}>
            Confirm: add alias
          </button>
        </>
      }
    >
      <PlayerTextHint row={props.row} />
      <label className="adm-field">
        <span>Alias text (exactly what will be added)</span>
        <input type="text" className="adm-input" value={alias} maxLength={200} onChange={(e) => setAlias(e.target.value)} />
      </label>
      {already && <p className="adm-alert adm-alert--warn adm-small">That is already a name or alias of {target!.name}; the list won't change.</p>}
      <label className="adm-field">
        <span>Alias of… (search {list ? `${formatInt(list.items.length)} items` : 'items'})</span>
        <input type="search" className="adm-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search names and aliases" autoFocus />
      </label>
      {!list && !listError && <Spinner label="Loading answer list…" />}
      {listError && <ErrorBanner message={`Couldn't load the answer list: ${listError}`} />}
      {list && (
        <div className="adm-picker__list adm-picker__list--items" role="listbox" aria-label="Existing items">
          {matches.length === 0 && <div className="adm-empty">No items match “{query}”.</div>}
          {matches.map((m) => (
            <button
              key={m.item.id}
              type="button"
              role="option"
              aria-selected={target?.id === m.item.id}
              className={`adm-picker__opt${target?.id === m.item.id ? ' is-selected' : ''}`}
              onClick={() => setTarget(m.item)}
            >
              <span className="adm-picker__cat">
                {m.item.name}
                {typeof m.item.year === 'number' && <span className="adm-muted"> ({m.item.year})</span>}
              </span>
              <span className="adm-small adm-muted adm-ellipsis">
                {m.matched !== m.item.name ? `matched alias “${m.matched}”` : (m.item.aliases ?? []).slice(0, 3).join(', ')}
              </span>
              <code className="adm-id">{m.item.id}</code>
            </button>
          ))}
        </div>
      )}
    </Dialog>
  );
}
