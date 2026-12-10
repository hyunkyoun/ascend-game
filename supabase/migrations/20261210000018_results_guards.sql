-- Ascend review fixes M4 + M5.
--
-- M4: results can only be inserted for the right window, whoever inserts them:
--       daily   -> the puzzle's date is in the live window (puzzle_is_live)
--       archive -> the puzzle's date is before the live window
--     Error ASX02. Seeding/backfill from a direct `postgres` session (never PostgREST, which
--     connects as `authenticator`) may opt out with: select set_config('ascend.backfill', 'on', false);
-- M5: claim_guest_streak (service role, called by submit-result) only honours a guest streak when
--     the user's stored result for that puzzle is a DAILY result for a puzzle that is live right
--     now, and the profile has exactly that one game. The claimed values are client-supplied
--     (localStorage) and are capped at the puzzle number; see docs/API.md.

create or replace function public._results_window_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_date date;
begin
  if session_user = 'postgres' and coalesce(current_setting('ascend.backfill', true), '') = 'on' then
    return new;
  end if;
  select date into v_date from public.puzzles where id = new.puzzle_id;
  if v_date is null then
    raise exception using errcode = 'ASX02', message = 'That puzzle does not exist.';
  end if;
  if new.mode = 'daily' and not public.puzzle_is_live(v_date) then
    raise exception using errcode = 'ASX02', message = 'That puzzle is not live, so it can''t be played as a daily.';
  end if;
  if new.mode = 'archive' and v_date >= public.live_window_start() then
    raise exception using errcode = 'ASX02', message = 'That puzzle is not in the archive yet.';
  end if;
  return new;
end $$;

drop trigger if exists results_window_guard on public.results;
create trigger results_window_guard
  before insert on public.results
  for each row execute function public._results_window_guard();

create or replace function public.claim_guest_streak(p_user uuid, p_puzzle_id uuid, p_streak int, p_max_streak int)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_number int;
  v_date date;
begin
  select number, date into v_number, v_date from public.puzzles where id = p_puzzle_id;
  if v_number is null or not public.puzzle_is_live(v_date) then
    return;
  end if;
  if not exists (select 1 from public.results
                 where user_id = p_user and puzzle_id = p_puzzle_id and mode = 'daily') then
    return;
  end if;
  update public.profiles p set
    streak = greatest(p.streak, least(greatest(coalesce(p_streak, 0), 0), v_number)),
    max_streak = greatest(p.max_streak,
                          least(greatest(coalesce(p_max_streak, 0), 0), v_number),
                          least(greatest(coalesce(p_streak, 0), 0), v_number))
  where p.id = p_user and p.games_played = 1 and p.last_daily_number = v_number;
end $$;

revoke all on function public._results_window_guard() from public, anon, authenticated;
revoke all on function public.claim_guest_streak(uuid, uuid, int, int) from public, anon, authenticated;
grant execute on function public.claim_guest_streak(uuid, uuid, int, int) to service_role;
