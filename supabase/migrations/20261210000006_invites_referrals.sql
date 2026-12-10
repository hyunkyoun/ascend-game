-- Ascend: email invites (used by the send-invite Edge Function with the service role).

-- prepare_invite(p_inviter, p_email) -> jsonb, atomically (per-inviter advisory lock):
--   { action: 'rate_limited' }                       10 accepted invites in the last 24h; nothing recorded
--   { action: 'skip', username, code }               own address, or this address was invited (by anyone)
--                                                    in the last 7 days; recorded, no email
--   { action: 'friend_request', username, code }     address belongs to an account; a friend request was
--                                                    created unless already friends/pending; recorded, no email
--   { action: 'email', username, code }              recorded; the caller sends the email
-- Raises ASU05 if the inviter has no username yet (the email shows it).
-- Service role only.
create or replace function public.prepare_invite(p_inviter uuid, p_email text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email public.citext := lower(trim(coalesce(p_email, '')))::public.citext;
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

  perform pg_advisory_xact_lock(hashtextextended('invite:' || p_inviter::text, 0));

  if (select count(*) from public.invites
      where inviter_id = p_inviter and email is not null and created_at > now() - interval '24 hours') >= 10 then
    return jsonb_build_object('action', 'rate_limited');
  end if;

  select u.email into v_inviter_email from auth.users u where u.id = p_inviter;
  select u.id into v_target from auth.users u where lower(u.email) = lower(v_email::text) limit 1;

  if v_target = p_inviter or lower(coalesce(v_inviter_email, '')) = lower(v_email::text) then
    insert into public.invites (inviter_id, email, code) values (p_inviter, v_email, v_code);
    return jsonb_build_object('action', 'skip', 'username', v_username, 'code', v_code);
  end if;

  if v_target is not null and exists (select 1 from public.profiles where id = v_target) then
    insert into public.invites (inviter_id, email, code) values (p_inviter, v_email, v_code);
    begin
      perform public._send_friend_request(p_inviter, v_target);
    exception when others then
      null; -- e.g. friend-request rate limit: must not change the response (no account oracle)
    end;
    return jsonb_build_object('action', 'friend_request', 'username', v_username, 'code', v_code);
  end if;

  if exists (select 1 from public.invites where email = v_email and created_at > now() - interval '7 days') then
    insert into public.invites (inviter_id, email, code) values (p_inviter, v_email, v_code);
    return jsonb_build_object('action', 'skip', 'username', v_username, 'code', v_code);
  end if;

  insert into public.invites (inviter_id, email, code) values (p_inviter, v_email, v_code);
  return jsonb_build_object('action', 'email', 'username', v_username, 'code', v_code);
end $$;
