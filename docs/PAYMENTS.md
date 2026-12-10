# Payments (future): wiring Stripe to entitlements

Ascend has no payment code. What exists is the **entitlement seam**: a table, two service-role SQL
functions, a TypeScript helper, and access checks that already honour entitlements. Selling the
archive later means writing one Edge Function (`supabase/functions/payments-webhook/index.ts`) and
a "Buy" button. Nothing else in the app, schema or RLS needs to change.

## The seam

| Piece | Where | Notes |
|---|---|---|
| `user_entitlements` table | core migration | `user_id`, `entitlement` (`'archive'`; extend the CHECK in a new migration for more), `source` (`purchase` / `referral` / `admin` / `promo`), `expires_at` (null = forever), `external_ref`, unique `(source, external_ref)` |
| RLS | `20261210000002_helpers_rls.sql` | users read their own rows; no client writes |
| `grant_entitlement(p_user, p_entitlement, p_source, p_expires_at, p_external_ref)` | `20261210000008_entitlements_archive.sql` | service role only; idempotent on `(source, external_ref)`; returns the row + `created` |
| `revoke_entitlement(p_source, p_external_ref)` | same | service role only; sets `expires_at = now()` |
| `has_entitlement(uid, ent)` | `20261210000002_helpers_rls.sql` | used by `can_read_puzzle_date()`; service role may call it |
| `my_entitlements()` | `20261210000008_entitlements_archive.sql` | client RPC: active entitlement names for the caller |
| `grantEntitlement()` / `revokeEntitlement()` | `supabase/functions/_shared/entitlements.ts` | TS wrappers for Edge Functions |
| Archive access | `can_read_puzzle_date()`, `get_puzzle_by_number()`, `submit-result` | past puzzles readable/playable (`mode: 'archive'`) with an unexpired `archive` entitlement |

## Stripe, step by step

1. **Product.** In Stripe create a product "Ascend Archive" with a one-time price (or a recurring
   price for a subscription).
2. **Checkout.** Add a small Edge Function `create-checkout` (auth required) that creates a
   Checkout Session with `client_reference_id = <supabase user id>` and
   `metadata.entitlement = 'archive'`, success/cancel URLs on `PUBLIC_URL`, and returns
   `session.url`. The client redirects there. Never take the user id from the browser body; take
   it from the verified JWT.
3. **Webhook function.** `supabase/functions/payments-webhook/index.ts`, with
   `"payments-webhook": { "verify_jwt": false }` in `supabase/config.jsonc` (Stripe has no
   Supabase JWT; the signature is the authentication):
   ```ts
   import Stripe from 'npm:stripe@^17';
   import { createAdminClient } from '../_shared/supabaseAdmin.ts';
   import { grantEntitlement, revokeEntitlement } from '../_shared/entitlements.ts';

   const stripe = new Stripe(Deno.env.get('STRIPE_SECRET_KEY')!);
   const admin = createAdminClient();

   Deno.serve(async (req) => {
     const raw = await req.text(); // raw body: required for signature verification
     let event: Stripe.Event;
     try {
       event = await stripe.webhooks.constructEventAsync(
         raw, req.headers.get('stripe-signature') ?? '', Deno.env.get('STRIPE_WEBHOOK_SECRET')!);
     } catch {
       return new Response('bad signature', { status: 400 });
     }
     if (event.type === 'checkout.session.completed') {
       const s = event.data.object as Stripe.Checkout.Session;
       if (s.payment_status === 'paid' && s.client_reference_id) {
         await grantEntitlement(admin, {
           userId: s.client_reference_id, entitlement: 'archive', source: 'purchase',
           externalRef: s.id, expiresAt: null, // subscriptions: current_period_end
         });
       }
     } else if (event.type === 'charge.refunded' || event.type === 'charge.dispute.created') {
       // look up the checkout session id for the charge, then:
       // await revokeEntitlement(admin, 'purchase', sessionId);
     }
     return new Response('ok');
   });
   ```
4. **Secrets.** `npx supabase secrets set STRIPE_SECRET_KEY=... STRIPE_WEBHOOK_SECRET=...`.
5. **Register the endpoint** in Stripe: `https://<project-ref>.supabase.co/functions/v1/payments-webhook`,
   events `checkout.session.completed` (+ refund/dispute events, + `customer.subscription.*` for
   subscriptions).
6. **Client.** After returning from Checkout, call `my_entitlements()` (or re-select
   `user_entitlements`) and unlock the archive UI. Puzzle access is enforced server-side, so the
   client check is only for display.
7. **Test locally** with the Stripe CLI: `stripe listen --forward-to http://127.0.0.1:54321/functions/v1/payments-webhook`
   and `stripe trigger checkout.session.completed`.

### Rules that keep it safe

- Verify the signature on the raw body before reading anything.
- Idempotency comes from `external_ref`: always pass the Stripe object id (session, invoice or
  subscription id). Stripe retries deliveries; a retry returns the existing row (`created: false`).
- Map payments to users by `client_reference_id` / metadata set server-side, never by email.
- Subscriptions: grant with `expiresAt = current_period_end` and grant again (new invoice id as
  `external_ref`) on each `invoice.paid`; `has_entitlement()` ignores expired rows automatically.

## Referral rewards (idea)

The `referral_counts` groundwork is `my_referral_count()` (accounts whose `profiles.referred_by` is
the caller). A reward could be granted from a trusted place (a scheduled job or a trigger, never
the client), for example "3 referred friends who each completed a daily puzzle unlock a month of
archive":

```sql
-- inside a service-role job, per qualifying referrer:
select public.grant_entitlement(
  p_user := :referrer_id,
  p_entitlement := 'archive',
  p_source := 'referral',
  p_expires_at := now() + interval '30 days',
  p_external_ref := 'referral-milestone-3:' || :referrer_id  -- one grant per milestone per user
);
```

Using a deterministic `external_ref` per milestone makes the grant idempotent, so the job can run
repeatedly. Count only referred accounts that actually played (e.g. have a `results` row) to resist
throwaway sign-ups.
