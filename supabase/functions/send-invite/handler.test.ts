import { describe, expect, it } from 'vitest';
import {
  INVITE_RESPONSE,
  type InviteDeps,
  type InviteEmail,
  type PrepareResult,
  UsernameRequiredError,
  buildInviteEmail,
  handleSendInvite,
  normalizeEmail,
} from './handler.ts';

const USER = { id: 'u-1', email: 'alice@ascend.test', isAnonymous: false };

function makeDeps(prepare: PrepareResult | Error, over: Partial<InviteDeps> = {}) {
  let clock = 1_000_000;
  const sent: InviteEmail[] = [];
  const sleeps: number[] = [];
  const deferred: Promise<unknown>[] = [];
  const prepared: [string, string][] = [];
  const deps: InviteDeps = {
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    getUser: async (t) => (t === 'good' ? USER : t === 'anon' ? { ...USER, isAnonymous: true } : null),
    prepareInvite: async (id, email) => {
      prepared.push([id, email]);
      clock += 40; // simulated DB time
      if (prepare instanceof Error) throw prepare;
      return prepare;
    },
    sendEmail: async (m) => {
      sent.push(m);
    },
    defer: (p) => {
      deferred.push(p);
    },
    publicUrl: 'http://localhost:5173/',
    minDurationMs: 1200,
    log: () => {},
    ...over,
  };
  return { deps, sent, sleeps, deferred, prepared, advance: (ms: number) => (clock += ms) };
}

const post = (body: unknown, token: string | null = 'good') => ({ method: 'POST', token, body });
const EMAIL_ACTION: PrepareResult = { action: 'email', username: 'alice', code: 'alice22222' };

describe('send-invite', () => {
  it('requires POST and a signed-in, non-anonymous user', async () => {
    const { deps } = makeDeps(EMAIL_ACTION);
    expect((await handleSendInvite({ method: 'GET', token: 'good', body: {} }, deps)).status).toBe(405);
    expect((await handleSendInvite(post({ email: 'x@y.z' }, null), deps)).status).toBe(401);
    expect((await handleSendInvite(post({ email: 'x@y.z' }, 'expired'), deps)).status).toBe(401);
    expect((await handleSendInvite(post({ email: 'x@y.z' }, 'anon'), deps)).status).toBe(403);
  });

  it.each([undefined, '', 'not-an-email', 'a@b', `${'x'.repeat(250)}@example.com`, 'a b@c.d', 42])('400 for email %s', async (email) => {
    const { deps, prepared } = makeDeps(EMAIL_ACTION);
    const res = await handleSendInvite(post({ email }), deps);
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_email' } });
    expect(prepared).toHaveLength(0);
  });

  it('normalizes the address before preparing', async () => {
    const { deps, prepared } = makeDeps(EMAIL_ACTION);
    await handleSendInvite(post({ email: '  Friend@Example.COM ' }), deps);
    expect(prepared).toEqual([['u-1', 'friend@example.com']]);
    expect(normalizeEmail('A@B.co')).toBe('a@b.co');
  });

  it('sends the email (in the background) with the referral link', async () => {
    const { deps, sent, deferred } = makeDeps(EMAIL_ACTION);
    const res = await handleSendInvite(post({ email: 'friend@example.com' }), deps);
    expect(res).toEqual({ status: 200, body: INVITE_RESPONSE });
    await Promise.all(deferred);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'friend@example.com', subject: 'alice invited you to play Ascend' });
    expect(sent[0]!.text).toContain('http://localhost:5173/i/alice22222');
    expect(sent[0]!.html).toContain('href="http://localhost:5173/i/alice22222"');
  });

  it.each(['skip', 'friend_request'] as const)('%s: sends no email but responds identically', async (action) => {
    const { deps, sent, deferred } = makeDeps({ action, username: 'alice', code: 'alice22222' });
    const res = await handleSendInvite(post({ email: 'friend@example.com' }), deps);
    expect(res).toEqual({ status: 200, body: INVITE_RESPONSE });
    expect(deferred).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it('pads every accepted response to the minimum duration', async () => {
    for (const action of ['email', 'skip', 'friend_request'] as const) {
      const { deps, sleeps } = makeDeps({ action, username: 'alice', code: 'alice22222' });
      await handleSendInvite(post({ email: 'friend@example.com' }), deps);
      expect(sleeps).toEqual([1200 - 40]);
    }
  });

  it('does not sleep when already slower than the minimum', async () => {
    const h = makeDeps(EMAIL_ACTION);
    h.deps.prepareInvite = async () => {
      h.advance(5000);
      return EMAIL_ACTION;
    };
    await handleSendInvite(post({ email: 'friend@example.com' }), h.deps);
    expect(h.sleeps).toEqual([]);
  });

  it('429 with a friendly message when over the daily limit', async () => {
    const { deps, sent, sleeps } = makeDeps({ action: 'rate_limited' });
    const res = await handleSendInvite(post({ email: 'friend@example.com' }), deps);
    expect(res.status).toBe(429);
    expect(res.body).toMatchObject({ error: 'rate_limited' });
    expect((res.body as { message: string }).message).toMatch(/tomorrow/);
    expect(sent).toHaveLength(0);
    expect(sleeps).toHaveLength(1);
  });

  it('400 username_required when the inviter has no username', async () => {
    const { deps } = makeDeps(new UsernameRequiredError());
    expect((await handleSendInvite(post({ email: 'friend@example.com' }), deps)).body).toMatchObject({ error: 'username_required' });
  });

  it('an email provider failure does not change the response', async () => {
    const logs: string[] = [];
    const { deps, deferred } = makeDeps(EMAIL_ACTION, {
      sendEmail: async () => {
        throw new Error('Resend 500');
      },
      log: (m) => logs.push(m),
    });
    const res = await handleSendInvite(post({ email: 'friend@example.com' }), deps);
    expect(res).toEqual({ status: 200, body: INVITE_RESPONSE });
    await Promise.all(deferred);
    expect(logs).toHaveLength(1);
  });

  it('other prepare failures propagate (the wrapper answers 500)', async () => {
    const { deps } = makeDeps(new Error('db down'));
    await expect(handleSendInvite(post({ email: 'friend@example.com' }), deps)).rejects.toThrow('db down');
  });
});

describe('buildInviteEmail', () => {
  it('escapes HTML in the inviter name and link', () => {
    const m = buildInviteEmail('a@b.co', '<b>x</b>', 'http://x/i/"y"');
    expect(m.html).not.toContain('<b>x</b>');
    expect(m.html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(m.html).toContain('&quot;y&quot;');
    expect(m.text).toContain('http://x/i/"y"');
  });
});
