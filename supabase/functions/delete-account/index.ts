// delete-account Edge Function (Deno). Thin wrapper: wires real I/O into handler.ts.
import { bearerToken } from '../_shared/core.ts';
import { corsHeaders, readJson, toResponse } from '../_shared/http.ts';
import { createAdminClient, getUser } from '../_shared/supabaseAdmin.ts';
import { handleDeleteAccount } from './handler.ts';

const admin = createAdminClient();

Deno.serve(async (req) => {
  const cors = corsHeaders(req.headers.get('origin'), Deno.env.get('ALLOWED_ORIGINS'));
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const res = await handleDeleteAccount(
      { method: req.method, token: bearerToken(req.headers.get('authorization')), body: await readJson(req, 1_000) },
      {
        getUser: (token) => getUser(admin, token),
        deleteUser: async (userId) => {
          const { error } = await admin.auth.admin.deleteUser(userId); // hard delete
          if (error) throw new Error(`deleteUser: ${error.message}`);
        },
        log: (message, extra) => console.log(message, extra ?? ''),
      },
    );
    return toResponse(res, cors);
  } catch (e) {
    console.error('delete-account error', e);
    return toResponse({ status: 500, body: { error: 'server_error', message: 'Something went wrong. Please try again.' } }, cors);
  }
});
