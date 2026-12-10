-- Ascend review fixes C1 + I4: friend request visibility.
--
-- C1: send-invite must not reveal whether an email address has an account. A friend request created
--     by the invite path (origin 'invite') is visible only to the RECIPIENT until accepted; the
--     invite path never auto-accepts and does nothing if any request or friendship already exists
--     between the two. The sender learns only when the recipient accepts (they are then friends).
-- I4: the sender never sees that a request was declined: senders read only their pending 'direct'
--     requests and accepted ones.

alter table public.friend_requests
  add column origin text not null default 'direct' check (origin in ('direct', 'invite'));

-- ---------------------------------------------------------------- RLS
drop policy if exists friend_requests_party_read on public.friend_requests;
create policy friend_requests_recipient_read on public.friend_requests for select to authenticated
  using (to_id = auth.uid());
create policy friend_requests_sender_read on public.friend_requests for select to authenticated
  using (from_id = auth.uid() and (status = 'accepted' or (status = 'pending' and origin = 'direct')));

-- ---------------------------------------------------------------- profile_public
create or replace view public.profile_public with (security_barrier = true) as
  select p.id, p.username
  from public.profiles p
  where auth.uid() is not null and (
    p.id = auth.uid()
    or exists (select 1 from public.friendships f
               where (f.user_a = auth.uid() and f.user_b = p.id) or (f.user_b = auth.uid() and f.user_a = p.id))
    or exists (select 1 from public.friend_requests r
               where r.status = 'pending'
                 and ((r.to_id = auth.uid() and r.from_id = p.id)
                      or (r.from_id = auth.uid() and r.to_id = p.id and r.origin = 'direct')))
  );

-- ---------------------------------------------------------------- direct requests
-- Same statuses as before. Changes: a pending INVITE-origin request from p_from to p_to is
-- upgraded to 'direct' and reported as 'sent' (exactly what the sender would see if the invite had
-- not created it, so the invite stays unobservable).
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
    if v_own.origin = 'invite' then
      update public.friend_requests set origin = 'direct' where id = v_own.id;
      return 'sent';
    end if;
    return 'pending';
  end if;
  select id into v_reverse from public.friend_requests where from_id = p_to and to_id = p_from and status = 'pending';
  if v_reverse is not null then
    update public.friend_requests set status = 'accepted', responded_at = now() where id = v_reverse;
    insert into public.friendships (user_a, user_b, source) values (least(p_from, p_to), greatest(p_from, p_to), 'request')
    on conflict do nothing;
    return 'accepted';
  end if;
  if exists (select 1 from public.friend_requests where from_id = p_from and to_id = p_to and status = 'declined'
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

-- ---------------------------------------------------------------- invite-path requests
-- Creates an invite-origin request unless ANY request (any status, either direction) or a
-- friendship already exists between the two. Never auto-accepts, never raises, returns nothing
-- the caller could pass on.
create or replace function public._invite_friend_request(p_from uuid, p_to uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_from = p_to then
    return;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(least(p_from, p_to)::text || greatest(p_from, p_to)::text, 0));
  if public.are_friends(p_from, p_to) or exists (
       select 1 from public.friend_requests
       where (from_id = p_from and to_id = p_to) or (from_id = p_to and to_id = p_from)) then
    return;
  end if;
  insert into public.friend_requests (from_id, to_id, origin) values (p_from, p_to, 'invite')
  on conflict do nothing;
end $$;

-- cancel_friend_request(p_id): only the sender's own pending DIRECT requests.
create or replace function public.cancel_friend_request(p_id uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  delete from public.friend_requests
  where id = p_id and from_id = auth.uid() and status = 'pending' and origin = 'direct';
  return found;
end $$;

-- list_friend_requests(): pending requests. Incoming: all (origin tells the UI whether the sender
-- invited you by email). Outgoing: direct only.
drop function if exists public.list_friend_requests();
create function public.list_friend_requests()
returns table (id uuid, direction text, user_id uuid, username text, created_at timestamptz, origin text)
language sql stable security definer set search_path = '' as $$
  select r.id,
         case when r.to_id = auth.uid() then 'incoming' else 'outgoing' end,
         p.id, p.username::text, r.created_at, r.origin
  from public.friend_requests r
  join public.profiles p on p.id = case when r.to_id = auth.uid() then r.from_id else r.to_id end
  where auth.uid() is not null and r.status = 'pending'
    and (r.to_id = auth.uid() or (r.from_id = auth.uid() and r.origin = 'direct'))
  order by r.created_at desc
$$;
revoke all on function public.list_friend_requests() from public, anon, authenticated;
grant execute on function public.list_friend_requests() to authenticated, service_role;

revoke all on function public._invite_friend_request(uuid, uuid) from public, anon, authenticated;
grant execute on function public._invite_friend_request(uuid, uuid) to service_role;
