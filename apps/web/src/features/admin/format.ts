/** Pure formatting helpers for the admin page (no DOM, no clock: time comes in as a parameter). */
import type { AnswerItem, UpcomingRow } from './types.ts';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseYmd(date: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "2026-12-17" -> "Thu 17 Dec" (calendar date, timezone-independent). */
export function formatDay(date: string): string {
  const d = parseYmd(date);
  if (!d) return date;
  return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** "2026-12-17" -> "17 Dec 2026". */
export function formatDayWithYear(date: string): string {
  const d = parseYmd(date);
  if (!d) return date;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Weekday index 0 (Sun) .. 6 (Sat) of a calendar date, or -1. */
export function weekdayOf(date: string): number {
  const d = parseYmd(date);
  return d ? d.getUTCDay() : -1;
}

export function addDays(date: string, days: number): string {
  const d = parseYmd(date);
  if (!d) return date;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO timestamp -> "17 Dec 14:05 UTC". */
export function formatTimestamp(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hh}:${mm} UTC`;
}

/** "3m ago", "5h ago", "2d ago", "just now"; future times read "in 3m". */
export function relativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '—';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return iso;
  const diff = nowMs - t;
  const abs = Math.abs(diff);
  const units: [number, string][] = [
    [86_400_000, 'd'],
    [3_600_000, 'h'],
    [60_000, 'm'],
  ];
  for (const [ms, label] of units) {
    if (abs >= ms) {
      const n = Math.floor(abs / ms);
      return diff >= 0 ? `${n}${label} ago` : `in ${n}${label}`;
    }
  }
  return 'just now';
}

/** Integer with thousands separators; null -> "—". */
export function formatInt(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return Math.round(n).toLocaleString('en-US');
}

/** Fixed decimals; null -> "—". */
export function formatDecimal(n: number | null | undefined, digits = 1): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

// ---------------------------------------------------------------- schedule rows

export type RowLock = 'live' | 'past' | null;

/** Why a schedule row can't be edited (the server refuses with ASD01), or null if editable. */
export function rowLock(row: Pick<UpcomingRow, 'live' | 'editable'>): RowLock {
  if (row.editable) return null;
  return row.live ? 'live' : 'past';
}

export function lockMessage(lock: RowLock): string {
  if (lock === 'live') return 'Live somewhere on Earth right now; live puzzles are locked.';
  if (lock === 'past') return 'Past puzzles are locked.';
  return '';
}

export function sourceLabel(row: Pick<UpcomingRow, 'source' | 'category_id'>): string {
  if (!row.category_id || !row.source) return 'empty';
  return row.source;
}

// ---------------------------------------------------------------- rejected answers -> items

/** "the  great  gatsby" -> "The Great Gatsby" (keeps inner capitals like "iPhone" as typed). */
export function titleCase(input: string): string {
  return input
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .map((w) => (w ? (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w) : w))
    .join(' ');
}

/** Lowercase ASCII slug: "Crème Brûlée!" -> "creme-brulee". */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/** A new item id "admin:<slug>" that isn't in `existingIds` (suffix -2, -3, ...). */
export function suggestItemId(name: string, existingIds: Iterable<string>): string {
  const taken = new Set(existingIds);
  const base = `admin:${slugify(name) || 'item'}`;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const candidate = `${base}-${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

export interface NewItemDraft {
  id: string;
  name: string;
  year: string;
}

export type DraftCheck = { ok: true; item: AnswerItem } | { ok: false; error: string };

/** Validates the "Add as item" form the same way admin_resolve_rejection will (ASD06). */
export function buildNewItem(draft: NewItemDraft, opts: { allowYear: boolean; existingIds?: Iterable<string> }): DraftCheck {
  const id = draft.id.trim();
  const name = draft.name.trim().replace(/\s+/g, ' ');
  if (id.length < 1 || id.length > 100) return { ok: false, error: 'Id must be 1-100 characters.' };
  if (name.length < 1 || name.length > 200) return { ok: false, error: 'Name must be 1-200 characters.' };
  if (opts.existingIds && new Set(opts.existingIds).has(id)) return { ok: false, error: 'An item with that id already exists.' };
  const item: AnswerItem = { id, name, aliases: [] };
  const yearText = draft.year.trim();
  if (opts.allowYear && yearText !== '') {
    if (!/^-?\d{1,4}$/.test(yearText)) return { ok: false, error: 'Year must be a whole number, e.g. 1997.' };
    item.year = Number(yearText);
  }
  return { ok: true, item };
}

// ---------------------------------------------------------------- item search (alias picker)

/** Lowercase, accent-free, alphanumerics only: close to the engine's normalize() for matching. */
export function normalizeForSearch(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]/g, '');
}

export interface ItemMatch {
  item: AnswerItem;
  /** The name or alias that matched. */
  matched: string;
  rank: number;
}

/**
 * Searches names and aliases. Ranks: exact 0, prefix 1, substring 2. Ties sort by name.
 * An empty query returns the first `limit` items alphabetically.
 */
export function searchItems(items: AnswerItem[], query: string, limit = 20): ItemMatch[] {
  const q = normalizeForSearch(query);
  if (!q) {
    return [...items]
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit)
      .map((item) => ({ item, matched: item.name, rank: 3 }));
  }
  const out: ItemMatch[] = [];
  for (const item of items) {
    let best: ItemMatch | null = null;
    for (const label of [item.name, ...(item.aliases ?? [])]) {
      const n = normalizeForSearch(label);
      if (!n) continue;
      const rank = n === q ? 0 : n.startsWith(q) ? 1 : n.includes(q) ? 2 : -1;
      if (rank >= 0 && (!best || rank < best.rank)) best = { item, matched: label, rank };
    }
    if (best) out.push(best);
  }
  out.sort((a, b) => a.rank - b.rank || a.item.name.localeCompare(b.item.name));
  return out.slice(0, limit);
}
