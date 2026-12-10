/**
 * Optimistic edits of the upcoming-schedule rows. Pure; the page refetches admin_upcoming after
 * every successful write, so these only bridge the round trip (and are undone on error).
 */
import type { PuzzleJson, UpcomingRow } from './types.ts';

export type QueueEdit =
  | { kind: 'set'; date: string; categoryId: string; categoryName: string; axisId: string; band: UpcomingRow['band'] }
  | { kind: 'pin'; date: string; categoryId: string; categoryName: string; axisId: string; band: UpcomingRow['band']; note: string | null }
  | { kind: 'veto'; date: string }
  | { kind: 'unpin'; date: string };

const emptied = (r: UpcomingRow): UpcomingRow => ({
  ...r,
  number: null,
  puzzle_id: null,
  category_id: null,
  category_name: null,
  axis_id: null,
  band: null,
  source: null,
  pinned: false,
  pin_note: null,
});

/** Applies one edit to the rows (the row for `edit.date` only; other rows are returned as-is). */
export function applyQueueEdit(rows: UpcomingRow[], edit: QueueEdit): UpcomingRow[] {
  return rows.map((r) => {
    if (r.date !== edit.date) return r;
    switch (edit.kind) {
      case 'set':
        // admin_set_puzzle also removes any pin on that date.
        return {
          ...r,
          category_id: edit.categoryId,
          category_name: edit.categoryName,
          axis_id: edit.axisId,
          band: edit.band ?? 'medium',
          source: 'admin',
          pinned: false,
          pin_note: null,
        };
      case 'pin':
        return {
          ...r,
          category_id: edit.categoryId,
          category_name: edit.categoryName,
          axis_id: edit.axisId,
          band: edit.band ?? 'medium',
          source: 'pinned',
          pinned: true,
          pin_note: edit.note,
        };
      case 'veto':
        return emptied(r);
      case 'unpin':
        // The pinned puzzle row is deleted; a non-pinned puzzle (shouldn't coexist with a pin) stays.
        return r.source === 'pinned' || !r.category_id ? emptied(r) : { ...r, pinned: false, pin_note: null };
    }
  });
}

/** Merges the puzzle JSON a write returned into its row (number and id become known). */
export function mergePuzzle(rows: UpcomingRow[], p: PuzzleJson): UpcomingRow[] {
  return rows.map((r) =>
    r.date === p.date
      ? { ...r, number: p.number, puzzle_id: p.id, category_id: p.category_id, axis_id: p.axis_id, band: p.band, source: p.source }
      : r,
  );
}

export interface QueueSummary {
  total: number;
  live: number;
  empty: number;
  pinned: number;
  admin: number;
  scheduler: number;
}

/** Counts for the section header; `empty` counts only editable (future) dates with no puzzle. */
export function summarizeQueue(rows: UpcomingRow[]): QueueSummary {
  const s: QueueSummary = { total: rows.length, live: 0, empty: 0, pinned: 0, admin: 0, scheduler: 0 };
  for (const r of rows) {
    if (r.live) s.live++;
    if (!r.category_id && r.editable) s.empty++;
    if (r.pinned) s.pinned++;
    if (r.category_id && r.source === 'admin') s.admin++;
    if (r.category_id && r.source === 'scheduler') s.scheduler++;
  }
  return s;
}

/** Axis used the day before and after `date` (for a "same axis as neighbour" hint in the picker). */
export function neighbourAxes(rows: UpcomingRow[], date: string): string[] {
  const i = rows.findIndex((r) => r.date === date);
  if (i < 0) return [];
  return [rows[i - 1]?.axis_id, rows[i + 1]?.axis_id].filter((a): a is string => !!a);
}
