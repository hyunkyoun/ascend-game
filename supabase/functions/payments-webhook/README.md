# payments-webhook (not implemented: seam only)

There is deliberately no payment code yet. This folder marks where a payment provider's webhook
will live once the archive (or anything else) is sold. Do not deploy anything from here until it
has an `index.ts` written against the steps below.

## What exists today

- `public.user_entitlements` (core migration): `user_id`, `entitlement` (`'archive'`), `source`
  (`purchase` | `referral` | `admin` | `promo`), `expires_at` (null = forever), `external_ref`,
  unique `(source, external_ref)`.
- RLS: users can read their own rows; nobody but the service role can write.
- `public.grant_entitlement(...)` / `public.revoke_entitlement(...)` SQL functions (service role only).
- `supabase/functions/_shared/entitlements.ts`:
  - `grantEntitlement(admin, { userId, entitlement, source, expiresAt, externalRef })`:
    idempotent on `(source, externalRef)`; returns the row with `created: false` on a retry.
  - `revokeEntitlement(admin, source, externalRef)`: expires the grant now (refunds, chargebacks).
- Access checks already honour entitlements: `can_read_puzzle_date()` lets holders of an
  unexpired `archive` entitlement read past puzzles, `get_puzzle_by_number()` returns
  `status: 'locked'` otherwise, and `submit-result` accepts `mode: 'archive'` for them.

## What the webhook must do (outline)

1. Read the raw body (`await req.text()`), never the parsed JSON, and verify the provider's
   signature header with the webhook signing secret (`STRIPE_WEBHOOK_SECRET`). Reject with 400
   on failure. Configure `verify_jwt = false` for this function: the provider has no Supabase JWT;
   the signature is the authentication.
2. Handle only the events you need (e.g. `checkout.session.completed`), and map the event to the
   Supabase user id you attached when creating the checkout session (`client_reference_id` or
   metadata). Never trust an email address for this mapping.
3. Call `grantEntitlement(admin, { userId, entitlement: 'archive', source: 'purchase',
   externalRef: <provider object id>, expiresAt: <null or subscription period end> })`.
   Retries are safe: the same `externalRef` never creates a second row.
4. On refunds / chargebacks call `revokeEntitlement(admin, 'purchase', externalRef)`.
5. Respond 200 quickly; the provider retries non-2xx responses.

See `docs/PAYMENTS.md` for the full Stripe walkthrough and how referral rewards could use
`source: 'referral'`.
