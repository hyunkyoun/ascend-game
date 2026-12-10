-- Ascend review fix I1(b): keep every version of every answer list, so submit-result can replay a run
-- against the list the client actually played (a mid-day admin edit must not invalidate honest runs).
--
-- * answer_list_versions(category_id, version, items, created_at) gets a row for every version.
-- * Any change to answer_lists.items (admin_resolve_rejection, upload-bank, SQL) bumps `version`
--   automatically if the writer didn't, and records the new version. Versions only grow.
-- * get_answer_list(p_puzzle_id) now returns { items, version }.

create table public.answer_list_versions (
  category_id text not null references public.categories (id) on delete cascade,
  version int not null,
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  created_at timestamptz not null default now(),
  primary key (category_id, version)
);
alter table public.answer_list_versions enable row level security;
revoke all on public.answer_list_versions from anon, authenticated;
grant select on public.answer_list_versions to authenticated;
grant all on public.answer_list_versions to service_role;
create policy answer_list_versions_admin_read on public.answer_list_versions for select to authenticated
  using (public.is_admin());

-- BEFORE UPDATE: a content change must move the version forward.
create or replace function public._answer_lists_bump_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.items is distinct from old.items and new.version <= old.version then
    new.version := old.version + 1;
  end if;
  if new.version < old.version then
    raise exception using errcode = 'ASD08', message = 'answer_lists.version can only increase.';
  end if;
  if new.items is distinct from old.items then
    new.updated_at := now();
  end if;
  return new;
end $$;

drop trigger if exists answer_lists_bump_version on public.answer_lists;
create trigger answer_lists_bump_version
  before update on public.answer_lists
  for each row execute function public._answer_lists_bump_version();

-- AFTER INSERT/UPDATE: record the version (idempotent).
create or replace function public._answer_lists_record_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.answer_list_versions (category_id, version, items)
  values (new.category_id, new.version, new.items)
  on conflict (category_id, version) do update set items = excluded.items;
  return new;
end $$;

drop trigger if exists answer_lists_record_version on public.answer_lists;
create trigger answer_lists_record_version
  after insert or update on public.answer_lists
  for each row execute function public._answer_lists_record_version();

-- Backfill the current lists.
insert into public.answer_list_versions (category_id, version, items)
select category_id, version, items from public.answer_lists
on conflict do nothing;

-- Keep categories.version / item_count in step with list content changes made outside
-- admin_resolve_rejection (which already updates them).
create or replace function public._answer_lists_sync_category()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.categories set item_count = jsonb_array_length(new.items), updated_at = now()
  where id = new.category_id and item_count is distinct from jsonb_array_length(new.items);
  return new;
end $$;

drop trigger if exists answer_lists_sync_category on public.answer_lists;
create trigger answer_lists_sync_category
  after insert or update of items on public.answer_lists
  for each row execute function public._answer_lists_sync_category();

-- get_answer_list(p_puzzle_id) -> { items: Item[], version: int }. Error ASP01 if not readable.
create or replace function public.get_answer_list(p_puzzle_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  if not public.can_read_puzzle(p_puzzle_id) then
    raise exception using errcode = 'ASP01', message = 'That puzzle is not available.';
  end if;
  select jsonb_build_object('items', a.items, 'version', a.version) into v
  from public.puzzles p join public.answer_lists a on a.category_id = p.category_id
  where p.id = p_puzzle_id;
  if v is null then
    raise exception using errcode = 'ASP01', message = 'That puzzle is not available.';
  end if;
  return v;
end $$;

revoke all on function public._answer_lists_bump_version() from public, anon, authenticated;
revoke all on function public._answer_lists_record_version() from public, anon, authenticated;
revoke all on function public._answer_lists_sync_category() from public, anon, authenticated;
