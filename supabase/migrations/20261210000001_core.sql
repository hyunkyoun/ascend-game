-- Ascend core schema (FROZEN contract: tables, columns, constraints).
-- RLS is enabled on every table here with NO policies (deny by default).
-- Policies, helper functions, RPCs and triggers come in later migrations (backend agent).

create extension if not exists citext;
create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- settings
create table public.app_settings (
  id boolean primary key default true check (id), -- singleton
  launch_date date not null,                      -- puzzle #1
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- profiles
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username citext unique check (username ~ '^[A-Za-z0-9_]{3,20}$'), -- null until chosen (OAuth sign-ups)
  referral_code text not null unique check (referral_code ~ '^[a-z2-9]{10}$'),
  referred_by uuid references public.profiles (id) on delete set null,
  is_admin boolean not null default false,
  streak int not null default 0,
  max_streak int not null default 0,
  games_played int not null default 0,
  best_score int not null default 0,
  last_daily_number int,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- category bank
create table public.categories (
  id text primary key check (id ~ '^[a-z0-9-]+$'),
  name text not null,
  item_count int not null check (item_count >= 0),
  available_fields text[] not null default '{}',
  tags text[] not null default '{}',
  active boolean not null default true,
  version int not null default 1,
  updated_at timestamptz not null default now()
);

create table public.answer_lists (
  category_id text primary key references public.categories (id) on delete cascade,
  items jsonb not null check (jsonb_typeof(items) = 'array'), -- Item[]
  version int not null default 1,
  updated_at timestamptz not null default now()
);

create table public.axes (
  id text primary key,
  name text not null,
  required_fields text[] not null default '{}',
  enabled boolean not null default true,
  registered_at timestamptz not null default now()
);

create table public.category_axis_pairs (
  category_id text not null references public.categories (id) on delete cascade,
  axis_id text not null references public.axes (id) on delete cascade,
  playable boolean not null,
  difficulty real not null check (difficulty between 0 and 1),
  band text not null check (band in ('easy', 'medium', 'hard')),
  stats jsonb not null default '{}', -- DifficultyStats
  scored_at timestamptz not null default now(),
  primary key (category_id, axis_id)
);

-- ---------------------------------------------------------------- puzzles
create table public.puzzles (
  id uuid primary key default gen_random_uuid(),
  number int not null unique check (number >= 1),
  date date not null unique,
  category_id text not null references public.categories (id),
  axis_id text not null references public.axes (id),
  band text not null check (band in ('easy', 'medium', 'hard')),
  source text not null default 'scheduler' check (source in ('scheduler', 'pinned', 'admin')),
  created_at timestamptz not null default now()
);

create table public.pinned_puzzles (
  date date primary key,
  category_id text not null references public.categories (id),
  axis_id text not null references public.axes (id),
  note text,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);

create table public.scheduler_config (
  id boolean primary key default true check (id), -- singleton
  config jsonb not null,                           -- SchedulerConfig (packages/scheduler)
  updated_at timestamptz not null default now()
);

create table public.scheduler_runs (
  id bigint generated always as identity primary key,
  ran_at timestamptz not null default now(),
  inserted int not null default 0,
  warnings jsonb not null default '[]'
);

-- ---------------------------------------------------------------- results
create table public.results (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  puzzle_id uuid not null references public.puzzles (id) on delete cascade,
  mode text not null check (mode in ('daily', 'archive')),
  score int not null check (score >= 0),
  altitude int not null check (altitude >= 0),
  best_combo int not null default 0 check (best_combo >= 0), -- longest tight streak
  chain jsonb not null,    -- ChainEntry[]
  attempts jsonb not null, -- Attempt[]
  started_at timestamptz not null,
  ended_at timestamptz not null,
  created_at timestamptz not null default now()
);
create unique index results_one_daily_per_puzzle on public.results (user_id, puzzle_id) where mode = 'daily';
create index results_puzzle_idx on public.results (puzzle_id) where mode = 'daily';

create table public.puzzle_stats (
  puzzle_id uuid primary key references public.puzzles (id) on delete cascade,
  plays int not null default 0,          -- daily plays: accounts + guests
  account_plays int not null default 0,
  sum_altitude bigint not null default 0,
  sum_score bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- friends
create table public.friend_requests (
  id uuid primary key default gen_random_uuid(),
  from_id uuid not null references public.profiles (id) on delete cascade,
  to_id uuid not null references public.profiles (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  check (from_id <> to_id)
);
create unique index friend_requests_one_pending on public.friend_requests (least(from_id, to_id), greatest(from_id, to_id)) where status = 'pending';

create table public.friendships (
  user_a uuid not null references public.profiles (id) on delete cascade,
  user_b uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  source text not null default 'request' check (source in ('request', 'referral')),
  primary key (user_a, user_b),
  check (user_a < user_b)
);
create index friendships_b_idx on public.friendships (user_b);

-- ---------------------------------------------------------------- invites & referrals
create table public.invites (
  id uuid primary key default gen_random_uuid(),
  inviter_id uuid not null references public.profiles (id) on delete cascade,
  email citext,           -- null for link-only referrals
  code text not null,     -- the inviter's referral_code at send time
  status text not null default 'sent' check (status in ('sent', 'joined')),
  created_at timestamptz not null default now(),
  joined_user_id uuid references public.profiles (id) on delete set null
);
create index invites_inviter_recent on public.invites (inviter_id, created_at desc);
create index invites_email_recent on public.invites (email, created_at desc) where email is not null;

-- ---------------------------------------------------------------- rejected answers log
create table public.rejected_answers (
  id bigint generated always as identity primary key,
  puzzle_id uuid not null references public.puzzles (id) on delete cascade,
  category_id text not null references public.categories (id) on delete cascade,
  axis_id text not null,
  normalized text not null,
  reason text not null check (reason in ('unknown', 'rule', 'duplicate')),
  example_input text not null,
  prev_form text,
  count int not null default 1,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  reviewed boolean not null default false,
  resolution text check (resolution in ('added_item', 'added_alias', 'ignored')),
  unique (puzzle_id, normalized, reason)
);

-- ---------------------------------------------------------------- entitlements (archive groundwork)
create table public.user_entitlements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  entitlement text not null check (entitlement in ('archive')),
  source text not null check (source in ('purchase', 'referral', 'admin', 'promo')),
  expires_at timestamptz, -- null = never
  external_ref text,      -- e.g. payment provider id, for idempotent webhooks
  created_at timestamptz not null default now(),
  unique (source, external_ref)
);
create index user_entitlements_user_idx on public.user_entitlements (user_id, entitlement);

-- ---------------------------------------------------------------- RLS on, deny by default
alter table public.app_settings enable row level security;
alter table public.profiles enable row level security;
alter table public.categories enable row level security;
alter table public.answer_lists enable row level security;
alter table public.axes enable row level security;
alter table public.category_axis_pairs enable row level security;
alter table public.puzzles enable row level security;
alter table public.pinned_puzzles enable row level security;
alter table public.scheduler_config enable row level security;
alter table public.scheduler_runs enable row level security;
alter table public.results enable row level security;
alter table public.puzzle_stats enable row level security;
alter table public.friend_requests enable row level security;
alter table public.friendships enable row level security;
alter table public.invites enable row level security;
alter table public.rejected_answers enable row level security;
alter table public.user_entitlements enable row level security;
