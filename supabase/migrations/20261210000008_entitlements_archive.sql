-- Ascend: entitlements (archive groundwork). No payment code: see docs/PAYMENTS.md.
-- Reading: users select their own user_entitlements rows (RLS); can_read_puzzle_date() grants
-- past puzzles to holders of an unexpired 'archive' entitlement; get_puzzle_by_number() returns
-- status 'locked' for past puzzles otherwise.

-- grant_entitlement(): service role only (payments webhook, admin scripts, referral rewards).
-- Idempotent on (source, external_ref) when external_ref is given: a repeated webhook delivery
-- returns the existing row instead of inserting a duplicate. Returns the row as jsonb plus
-- `created` (false when it already existed).
create or replace function public.grant_entitlement(
  p_user uuid, p_entitlement text, p_source text, p_expires_at timestamptz default null, p_external_ref text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  e public.user_entitlements%rowtype;
  v_created boolean := true;
begin
  insert into public.user_entitlements (user_id, entitlement, source, expires_at, external_ref)
  values (p_user, p_entitlement, p_source, p_expires_at, p_external_ref)
  on conflict (source, external_ref) do nothing
  returning * into e;
  if e.id is null then
    v_created := false;
    select * into e from public.user_entitlements where source = p_source and external_ref = p_external_ref;
  end if;
  return to_jsonb(e) || jsonb_build_object('created', v_created);
end $$;

-- revoke_entitlement(): service role only (refunds / chargebacks). Expires matching rows now.
-- Returns the number of rows changed.
create or replace function public.revoke_entitlement(p_source text, p_external_ref text)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare
  v_count int;
begin
  update public.user_entitlements set expires_at = now()
  where source = p_source and external_ref = p_external_ref and (expires_at is null or expires_at > now());
  get diagnostics v_count = row_count;
  return v_count;
end $$;

-- my_entitlements() -> active entitlement names for the caller, e.g. {archive}.
create or replace function public.my_entitlements()
returns text[] language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct e.entitlement order by e.entitlement), '{}')
  from public.user_entitlements e
  where auth.uid() is not null and e.user_id = auth.uid() and (e.expires_at is null or e.expires_at > now())
$$;
