/** Upcoming queue: next N days from admin_upcoming, per-row Swap / Veto / Pin / Unpin, scheduler. */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AdminError,
  fetchSchedulerRuns,
  fetchUpcoming,
  pinPuzzle,
  runScheduler,
  setPuzzle,
  unpinPuzzle,
  vetoPuzzle,
} from '../adminClient.ts';
import { addDays, formatDay, formatTimestamp, lockMessage, relativeTime, rowLock, sourceLabel, weekdayOf } from '../format.ts';
import { applyQueueEdit, mergePuzzle, neighbourAxes, summarizeQueue, type QueueEdit } from '../queueState.ts';
import type { PairOption } from '../pairs.ts';
import type { Catalog, PuzzleJson, SchedulerRunResult, SchedulerRunRow, UpcomingRow } from '../types.ts';
import { PairPicker, type PairChoice } from './PairPicker.tsx';
import { BandBadge, Dialog, ErrorBanner, Notice, SourceBadge, Spinner } from './ui.tsx';

type DialogState =
  | { kind: 'swap'; row: UpcomingRow }
  | { kind: 'veto'; row: UpcomingRow }
  | { kind: 'unpin'; row: UpcomingRow }
  | { kind: 'pin'; row: UpcomingRow | null }
  | null;

const errMsg = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong.');

export function ScheduleSection(props: { client: SupabaseClient; catalog: Catalog | null; catalogError: string | null; nowMs: number }) {
  const { client, catalog } = props;
  const [days, setDays] = useState(30);
  const [rows, setRows] = useState<UpcomingRow[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [dialog, setDialog] = useState<DialogState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [lastRun, setLastRun] = useState<SchedulerRunRow | null>(null);
  const [runState, setRunState] = useState<{ running: boolean; result: SchedulerRunResult | null; error: string | null }>({
    running: false,
    result: null,
    error: null,
  });
  const [showWarnings, setShowWarnings] = useState(false);

  const load = useCallback(
    async (opts: { quiet?: boolean } = {}) => {
      if (!opts.quiet) setLoading(true);
      try {
        const [up, runs] = await Promise.all([fetchUpcoming(client, days), fetchSchedulerRuns(client, 1).catch(() => [])]);
        setRows(up);
        setLastRun(runs[0] ?? null);
        setLoadError(null);
      } catch (e) {
        setLoadError(errMsg(e));
      } finally {
        setLoading(false);
      }
    },
    [client, days],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const categoryName = (id: string) => catalog?.categories.find((c) => c.id === id)?.name ?? id;
  const dismissNotice = useCallback(() => setNotice(null), []);

  /** Optimistic write: apply locally, call the RPC, then refetch; on error restore that row only. */
  async function mutate(date: string, label: string, edit: QueueEdit, call: () => Promise<unknown>, success: string) {
    const prevRow = rows?.find((r) => r.date === date) ?? null;
    setBusy((b) => ({ ...b, [date]: label }));
    setRowErrors((e) => {
      const n = { ...e };
      delete n[date];
      return n;
    });
    setRows((rs) => (rs ? applyQueueEdit(rs, edit) : rs));
    try {
      const res = await call();
      if (res && typeof res === 'object' && 'number' in res && 'date' in res) setRows((rs) => (rs ? mergePuzzle(rs, res as PuzzleJson) : rs));
      setNotice(success);
      await load({ quiet: true });
    } catch (e) {
      if (prevRow) setRows((rs) => (rs ? rs.map((r) => (r.date === date ? prevRow : r)) : rs));
      const msg = errMsg(e);
      setRowErrors((er) => ({ ...er, [date]: msg }));
      if (!prevRow) setNotice(null);
      throw e;
    } finally {
      setBusy((b) => {
        const n = { ...b };
        delete n[date];
        return n;
      });
    }
  }

  async function doRunScheduler() {
    setRunState({ running: true, result: null, error: null });
    try {
      const result = await runScheduler(client);
      setRunState({ running: false, result, error: null });
      setShowWarnings(result.warnings.length > 0);
      await load({ quiet: true });
    } catch (e) {
      setRunState({ running: false, result: null, error: errMsg(e) });
    }
  }

  const summary = rows ? summarizeQueue(rows) : null;
  const firstEditable = rows?.find((r) => r.editable)?.date ?? null;
  const warnings = runState.result?.warnings ?? lastRun?.warnings ?? [];

  return (
    <section className="adm-section" aria-labelledby="adm-schedule-h">
      <div className="adm-section__head">
        <div>
          <h2 id="adm-schedule-h">Upcoming queue</h2>
          {summary && (
            <p className="adm-sub">
              {summary.total} days · {summary.live} live · <span className={summary.empty ? 'adm-warn-text' : ''}>{summary.empty} empty</span> ·{' '}
              {summary.pinned} pinned · {summary.admin} admin
            </p>
          )}
        </div>
        <div className="adm-toolbar">
          <label className="adm-field adm-field--inline">
            <span>Days</span>
            <select className="adm-input" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {[14, 30, 60, 120].map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="adm-btn" onClick={() => void load()} disabled={loading}>
            Refresh
          </button>
          <button type="button" className="adm-btn" onClick={() => setDialog({ kind: 'pin', row: null })} disabled={!catalog}>
            Pin a date…
          </button>
          <button type="button" className="adm-btn adm-btn--primary" onClick={() => void doRunScheduler()} disabled={runState.running}>
            {runState.running ? 'Running…' : 'Run scheduler now'}
          </button>
        </div>
      </div>

      <div className="adm-runbar">
        <div>
          {runState.result ? (
            <span>
              <strong>Scheduler ran just now:</strong> filled {runState.result.inserted} date{runState.result.inserted === 1 ? '' : 's'} from{' '}
              {formatDay(runState.result.fromDate)} ({runState.result.horizonDays}-day horizon)
            </span>
          ) : lastRun ? (
            <span>
              <strong>Last scheduler run:</strong> {relativeTime(lastRun.ran_at, props.nowMs)} ({formatTimestamp(lastRun.ran_at)}) · {lastRun.inserted}{' '}
              written
            </span>
          ) : (
            <span className="adm-muted">No scheduler runs recorded yet.</span>
          )}
          {warnings.length > 0 && (
            <button type="button" className="adm-link" onClick={() => setShowWarnings((s) => !s)}>
              {warnings.length} warning{warnings.length === 1 ? '' : 's'} {showWarnings ? '▴' : '▾'}
            </button>
          )}
        </div>
        {showWarnings && warnings.length > 0 && (
          <ul className="adm-warnings">
            {warnings.map((w, i) => (
              <li key={`${w.date}-${i}`}>
                <span className="adm-mono">{w.date}</span> {w.reason}
              </li>
            ))}
          </ul>
        )}
      </div>
      {runState.error && <ErrorBanner message={`Scheduler: ${runState.error}`} onDismiss={() => setRunState((s) => ({ ...s, error: null }))} />}
      {props.catalogError && <ErrorBanner message={`Couldn't load categories/axes for the pickers: ${props.catalogError}`} />}
      {notice && <Notice message={notice} onDismiss={dismissNotice} />}
      {loadError && <ErrorBanner message={loadError} onRetry={() => void load()} />}
      {!rows && !loadError && <Spinner />}

      {rows && (
        <div className="adm-table-wrap">
          <table className="adm-table adm-table--queue">
            <thead>
              <tr>
                <th>Date</th>
                <th className="adm-num">#</th>
                <th>Category</th>
                <th>Axis</th>
                <th>Band</th>
                <th>Source</th>
                <th className="adm-actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const lock = rowLock(r);
                const label = sourceLabel(r);
                const isBusy = !!busy[r.date];
                const weekend = weekdayOf(r.date) === 0 || weekdayOf(r.date) === 6;
                return (
                  <tr
                    key={r.date}
                    className={`${lock ? 'is-locked' : ''}${!r.category_id ? ' is-empty' : ''}${isBusy ? ' is-busy' : ''}`}
                    aria-busy={isBusy}
                  >
                    <td data-label="Date" className="adm-date">
                      <span className={weekend ? 'adm-weekend' : ''}>{formatDay(r.date)}</span>
                      {r.live && <span className="adm-badge adm-live">live</span>}
                    </td>
                    <td data-label="#" className="adm-num adm-mono">
                      {r.number ?? '—'}
                    </td>
                    <td data-label="Category">
                      <div>
                        {r.category_id ? (
                          <>
                            {r.category_name ?? categoryName(r.category_id)} <code className="adm-id">{r.category_id}</code>
                          </>
                        ) : (
                          <span className="adm-warn-text">Empty{r.editable ? ': run the scheduler or set one' : ''}</span>
                        )}
                        {r.category_id && (
                          <div className="adm-mobile-meta">
                            {r.axis_id} <BandBadge band={r.band} /> <SourceBadge source={label} />
                          </div>
                        )}
                        {r.pinned && r.pin_note && <div className="adm-note">“{r.pin_note}”</div>}
                      </div>
                    </td>
                    <td data-label="Axis" className="adm-hide-m">{r.axis_id ?? <span className="adm-muted">—</span>}</td>
                    <td data-label="Band" className="adm-hide-m">
                      <BandBadge band={r.band} />
                    </td>
                    <td data-label="Source" className="adm-hide-m">{label === 'empty' ? <span className="adm-muted">—</span> : <SourceBadge source={label} />}</td>
                    <td data-label="" className="adm-actions-col">
                      {lock ? (
                        <span className="adm-locked" title={lockMessage(lock)}>
                          Read-only: {lock === 'live' ? 'live now' : 'past'}
                        </span>
                      ) : (
                        <div className="adm-actions">
                          <button type="button" className="adm-btn adm-btn--small" disabled={isBusy || !catalog} onClick={() => setDialog({ kind: 'swap', row: r })}>
                            {r.category_id ? 'Swap' : 'Set'}
                          </button>
                          <button
                            type="button"
                            className="adm-btn adm-btn--small adm-btn--danger"
                            disabled={isBusy || !r.category_id}
                            onClick={() => setDialog({ kind: 'veto', row: r })}
                          >
                            Veto
                          </button>
                          {r.pinned ? (
                            <button type="button" className="adm-btn adm-btn--small" disabled={isBusy} onClick={() => setDialog({ kind: 'unpin', row: r })}>
                              Unpin
                            </button>
                          ) : (
                            <button type="button" className="adm-btn adm-btn--small" disabled={isBusy || !catalog} onClick={() => setDialog({ kind: 'pin', row: r })}>
                              Pin
                            </button>
                          )}
                          {isBusy && <span className="adm-muted adm-small">{busy[r.date]}…</span>}
                        </div>
                      )}
                      {rowErrors[r.date] && (
                        <div className="adm-row-error" role="alert">
                          {rowErrors[r.date]}{' '}
                          <button
                            type="button"
                            className="adm-link"
                            onClick={() =>
                              setRowErrors((e) => {
                                const n = { ...e };
                                delete n[r.date];
                                return n;
                              })
                            }
                          >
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

      {dialog?.kind === 'swap' && catalog && (
        <SwapDialog
          row={dialog.row}
          catalog={catalog}
          neighbours={rows ? neighbourAxes(rows, dialog.row.date) : []}
          onClose={() => setDialog(null)}
          onSubmit={async (o) => {
            await mutate(
              dialog.row.date,
              'Saving',
              { kind: 'set', date: dialog.row.date, categoryId: o.categoryId, categoryName: o.categoryName, axisId: o.axisId, band: o.band },
              () => setPuzzle(client, dialog.row.date, o.categoryId, o.axisId),
              `${formatDay(dialog.row.date)} set to ${o.categoryName} × ${o.axisName}.`,
            );
          }}
        />
      )}

      {dialog?.kind === 'pin' && catalog && (
        <PinDialog
          row={dialog.row}
          catalog={catalog}
          minDate={firstEditable}
          maxDate={rows?.length ? addDays(rows[rows.length - 1]!.date, Math.max(0, 120 - days)) : null}
          neighboursFor={(date) => (rows ? neighbourAxes(rows, date) : [])}
          onClose={() => setDialog(null)}
          onSubmit={async (date, o, note) => {
            await mutate(
              date,
              'Pinning',
              { kind: 'pin', date, categoryId: o.categoryId, categoryName: o.categoryName, axisId: o.axisId, band: o.band, note: note.trim() || null },
              () => pinPuzzle(client, date, o.categoryId, o.axisId, note),
              `Pinned ${o.categoryName} × ${o.axisName} on ${formatDay(date)}.`,
            );
          }}
        />
      )}

      {dialog?.kind === 'veto' && (
        <ConfirmDialog
          title="Veto this puzzle?"
          confirmLabel="Veto"
          danger
          onClose={() => setDialog(null)}
          withRefill
          onConfirm={async (refill) => {
            const d = dialog.row.date;
            await mutate(d, 'Vetoing', { kind: 'veto', date: d }, () => vetoPuzzle(client, d), `Vetoed ${formatDay(d)}.`);
            if (refill) await doRunScheduler();
          }}
        >
          <p>
            <strong>{formatDay(dialog.row.date)}</strong>: {dialog.row.category_name} × {dialog.row.axis_id}
            {dialog.row.pinned ? ' (pinned; the pin is removed too)' : ''}.
          </p>
          <p className="adm-muted">The puzzle is deleted and the next scheduler run fills the date with a different category/axis.</p>
        </ConfirmDialog>
      )}

      {dialog?.kind === 'unpin' && (
        <ConfirmDialog
          title="Remove this pin?"
          confirmLabel="Unpin"
          onClose={() => setDialog(null)}
          withRefill
          onConfirm={async (refill) => {
            const d = dialog.row.date;
            await mutate(d, 'Unpinning', { kind: 'unpin', date: d }, () => unpinPuzzle(client, d), `Unpinned ${formatDay(d)}.`);
            if (refill) await doRunScheduler();
          }}
        >
          <p>
            <strong>{formatDay(dialog.row.date)}</strong>: {dialog.row.category_name} × {dialog.row.axis_id}
            {dialog.row.pin_note ? ` (“${dialog.row.pin_note}”)` : ''}.
          </p>
          <p className="adm-muted">The pinned puzzle is removed; the scheduler refills the date.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

function SwapDialog(props: {
  row: UpcomingRow;
  catalog: Catalog;
  neighbours: string[];
  onClose: () => void;
  onSubmit: (o: PairOption) => Promise<void>;
}) {
  const [choice, setChoice] = useState<PairOption | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current: PairChoice | null =
    props.row.category_id && props.row.axis_id ? { categoryId: props.row.category_id, axisId: props.row.axis_id } : null;
  const unchanged = !!choice && current?.categoryId === choice.categoryId && current?.axisId === choice.axisId && props.row.source === 'admin';

  async function submit() {
    if (!choice) return;
    setSaving(true);
    setError(null);
    try {
      await props.onSubmit(choice);
      props.onClose();
    } catch (e) {
      setError(errMsg(e));
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      wide
      title={`${props.row.category_id ? 'Swap' : 'Set'} puzzle · ${formatDay(props.row.date)}${props.row.number ? ` · #${props.row.number}` : ''}`}
      onClose={props.onClose}
      footer={
        <>
          {choice && (
            <span className="adm-muted adm-grow">
              → {choice.categoryName} × {choice.axisName}
            </span>
          )}
          <button type="button" className="adm-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className="adm-btn adm-btn--primary" disabled={!choice || saving || unchanged} onClick={() => void submit()}>
            {saving ? 'Saving…' : 'Set puzzle'}
          </button>
        </>
      }
    >
      {props.row.pinned && <p className="adm-alert adm-alert--warn">This date is pinned. Setting a puzzle replaces the pin (source becomes “admin”).</p>}
      <PairPicker catalog={props.catalog} value={choice} current={current} neighbourAxes={props.neighbours} onChange={setChoice} />
      {error && <ErrorBanner message={error} />}
    </Dialog>
  );
}

function PinDialog(props: {
  row: UpcomingRow | null;
  catalog: Catalog;
  minDate: string | null;
  maxDate: string | null;
  neighboursFor: (date: string) => string[];
  onClose: () => void;
  onSubmit: (date: string, o: PairOption, note: string) => Promise<void>;
}) {
  const [date, setDate] = useState(props.row?.date ?? props.minDate ?? '');
  const [choice, setChoice] = useState<PairOption | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const tooEarly = !!props.minDate && !!date && date < props.minDate;

  async function submit() {
    if (!choice || !date) return;
    setSaving(true);
    setError(null);
    try {
      await props.onSubmit(date, choice, note);
      props.onClose();
    } catch (e) {
      setError(e instanceof AdminError && e.code === 'ASD01' ? `${e.message}` : errMsg(e));
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      wide
      title="Pin a puzzle"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="adm-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button type="button" className="adm-btn adm-btn--primary" disabled={!choice || !date || saving || tooEarly} onClick={() => void submit()}>
            {saving ? 'Pinning…' : 'Pin'}
          </button>
        </>
      }
    >
      <div className="adm-form-row">
        <label className="adm-field">
          <span>Date</span>
          <input
            type="date"
            className="adm-input"
            value={date}
            min={props.minDate ?? undefined}
            max={props.maxDate ?? undefined}
            onChange={(e) => setDate(e.target.value)}
            required
          />
        </label>
        <label className="adm-field adm-grow">
          <span>Note (optional)</span>
          <input
            type="text"
            className="adm-input"
            maxLength={500}
            value={note}
            placeholder="e.g. Oscars week"
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
      </div>
      {tooEarly && <p className="adm-row-error">Live and past dates are locked. Pick {formatDay(props.minDate!)} or later.</p>}
      <p className="adm-muted adm-small">Pins always win: the scheduler keeps them and the puzzle is applied immediately.</p>
      <PairPicker catalog={props.catalog} value={choice} neighbourAxes={date ? props.neighboursFor(date) : []} onChange={setChoice} />
      {error && <ErrorBanner message={error} />}
    </Dialog>
  );
}

function ConfirmDialog(props: {
  title: string;
  confirmLabel: string;
  danger?: boolean;
  withRefill?: boolean;
  children: ReactNode;
  onClose: () => void;
  onConfirm: (refill: boolean) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [refill, setRefill] = useState(true);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setSaving(true);
    setError(null);
    try {
      await props.onConfirm(props.withRefill ? refill : false);
      props.onClose();
    } catch (e) {
      setError(errMsg(e));
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      title={props.title}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="adm-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={`adm-btn ${props.danger ? 'adm-btn--danger-solid' : 'adm-btn--primary'}`}
            disabled={saving}
            onClick={() => void go()}
          >
            {saving ? 'Working…' : props.confirmLabel}
          </button>
        </>
      }
    >
      {props.children}
      {props.withRefill && (
        <label className="adm-check">
          <input type="checkbox" checked={refill} onChange={(e) => setRefill(e.target.checked)} /> Run the scheduler afterwards to refill now
        </label>
      )}
      {error && <ErrorBanner message={error} />}
    </Dialog>
  );
}
