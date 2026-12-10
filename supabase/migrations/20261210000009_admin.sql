-- Ascend: admin review of rejected answers and puzzle stats.

-- admin_rejections(p_limit default 50 (1..500), p_offset default 0, p_only_unreviewed default true)
-- Most frequent first.
create or replace function public.admin_rejections(p_limit int default 50, p_offset int default 0, p_only_unreviewed boolean default true)
returns table (id bigint, puzzle_id uuid, puzzle_number int, puzzle_date date, category_id text, category_name text,
               axis_id text, normalized text, reason text, example_input text, prev_form text, count int,
               first_seen timestamptz, last_seen timestamptz, reviewed boolean, resolution text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public._require_admin();
  return query
    select r.id, r.puzzle_id, p.number, p.date, r.category_id, c.name, r.axis_id, r.normalized, r.reason,
           r.example_input, r.prev_form, r.count, r.first_seen, r.last_seen, r.reviewed, r.resolution
    from public.rejected_answers r
    join public.puzzles p on p.id = r.puzzle_id
    join public.categories c on c.id = r.category_id
    where (not coalesce(p_only_unreviewed, true) or not r.reviewed)
    order by r.count desc, r.last_seen desc, r.id
    limit least(greatest(coalesce(p_limit, 50), 1), 500)
    offset greatest(coalesce(p_offset, 0), 0);
end $$;

-- admin_resolve_rejection(p_id, p_action, p_item default null, p_alias_for_item_id default null)
--   'added_item':  p_item = Item JSON ({ id, name, aliases?, plurals?, year?, ... }); appended to the
--                  category's answer list (id must be new).
--   'added_alias': p_alias_for_item_id = existing item id; the alias is p_item->>'alias' if given,
--                  otherwise the rejection's example_input (trimmed). Skipped if already a name/alias.
--   'ignored':     no list change.
-- List changes bump answer_lists.version, categories.version and categories.item_count.
-- Marks this rejection and every other unreviewed rejection with the same category + normalized
-- text as reviewed with this resolution. Returns { resolved, changed, item_count, version }.
-- Note: the list change applies to the category everywhere, including a live puzzle using it
-- (submit-result replays against the current list).
create or replace function public.admin_resolve_rejection(
  p_id bigint, p_action text, p_item jsonb default null, p_alias_for_item_id text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.rejected_answers%rowtype;
  v_items jsonb;
  v_idx int;
  v_elem jsonb;
  v_alias text;
  v_item jsonb;
  v_changed boolean := false;
  v_resolved int;
  v_version int;
begin
  perform public._require_admin();
  if p_action is null or p_action not in ('added_item', 'added_alias', 'ignored') then
    raise exception using errcode = 'ASD05', message = 'Action must be added_item, added_alias or ignored.';
  end if;
  select * into r from public.rejected_answers where id = p_id for update;
  if not found then
    raise exception using errcode = 'ASD05', message = 'Rejection not found.';
  end if;

  if p_action in ('added_item', 'added_alias') then
    select items into v_items from public.answer_lists where category_id = r.category_id for update;
    if v_items is null then
      raise exception using errcode = 'ASD03', message = 'That category has no answer list.';
    end if;
  end if;

  if p_action = 'added_item' then
    if p_item is null or jsonb_typeof(p_item) <> 'object'
       or jsonb_typeof(p_item -> 'id') is distinct from 'string' or length(trim(p_item ->> 'id')) not between 1 and 100
       or jsonb_typeof(p_item -> 'name') is distinct from 'string' or length(trim(p_item ->> 'name')) not between 1 and 200
       or (p_item ? 'aliases' and jsonb_typeof(p_item -> 'aliases') <> 'array')
       or (p_item ? 'plurals' and jsonb_typeof(p_item -> 'plurals') <> 'array')
       or (p_item ? 'year' and jsonb_typeof(p_item -> 'year') <> 'number')
       or length(p_item::text) > 4000 then
      raise exception using errcode = 'ASD06',
        message = 'Item must have a string id and name; aliases/plurals must be arrays; year a number.';
    end if;
    if exists (select 1 from jsonb_array_elements(v_items) e where e ->> 'id' = trim(p_item ->> 'id')) then
      raise exception using errcode = 'ASD06', message = 'An item with that id already exists.';
    end if;
    v_item := p_item || jsonb_build_object('id', trim(p_item ->> 'id'), 'name', trim(p_item ->> 'name'),
                                           'aliases', coalesce(p_item -> 'aliases', '[]'::jsonb));
    v_items := v_items || jsonb_build_array(v_item);
    v_changed := true;
  elsif p_action = 'added_alias' then
    if p_alias_for_item_id is null then
      raise exception using errcode = 'ASD07', message = 'Pick the item this alias belongs to.';
    end if;
    select (e.ord - 1)::int, e.val into v_idx, v_elem
    from jsonb_array_elements(v_items) with ordinality as e(val, ord)
    where e.val ->> 'id' = p_alias_for_item_id limit 1;
    if v_idx is null then
      raise exception using errcode = 'ASD07', message = 'No item with that id in this category.';
    end if;
    v_alias := left(trim(coalesce(p_item ->> 'alias', r.example_input)), 200);
    if v_alias = '' then
      raise exception using errcode = 'ASD07', message = 'The alias is empty.';
    end if;
    if lower(v_elem ->> 'name') <> lower(v_alias) and not exists (
         select 1 from jsonb_array_elements_text(coalesce(v_elem -> 'aliases', '[]'::jsonb)) a where lower(a) = lower(v_alias)) then
      v_items := jsonb_set(v_items, array[v_idx::text, 'aliases'],
                           coalesce(v_elem -> 'aliases', '[]'::jsonb) || to_jsonb(v_alias), true);
      v_changed := true;
    end if;
  end if;

  if v_changed then
    update public.answer_lists set items = v_items, version = version + 1, updated_at = now()
    where category_id = r.category_id
    returning version into v_version;
    update public.categories set item_count = jsonb_array_length(v_items), version = version + 1, updated_at = now()
    where id = r.category_id;
  else
    select version into v_version from public.answer_lists where category_id = r.category_id;
  end if;

  update public.rejected_answers set reviewed = true, resolution = p_action
  where id = r.id or (category_id = r.category_id and normalized = r.normalized and not reviewed);
  get diagnostics v_resolved = row_count;

  return jsonb_build_object(
    'resolved', v_resolved, 'changed', v_changed, 'version', v_version,
    'item_count', (select item_count from public.categories where id = r.category_id));
end $$;

-- admin_puzzle_stats(p_from default live_window_start - 30, p_to default live_window_end), max 400 days.
create or replace function public.admin_puzzle_stats(p_from date default null, p_to date default null)
returns table (puzzle_id uuid, number int, date date, category_id text, category_name text, axis_id text, band text,
               source text, plays int, account_plays int, guest_plays int, avg_altitude numeric, avg_score numeric,
               rejections bigint, distinct_rejections bigint)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_to date := coalesce(p_to, public.live_window_end());
  v_from date := coalesce(p_from, public.live_window_start() - 30);
begin
  perform public._require_admin();
  if v_to - v_from > 400 then
    v_from := v_to - 400;
  end if;
  return query
    select p.id, p.number, p.date, p.category_id, c.name, p.axis_id, p.band, p.source,
           coalesce(s.plays, 0), coalesce(s.account_plays, 0), coalesce(s.plays - s.account_plays, 0),
           case when coalesce(s.plays, 0) > 0 then round(s.sum_altitude::numeric / s.plays, 2) end,
           case when coalesce(s.plays, 0) > 0 then round(s.sum_score::numeric / s.plays, 1) end,
           coalesce((select sum(ra.count) from public.rejected_answers ra where ra.puzzle_id = p.id), 0)::bigint,
           (select count(*) from public.rejected_answers ra where ra.puzzle_id = p.id)
    from public.puzzles p
    join public.categories c on c.id = p.category_id
    left join public.puzzle_stats s on s.puzzle_id = p.id
    where p.date between v_from and v_to
    order by p.date desc;
end $$;
