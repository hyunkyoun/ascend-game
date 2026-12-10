-- Ascend review fix I5: scheduler vs admin races.
--   * scheduler_apply and every admin schedule write (admin_set_puzzle / admin_veto / admin_pin /
--     admin_unpin) take the same transaction-scoped advisory lock, so they serialize.
--   * scheduler_apply re-checks everything the scheduler read earlier, inside the lock:
--       - a non-pinned row is written only into an empty date or over an existing source='scheduler'
--         row, and never onto a date that is now pinned;
--       - a pinned row is written only if that exact pin still exists;
--       - a (date, category, axis) that has been vetoed is skipped.
--     Skipped rows are recorded as warnings in scheduler_runs.

create or replace function public._schedule_lock()
returns void language sql volatile security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('ascend:schedule', 0))
$$;

create or replace function public.admin_set_puzzle(p_date date, p_category_id text, p_axis_id text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_band text;
  v_number int;
begin
  perform public._require_admin();
  perform public._schedule_lock();
  perform public._require_editable_date(p_date);
  v_band := public._check_pair(p_category_id, p_axis_id);
  v_number := public._puzzle_number(p_date);
  delete from public.pinned_puzzles where date = p_date;
  insert into public.puzzles (number, date, category_id, axis_id, band, source)
  values (v_number, p_date, p_category_id, p_axis_id, v_band, 'admin')
  on conflict (date) do update set
    number = excluded.number, category_id = excluded.category_id, axis_id = excluded.axis_id,
    band = excluded.band, source = 'admin';
  return public._puzzle_json(p_date);
end $$;

create or replace function public.admin_veto(p_date date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  p public.puzzles%rowtype;
begin
  perform public._require_admin();
  perform public._schedule_lock();
  perform public._require_editable_date(p_date);
  select * into p from public.puzzles where date = p_date;
  if found then
    insert into public.puzzle_vetoes (date, category_id, axis_id, created_by)
    values (p_date, p.category_id, p.axis_id, auth.uid());
    delete from public.puzzles where id = p.id;
  end if;
  delete from public.pinned_puzzles where date = p_date;
  return jsonb_build_object('deleted', p.id is not null);
end $$;

create or replace function public.admin_pin(p_date date, p_category_id text, p_axis_id text, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_band text;
  v_number int;
begin
  perform public._require_admin();
  perform public._schedule_lock();
  perform public._require_editable_date(p_date);
  v_band := public._check_pair(p_category_id, p_axis_id);
  v_number := public._puzzle_number(p_date);
  insert into public.pinned_puzzles (date, category_id, axis_id, note, created_by)
  values (p_date, p_category_id, p_axis_id, left(p_note, 500), auth.uid())
  on conflict (date) do update set
    category_id = excluded.category_id, axis_id = excluded.axis_id, note = excluded.note,
    created_by = excluded.created_by, created_at = now();
  insert into public.puzzles (number, date, category_id, axis_id, band, source)
  values (v_number, p_date, p_category_id, p_axis_id, v_band, 'pinned')
  on conflict (date) do update set
    number = excluded.number, category_id = excluded.category_id, axis_id = excluded.axis_id,
    band = excluded.band, source = 'pinned';
  return public._puzzle_json(p_date);
end $$;

create or replace function public.admin_unpin(p_date date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_found boolean;
begin
  perform public._require_admin();
  perform public._schedule_lock();
  perform public._require_editable_date(p_date);
  delete from public.pinned_puzzles where date = p_date;
  v_found := found;
  delete from public.puzzles where date = p_date and source = 'pinned';
  return jsonb_build_object('unpinned', v_found);
end $$;

create or replace function public.scheduler_apply(p_upserts jsonb, p_warnings jsonb default '[]'::jsonb)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb;
  v_date date;
  v_cat text;
  v_axis text;
  v_source text;
  v_n int;
  v_count int := 0;
  v_skipped jsonb := '[]'::jsonb;
begin
  perform public._schedule_lock();
  for r in select * from jsonb_array_elements(coalesce(p_upserts, '[]'::jsonb)) loop
    v_date := (r ->> 'date')::date;
    v_cat := r ->> 'categoryId';
    v_axis := r ->> 'axisId';
    v_source := coalesce(r ->> 'source', 'scheduler');

    if v_date <= public.live_window_end() then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: live or past date'));
      continue;
    end if;

    if v_source = 'pinned' then
      if not exists (select 1 from public.pinned_puzzles
                     where date = v_date and category_id = v_cat and axis_id = v_axis) then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: pin changed'));
        continue;
      end if;
      insert into public.puzzles (number, date, category_id, axis_id, band, source)
      values ((r ->> 'number')::int, v_date, v_cat, v_axis, r ->> 'band', 'pinned')
      on conflict (date) do update set
        number = excluded.number, category_id = excluded.category_id, axis_id = excluded.axis_id,
        band = excluded.band, source = 'pinned';
      get diagnostics v_n = row_count;
      v_count := v_count + v_n;
      continue;
    end if;

    if exists (select 1 from public.puzzle_vetoes where date = v_date and category_id = v_cat and axis_id = v_axis) then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: vetoed'));
      continue;
    end if;
    if exists (select 1 from public.pinned_puzzles where date = v_date) then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: date is pinned'));
      continue;
    end if;

    insert into public.puzzles (number, date, category_id, axis_id, band, source)
    values ((r ->> 'number')::int, v_date, v_cat, v_axis, r ->> 'band', 'scheduler')
    on conflict (date) do update set
      number = excluded.number, category_id = excluded.category_id, axis_id = excluded.axis_id,
      band = excluded.band, source = 'scheduler'
    where public.puzzles.source = 'scheduler';
    get diagnostics v_n = row_count;
    if v_n = 0 then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: set by an admin'));
    end if;
    v_count := v_count + v_n;
  end loop;
  insert into public.scheduler_runs (inserted, warnings)
  values (v_count, coalesce(p_warnings, '[]'::jsonb) || v_skipped);
  return v_count;
end $$;

revoke all on function public._schedule_lock() from public, anon, authenticated;
grant execute on function public._schedule_lock() to service_role;
