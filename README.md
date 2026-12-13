# Ascend

A daily browser word game. Everyone gets the same puzzle each day: a **category** (Animals,
Films of the 1990s, Chemical elements…) and an **axis rule** (Alphabetical, Longer, Newer). Each
answer must belong to the category and beat the previous one on the axis. The timer starts at 20 s,
gains 5 s per correct answer and loses 1 s per wrong one. Every correct answer lifts a little
lantern sprite higher, from street level past skyscrapers and clouds into space.

- One scored run per day, reset at local midnight; puzzles are numbered from launch (`Ascend #12`).
- Optional accounts (email/password or Google): streaks across devices, friends, invites.
- Friends see each other's answers only after both have finished that day's run (enforced by
  Postgres row-level security, not by the UI).

## Contents

- [Repository layout](#repository-layout)
- [Quick start (no backend)](#quick-start-no-backend)
- [Local development with Supabase](#local-development-with-supabase)
- [Environment variables](#environment-variables)
- [Category bank (data pipeline)](#category-bank-data-pipeline)
- [Tests](#tests)
- [Deploying](#deploying): [Supabase](#1-supabase-project) · [Google sign-in](#2-google-sign-in) ·
  [Resend email](#3-resend-email) · [Vercel](#4-vercel) · [Launch checklist](#5-launch-checklist)
- [Further docs](#further-docs)

## Repository layout

```
apps/web/              Vite + React + TypeScript app (game, scene, accounts, friends, admin)
packages/engine/       Pure game engine: axes, validation, scoring, run state, replay (no DOM/Node APIs)
packages/scheduler/    Pure puzzle scheduler (planSchedule), used by the schedule-puzzles function
supabase/              Migrations, RLS, RPCs, Edge Functions, local seed (see supabase/README.md)
data/build/            Python pipeline that builds the category bank from Wikidata + WordNet
data/out/              Built bank: categories.json, lists/<id>.json, pairs.json, report.md
scripts/               upload-bank, score-pairs, sync-shared, bank-postbuild
tests/                 spec/ (engine spec), security/ (attacks on the local stack), e2e/ (Playwright)
docs/                  PLAN, API contract, ADDING_AN_AXIS, PAYMENTS, AGENTS
```

The engine is shared by the browser (instant validation), Node scripts, and the Deno Edge Functions
(server-side replay of every submitted run). `supabase/functions/_shared/engine` and `_shared/scheduler`
are generated copies; run `npm run sync-shared` after changing `packages/`.

## Quick start (no backend)

Requires Node 22+.

```bash
npm ci
VITE_DATA_SOURCE=fixture npm run dev        # PowerShell: $env:VITE_DATA_SOURCE='fixture'; npm run dev
```

Open http://localhost:5173. Fixture mode plays bundled sample puzzles as a guest (results in
localStorage); there are no accounts, friends or invites.

Useful dev routes: `/scene-demo?alt=12` (the ascent scene at any altitude), `/admin?mock=1` (admin
page against a fake client).

## Local development with Supabase

Requires Docker Desktop running.

```bash
npm ci
npx supabase start                 # Postgres, Auth, REST, Studio, Mailpit, Edge runtime
npx supabase db reset              # all migrations + supabase/seed.sql (test data, local only)
npx supabase status                # prints the API URL and keys
cp .env.example .env               # then fill in the keys from `supabase status` (below)
cp supabase/functions/.env.example supabase/functions/.env
npx supabase functions serve --env-file supabase/functions/.env    # keep running in its own terminal
npm run dev
```

Fill `.env` from `npx supabase status`:

| `.env` variable | from `supabase status` |
|---|---|
| `VITE_SUPABASE_URL`, `SUPABASE_URL` | `API_URL` (`http://127.0.0.1:54321`) |
| `VITE_SUPABASE_ANON_KEY` | `ANON_KEY` |
| `SUPABASE_SERVICE_ROLE_KEY` | `SERVICE_ROLE_KEY` (scripts and tests only; never exposed to the browser) |

Leave `VITE_LAUNCH_DATE` empty locally: the app reads `app_settings.launch_date` from the database
(the seed sets it to 30 days ago, so today is puzzle #31).

Seed accounts (all with password `password123`): `admin@ascend.test` (admin), `alice@ascend.test`
and `bob@ascend.test` (friends), `carol@ascend.test`. Studio is at http://127.0.0.1:54323 and sign-up
emails land in Mailpit at http://127.0.0.1:54324 (local sign-ups are auto-confirmed).

To play the real category bank locally instead of the 7 seed categories:

```bash
npm run upload-bank          # uploads data/out to answer_lists/categories (service role)
npm run score-pairs          # scores every category x axis pair, marks playable ones
```

then run the scheduler from the admin page (sign in as `admin@ascend.test`, open `/admin`,
"Run scheduler now"). Details of the backend, security model and seed data: [`supabase/README.md`](supabase/README.md).

## Environment variables

Root `.env` (gitignored; template in [`.env.example`](.env.example)). Vite only exposes `VITE_*`
variables to the browser, and bakes them in at **build** time.

| variable | where | purpose |
|---|---|---|
| `VITE_SUPABASE_URL` | web | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | web | public anon (publishable) key |
| `VITE_PUBLIC_URL` | web | production origin, used in share text and invite links |
| `VITE_DATA_SOURCE` | web | `supabase` (production) or `fixture`. With `supabase` and missing config the app refuses to start rather than silently falling back. |
| `VITE_LAUNCH_DATE` | web | optional `YYYY-MM-DD` of puzzle #1; must equal `app_settings.launch_date`. Empty = read from the database. |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | scripts, tests | `upload-bank`, `score-pairs`, security and e2e suites. **Never** set these in Vercel. |

Edge Function secrets live in Supabase, not in `.env`; see
[`supabase/functions/.env.example`](supabase/functions/.env.example) and the table in
[`supabase/README.md`](supabase/README.md#edge-function-secrets):
`RESEND_API_KEY`, `INVITE_FROM_EMAIL`, `PUBLIC_URL`, `SCHEDULER_SECRET`, `ALLOWED_ORIGINS`.

## Category bank (data pipeline)

The bank is built offline from Wikidata (SPARQL) and WordNet, then checked by the real game engine.
LLM-drafted candidate lists (`data/candidates/*.txt`) are only accepted when they resolve to a real
Wikidata/WordNet entry.

```bash
python -m venv data/build/.venv
data/build/.venv/Scripts/pip install -r data/build/requirements.txt      # macOS/Linux: .venv/bin/pip
data/build/.venv/Scripts/python data/build/build_bank.py                 # full build (resumable, cached)
data/build/.venv/Scripts/python data/build/build_bank.py --only fruits --refresh fruits
```

- Category definitions: `data/build/categories.yaml`. Hand fixes (aliases to add/drop, items to
  drop, display names): `data/build/overrides.yaml`. Obvious answers each category must accept:
  `data/build/musts.yaml`. A category that misses more than 2 of its musts is written `active: false`.
- Output and a full report (counts, dropped and inactive categories, alias collisions):
  `data/out/report.md`.
- Upload: `npm run upload-bank` (`--dry-run` to validate only, `--deactivate-missing` to switch off
  database categories no longer in the bank), then `npm run score-pairs`.

Current bank: 261 categories, 41,572 items; 34 categories are inactive until their membership
queries are improved (listed in `data/out/report.md`).

## Tests

| command | what | needs |
|---|---|---|
| `npm run typecheck` | engine, scheduler, web, tests, Edge Functions | — |
| `npm test` | all Vitest projects (engine, scheduler, spec, scripts, functions, web, security) | security skips itself if the local stack is down |
| `npm run test:unit` | engine, scheduler, spec, functions | — |
| `npm run test:security` | 158 attacks on RLS, RPCs and functions | local stack + `functions serve`; fails if unreachable |
| `npm run test:e2e` | Playwright: guest flows (desktop + Pixel 7, fixture data) and signed-in flows | Playwright browsers (`npx playwright install chromium`); signed-in project needs the local stack |
| `npm run sync-shared -- --check` | Edge Function engine copies are up to date | — |

The e2e config starts its own dev servers on ports 5174 (fixture) and 5175 (Supabase) and starts
`functions serve` itself if needed. `E2E_WORKERS` overrides the worker count.

## Deploying

Production is a static Vite build on Vercel plus a hosted Supabase project.

### 1. Supabase project

1. Create a project at [supabase.com](https://supabase.com) and note its ref, URL and keys
   (Project Settings → API).
2. Push the schema (never run `seed.sql` against it; it also refuses to run on a database with real
   users or puzzles):
   ```bash
   npx supabase login
   npx supabase link --project-ref <ref>
   npx supabase db push --remote   # --remote matters: with the local stack running, the CLI targets local by default
   ```
3. Set the launch date (puzzle #1) in the SQL editor; it must equal `VITE_LAUNCH_DATE` if you set that.
   Before launch you can change it again at any time (scheduled puzzles are renumbered), but it must be
   at least the day after tomorrow: a day's puzzle is locked once that day has started anywhere. Once a
   puzzle has gone live it can't change.
   ```sql
   update public.app_settings set launch_date = '2027-01-01';
   ```
4. Auth → URL Configuration: **Site URL** = your production origin (`https://ascend.example.com`);
   **Redirect URLs**: `https://ascend.example.com/auth/callback` and
   `https://ascend.example.com/auth/update-password` (add your Vercel preview pattern if you want
   sign-in on previews, e.g. `https://*-yourteam.vercel.app/**`).
5. Auth → Providers → Email: enable, with **Confirm email ON**.
6. Function secrets, then deploy the functions:
   ```bash
   npx supabase secrets set RESEND_API_KEY=re_... \
     INVITE_FROM_EMAIL="Ascend <invites@mail.ascend.example.com>" \
     PUBLIC_URL=https://ascend.example.com \
     SCHEDULER_SECRET=<long random string> \
     ALLOWED_ORIGINS=https://ascend.example.com
   npx supabase functions deploy submit-result send-invite schedule-puzzles delete-account
   ```
7. Daily scheduler (pg_cron runs at 00:05 UTC and calls `schedule-puzzles`). In the SQL editor:
   ```sql
   select vault.create_secret('https://<ref>.supabase.co', 'project_url');
   select vault.create_secret('<same value as SCHEDULER_SECRET>', 'scheduler_secret');
   ```
8. Category bank, from your machine with the **production** service-role key in a separate env
   (don't overwrite your local `.env`):
   ```bash
   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service role> npm run upload-bank -- --activate-new
   SUPABASE_URL=https://<ref>.supabase.co SUPABASE_SERVICE_ROLE_KEY=<service role> npm run score-pairs
   ```
   (PowerShell: set `$env:SUPABASE_URL` / `$env:SUPABASE_SERVICE_ROLE_KEY` first.) `--activate-new` switches on
   new categories that have no musts list; without it, only categories whose musts passed start active.
   Retired categories stay off either way.
9. Make yourself admin after signing up once:
   `update public.profiles set is_admin = true where id = '<your auth user id>';`
   Then open `/admin` → Schedule → **Run scheduler now** to fill the next 30 days, and check the calendar.

### 2. Google sign-in

1. Google Cloud Console → APIs & Services → OAuth consent screen: set it up (External, app name,
   support email, authorized domain = your domain and `supabase.co`).
2. Credentials → Create credentials → OAuth client ID → **Web application**.
   - Authorized JavaScript origins: `https://ascend.example.com`
   - Authorized redirect URI: `https://<ref>.supabase.co/auth/v1/callback`
3. Supabase → Auth → Providers → Google: enable, paste the client ID and secret.

The app shows the Google button and reports "not set up" if the provider is disabled. Local Google
sign-in is optional; see [`supabase/README.md`](supabase/README.md#local-development).

### 3. Resend email

Resend sends both invite emails (from the `send-invite` function) and Supabase auth emails
(confirmation, password reset) via SMTP.

1. [resend.com](https://resend.com) → Domains → add a domain you own (a subdomain such as
   `mail.ascend.example.com` keeps your root domain's reputation separate) and add the DNS records it
   shows (SPF, DKIM; DMARC recommended). Wait for "Verified".
2. API Keys → create a key with sending access → use it as `RESEND_API_KEY` (step 1.6) with
   `INVITE_FROM_EMAIL` on the verified domain.
3. Supabase → Auth → SMTP Settings → enable custom SMTP: host `smtp.resend.com`, port `465`,
   user `resend`, password = the Resend API key, sender = `no-reply@mail.ascend.example.com`.
   Supabase's built-in mailer is rate-limited to a few emails per hour, so this is required for launch.

Invites are limited to 10 per user per day and once per address per 7 days, and the response never
reveals whether an address already has an account.

### 4. Vercel

1. Import the Git repository in Vercel.
2. **Root Directory**: `apps/web`. Framework preset: **Vite** (build `npm run build`, output `dist`).
   `apps/web/vercel.json` sets the install command to `cd ../.. && npm ci`: the app needs the root
   workspace (TypeScript and `@ascend/engine`), so installing inside `apps/web` alone fails with
   "tsc: command not found".
3. Environment Variables (Production, and Preview if wanted):
   - `VITE_DATA_SOURCE=supabase`
   - `VITE_SUPABASE_URL=https://<ref>.supabase.co`
   - `VITE_SUPABASE_ANON_KEY=<anon key>`
   - `VITE_PUBLIC_URL=https://ascend.example.com`
   - optionally `VITE_LAUNCH_DATE` (must equal `app_settings.launch_date`)

   Do **not** add the service-role key or any Edge Function secret here.
4. Add your custom domain, then make sure the Supabase Site URL / redirect URLs (1.4), the
   `PUBLIC_URL` and `ALLOWED_ORIGINS` secrets (1.6), and the Google origin (2.2) all use it.

[`apps/web/vercel.json`](apps/web/vercel.json) rewrites every non-asset path to `index.html` (client
routing: `/puzzle/12`, `/i/<code>`, `/auth/callback`…), caches hashed assets for a year, and sends
security headers, including a Content-Security-Policy that only allows connections to
`*.supabase.co`. If you use a Supabase custom domain, add it to `connect-src` there.

### 5. Launch checklist

- [ ] `app_settings.launch_date` (and `VITE_LAUNCH_DATE`, if set) is the intended puzzle #1 date.
- [ ] `/admin` → Schedule shows 30 days of puzzles; the cron job ran
      (`select * from cron.job_run_details order by start_time desc limit 5;`).
- [ ] Sign up with email: confirmation email arrives (Resend SMTP), link signs you in.
- [ ] Google sign-in works on the production domain.
- [ ] Play today's puzzle signed in; the result appears in `/account` and on a friend's board after
      they finish.
- [ ] Send an invite: email arrives, `/i/<code>` link shows "{you} invited you".
- [ ] "Copy result" text uses the production URL.
- [ ] Password reset email and `/auth/update-password` work.

## Further docs

- [`docs/PLAN.md`](docs/PLAN.md): architecture, contracts and decisions.
- [`docs/API.md`](docs/API.md): every RPC and Edge Function, shapes and error codes.
- [`docs/ADDING_AN_AXIS.md`](docs/ADDING_AN_AXIS.md): how to add a new axis rule.
- [`docs/PAYMENTS.md`](docs/PAYMENTS.md): archive entitlement groundwork and the payments seam.
- [`supabase/README.md`](supabase/README.md): backend layout, security model, seed data, scheduler.
