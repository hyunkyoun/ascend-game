-- Ascend: results triggers (streaks, stats), puzzle access RPCs, rejection log, guest plays.

-- ---------------------------------------------------------------- results trigger
-- Daily results only: games_played, best_score, streak (consecutive puzzle numbers via
-- last_daily_number; 1 after a gap), max_streak and puzzle_stats. Archive results change nothing.
create or replace function public._on_result_inserted()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_number int;
begin
  if new.mode <> 'daily' then
    return new;
  end if;
  select number into v_number from public.puzzles where id = new.puzzle_id;

  update public.profiles p set
    games_played = p.games_played + 1,
    best_score = greatest(p.best_score, new.score),
    streak = case
      when p.last_daily_number is null then 1
      when v_number = p.last_daily_number + 1 then p.streak + 1
      when v_number <= p.last_daily_number then p.streak -- an older live puzzle: no change
      else 1
    end,
    last_daily_number = greatest(coalesce(p.last_daily_number, v_number), v_number)
  where p.id = new.user_id;

  update public.profiles set max_streak = greatest(max_streak, streak) where id = new.user_id;

  insert into public.puzzle_stats as s (puzzle_id, plays, account_plays, sum_altitude, sum_score, updated_at)
  values (new.puzzle_id, 1, 1, new.altitude, new.score, now())
  on conflict (puzzle_id) do update set
    plays = s.plays + 1,
    account_plays = s.account_plays + 1,
    sum_altitude = s.sum_altitude + excluded.sum_altitude,
    sum_score = s.sum_score + excluded.sum_score,
    updated_at = now();
  return new;
end $$;

drop trigger if exists results_after_insert on public.results;
create trigger results_after_insert
  after insert on public.results
  for each row execute function public._on_result_inserted();

-- Results are immutable once written (even for the service role, except deletes by cascade).
create or replace function public._results_immutable()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  raise exception using errcode = 'ASX01', message = 'Results cannot be modified.';
end $$;

drop trigger if exists results_no_update on public.results;
create trigger results_no_update
  before update on public.results
  for each row execute function public._results_immutable();

-- Guest -> account streak migration (service role only, called by submit-result in claim mode
-- right after inserting the account's FIRST daily result). The guest streak is capped at the
-- claimed puzzle's number (= days since launch + 1).
create or replace function public.claim_guest_streak(p_user uuid, p_puzzle_id uuid, p_streak int, p_max_streak int)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_number int;
begin
  select number into v_number from public.puzzles where id = p_puzzle_id;
  if v_number is null then
    return;
  end if;
  update public.profiles p set
    streak = greatest(p.streak, least(greatest(coalesce(p_streak, 0), 0), v_number)),
    max_streak = greatest(p.max_streak,
                          least(greatest(coalesce(p_max_streak, 0), 0), v_number),
                          least(greatest(coalesce(p_streak, 0), 0), v_number))
  where p.id = p_user and p.games_played = 1 and p.last_daily_number = v_number;
end $$;

-- ---------------------------------------------------------------- puzzle access RPCs

create or replace function public._category_meta(p_category_id text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', c.id, 'name', c.name, 'item_count', c.item_count,
    'available_fields', to_jsonb(c.available_fields), 'tags', to_jsonb(c.tags))
  from public.categories c where c.id = p_category_id
$$;

-- get_today_puzzles(): the live puzzles (2, briefly 3), oldest first. The client picks the one
-- whose date equals its local date. Callable by anyone.
create or replace function public.get_today_puzzles()
returns table (id uuid, number int, date date, axis_id text, category jsonb)
language sql stable security definer set search_path = '' as $$
  select p.id, p.number, p.date, p.axis_id, public._category_meta(p.category_id)
  from public.puzzles p
  where p.date between public.live_window_start() and public.live_window_end()
  order by p.date
$$;

-- get_puzzle_by_number(n) -> jsonb:
--   { status: 'ok', mode: 'daily'|'archive', puzzle: { id, number, date, axis_id, category } }
--   { status: 'locked' }     past puzzle, caller lacks the 'archive' entitlement
--   { status: 'not_found' }  no such puzzle, or it's in the future (admins see future puzzles)
create or replace function public.get_puzzle_by_number(n int)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  p public.puzzles%rowtype;
begin
  select * into p from public.puzzles where number = n;
  if not found then
    return jsonb_build_object('status', 'not_found');
  end if;
  if not public.can_read_puzzle_date(p.date) then
    if p.date < public.live_window_start() then
      return jsonb_build_object('status', 'locked');
    end if;
    return jsonb_build_object('status', 'not_found');
  end if;
  return jsonb_build_object(
    'status', 'ok',
    'mode', case when public.puzzle_is_live(p.date) then 'daily' else 'archive' end,
    'puzzle', jsonb_build_object('id', p.id, 'number', p.number, 'date', p.date, 'axis_id', p.axis_id,
                                 'category', public._category_meta(p.category_id)));
end $$;

-- get_answer_list(p_puzzle_id) -> the category's Item[] (jsonb array).
-- Error ASP01 if the puzzle doesn't exist or the caller may not read it.
create or replace function public.get_answer_list(p_puzzle_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_items jsonb;
begin
  if not public.can_read_puzzle(p_puzzle_id) then
    raise exception using errcode = 'ASP01', message = 'That puzzle is not available.';
  end if;
  select a.items into v_items
  from public.puzzles p join public.answer_lists a on a.category_id = p.category_id
  where p.id = p_puzzle_id;
  if v_items is null then
    raise exception using errcode = 'ASP01', message = 'That puzzle is not available.';
  end if;
  return v_items;
end $$;

-- ---------------------------------------------------------------- rejection log
-- log_rejection(): anon + authenticated, live puzzles only, upserts a counter row.
-- Silently ignores bad input (never errors, so the game never blocks on it).
-- Caps: input/normalized/prev_form at 100 chars; at most 5000 distinct rows per puzzle
-- (after that only existing rows are incremented), so spam cannot grow the table without bound.
create or replace function public.log_rejection(
  p_puzzle_id uuid, p_input text, p_normalized text, p_reason text, p_prev_form text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_input text := left(regexp_replace(trim(coalesce(p_input, '')), '[[:cntrl:]]', '', 'g'), 100);
  v_norm text := left(regexp_replace(trim(coalesce(p_normalized, '')), '[[:cntrl:]]', '', 'g'), 100);
  v_prev text := nullif(left(regexp_replace(trim(coalesce(p_prev_form, '')), '[[:cntrl:]]', '', 'g'), 100), '');
  p public.puzzles%rowtype;
begin
  if v_input = '' or v_norm = '' or p_reason is null or p_reason not in ('unknown', 'rule', 'duplicate') then
    return;
  end if;
  select * into p from public.puzzles where id = p_puzzle_id;
  if not found or not public.puzzle_is_live(p.date) then
    return;
  end if;

  update public.rejected_answers set count = count + 1, last_seen = now()
  where puzzle_id = p.id and normalized = v_norm and reason = p_reason;
  if found then
    return;
  end if;
  if (select count(*) from public.rejected_answers where puzzle_id = p.id) >= 5000 then
    return;
  end if;
  insert into public.rejected_answers (puzzle_id, category_id, axis_id, normalized, reason, example_input, prev_form)
  values (p.id, p.category_id, p.axis_id, v_norm, p_reason, v_input, v_prev)
  on conflict (puzzle_id, normalized, reason)
  do update set count = public.rejected_answers.count + 1, last_seen = now();
end $$;

-- ---------------------------------------------------------------- guest plays
-- record_guest_play(): anon (and signed-in users playing before their result is stored) feed
-- puzzle_stats for live puzzles. Sanity caps: altitude 0..500 and score <= the maximum possible
-- for that altitude (every answer tight at x3 with the speed bonus). Out-of-range calls are ignored.
create or replace function public.record_guest_play(p_puzzle_id uuid, p_score int, p_altitude int)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_date date;
begin
  if p_score is null or p_altitude is null or p_altitude < 0 or p_altitude > 500 or p_score < 0
     or p_score > 275 * p_altitude + 5 * p_altitude * greatest(p_altitude - 1, 0) then
    return;
  end if;
  select date into v_date from public.puzzles where id = p_puzzle_id;
  if v_date is null or not public.puzzle_is_live(v_date) then
    return;
  end if;
  insert into public.puzzle_stats as s (puzzle_id, plays, sum_altitude, sum_score, updated_at)
  values (p_puzzle_id, 1, p_altitude, p_score, now())
  on conflict (puzzle_id) do update set
    plays = s.plays + 1,
    sum_altitude = s.sum_altitude + excluded.sum_altitude,
    sum_score = s.sum_score + excluded.sum_score,
    updated_at = now();
end $$;
