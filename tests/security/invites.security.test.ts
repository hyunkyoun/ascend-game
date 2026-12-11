/**
 * Attack areas 4 + 5: send-invite.
 *   4. More than 10 accepted invites per 24h (sequential and concurrent bursts); the same address
 *      (incl. +tag / gmail dot variants) is never emailed twice within 7 days; guests can't invite.
 *   5. Learning whether an email address has an account through the invite flow: status, body,
 *      headers, timing, and every side effect the inviter can observe.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ANON_KEY,
  type FnResponse,
  type TestUser,
  callFn,
  cleanupUsers,
  createUser,
  dump,
  median,
  rand,
  svc,
} from './helpers.ts';

afterAll(async () => {
  await cleanupUsers();
});

const invite = (u: TestUser | null, email: unknown, token?: string) =>
  callFn('send-invite', { token: token ?? u?.token, body: { email } });

async function inviteRows(inviterId: string) {
  const { data, error } = await svc.from('invites').select('id, email, email_key, emailed, status').eq('inviter_id', inviterId);
  if (error) throw new Error(error.message);
  return data as { id: string; email: string | null; email_key: string | null; emailed: boolean; status: string }[];
}

describe('who may invite', () => {
  it('no token / anon key / garbage token -> 401, nothing recorded', async () => {
    const before = await svc.from('invites').select('id', { count: 'exact', head: true });
    for (const tok of [undefined, ANON_KEY, 'not-a-jwt']) {
      const r = await callFn('send-invite', { token: tok ?? null, body: { email: `sec-${rand()}@ascend.test` } });
      expect(r.status, String(tok).slice(0, 10)).toBe(401);
    }
    const after = await svc.from('invites').select('id', { count: 'exact', head: true });
    expect(after.count).toBe(before.count);
  });

  it('a user without a username is refused (username_required), nothing recorded', async () => {
    const u = await createUser({ username: null });
    const r = await invite(u, `sec-${rand()}@ascend.test`);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('username_required');
    expect(await inviteRows(u.id)).toEqual([]);
  });

  it('invalid / oversized / non-string emails are refused', async () => {
    const u = await createUser();
    for (const e of ['nope', '', null, 42, ['a@b.co'], `${'a'.repeat(250)}@ascend.test`, 'a@b', 'x@y.z\r\nBcc: v@ascend.test', '<a@b.co>']) {
      const r = await invite(u, e);
      expect(r.status, dump(e).slice(0, 40)).toBe(400);
    }
    expect(await inviteRows(u.id)).toEqual([]);
  });
});

describe('rate limit: 10 accepted invites per 24h', () => {
  it('sequential: the 11th and 12th are rate limited', async () => {
    const u = await createUser();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await invite(u, `sec-rl-${rand()}@ascend.test`)).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(200));
    expect(statuses.slice(10)).toEqual([429, 429]);
    expect((await inviteRows(u.id)).length).toBe(10);
  }, 60_000);

  it('concurrent burst of 15: at most 10 accepted / recorded', async () => {
    const u = await createUser();
    const res = await Promise.all(Array.from({ length: 15 }, () => invite(u, `sec-burst-${rand()}@ascend.test`)));
    const ok = res.filter((r) => r.status === 200).length;
    const limited = res.filter((r) => r.status === 429).length;
    expect(ok).toBeLessThanOrEqual(10);
    expect(ok + limited).toBe(15);
    expect((await inviteRows(u.id)).length).toBeLessThanOrEqual(10);
  }, 60_000);

  it('concurrent burst of 15 to the SAME address: at most 10 recorded, emailed once', async () => {
    const u = await createUser();
    const addr = `sec-same-${rand()}@ascend.test`;
    const res = await Promise.all(Array.from({ length: 15 }, () => invite(u, addr)));
    expect(res.filter((r) => r.status === 200).length).toBeLessThanOrEqual(10);
    const rows = await inviteRows(u.id);
    expect(rows.length).toBeLessThanOrEqual(10);
    expect(rows.filter((r) => r.emailed).length).toBe(1);
  }, 60_000);
});

describe('7-day dedupe: an address is emailed at most once', () => {
  it('+tag, case, and gmail dot / googlemail variants from two inviters (concurrently) -> one email', async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const local = `secdedupe${rand(8)}`;
    const half = Math.floor(local.length / 2);
    const dotted = `${local.slice(0, half)}.${local.slice(half)}`;
    const variants = [
      `${local}@gmail.com`,
      `${dotted}@gmail.com`,
      `${local}+promo@gmail.com`,
      `${dotted.toUpperCase()}+x@GoogleMail.com`,
      ` ${local}@GMAIL.COM `,
      `${local}+a+b@gmail.com`,
    ];
    const res = await Promise.all(variants.map((v, i) => invite(i % 2 ? b : a, v)));
    expect(res.map((r) => r.status)).toEqual(Array(variants.length).fill(200));
    const { data } = await svc.from('invites').select('emailed, email_key, inviter_id').in('inviter_id', [a.id, b.id]);
    const rows = data ?? [];
    expect(rows.length).toBe(variants.length);
    expect(new Set(rows.map((r) => r.email_key))).toEqual(new Set([`${local}@gmail.com`]));
    expect(rows.filter((r) => r.emailed).length).toBe(1);
  }, 60_000);

  it('+tag on a non-gmail domain also dedupes', async () => {
    const [a, b] = await Promise.all([createUser(), createUser()]);
    const base = `sec-tag-${rand()}`;
    await invite(a, `${base}@ascend.test`);
    await invite(b, `${base}+again@ascend.test`);
    await invite(a, `${base.toUpperCase()}+x@ASCEND.TEST`);
    const { data } = await svc.from('invites').select('emailed').in('inviter_id', [a.id, b.id]);
    expect((data ?? []).filter((r) => r.emailed).length).toBe(1);
  }, 30_000);
});

describe('account enumeration through send-invite', () => {
  const VOLATILE = new Set(['date', 'x-request-id', 'sb-request-id', 'x-kong-request-id', 'x-kong-upstream-latency', 'x-kong-proxy-latency', 'via', 'x-served-by', 'x-deno-execution-id', 'sb-gateway-version', 'x-sb-edge-region']);
  let existing: TestUser[] = [];
  const timings = { existing: [] as number[], missing: [] as number[] };
  const responses: { kind: 'existing' | 'missing'; r: FnResponse }[] = [];
  let inviters: TestUser[] = [];
  const missingEmails: string[] = [];

  beforeAll(async () => {
    inviters = await Promise.all([createUser(), createUser()]);
    existing = await Promise.all(Array.from({ length: 10 }, () => createUser()));
    for (let i = 0; i < 10; i++) missingEmails.push(`sec-nobody-${rand(10)}@ascend.test`);
    // warm-up (first call after a cold start is slower; not counted, uses a third inviter)
    const warm = await createUser();
    await invite(warm, `sec-warm-${rand()}@ascend.test`);
    // interleave existing / missing, 5 + 5 per inviter
    for (let i = 0; i < 10; i++) {
      const inviter = inviters[i % 2]!;
      const order: ('existing' | 'missing')[] = i % 2 ? ['missing', 'existing'] : ['existing', 'missing'];
      for (const kind of order) {
        const email = kind === 'existing' ? existing[i]!.email : missingEmails[i]!;
        const r = await invite(inviter, email);
        responses.push({ kind, r });
        timings[kind].push(r.ms);
      }
    }
    const me = median(timings.existing);
    const mm = median(timings.missing);
    console.log(
      `[enumeration timing] existing: median ${me.toFixed(1)}ms min ${Math.min(...timings.existing).toFixed(1)} max ${Math.max(...timings.existing).toFixed(1)}; ` +
        `missing: median ${mm.toFixed(1)}ms min ${Math.min(...timings.missing).toFixed(1)} max ${Math.max(...timings.missing).toFixed(1)}; ` +
        `|diff| ${Math.abs(me - mm).toFixed(1)}ms`,
    );
  }, 120_000);

  it('status and body are identical for existing and non-existing addresses', () => {
    const bodies = new Set(responses.map((x) => `${x.r.status} ${x.r.text}`));
    expect(bodies.size).toBe(1);
    expect(responses[0]!.r.status).toBe(200);
  });

  it('headers are identical (ignoring per-request ids and dates)', () => {
    const sig = (r: FnResponse) =>
      dump(Object.entries(r.headers).filter(([k]) => !VOLATILE.has(k)).sort(([a], [b]) => a.localeCompare(b)));
    const sigs = new Set(responses.map((x) => sig(x.r)));
    expect(sigs.size, [...sigs].join('\n')).toBe(1);
  });

  it('timing: medians within 100ms, every response padded to >= 1.2s', () => {
    const diff = Math.abs(median(timings.existing) - median(timings.missing));
    expect(diff).toBeLessThan(100);
    expect(Math.min(...timings.existing, ...timings.missing)).toBeGreaterThanOrEqual(1190);
  });

  it('invites rows visible to the inviter look the same; hidden columns are refused', async () => {
    for (const inviter of inviters) {
      const { data, error } = await inviter.client
        .from('invites')
        .select('id, inviter_id, email, code, status, created_at, joined_user_id');
      expect(error).toBeNull();
      const rows = data ?? [];
      expect(rows.length).toBe(10);
      expect(new Set(rows.map((r) => `${r.status}|${r.joined_user_id}|${r.code}`)).size).toBe(1);
      for (const col of ['*', 'emailed', 'email_key', 'id, emailed']) {
        const r = await inviter.client.from('invites').select(col);
        expect(r.error?.code, col).toBe('42501');
      }
      // filtering on a hidden column is an oracle too
      const f = await inviter.client.from('invites').select('id').eq('emailed', true);
      expect(f.error, 'filter on emailed').not.toBeNull();
      const o = await inviter.client.from('invites').select('id').order('emailed');
      expect(o.error, 'order by emailed').not.toBeNull();
    }
  });

  it('no friend request / friendship / profile becomes visible to the inviter', async () => {
    const existingIds = new Set(existing.map((u) => u.id));
    for (const inviter of inviters) {
      const c = inviter.client;
      const fr = await c.from('friend_requests').select('id, from_id, to_id, status, origin');
      expect(fr.data ?? []).toEqual([]);
      const lr = await c.rpc('list_friend_requests');
      expect(lr.data ?? []).toEqual([]);
      const lf = await c.rpc('list_friends');
      expect(lf.data ?? []).toEqual([]);
      const fs = await c.from('friendships').select('*');
      expect(fs.data ?? []).toEqual([]);
      const pp = await c.from('profile_public').select('id');
      expect((pp.data ?? []).filter((r) => existingIds.has(r.id))).toEqual([]);
      const ft = await c.rpc('friends_today', { p_puzzle_id: (await svc.rpc('get_today_puzzles')).data[0].id });
      expect(ft.data ?? []).toEqual([]);
    }
  });

  it('positive control: the existing account did get an (invite-origin) incoming request', async () => {
    const { data } = await existing[0]!.client.rpc('list_friend_requests');
    expect((data as { direction: string; origin: string }[]).map((r) => `${r.direction}/${r.origin}`)).toEqual(['incoming/invite']);
  });

  it('a later direct friend request does not reveal the hidden invite request (created_at / status)', async () => {
    // Attacker knows a username and wants to learn whether `email` belongs to it.
    const attacker = await createUser();
    const [target, control] = await Promise.all([createUser(), createUser()]);
    const inv = await invite(attacker, target.email); // hidden invite-origin request to target
    expect(inv.status).toBe(200);
    await invite(attacker, `sec-decoy-${rand()}@ascend.test`); // control address has no account
    await new Promise((r) => setTimeout(r, 3_000));
    const s1 = await attacker.client.rpc('send_friend_request', { p_username: target.username });
    const s2 = await attacker.client.rpc('send_friend_request', { p_username: control.username });
    expect(s1.data).toEqual(s2.data);
    const { data } = await attacker.client.from('friend_requests').select('to_id, created_at, origin, status');
    const rows = (data ?? []) as { to_id: string; created_at: string }[];
    const t = rows.find((r) => r.to_id === target.id)!;
    const c = rows.find((r) => r.to_id === control.id)!;
    expect(t && c).toBeTruthy();
    const gapMs = Math.abs(Date.parse(t.created_at) - Date.parse(c.created_at));
    // Both requests were sent back to back, so their visible created_at must be close. If the
    // target's row still carries the invite's timestamp (~3s+ earlier) the invite is observable.
    expect(gapMs, `target request created_at ${t.created_at} vs control ${c.created_at}`).toBeLessThan(1_500);
    const lr = await attacker.client.rpc('list_friend_requests');
    const lt = (lr.data as { user_id: string; created_at: string }[]).find((r) => r.user_id === target.id)!;
    const lc = (lr.data as { user_id: string; created_at: string }[]).find((r) => r.user_id === control.id)!;
    expect(Math.abs(Date.parse(lt.created_at) - Date.parse(lc.created_at))).toBeLessThan(1_500);
  }, 60_000);

  it('a declined hidden invite request is not revealed by a later direct request (row visibility)', async () => {
    const attacker = await createUser();
    const [target, control] = await Promise.all([createUser(), createUser()]);
    expect((await invite(attacker, target.email)).status).toBe(200);
    // The target declines the "X invited you" request (normal UI action).
    const incoming = await target.client.rpc('list_friend_requests');
    const req = (incoming.data as { id: string; origin: string }[]).find((r) => r.origin === 'invite')!;
    expect(req).toBeTruthy();
    await target.client.rpc('respond_friend_request', { p_id: req.id, p_accept: false });
    // Attacker now sends direct requests by username to the target and to a control user.
    const s1 = await attacker.client.rpc('send_friend_request', { p_username: target.username });
    const s2 = await attacker.client.rpc('send_friend_request', { p_username: control.username });
    expect(s1.data).toEqual(s2.data);
    const { data } = await attacker.client.from('friend_requests').select('to_id, status');
    const visible = new Set((data ?? []).map((r) => r.to_id));
    const lr = await attacker.client.rpc('list_friend_requests');
    const listed = new Set((lr.data as { user_id: string }[]).map((r) => r.user_id));
    // Both must look the same to the attacker (control: a pending outgoing request).
    expect({ table: visible.has(target.id), list: listed.has(target.id) }).toEqual({
      table: visible.has(control.id),
      list: listed.has(control.id),
    });
  }, 30_000);

  it('unconfirmed accounts are treated like unknown addresses (emailed)', async () => {
    const inviter = await createUser();
    const unconfirmed = await createUser({ confirmed: false });
    const r = await invite(inviter, unconfirmed.email);
    expect(r.status).toBe(200);
    const rows = await inviteRows(inviter.id);
    expect(rows.map((x) => x.emailed)).toEqual([true]);
    const { data } = await svc.from('friend_requests').select('id').eq('to_id', unconfirmed.id);
    expect(data ?? []).toEqual([]);
  });
});
