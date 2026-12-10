-- Ascend: profiles, sign-up trigger, usernames and referral claims.
-- citext note: with `search_path = ''` the citext `=` operator (in whichever schema the extension
-- lives) is not visible, so comparisons use lower(col::text) = lower(value), backed by expression
-- indexes below.
-- Error convention for RPCs: RAISE with a custom SQLSTATE (documented in docs/API.md) and a
-- friendly message. PostgREST returns { code, message, details, hint } with HTTP 400.

create index if not exists profiles_username_lower_idx on public.profiles (lower(username::text));
create index if not exists invites_email_lower_idx on public.invites (lower(email::text), created_at desc) where email is not null;

-- ---------------------------------------------------------------- helpers

-- 10 chars from a-z2-9 (34 symbols, ~50.9 bits), rejection-sampled from gen_random_bytes so
-- there is no modulo bias.
create or replace function public._new_referral_code()
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  alphabet constant text := 'abcdefghijklmnopqrstuvwxyz23456789';
  code text := '';
  bytes bytea;
  b int;
  i int;
begin
  while length(code) < 10 loop
    bytes := extensions.gen_random_bytes(16);
    for i in 0 .. 15 loop
      b := get_byte(bytes, i);
      if b < 238 and length(code) < 10 then -- 238 = 34 * 7
        code := code || substr(alphabet, (b % 34) + 1, 1);
      end if;
    end loop;
  end loop;
  return code;
end $$;

create or replace function public._username_reserved(name text)
returns boolean language sql immutable security definer set search_path = '' as $$
  select lower(name) = any (array[
    'admin', 'administrator', 'ascend', 'support', 'help', 'root', 'system', 'moderator', 'mod',
    'staff', 'official', 'null', 'undefined', 'anonymous', 'guest', 'me', 'you', 'everyone',
    'nobody', 'owner', 'security', 'team'
  ])
$$;

-- Raises a friendly error if `name` is not an acceptable username.
create or replace function public._check_username(name text)
returns void language plpgsql immutable security definer set search_path = '' as $$
begin
  if name is null or name !~ '^[A-Za-z0-9_]{3,20}$' then
    raise exception using errcode = 'ASU01',
      message = 'Usernames are 3-20 characters: letters, numbers and underscores only.';
  end if;
  if public._username_reserved(name) then
    raise exception using errcode = 'ASU03', message = 'That username is reserved. Please pick another.';
  end if;
end $$;

-- Applies a referral for a (new) user. Never raises; returns a status:
--   'ok' | 'invalid' (no such code) | 'self' | 'already' (already referred).
-- Sets referred_by, creates the friendship (source 'referral'), accepts any pending friend request
-- between the two, and marks the inviter's most recent matching email invite as joined
-- (or records a link-only invite row with status 'joined').
create or replace function public._apply_referral(p_user uuid, p_code text, p_email text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_code text := lower(trim(coalesce(p_code, '')));
  v_referrer uuid;
  v_invite uuid;
begin
  if v_code !~ '^[a-z2-9]{10}$' then
    return 'invalid';
  end if;
  select id into v_referrer from public.profiles where referral_code = v_code;
  if v_referrer is null then
    return 'invalid';
  end if;
  if v_referrer = p_user then
    return 'self';
  end if;

  update public.profiles set referred_by = v_referrer where id = p_user and referred_by is null;
  if not found then
    return 'already';
  end if;

  insert into public.friendships (user_a, user_b, source)
  values (least(p_user, v_referrer), greatest(p_user, v_referrer), 'referral')
  on conflict do nothing;

  update public.friend_requests set status = 'accepted', responded_at = now()
  where status = 'pending'
    and ((from_id = p_user and to_id = v_referrer) or (from_id = v_referrer and to_id = p_user));

  if p_email is not null then
    select id into v_invite from public.invites
    where inviter_id = v_referrer and status = 'sent' and lower(email::text) = lower(p_email)
    order by created_at desc limit 1;
  end if;
  if v_invite is not null then
    update public.invites set status = 'joined', joined_user_id = p_user where id = v_invite;
  else
    insert into public.invites (inviter_id, email, code, status, joined_user_id)
    values (v_referrer, null, v_code, 'joined', p_user);
  end if;
  return 'ok';
end $$;

-- ---------------------------------------------------------------- sign-up trigger

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_username text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'username', '')), '');
  v_ref text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'referral_code', '')), '');
  v_code text;
begin
  if v_username is not null and (
       v_username !~ '^[A-Za-z0-9_]{3,20}$'
       or public._username_reserved(v_username)
       or exists (select 1 from public.profiles where lower(username::text) = lower(v_username))) then
    v_username := null; -- the client prompts for a username later
  end if;

  loop
    v_code := public._new_referral_code();
    exit when not exists (select 1 from public.profiles where referral_code = v_code);
  end loop;

  begin
    insert into public.profiles (id, username, referral_code) values (new.id, v_username, v_code);
  exception when unique_violation then
    -- Username taken in a race (or, astronomically unlikely, a code collision): retry without it.
    loop
      v_code := public._new_referral_code();
      exit when not exists (select 1 from public.profiles where referral_code = v_code);
    end loop;
    insert into public.profiles (id, username, referral_code) values (new.id, null, v_code);
  end;

  if v_ref is not null then
    begin
      perform public._apply_referral(new.id, v_ref, new.email);
    exception when others then
      raise warning 'handle_new_user: referral failed for %: %', new.id, sqlerrm; -- never block sign-up
    end;
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------- username guard
-- Direct `update profiles set username = ...` is allowed by column privilege; this trigger applies
-- the same rules as set_username() (format is also enforced by the table's CHECK constraint).
create or replace function public._profiles_username_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.username is distinct from old.username and new.username is not null then
    perform public._check_username(new.username::text);
  end if;
  return new;
end $$;

drop trigger if exists profiles_username_guard on public.profiles;
create trigger profiles_username_guard
  before update of username on public.profiles
  for each row execute function public._profiles_username_guard();

-- ---------------------------------------------------------------- RPCs

-- set_username(p_name) -> the stored username.
-- Errors: ASA01 not signed in, ASU01 invalid format, ASU03 reserved, ASU02 taken.
create or replace function public.set_username(p_name text)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  perform public._check_username(v_name);
  if exists (select 1 from public.profiles where lower(username::text) = lower(v_name) and id <> v_uid) then
    raise exception using errcode = 'ASU02', message = 'That username is taken. Please pick another.';
  end if;
  begin
    update public.profiles set username = v_name where id = v_uid;
  exception when unique_violation then
    raise exception using errcode = 'ASU02', message = 'That username is taken. Please pick another.';
  end;
  if not found then
    raise exception using errcode = 'ASA01', message = 'Profile not found. Please sign in again.';
  end if;
  return v_name;
end $$;

-- lookup_referrer(p_code) -> the referrer's username, or null. Callable by anyone.
create or replace function public.lookup_referrer(p_code text)
returns text language sql stable security definer set search_path = '' as $$
  select p.username::text from public.profiles p
  where lower(trim(coalesce(p_code, ''))) ~ '^[a-z2-9]{10}$'
    and p.referral_code = lower(trim(p_code))
$$;

-- claim_referral(p_code) for OAuth sign-ups (where sign-up metadata can't carry the code).
-- Only once per account, only within 24 hours of account creation, never self-referral.
-- Returns { ok: true, referrer: <username or null> }.
-- Errors: ASA01 not signed in, ASR01 invalid code, ASR02 already referred, ASR03 too late, ASR04 self.
create or replace function public.claim_referral(p_code text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_created timestamptz;
  v_email text;
  v_status text;
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  select u.created_at, u.email into v_created, v_email from auth.users u where u.id = v_uid;
  if exists (select 1 from public.profiles where id = v_uid and referred_by is not null) then
    raise exception using errcode = 'ASR02', message = 'This account already has a referral.';
  end if;
  if v_created is null or v_created < now() - interval '24 hours' then
    raise exception using errcode = 'ASR03', message = 'Referral links can only be claimed by new accounts.';
  end if;
  v_status := public._apply_referral(v_uid, p_code, v_email);
  if v_status = 'invalid' then
    raise exception using errcode = 'ASR01', message = 'That invite link is not valid.';
  elsif v_status = 'self' then
    raise exception using errcode = 'ASR04', message = 'You can''t use your own invite link.';
  elsif v_status = 'already' then
    raise exception using errcode = 'ASR02', message = 'This account already has a referral.';
  end if;
  return jsonb_build_object(
    'ok', true,
    'referrer', (select r.username::text from public.profiles me join public.profiles r on r.id = me.referred_by where me.id = v_uid)
  );
end $$;

-- my_referral_count() -> number of accounts the caller referred (groundwork for rewards).
create or replace function public.my_referral_count()
returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.profiles where auth.uid() is not null and referred_by = auth.uid()
$$;
