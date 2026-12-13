-- Launch date changes (migration 0020). One DO block: it ends by raising LAUNCH_TEST_OK, so every
-- change it makes (deleting puzzles, moving the launch date) is rolled back and the shared local
-- database is left as it was. Any other error is a failure.
do $$
declare
  d0 date := public.live_window_end() + 5;
  v_numbers int[];
  v_dates date[];
  v_cat text;
  v_axis text;
begin
  select category_id, axis_id into v_cat, v_axis from public.puzzles order by date limit 1;
  if v_cat is null then
    raise exception 'LAUNCH_TEST_FAIL: needs the seeded puzzles';
  end if;

  -- 1. A puzzle is live: the launch date can't move.
  begin
    update public.app_settings set launch_date = launch_date - 1 where id;
    raise exception 'LAUNCH_TEST_FAIL: launch date moved while a puzzle is live';
  exception when sqlstate 'ASD08' then null;
  end;

  -- 2. A fresh pre-launch world: six scheduled puzzles and one pin from d0.
  delete from public.puzzles;
  delete from public.pinned_puzzles;
  update public.app_settings set launch_date = d0 where id;
  insert into public.puzzles (number, date, category_id, axis_id, band)
  select g + 1, d0 + g, v_cat, v_axis, 'medium' from generate_series(0, 5) g;
  insert into public.pinned_puzzles (date, category_id, axis_id) values (d0 + 1, v_cat, v_axis);
  execute 'set constraints all immediate';
  execute 'set constraints all deferred';

  -- 3. A launch day that has already started somewhere is refused.
  begin
    update public.app_settings set launch_date = public.live_window_end() where id;
    raise exception 'LAUNCH_TEST_FAIL: a locked launch day was accepted';
  exception when sqlstate 'ASD09' then null;
  end;

  -- 4. Earlier launch: every puzzle moves up two numbers (overlapping, so the check is deferred).
  update public.app_settings set launch_date = d0 - 2 where id;
  execute 'set constraints all immediate';
  execute 'set constraints all deferred';
  select array_agg(number order by date) into v_numbers from public.puzzles;
  if v_numbers is distinct from array[3, 4, 5, 6, 7, 8] then
    raise exception 'LAUNCH_TEST_FAIL: earlier launch gave numbers %', v_numbers;
  end if;

  -- 5. Later launch: puzzles and pins before it go, the rest renumber from #1.
  update public.app_settings set launch_date = d0 + 2 where id;
  execute 'set constraints all immediate';
  execute 'set constraints all deferred';
  select array_agg(number order by date), array_agg(date order by date) into v_numbers, v_dates from public.puzzles;
  if v_numbers is distinct from array[1, 2, 3, 4] or v_dates[1] <> d0 + 2 then
    raise exception 'LAUNCH_TEST_FAIL: later launch gave numbers % from %', v_numbers, v_dates[1];
  end if;
  if exists (select 1 from public.pinned_puzzles where date < d0 + 2) then
    raise exception 'LAUNCH_TEST_FAIL: a pin before launch survived';
  end if;

  -- 6. The scheduler path: numbers that overlap within one transaction are fine until commit.
  update public.puzzles set number = number + 1;
  execute 'set constraints all immediate';
  execute 'set constraints all deferred';

  -- 7. Duplicates are still caught.
  begin
    update public.puzzles set number = 1;
    execute 'set constraints all immediate';
    raise exception 'LAUNCH_TEST_FAIL: duplicate puzzle numbers accepted';
  exception when unique_violation then null;
  end;
  execute 'set constraints all deferred';

  -- 8. seed.sql can still put a local launch date in the past.
  perform set_config('ascend.seeding', 'on', true);
  update public.app_settings set launch_date = current_date - 30 where id;
  perform set_config('ascend.seeding', 'off', true);

  raise exception 'LAUNCH_TEST_OK';
end $$;
