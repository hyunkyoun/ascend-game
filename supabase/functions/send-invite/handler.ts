/**
 * send-invite core (pure: I/O, clock and sleep are injected). See docs/API.md.
 *
 * Privacy: the response must not reveal whether the address has an account or was invited
 * recently. Every accepted request gets the same body, and the response is padded to at least
 * `minDurationMs`; the email itself is sent in the background (`defer`) so its latency never
 * shows in the response time.
 */
import { type AuthUser, type HandlerResponse, fail, isRecord, ok } from '../_shared/core.ts';

export type PrepareResult =
  | { action: 'rate_limited' }
  | { action: 'skip' | 'friend_request' | 'email'; username: string; code: string };

export interface InviteEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export class UsernameRequiredError extends Error {
  constructor() {
    super('username_required');
  }
}

export interface InviteDeps {
  now(): number;
  sleep(ms: number): Promise<void>;
  getUser(token: string): Promise<AuthUser | null>;
  /** prepare_invite SQL function. Throws UsernameRequiredError if the inviter has no username. */
  prepareInvite(inviterId: string, email: string): Promise<PrepareResult>;
  sendEmail(email: InviteEmail): Promise<void>;
  /** Runs work after the response (EdgeRuntime.waitUntil); tests can just await it. */
  defer(work: Promise<unknown>): void;
  publicUrl: string;
  minDurationMs: number;
  log(message: string, extra?: unknown): void;
}

export interface InviteRequest {
  method: string;
  token: string | null;
  body: unknown;
}

export const INVITE_RESPONSE = { ok: true, message: 'Invite sent' } as const;
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

export function normalizeEmail(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const email = v.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

export async function handleSendInvite(req: InviteRequest, deps: InviteDeps): Promise<HandlerResponse> {
  const started = deps.now();
  if (req.method !== 'POST') return fail(405, 'method_not_allowed', 'Use POST.');
  if (!req.token) return fail(401, 'unauthorized', 'Sign in to invite friends.');
  const user = await deps.getUser(req.token);
  if (!user) return fail(401, 'unauthorized', 'Your session has expired. Please sign in again.');
  if (user.isAnonymous) return fail(403, 'account_required', 'Create an account to invite friends.');

  const email = normalizeEmail(isRecord(req.body) ? req.body.email : undefined);
  if (!email) return fail(400, 'invalid_email', 'Please enter a valid email address.');

  let result: PrepareResult;
  try {
    result = await deps.prepareInvite(user.id, email);
  } catch (e) {
    if (e instanceof UsernameRequiredError) return fail(400, 'username_required', 'Choose a username before inviting friends.');
    throw e;
  }

  let response: HandlerResponse;
  if (result.action === 'rate_limited') {
    response = fail(429, 'rate_limited', "You've sent 10 invites today. You can send more tomorrow.");
  } else {
    if (result.action === 'email') {
      const message = buildInviteEmail(email, result.username, `${deps.publicUrl.replace(/\/+$/, '')}/i/${result.code}`);
      deps.defer(
        deps.sendEmail(message).catch((err: unknown) => deps.log('send-invite: email failed', String(err))),
      );
    }
    response = ok(INVITE_RESPONSE);
  }

  const elapsed = deps.now() - started;
  if (elapsed < deps.minDurationMs) await deps.sleep(deps.minDurationMs - elapsed);
  return response;
}

// ------------------------------------------------------------------ email

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function buildInviteEmail(to: string, inviter: string, link: string): InviteEmail {
  const name = escapeHtml(inviter);
  const href = escapeHtml(link);
  const subject = `${inviter} invited you to play Ascend`;
  const text = [
    `${inviter} invited you to play Ascend, a daily word game.`,
    '',
    'Every day there is a new category and a rule. Chain as many answers as you can before the',
    'timer runs out and see how high you can climb.',
    '',
    `Play today's puzzle: ${link}`,
    '',
    "You received this email because a player entered your address. If you weren't expecting it,",
    'you can ignore it.',
  ].join('\n');
  const html = `<!doctype html>
<html lang="en">
<body style="margin:0;padding:24px;background:#f4f6fb;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1d2433;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
    <tr><td align="center">
      <table role="presentation" width="100%" style="max-width:480px;background:#ffffff;border-radius:12px;padding:32px;" cellspacing="0" cellpadding="0">
        <tr><td>
          <h1 style="margin:0 0 16px;font-size:22px;">${name} invited you to play Ascend</h1>
          <p style="margin:0 0 16px;font-size:16px;line-height:1.5;">Ascend is a daily word game. Every day there is a new category and a rule: chain as many answers as you can before the timer runs out and see how high you can climb.</p>
          <p style="margin:24px 0;">
            <a href="${href}" style="display:inline-block;background:#3b5bdb;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:600;">Play today's puzzle</a>
          </p>
          <p style="margin:0;font-size:13px;line-height:1.5;color:#5c667a;">Or open this link: <a href="${href}" style="color:#3b5bdb;">${href}</a></p>
          <p style="margin:24px 0 0;font-size:12px;line-height:1.5;color:#8a93a6;">You received this email because a player entered your address. If you weren't expecting it, you can ignore it.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  return { to, subject, html, text };
}
