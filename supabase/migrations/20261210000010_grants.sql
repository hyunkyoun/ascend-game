-- Ascend: the function EXECUTE allowlist (the single place to audit what clients can call).
--
-- 1. Revoke EXECUTE on every non-extension function in `public` from PUBLIC, anon and authenticated.
-- 2. Grant back exactly the client-facing RPCs below.
-- Everything else (internal _helpers, trigger functions, has_entitlement, are_friends,
-- completed_daily, prepare_invite, scheduler_apply, claim_guest_streak, grant_entitlement,
-- revoke_entitlement, invoke_schedule_puzzles) is callable only by service_role / postgres.
--
-- Future migrations that add client-facing functions must add a GRANT here-style in their own
-- file (and revoke from PUBLIC), because Postgres grants EXECUTE to PUBLIC by default.

do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to service_role', f.sig);
  end loop;
end $$;

-- Used inside RLS policies, so the querying roles need EXECUTE. Each only reveals facts about the
-- caller (or the clock).
grant execute on function public.live_window_start() to anon, authenticated;
grant execute on function public.live_window_end() to anon, authenticated;
grant execute on function public.puzzle_is_live(date) to anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.can_read_puzzle_date(date) to anon, authenticated;
grant execute on function public.can_read_puzzle(uuid) to anon, authenticated;
grant execute on function public.can_read_category(text) to anon, authenticated;
grant execute on function public.can_view_friend_result(uuid, uuid) to authenticated;

-- Anyone (guests included)
grant execute on function public.get_today_puzzles() to anon, authenticated;
grant execute on function public.get_puzzle_by_number(int) to anon, authenticated;
grant execute on function public.get_answer_list(uuid) to anon, authenticated;
grant execute on function public.log_rejection(uuid, text, text, text, text) to anon, authenticated;
grant execute on function public.record_guest_play(uuid, int, int) to anon, authenticated;
grant execute on function public.lookup_referrer(text) to anon, authenticated;

-- Signed-in users
grant execute on function public.set_username(text) to authenticated;
grant execute on function public.claim_referral(text) to authenticated;
grant execute on function public.my_referral_count() to authenticated;
grant execute on function public.my_entitlements() to authenticated;
grant execute on function public.send_friend_request(text) to authenticated;
grant execute on function public.respond_friend_request(uuid, boolean) to authenticated;
grant execute on function public.cancel_friend_request(uuid) to authenticated;
grant execute on function public.remove_friend(uuid) to authenticated;
grant execute on function public.list_friends() to authenticated;
grant execute on function public.list_friend_requests() to authenticated;
grant execute on function public.friends_today(uuid) to authenticated;
grant execute on function public.friend_history(uuid, int) to authenticated;

-- Admins (each checks is_admin() inside)
grant execute on function public.admin_upcoming(int) to authenticated;
grant execute on function public.admin_set_puzzle(date, text, text) to authenticated;
grant execute on function public.admin_veto(date) to authenticated;
grant execute on function public.admin_pin(date, text, text, text) to authenticated;
grant execute on function public.admin_unpin(date) to authenticated;
grant execute on function public.admin_rejections(int, int, boolean) to authenticated;
grant execute on function public.admin_resolve_rejection(bigint, text, jsonb, text) to authenticated;
grant execute on function public.admin_puzzle_stats(date, date) to authenticated;
