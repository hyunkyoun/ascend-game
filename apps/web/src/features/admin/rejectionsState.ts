/**
 * Rejected-answers list state with optimistic resolve + rollback. Pure reducer.
 *
 * Resolving a rejection on the server also marks every other unreviewed rejection with the same
 * category + normalized text as reviewed, so the optimistic update does the same, and a failure
 * restores exactly the rows it touched.
 */
import type { RejectionRow, Resolution, ResolveResult } from './types.ts';

interface Snapshot {
  reviewed: boolean;
  resolution: RejectionRow['resolution'];
}

export interface PendingResolve {
  resolution: Resolution;
  /** Prior state of every row the optimistic update changed, by id. */
  snapshot: Record<number, Snapshot>;
}

export interface RejectionsState {
  rows: RejectionRow[];
  pending: Record<number, PendingResolve>;
  errors: Record<number, string>;
  /** Last success message (e.g. "Added alias ... (list v12, 331 items)"). */
  notice: string | null;
}

export type RejectionsAction =
  | { type: 'loaded'; rows: RejectionRow[] }
  | { type: 'resolve-start'; id: number; resolution: Resolution }
  | { type: 'resolve-success'; id: number; result: ResolveResult; notice: string }
  | { type: 'resolve-failure'; id: number; message: string }
  | { type: 'dismiss-error'; id: number }
  | { type: 'dismiss-notice' };

export const initialRejectionsState: RejectionsState = { rows: [], pending: {}, errors: {}, notice: null };

function without<T>(rec: Record<number, T>, id: number): Record<number, T> {
  if (!(id in rec)) return rec;
  const next = { ...rec };
  delete next[id];
  return next;
}

/** Rows a resolve of `target` affects: itself plus unreviewed rows with the same category + normalized. */
export function affectedIds(rows: RejectionRow[], target: RejectionRow): number[] {
  return rows
    .filter(
      (r) => r.id === target.id || (!r.reviewed && r.category_id === target.category_id && r.normalized === target.normalized),
    )
    .map((r) => r.id);
}

export function rejectionsReducer(state: RejectionsState, action: RejectionsAction): RejectionsState {
  switch (action.type) {
    case 'loaded':
      return { rows: action.rows, pending: {}, errors: {}, notice: state.notice };

    case 'resolve-start': {
      const target = state.rows.find((r) => r.id === action.id);
      if (!target || state.pending[action.id]) return state;
      const ids = new Set(affectedIds(state.rows, target));
      const snapshot: Record<number, Snapshot> = {};
      const rows = state.rows.map((r) => {
        if (!ids.has(r.id)) return r;
        snapshot[r.id] = { reviewed: r.reviewed, resolution: r.resolution };
        return { ...r, reviewed: true, resolution: action.resolution };
      });
      return {
        ...state,
        rows,
        pending: { ...state.pending, [action.id]: { resolution: action.resolution, snapshot } },
        errors: without(state.errors, action.id),
      };
    }

    case 'resolve-success':
      if (!state.pending[action.id]) return state;
      return { ...state, pending: without(state.pending, action.id), notice: action.notice };

    case 'resolve-failure': {
      const p = state.pending[action.id];
      if (!p) return state;
      const rows = state.rows.map((r) => {
        const s = p.snapshot[r.id];
        // Only roll back rows still showing this optimistic resolution (another resolve may have won since).
        return s && r.resolution === p.resolution ? { ...r, reviewed: s.reviewed, resolution: s.resolution } : r;
      });
      return {
        ...state,
        rows,
        pending: without(state.pending, action.id),
        errors: { ...state.errors, [action.id]: action.message },
      };
    }

    case 'dismiss-error':
      return { ...state, errors: without(state.errors, action.id) };

    case 'dismiss-notice':
      return { ...state, notice: null };
  }
}

/**
 * Rows to show. With `onlyUnreviewed`, optimistically resolved rows disappear at once, except rows
 * with an error (rolled back, so unreviewed again) which stay visible with their message.
 */
export function visibleRejections(state: RejectionsState, onlyUnreviewed: boolean): RejectionRow[] {
  if (!onlyUnreviewed) return state.rows;
  return state.rows.filter((r) => !r.reviewed);
}

export function resolutionLabel(resolution: Resolution | null): string {
  switch (resolution) {
    case 'added_item':
      return 'added as item';
    case 'added_alias':
      return 'added as alias';
    case 'ignored':
      return 'ignored';
    default:
      return 'unreviewed';
  }
}

export function resolveNotice(row: Pick<RejectionRow, 'example_input' | 'category_name'>, resolution: Resolution, result: ResolveResult, target?: string): string {
  const what = `"${row.example_input}"`;
  const others = result.resolved > 1 ? ` (+${result.resolved - 1} matching)` : '';
  if (resolution === 'ignored') return `Ignored ${what}${others}.`;
  const list = result.changed
    ? `${row.category_name} list v${result.version}, ${result.item_count} items`
    : `already in ${row.category_name}; list unchanged`;
  if (resolution === 'added_item') return `Added ${what} as an item${others} (${list}).`;
  return `Added ${what} as an alias${target ? ` of ${target}` : ''}${others} (${list}).`;
}
