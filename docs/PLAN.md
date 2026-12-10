# Ascend: architecture plan and shared contracts

**Status:** draft for approval. Nothing is built yet.

**Decisions so far:** server re-validates submitted runs (`submit-result`) · character is the **Lantern sprite** (a glowing paper-lantern creature that brightens as it rises and flickers on a wobble) · a dedicated **App/UI agent** owns the React app · rules apply to the **name the player typed** (matched alias, correctly spelled and singular). Once you approve, these contracts get frozen into code (`packages/engine/src/types.ts`, `supabase/migrations/0001_*.sql`) and every agent builds against them.

---

## 1. Shape of the system

```
                ┌──────────────────────── apps/web (Vite + React + TS, Vercel) ───────────────────────┐
                │ routes ─► PuzzleSource.load({today} | {number}) ─► Puzzle ─► GameScreen             │
                │                                                   │                                 │
                │            packages/engine (pure TS, zero deps) ◄─┘   scene/ (SVG/CSS + Framer)    │
                │            axes · validator · scoring · run reducer   reads RunState only           │
                └───────────────┬─────────────────────────────────────────────────────────────────────┘
                                │ supabase-js (anon key + user JWT; RLS on every table)
                ┌───────────────▼──────────────────── Supabase ───────────────────────────────────────┐
                │ Postgres + RLS · Auth (Google, email/pw, Resend SMTP) · pg_cron + pg_net            │
                │ Edge Functions (Deno): submit-result · send-invite · schedule-puzzles ·             │
                │                        payments-webhook (README-only seam)                          │
                └───────────────▲─────────────────────────────────────────────────────────────────────┘
                                │ service role (local scripts only)
  data/build (Python: SPARQLWrapper + nltk) ─► data/out/*.json ─► scripts/upload-bank.ts ─► scripts/score-pairs.ts
```

Key idea: **`packages/engine` is pure TypeScript with no DOM, Node or Deno APIs.** The same code runs in the browser (instant validation), in Node (pair scoring, tests) and in Deno Edge Functions (server re-validation of submitted runs). Time is passed in as `now`, never read from a clock, so the game is deterministic and testable.

## 2. Folder structure

npm workspaces (pnpm isn't installed; npm is fine).

```
ascend_game/
  apps/web/
    src/
      app/            router, providers, layout, error boundary
      routes/         TodayRoute, PuzzleNumberRoute (/puzzle/:n), InviteRoute (/i/:code),
                      AdminRoute (lazy), AuthCallbackRoute, AccountRoute
      game/           GameScreen, CategoryCard, AnswerInput, Popups, ResultsScreen, useRun()
      scene/          AscentScene, camera, layers/, zones/{ground,skyscrapers,clouds,
                      atmosphere,space}, character/, reducedMotion
      features/       auth/ guest/ streaks/ friends/ invites/ admin/
      data/           supabase.ts, puzzleSource.ts, repositories (results, friends, invites, admin)
      entitlements/   hasEntitlement.ts   (client mirror of the SQL function)
      storage/        localStore.ts       (versioned guest state)
  packages/engine/src/
      types.ts        ← THE contracts (section 3)
      axes/           registry.ts, alphabetical.ts, longer.ts, newer.ts, index.ts (registration list)
      validate/       normalize.ts, plurals.ts, matcher.ts, validator.ts
      scoring/        scoring.ts, config.ts
      run/            runReducer.ts       (start / submit / tick → RunState)
      altitude.ts     answer count → zone
      share.ts        spoiler-free copy text
  packages/scheduler/src/   planSchedule() pure function + config (run inside the Edge Function)
  supabase/
    config.toml, seed.sql
    migrations/       0001_core.sql, 0002_rls.sql, 0003_friends.sql, 0004_invites.sql,
                      0005_scheduler.sql, 0006_entitlements.sql, …
    functions/        submit-result/, send-invite/, schedule-puzzles/, payments-webhook/ (README)
                      _shared/ (engine + scheduler synced in by scripts/sync-shared.ts, admin client)
  data/
    build/            build_bank.py, sources/{wikidata,wordnet}.py, categories.yaml, requirements.txt
    candidates/       optional LLM-drafted candidate lists (verified, never trusted)
    out/              generated bank (committed, so builds are reproducible and reviewable)
  scripts/            upload-bank.ts, score-pairs.ts, sync-shared.ts
  tests/
    spec/             Vitest, written from the spec by the unit test agent
    e2e/              Playwright (desktop + mobile, guest + signed-in)
    security/         Vitest against local Supabase, one client per role
  docs/               PLAN.md, ADDING_AN_AXIS.md, PAYMENTS.md
  README.md           setup: env vars, Supabase, Google OAuth, Resend, Vercel
```

## 3. Engine contracts (`packages/engine/src/types.ts`)

```ts
export type ItemId = string;                 // stable, e.g. "Q140" (Wikidata) or "wn:lion.n.01"

export interface Item {
  id: ItemId;
  name: string;                              // canonical display name, singular: "Lion"
  aliases: string[];                         // other real names/spellings: ["Mountain lion", "Puma"]
  plurals?: string[];                        // explicit plurals; rule-based plurals also accepted
  year?: number;
  popularity?: number;                       // 0..1, from Wikidata sitelinks (log-scaled per category)
  qid?: string;
  [field: string]: unknown;                  // future axis fields (height_m, population, …)
}

export interface CategoryMeta {
  id: string;                                // "animals"
  name: string;                              // "Animals"
  item_count: number;
  available_fields: string[];                // fields present on ≥90% of items, e.g. ["year"]
  tags: string[];                            // ["nature", "living-things"]
}

export interface Category extends CategoryMeta {
  items: Item[];                             // the answer list (downloaded at run start)
}

export interface Puzzle {
  id: string;                                // uuid
  number: number;                            // Ascend #N (1 = launch day)
  date: string;                              // "YYYY-MM-DD": the calendar day it is the daily puzzle for
  axisId: string;
  category: Category;
}

/** An accepted answer. Rules are evaluated on `form`, not on what was typed. */
export interface Answer {
  item: Item;
  form: string;                              // the name or alias the player meant, correctly spelled
                                             // and singular ("Puma" for "pumas", "Giraffe" for "girafe")
  typed: string;                             // raw input
}

export interface DifficultyStats {
  maxChain: number;                          // longest valid chain using any items
  maxChainCommon: number;                    // longest chain using only well-known items
  commonCount: number;                       // well-known items (popularity ≥ config threshold)
  tightDensity: number;                      // avg share of steps that can be tight
  [stat: string]: number;
}

export interface Axis {
  id: string;                                // "alphabetical"
  name: string;                              // "Alphabetical"
  requiredFields: string[];                  // [] or ["year"]
  instruction(category: CategoryMeta): string;
  isValidNext(prev: Answer, next: Answer): boolean;
  isTightStep(prev: Answer, next: Answer): boolean;
  rejectReason(prev: Answer, next: Answer): string;
  maxChainLength(items: Item[]): number;
  difficultyStats(items: Item[]): DifficultyStats;
}
// registry.ts: registerAxis(axis), getAxis(id), listAxes(). axes/index.ts is the only
// file that changes when an axis is added (one import + one registerAxis line).

export type RejectKind = 'unknown' | 'rule' | 'duplicate';

export interface PointsBreakdown {
  base: number;                              // 100 + 10 × (n − 1)
  tight: number;                             // round(50 × comboMultiplier), or 0
  comboMultiplier: number;                   // 1, 1.5, 2, 2.5, 3 (0 if not tight)
  speed: number;                             // 25 or 0
  total: number;
}

export interface ChainEntry {
  itemId: ItemId; form: string; typed: string;
  atMs: number;                              // ms since run start
  tight: boolean;
  points: PointsBreakdown;
}

export interface RunState {
  status: 'ready' | 'running' | 'ended';
  startedAt: number | null;                  // epoch ms
  deadline: number | null;                   // epoch ms; the timer is "deadline − now"
  chain: ChainEntry[];
  usedItemIds: Set<ItemId>;
  score: number;
  comboStreak: number;                       // consecutive tight steps right now
  bestComboStreak: number;
  wrongCount: number;
  lastEvent: RunEvent | null;                // drives popups, character and camera
}

export type RunEvent =
  | { kind: 'accepted'; entry: ChainEntry }
  | { kind: 'rejected'; reject: RejectKind; message: string; typed: string }
  | { kind: 'ended' };

export type RunAction =
  | { type: 'start'; now: number }
  | { type: 'submit'; input: string; now: number }
  | { type: 'tick'; now: number };

export function runReducer(puzzle: Puzzle, state: RunState, action: RunAction): RunState;

export interface RunResult {                 // what gets saved locally and submitted
  puzzleId: string;
  puzzleNumber: number;
  mode: 'daily' | 'archive';
  score: number;
  altitude: number;                          // = chain.length
  bestComboStreak: number;
  chain: ChainEntry[];
  startedAt: string;                         // ISO
  endedAt: string;
}

export type Zone = 'ground' | 'skyscrapers' | 'clouds' | 'atmosphere' | 'orbit' | 'planets' | 'deep-space';
// altitude 0 → ground, 1–7 skyscrapers, 8–14 clouds, 15–20 atmosphere, 21–27 orbit,
// 28–35 planets, 36+ deep space. Results copy: "You reached the Clouds".
```

`PuzzleSource` (apps/web/src/data/puzzleSource.ts) is the archive seam:

```ts
type PuzzleSelector = { kind: 'today' } | { kind: 'number'; number: number };
loadPuzzle(selector): Promise<
  | { ok: true; puzzle: Puzzle; mode: 'daily' | 'archive' }
  | { ok: false; reason: 'archive-locked' | 'not-found' | 'offline' }>;
```

The game engine, scene and results screen only ever see a `Puzzle` plus a `mode`.

## 4. Gameplay rules as I'll implement them

Tell me if any of these are wrong; they all come from reading your spec closely.

| Rule | Decision |
|---|---|
| Timer | `deadline = start + 20s`; correct `+5s`; any rejection `−1s`; ends when `now ≥ deadline`. Wall-clock based, so reloading the page doesn't pause it: on reload the run resumes if time remains, otherwise it ends with what you had. |
| Start | Category is hidden behind a Start button; tapping Start reveals it and starts the clock. |
| What counts as wrong | Unknown, rule-breaking and duplicate answers all cost 1s and shake. Empty submits are ignored. |
| First answer | Always valid. Never tight. Speed bonus measured from run start. |
| Speed bonus | +25 if `≤ 3000ms` since the previous accepted answer. |
| Combo | Consecutive tight steps: 1st ×1, 2nd ×1.5, 3rd ×2, 4th ×2.5, 5th+ ×3. A non-tight correct answer resets it. Wrong answers don't reset it (your spec only names non-tight correct answers). "Best combo" stores the longest streak; the results show its multiplier. |
| Duplicates | Same item, by any name: "Puma" after "Cougar" is a duplicate. |
| Matching | NFKD, strip accents, lowercase, drop punctuation/spaces, drop leading "the". Plurals: explicit list + s/es/ies/ves rules + irregulars. Typos: Damerau-Levenshtein ≤1 for 5–8 letters, ≤2 for 9+, exact for ≤4; accepted only if exactly one item is that close. |
| Axis inputs | Rules use the matched `form` (decided: the name the player typed). Longer and Alphabetical both ignore a leading "The". Alphabetical compares normalized letters; Longer counts letters and digits; Newer compares `item.year`. |

## 5. Supabase schema (summary; full SQL in migrations)

**"Today" on the server.** The puzzle resets at the player's local midnight, so at any instant 2 (briefly 3) dates are "today" somewhere on Earth. A puzzle is **live** while its date is between `(now() at UTC − 12h)::date` and `(now() at UTC + 14h)::date`. The client picks the live puzzle that matches its local date. The cost: someone who changes their device clock can see tomorrow's puzzle up to about a day early (Wordle has the same property). Daily results are accepted only for live puzzles.

| Table | Purpose / key columns | Who can read (RLS) | Who can write |
|---|---|---|---|
| `profiles` | `id → auth.users`, `username citext unique`, `referral_code unique` (10-char base32, ~50 bits), `referred_by`, `is_admin`, `streak`, `max_streak`, `games_played`, `best_score`, `last_daily_number` | own row in full; public view `profile_public(id, username)` for friend search | own username; stats via trigger only |
| `categories` | `CategoryMeta` + `active`, `version` | admin, or if `can_read_category(id)` | service role / admin |
| `answer_lists` | `category_id pk`, `items jsonb`, `version` (a table rather than Storage: simpler RLS and easier to test) | `can_read_category(category_id)` | service role / admin |
| `axes` | `id`, `name`, `enabled`, synced from the registry by `score-pairs` | admin | service role |
| `category_axis_pairs` | `(category_id, axis_id) pk`, `playable`, `difficulty 0..1`, `band easy/medium/hard`, `stats jsonb` | admin | service role |
| `puzzles` | `id`, `number unique`, `date unique`, `category_id`, `axis_id`, `band`, `source scheduler/pinned/admin` | `can_read_puzzle(id)` | service role / admin |
| `pinned_puzzles` | `date pk`, `category_id`, `axis_id`, `note` | admin | admin |
| `scheduler_config` | single jsonb row (horizon, cooldowns, thresholds, weekday difficulty pattern) | admin | admin |
| `results` | `user_id`, `puzzle_id`, `mode`, `score`, `altitude`, `best_combo`, `chain jsonb`, timestamps; unique `(user_id, puzzle_id)` where `mode='daily'` | own; friend's daily row only if both completed that puzzle as daily | **submit-result Edge Function only** |
| `puzzle_stats` | `puzzle_id`, `plays`, `sum_altitude`, `sum_score` (+ averages view) | admin | trigger + guest RPC |
| `friend_requests` | `from_id`, `to_id`, `status pending/accepted/declined` | either party | sender inserts, recipient updates |
| `friendships` | `(user_a, user_b)` with `user_a < user_b` | either party | trigger on accept, referral sign-up |
| `invites` | `inviter_id`, `email null`, `code`, `status sent/joined`, `created_at`, `joined_user_id` | inviter | send-invite function, sign-up trigger |
| `rejected_answers` | `(puzzle_id, normalized, reason) unique`, `example_input`, `prev_form`, `count`, `reviewed`, `resolution` | admin | `log_rejection()` RPC (upserts a counter, so spam can't add rows) |
| `user_entitlements` | `user_id`, `entitlement`, `source purchase/referral/admin/promo`, `expires_at null` | own | service role only (the payments seam) |

**SQL helpers** (security definer, stable): `is_admin()`, `has_entitlement(uid, ent)`, `puzzle_is_live(date)`, `can_read_puzzle(id)` = live OR (past AND `has_entitlement(auth.uid(),'archive')`) OR admin, `can_read_category(id)`, `are_friends(a, b)`, `completed_daily(uid, puzzle_id)`.

**RPCs:** `friends_today(puzzle_id)` returns each friend with `finished bool` only, and reveals score/altitude/chain only if the caller has finished. `lookup_referrer(code)` returns the username only. `record_guest_play(puzzle_id, score, altitude)` feeds puzzle stats. `claim_referral(code)` for OAuth sign-ups, where metadata can't be passed at sign-up.

**Edge Functions**
- `submit-result`: verifies the JWT, loads the puzzle and answer list, re-runs the engine on the submitted chain (membership, rule and duplicates), recomputes the score (speed bonus uses client timestamps, sanity-checked), enforces live-only for daily, then inserts. A trigger updates streak, stats and puzzle_stats. The same path also handles guest → account claims.
- `send-invite`: checks auth, limits to 10/day per inviter and one send per address per 7 days (any inviter). Looks up the email: if it has an account, sends a friend request; if not, emails via Resend. Always returns the same `{ ok: true }` with equalized timing.
- `schedule-puzzles`: pg_cron (00:05 UTC) calls it through pg_net with a secret header. Runs `planSchedule()` and fills 30 days ahead.
- `payments-webhook/`: README plus a `grantEntitlement()` helper in `_shared/`. No payment code.

**Guest → account.** localStorage `ascend:v1` = `{ results, streak, maxStreak, lastDailyNumber, inProgress?, referralCode? }`. After sign-up, the client submits today's guest result through `submit-result` (claim mode, re-validated). The streak is migrated, capped at days since launch.

**Referrals.** `/i/:code` stores the code in localStorage and shows "{username} invited you", then lets the visitor play straight away. On sign-up the code goes into `signUp` metadata (email) or `claim_referral()` (Google). A trigger sets `referred_by`, creates the friendship and marks the invite `joined`. A `referral_counts` view supports future rewards.

## 6. Data pipeline

1. `data/build/categories.yaml`: about 250 category definitions. Each is a Wikidata class or SPARQL template and/or a WordNet synset hyponym closure, plus a sitelink threshold and field mappings (e.g. `year: P571|P577|P575`).
2. `build_bank.py` (SPARQLWrapper, nltk WordNet, plus `inflect` for plurals, since nltk can't pluralize) does the following. It fetches labels and `skos:altLabel` aliases, merges WordNet lemmas, filters by sitelinks, dedupes and adds plurals and alternate spellings. Optional LLM-drafted candidate lists in `data/candidates/` are kept only if they resolve to a Wikidata item in the class or a WordNet hyponym; rejects are written to a report. It writes `data/out/categories.json` and `data/out/lists/{id}.json`. It uses a generic User-Agent, cached responses and polite rate limiting.
3. `scripts/upload-bank.ts` upserts categories and answer lists.
4. `scripts/score-pairs.ts` syncs `axes` from the registry. For every category × axis whose `requiredFields ⊆ available_fields`, it runs `difficultyStats` and marks the pair playable using thresholds from `scheduler_config` (default `maxChainCommon ≥ 15` and `maxChain ≤ 400`). It also assigns a difficulty band.

**Adding an axis:** write `axes/foo.ts`, add one line to `axes/index.ts`, run `npm run score-pairs`, deploy. The scheduler, UI and scoring don't change.

## 7. Scheduler (`packages/scheduler`, pure and unit-tested)

`planSchedule({ fromDate, horizonDays, existing, pinned, pairs, categories, axes, config, seed })` returns new puzzle rows. Live and past dates are never touched. Pinned dates always win and replace scheduler rows. The axis is never the same as the previous day, and the least-used axis over a trailing window is preferred, so a new axis catches up. No category repeats within 60 days. A weekday difficulty pattern applies (default Mon easy → Sun hard). No shared tag with the previous 2 days. The seeded RNG makes results reproducible.

## 8. Ascent scene

- One world coordinate (altitude units). The camera target is derived from `chain.length`. A Framer Motion spring eases the camera. Each layer moves by `translate3d(0, cameraY × parallax, 0)` (far 0.15 → foreground 1.3) through MotionValues, so React doesn't re-render per frame.
- Zones are SVG groups placed at world heights. Only zones within ±1 screen of the camera are mounted. Ambient life (flickering windows, silhouettes, window washer, balcony gardener, office party, helicopter, birds, plane, hot air balloon, formation flock, stars, satellites, Earth's curve, planets, comet, nebulae) uses CSS keyframes on `transform`/`opacity` only. Offscreen groups are paused.
- The sky is one gradient element whose stops are interpolated from camera altitude (day blue → sunset → indigo → black).
- Character: the **Lantern sprite**, an original paper-lantern creature with stubby arms and a tuft. Its glow intensifies with altitude, which helps it read against the dark space zones. It cheers or boosts on accepted, wobbles on rejected, and settles gently at the end.
- `prefers-reduced-motion`: no parallax drift and no ambient loops. The camera cross-fades to the new height instead of travelling.
- Budget: no blur/filters on moving layers, ≤ ~300 animated nodes mounted, and Playwright perf checks with 4× CPU throttle on a mobile viewport.
- Mobile UI: scene full-bleed behind the overlay. The input uses `enterkeyhint="go"`, `autocapitalize="words"`, `autocorrect="off"` and `spellcheck=false`, never blurs on submit, and is positioned with `visualViewport` so it stays above the keyboard.

## 9. Routes

`/` today · `/puzzle/:number` (today's number plays; a past number shows "Archive coming soon"; a future number shows not found) · `/i/:code` · `/admin` (lazy, RLS-protected data) · `/auth/callback` · `/account`. `vercel.json` has an SPA rewrite.

## 10. Agents and workflow

Run `git init` and work on `main`. Each build agent works in its own worktree and branch (`agent/<name>`). I (lead) own contracts, merges, integration and the full test run at every gate.

| Phase | Work |
|---|---|
| 0 (lead) | Scaffold workspaces, tooling (TS, ESLint, Vitest, Playwright), `types.ts`, migration skeleton with tables and helper signatures, local Supabase (`supabase start`, Docker is installed). Commit. |
| A (parallel) | **Engine** (registry, 3 axes, validator, run reducer, scoring, share, altitude) · **Data** (Python bank build, upload, score-pairs) · **Scene** (frontend-design skill, driven by a mock RunEvent stream) · **Backend** (migrations, RLS, Edge Functions, triggers) · **Unit test agent** writes `tests/spec` from the spec only, in parallel |
| B | **App/UI** (game screen, results, auth UI, guest storage, friends panel, invites, routes) · **Admin agent** (once schema is merged) |
| Gates | After each "Order of work" step: merge → full suite (unit + spec + security + e2e) → **Review agent** on the merged diff → milestone summary to you. **Playthrough agent** from step 3 on, **Security agent** from step 5 on. A failure goes back to the owning build agent, then the test agent re-runs. |

**You'll need these only at deploy time:** a hosted Supabase project, a Google OAuth client, a Resend API key with a verified domain, a GitHub repo, a Vercel project and a domain. Everything else runs locally first. Auth emails land in local Mailpit, and Resend calls are stubbed unless `RESEND_API_KEY` is set.
