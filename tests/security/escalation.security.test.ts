/**
 * Privilege escalation and account-level attacks: profile column writes (is_admin, stats, referral
 * fields), entitlements, friend graph writes, referral abuse, reading other users, internal
 * SECURITY DEFINER functions (the EXECUTE allowlist), and delete-account on someone else.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANON_KEY,
  SUPABASE_URL,
  type TestUser,
  anonClient,
  callFn,
  cleanupUsers,
  createUser,
  dump,
  isDenied,
  seedUser,
  svc,
} from './helpers.ts';

let attacker: TestUser;
let victim: TestUser;

beforeAll(async () => {
  [attacker, victim] = await Promise.all([createUser(), createUser()]);
});

afterAll(async () => {
  await cleanupUsers();
});

async function profileOf(id: string) {
  const { data } = await svc.from('profiles').select('*').eq('id', id).single();
  return data as Record<string, unknown>;
}

describe('profiles', () => {
  it.each([
    ['is_admin', true],
    ['streak', 999],
    ['max_streak', 999],
    ['games_played', 999],
    ['best_score', 999_999],
    ['last_daily_number', 9_999],
    ['referral_code', 'aaaaaaaaaa'],
    ['created_at', '2000-01-01T00:00:00Z'],
  ] as [string, unknown][])('own row: update %s is denied', async (col, value) => {
    const before = await profileOf(attacker.id);
    const { error } = await attacker.client.from('profiles').update({ [col]: value }).eq('id', attacker.id);
    expect(isDenied(error), dump(error)).toBe(true);
    expect(await profileOf(attacker.id)).toEqual(before);
  });

  it('own row: update referred_by / id is denied', async () => {
    const before = await profileOf(attacker.id);
    for (const patch of [{ referred_by: victim.id }, { id: victim.id }, { username: 'sec_ok_name', is_admin: true }]) {
      const { error } = await attacker.client.from('profiles').update(patch).eq('id', attacker.id);
      expect(isDenied(error), dump(patch)).toBe(true);
    }
    expect(await profileOf(attacker.id)).toEqual(before);
  });

  it('cannot change another user\'s username (RLS: 0 rows)', async () => {
    const before = await profileOf(victim.id);
    await attacker.client.from('profiles').update({ username: `pwn_${Date.now() % 1e8}` }).eq('id', victim.id);
    await attacker.client.from('profiles').update({ username: `pwn2_${Date.now() % 1e8}` }).neq('id', attacker.id);
    expect(await profileOf(victim.id)).toEqual(before);
  });

  it('direct username update still enforces the rules (reserved / invalid / taken)', async () => {
    const r1 = await attacker.client.from('profiles').update({ username: 'Admin' }).eq('id', attacker.id);
    expect(r1.error?.code).toBe('ASU03');
    const r2 = await attacker.client.from('profiles').update({ username: 'a b<script>' }).eq('id', attacker.id);
    expect(r2.error).not.toBeNull();
    const r3 = await attacker.client.from('profiles').update({ username: victim.username!.toUpperCase() }).eq('id', attacker.id);
    expect(r3.error).not.toBeNull();
    const r4 = await attacker.client.rpc('set_username', { p_name: victim.username!.toUpperCase() });
    expect(r4.error?.code).toBe('ASU02');
    const r5 = await attacker.client.rpc('set_username', { p_name: 'support' });
    expect(r5.error?.code).toBe('ASU03');
  });

  it('insert / delete profiles and writes through profile_public are denied', async () => {
    const ins = await attacker.client.from('profiles').insert({ id: crypto.randomUUID(), referral_code: 'bbbbbbbbbb' });
    expect(isDenied(ins.error)).toBe(true);
    const del = await attacker.client.from('profiles').delete().eq('id', victim.id);
    expect(isDenied(del.error)).toBe(true);
    const pv = await attacker.client.from('profile_public').update({ username: 'pwned_view' }).eq('id', victim.id);
    expect(pv.error).not.toBeNull();
    expect((await profileOf(victim.id)).username).toBe(victim.username);
  });
});

describe('reading other users / listing users', () => {
  it('profiles returns only the caller\'s own row (no stats, codes, admin flags of others)', async () => {
    const all = await attacker.client.from('profiles').select('*');
    expect((all.data ?? []).map((r) => r.id)).toEqual([attacker.id]);
    const v = await attacker.client.from('profiles').select('*').eq('id', victim.id);
    expect(v.data ?? []).toEqual([]);
    const cnt = await attacker.client.from('profiles').select('id', { count: 'exact', head: true });
    expect(cnt.count).toBe(1);
    const anon = await anonClient().from('profiles').select('*');
    expect(anon.error !== null || (anon.data ?? []).length === 0).toBe(true);
  });

  it('profile_public lists only self (no friends yet), never strangers', async () => {
    const { data } = await attacker.client.from('profile_public').select('id, username');
    expect((data ?? []).map((r) => r.id)).toEqual([attacker.id]);
    const anon = await anonClient().from('profile_public').select('*');
    expect(anon.error !== null || (anon.data ?? []).length === 0).toBe(true);
  });

  it('emails are not readable: no email column, auth schema not exposed, admin API refused', async () => {
    const col = await attacker.client.from('profiles').select('email');
    expect(col.error).not.toBeNull();
    const auth = await attacker.client.schema('auth' as 'public').from('users').select('email');
    expect(auth.error).not.toBeNull();
    const list = await fetch(`${SUPABASE_URL}/auth/v1/admin/users`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${attacker.token}` } });
    expect(list.status).toBeGreaterThanOrEqual(401);
    // other exposed-schema guesses
    for (const s of ['vault', 'cron', 'net', 'storage', 'extensions', 'graphql_public']) {
      const r = await attacker.client.schema(s as 'public').from('secrets').select('*');
      expect(r.data ?? null, s).toBeNull();
    }
  });

  it('invites of other users are not readable', async () => {
    const { data } = await attacker.client.from('invites').select('id, inviter_id, email').neq('inviter_id', attacker.id);
    expect(data ?? []).toEqual([]);
  });

  it('lookup_referrer returns only the username (string) or null', async () => {
    for (const c of [anonClient(), attacker.client]) {
      const ok = await c.rpc('lookup_referrer', { p_code: victim.referralCode });
      expect(ok.data).toBe(victim.username);
      const up = await c.rpc('lookup_referrer', { p_code: ` ${victim.referralCode.toUpperCase()} ` });
      expect(up.data).toBe(victim.username);
      for (const junk of ['%', '%%%%%%%%%%', '.*', "' or '1'='1", 'aaaaaaaaaa', victim.id, victim.username ?? 'x']) {
        const r = await c.rpc('lookup_referrer', { p_code: junk });
        expect(r.data, junk).toBeNull();
      }
    }
  });
});

describe('entitlements', () => {
  it('cannot insert / update / delete user_entitlements, nor call grant_entitlement', async () => {
    const ins = await attacker.client.from('user_entitlements').insert({ user_id: attacker.id, entitlement: 'archive', source: 'promo' });
    expect(isDenied(ins.error)).toBe(true);
    const upd = await attacker.client.from('user_entitlements').update({ expires_at: null }).eq('user_id', attacker.id);
    expect(isDenied(upd.error)).toBe(true);
    const g = await attacker.client.rpc('grant_entitlement', { p_user: attacker.id, p_entitlement: 'archive', p_source: 'promo', p_expires_at: null, p_external_ref: 'x' });
    expect(isDenied(g.error)).toBe(true);
    const mine = await attacker.client.rpc('my_entitlements');
    expect(mine.data).toEqual([]);
    const { data } = await svc.from('user_entitlements').select('id').eq('user_id', attacker.id);
    expect(data ?? []).toEqual([]);
  });

  it('other users\' entitlement rows are invisible', async () => {
    await svc.from('user_entitlements').insert({ user_id: victim.id, entitlement: 'archive', source: 'admin', external_ref: `sec-${victim.id}` });
    const { data } = await attacker.client.from('user_entitlements').select('*');
    expect(data ?? []).toEqual([]);
  });
});

describe('friend graph writes', () => {
  it('cannot befriend someone without acceptance (direct inserts)', async () => {
    const [a, b] = attacker.id < victim.id ? [attacker.id, victim.id] : [victim.id, attacker.id];
    const f = await attacker.client.from('friendships').insert({ user_a: a, user_b: b });
    expect(isDenied(f.error)).toBe(true);
    const fr = await attacker.client.from('friend_requests').insert({ from_id: attacker.id, to_id: victim.id, status: 'accepted' });
    expect(isDenied(fr.error)).toBe(true);
    const forged = await attacker.client.from('friend_requests').insert({ from_id: victim.id, to_id: attacker.id });
    expect(isDenied(forged.error)).toBe(true);
    const { data } = await svc.from('friendships').select('*').or(`user_a.eq.${attacker.id},user_b.eq.${attacker.id}`);
    expect(data ?? []).toEqual([]);
  });

  it('a pending request cannot be accepted by its sender or a third party', async () => {
    const third = await createUser();
    const s = await attacker.client.rpc('send_friend_request', { p_username: victim.username });
    expect(s.data).toEqual({ status: 'sent' });
    const { data: reqs } = await svc.from('friend_requests').select('id').eq('from_id', attacker.id).eq('to_id', victim.id);
    const id = reqs![0]!.id as string;
    const own = await attacker.client.rpc('respond_friend_request', { p_id: id, p_accept: true });
    expect(own.error?.code).toBe('ASF05');
    const other = await third.client.rpc('respond_friend_request', { p_id: id, p_accept: true });
    expect(other.error?.code).toBe('ASF05');
    const upd = await attacker.client.from('friend_requests').update({ status: 'accepted' }).eq('id', id);
    expect(isDenied(upd.error)).toBe(true);
    const updRecipient = await victim.client.from('friend_requests').update({ status: 'accepted' }).eq('id', id);
    expect(isDenied(updRecipient.error)).toBe(true);
    // third party cannot cancel it either
    const cancel = await third.client.rpc('cancel_friend_request', { p_id: id });
    expect(cancel.data).toBe(false);
    const { data: still } = await svc.from('friend_requests').select('status').eq('id', id).single();
    expect(still?.status).toBe('pending');
    const { data: fs } = await svc.from('friendships').select('*').or(`user_a.eq.${attacker.id},user_b.eq.${attacker.id}`);
    expect(fs ?? []).toEqual([]);
    // cleanup: withdraw
    await attacker.client.rpc('cancel_friend_request', { p_id: id });
  });

  it('remove_friend cannot remove a friendship between two other users', async () => {
    const [x, y] = await Promise.all([createUser(), createUser()]);
    const [a, b] = x.id < y.id ? [x.id, y.id] : [y.id, x.id];
    await svc.from('friendships').insert({ user_a: a, user_b: b });
    for (const target of [x.id, y.id]) {
      const r = await attacker.client.rpc('remove_friend', { p_user: target });
      expect(r.data).toBe(false);
    }
    const { data } = await svc.from('friendships').select('*').eq('user_a', a).eq('user_b', b);
    expect((data ?? []).length).toBe(1);
  });
});

describe('claim_referral abuse', () => {
  it('own code -> ASR04, nothing changes', async () => {
    const u = await createUser();
    const r = await u.client.rpc('claim_referral', { p_code: u.referralCode });
    expect(r.error?.code).toBe('ASR04');
    expect((await profileOf(u.id)).referred_by).toBeNull();
  });

  it('invalid / wildcard codes -> ASR01', async () => {
    const u = await createUser();
    for (const code of ['', '%', '__________', 'zzzzzzzzzz', "x' or 1=1"]) {
      const r = await u.client.rpc('claim_referral', { p_code: code });
      expect(r.error?.code, code).toBe('ASR01');
    }
    expect((await profileOf(u.id)).referred_by).toBeNull();
  });

  it('twice -> ASR02 (second referrer not applied)', async () => {
    const [u, ref1, ref2] = await Promise.all([createUser(), createUser(), createUser()]);
    const first = await u.client.rpc('claim_referral', { p_code: ref1.referralCode });
    expect(first.error).toBeNull();
    const second = await u.client.rpc('claim_referral', { p_code: ref2.referralCode });
    expect(second.error?.code).toBe('ASR02');
    expect((await profileOf(u.id)).referred_by).toBe(ref1.id);
    const { data } = await svc.from('friendships').select('*').or(`user_a.eq.${ref2.id},user_b.eq.${ref2.id}`);
    expect(data ?? []).toEqual([]);
  });

  it('account older than 24h -> ASR03, no friendship created', async () => {
    const carol = await seedUser('carol'); // seed account, created > 24h ago, never referred
    const ref = await createUser();
    const r = await carol.client.rpc('claim_referral', { p_code: ref.referralCode });
    expect(['ASR03', 'ASR02']).toContain(r.error?.code);
    const { data } = await svc.from('friendships').select('*').or(`user_a.eq.${ref.id},user_b.eq.${ref.id}`);
    expect(data ?? []).toEqual([]);
  });

  it('anon cannot claim', async () => {
    const r = await anonClient().rpc('claim_referral', { p_code: victim.referralCode });
    expect(r.error).not.toBeNull();
  });
});

describe('internal SECURITY DEFINER functions: only the documented allowlist is callable', () => {
  const ANON_ALLOW = new Set([
    'live_window_start', 'live_window_end', 'puzzle_is_live', 'is_admin', 'can_read_puzzle_date', 'can_read_puzzle',
    'can_read_category', 'get_today_puzzles', 'get_puzzle_by_number', 'get_answer_list', 'log_rejection',
    'record_guest_play', 'lookup_referrer',
  ]);
  const USER_ALLOW = new Set([
    ...ANON_ALLOW, 'can_view_friend_result', 'set_username', 'claim_referral', 'my_referral_count', 'my_entitlements',
    'send_friend_request', 'respond_friend_request', 'cancel_friend_request', 'remove_friend', 'list_friends',
    'list_friend_requests', 'friends_today', 'friend_history', 'admin_upcoming', 'admin_set_puzzle', 'admin_veto',
    'admin_pin', 'admin_unpin', 'admin_rejections', 'admin_resolve_rejection', 'admin_puzzle_stats',
  ]);
  let fns: { name: string; params: string[] }[] = [];

  beforeAll(async () => {
    // The service role's OpenAPI document lists every function in `public` it may execute
    // (= every non-trigger function, since 0010 grants service_role EXECUTE on all of them).
    const key = (svc as unknown as { supabaseKey: string }).supabaseKey;
    const res = await fetch(`${SUPABASE_URL}/rest/v1/`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: 'application/openapi+json' },
    });
    const doc = (await res.json()) as { paths: Record<string, { post?: { parameters?: { in: string; schema?: { properties?: Record<string, unknown> } }[] } }> };
    fns = Object.entries(doc.paths)
      .filter(([p]) => p.startsWith('/rpc/'))
      .map(([p, v]) => ({
        name: p.slice(5),
        params: Object.keys(v.post?.parameters?.find((x) => x.in === 'body')?.schema?.properties ?? {}),
      }));
  });

  it('the inventory is non-trivial (sanity)', () => {
    expect(fns.length).toBeGreaterThan(40);
    for (const n of ['prepare_invite', 'grant_entitlement', 'scheduler_apply', '_apply_referral']) {
      expect(fns.map((f) => f.name)).toContain(n);
    }
  });

  it('every non-allowlisted function is refused for anon', async () => {
    const executed: string[] = [];
    for (const f of fns.filter((x) => !ANON_ALLOW.has(x.name))) {
      const args = Object.fromEntries(f.params.map((p) => [p, null]));
      const { error } = await anonClient().rpc(f.name, args);
      if (!isDenied(error)) executed.push(`${f.name}: ${dump(error)}`);
    }
    expect(executed).toEqual([]);
  });

  it('every non-allowlisted function is refused for a signed-in user', async () => {
    const executed: string[] = [];
    for (const f of fns.filter((x) => !USER_ALLOW.has(x.name))) {
      const args = Object.fromEntries(f.params.map((p) => [p, null]));
      const { error } = await attacker.client.rpc(f.name, args);
      if (!isDenied(error)) executed.push(`${f.name}: ${dump(error)}`);
    }
    expect(executed).toEqual([]);
  });

  it('the dangerous ones are refused even with plausible arguments', async () => {
    const calls: [string, Record<string, unknown>][] = [
      ['_apply_referral', { p_user: attacker.id, p_code: victim.referralCode, p_email: null }],
      ['_send_friend_request', { p_from: victim.id, p_to: attacker.id }],
      ['_invite_friend_request', { p_from: victim.id, p_to: attacker.id }],
      ['prepare_invite', { p_inviter: victim.id, p_email: 'x@ascend.test' }],
      ['claim_guest_streak', { p_user: attacker.id, p_puzzle_id: crypto.randomUUID(), p_streak: 99, p_max_streak: 99 }],
      ['grant_entitlement', { p_user: attacker.id, p_entitlement: 'archive', p_source: 'promo', p_expires_at: null, p_external_ref: 'sec' }],
      ['revoke_entitlement', { p_source: 'admin', p_external_ref: `sec-${victim.id}` }],
      ['scheduler_apply', { p_upserts: [], p_warnings: [] }],
      ['invoke_schedule_puzzles', {}],
      ['_new_referral_code', {}],
      ['_schedule_lock', {}],
    ];
    for (const [fn, args] of calls) {
      for (const c of [anonClient(), attacker.client]) {
        const { error } = await c.rpc(fn, args);
        expect(isDenied(error), `${fn}: ${dump(error)}`).toBe(true);
      }
    }
    expect((await profileOf(attacker.id)).referred_by).toBeNull();
  });
});

describe('delete-account', () => {
  it('cannot delete someone else (body ids are ignored; only the caller is deleted)', async () => {
    const [a, v] = await Promise.all([createUser(), createUser()]);
    const r = await callFn('delete-account', { token: a.token, body: { confirm: true, userId: v.id, user_id: v.id, id: v.id, sub: v.id } });
    expect(r.status).toBe(200);
    const { data: still } = await svc.auth.admin.getUserById(v.id);
    expect(still.user?.id).toBe(v.id);
    const { data: gone } = await svc.from('profiles').select('id').eq('id', a.id);
    expect(gone ?? []).toEqual([]);
    // the deleted user's token is now useless
    for (const fn of ['delete-account', 'submit-result', 'send-invite']) {
      const again = await callFn(fn, { token: a.token, body: { confirm: true, email: 'x@ascend.test' } });
      expect(again.status, fn).toBe(401);
    }
  });

  it('no token / anon key -> 401; missing confirmation -> 400 and nothing deleted', async () => {
    const v = await createUser();
    expect((await callFn('delete-account', { body: { confirm: true } })).status).toBe(401);
    expect((await callFn('delete-account', { token: ANON_KEY, body: { confirm: true } })).status).toBe(401);
    for (const body of [{}, { confirm: 'true' }, { confirm: 1 }, null, [true]]) {
      const r = await callFn('delete-account', { token: v.token, body });
      expect(r.status, dump(body)).toBe(400);
    }
    const r = await callFn('delete-account', { token: v.token, method: 'GET' });
    expect(r.status).toBe(405);
    const { data } = await svc.auth.admin.getUserById(v.id);
    expect(data.user?.id).toBe(v.id);
  });
});
