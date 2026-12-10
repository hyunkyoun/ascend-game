-- Ascend: scheduler support, admin schedule RPCs, and the daily pg_cron job.
-- Invariant: live and past puzzles are never modified. Every write here checks
-- date > live_window_end().

-- ---------------------------------------------------------------- defaults
insert into public.scheduler_config (id, config) values (true, '{
  "horizonDays": 30,
  "categoryCooldownDays": 60,
  "tagCooldownDays": 2,
  "axisBalanceWindowDays": 90,
  "weekdayBands": ["hard", "easy", "easy", "medium", "medium", "hard", "hard"],
  "playable": { "minMaxChainCommon": 15, "maxMaxChain": 400, "minCommonCount": 20 }
}'::jsonb) on conflict (id) do nothing;

-- Production launch date (puzzle #1). Change it with SQL before launch if needed; it must match
-- VITE_LAUNCH_DATE in the web app. seed.sql overrides it for local dev.
insert into public.app_settings (id, launch_date) values (true, date '2027-01-01') on conflict (id) do nothing;

-- ---------------------------------------------------------------- vetoes
-- A veto removes a future puzzle; the schedule-puzzles function will not put the same
-- (category, axis) back on that date.
create table public.puzzle_vetoes (
  id bigint generated always as identity primary key,
  date date not null,
  category_id text not null,
  axis_id text not null,
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index puzzle_vetoes_date_idx on public.puzzle_vetoes (date);
alter table public.puzzle_vetoes enable row level security;
revoke all on public.puzzle_vetoes from anon, authenticated;
grant select on public.puzzle_vetoes to authenticated;
create policy puzzle_vetoes_admin_read on public.puzzle_vetoes for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------- internal helpers

create or replace function public._require_admin()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception using errcode = 'ASA03', message = 'Admins only.';
  end if;
end $$;

create or replace function public._require_editable_date(p_date date)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if p_date is null or p_date <= public.live_window_end() then
    raise exception using errcode = 'ASD01',
      message = 'Live and past puzzles can''t be changed. Pick a date after ' || public.live_window_end()::text || '.';
  end if;
end $$;

create or replace function public._puzzle_number(p_date date)
returns int language plpgsql stable security definer set search_path = '' as $$
declare
  v_launch date;
begin
  select launch_date into v_launch from public.app_settings where id;
  if v_launch is null or p_date < v_launch then
    raise exception using errcode = 'ASD02', message = 'That date is before launch.';
  end if;
  return (p_date - v_launch) + 1;
end $$;

-- Validates a (category, axis) choice and returns its band ('medium' if the pair was never scored).
create or replace function public._check_pair(p_category_id text, p_axis_id text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_fields text[];
  v_required text[];
  v_band text;
begin
  select available_fields into v_fields from public.categories where id = p_category_id;
  if not found then
    raise exception using errcode = 'ASD03', message = 'Unknown category.';
  end if;
  select required_fields into v_required from public.axes where id = p_axis_id;
  if not found then
    raise exception using errcode = 'ASD03', message = 'Unknown axis.';
  end if;
  if not (v_required <@ v_fields) then
    raise exception using errcode = 'ASD04', message = 'That axis needs data this category doesn''t have.';
  end if;
  if not exists (select 1 from public.answer_lists where category_id = p_category_id) then
    raise exception using errcode = 'ASD03', message = 'That category has no answer list.';
  end if;
  select band into v_band from public.category_axis_pairs where category_id = p_category_id and axis_id = p_axis_id;
  return coalesce(v_band, 'medium');
end $$;

create or replace function public._puzzle_json(p_date date)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', p.id, 'number', p.number, 'date', p.date, 'category_id', p.category_id,
                            'axis_id', p.axis_id, 'band', p.band, 'source', p.source)
  from public.puzzles p where p.date = p_date
$$;

-- ---------------------------------------------------------------- admin RPCs

-- admin_upcoming(p_days default 30, 1..120): one row per date from the start of the live window
-- to live_window_end() + p_days. Empty dates have null puzzle fields.
create or replace function public.admin_upcoming(p_days int default 30)
returns table (date date, number int, puzzle_id uuid, category_id text, category_name text, axis_id text,
               band text, source text, pinned boolean, pin_note text, live boolean, editable boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public._require_admin();
  return query
    select d.d::date, p.number, p.id, p.category_id, c.name, p.axis_id, p.band, p.source,
           (pp.date is not null), pp.note, public.puzzle_is_live(d.d::date), (d.d::date > public.live_window_end())
    from generate_series(public.live_window_start()::timestamp,
                         (public.live_window_end() + least(greatest(coalesce(p_days, 30), 1), 120))::timestamp,
                         interval '1 day') as d(d)
    left join public.puzzles p on p.date = d.d::date
    left join public.categories c on c.id = p.category_id
    left join public.pinned_puzzles pp on pp.date = d.d::date
    order by 1;
end $$;

-- admin_set_puzzle(date, category, axis): set/replace the puzzle on a future date (source 'admin').
-- Also removes a pin on that date (the admin's explicit choice supersedes it). Returns the puzzle.
create or replace function public.admin_set_puzzle(p_date date, p_category_id text, p_axis_id text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_band text;
  v_number int;
begin
  perform public._require_admin();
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

-- admin_veto(date): delete a future puzzle (and any pin) so the scheduler refills the date with a
-- different (category, axis). Returns { deleted: boolean }.
create or replace function public.admin_veto(p_date date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  p public.puzzles%rowtype;
begin
  perform public._require_admin();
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

-- admin_pin(date, category, axis, note): pin a future date. Applied to puzzles immediately
-- (source 'pinned'); the scheduler always keeps pins. Returns the puzzle.
create or replace function public.admin_pin(p_date date, p_category_id text, p_axis_id text, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_band text;
  v_number int;
begin
  perform public._require_admin();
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

-- admin_unpin(date): remove a pin; the pinned puzzle row is deleted so the scheduler refills it.
-- Returns { unpinned: boolean }.
create or replace function public.admin_unpin(p_date date)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_found boolean;
begin
  perform public._require_admin();
  perform public._require_editable_date(p_date);
  delete from public.pinned_puzzles where date = p_date;
  v_found := found;
  delete from public.puzzles where date = p_date and source = 'pinned';
  return jsonb_build_object('unpinned', v_found);
end $$;

-- ---------------------------------------------------------------- scheduler apply (service role)
-- scheduler_apply(upserts ScheduledPuzzle[] as jsonb, warnings jsonb) -> rows written.
-- Skips any row dated in or before the live window (defence in depth), records a scheduler_runs row.
create or replace function public.scheduler_apply(p_upserts jsonb, p_warnings jsonb default '[]'::jsonb)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  r jsonb;
  v_date date;
  v_count int := 0;
  v_skipped jsonb := '[]'::jsonb;
begin
  for r in select * from jsonb_array_elements(coalesce(p_upserts, '[]'::jsonb)) loop
    v_date := (r ->> 'date')::date;
    if v_date <= public.live_window_end() then
      v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('date', v_date, 'reason', 'Skipped: live or past date'));
      continue;
    end if;
    insert into public.puzzles (number, date, category_id, axis_id, band, source)
    values ((r ->> 'number')::int, v_date, r ->> 'categoryId', r ->> 'axisId', r ->> 'band', coalesce(r ->> 'source', 'scheduler'))
    on conflict (date) do update set
      number = excluded.number, category_id = excluded.category_id, axis_id = excluded.axis_id,
      band = excluded.band, source = excluded.source;
    v_count := v_count + 1;
  end loop;
  insert into public.scheduler_runs (inserted, warnings)
  values (v_count, coalesce(p_warnings, '[]'::jsonb) || v_skipped);
  return v_count;
end $$;

-- ---------------------------------------------------------------- daily cron job
-- Secrets live in Supabase Vault (see supabase/README.md):
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--   select vault.create_secret('<same value as the SCHEDULER_SECRET function secret>', 'scheduler_secret');
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create or replace function public.invoke_schedule_puzzles()
returns bigint language plpgsql volatile security definer set search_path = '' as $$
declare
  v_url text;
  v_secret text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'project_url' limit 1;
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'scheduler_secret' limit 1;
  if v_url is null or v_secret is null then
    raise warning 'invoke_schedule_puzzles: vault secrets project_url / scheduler_secret are not set';
    return null;
  end if;
  return net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/schedule-puzzles',
    body := jsonb_build_object('source', 'cron'),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-scheduler-secret', v_secret),
    timeout_milliseconds := 60000
  );
end $$;

select cron.schedule('schedule-puzzles-daily', '5 0 * * *', 'select public.invoke_schedule_puzzles()');
