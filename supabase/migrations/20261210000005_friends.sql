-- Ascend: friends. All writes go through these RPCs (clients have no direct write privileges).

-- Internal: create a friend request from p_from to p_to, applying all the rules. Returns a status:
--   'sent'            a new pending request was created (or a recent decline is silently honoured)
--   'pending'         a request from p_from to p_to is already pending
--   'accepted'        p_to had already asked p_from: that request was accepted, you're now friends
--   'already_friends'
-- Raises ASF04 for self, ASF06 when over the daily limit.
create or replace function public._send_friend_request(p_from uuid, p_to uuid)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_reverse uuid;
begin
  if p_from = p_to then
    raise exception using errcode = 'ASF04', message = 'You can''t add yourself as a friend.';
  end if;
  -- Serialize per pair so concurrent requests can't race.
  perform pg_advisory_xact_lock(hashtextextended(least(p_from, p_to)::text || greatest(p_from, p_to)::text, 0));

  if public.are_friends(p_from, p_to) then
    return 'already_friends';
  end if;
  if exists (select 1 from public.friend_requests where from_id = p_from and to_id = p_to and status = 'pending') then
    return 'pending';
  end if;
  select id into v_reverse from public.friend_requests where from_id = p_to and to_id = p_from and status = 'pending';
  if v_reverse is not null then
    update public.friend_requests set status = 'accepted', responded_at = now() where id = v_reverse;
    insert into public.friendships (user_a, user_b, source) values (least(p_from, p_to), greatest(p_from, p_to), 'request')
    on conflict do nothing;
    return 'accepted';
  end if;
  -- Declined in the last 30 days: don't nag the recipient, but don't reveal the decline either.
  if exists (select 1 from public.friend_requests where from_id = p_from and to_id = p_to and status = 'declined'
             and responded_at > now() - interval '30 days') then
    return 'sent';
  end if;
  if (select count(*) from public.friend_requests where from_id = p_from and created_at > now() - interval '24 hours') >= 30 then
    raise exception using errcode = 'ASF06', message = 'You''ve sent a lot of friend requests today. Try again tomorrow.';
  end if;
  insert into public.friend_requests (from_id, to_id) values (p_from, p_to);
  return 'sent';
end $$;

-- send_friend_request(p_username) -> jsonb { status: 'sent'|'pending'|'accepted'|'already_friends' }
-- Errors: ASA01 not signed in, ASU05 caller has no username yet, ASF01 user not found,
--         ASF04 yourself, ASF06 rate limited (30 per 24h).
create or replace function public.send_friend_request(p_username text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_to uuid;
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  if (select username from public.profiles where id = v_uid) is null then
    raise exception using errcode = 'ASU05', message = 'Choose a username first.';
  end if;
  select id into v_to from public.profiles
  where lower(username::text) = lower(trim(coalesce(p_username, '')));
  if v_to is null then
    raise exception using errcode = 'ASF01', message = 'No player with that username.';
  end if;
  return jsonb_build_object('status', public._send_friend_request(v_uid, v_to));
end $$;

-- respond_friend_request(p_id, p_accept) -> jsonb { status: 'accepted'|'declined' }
-- Only the recipient, only while pending. Errors: ASA01, ASF05 not found / not pending.
create or replace function public.respond_friend_request(p_id uuid, p_accept boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  r public.friend_requests%rowtype;
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  select * into r from public.friend_requests where id = p_id and to_id = v_uid and status = 'pending' for update;
  if not found then
    raise exception using errcode = 'ASF05', message = 'That friend request is no longer pending.';
  end if;
  if coalesce(p_accept, false) then
    update public.friend_requests set status = 'accepted', responded_at = now() where id = r.id;
    insert into public.friendships (user_a, user_b, source)
    values (least(r.from_id, r.to_id), greatest(r.from_id, r.to_id), 'request')
    on conflict do nothing;
    return jsonb_build_object('status', 'accepted');
  end if;
  update public.friend_requests set status = 'declined', responded_at = now() where id = r.id;
  return jsonb_build_object('status', 'declined');
end $$;

-- cancel_friend_request(p_id) -> boolean (true if a pending outgoing request was withdrawn).
create or replace function public.cancel_friend_request(p_id uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  delete from public.friend_requests where id = p_id and from_id = auth.uid() and status = 'pending';
  return found;
end $$;

-- remove_friend(p_user) -> boolean (true if a friendship was removed).
create or replace function public.remove_friend(p_user uuid)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  delete from public.friendships where user_a = least(v_uid, p_user) and user_b = greatest(v_uid, p_user);
  return found;
end $$;

-- list_friends() -> (user_id, username, since, source), by username.
create or replace function public.list_friends()
returns table (user_id uuid, username text, since timestamptz, source text)
language sql stable security definer set search_path = '' as $$
  select p.id, p.username::text, f.created_at, f.source
  from public.friendships f
  join public.profiles p on p.id = case when f.user_a = auth.uid() then f.user_b else f.user_a end
  where auth.uid() is not null and (f.user_a = auth.uid() or f.user_b = auth.uid())
  order by lower(p.username::text) nulls last
$$;

-- list_friend_requests() -> pending requests to or from the caller, newest first.
create or replace function public.list_friend_requests()
returns table (id uuid, direction text, user_id uuid, username text, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.id,
         case when r.to_id = auth.uid() then 'incoming' else 'outgoing' end,
         p.id, p.username::text, r.created_at
  from public.friend_requests r
  join public.profiles p on p.id = case when r.to_id = auth.uid() then r.from_id else r.to_id end
  where auth.uid() is not null and r.status = 'pending' and (r.to_id = auth.uid() or r.from_id = auth.uid())
  order by r.created_at desc
$$;

-- friends_today(p_puzzle_id): every friend with `finished` (played that puzzle as daily).
-- score / altitude / best_combo / chain are returned only if the CALLER has finished that puzzle
-- as daily; otherwise they are null. Error ASP01 if the caller can't read the puzzle.
create or replace function public.friends_today(p_puzzle_id uuid)
returns table (user_id uuid, username text, finished boolean, score int, altitude int, best_combo int, chain jsonb)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_reveal boolean;
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  if not public.can_read_puzzle(p_puzzle_id) then
    raise exception using errcode = 'ASP01', message = 'That puzzle is not available.';
  end if;
  v_reveal := public.completed_daily(v_uid, p_puzzle_id);
  return query
    select p.id, p.username::text, (r.id is not null),
           case when v_reveal then r.score end,
           case when v_reveal then r.altitude end,
           case when v_reveal then r.best_combo end,
           case when v_reveal then r.chain end
    from public.friendships f
    join public.profiles p on p.id = case when f.user_a = v_uid then f.user_b else f.user_a end
    left join public.results r on r.user_id = p.id and r.puzzle_id = p_puzzle_id and r.mode = 'daily'
    where f.user_a = v_uid or f.user_b = v_uid
    order by (r.id is not null) desc, r.score desc nulls last, lower(p.username::text) nulls last;
end $$;

-- friend_history(p_friend, p_limit default 30, max 365): past and live puzzles both players
-- completed as daily, newest first. Error ASF07 if not friends.
create or replace function public.friend_history(p_friend uuid, p_limit int default 30)
returns table (puzzle_id uuid, puzzle_number int, puzzle_date date,
               my_score int, my_altitude int, my_best_combo int,
               friend_score int, friend_altitude int, friend_best_combo int)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception using errcode = 'ASA01', message = 'Please sign in first.';
  end if;
  if not public.are_friends(v_uid, p_friend) then
    raise exception using errcode = 'ASF07', message = 'You''re not friends with that player.';
  end if;
  return query
    select pz.id, pz.number, pz.date, m.score, m.altitude, m.best_combo, o.score, o.altitude, o.best_combo
    from public.results m
    join public.results o on o.puzzle_id = m.puzzle_id and o.user_id = p_friend and o.mode = 'daily'
    join public.puzzles pz on pz.id = m.puzzle_id
    where m.user_id = v_uid and m.mode = 'daily'
    order by pz.date desc
    limit least(greatest(coalesce(p_limit, 30), 1), 365);
end $$;
