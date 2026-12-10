-- Policy / RPC smoke tests. Run after reset.sh. Any failure raises 'FAIL: ...' and stops psql.
\set ON_ERROR_STOP 1
\set ADMIN '10000000-0000-4000-8000-000000000001'
\set ALICE '10000000-0000-4000-8000-000000000002'
\set BOB '10000000-0000-4000-8000-000000000003'
\set CAROL '10000000-0000-4000-8000-000000000004'
\set as_anon 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"role":"anon"}'', false); end $x$; set role anon;'
\set as_alice 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"sub":"10000000-0000-4000-8000-000000000002","role":"authenticated"}'', false); end $x$; set role authenticated;'
\set as_bob 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"sub":"10000000-0000-4000-8000-000000000003","role":"authenticated"}'', false); end $x$; set role authenticated;'
\set as_carol 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"sub":"10000000-0000-4000-8000-000000000004","role":"authenticated"}'', false); end $x$; set role authenticated;'
\set as_admin 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"sub":"10000000-0000-4000-8000-000000000001","role":"authenticated"}'', false); end $x$; set role authenticated;'
\set as_service 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', ''{"role":"service_role"}'', false); end $x$; set role service_role;'
\set as_pg 'reset role; do $x$ begin perform set_config(''request.jwt.claims'', '''', false); end $x$;'

create schema t;
grant usage on schema t to public;
create function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FAIL: %', msg; end if;
  raise notice 'ok: %', msg;
end $$;
create function t.fails(q text, state text, msg text) returns void language plpgsql as $$
begin
  begin
    execute q;
  exception when others then
    if state is null or sqlstate = state then
      raise notice 'ok: % (% %)', msg, sqlstate, left(sqlerrm, 80);
      return;
    end if;
    raise exception 'FAIL: % (expected %, got % %)', msg, state, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL: % (no error, expected %)', msg, state;
end $$;
grant execute on all functions in schema t to public;
create table t.ids (k text primary key, v uuid);
grant all on t.ids to public;
insert into t.ids select 'today', id from public.puzzles where date = current_date;
insert into t.ids select 'yday', id from public.puzzles where date = current_date - 1;
insert into t.ids select 'old', id from public.puzzles where number = 1;
insert into t.ids select 'future', id from public.puzzles where date = current_date + 5;
create function t.id(k text) returns uuid language sql stable as $$ select v from t.ids where ids.k = id.k $$;
grant execute on function t.id(text) to public;

-- ================================================================ anon
:as_anon
select t.ok((select count(*) from puzzles) = (select count(*) from puzzles where puzzle_is_live(date)), 'anon: puzzles limited to live');
select t.ok((select count(*) from puzzles) between 1 and 3, 'anon: 1-3 live puzzles');
select t.ok((select count(*) from get_today_puzzles()) = (select count(*) from puzzles), 'anon: get_today_puzzles = live puzzles');
select t.ok((select category ->> 'id' from get_today_puzzles() where date = current_date) = 'test-animals', 'anon: today is test-animals with category meta');
select t.ok(jsonb_array_length(get_answer_list(t.id('today'))) = 34, 'anon: today''s answer list');
select t.fails('select get_answer_list(t.id(''old''))', 'ASP01', 'anon: old puzzle list blocked');
select t.fails('select get_answer_list(t.id(''future''))', 'ASP01', 'anon: future puzzle list blocked');
select t.ok(get_puzzle_by_number(31) ->> 'status' = 'ok' and get_puzzle_by_number(31) ->> 'mode' = 'daily', 'anon: #31 ok daily');
select t.ok(get_puzzle_by_number(1) ->> 'status' = 'locked', 'anon: #1 locked');
select t.ok(get_puzzle_by_number(36) ->> 'status' = 'not_found', 'anon: future #36 not_found');
select t.ok(get_puzzle_by_number(999) ->> 'status' = 'not_found', 'anon: #999 not_found');
select t.ok((select count(*) from categories) = (select count(distinct category_id) from puzzles), 'anon: only categories of live puzzles');
select t.ok((select count(*) from answer_lists) = (select count(distinct category_id) from puzzles), 'anon: only answer lists of live puzzles');
select t.fails('select * from profiles', '42501', 'anon: no profiles');
select t.fails('select * from results', '42501', 'anon: no results');
select t.fails('select * from user_entitlements', '42501', 'anon: no entitlements');
select t.fails('select * from profile_public', '42501', 'anon: no profile_public');
select t.fails('insert into results (user_id, puzzle_id, mode, score, altitude, chain, attempts, started_at, ended_at) values (''10000000-0000-4000-8000-000000000002'', t.id(''today''), ''daily'', 1, 1, ''[]'', ''[]'', now(), now())', '42501', 'anon: cannot insert results');
select t.fails('select set_username(''x'')', '42501', 'anon: no set_username');
select t.fails('select has_entitlement(''10000000-0000-4000-8000-000000000002'', ''archive'')', '42501', 'anon: no has_entitlement');
select t.fails('select prepare_invite(''10000000-0000-4000-8000-000000000002'', ''a@b.co'')', '42501', 'anon: no prepare_invite');
select t.fails('select scheduler_apply(''[]'')', '42501', 'anon: no scheduler_apply');
select t.fails('select admin_upcoming(5)', '42501', 'anon: no admin_upcoming');
select t.fails('select are_friends(''10000000-0000-4000-8000-000000000002'', ''10000000-0000-4000-8000-000000000003'')', '42501', 'anon: no are_friends');
select t.fails('select completed_daily(''10000000-0000-4000-8000-000000000002'', t.id(''yday''))', '42501', 'anon: no completed_daily');
select t.ok(lookup_referrer('alice22222') = 'alice', 'anon: lookup_referrer');
select t.ok(lookup_referrer('ALICE22222 ') = 'alice', 'anon: lookup_referrer case/space-insensitive');
select t.ok(lookup_referrer('nope') is null and lookup_referrer(null) is null, 'anon: lookup_referrer invalid -> null');
select log_rejection(t.id('today'), 'Unicorn', 'unicorn', 'unknown', 'Aardvark');
select log_rejection(t.id('today'), 'unicorns', 'unicorn', 'unknown', null);
select log_rejection(t.id('old'), 'Ghost', 'ghost', 'unknown', null);
select log_rejection(t.id('today'), 'Bad', 'bad', 'nonsense', null);
select log_rejection(t.id('today'), repeat('x', 500), repeat('y', 500), 'rule', null);
select record_guest_play(t.id('today'), 330, 3);
select record_guest_play(t.id('today'), 999999, 3);
select record_guest_play(t.id('old'), 100, 1);
:as_pg
select t.ok((select count from rejected_answers where normalized = 'unicorn') = 2, 'log_rejection: upsert counter');
select t.ok(not exists (select 1 from rejected_answers where normalized = 'ghost'), 'log_rejection: ignores non-live');
select t.ok(not exists (select 1 from rejected_answers where reason not in ('unknown','rule','duplicate')), 'log_rejection: ignores bad reason');
select t.ok((select max(length(normalized)) from rejected_answers) <= 100 and (select max(length(example_input)) from rejected_answers) <= 100, 'log_rejection: caps lengths');
select t.ok((select plays from puzzle_stats where puzzle_id = t.id('today')) = 1, 'record_guest_play: 1 valid play recorded');
select t.ok(not exists (select 1 from puzzle_stats where puzzle_id = t.id('old')), 'record_guest_play: ignores non-live');

-- function allowlist audit
select t.ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute')
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    and p.proname not in ('live_window_start','live_window_end','puzzle_is_live','is_admin','can_read_puzzle_date','can_read_puzzle',
                          'can_read_category','get_today_puzzles','get_puzzle_by_number','get_answer_list','log_rejection',
                          'record_guest_play','lookup_referrer')), 'allowlist: anon can execute only the guest RPCs');
select t.ok(not has_table_privilege('authenticated', 'public.results', 'insert') and not has_table_privilege('authenticated', 'public.results', 'update')
  and not has_table_privilege('authenticated', 'public.results', 'delete'), 'grants: no results writes for authenticated');
select t.ok(not has_column_privilege('authenticated', 'public.profiles', 'is_admin', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'streak', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'referral_code', 'update')
  and not has_column_privilege('authenticated', 'public.profiles', 'referred_by', 'update')
  and has_column_privilege('authenticated', 'public.profiles', 'username', 'update'), 'grants: profiles update only username');
select t.ok(not exists (select 1 from information_schema.role_table_grants where grantee in ('anon','authenticated') and table_schema = 'public'
  and privilege_type in ('INSERT','DELETE','TRUNCATE','REFERENCES','TRIGGER')), 'grants: no insert/delete/truncate for clients on any table');

-- ================================================================ alice
:as_alice
select t.ok((select count(*) from profiles) = 1 and (select id from profiles) = :'ALICE', 'alice: sees only own profile');
select t.fails('update profiles set is_admin = true where id = ''10000000-0000-4000-8000-000000000002''', '42501', 'alice: cannot set is_admin');
select t.fails('update profiles set streak = 99', '42501', 'alice: cannot set streak');
select t.fails('update profiles set referral_code = ''zzzzzzzzzz''', '42501', 'alice: cannot set referral_code');
select t.fails('update profiles set referred_by = ''10000000-0000-4000-8000-000000000003''', '42501', 'alice: cannot set referred_by');
update profiles set username = 'hacked' where id = :'BOB';
select t.fails('update profiles set username = ''admin'' where id = ''10000000-0000-4000-8000-000000000002''', 'ASU03', 'alice: direct update to reserved name blocked');
select t.fails('select set_username(''bob'')', 'ASU02', 'alice: set_username taken');
select t.fails('select set_username(''BOB'')', 'ASU02', 'alice: set_username taken (case-insensitive)');
select t.fails('select set_username(''Support'')', 'ASU03', 'alice: set_username reserved');
select t.fails('select set_username(''a b'')', 'ASU01', 'alice: set_username invalid');
select t.fails('select set_username(''ab'')', 'ASU01', 'alice: set_username too short');
select t.ok(set_username('Alice_2') = 'Alice_2', 'alice: set_username ok');
select t.ok(set_username('alice') = 'alice', 'alice: set_username back');
select t.ok((select count(*) from results where user_id = :'ALICE') = 3, 'alice: sees own 3 results');
select t.ok((select count(*) from results where user_id = :'BOB') = 2, 'alice: sees bob''s results on puzzles both completed');
select t.fails('delete from results', '42501', 'alice: cannot delete results');
select t.fails('update results set score = 1', '42501', 'alice: cannot update results');
select t.fails('insert into friend_requests (from_id, to_id) values (''10000000-0000-4000-8000-000000000002'', ''10000000-0000-4000-8000-000000000004'')', '42501', 'alice: no direct friend_requests insert');
select t.fails('insert into friendships (user_a, user_b) values (''10000000-0000-4000-8000-000000000002'', ''10000000-0000-4000-8000-000000000004'')', '42501', 'alice: no direct friendships insert');
select t.ok((select count(*) from friend_history(:'BOB')) = 2, 'alice: friend_history with bob = 2 days');
select t.fails('select * from friend_history(''10000000-0000-4000-8000-000000000004'')', 'ASF07', 'alice: friend_history needs friendship');
select t.ok((select count(*) from list_friends()) = 1, 'alice: list_friends = bob');
select t.ok((select count(*) from profile_public) = 2, 'alice: profile_public = self + bob');
select t.fails('select admin_upcoming(5)', 'ASA03', 'alice: admin_upcoming forbidden');
select t.fails('select admin_set_puzzle(current_date + 20, ''test-fruits'', ''longer'')', 'ASA03', 'alice: admin_set_puzzle forbidden');
select t.ok((select count(*) from pinned_puzzles) = 0 and (select count(*) from scheduler_config) = 0 and (select count(*) from puzzle_stats) = 0
  and (select count(*) from rejected_answers) = 0 and (select count(*) from axes) = 0, 'alice: admin tables empty');
select t.ok(not exists (select 1 from puzzles where date > live_window_end()), 'alice: no future puzzles');
select t.ok(get_puzzle_by_number(1) ->> 'status' = 'locked', 'alice: archive locked');
select t.fails('select claim_referral(''bobbb22222'')', 'ASR03', 'alice: claim_referral too late for old account');
select t.ok(my_referral_count() = 0, 'alice: referral count 0');

-- friends_today before alice finished: bob finished, but no score revealed
:as_pg
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values (:'BOB', t.id('today'), 'daily', 777, 5, 2, '[{"itemId":"a1"}]', '[]', now() - interval '5 min', now() - interval '4 min');
:as_alice
select t.ok((select finished and score is null and altitude is null and chain is null from friends_today(t.id('today')) where user_id = :'BOB'), 'alice: friends_today hides bob''s score before finishing');
select t.ok(not exists (select 1 from results where user_id = :'BOB' and puzzle_id = t.id('today')), 'alice: bob''s today row hidden before finishing');
:as_pg
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values (:'ALICE', t.id('today'), 'daily', 300, 3, 0, '[]', '[]', now() - interval '3 min', now() - interval '2 min');
select t.ok((select streak from profiles where id = :'ALICE') = 4 and (select max_streak from profiles where id = :'ALICE') = 4, 'trigger: alice streak 4');
select t.ok((select games_played from profiles where id = :'ALICE') = 4 and (select best_score from profiles where id = :'ALICE') = 460, 'trigger: games_played/best_score');
select t.ok((select plays from puzzle_stats where puzzle_id = t.id('today')) = 3 and (select account_plays from puzzle_stats where puzzle_id = t.id('today')) = 2, 'trigger: puzzle_stats');
:as_alice
select t.ok((select score from friends_today(t.id('today')) where user_id = :'BOB') = 777, 'alice: friends_today reveals after finishing');
select t.ok(exists (select 1 from results where user_id = :'BOB' and puzzle_id = t.id('today')), 'alice: bob''s today row visible after finishing');
:as_carol
select t.ok(not exists (select 1 from results where user_id <> :'CAROL'), 'carol: sees no one else''s results');
select t.ok((select count(*) from friends_today(t.id('today'))) = 0, 'carol: friends_today empty');
:as_pg
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values (:'CAROL', t.id('today'), 'daily', 100, 1, 0, '[]', '[]', now() - interval '3 min', now() - interval '2 min');
:as_carol
select t.ok(not exists (select 1 from results where user_id <> :'CAROL'), 'carol: still no access to non-friends after finishing');

-- friend requests
:as_alice
select t.ok(send_friend_request('carol') ->> 'status' = 'sent', 'alice -> carol request sent');
select t.ok(send_friend_request('CAROL') ->> 'status' = 'pending', 'alice -> carol again: pending');
select t.ok(send_friend_request('bob') ->> 'status' = 'already_friends', 'alice -> bob: already friends');
select t.fails('select send_friend_request(''alice'')', 'ASF04', 'alice -> alice rejected');
select t.fails('select send_friend_request(''nobody_here'')', 'ASF01', 'unknown user');
select t.ok((select count(*) from profile_public) = 3, 'alice: profile_public includes pending carol');
:as_bob
select t.fails('select respond_friend_request((select id from friend_requests limit 1), true)', null, 'bob cannot see/answer alice->carol');
:as_carol
select t.ok((select count(*) from list_friend_requests() where direction = 'incoming') = 1, 'carol: 1 incoming');
select t.fails('select respond_friend_request(gen_random_uuid(), true)', 'ASF05', 'respond unknown request');
select t.ok(respond_friend_request((select id from list_friend_requests()), true) ->> 'status' = 'accepted', 'carol accepts');
select t.ok((select count(*) from list_friends()) = 1, 'carol: now friends with alice');
select t.ok((select count(*) from results where user_id = :'ALICE' and puzzle_id = t.id('today')) = 1, 'carol sees alice''s today result (both finished)');
select t.ok((select count(*) from results where user_id = :'ALICE') = 1, 'carol does not see alice''s days carol did not play');
select t.ok(remove_friend(:'ALICE') = true, 'carol removes alice');
select t.ok(not exists (select 1 from results where user_id = :'ALICE'), 'after removal, no access');

-- ================================================================ sign-up trigger + referrals
:as_pg
insert into auth.users (id, email, raw_user_meta_data, created_at) values
  ('20000000-0000-4000-8000-000000000001', 'dave@ascend.test', '{"username":"dave","referral_code":"bobbb22222"}', now()),
  ('20000000-0000-4000-8000-000000000002', 'eve@ascend.test', '{"username":"BOB"}', now()),
  ('20000000-0000-4000-8000-000000000003', 'frank@ascend.test', '{}', now()),
  ('20000000-0000-4000-8000-000000000004', 'gina@ascend.test', '{"username":"admin","referral_code":"!!bad!!"}', now()),
  ('20000000-0000-4000-8000-000000000005', 'hal@ascend.test', '{"username":"hal"}', now() - interval '2 days');
select t.ok((select username::text from profiles where id = '20000000-0000-4000-8000-000000000001') = 'dave', 'signup: username from metadata');
select t.ok((select referred_by from profiles where id = '20000000-0000-4000-8000-000000000001') = :'BOB', 'signup: referred_by set');
select t.ok(exists (select 1 from friendships where source = 'referral' and :'BOB' in (user_a, user_b) and '20000000-0000-4000-8000-000000000001' in (user_a, user_b)), 'signup: referral friendship');
select t.ok(exists (select 1 from invites where inviter_id = :'BOB' and status = 'joined' and joined_user_id = '20000000-0000-4000-8000-000000000001'), 'signup: invites row joined');
select t.ok((select username from profiles where id = '20000000-0000-4000-8000-000000000002') is null, 'signup: taken username -> null');
select t.ok((select username from profiles where id = '20000000-0000-4000-8000-000000000004') is null, 'signup: reserved username -> null');
select t.ok((select referred_by from profiles where id = '20000000-0000-4000-8000-000000000004') is null, 'signup: bad referral ignored, signup ok');
select t.ok((select count(*) from profiles where referral_code !~ '^[a-z2-9]{10}$') = 0 and (select count(distinct referral_code) from profiles) = (select count(*) from profiles), 'signup: referral codes valid and unique');
do $$ begin perform set_config('request.jwt.claims', '{"sub":"20000000-0000-4000-8000-000000000003","role":"authenticated"}', false); end $$;
set role authenticated;
select t.fails('select claim_referral(''zzzzzzzzzz'')', 'ASR01', 'claim: unknown code');
select t.fails('select claim_referral((select referral_code from profiles where id = auth.uid()))', 'ASR04', 'claim: own code');
select t.ok(claim_referral('alice22222') ->> 'referrer' = 'alice', 'claim: ok');
select t.fails('select claim_referral(''bobbb22222'')', 'ASR02', 'claim: only once');
:as_pg
do $$ begin perform set_config('request.jwt.claims', '{"sub":"20000000-0000-4000-8000-000000000005","role":"authenticated"}', false); end $$;
set role authenticated;
select t.fails('select claim_referral(''alice22222'')', 'ASR03', 'claim: account older than 24h');
:as_alice
select t.ok(my_referral_count() = 1, 'alice: referral count 1 (frank)');

-- ================================================================ results trigger rules
:as_pg
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values ('20000000-0000-4000-8000-000000000001', (select id from puzzles where date = current_date - 3), 'daily', 100, 1, 0, '[]', '[]', now(), now());
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values ('20000000-0000-4000-8000-000000000001', t.id('today'), 'daily', 50, 1, 0, '[]', '[]', now(), now());
select t.ok((select streak from profiles where id = '20000000-0000-4000-8000-000000000001') = 1, 'trigger: gap resets streak to 1');
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values ('20000000-0000-4000-8000-000000000001', t.id('old'), 'archive', 9000, 9, 0, '[]', '[]', now(), now());
select t.ok((select games_played from profiles where id = '20000000-0000-4000-8000-000000000001') = 2
  and (select best_score from profiles where id = '20000000-0000-4000-8000-000000000001') = 100, 'trigger: archive results change nothing');
select t.fails('update results set score = 1', 'ASX01', 'results immutable even for postgres');
select t.fails($q$insert into results (user_id, puzzle_id, mode, score, altitude, chain, attempts, started_at, ended_at) values ('10000000-0000-4000-8000-000000000002', t.id('today'), 'daily', 1, 1, '[]', '[]', now(), now())$q$, '23505', 'one daily result per user per puzzle');
-- guest streak claim
insert into auth.users (id, email, raw_user_meta_data) values ('20000000-0000-4000-8000-000000000009', 'ivy@ascend.test', '{"username":"ivy"}');
insert into results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at)
values ('20000000-0000-4000-8000-000000000009', t.id('today'), 'daily', 50, 1, 0, '[]', '[]', now(), now());
select claim_guest_streak('20000000-0000-4000-8000-000000000009', t.id('today'), 500, 600);
select t.ok((select streak from profiles where id = '20000000-0000-4000-8000-000000000009') = 31
  and (select max_streak from profiles where id = '20000000-0000-4000-8000-000000000009') = 31, 'claim_guest_streak: capped at puzzle number');

-- ================================================================ archive entitlement
:as_service
select t.ok((grant_entitlement(:'CAROL', 'archive', 'admin', null, 'smoke') ->> 'created')::boolean, 'grant_entitlement: created');
select t.ok(not (grant_entitlement(:'CAROL', 'archive', 'admin', null, 'smoke') ->> 'created')::boolean, 'grant_entitlement: idempotent');
:as_carol
select t.ok(my_entitlements() = '{archive}', 'carol: my_entitlements');
select t.ok(get_puzzle_by_number(1) ->> 'status' = 'ok' and get_puzzle_by_number(1) ->> 'mode' = 'archive', 'carol: archive #1 ok');
select t.ok(jsonb_array_length(get_answer_list(t.id('old'))) > 0, 'carol: archive answer list');
select t.ok(not exists (select 1 from puzzles where date > live_window_end()), 'carol: still no future puzzles');
select t.fails('select get_answer_list(t.id(''future''))', 'ASP01', 'carol: future list blocked');
:as_service
select t.ok(revoke_entitlement('admin', 'smoke') = 1, 'revoke_entitlement');
:as_carol
select t.ok(get_puzzle_by_number(1) ->> 'status' = 'locked', 'carol: locked after revoke');

-- ================================================================ invites (service role)
:as_service
select t.ok(prepare_invite(:'ALICE', 'New.Person@Example.com') ->> 'action' = 'email', 'invite: new address -> email');
select t.ok(prepare_invite(:'BOB', 'new.person@example.com') ->> 'action' = 'skip', 'invite: same address within 7 days -> skip');
select t.ok(prepare_invite(:'ALICE', 'bob@ascend.test') ->> 'action' = 'friend_request', 'invite: existing account -> friend_request');
select t.ok(prepare_invite(:'ALICE', 'alice@ascend.test') ->> 'action' = 'skip', 'invite: own address -> skip');
select t.ok(prepare_invite(:'CAROL', 'alice@ascend.test') ->> 'action' = 'friend_request', 'invite: carol -> alice account');
select t.ok(exists (select 1 from friend_requests where from_id = :'CAROL' and to_id = :'ALICE' and status = 'pending'), 'invite: created friend request');
select prepare_invite(:'ALICE', 'x' || g || '@example.com') from generate_series(1, 7) g;
select t.ok(prepare_invite(:'ALICE', 'y@example.com') ->> 'action' = 'rate_limited', 'invite: 11th in 24h rate limited');
select t.ok((select count(*) from invites where inviter_id = :'ALICE' and email is not null) = 10, 'invite: rate-limited call not recorded');
:as_alice
select t.ok((select count(*) from invites) = (select count(*) from invites where inviter_id = :'ALICE'), 'alice: sees only own invites');

-- ================================================================ admin
:as_admin
select t.ok((select count(*) from admin_upcoming(10)) >= 11, 'admin_upcoming rows');
select t.ok(exists (select 1 from puzzles where date > live_window_end()), 'admin sees future puzzles');
select t.fails('select admin_set_puzzle(current_date, ''test-fruits'', ''longer'')', 'ASD01', 'admin cannot change today');
select t.fails('select admin_set_puzzle(current_date - 3, ''test-fruits'', ''longer'')', 'ASD01', 'admin cannot change the past');
select t.fails('select admin_set_puzzle(live_window_end() + 1, ''test-fruits'', ''newer'')', 'ASD04', 'admin: axis needs year');
select t.fails('select admin_set_puzzle(live_window_end() + 1, ''nope'', ''longer'')', 'ASD03', 'admin: unknown category');
select t.ok(admin_set_puzzle(live_window_end() + 1, 'test-fruits', 'longer') ->> 'source' = 'admin', 'admin_set_puzzle ok');
select t.ok(admin_pin(current_date + 5, 'test-albums', 'newer', 'note') ->> 'source' = 'pinned', 'admin_pin ok');
select t.ok((select pinned from admin_upcoming(10) where date = current_date + 5), 'admin_upcoming shows pin');
select t.ok((admin_unpin(current_date + 5) ->> 'unpinned')::boolean, 'admin_unpin ok');
select t.ok(not exists (select 1 from puzzles where date = current_date + 5) and not exists (select 1 from pinned_puzzles where date = current_date + 5), 'admin_unpin removes pin + row');
select t.ok((admin_veto(current_date + 6) ->> 'deleted')::boolean, 'admin_veto ok');
select t.ok(exists (select 1 from puzzle_vetoes where date = current_date + 6) and not exists (select 1 from puzzles where date = current_date + 6), 'admin_veto deletes + records veto');
select t.fails('select admin_veto(current_date)', 'ASD01', 'admin cannot veto today');
select t.ok((select count(*) from admin_rejections(50, 0, true)) >= 2, 'admin_rejections');
select t.ok((admin_resolve_rejection((select id from rejected_answers where normalized = 'unicorn'), 'added_item', '{"id":"a99","name":"Unicorn","aliases":[]}') ->> 'changed')::boolean, 'resolve: added_item');
select t.ok(true, 'separator');
select t.ok((select item_count from categories where id = 'test-animals') = 35 and (select version from answer_lists where category_id = 'test-animals') = 2, 'resolve: item_count + version bumped');
select t.fails($q$select admin_resolve_rejection((select id from rejected_answers where normalized = 'unicorn'), 'added_item', '{"id":"a99","name":"Dup"}')$q$, 'ASD06', 'resolve: duplicate id rejected');
select t.ok((admin_resolve_rejection((select id from rejected_answers where reason = 'rule'), 'added_alias', '{"alias":"Aardwolf"}', 'a1') ->> 'changed')::boolean, 'resolve: added_alias');
select t.ok((select items @> '[{"id":"a1","aliases":["Aardwolf"]}]' from answer_lists where category_id = 'test-animals'), 'resolve: alias stored');
select t.ok((select count(*) from admin_rejections(50, 0, true)) = 0, 'resolve: all reviewed');
select t.ok((select count(*) from admin_puzzle_stats()) > 0, 'admin_puzzle_stats');
:as_service
select t.ok(scheduler_apply('[{"date":"2000-01-01","number":1,"categoryId":"test-fruits","axisId":"longer","band":"easy","source":"scheduler"}]') = 0, 'scheduler_apply skips past dates');
select t.ok(scheduler_apply(jsonb_build_array(jsonb_build_object('date', current_date + 6, 'number', 37, 'categoryId', 'test-colors', 'axisId', 'longer', 'band', 'medium', 'source', 'scheduler'))) = 1, 'scheduler_apply upserts future');
select t.ok((select count(*) from scheduler_runs) = 2, 'scheduler_runs recorded');
:as_pg
select t.ok(invoke_schedule_puzzles() is not null, 'cron: invoke_schedule_puzzles returns request id');
select t.ok((select headers ->> 'x-scheduler-secret' = 'local-scheduler-secret' and url = 'http://host.docker.internal:54321/functions/v1/schedule-puzzles' from net.requests order by id desc limit 1), 'cron: posts to schedule-puzzles with secret');
select t.ok(exists (select 1 from cron.job where jobname = 'schedule-puzzles-daily' and schedule = '5 0 * * *'), 'cron: job scheduled');
\echo ALL SMOKE TESTS PASSED
