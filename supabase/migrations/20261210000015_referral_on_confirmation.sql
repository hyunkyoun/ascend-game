-- Ascend review fix M3: a referral (referred_by, referral friendship, invite marked joined) is applied
-- only once the new account's email is confirmed:
--   * at sign-up if the user is already confirmed (OAuth, or local dev with auto-confirm);
--   * otherwise when auth.users.email_confirmed_at goes from null to a value.
-- The code comes from raw_user_meta_data.referral_code (set by signUp options.data). OAuth users,
-- who can't pass metadata, use claim_referral() (which now also requires a confirmed email).
-- Invites are matched to the new user by the normalized email key (see 0014).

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
    where inviter_id = v_referrer and status = 'sent' and email_key = public._invite_email_key(p_email)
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

create or replace function public._apply_signup_referral(p_user uuid, p_meta jsonb, p_email text)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := nullif(trim(coalesce(p_meta ->> 'referral_code', '')), '');
begin
  if v_ref is null then
    return;
  end if;
  begin
    perform public._apply_referral(p_user, v_ref, p_email);
  exception when others then
    raise warning 'referral failed for %: %', p_user, sqlerrm; -- never block sign-up / confirmation
  end;
end $$;

-- Sign-up: create the profile; apply the referral only if the user is already confirmed.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_username text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'username', '')), '');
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
    loop
      v_code := public._new_referral_code();
      exit when not exists (select 1 from public.profiles where referral_code = v_code);
    end loop;
    insert into public.profiles (id, username, referral_code) values (new.id, null, v_code);
  end;

  if new.email_confirmed_at is not null then
    perform public._apply_signup_referral(new.id, new.raw_user_meta_data, new.email);
  end if;
  return new;
end $$;

-- Email confirmation: apply the pending referral.
create or replace function public.handle_user_confirmed()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null then
    perform public._apply_signup_referral(new.id, new.raw_user_meta_data, new.email);
  end if;
  return new;
end $$;

drop trigger if exists on_auth_user_confirmed on auth.users;
create trigger on_auth_user_confirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.handle_user_confirmed();

-- claim_referral: additionally requires a confirmed email (ASR05).
create or replace function public.claim_referral(p_code text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_created timestamptz;
  v_confirmed timestamptz;
  v_email text;
  v_status text;
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  select u.created_at, u.email_confirmed_at, u.email into v_created, v_confirmed, v_email from auth.users u where u.id = v_uid;
  if exists (select 1 from public.profiles where id = v_uid and referred_by is not null) then
    raise exception using errcode = 'ASR02', message = 'This account already has a referral.';
  end if;
  if v_created is null or v_created < now() - interval '24 hours' then
    raise exception using errcode = 'ASR03', message = 'Referral links can only be claimed by new accounts.';
  end if;
  if v_confirmed is null then
    raise exception using errcode = 'ASR05', message = 'Confirm your email address first.';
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

revoke all on function public._apply_signup_referral(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.handle_user_confirmed() from public, anon, authenticated;
grant execute on function public._apply_signup_referral(uuid, jsonb, text) to service_role;
