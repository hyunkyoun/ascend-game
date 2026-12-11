-- Ascend security fix: email -> username oracle through hidden invite-origin friend requests.
--
-- send-invite to an address that belongs to account U silently creates an invite-origin request
-- A->U that only U can see (0013). A must not be able to detect that row afterwards through
-- send_friend_request('U'). Two leaks are closed here:
--
--  1. Upgrade in place kept the invite's created_at (and id). Now the hidden row is DELETED and a
--     brand-new direct request is inserted through the normal path (fresh id, created_at = now(),
--     responded_at null, counted by the 30-per-24h limit), so the result is indistinguishable from
--     a request that never had an invite behind it.
--  2. A declined invite-origin request made a later direct request a silent no-op ('sent' with no
--     visible row). Only DIRECT declines now count for the "declined in the last 30 days" rule; a
--     declined invite request is ignored, so A gets a normal pending request (U may decline it again,
--     after which the 30-day rule applies to that direct decline).
--
-- Every outcome of this function for A is now a function of the direct-request history and the
-- friendship only, both of which A could already observe or caused themselves.

create or replace function public._send_friend_request(p_from uuid, p_to uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reverse uuid;
  v_own public.friend_requests%rowtype;
begin
  if p_from = p_to then
    raise exception using errcode = 'ASF04', message = 'You can''t add yourself as a friend.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(least(p_from, p_to)::text || greatest(p_from, p_to)::text, 0));

  if public.are_friends(p_from, p_to) then
    return 'already_friends';
  end if;

  select * into v_own from public.friend_requests where from_id = p_from and to_id = p_to and status = 'pending';
  if found then
    if v_own.origin = 'direct' then
      return 'pending';
    end if;
    -- Hidden invite-origin request from the caller: drop it and continue as if it never existed.
    -- (If the rate limit below raises, the whole call rolls back and the hidden row stays.)
    delete from public.friend_requests where id = v_own.id;
  end if;

  select id into v_reverse from public.friend_requests where from_id = p_to and to_id = p_from and status = 'pending';
  if v_reverse is not null then
    update public.friend_requests set status = 'accepted', responded_at = now() where id = v_reverse;
    insert into public.friendships (user_a, user_b, source) values (least(p_from, p_to), greatest(p_from, p_to), 'request')
    on conflict do nothing;
    return 'accepted';
  end if;

  if exists (select 1 from public.friend_requests
             where from_id = p_from and to_id = p_to and status = 'declined' and origin = 'direct'
               and responded_at > now() - interval '30 days') then
    return 'sent';
  end if;

  if (select count(*) from public.friend_requests
      where from_id = p_from and origin = 'direct' and created_at > now() - interval '24 hours') >= 30 then
    raise exception using errcode = 'ASF06', message = 'You''ve sent a lot of friend requests today. Try again tomorrow.';
  end if;

  insert into public.friend_requests (from_id, to_id, origin) values (p_from, p_to, 'direct');
  return 'sent';
end $$;

revoke all on function public._send_friend_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public._send_friend_request(uuid, uuid) to service_role;
