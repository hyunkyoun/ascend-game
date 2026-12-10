import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AdminError,
  checkAdminAccess,
  fetchAnswerList,
  fetchCatalog,
  fetchPuzzleStats,
  fetchRejections,
  fetchSchedulerRuns,
  fetchUpcoming,
  normalizeWarnings,
  parseAnswerList,
  pinPuzzle,
  resolveRejection,
  runScheduler,
  setPuzzle,
  toAdminError,
  unpinPuzzle,
  vetoPuzzle,
} from './adminClient.ts';
import { createFakeAdminClient } from './dev/fakeClient.ts';

const NOW = Date.parse('2026-12-10T10:00:00Z'); // live window 2026-12-09 .. 2026-12-11

/** Records rpc calls and answers with a canned result: checks exact RPC names / argument names. */
function recorder(result: { data: unknown; error: unknown } = { data: null, error: null }) {
  const calls: { name: string; args: unknown }[] = [];
  const client = {
    rpc: (name: string, args: unknown) => {
      calls.push({ name, args });
      return Promise.resolve(result);
    },
  } as unknown as SupabaseClient;
  return { client, calls };
}

describe('RPC names and argument names match docs/API.md', () => {
  it('schedule writes', async () => {
    const { client, calls } = recorder({ data: {}, error: null });
    await setPuzzle(client, '2026-12-20', 'films', 'newer');
    await vetoPuzzle(client, '2026-12-20');
    await pinPuzzle(client, '2026-12-20', 'films', 'newer', '  ');
    await pinPuzzle(client, '2026-12-21', 'films', 'newer', ' Oscars ');
    await unpinPuzzle(client, '2026-12-20');
    expect(calls).toEqual([
      { name: 'admin_set_puzzle', args: { p_date: '2026-12-20', p_category_id: 'films', p_axis_id: 'newer' } },
      { name: 'admin_veto', args: { p_date: '2026-12-20' } },
      { name: 'admin_pin', args: { p_date: '2026-12-20', p_category_id: 'films', p_axis_id: 'newer', p_note: null } },
      { name: 'admin_pin', args: { p_date: '2026-12-21', p_category_id: 'films', p_axis_id: 'newer', p_note: 'Oscars' } },
      { name: 'admin_unpin', args: { p_date: '2026-12-20' } },
    ]);
  });

  it('reads and rejection resolution', async () => {
    const { client, calls } = recorder({ data: [], error: null });
    await fetchUpcoming(client, 30);
    await fetchRejections(client, { limit: 25, offset: 50, onlyUnreviewed: false });
    await fetchPuzzleStats(client);
    await fetchPuzzleStats(client, { from: '2026-11-01', to: '2026-12-01' });
    await resolveRejection(client, 7, { action: 'ignored' });
    await resolveRejection(client, 7, { action: 'added_alias', itemId: 'Q1' });
    await resolveRejection(client, 7, { action: 'added_alias', itemId: 'Q1', alias: ' Cougar ' });
    await resolveRejection(client, 7, { action: 'added_item', item: { id: 'admin:x', name: 'X', aliases: [] } });
    expect(calls).toEqual([
      { name: 'admin_upcoming', args: { p_days: 30 } },
      { name: 'admin_rejections', args: { p_limit: 25, p_offset: 50, p_only_unreviewed: false } },
      { name: 'admin_puzzle_stats', args: {} },
      { name: 'admin_puzzle_stats', args: { p_from: '2026-11-01', p_to: '2026-12-01' } },
      { name: 'admin_resolve_rejection', args: { p_id: 7, p_action: 'ignored' } },
      { name: 'admin_resolve_rejection', args: { p_id: 7, p_action: 'added_alias', p_alias_for_item_id: 'Q1' } },
      { name: 'admin_resolve_rejection', args: { p_id: 7, p_action: 'added_alias', p_alias_for_item_id: 'Q1', p_item: { alias: 'Cougar' } } },
      { name: 'admin_resolve_rejection', args: { p_id: 7, p_action: 'added_item', p_item: { id: 'admin:x', name: 'X', aliases: [] } } },
    ]);
  });

  it('coerces numeric strings (bigint/numeric) to numbers', async () => {
    const { client } = recorder({
      data: [{ puzzle_id: 'p', number: '3', plays: '5', account_plays: '2', guest_plays: '3', avg_altitude: '9.50', avg_score: null, rejections: '12', distinct_rejections: '4' }],
      error: null,
    });
    const [row] = await fetchPuzzleStats(client);
    expect(row).toMatchObject({ number: 3, plays: 5, avg_altitude: 9.5, avg_score: null, rejections: 12 });
  });

  it('throws AdminError with the server code and friendly message', async () => {
    const { client } = recorder({ data: null, error: { code: 'ASD01', message: "Live and past puzzles can't be changed. Pick a date after 2026-12-11." } });
    await expect(vetoPuzzle(client, '2026-12-10')).rejects.toMatchObject({ name: 'AdminError', code: 'ASD01', message: expect.stringMatching(/after 2026-12-11/) });
  });
});

describe('toAdminError', () => {
  it('falls back to a known message by code, then a generic one', () => {
    expect(toAdminError({ code: 'ASA03', message: '' })).toMatchObject({ code: 'ASA03', message: 'Admins only.' });
    expect(toAdminError(null)).toMatchObject({ code: 'unknown', message: 'Something went wrong.' });
    const e = new AdminError('x', 'y');
    expect(toAdminError(e)).toBe(e);
  });
  it('normalizes scheduler warnings', () => {
    expect(normalizeWarnings([{ date: '2026-12-20', reason: 'r' }, null, 5])).toEqual([{ date: '2026-12-20', reason: 'r' }]);
    expect(normalizeWarnings('x')).toEqual([]);
  });
});

describe('against the fake client', () => {
  it('access check: signed out, not admin, admin', async () => {
    expect(await checkAdminAccess(createFakeAdminClient({ now: NOW, signedIn: false }))).toBe('signed-out');
    expect(await checkAdminAccess(createFakeAdminClient({ now: NOW, isAdmin: false }))).toBe('not-admin');
    expect(await checkAdminAccess(createFakeAdminClient({ now: NOW }))).toBe('admin');
  });

  it('non-admins get ASA03 from admin RPCs and no rows from admin tables', async () => {
    const c = createFakeAdminClient({ now: NOW, isAdmin: false, size: 'small' });
    await expect(fetchUpcoming(c)).rejects.toMatchObject({ code: 'ASA03' });
    expect((await fetchCatalog(c)).categories).toEqual([]);
  });

  it('upcoming: live rows locked, writes on live dates refused with ASD01', async () => {
    const c = createFakeAdminClient({ now: NOW, size: 'small' });
    const rows = await fetchUpcoming(c, 30);
    expect(rows[0]).toMatchObject({ date: '2026-12-09', live: true, editable: false });
    expect(rows.filter((r) => r.live).map((r) => r.date)).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
    expect(rows.at(-1)!.date).toBe('2027-01-10');
    await expect(setPuzzle(c, '2026-12-11', 'animals', 'alphabetical')).rejects.toMatchObject({ code: 'ASD01' });
    await expect(setPuzzle(c, '2026-12-20', 'animals', 'newer')).rejects.toMatchObject({ code: 'ASD04' });
    const p = await setPuzzle(c, '2026-12-20', 'films', 'newer');
    expect(p).toMatchObject({ date: '2026-12-20', source: 'admin', band: 'hard' });
  });

  it('veto then run scheduler refills the date', async () => {
    const c = createFakeAdminClient({ now: NOW, size: 'small' });
    expect(await vetoPuzzle(c, '2026-12-15')).toEqual({ deleted: true });
    expect((await fetchUpcoming(c)).find((r) => r.date === '2026-12-15')!.puzzle_id).toBeNull();
    const run = await runScheduler(c);
    expect(run).toMatchObject({ ok: true, trigger: 'admin', fromDate: '2026-12-12' });
    expect(run.inserted).toBeGreaterThan(0);
    expect((await fetchUpcoming(c)).find((r) => r.date === '2026-12-15')!.puzzle_id).not.toBeNull();
    const [last] = await fetchSchedulerRuns(c, 1);
    expect(last!.inserted).toBe(run.inserted);
  });

  it('runScheduler surfaces the Edge Function error body', async () => {
    const c = createFakeAdminClient({ now: NOW, isAdmin: false, size: 'small' });
    await expect(runScheduler(c)).rejects.toMatchObject({ code: 'forbidden', message: 'Admins only.' });
  });

  it('resolving an alias updates the answer list and sibling rejections', async () => {
    const c = createFakeAdminClient({ now: NOW, size: 'small' });
    const rows = await fetchRejections(c, { limit: 50, offset: 0, onlyUnreviewed: true });
    expect(rows.length).toBeGreaterThan(0);
    for (let i = 1; i < rows.length; i++) expect(rows[i - 1]!.count).toBeGreaterThanOrEqual(rows[i]!.count);
    const target = rows[0]!;
    const before = await fetchAnswerList(c, target.category_id);
    const res = await resolveRejection(c, target.id, { action: 'added_alias', itemId: before.items[0]!.id });
    expect(res).toMatchObject({ changed: true, version: before.version + 1 });
    const after = await fetchAnswerList(c, target.category_id);
    expect(after.items[0]!.aliases).toContain(target.example_input);
    const again = await fetchRejections(c, { limit: 50, offset: 0, onlyUnreviewed: true });
    expect(again.some((r) => r.category_id === target.category_id && r.normalized === target.normalized)).toBe(false);
  });

  it('added_item rejects duplicate ids with ASD06', async () => {
    const c = createFakeAdminClient({ now: NOW, size: 'small' });
    const [r] = await fetchRejections(c, { limit: 1, offset: 0, onlyUnreviewed: true });
    const list = await fetchAnswerList(c, r!.category_id);
    await expect(
      resolveRejection(c, r!.id, { action: 'added_item', item: { id: list.items[0]!.id, name: 'Dup' } }),
    ).rejects.toMatchObject({ code: 'ASD06' });
  });

  it('missing answer list maps to ASD03', async () => {
    const c = createFakeAdminClient({ now: NOW, size: 'small' });
    await expect(fetchAnswerList(c, 'nope')).rejects.toMatchObject({ code: 'ASD03' });
  });
});

describe('answer list shapes (get_answer_list may return Item[] or { items, version })', () => {
  const items = [{ id: 'a1', name: 'Lion', aliases: [] }, { id: 7, name: 'bad' }, null, { id: 'a2', name: 'Puma' }];
  it('parses a bare array, an object, a table row and a nested object', () => {
    expect(parseAnswerList(items)).toEqual({ items: [items[0], items[3]], version: 0 });
    expect(parseAnswerList({ items, version: 5 })).toMatchObject({ version: 5 });
    expect(parseAnswerList({ items: { items, version: 9 }, version: '4' })).toMatchObject({ version: 9 });
    expect(parseAnswerList({ items: [...items] , version: '4' })!.items).toHaveLength(2);
    expect(parseAnswerList({ items: items.slice(0, 1) }, 3)).toMatchObject({ version: 3 });
    expect(parseAnswerList('nope')).toBeNull();
    expect(parseAnswerList({ version: 2 })).toBeNull();
  });

  it('falls back to get_answer_list (either shape) when the table read gives nothing', async () => {
    for (const shape of ['array', 'object'] as const) {
      const c = createFakeAdminClient({ now: NOW, size: 'small', hideAnswerListsTable: true, answerListShape: shape });
      const [r] = await fetchRejections(c, { limit: 1, offset: 0, onlyUnreviewed: true });
      await expect(fetchAnswerList(c, r!.category_id)).rejects.toMatchObject({ code: 'ASD03' });
      const list = await fetchAnswerList(c, r!.category_id, r!.puzzle_id);
      expect(list.items.length).toBeGreaterThan(0);
      expect(list.version).toBe(shape === 'object' ? 3 : 0);
    }
  });
});
