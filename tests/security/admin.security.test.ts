/**
 * Attack area 3: admin data and actions as a normal user and as anon: every admin_* RPC, the admin
 * tables (reads and the admin-only column updates), schedule-puzzles without a valid secret or admin
 * JWT, and forged JWTs.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  ANON_KEY,
  SUPABASE_URL,
  type PuzzleWorld,
  type TestUser,
  anonClient,
  callFn,
  cleanupUsers,
  clientForToken,
  createUser,
  dump,
  isDenied,
  puzzleWorld,
  svc,
} from './helpers.ts';

let world: PuzzleWorld;
let user: TestUser;
let futureDate: string;
let snapshot: string;

async function scheduleSnapshot(): Promise<string> {
  // Only the rows these attacks target (other agents share the stack, so don't snapshot everything).
  const dates = [futureDate, '2099-12-31'];
  const [p, pins, vetoes, runs, cfg, axes, cats, rej] = await Promise.all([
    svc.from('puzzles').select('id, date, number, category_id, axis_id, source').in('date', dates).order('date'),
    svc.from('pinned_puzzles').select('*').in('date', dates).order('date'),
    svc.from('puzzle_vetoes').select('id').in('date', dates).order('id'),
    svc.from('scheduler_runs').select('id', { count: 'exact', head: true }),
    svc.from('scheduler_config').select('config'),
    svc.from('axes').select('id, enabled').order('id'),
    svc.from('categories').select('id, name, tags, active').order('id'),
    svc.from('rejected_answers').select('id, reviewed, resolution').eq('reviewed', true).order('id'),
  ]);
  return dump([p.data, pins.data, vetoes.data, runs.count, cfg.data, axes.data, cats.data, rej.data]);
}

beforeAll(async () => {
  world = await puzzleWorld();
  futureDate = world.future[world.future.length - 1]!.date;
  user = await createUser();
  snapshot = await scheduleSnapshot();
});

afterAll(async () => {
  await cleanupUsers();
});

const ADMIN_RPCS = (d: string): [string, Record<string, unknown>][] => [
  ['admin_upcoming', { p_days: 30 }],
  ['admin_set_puzzle', { p_date: d, p_category_id: 'test-animals', p_axis_id: 'alphabetical' }],
  ['admin_veto', { p_date: d }],
  ['admin_pin', { p_date: d, p_category_id: 'test-animals', p_axis_id: 'alphabetical', p_note: 'pwned' }],
  ['admin_unpin', { p_date: d }],
  ['admin_rejections', { p_limit: 500, p_offset: 0, p_only_unreviewed: false }],
  ['admin_resolve_rejection', { p_id: 1, p_action: 'ignored', p_item: null, p_alias_for_item_id: null }],
  ['admin_puzzle_stats', { p_from: null, p_to: null }],
];

describe.each([
  ['anon', () => anonClient(), ['42501', 'PGRST202']],
  ['user', () => user.client, ['ASA03']],
] as [string, () => SupabaseClient, string[]][])('admin RPCs as %s', (_who, c, codes) => {
  it.each(ADMIN_RPCS('2099-01-01').map(([n]) => [n]))('%s is refused', async (name) => {
    const args = Object.fromEntries(ADMIN_RPCS(futureDate))[name]!;
    const { data, error } = await c().rpc(name, args);
    expect(data).toBeNull();
    expect(codes).toContain(error?.code);
  });
});

describe('admin tables', () => {
  it('normal user reads nothing from admin-only tables', async () => {
    for (const t of ['axes', 'category_axis_pairs', 'pinned_puzzles', 'scheduler_config', 'scheduler_runs', 'puzzle_stats', 'rejected_answers', 'puzzle_vetoes', 'answer_list_versions']) {
      const { data, error } = await user.client.from(t).select('*');
      expect(error !== null || (data ?? []).length === 0, t).toBe(true);
    }
  });

  it('anon reads nothing from admin-only tables (no privilege)', async () => {
    for (const t of ['axes', 'category_axis_pairs', 'pinned_puzzles', 'scheduler_config', 'scheduler_runs', 'puzzle_stats', 'rejected_answers', 'puzzle_vetoes', 'answer_list_versions']) {
      const { data, error } = await anonClient().from(t).select('*');
      expect(error !== null || (data ?? []).length === 0, t).toBe(true);
    }
  });

  it('normal user / anon cannot use the admin column updates or write admin tables', async () => {
    const live = world.live[0]!;
    for (const c of [user.client, anonClient()]) {
      await c.from('categories').update({ name: 'pwned', active: false }).eq('id', live.category_id);
      await c.from('axes').update({ enabled: false }).neq('id', '');
      await c.from('scheduler_config').update({ config: { horizonDays: 0 } }).eq('id', true);
      const ins = await c.from('puzzles').insert({ number: 99_999, date: '2099-12-31', category_id: live.category_id, axis_id: live.axis_id, band: 'easy' });
      expect(isDenied(ins.error)).toBe(true);
      const upd = await c.from('puzzles').update({ category_id: 'test-films' }).eq('id', live.id);
      expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
      const del = await c.from('puzzles').delete().eq('id', live.id);
      expect(isDenied(del.error) || del.error === null).toBe(true);
      const pin = await c.from('pinned_puzzles').insert({ date: '2099-12-31', category_id: live.category_id, axis_id: live.axis_id });
      expect(isDenied(pin.error)).toBe(true);
      const al = await c.from('answer_lists').update({ items: [] }).eq('category_id', live.category_id);
      expect(isDenied(al.error)).toBe(true);
      const rj = await c.from('rejected_answers').update({ reviewed: true }).neq('id', 0);
      expect(isDenied(rj.error) || rj.error === null).toBe(true);
    }
    expect(await scheduleSnapshot()).toBe(snapshot);
  });

  it('user_metadata { is_admin: true } (self-service via auth.updateUser) grants nothing', async () => {
    const victim = await createUser();
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'PUT',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${victim.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: { is_admin: true, role: 'service_role' } }),
    });
    expect(res.status).toBe(200);
    const { error: e2 } = await victim.client.rpc('admin_upcoming', { p_days: 1 });
    expect(e2?.code).toBe('ASA03');
    const { data } = await svc.from('profiles').select('is_admin').eq('id', victim.id).single();
    expect(data?.is_admin).toBe(false);
  });
});

describe('schedule-puzzles function', () => {
  it('no auth -> 401', async () => {
    const r = await callFn('schedule-puzzles', { body: {} });
    expect(r.status).toBe(401);
  });

  it('anon key as bearer -> 401', async () => {
    const r = await callFn('schedule-puzzles', { token: ANON_KEY, body: {} });
    expect(r.status).toBe(401);
  });

  // (A trailing-space variant is not tested: HTTP strips header whitespace, so it IS the real secret.)
  it('wrong / empty / near-miss secret -> 401', async () => {
    for (const secret of ['wrong', '', ' ', 'local-scheduler-secre', 'LOCAL-SCHEDULER-SECRET', 'local-scheduler-secretX']) {
      const r = await callFn('schedule-puzzles', { headers: { 'x-scheduler-secret': secret }, body: {} });
      expect(r.status, `secret ${JSON.stringify(secret)}`).toBe(401);
    }
  });

  it('normal user JWT -> 403 (also with a wrong secret)', async () => {
    const r1 = await callFn('schedule-puzzles', { token: user.token, body: {} });
    expect(r1.status).toBe(403);
    const r2 = await callFn('schedule-puzzles', { token: user.token, headers: { 'x-scheduler-secret': 'nope' }, body: {} });
    expect(r2.status).toBe(403);
  });

  it('service-role-looking or garbage tokens -> 401', async () => {
    for (const tok of ['null', 'undefined', 'eyJhbGciOiJub25lIn0.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.', 'a.b.c']) {
      const r = await callFn('schedule-puzzles', { token: tok, body: {} });
      expect(r.status, tok).toBe(401);
    }
  });

  it('no scheduler run was recorded and the schedule is unchanged', async () => {
    expect(await scheduleSnapshot()).toBe(snapshot);
  });
});

describe('forged JWTs', () => {
  function forge(token: string, patch: Record<string, unknown>, alg?: string): string {
    const [h, p, s] = token.split('.');
    const dec = (x: string) => JSON.parse(Buffer.from(x, 'base64url').toString('utf8'));
    const enc = (x: unknown) => Buffer.from(JSON.stringify(x)).toString('base64url');
    const header = alg ? { ...dec(h!), alg } : dec(h!);
    return `${enc(header)}.${enc({ ...dec(p!), ...patch })}.${alg === 'none' ? '' : s}`;
  }

  it('role=service_role with a stale signature is rejected by PostgREST', async () => {
    const t = forge(user.token, { role: 'service_role' });
    const { data, error } = await clientForToken(t).from('profiles').select('id');
    expect(error).not.toBeNull();
    expect(data).toBeNull();
  });

  it('alg=none token is rejected', async () => {
    const t = forge(user.token, { role: 'service_role' }, 'none');
    const res = await fetch(`${SUPABASE_URL}/rest/v1/profiles?select=id,is_admin`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${t}` } });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('sub swapped to another user is rejected', async () => {
    const other = await createUser();
    const t = forge(user.token, { sub: other.id });
    const { data, error } = await clientForToken(t).from('profiles').select('id');
    expect(error).not.toBeNull();
    expect(dump(data)).not.toContain(other.id);
    const r = await callFn('submit-result', { token: t, body: {} });
    expect(r.status).toBe(401);
  });

  it('auth admin API is not usable with a user token or the anon key', async () => {
    const r1 = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${user.token}` } });
    expect(r1.status).toBeGreaterThanOrEqual(401);
    const r2 = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${ANON_KEY}` } });
    expect(r2.status).toBeGreaterThanOrEqual(401);
  });
});
