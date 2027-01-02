begin;

create extension if not exists pgtap with schema extensions;
select plan(32);

select extensions.has_table('public', 'profiles');
select extensions.has_table('public', 'planner_records');
select extensions.has_table('public', 'legacy_migrations');
select extensions.has_policy('public', 'profiles', 'Users can read their own profile');
select extensions.has_policy('public', 'planner_records', 'Users can read their own planner records');
select extensions.has_policy('public', 'legacy_migrations', 'Users can read their own migration status');
select extensions.is(
  (select bucket.public from storage.buckets as bucket where bucket.id = 'vision-boards'),
  false,
  'Vision-board bucket is private'
);
select extensions.has_policy('storage', 'objects', 'Users can read their own vision-board images');
select extensions.has_policy('storage', 'objects', 'Users can upload their own vision-board images');
select extensions.has_policy('storage', 'objects', 'Users can update their own vision-board images');
select extensions.has_policy('storage', 'objects', 'Users can delete their own vision-board images');

insert into auth.users (
  id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values
  (
    '11111111-1111-4111-8111-111111111111', 'authenticated', 'authenticated',
    'foundation-one@example.test', '', pg_catalog.now(), '{}'::jsonb, '{}'::jsonb,
    pg_catalog.now(), pg_catalog.now()
  ),
  (
    '22222222-2222-4222-8222-222222222222', 'authenticated', 'authenticated',
    'foundation-two@example.test', '', pg_catalog.now(), '{}'::jsonb, '{}'::jsonb,
    pg_catalog.now(), pg_catalog.now()
  ),
  (
    '33333333-3333-4333-8333-333333333333', 'authenticated', 'authenticated',
    'foundation-three@example.test', '', pg_catalog.now(), '{}'::jsonb, '{}'::jsonb,
    pg_catalog.now(), pg_catalog.now()
  );

insert into public.planner_records (user_id, collection, payload)
values
  ('11111111-1111-4111-8111-111111111111', 'journal', '{"body":"user one private entry"}'),
  ('22222222-2222-4222-8222-222222222222', 'journal', '{"body":"user two private entry"}');
update public.profiles
  set display_name = 'Existing cloud name', theme = 'forest'
  where id = '33333333-3333-4333-8333-333333333333';
insert into storage.objects (bucket_id, name)
values
  ('vision-boards', '11111111-1111-4111-8111-111111111111/one.jpg'),
  ('vision-boards', '22222222-2222-4222-8222-222222222222/two.jpg');

set local role authenticated;
select pg_catalog.set_config(
  'request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true
);
select pg_catalog.set_config(
  'request.jwt.claim.role', 'authenticated', true
);
select pg_catalog.set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}',
  true
);

select extensions.is(
  (select count(*)::integer from public.profiles),
  1,
  'A user can see only their own profile'
);
select extensions.is(
  (select count(*)::integer from public.planner_records),
  1,
  'A user can see only their own planner records'
);
insert into public.planner_records (user_id, collection, position, payload, legacy_key)
values (
  '11111111-1111-4111-8111-111111111111',
  'tasks',
  0,
  '{"_cloudKey":"tasks:deleted","text":"private task"}',
  'sync:tasks:tasks:deleted'
);
update public.planner_records
  set payload = '{"_cloudKey":"tasks:deleted"}',
      is_deleted = true
  where legacy_key = 'sync:tasks:tasks:deleted';
insert into public.planner_records (user_id, collection, position, payload, legacy_key, is_deleted)
values (
  '11111111-1111-4111-8111-111111111111',
  'tasks',
  0,
  '{"_cloudKey":"tasks:deleted","text":"stale private task"}',
  'sync:tasks:tasks:deleted',
  false
)
on conflict (user_id, legacy_key) do update
  set payload = excluded.payload,
      is_deleted = excluded.is_deleted;
select extensions.is(
  (select is_deleted from public.planner_records where legacy_key = 'sync:tasks:tasks:deleted'),
  true,
  'A stale upsert cannot resurrect a tombstoned record'
);
select extensions.is(
  (select payload from public.planner_records where legacy_key = 'sync:tasks:tasks:deleted'),
  '{"_cloudKey":"tasks:deleted"}'::jsonb,
  'A stale upsert cannot restore payload data into a tombstone'
);
select extensions.is(
  (select count(*)::integer from storage.objects where bucket_id = 'vision-boards'),
  1,
  'A user can see only their own private vision-board files'
);
select extensions.is(
  (select count(*)::integer from public.profiles
    where id = '22222222-2222-4222-8222-222222222222'),
  0,
  'A user cannot read another profile'
);
select extensions.lives_ok(
  $$insert into public.planner_records (user_id, collection, payload)
    values ('11111111-1111-4111-8111-111111111111', 'goals', '{"text":"my goal"}')$$,
  'A user can add a record to their own planner'
);
select extensions.throws_ok(
  $$insert into public.planner_records (user_id, collection, payload)
    values ('22222222-2222-4222-8222-222222222222', 'goals', '{"text":"not mine"}')$$,
  '42501',
  null,
  'A user cannot insert a record for another account'
);
select extensions.is(
  (with changed as (
    update public.planner_records set payload = '{"body":"changed"}'
    where user_id = '22222222-2222-4222-8222-222222222222'
    returning id
  ) select count(*)::integer from changed),
  0,
  'A user cannot update another account record'
);
select extensions.is(
  (with removed as (
    delete from public.planner_records
    where user_id = '22222222-2222-4222-8222-222222222222'
    returning id
  ) select count(*)::integer from removed),
  0,
  'A user cannot delete another account record'
);

select pg_catalog.set_config(
  'request.jwt.claim.sub', '33333333-3333-4333-8333-333333333333', true
);
select pg_catalog.set_config(
  'request.jwt.claims',
  '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}',
  true
);

select extensions.is(
  public.import_legacy_planner_data(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '{
      "name":"Migrated planner",
      "avatar":"🌷",
      "theme":"rose",
      "tasks":[{"text":"Keep this task","when":"","cat":"Personal","done":false}],
      "events":[],
      "goals":[],
      "prayers":[],
      "bible":[],
      "journal":[{"title":"A private page","date":"2027-01-01","body":"keep this entry"}],
      "posts":[],
      "transactions":[],
      "meals":[],
      "habits":[],
      "shopping":[],
      "wishlist":[],
      "books":[],
      "notes":[],
      "settings":{"modules":["planner"],"setupComplete":true}
    }'::jsonb
  ) ->> 'status',
  'imported',
  'Legacy planner data imports atomically for its owner'
);
select extensions.is(
  (select count(*)::integer from public.planner_records
    where user_id = '33333333-3333-4333-8333-333333333333'),
  2,
  'The import preserves each legacy list item as a separate record'
);
select extensions.is(
  (select count(*)::integer from public.legacy_migrations
    where user_id = '33333333-3333-4333-8333-333333333333'
      and source_data ->> 'name' = 'Migrated planner'),
  1,
  'The exact source data remains available until the user confirms migration'
);
select extensions.is(
  (select display_name || ':' || theme from public.profiles
    where id = '33333333-3333-4333-8333-333333333333'),
  'Existing cloud name:forest',
  'Migration does not overwrite profile fields already set in the cloud'
);
select extensions.is(
  public.import_legacy_planner_data(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '{
      "name":"Migrated planner",
      "avatar":"🌷",
      "theme":"rose",
      "tasks":[{"text":"Keep this task","when":"","cat":"Personal","done":false}],
      "events":[],"goals":[],"prayers":[],"bible":[],
      "journal":[{"title":"A private page","date":"2027-01-01","body":"keep this entry"}],
      "posts":[],"transactions":[],"meals":[],"habits":[],"shopping":[],
      "wishlist":[],"books":[],"notes":[],
      "settings":{"modules":["planner"],"setupComplete":true}
    }'::jsonb
  ) ->> 'status',
  'imported',
  'A retry with the same migration ID and source is safe'
);
select extensions.is(
  (select count(*)::integer from public.planner_records
    where user_id = '33333333-3333-4333-8333-333333333333'),
  2,
  'A retry does not duplicate planner records'
);
select extensions.is(
  (select count(*)::integer from public.legacy_migrations),
  0,
  'Another account cannot see the migration snapshot'
);
select extensions.is(
  public.confirm_legacy_planner_migration('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  true,
  'The owner can confirm a reviewed migration'
);
select extensions.is(
  (select source_data is null and status = 'confirmed'
    from public.legacy_migrations
    where id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  true,
  'Confirmation removes the private migration copy but retains its status'
);
select extensions.is(
  public.import_legacy_planner_data(
    'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    '{"name":"different retry"}'::jsonb
  ) ->> 'status',
  'confirmed',
  'A repeated request cannot recreate data after confirmation'
);
select extensions.throws_ok(
  $$select public.import_legacy_planner_data(
    'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    '{"name":"second import"}'::jsonb
  )$$,
  '23505',
  null,
  'A second import cannot overwrite an existing planner'
);

select * from extensions.finish();
rollback;
