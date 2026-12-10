// send-invite Edge Function (Deno). Thin wrapper: wires real I/O into handler.ts.
import { bearerToken } from '../_shared/core.ts';
import { corsHeaders, readJson, toResponse } from '../_shared/http.ts';
import { createAdminClient, getUser } from '../_shared/supabaseAdmin.ts';
import { type InviteEmail, type PrepareResult, UsernameRequiredError, handleSendInvite } from './handler.ts';

const admin = createAdminClient();
const RESEND_API_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const FROM = Deno.env.get('INVITE_FROM_EMAIL') || 'Ascend <invites@example.com>';
const PUBLIC_URL = Deno.env.get('PUBLIC_URL') || 'http://localhost:5173';

async function sendEmail(email: InviteEmail): Promise<void> {
  if (!RESEND_API_KEY) {
    // Local dev: no email provider configured. Log (without the recipient address) instead.
    console.log(`[send-invite] RESEND_API_KEY unset; would send "${email.subject}"\n${email.text}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [email.to], subject: email.subject, html: email.html, text: email.text }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const res = await handleSendInvite(
      { method: req.method, token: bearerToken(req.headers.get('authorization')), body: await readJson(req, 4_000) },
      {
        now: () => Date.now(),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        getUser: (token) => getUser(admin, token),
        prepareInvite: async (inviterId, email): Promise<PrepareResult> => {
          const { data, error } = await admin.rpc('prepare_invite', { p_inviter: inviterId, p_email: email });
          if (error) {
            if (error.code === 'ASU05') throw new UsernameRequiredError();
            throw new Error(`prepare_invite: ${error.message}`);
          }
          return data as PrepareResult;
        },
        sendEmail,
        defer: (work) => {
          if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime?.waitUntil) EdgeRuntime.waitUntil(work);
          else void work;
        },
        publicUrl: PUBLIC_URL,
        minDurationMs: 1200,
        log: (message, extra) => console.error(message, extra ?? ''),
      },
    );
    return toResponse(res, cors);
  } catch (e) {
    console.error('send-invite error', e);
    return toResponse({ status: 500, body: { error: 'server_error', message: 'Something went wrong. Please try again.' } }, cors);
  }
});
