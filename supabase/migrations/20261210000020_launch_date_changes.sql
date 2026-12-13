-- Launch date changes before launch.
--
-- Puzzle numbers are days since app_settings.launch_date, plus 1. Moving the launch date after
-- puzzles were scheduled used to break every later scheduler run: the new numbers collided with
-- the old ones (e.g. a new #2 while 2 January still held #2) and the unique check rejected the run.
--
-- 1. puzzles.number stays unique, but is checked at commit, so a run (or a renumber) can shift
--    numbers that overlap.
-- 2. Changing launch_date renumbers the scheduled puzzles in the same statement, and drops the
--    puzzles and pins dated before the new launch.
-- 3. Changes that can't work are refused with a clear message:
--    ASD08: a puzzle has already gone live (numbers, streaks and stats depend on it);
--    ASD09: the new launch day has already started somewhere (UTC+14), so puzzle #1 could never
--           be scheduled for it: a day's puzzle is locked once that day has started anywhere.
--    seed.sql sets `ascend.seeding = on` to put a local test launch date in the past.

alter table public.puzzles drop constraint puzzles_number_key;
alter table public.puzzles add constraint puzzles_number_key unique (number) deferrable initially deferred;

create or replace function public._launch_date_guard()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.launch_date is not distinct from old.launch_date then
    return new;
  end if;
  if coalesce(current_setting('ascend.seeding', true), '') = 'on' then
    return new;
  end if;
  if exists (select 1 from public.puzzles where date <= public.live_window_end()) then
    raise exception using errcode = 'ASD08',
      message = 'A puzzle has already gone live, so the launch date can''t change.';
  end if;
  if new.launch_date <= public.live_window_end() then
    raise exception using errcode = 'ASD09',
      message = format(
        'The launch date must be %s or later: a day''s puzzle is locked once that day has started anywhere in the world.',
        public.live_window_end() + 1);
  end if;
  return new;
end $$;

create or replace function public._launch_date_renumber()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.launch_date is not distinct from old.launch_date then
    return null;
  end if;
  -- Nothing is live (the guard checked), so these are all future puzzles nobody has played.
  delete from public.puzzles where date < new.launch_date and date > public.live_window_end();
  delete from public.pinned_puzzles where date < new.launch_date;
  update public.puzzles
  set number = (date - new.launch_date) + 1
  where date >= new.launch_date and number <> (date - new.launch_date) + 1;
  return null;
end $$;

revoke all on function public._launch_date_guard() from public, anon, authenticated;
revoke all on function public._launch_date_renumber() from public, anon, authenticated;

create trigger app_settings_launch_guard
  before update of launch_date on public.app_settings
  for each row execute function public._launch_date_guard();

create trigger app_settings_launch_renumber
  after update of launch_date on public.app_settings
  for each row execute function public._launch_date_renumber();
