-- Ascend: privileges baseline, SQL helpers and RLS policies for every table.
--
-- Model:
--   * Table privileges are granted explicitly here (nothing relies on Supabase's default
--     "grant all to anon, authenticated"); RLS policies then restrict rows.
--   * Every write that needs business rules goes through a SECURITY DEFINER RPC or an Edge
--     Function using the service role. Clients never write results, stats, friendships,
--     invites, entitlements, puzzles or answer lists directly.
--   * Function EXECUTE grants live in one place: the allowlist in 20261210000010_grants.sql.
--
-- Conventions for helpers and RPCs: SECURITY DEFINER, `set search_path = ''`, fully qualified
-- names, STABLE where possible. They are owned by `postgres`, which owns the tables, so they
-- bypass RLS; each one enforces its own access rules.

-- ---------------------------------------------------------------- privileges baseline
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
-- (Postgres also grants EXECUTE on new functions to PUBLIC; 20261210000010_grants.sql revokes it
-- from every function in `public` and re-grants an explicit allowlist.)

-- Helpful indexes for the helpers below.
create index if not exists puzzles_category_idx on public.puzzles (category_id);
create index if not exists results_user_idx on public.results (user_id, created_at desc);
create index if not exists friend_requests_to_idx on public.friend_requests (to_id, status);
create index if not exists friend_requests_from_idx on public.friend_requests (from_id, created_at desc);
create index if not exists profiles_referred_by_idx on public.profiles (referred_by);

-- ---------------------------------------------------------------- live window
-- A puzzle is live while its date is between (now() at UTC - 12h)::date and (now() at UTC + 14h)::date.

create or replace function public.live_window_start()
returns date language sql stable security definer set search_path = '' as $$
  select ((now() at time zone 'utc') - interval '12 hours')::date
$$;

create or replace function public.live_window_end()
returns date language sql stable security definer set search_path = '' as $$
  select ((now() at time zone 'utc') + interval '14 hours')::date
$$;

create or replace function public.puzzle_is_live(d date)
returns boolean language sql stable security definer set search_path = '' as $$
  select d between public.live_window_start() and public.live_window_end()
$$;

-- ---------------------------------------------------------------- identity helpers

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select p.is_admin from public.profiles p where p.id = auth.uid()), false)
$$;

-- Not executable by clients (it takes an arbitrary uid); used inside other definer functions
-- and by the service role.
create or replace function public.has_entitlement(uid uuid, ent text)
returns boolean language sql stable security definer set search_path = '' as $$
  select uid is not null and exists (
    select 1 from public.user_entitlements e
    where e.user_id = uid and e.entitlement = ent and (e.expires_at is null or e.expires_at > now())
  )
$$;

create or replace function public.are_friends(a uuid, b uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select a is not null and b is not null and a <> b and exists (
    select 1 from public.friendships f where f.user_a = least(a, b) and f.user_b = greatest(a, b)
  )
$$;

create or replace function public.completed_daily(uid uuid, p_puzzle_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select uid is not null and exists (
    select 1 from public.results r where r.user_id = uid and r.puzzle_id = p_puzzle_id and r.mode = 'daily'
  )
$$;

-- ---------------------------------------------------------------- read-access helpers

-- live OR (past AND caller has 'archive') OR admin. Future (after the live window): admins only.
create or replace function public.can_read_puzzle_date(d date)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.puzzle_is_live(d)
      or (d < public.live_window_start() and public.has_entitlement(auth.uid(), 'archive'))
      or public.is_admin()
$$;

create or replace function public.can_read_puzzle(p_puzzle_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.puzzles p where p.id = p_puzzle_id and public.can_read_puzzle_date(p.date))
$$;

create or replace function public.can_read_category(p_category_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_admin() or exists (
    select 1 from public.puzzles p where p.category_id = p_category_id and public.can_read_puzzle_date(p.date)
  )
$$;

-- Used by the results policy: caller is a friend of `owner` and has finished that puzzle as daily.
create or replace function public.can_view_friend_result(owner uuid, p_puzzle_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.are_friends(auth.uid(), owner) and public.completed_daily(auth.uid(), p_puzzle_id)
$$;

-- ---------------------------------------------------------------- table grants + policies

-- app_settings: anyone may read the launch date. Writes: service role / SQL only.
grant select on public.app_settings to anon, authenticated;
create policy app_settings_read on public.app_settings for select to anon, authenticated using (true);

-- profiles: own row in full (admins: all rows). Users may update only `username`
-- (column privilege); stats, is_admin and referral fields change only via triggers/RPCs.
grant select on public.profiles to authenticated;
grant update (username) on public.profiles to authenticated;
create policy profiles_select_own on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- categories: readable if a readable puzzle uses it (or admin). Admins may edit name/tags/active.
grant select on public.categories to anon, authenticated;
grant update (name, tags, active) on public.categories to authenticated;
create policy categories_read on public.categories for select to anon, authenticated
  using (public.can_read_category(id));
create policy categories_admin_update on public.categories for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- answer_lists: same read rule. Writes: service role, or admin_resolve_rejection().
grant select on public.answer_lists to anon, authenticated;
create policy answer_lists_read on public.answer_lists for select to anon, authenticated
  using (public.can_read_category(category_id));

-- axes: admin read; admins may toggle `enabled`. Rows are synced by score-pairs (service role).
grant select on public.axes to authenticated;
grant update (enabled) on public.axes to authenticated;
create policy axes_admin_read on public.axes for select to authenticated using (public.is_admin());
create policy axes_admin_update on public.axes for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- category_axis_pairs: admin read only.
grant select on public.category_axis_pairs to authenticated;
create policy pairs_admin_read on public.category_axis_pairs for select to authenticated using (public.is_admin());

-- puzzles: can_read_puzzle. Writes: scheduler (service role) and admin_* RPCs only.
grant select on public.puzzles to anon, authenticated;
create policy puzzles_read on public.puzzles for select to anon, authenticated
  using (public.can_read_puzzle_date(date));

-- pinned_puzzles: admin read; writes via admin_pin()/admin_unpin().
grant select on public.pinned_puzzles to authenticated;
create policy pinned_admin_read on public.pinned_puzzles for select to authenticated using (public.is_admin());

-- scheduler_config: admin read/update.
grant select on public.scheduler_config to authenticated;
grant update (config, updated_at) on public.scheduler_config to authenticated;
create policy scheduler_config_admin_read on public.scheduler_config for select to authenticated using (public.is_admin());
create policy scheduler_config_admin_update on public.scheduler_config for update to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- scheduler_runs: admin read.
grant select on public.scheduler_runs to authenticated;
create policy scheduler_runs_admin_read on public.scheduler_runs for select to authenticated using (public.is_admin());

-- results: own rows; a friend's DAILY row only once the caller has completed that puzzle as daily.
-- No insert/update/delete for clients: submit-result (service role) is the only writer.
grant select on public.results to authenticated;
create policy results_select_own on public.results for select to authenticated
  using (user_id = auth.uid());
create policy results_select_friend_daily on public.results for select to authenticated
  using (mode = 'daily' and public.can_view_friend_result(user_id, puzzle_id));

-- puzzle_stats: admin read. Writes: results trigger and record_guest_play().
grant select on public.puzzle_stats to authenticated;
create policy puzzle_stats_admin_read on public.puzzle_stats for select to authenticated using (public.is_admin());

-- friend_requests: either party may read. Writes via send/respond/cancel RPCs.
grant select on public.friend_requests to authenticated;
create policy friend_requests_party_read on public.friend_requests for select to authenticated
  using (from_id = auth.uid() or to_id = auth.uid());

-- friendships: either party may read. Writes via RPCs / referral trigger.
grant select on public.friendships to authenticated;
create policy friendships_party_read on public.friendships for select to authenticated
  using (user_a = auth.uid() or user_b = auth.uid());

-- invites: inviter may read own rows. Writes: send-invite (service role) and the sign-up trigger.
grant select on public.invites to authenticated;
create policy invites_inviter_read on public.invites for select to authenticated
  using (inviter_id = auth.uid());

-- rejected_answers: admin read. Writes: log_rejection() and admin_resolve_rejection().
grant select on public.rejected_answers to authenticated;
create policy rejected_admin_read on public.rejected_answers for select to authenticated using (public.is_admin());

-- user_entitlements: own rows. Writes: service role only (payments seam).
grant select on public.user_entitlements to authenticated;
create policy entitlements_select_own on public.user_entitlements for select to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------- profile_public
-- id + username of the caller, their friends, and users with a pending request to/from them.
-- (Deliberately NOT every user: no enumeration of accounts. Friend requests are sent by exact
-- username through send_friend_request().) Runs with the view owner's rights; the WHERE clause
-- is the access rule.
create or replace view public.profile_public with (security_barrier = true) as
  select p.id, p.username
  from public.profiles p
  where auth.uid() is not null and (
    p.id = auth.uid()
    or exists (select 1 from public.friendships f
               where (f.user_a = auth.uid() and f.user_b = p.id) or (f.user_b = auth.uid() and f.user_a = p.id))
    or exists (select 1 from public.friend_requests r
               where r.status = 'pending'
                 and ((r.from_id = auth.uid() and r.to_id = p.id) or (r.to_id = auth.uid() and r.from_id = p.id)))
  );
revoke all on public.profile_public from anon, authenticated;
grant select on public.profile_public to authenticated;
