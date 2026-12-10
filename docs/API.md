# Ascend backend API

The contract between the database / Edge Functions and the web app (App/UI and Admin agents build
only from this document). Source of truth: `supabase/migrations/*.sql` and
`supabase/functions/*/handler.ts`.

- [Conventions](#conventions) · [Errors](#errors)
- [Table reads (RLS)](#table-reads-rls)
- RPCs: [puzzles](#puzzles) · [guest telemetry](#guest-telemetry) · [profile & referrals](#profile--referrals) ·
  [friends](#friends) · [entitlements](#entitlements) · [admin](#admin) · [service-role only](#service-role-only)
- Edge Functions: [submit-result](#post-functionsv1submit-result) · [send-invite](#post-functionsv1send-invite) ·
  [schedule-puzzles](#post-functionsv1schedule-puzzles)
- [Flows](#flows): today, archive, guest → account, referrals, streak display

---

## Conventions

- **Client:** `supabase-js` with the anon key; signed-in calls carry the user's JWT automatically.
- **RPC:** `const { data, error } = await supabase.rpc('name', { p_arg: value })`. Argument names
  are exactly as listed (most start with `p_`; the helpers `puzzle_is_live(d)` and
  `get_puzzle_by_number(n)` don't).
- **Edge Function:** `await supabase.functions.invoke('submit-result', { body })`. On non-2xx,
  `error` is a `FunctionsHttpError`; read the JSON body with `await error.context.json()`.
  Raw URL: `${SUPABASE_URL}/functions/v1/<name>`, header `Authorization: Bearer <access_token>`.
- **Dates** are `YYYY-MM-DD` strings (UTC calendar dates; a puzzle's `date` is the local day it is
  the daily puzzle for). Timestamps are ISO 8601 strings.
- **"Live" window:** a puzzle is live while
  `(now() at UTC − 12h)::date <= date <= (now() at UTC + 14h)::date`. 2 (briefly 3) puzzles are live
  at any moment; the client picks the one whose `date` equals the device's local date.
- **Who:** `anon` = not signed in (guests); `user` = any signed-in user; `admin` = `profiles.is_admin`.
  Calling an RPC your role isn't granted fails with Postgres `42501` (permission denied).

## Errors

RPC errors come back as `error = { code, message, details, hint }`. `code` is a custom SQLSTATE
below (stable, switch on it) and `message` is a friendly sentence you can show as-is. PostgREST
answers custom SQLSTATEs with an HTTP 4xx (400 by default); rely on `error.code`, not the status.

| code | meaning | raised by |
|---|---|---|
| `ASA01` | not signed in / no profile | most user RPCs |
| `ASA03` | admins only | `admin_*` |
| `ASU01` | username format invalid (3-20 chars `A-Z a-z 0-9 _`) | `set_username`, direct username update |
| `ASU02` | username taken (case-insensitive) | `set_username` |
| `ASU03` | username reserved (`admin`, `support`, `ascend`, ...) | `set_username`, direct username update |
| `ASU05` | caller has no username yet | `send_friend_request` (and send-invite → `username_required`) |
| `ASR01` | referral code invalid | `claim_referral` |
| `ASR02` | account already has a referral | `claim_referral` |
| `ASR03` | account older than 24h | `claim_referral` |
| `ASR04` | own referral code | `claim_referral` |
| `ASF01` | no player with that username | `send_friend_request` |
| `ASF04` | can't friend yourself | `send_friend_request` |
| `ASF05` | friend request not found / not pending / not yours | `respond_friend_request` |
| `ASF06` | friend-request rate limit (30 per 24h) | `send_friend_request` |
| `ASF07` | not friends | `friend_history` |
| `ASP01` | puzzle doesn't exist or caller may not read it | `get_answer_list`, `friends_today` |
| `ASD01` | date is live or past (never editable) | `admin_set_puzzle`, `admin_veto`, `admin_pin`, `admin_unpin` |
| `ASD02` | date before launch | same |
| `ASD03` | unknown category / axis, or category has no answer list | same + `admin_resolve_rejection` |
| `ASD04` | axis needs a field the category lacks (e.g. `newer` needs `year`) | same |
| `ASD05` | bad action, or rejection not found | `admin_resolve_rejection` |
| `ASD06` | invalid item JSON, or item id already exists | `admin_resolve_rejection` |
| `ASD07` | alias target missing / empty alias | `admin_resolve_rejection` |
| `ASX01` | results are immutable | any UPDATE on `results` |
| `42501` | permission denied (role not allowed) | Postgres |

Edge Function errors: HTTP status + body `{ "error": "<code>", "message": "<friendly text>" }`.

---

## Table reads (RLS)

Clients may `select` from these tables; RLS filters rows. **No client can insert/update/delete any
table**, except the listed column updates. Everything else goes through RPCs / Edge Functions.

| table | anon | user | admin | client writes |
|---|---|---|---|---|
| `app_settings` (`launch_date`) | all | all | all | — |
| `profiles` | — | own row | all rows | `update username` on own row only (same rules as `set_username`; prefer the RPC) |
| `profile_public` (view: `id, username`) | — | self, friends, users with a pending request to/from you | same | — |
| `categories` | categories of readable puzzles | same | all | admin: `update name, tags, active` |
| `answer_lists` (`category_id, items, version`) | lists of readable puzzles | same | all | — |
| `puzzles` | live | live + past if `archive` entitlement | all (incl. future) | — |
| `results` | — | own rows; a friend's **daily** row only if you also completed that puzzle as daily | same as user | — |
| `friend_requests` | — | where you are sender or recipient | same | — |
| `friendships` (`user_a < user_b`, `source`) | — | where you are a party | same | — |
| `invites` | — | where you are the inviter | same | — |
| `user_entitlements` | — | own rows | own rows | — |
| `axes`, `category_axis_pairs`, `pinned_puzzles`, `scheduler_config`, `scheduler_runs`, `puzzle_stats`, `rejected_answers`, `puzzle_vetoes` | — | — (0 rows) | all | admin: `update axes.enabled`, `update scheduler_config.config` |

`profiles` columns: `id, username, referral_code, referred_by, is_admin, streak, max_streak,
games_played, best_score, last_daily_number, created_at`.
`results` columns: `id, user_id, puzzle_id, mode, score, altitude, best_combo, chain (ChainEntry[]),
attempts (Attempt[]), started_at, ended_at, created_at, list_version, client_list_version`.

---

## RPCs

### Puzzles

#### `get_today_puzzles()` → rows — anon, user
The live puzzles, oldest first. Pick the row whose `date` equals the local date.
```ts
{ id: string; number: number; date: string; axis_id: string;
  category: { id: string; name: string; item_count: number; available_fields: string[]; tags: string[] } }[]
```

#### `get_puzzle_by_number(n int)` → jsonb — anon, user
```ts
| { status: 'ok'; mode: 'daily' | 'archive'; puzzle: { id; number; date; axis_id; category: CategoryMeta } }
| { status: 'locked' }     // past puzzle, caller lacks the 'archive' entitlement
| { status: 'not_found' }  // no such number, or a future puzzle (admins get 'ok' for future ones, mode 'archive')
```
Maps to `PuzzleSource`: `locked` → `archive-locked`, `not_found` → `not-found`.

#### `get_answer_list(p_puzzle_id uuid)` → jsonb `Item[]` — anon, user
The category's answer list. Error `ASP01` unless the caller can read the puzzle (live; past with
archive; admin). Fetch at run start. The current `version` is readable from `answer_lists`
(`select version from answer_lists where category_id = ...`); send it as `listVersion` to submit-result.

Building the engine `Puzzle`: `{ id, number, date, axisId: axis_id, category: { ...category, items } }`.

#### `puzzle_is_live(d date)` → boolean — anon, user
Also: `live_window_start()`, `live_window_end()` → date. (Mostly for debugging; the client doesn't need them.)

### Guest telemetry

Both are fire-and-forget: they never raise for bad input; invalid calls are silently ignored.

#### `log_rejection(p_puzzle_id uuid, p_input text, p_normalized text, p_reason text, p_prev_form text default null)` → void — anon, user
Call on every rejected answer. `p_reason` ∈ `'unknown' | 'rule' | 'duplicate'`; `p_normalized` =
engine `normalize(input)`; `p_prev_form` = the previous accepted answer's form (or null). Only live
puzzles; strings are cut to 100 chars; upserts a counter per `(puzzle, normalized, reason)`.

#### `record_guest_play(p_puzzle_id uuid, p_score int, p_altitude int)` → void — anon, user
Call once when a **guest** finishes today's puzzle (signed-in users are counted by submit-result;
don't call both). Live puzzles only; implausible score/altitude pairs are ignored.

### Profile & referrals

#### `set_username(p_name text)` → text — user
Trims, validates (`^[A-Za-z0-9_]{3,20}$`, not reserved, unique case-insensitively), stores, returns
the stored name. Errors `ASA01, ASU01, ASU02, ASU03`. Email sign-ups pass
`options.data.username` to `signUp`; if it was invalid/taken the profile's `username` is null and
the client should prompt and call `set_username`. OAuth sign-ups always start with null.

#### `lookup_referrer(p_code text)` → text | null — anon, user
Username of the owner of a referral code (for "{username} invited you" on `/i/:code`).

#### `claim_referral(p_code text)` → jsonb `{ ok: true, referrer: string | null }` — user
For OAuth sign-ups (email sign-ups pass `options.data.referral_code` to `signUp` instead; the
sign-up trigger applies it). Sets `referred_by`, creates the friendship (source `'referral'`),
accepts any pending request between the two, marks the invite joined. Once per account, within
24h of account creation, never your own code. Errors `ASA01, ASR01, ASR02, ASR03, ASR04`.

#### `my_referral_count()` → int — user
Accounts whose `referred_by` is the caller.

### Friends

#### `send_friend_request(p_username text)` → jsonb `{ status }` — user
`status`: `'sent'` (created; also returned silently if the target declined you in the last 30
days), `'pending'` (already pending from you), `'accepted'` (they had already asked you: now
friends), `'already_friends'`. Errors `ASA01, ASU05, ASF01, ASF04, ASF06`.

#### `respond_friend_request(p_id uuid, p_accept boolean)` → jsonb `{ status: 'accepted' | 'declined' }` — user
Recipient only, pending only. Accept creates the friendship. Error `ASF05`.

#### `cancel_friend_request(p_id uuid)` → boolean — user
Withdraws your own pending outgoing request (true if one was removed).

#### `remove_friend(p_user uuid)` → boolean — user

#### `list_friends()` → rows — user
`{ user_id: string; username: string | null; since: string; source: 'request' | 'referral' }[]`

#### `list_friend_requests()` → rows — user
Pending only, newest first: `{ id; direction: 'incoming' | 'outgoing'; user_id; username; created_at }[]`

#### `friends_today(p_puzzle_id uuid)` → rows — user
Every friend, finished first then by score:
```ts
{ user_id: string; username: string | null; finished: boolean;
  score: number | null; altitude: number | null; best_combo: number | null; chain: ChainEntry[] | null }[]
```
`score/altitude/best_combo/chain` are **null until the caller has completed that puzzle as daily**
(spoiler protection); `finished` is always shown. Errors `ASA01, ASP01`.

#### `friend_history(p_friend uuid, p_limit int default 30)` → rows — user
Puzzles both completed as daily, newest first (limit 1..365):
`{ puzzle_id; puzzle_number; puzzle_date; my_score; my_altitude; my_best_combo; friend_score; friend_altitude; friend_best_combo }[]`.
Errors `ASA01, ASF07`.

### Entitlements

#### `my_entitlements()` → text[] — user
Active (unexpired) entitlement names, e.g. `{}` or `{archive}`. Client mirror for UI only; access is
enforced server-side. Nobody has `archive` today (no payments yet; see `docs/PAYMENTS.md`).

### Admin

All check `is_admin()` (else `ASA03`). **Live and past puzzles can never be changed**: writes require
`date > live_window_end()` (else `ASD01`).

#### `admin_upcoming(p_days int default 30)` → rows
One row per date from the live window start to `live_window_end() + p_days` (1..120):
`{ date; number | null; puzzle_id | null; category_id | null; category_name | null; axis_id | null; band | null; source: 'scheduler'|'pinned'|'admin'|null; pinned: boolean; pin_note | null; live: boolean; editable: boolean }`.
Empty future dates (scheduler couldn't fill) have null puzzle fields.

#### `admin_set_puzzle(p_date date, p_category_id text, p_axis_id text)` → jsonb puzzle
Sets/replaces the puzzle (source `'admin'`, which the scheduler keeps). Removes any pin on that
date. Band comes from `category_axis_pairs` (`'medium'` if unscored). Errors `ASD01-ASD04`.
Returns `{ id, number, date, category_id, axis_id, band, source }`.

#### `admin_veto(p_date date)` → jsonb `{ deleted: boolean }`
Deletes the future puzzle (and any pin) and records a veto; the next scheduler run refills the date
with a different (category, axis). Trigger a run with `schedule-puzzles` for an immediate refill.

#### `admin_pin(p_date date, p_category_id text, p_axis_id text, p_note text default null)` → jsonb puzzle
Upserts `pinned_puzzles` and applies it to `puzzles` immediately (source `'pinned'`).

#### `admin_unpin(p_date date)` → jsonb `{ unpinned: boolean }`
Removes the pin and deletes that date's pinned puzzle row; the scheduler refills it.

#### `admin_rejections(p_limit int default 50, p_offset int default 0, p_only_unreviewed boolean default true)` → rows
Most frequent first (limit 1..500):
`{ id: number; puzzle_id; puzzle_number; puzzle_date; category_id; category_name; axis_id; normalized; reason; example_input; prev_form; count; first_seen; last_seen; reviewed; resolution }`.

#### `admin_resolve_rejection(p_id bigint, p_action text, p_item jsonb default null, p_alias_for_item_id text default null)` → jsonb
- `'added_item'`: `p_item` = `{ id: string, name: string, aliases?: string[], plurals?: string[], year?: number, ... }`;
  appended to the category's list; id must be new.
- `'added_alias'`: `p_alias_for_item_id` = existing item id; alias = `p_item.alias` if given, else
  the rejection's `example_input`. No-op if it already is a name/alias.
- `'ignored'`.

Bumps `answer_lists.version`, `categories.version`, `categories.item_count` when the list changes;
marks this and every other unreviewed rejection with the same category + normalized text reviewed.
Returns `{ resolved: number, changed: boolean, version: number, item_count: number }`.
Errors `ASD03, ASD05, ASD06, ASD07`. Note: list changes apply to a live puzzle immediately
(submit-result replays against the current list).

#### `admin_puzzle_stats(p_from date default null, p_to date default null)` → rows
Default range: live window start − 30 days .. live window end (max 400 days), newest first:
`{ puzzle_id; number; date; category_id; category_name; axis_id; band; source; plays; account_plays; guest_plays; avg_altitude: number|null; avg_score: number|null; rejections; distinct_rejections }`.

Admins can also `select` the admin tables directly (see the RLS table) and update
`scheduler_config.config` (a `SchedulerConfig` JSON; missing keys fall back to defaults) and
`axes.enabled`. "Run scheduler now" = call `schedule-puzzles` with the admin's JWT.

### Service-role only

Not callable by clients (used by Edge Functions / scripts): `has_entitlement(uid, ent)`,
`are_friends(a, b)`, `completed_daily(uid, puzzle_id)`, `prepare_invite(p_inviter, p_email)`,
`claim_guest_streak(p_user, p_puzzle_id, p_streak, p_max_streak)`, `scheduler_apply(p_upserts, p_warnings)`,
`grant_entitlement(p_user, p_entitlement, p_source, p_expires_at, p_external_ref)`,
`revoke_entitlement(p_source, p_external_ref)`, `invoke_schedule_puzzles()`.

---

## Edge Functions

### `POST /functions/v1/submit-result`

Auth: signed-in, non-anonymous user (Bearer JWT). Saves a finished run after **replaying it on the
server**; the client's score is never trusted (there is no score field).

Request (≤ 256 KB):
```ts
{
  puzzleId: string;              // uuid
  mode: 'daily' | 'archive';
  attempts: Attempt[];           // every submit in order: { input: string (1..100 chars, not blank), atMs: number }
                                 // atMs = ms since run start, never decreasing, max 400 attempts
  startedAt: string;             // ISO, client clock at Start
  listVersion?: number;          // answer_lists.version the client played with (logged if it differs)
  claim?: boolean;               // true for the guest -> account path (same validation)
  guestStreak?: { streak: number; maxStreak: number }; // claim only; see Flows
}
```

Server checks, in order: body size → auth → shape (`validateAttempts` from the engine + not blank,
sorted, plausible) → puzzle exists → access (daily: puzzle live; archive: puzzle past AND
`archive` entitlement; future puzzles → 404) → timing (startedAt ≤ now + 5s; ≥ now − 36h; daily:
not before the puzzle first went live; last `atMs` ≤ (now − startedAt) + 5s) → engine
`replayRun(puzzle, attempts)` → every attempt was before the timer ran out → run end
(startedAt + final deadline) ≤ now + 5s → insert.

200:
```ts
{
  result: { id; puzzleId; mode; score; altitude; bestCombo; chain: ChainEntry[]; startedAt; endedAt; createdAt };
  profile: { streak; maxStreak; gamesPlayed; bestScore; lastDailyNumber } | null;  // after the triggers ran
  claimed: boolean;
}
```
Use the returned `result` (server values) as the truth if it differs from the local run.

| status | error | when |
|---|---|---|
| 400 | `payload_too_large` | body > 256 KB |
| 400 | `invalid_request` | malformed body / attempts (message says what) |
| 400 | `invalid_mode` | `mode: 'archive'` on a live puzzle |
| 400 | `invalid_run` | timing checks failed, attempt after the deadline, run not finished |
| 401 | `unauthorized` | missing/expired token |
| 403 | `account_required` | anonymous user |
| 403 | `puzzle_not_live` | daily submit for a puzzle no longer live |
| 403 | `archive_locked` | archive submit without the entitlement |
| 404 | `puzzle_not_found` | unknown or future puzzle |
| 405 | `method_not_allowed` | not POST |
| 409 | `already_played` | a daily result already exists; body also has `result` (the stored one) |
| 500 | `server_error` | unexpected |

### `POST /functions/v1/send-invite`

Auth: signed-in, non-anonymous user with a username. Request `{ email: string }`.

Always answers **200 `{ "ok": true, "message": "Invite sent" }`** for an accepted request, padded to
≥ 1.2 s, whether the address has an account, was invited recently, or got an email. Behind it:
existing account → a friend request (unless already friends/pending), no email; invited by anyone
in the last 7 days, or your own address → nothing sent; otherwise an email via Resend with
`${PUBLIC_URL}/i/<your referral_code>`. Every accepted request is recorded in `invites`.

| status | error | when |
|---|---|---|
| 400 | `invalid_email` | not a plausible address (≤ 254 chars) |
| 400 | `username_required` | caller hasn't chosen a username |
| 401 | `unauthorized` / 403 `account_required` | as above |
| 429 | `rate_limited` | 10 accepted invites in the last 24h ("You've sent 10 invites today...") |
| 405 / 500 | `method_not_allowed` / `server_error` | |

### `POST /functions/v1/schedule-puzzles`

Auth: header `x-scheduler-secret: <SCHEDULER_SECRET>` (pg_cron, daily 00:05 UTC) **or** an admin's
Bearer JWT ("run now"). No body. Fills `[fromDate, fromDate + horizonDays)` where `fromDate` = the
day after `live_window_end()`, using `planSchedule` (pins win, admin rows kept, vetoes honoured,
live/past never touched). Records a `scheduler_runs` row.

200 `{ ok: true, trigger: 'cron' | 'admin', fromDate, horizonDays, inserted: number, warnings: { date, reason }[] }`.
Errors: 401 `unauthorized`, 403 `forbidden` (signed in, not admin), 405, 500 `server_error`.

---

## Flows

**Today.** `get_today_puzzles()` → pick `date === localDate` (fallback: the latest row whose date ≤
local date) → on Start, `get_answer_list(id)` (+ read `answer_lists.version`) → play with the engine
→ guest: store locally + `record_guest_play`; signed in: `submit-result` (`mode: 'daily'`).
Rejected answers → `log_rejection` (both).

**Puzzle by number** (`/puzzle/:n`): `get_puzzle_by_number(n)`: `ok` + `mode` → play in that mode;
`locked` → "Archive coming soon"; `not_found` → not found.

**Guest → account.** After sign-up/sign-in, if local storage has a finished guest run for a puzzle
that is still live and not yet on the server, call `submit-result` with `claim: true`, the stored
`attempts`/`startedAt`, and `guestStreak: { streak, maxStreak }` from local storage. The server
re-validates everything; the guest streak is applied only if this is the account's first daily
result and is capped at the puzzle number (days since launch + 1). A 409 means the account already
has a result for it: use the returned `result`.

**Referrals.** `/i/:code` → `lookup_referrer(code)` for the banner, store the code locally.
Email sign-up: `signUp({ email, password, options: { data: { username, referral_code } } })`.
OAuth: after the first sign-in call `claim_referral(code)` (ignore `ASR02/ASR03`), then clear it.

**Streak display.** `profiles.streak` is the streak as of `last_daily_number`. Show
`streak` if `last_daily_number >= todayNumber - 1`, else 0 ("current streak"). `max_streak` as is.

**Usernames.** If `profiles.username` is null after sign-in, prompt and call `set_username`.
