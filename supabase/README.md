# Ascend: Supabase backend

Postgres schema + RLS, RPCs, triggers, pg_cron, and three Edge Functions. The full client-facing
contract (every RPC / function, auth, shapes, error codes) is in [`docs/API.md`](../docs/API.md).

## Layout

```
supabase/
  config.jsonc                 local stack config (auth URLs, Google, functions, SMTP notes)
  seed.sql                     LOCAL DEV/TEST data only (users, categories, puzzles, results)
  migrations/
    20261210000001_core.sql            FROZEN: tables + RLS enabled (lead-owned)
    20261210000002_helpers_rls.sql     privileges baseline, live window + access helpers, every RLS policy, profile_public
    20261210000003_profiles_auth.sql   sign-up trigger, referral codes, set_username, lookup/claim referral
    20261210000004_results_stats.sql   results triggers (streaks, stats, immutability), puzzle RPCs, log_rejection, record_guest_play
    20261210000005_friends.sql         friend requests, friends_today, friend_history
    20261210000006_invites_referrals.sql  prepare_invite (send-invite backend)
    20261210000007_scheduler_cron.sql  defaults, puzzle_vetoes, admin schedule RPCs, scheduler_apply, pg_cron job
    20261210000008_entitlements_archive.sql  grant/revoke_entitlement, my_entitlements
    20261210000009_admin.sql           admin_rejections, admin_resolve_rejection, admin_puzzle_stats
    20261210000010_grants.sql          THE function EXECUTE allowlist (audit here)
    20261210000011_results_list_version.sql  results.list_version / client_list_version
    20261210000012_default_privileges.sql    new functions/tables start closed (EXECUTE revoked from PUBLIC)
    20261210000013_friend_request_origin.sql friend_requests.origin; invite requests recipient-only; no declines for senders
    20261210000014_invites_hardening.sql     prepare_invite v2 (email key, emailed flag, email lock, confirmed accounts only)
    20261210000015_referral_on_confirmation.sql  referrals applied on email confirmation
    20261210000016_answer_list_versions.sql  answer list history; get_answer_list -> { items, version }
    20261210000017_schedule_locks.sql        scheduler/admin advisory lock; scheduler skips admin/pinned/vetoed rows
    20261210000018_results_guards.sql        results window guard (ASX02); stricter claim_guest_streak
  functions/
    _shared/                   core.ts (pure helpers), http.ts, supabaseAdmin.ts (Deno), entitlements.ts,
                               engine/ + scheduler/ (GENERATED copies, see below)
    submit-result/             index.ts (Deno wrapper) + handler.ts (pure, unit-tested)
    send-invite/               index.ts + handler.ts (+ email template)
    schedule-puzzles/          index.ts + handler.ts
    delete-account/            index.ts + handler.ts (admin deleteUser; FK cascades)
    payments-webhook/          README only (payments seam; see docs/PAYMENTS.md)
    vitest.config.ts, tsconfig.json   Node-side tests/typecheck of the handlers
  harness/                     Docker-free SQL harness (plain Postgres + platform stub) and smoke.sql
```

## Local development

```bash
npm ci
cp supabase/functions/.env.example supabase/functions/.env   # function secrets (local values)
npx supabase start            # needs Docker Desktop running
npx supabase db reset         # migrations + seed.sql (seed refuses to run on a DB with real users or puzzles)
npx supabase status           # API URL, anon + service_role keys, Studio, Mailpit
npx supabase functions serve --env-file supabase/functions/.env   # Edge Functions with hot reload
```

- Studio: http://127.0.0.1:54323 · Mailpit (auth emails): http://127.0.0.1:54324
- Put the anon key in the web app's `.env` (`VITE_SUPABASE_ANON_KEY`) and set
  `VITE_LAUNCH_DATE` to the seeded launch date (today − 30 days) when testing locally.
- Local email sign-ups are auto-confirmed (`enable_confirmations: false`).
- Google sign-in locally: export `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and
  `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`, set `auth.external.google.enabled` to `true` in
  `config.jsonc`, then `supabase start` (redirect URI `http://127.0.0.1:54321/auth/v1/callback`).
  It ships disabled because the CLI won't start with an enabled provider and no client id;
  email/password works without it.

### Seed data (test values only)

All test users have the password **`password123`**.

| email | username | id | notes |
|---|---|---|---|
| `admin@ascend.test` | `admin_ascend` | `10000000-0000-4000-8000-000000000001` | `is_admin`; referral code `admin22222` |
| `alice@ascend.test` | `alice` | `10000000-0000-4000-8000-000000000002` | friends with bob; daily results on days −3, −2, −1 (streak 3); code `alice22222` |
| `bob@ascend.test` | `bob` | `10000000-0000-4000-8000-000000000003` | friends with alice; results on days −2, −1; code `bobbb22222` |
| `carol@ascend.test` | `carol` | `10000000-0000-4000-8000-000000000004` | no friends, no results; code `carol22222` |

- `app_settings.launch_date = current_date − 30` → today is puzzle **#31**.
- Puzzles exist for every date from today − 30 to today + 10 (#1..#41). Today = `test-animals` ×
  `alphabetical`; tomorrow = `test-films` × `newer`. Axes rotate so none repeats on consecutive days.
- Categories: `test-animals` and `test-films` mirror `tests/fixtures/puzzles.ts`; plus `test-fruits`,
  `test-colors`, `test-countries`, `test-albums` (year), `test-inventions` (year). All
  category × axis pairs that fit are playable (alphabetical easy, longer medium, newer hard).
- Scheduler cooldowns are relaxed locally (`categoryCooldownDays: 4`, `tagCooldownDays: 1`) since
  only 7 categories exist.
- Nobody has the `archive` entitlement. To test the archive:
  `select public.grant_entitlement('10000000-0000-4000-8000-000000000004', 'archive', 'admin', null, 'local-test');`
- Seeded results are hand-written (not engine-replayed), inserted oldest day first. The seed turns
  the results window guard off for its own session (`ascend.backfill`, honoured only for a direct
  `postgres` session, never through PostgREST).
- `seed.sql` starts with a guard: it raises if `auth.users` has any non-`@ascend.test` account or
  any puzzle exists, so it can't damage a real database.

## Security model (summary)

- RLS is on for every table; table privileges are granted explicitly (Supabase's default
  "grant all" to `anon`/`authenticated` is revoked in `0002`). Clients have **no insert/delete on
  any table**; the only client column updates are `profiles.username` (own row), and for admins
  `categories(name, tags, active)`, `axes.enabled`, `scheduler_config.config`.
- All business writes are `SECURITY DEFINER` functions with `set search_path = ''`, or Edge
  Functions using the service role after their own checks. `results` is written only by
  `submit-result` (server-side replay) and is immutable.
- Function EXECUTE is an allowlist (`20261210000010_grants.sql`): everything in `public` is
  revoked from `PUBLIC/anon/authenticated`, then client RPCs are granted back. Since `0012`, new
  functions/tables created by `postgres` start closed (default privileges); **new migrations that
  add client-callable functions must grant them explicitly**.
- Privacy: inviting an email never reveals whether it has an account (invite-created friend
  requests are visible only to the recipient; `invites.emailed`/`email_key` are not readable by
  clients), and senders never see declined requests.
- Every Edge Function authenticates the caller itself; don't rely on `verify_jwt` alone (with the
  new-style API keys the gateway lets a publishable-key-only request reach the handler).
- citext note: inside `search_path = ''` functions, citext's `=` operator is not visible, so
  username/email comparisons use `lower(col::text) = lower(value)` (with expression indexes).

## Edge Function secrets

| name | used by | local | hosted |
|---|---|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_ANON_KEY` | all | injected | injected |
| `RESEND_API_KEY` | send-invite | empty → emails are logged, not sent | Resend API key |
| `INVITE_FROM_EMAIL` | send-invite | `Ascend <invites@example.com>` | `Ascend <invites@your-verified-domain>` |
| `PUBLIC_URL` | send-invite (invite links) | `http://localhost:5173` | production origin |
| `SCHEDULER_SECRET` | schedule-puzzles | `local-scheduler-secret` | long random string (same as the Vault secret) |
| `ALLOWED_ORIGINS` | all (CORS) | empty (= `*`) | optional comma-separated allowlist |

Hosted: `npx supabase secrets set RESEND_API_KEY=... INVITE_FROM_EMAIL=... PUBLIC_URL=... SCHEDULER_SECRET=...`

## Daily scheduler (pg_cron + pg_net + Vault)

Migration `0007` schedules `schedule-puzzles-daily` at **00:05 UTC**, which runs
`public.invoke_schedule_puzzles()`: it reads two Vault secrets and POSTs to the function with the
`x-scheduler-secret` header. Set the secrets once per environment (SQL editor):

```sql
select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
select vault.create_secret('<same value as SCHEDULER_SECRET>', 'scheduler_secret');
-- rotate: select vault.update_secret((select id from vault.secrets where name = 'scheduler_secret'), '<new>');
```

Locally `seed.sql` creates them (`http://host.docker.internal:54321`, `local-scheduler-secret`).
If they are missing the job logs a warning and does nothing. Check runs with
`select * from cron.job_run_details order by start_time desc limit 5;`, HTTP results in
`net._http_response`, scheduler output in `public.scheduler_runs`. Manual run: as an admin, POST
`/functions/v1/schedule-puzzles` with your JWT (the admin page's "Run now").

`schedule-puzzles` has `verify_jwt = false` (the cron call has no JWT); it authenticates the secret
or an admin JWT itself. `scheduler_apply` and the admin schedule RPCs share an advisory lock, and
the scheduler never overwrites `admin`/`pinned` rows or re-adds a vetoed pair (skips are recorded in
`scheduler_runs.warnings`).

## Hosted setup checklist

1. `npx supabase link --project-ref <ref>` → `npx supabase db push --remote` (never run `seed.sql` there).
2. Set `app_settings.launch_date` (migration default `2027-01-01`) to match `VITE_LAUNCH_DATE`.
   Before launch it can be moved freely: the scheduled puzzles are renumbered, and puzzles and pins
   before the new date are dropped (migration 0020). It must be after the live window (the day after
   tomorrow is always safe), and it is frozen once any puzzle has gone live (`ASD08` / `ASD09`).
3. Auth → URL configuration: Site URL = production origin; redirect URLs include `/auth/callback`.
4. Auth → Providers → Email: **Confirm email ON**. Google: client id/secret from Google Cloud.
5. Auth → SMTP: Resend (`smtp.resend.com`, port 465, user `resend`, password = Resend API key,
   sender on a verified domain). See the commented block in `config.jsonc`.
6. Function secrets (table above), then
   `npx supabase functions deploy submit-result send-invite schedule-puzzles delete-account`.
7. Vault secrets for the cron job (above). Promote an admin:
   `update public.profiles set is_admin = true where id = '<uuid>';`
8. Upload the category bank (`npm run upload-bank`, `npm run score-pairs`), then run the scheduler once.

## Shared engine / scheduler code

`supabase/functions/_shared/engine` and `_shared/scheduler` are generated copies of
`packages/engine/src` and `packages/scheduler/src` (header comment on each file), committed so
deploys are reproducible. After changing either package:

```bash
npm run sync-shared            # regenerate
npm run sync-shared -- --check # CI: fails if stale
```

## Tests

- Handlers (pure cores with injected I/O): `npx vitest run --config supabase/functions/vitest.config.ts`
  and `npx tsc -p supabase/functions`.
- Scheduler: `npx vitest run --project scheduler`.
- Security attack suite (`tests/security`) against the local stack: needs `npx supabase start`,
  `npx supabase functions serve --env-file supabase/functions/.env`, and a root `.env` with
  `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` (from
  `npx supabase status`). `npm run test:security` fails if the stack isn't reachable; a plain
  `npx vitest run` skips the suite with one "local Supabase/functions not reachable — skipped"
  message instead.
- SQL without Docker: start any throwaway Postgres 15+ (`initdb -U postgres -A trust` +
  `pg_ctl -o "-p 55432" start`), then `bash supabase/harness/reset.sh` and
  `psql -h 127.0.0.1 -p 55432 -U postgres -d postgres -q -X -t -f supabase/harness/smoke.sql`
  (prints `ALL SMOKE TESTS PASSED`). The harness stubs `auth`, `vault`, `cron`, `net` and the
  Supabase roles; the real check is still `npx supabase db reset` + `tests/security`.
  `smoke.sql` writes test data and expects a freshly seeded database: run it against the local
  stack only right after `db reset`, and reset again afterwards.
