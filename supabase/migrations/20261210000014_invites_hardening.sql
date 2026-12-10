-- Ascend review fixes for send-invite / prepare_invite:
--   C1  existing-account path uses _invite_friend_request (recipient-only, never auto-accepts)
--   M1  also lock on the normalized email, so concurrent invites to one address can't race the 7-day rule
--   M2  only invites where an email was actually sent count toward the 7-day window (`emailed`)
--   M3  unconfirmed accounts are treated as "no account"
--   M11 rate-limit / dedupe key normalizes "+tags" (all domains) and dots (gmail.com / googlemail.com);
--       the email is still sent to the address as typed
-- `emailed` and `email_key` are NOT readable by the inviter (they would reveal whether the address
-- has an account or was invited recently).

alter table public.invites add column emailed boolean not null default false;
alter table public.invites add column email_key text;

-- Normalized key: lower-case; drop "+tag" from the local part; for gmail.com / googlemail.com also
-- drop dots and use gmail.com. Returns null for null input.
create or replace function public._invite_email_key(p_email text)
returns text language plpgsql immutable security definer set search_path = '' as $$
declare
  v text := lower(trim(coalesce(p_email, '')));
  v_local text;
  v_domain text;
  v_at int;
begin
  if v = '' then
    return null;
  end if;
  v_at := length(v) - strpos(reverse(v), '@') + 1; -- last '@'
  if strpos(v, '@') = 0 then
    return v;
  end if;
  v_local := substr(v, 1, v_at - 1);
  v_domain := substr(v, v_at + 1);
  if strpos(v_local, '+') > 0 then
    v_local := substr(v_local, 1, strpos(v_local, '+') - 1);
  end if;
  if v_domain in ('gmail.com', 'googlemail.com') then
    v_local := replace(v_local, '.', '');
    v_domain := 'gmail.com';
  end if;
  return v_local || '@' || v_domain;
end $$;

update public.invites set email_key = public._invite_email_key(email::text) where email is not null;
-- Existing rows: assume an email went out for 'sent' rows with an address (conservative for dedupe).
update public.invites set emailed = true where email is not null and status = 'sent';
create index invites_email_key_recent on public.invites (email_key, created_at desc) where emailed;

-- Inviter-visible columns only.
revoke select on public.invites from authenticated;
grant select (id, inviter_id, email, code, status, created_at, joined_user_id) on public.invites to authenticated;

-- prepare_invite(p_inviter, p_email) -> jsonb (service role only). Same contract as before:
--   { action: 'rate_limited' } | { action: 'skip' | 'friend_request' | 'email', username, code }
create or replace function public.prepare_invite(p_inviter uuid, p_email text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(trim(coalesce(p_email, '')));
  v_key text := public._invite_email_key(p_email);
  v_username text;
  v_code text;
  v_inviter_email text;
  v_target uuid;
begin
  select p.username::text, p.referral_code into v_username, v_code from public.profiles p where p.id = p_inviter;
  if v_code is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  if v_username is null then
    raise exception using errcode = 'ASU05', message = 'Choose a username first.';
  end if;

  -- Lock order: inviter, then address (every caller uses this order, so no deadlocks).
  perform pg_advisory_xact_lock(hashtextextended('invite:' || p_inviter::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('invite-email:' || coalesce(v_key, ''), 0));

  if (select count(*) from public.invites
      where inviter_id = p_inviter and email is not null and created_at > now() - interval '24 hours') >= 10 then
    return jsonb_build_object('action', 'rate_limited');
  end if;

  select u.email into v_inviter_email from auth.users u where u.id = p_inviter;
  -- Only CONFIRMED accounts count as existing accounts.
  select u.id into v_target from auth.users u
  where lower(u.email) = v_email and u.email_confirmed_at is not null
  limit 1;

  if v_target = p_inviter or public._invite_email_key(v_inviter_email) = v_key then
    insert into public.invites (inviter_id, email, email_key, code) values (p_inviter, v_email, v_key, v_code);
    return jsonb_build_object('action', 'skip', 'username', v_username, 'code', v_code);
  end if;

  if v_target is not null and exists (select 1 from public.profiles where id = v_target) then
    insert into public.invites (inviter_id, email, email_key, code) values (p_inviter, v_email, v_key, v_code);
    perform public._invite_friend_request(p_inviter, v_target);
    return jsonb_build_object('action', 'friend_request', 'username', v_username, 'code', v_code);
  end if;

  if exists (select 1 from public.invites
             where email_key = v_key and emailed and created_at > now() - interval '7 days') then
    insert into public.invites (inviter_id, email, email_key, code) values (p_inviter, v_email, v_key, v_code);
    return jsonb_build_object('action', 'skip', 'username', v_username, 'code', v_code);
  end if;

  insert into public.invites (inviter_id, email, email_key, code, emailed) values (p_inviter, v_email, v_key, v_code, true);
  return jsonb_build_object('action', 'email', 'username', v_username, 'code', v_code);
end $$;

revoke all on function public._invite_email_key(text) from public, anon, authenticated;
grant execute on function public._invite_email_key(text) to service_role;
