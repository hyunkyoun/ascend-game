import { describe, expect, it } from 'vitest';
import {
  addDays,
  buildNewItem,
  formatDay,
  formatDecimal,
  formatInt,
  formatTimestamp,
  lockMessage,
  normalizeForSearch,
  relativeTime,
  rowLock,
  searchItems,
  slugify,
  sourceLabel,
  suggestItemId,
  titleCase,
  weekdayOf,
} from './format.ts';
import type { AnswerItem } from './types.ts';

describe('dates', () => {
  it('formats calendar dates without timezone drift', () => {
    expect(formatDay('2026-12-17')).toBe('Thu 17 Dec');
    expect(formatDay('2027-01-01')).toBe('Fri 1 Jan');
    expect(formatDay('nope')).toBe('nope');
    expect(weekdayOf('2026-12-13')).toBe(0);
  });
  it('adds days across month/year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28');
  });
  it('formats timestamps in UTC', () => {
    expect(formatTimestamp('2026-12-10T00:05:02Z')).toBe('10 Dec 00:05 UTC');
    expect(formatTimestamp(null)).toBe('—');
  });
  it('relative time', () => {
    const now = Date.parse('2026-12-10T12:00:00Z');
    expect(relativeTime('2026-12-10T11:59:30Z', now)).toBe('just now');
    expect(relativeTime('2026-12-10T11:55:00Z', now)).toBe('5m ago');
    expect(relativeTime('2026-12-10T07:00:00Z', now)).toBe('5h ago');
    expect(relativeTime('2026-12-07T12:00:00Z', now)).toBe('3d ago');
    expect(relativeTime('2026-12-10T15:00:00Z', now)).toBe('in 3h');
  });
});

describe('numbers', () => {
  it('formats ints and decimals, null as dash', () => {
    expect(formatInt(12345.4)).toBe('12,345');
    expect(formatInt(null)).toBe('—');
    expect(formatDecimal(9.456, 2)).toBe('9.46');
    expect(formatDecimal(1234.5)).toBe('1,234.5');
    expect(formatDecimal(undefined)).toBe('—');
  });
});

describe('row locks', () => {
  it('editable rows have no lock; live and past are locked with a reason', () => {
    expect(rowLock({ live: false, editable: true })).toBeNull();
    expect(rowLock({ live: true, editable: false })).toBe('live');
    expect(rowLock({ live: false, editable: false })).toBe('past');
    expect(lockMessage('live')).toMatch(/live/i);
    expect(lockMessage(null)).toBe('');
  });
  it('source label', () => {
    expect(sourceLabel({ source: null, category_id: null })).toBe('empty');
    expect(sourceLabel({ source: 'pinned', category_id: 'films' })).toBe('pinned');
  });
});

describe('new item drafts', () => {
  it('title-cases input but keeps deliberate capitals', () => {
    expect(titleCase('  the   great gatsby ')).toBe('The Great Gatsby');
    expect(titleCase('iPhone mini')).toBe('iPhone Mini');
  });
  it('slugifies and suggests unique admin ids', () => {
    expect(slugify('Crème Brûlée!')).toBe('creme-brulee');
    expect(suggestItemId('Mountain Lion', [])).toBe('admin:mountain-lion');
    expect(suggestItemId('Mountain Lion', ['admin:mountain-lion', 'admin:mountain-lion-2'])).toBe('admin:mountain-lion-3');
    expect(suggestItemId('!!!', [])).toBe('admin:item');
  });
  it('validates like the server', () => {
    expect(buildNewItem({ id: ' x1 ', name: ' Blue  Whale ', year: '' }, { allowYear: false })).toEqual({
      ok: true,
      item: { id: 'x1', name: 'Blue Whale', aliases: [] },
    });
    expect(buildNewItem({ id: 'x', name: 'Y', year: '1997' }, { allowYear: true })).toEqual({
      ok: true,
      item: { id: 'x', name: 'Y', aliases: [], year: 1997 },
    });
    expect(buildNewItem({ id: 'x', name: 'Y', year: '1997' }, { allowYear: false })).toMatchObject({ ok: true, item: { id: 'x' } });
    expect(buildNewItem({ id: 'x', name: 'Y', year: '19x7' }, { allowYear: true }).ok).toBe(false);
    expect(buildNewItem({ id: '', name: 'Y', year: '' }, { allowYear: false }).ok).toBe(false);
    expect(buildNewItem({ id: 'a', name: ' ', year: '' }, { allowYear: false }).ok).toBe(false);
    expect(buildNewItem({ id: 'a1', name: 'Z', year: '' }, { allowYear: false, existingIds: ['a1'] })).toEqual({
      ok: false,
      error: 'An item with that id already exists.',
    });
  });
});

describe('item search', () => {
  const items: AnswerItem[] = [
    { id: '1', name: 'Puma', aliases: ['Cougar', 'Mountain lion'] },
    { id: '2', name: 'Lion', aliases: [] },
    { id: '3', name: 'Sea lion' },
    { id: '4', name: 'Crème brûlée' },
  ];
  it('normalizes like the engine (accents, case, punctuation, leading "the")', () => {
    expect(normalizeForSearch('The Crème-Brûlée')).toBe('cremebrulee');
  });
  it('ranks exact, then prefix, then substring, and reports the matched alias', () => {
    const r = searchItems(items, 'lion');
    expect(r.map((m) => m.item.id)).toEqual(['2', '1', '3']);
    expect(r[1]!.matched).toBe('Mountain lion');
    expect(searchItems(items, 'coug')[0]).toMatchObject({ matched: 'Cougar', rank: 1 });
    expect(searchItems(items, 'creme')[0]!.item.id).toBe('4');
  });
  it('empty query lists alphabetically, honouring the limit', () => {
    expect(searchItems(items, '  ', 2).map((m) => m.item.name)).toEqual(['Crème brûlée', 'Lion']);
  });
});
