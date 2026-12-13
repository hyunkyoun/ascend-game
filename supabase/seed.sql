-- Ascend LOCAL DEV / TEST seed. Never run against a hosted project.
-- Loaded by `npx supabase db reset` after the migrations. Everything here is test data:
--   * launch_date = current_date - 30, so today's puzzle is #31
--   * 3 axes, 7 tiny categories (test-animals / test-films mirror tests/fixtures/puzzles.ts)
--   * puzzles for every date from current_date - 30 to current_date + 10
--       today          (#31) = test-animals x alphabetical
--       tomorrow       (#32) = test-films   x newer
--   * test users (password for all: password123), see supabase/README.md:
--       admin@ascend.test (is_admin), alice@ascend.test, bob@ascend.test (alice & bob are friends),
--       carol@ascend.test (no friends)
--   * a few past daily results for alice and bob
--   * scheduler cooldowns relaxed (only 7 categories exist locally)

-- ---------------------------------------------------------------- safety guard
-- Refuse to run anywhere that already has real data: any user outside @ascend.test, or any puzzle.
do $$
begin
  if exists (select 1 from auth.users where email is null or email not like '%@ascend.test') then
    raise exception 'seed.sql refused: auth.users contains non-test accounts. This seed is for local dev only.';
  end if;
  if exists (select 1 from public.puzzles) then
    raise exception 'seed.sql refused: puzzles already exist. Run it only on a fresh local database (npx supabase db reset).';
  end if;
end $$;

-- ---------------------------------------------------------------- settings
-- A launch date in the past is refused outside seeding (migration 0020), so say this is the seed.
select set_config('ascend.seeding', 'on', false);
update public.app_settings set launch_date = current_date - 30, updated_at = now() where id;
select set_config('ascend.seeding', 'off', false);

update public.scheduler_config
set config = config || '{"categoryCooldownDays": 4, "tagCooldownDays": 1}'::jsonb, updated_at = now()
where id;

-- ---------------------------------------------------------------- axes
insert into public.axes (id, name, required_fields, enabled) values
  ('alphabetical', 'Alphabetical', '{}', true),
  ('longer', 'Longer', '{}', true),
  ('newer', 'Newer', '{year}', true)
on conflict (id) do nothing;

-- ---------------------------------------------------------------- categories + answer lists
insert into public.categories (id, name, item_count, available_fields, tags) values
  ('test-animals', 'Animals', 0, '{}', '{nature}'),
  ('test-films', 'Films', 0, '{year}', '{film}'),
  ('test-fruits', 'Fruits', 0, '{}', '{food}'),
  ('test-colors', 'Colors', 0, '{}', '{art}'),
  ('test-countries', 'Countries', 0, '{}', '{geography}'),
  ('test-albums', 'Albums', 0, '{year}', '{music}'),
  ('test-inventions', 'Inventions', 0, '{year}', '{technology}');

insert into public.answer_lists (category_id, items) values
('test-animals', '[
  {"id":"a1","name":"Aardvark","aliases":[]},{"id":"a2","name":"Alligator","aliases":[]},
  {"id":"a3","name":"Bear","aliases":[]},{"id":"a4","name":"Beaver","aliases":[]},
  {"id":"a5","name":"Camel","aliases":[]},{"id":"a6","name":"Cat","aliases":[]},
  {"id":"a7","name":"Cougar","aliases":["Puma","Mountain lion"]},
  {"id":"a8","name":"Dog","aliases":[]},{"id":"a9","name":"Dolphin","aliases":[]},
  {"id":"a10","name":"Eagle","aliases":[]},{"id":"a11","name":"Elephant","aliases":[]},
  {"id":"a12","name":"Fox","aliases":[],"plurals":["Foxes"]},{"id":"a13","name":"Giraffe","aliases":[]},
  {"id":"a14","name":"Goose","aliases":[],"plurals":["Geese"]},
  {"id":"a15","name":"Hippopotamus","aliases":["Hippo"],"plurals":["Hippopotami","Hippopotamuses"]},
  {"id":"a16","name":"Ibis","aliases":[]},{"id":"a17","name":"Jaguar","aliases":[]},
  {"id":"a18","name":"Kangaroo","aliases":[]},{"id":"a19","name":"Lion","aliases":[]},
  {"id":"a20","name":"Mouse","aliases":[],"plurals":["Mice"]},{"id":"a21","name":"Newt","aliases":[]},
  {"id":"a22","name":"Octopus","aliases":[]},{"id":"a23","name":"Penguin","aliases":[]},
  {"id":"a24","name":"Quail","aliases":[]},{"id":"a25","name":"Rhinoceros","aliases":["Rhino"]},
  {"id":"a26","name":"Shark","aliases":[]},{"id":"a27","name":"Tiger","aliases":[]},
  {"id":"a28","name":"Wolf","aliases":[],"plurals":["Wolves"]},{"id":"a29","name":"Yak","aliases":[]},
  {"id":"a30","name":"Zebra","aliases":[]},{"id":"a31","name":"Ox","aliases":[],"plurals":["Oxen"]},
  {"id":"a32","name":"Crocodile","aliases":[]},{"id":"a33","name":"Chimpanzee","aliases":[]},
  {"id":"a34","name":"Butterfly","aliases":[]}
]'),
('test-films', '[
  {"id":"f1","name":"Metropolis","aliases":[],"year":1927},{"id":"f2","name":"Casablanca","aliases":[],"year":1942},
  {"id":"f3","name":"Vertigo","aliases":[],"year":1958},{"id":"f4","name":"Psycho","aliases":[],"year":1960},
  {"id":"f5","name":"Jaws","aliases":[],"year":1975},{"id":"f6","name":"Alien","aliases":[],"year":1979},
  {"id":"f7","name":"E.T. the Extra-Terrestrial","aliases":["E.T."],"year":1982},
  {"id":"f8","name":"Back to the Future","aliases":[],"year":1985},{"id":"f9","name":"Titanic","aliases":[],"year":1997},
  {"id":"f10","name":"The Matrix","aliases":[],"year":1999},{"id":"f11","name":"Amélie","aliases":[],"year":2001},
  {"id":"f12","name":"Up","aliases":[],"year":2009},{"id":"f13","name":"Inception","aliases":[],"year":2010},
  {"id":"f14","name":"Parasite","aliases":[],"year":2019}
]'),
('test-fruits', '[
  {"id":"fr1","name":"Apple","aliases":[]},{"id":"fr2","name":"Banana","aliases":[]},
  {"id":"fr3","name":"Cherry","aliases":[],"plurals":["Cherries"]},{"id":"fr4","name":"Date","aliases":[]},
  {"id":"fr5","name":"Elderberry","aliases":[]},{"id":"fr6","name":"Fig","aliases":[]},
  {"id":"fr7","name":"Grape","aliases":[]},{"id":"fr8","name":"Kiwi","aliases":["Kiwifruit"]},
  {"id":"fr9","name":"Lemon","aliases":[]},{"id":"fr10","name":"Mango","aliases":[],"plurals":["Mangoes"]},
  {"id":"fr11","name":"Nectarine","aliases":[]},{"id":"fr12","name":"Orange","aliases":[]},
  {"id":"fr13","name":"Papaya","aliases":[]},{"id":"fr14","name":"Quince","aliases":[]},
  {"id":"fr15","name":"Raspberry","aliases":[]},{"id":"fr16","name":"Strawberry","aliases":[]},
  {"id":"fr17","name":"Tangerine","aliases":[]},{"id":"fr18","name":"Watermelon","aliases":[]}
]'),
('test-colors', '[
  {"id":"c1","name":"Amber","aliases":[]},{"id":"c2","name":"Blue","aliases":[]},
  {"id":"c3","name":"Crimson","aliases":[]},{"id":"c4","name":"Cyan","aliases":[]},
  {"id":"c5","name":"Green","aliases":[]},{"id":"c6","name":"Indigo","aliases":[]},
  {"id":"c7","name":"Magenta","aliases":[]},{"id":"c8","name":"Orange","aliases":[]},
  {"id":"c9","name":"Purple","aliases":[]},{"id":"c10","name":"Red","aliases":[]},
  {"id":"c11","name":"Scarlet","aliases":[]},{"id":"c12","name":"Teal","aliases":[]},
  {"id":"c13","name":"Violet","aliases":[]},{"id":"c14","name":"White","aliases":[]},
  {"id":"c15","name":"Yellow","aliases":[]},{"id":"c16","name":"Gray","aliases":["Grey"]}
]'),
('test-countries', '[
  {"id":"k1","name":"Argentina","aliases":[]},{"id":"k2","name":"Brazil","aliases":[]},
  {"id":"k3","name":"Canada","aliases":[]},{"id":"k4","name":"Denmark","aliases":[]},
  {"id":"k5","name":"Egypt","aliases":[]},{"id":"k6","name":"France","aliases":[]},
  {"id":"k7","name":"Germany","aliases":[]},{"id":"k8","name":"Hungary","aliases":[]},
  {"id":"k9","name":"India","aliases":[]},{"id":"k10","name":"Japan","aliases":[]},
  {"id":"k11","name":"Kenya","aliases":[]},{"id":"k12","name":"Laos","aliases":[]},
  {"id":"k13","name":"Mexico","aliases":[]},{"id":"k14","name":"Norway","aliases":[]},
  {"id":"k15","name":"Oman","aliases":[]},{"id":"k16","name":"Peru","aliases":[]},
  {"id":"k17","name":"Qatar","aliases":[]},{"id":"k18","name":"Russia","aliases":[]},
  {"id":"k19","name":"Spain","aliases":[]},{"id":"k20","name":"Thailand","aliases":[]},
  {"id":"k21","name":"Uganda","aliases":[]},{"id":"k22","name":"Vietnam","aliases":["Viet Nam"]},
  {"id":"k23","name":"Yemen","aliases":[]},{"id":"k24","name":"Zambia","aliases":[]},
  {"id":"k25","name":"United States","aliases":["USA","United States of America","America"]},
  {"id":"k26","name":"United Kingdom","aliases":["UK","Britain","Great Britain"]}
]'),
('test-albums', '[
  {"id":"al1","name":"Abbey Road","aliases":[],"year":1969},{"id":"al2","name":"Rumours","aliases":[],"year":1977},
  {"id":"al3","name":"Thriller","aliases":[],"year":1982},{"id":"al4","name":"The Joshua Tree","aliases":[],"year":1987},
  {"id":"al5","name":"Nevermind","aliases":[],"year":1991},{"id":"al6","name":"OK Computer","aliases":[],"year":1997},
  {"id":"al7","name":"Kid A","aliases":[],"year":2000},{"id":"al8","name":"Back to Black","aliases":[],"year":2006},
  {"id":"al9","name":"21","aliases":[],"year":2011},{"id":"al10","name":"Lemonade","aliases":[],"year":2016},
  {"id":"al11","name":"Folklore","aliases":[],"year":2020}
]'),
('test-inventions', '[
  {"id":"in1","name":"Printing press","aliases":[],"year":1440},{"id":"in2","name":"Telescope","aliases":[],"year":1608},
  {"id":"in3","name":"Steam engine","aliases":[],"year":1712},{"id":"in4","name":"Telephone","aliases":[],"year":1876},
  {"id":"in5","name":"Light bulb","aliases":["Lightbulb"],"year":1879},{"id":"in6","name":"Airplane","aliases":["Aeroplane"],"year":1903},
  {"id":"in7","name":"Television","aliases":["TV"],"year":1927},{"id":"in8","name":"Transistor","aliases":[],"year":1947},
  {"id":"in9","name":"Laser","aliases":[],"year":1960},{"id":"in10","name":"Internet","aliases":[],"year":1983},
  {"id":"in11","name":"Smartphone","aliases":[],"year":2007}
]');

update public.categories c set item_count = jsonb_array_length(a.items)
from public.answer_lists a where a.category_id = c.id;

-- ---------------------------------------------------------------- category x axis pairs
insert into public.category_axis_pairs (category_id, axis_id, playable, difficulty, band, stats)
select c.id, x.id, true,
       case x.id when 'alphabetical' then 0.2 when 'longer' then 0.5 else 0.8 end,
       case x.id when 'alphabetical' then 'easy' when 'longer' then 'medium' else 'hard' end,
       '{}'::jsonb
from public.categories c
cross join public.axes x
where x.required_fields <@ c.available_fields;

-- ---------------------------------------------------------------- puzzles (#1 .. #41)
-- For day offset o from today: m = o mod 3 picks the axis (0 alphabetical, 1 newer, 2 longer),
-- so the axis never repeats on consecutive days; categories cycle so none repeats within 6 days.
with days as (
  select o, ((o % 3) + 3) % 3 as m, floor(o / 3.0)::int as b
  from generate_series(-30, 10) as o
)
insert into public.puzzles (number, date, category_id, axis_id, band, source)
select o + 31,
       current_date + o,
       case m
         when 0 then (array['test-animals', 'test-fruits', 'test-colors', 'test-countries'])[((2 * b) % 4 + 4) % 4 + 1]
         when 2 then (array['test-animals', 'test-fruits', 'test-colors', 'test-countries'])[((2 * b + 1) % 4 + 4) % 4 + 1]
         else (array['test-films', 'test-albums', 'test-inventions'])[(b % 3 + 3) % 3 + 1]
       end,
       case m when 0 then 'alphabetical' when 1 then 'newer' else 'longer' end,
       case m when 0 then 'easy' when 1 then 'hard' else 'medium' end,
       'scheduler'
from days;

-- ---------------------------------------------------------------- test users
-- Inserting into auth.users fires handle_new_user(), which creates the profiles.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current,
  phone_change, phone_change_token, reauthentication_token
)
select '00000000-0000-0000-0000-000000000000', u.id::uuid, 'authenticated', 'authenticated', u.email,
       extensions.crypt('password123', extensions.gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb,
       jsonb_build_object('username', u.username), now() - interval '40 days', now(),
       '', '', '', '', '', '', '', ''
from (values
  ('10000000-0000-4000-8000-000000000001', 'admin@ascend.test', 'admin_ascend'),
  ('10000000-0000-4000-8000-000000000002', 'alice@ascend.test', 'alice'),
  ('10000000-0000-4000-8000-000000000003', 'bob@ascend.test', 'bob'),
  ('10000000-0000-4000-8000-000000000004', 'carol@ascend.test', 'carol')
) as u(id, email, username);

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select gen_random_uuid(), u.id, u.id::text,
       jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true, 'phone_verified', false),
       'email', now(), now(), now()
from auth.users u where u.email like '%@ascend.test';

-- Fixed referral codes so e2e tests can open /i/<code>.
update public.profiles set referral_code = 'admin22222', is_admin = true where id = '10000000-0000-4000-8000-000000000001';
update public.profiles set referral_code = 'alice22222' where id = '10000000-0000-4000-8000-000000000002';
update public.profiles set referral_code = 'bobbb22222' where id = '10000000-0000-4000-8000-000000000003';
update public.profiles set referral_code = 'carol22222' where id = '10000000-0000-4000-8000-000000000004';
update public.profiles set created_at = now() - interval '40 days' where id::text like '10000000-0000-4000-8000-%';

insert into public.friendships (user_a, user_b, source)
values ('10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003', 'request');

-- ---------------------------------------------------------------- past daily results
-- Hand-written (not engine-replayed) so history/friends features have data. The results trigger
-- updates streaks and puzzle_stats. alice: days -3, -2, -1 (streak 3); bob: days -2, -1.
-- Rows are inserted oldest day first (streaks depend on order). These dates are mostly before the
-- live window, so the results window guard (migration 0018) is switched off for this session only.
select set_config('ascend.backfill', 'on', false);
create or replace function pg_temp.entry(item text, form text, n int, at_ms int)
returns jsonb language sql as $$
  select jsonb_build_object('itemId', item, 'form', form, 'typed', form, 'atMs', at_ms, 'tight', false,
    'points', jsonb_build_object('base', 100 + 10 * (n - 1), 'tight', 0, 'comboMultiplier', 0, 'speed', 0, 'total', 100 + 10 * (n - 1)))
$$;

insert into public.results (user_id, puzzle_id, mode, score, altitude, best_combo, chain, attempts, started_at, ended_at, created_at)
select r.user_id::uuid, p.id, 'daily', r.score, jsonb_array_length(r.chain), 0, r.chain,
       (select coalesce(jsonb_agg(jsonb_build_object('input', e ->> 'typed', 'atMs', (e ->> 'atMs')::int)), '[]'::jsonb)
        from jsonb_array_elements(r.chain) e),
       (current_date + r.o)::timestamp + interval '15 hours',
       (current_date + r.o)::timestamp + interval '15 hours 1 minute',
       (current_date + r.o)::timestamp + interval '15 hours 1 minute'
from (values
  -- day -3: test-colors x alphabetical
  ('10000000-0000-4000-8000-000000000002', -3, 460,
   jsonb_build_array(pg_temp.entry('c1', 'Amber', 1, 4000), pg_temp.entry('c2', 'Blue', 2, 9000),
                     pg_temp.entry('c4', 'Cyan', 3, 15000), pg_temp.entry('c5', 'Green', 4, 21000))),
  -- day -2: test-inventions x newer
  ('10000000-0000-4000-8000-000000000002', -2, 330,
   jsonb_build_array(pg_temp.entry('in2', 'Telescope', 1, 5000), pg_temp.entry('in4', 'Telephone', 2, 11000),
                     pg_temp.entry('in6', 'Airplane', 3, 18000))),
  ('10000000-0000-4000-8000-000000000003', -2, 210,
   jsonb_build_array(pg_temp.entry('in1', 'Printing press', 1, 6000), pg_temp.entry('in9', 'Laser', 2, 14000))),
  -- day -1: test-countries x longer
  ('10000000-0000-4000-8000-000000000002', -1, 460,
   jsonb_build_array(pg_temp.entry('k16', 'Peru', 1, 3000), pg_temp.entry('k10', 'Japan', 2, 8000),
                     pg_temp.entry('k3', 'Canada', 3, 14000), pg_temp.entry('k7', 'Germany', 4, 20000))),
  ('10000000-0000-4000-8000-000000000003', -1, 600,
   jsonb_build_array(pg_temp.entry('k12', 'Laos', 1, 2500), pg_temp.entry('k6', 'France', 2, 7000),
                     pg_temp.entry('k7', 'Germany', 3, 12000), pg_temp.entry('k20', 'Thailand', 4, 18000),
                     pg_temp.entry('k1', 'Argentina', 5, 25000)))
) as r(user_id, o, score, chain)
join public.puzzles p on p.date = current_date + r.o
order by r.o, r.user_id;
select set_config('ascend.backfill', 'off', false);

-- ---------------------------------------------------------------- entitlements
-- Nobody has the archive entitlement by default. To test the archive locally:
--   select public.grant_entitlement('10000000-0000-4000-8000-000000000004', 'archive', 'admin', null, 'local-test');

-- ---------------------------------------------------------------- vault (pg_cron -> schedule-puzzles)
-- Local values only. The secret must match SCHEDULER_SECRET in supabase/functions/.env.
select vault.create_secret('http://host.docker.internal:54321', 'project_url');
select vault.create_secret('local-scheduler-secret', 'scheduler_secret');
