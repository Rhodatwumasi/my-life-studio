begin;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  avatar text,
  theme text check (theme is null or theme in ('rose', 'burgundy', 'forest', 'cream', 'pink')),
  preferences jsonb not null default '{}'::jsonb
    check (jsonb_typeof(preferences) = 'object'),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create table public.planner_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  collection text not null check (collection in (
    'tasks', 'events', 'goals', 'prayers', 'bible', 'journal', 'posts',
    'transactions', 'meals', 'habits', 'shopping', 'wishlist', 'books', 'notes'
  )),
  position integer not null default 0 check (position >= 0),
  payload jsonb not null check (jsonb_typeof(payload) in ('object', 'string')),
  legacy_key text,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  constraint planner_records_legacy_key_unique unique (user_id, legacy_key)
);

create index planner_records_owner_collection_position_idx
  on public.planner_records (user_id, collection, position);
create index planner_records_events_date_idx
  on public.planner_records (user_id, (payload ->> 'date'))
  where collection = 'events';

create table public.legacy_migrations (
  id uuid primary key,
  user_id uuid not null unique references auth.users (id) on delete cascade,
  source_schema_version smallint not null default 1 check (source_schema_version = 1),
  source_record_count integer not null check (source_record_count >= 0),
  source_data jsonb,
  status text not null default 'imported' check (status in ('imported', 'confirmed')),
  imported_at timestamptz not null default pg_catalog.now(),
  confirmed_at timestamptz,
  constraint legacy_migration_snapshot_state check (
    (status = 'imported' and source_data is not null and confirmed_at is null)
    or (status = 'confirmed' and source_data is null and confirmed_at is not null)
  )
);

create function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

create trigger profiles_set_updated_at
before update on public.profiles
for each row execute function public.set_updated_at();

create trigger planner_records_set_updated_at
before update on public.planner_records
for each row execute function public.set_updated_at();

create function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id) values (new.id);
  return new;
end;
$$;

create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.create_profile_for_new_user();

alter table public.profiles enable row level security;
alter table public.profiles force row level security;
alter table public.planner_records enable row level security;
alter table public.planner_records force row level security;
alter table public.legacy_migrations enable row level security;
alter table public.legacy_migrations force row level security;

create policy "Users can read their own profile"
  on public.profiles for select to authenticated
  using ((select auth.uid()) = id);
create policy "Users can update their own profile"
  on public.profiles for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy "Users can read their own planner records"
  on public.planner_records for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can create their own planner records"
  on public.planner_records for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "Users can update their own planner records"
  on public.planner_records for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "Users can delete their own planner records"
  on public.planner_records for delete to authenticated
  using ((select auth.uid()) = user_id);

create policy "Users can read their own migration status"
  on public.legacy_migrations for select to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.profiles, public.planner_records, public.legacy_migrations
  from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select on public.profiles to authenticated;
grant update (display_name, avatar, theme, preferences)
  on public.profiles to authenticated;
grant select, insert, update, delete on public.planner_records to authenticated;
grant select on public.legacy_migrations to authenticated;

create or replace function public.import_legacy_planner_data(
  p_migration_id uuid,
  p_legacy_data jsonb,
  p_vision_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_collections text[] := array[
    'tasks', 'events', 'goals', 'prayers', 'bible', 'journal', 'posts',
    'transactions', 'meals', 'habits', 'shopping', 'wishlist', 'books', 'notes'
  ];
  v_collection text;
  v_item jsonb;
  v_position bigint;
  v_record_count integer := 0;
  v_settings jsonb;
  v_preferences jsonb;
  v_existing public.legacy_migrations%rowtype;
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Authentication is required.';
  end if;
  if p_migration_id is null then
    raise exception using errcode = '22023', message = 'A migration ID is required.';
  end if;
  if p_legacy_data is null or jsonb_typeof(p_legacy_data) <> 'object' then
    raise exception using errcode = '22023', message = 'Legacy planner data must be a JSON object.';
  end if;
  if p_legacy_data ? 'settings'
    and jsonb_typeof(p_legacy_data -> 'settings') <> 'object' then
    raise exception using errcode = '22023', message = 'Planner settings must be a JSON object.';
  end if;
  if p_legacy_data ? 'name' and jsonb_typeof(p_legacy_data -> 'name') <> 'string' then
    raise exception using errcode = '22023', message = 'The display name must be text.';
  end if;
  if p_legacy_data ? 'avatar' and jsonb_typeof(p_legacy_data -> 'avatar') <> 'string' then
    raise exception using errcode = '22023', message = 'The avatar must be text.';
  end if;
  if p_legacy_data ? 'theme'
    and (jsonb_typeof(p_legacy_data -> 'theme') <> 'string'
      or p_legacy_data ->> 'theme' not in ('rose', 'burgundy', 'forest', 'cream', 'pink')) then
    raise exception using errcode = '22023', message = 'The planner theme is invalid.';
  end if;

  for v_collection in select unnest(v_collections)
  loop
    if p_legacy_data ? v_collection then
      if jsonb_typeof(p_legacy_data -> v_collection) <> 'array' then
        raise exception using errcode = '22023', message = 'A planner collection is not a JSON array.';
      end if;
      if exists (
        select 1
        from jsonb_array_elements(p_legacy_data -> v_collection) as entry(value)
        where jsonb_typeof(entry.value) not in ('object', 'string')
      ) then
        raise exception using errcode = '22023', message = 'A planner item has an unsupported value.';
      end if;
      v_record_count := v_record_count + jsonb_array_length(p_legacy_data -> v_collection);
    end if;
  end loop;

  v_settings := coalesce(p_legacy_data -> 'settings', '{}'::jsonb);
  if v_settings ? 'vision' and jsonb_typeof(v_settings -> 'vision') not in ('string', 'null') then
    raise exception using errcode = '22023', message = 'The vision-board image value is invalid.';
  end if;
  if nullif(v_settings ->> 'vision', '') is not null then
    if p_vision_path is null
      or left(p_vision_path, pg_catalog.length(v_user_id::text) + 1) <> (v_user_id::text || '/') then
      raise exception using errcode = '22023', message = 'Upload the vision-board image to your private storage first.';
    end if;
    if not exists (
      select 1
      from storage.objects as o
      where o.bucket_id = 'vision-boards'
        and o.name = p_vision_path
        and o.metadata ->> 'mimetype' in ('image/jpeg', 'image/png', 'image/webp')
    ) then
      raise exception using errcode = '22023', message = 'The private vision-board image could not be verified.';
    end if;
  elsif p_vision_path is not null then
    raise exception using errcode = '22023', message = 'A vision-board path was supplied without a saved image.';
  end if;

  select *
    into v_existing
    from public.legacy_migrations
    where user_id = v_user_id;
  if found then
    if v_existing.id <> p_migration_id then
      raise exception using errcode = '23505', message = 'This account already has a legacy migration.';
    end if;
    if v_existing.source_data is not null and v_existing.source_data <> p_legacy_data then
      raise exception using errcode = '23505', message = 'Retry data does not match the saved migration.';
    end if;
    return jsonb_build_object(
      'migration_id', v_existing.id,
      'record_count', v_existing.source_record_count,
      'status', v_existing.status
    );
  end if;

  if exists (select 1 from public.planner_records where user_id = v_user_id) then
    raise exception using errcode = '23505', message = 'Import is only available for an empty planner.';
  end if;
  if not exists (
    select 1 from public.profiles
    where id = v_user_id and preferences = '{}'::jsonb
  ) then
    raise exception using errcode = '23505', message = 'Complete migration review before adding profile data.';
  end if;

  v_settings := v_settings - 'vision';
  if p_vision_path is not null then
    v_settings := v_settings || jsonb_build_object('visionPath', p_vision_path);
  end if;
  v_preferences := p_legacy_data - array[
    'name', 'avatar', 'theme', 'tasks', 'events', 'goals', 'prayers', 'bible',
    'journal', 'posts', 'transactions', 'meals', 'habits', 'shopping',
    'wishlist', 'books', 'notes', 'settings'
  ];
  v_preferences := jsonb_set(v_preferences, '{settings}', v_settings, true);

  insert into public.legacy_migrations (
    id, user_id, source_record_count, source_data
  ) values (
    p_migration_id, v_user_id, v_record_count, p_legacy_data
  );

  update public.profiles
    set display_name = coalesce(display_name, p_legacy_data ->> 'name'),
        avatar = coalesce(avatar, p_legacy_data ->> 'avatar'),
        theme = coalesce(theme, p_legacy_data ->> 'theme'),
        preferences = v_preferences
    where id = v_user_id;

  for v_collection in select unnest(v_collections)
  loop
    if p_legacy_data ? v_collection then
      for v_item, v_position in
        select entry.value, entry.ordinality - 1
        from jsonb_array_elements(p_legacy_data -> v_collection)
          with ordinality as entry(value, ordinality)
      loop
        insert into public.planner_records (
          user_id, collection, position, payload, legacy_key
        ) values (
          v_user_id,
          v_collection,
          v_position::integer,
          v_item,
          p_migration_id::text || ':' || v_collection || ':' || v_position::text
        );
      end loop;
    end if;
  end loop;

  return jsonb_build_object(
    'migration_id', p_migration_id,
    'record_count', v_record_count,
    'status', 'imported'
  );
end;
$$;

create or replace function public.confirm_legacy_planner_migration(p_migration_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception using errcode = '42501', message = 'Authentication is required.';
  end if;

  update public.legacy_migrations
    set status = 'confirmed',
        source_data = null,
        confirmed_at = pg_catalog.now()
    where id = p_migration_id
      and user_id = v_user_id
      and status = 'imported';
  return found;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke all on function public.create_profile_for_new_user() from public, anon, authenticated;
revoke all on function public.import_legacy_planner_data(uuid, jsonb, text) from public, anon, authenticated;
revoke all on function public.confirm_legacy_planner_migration(uuid) from public, anon, authenticated;
grant execute on function public.import_legacy_planner_data(uuid, jsonb, text) to authenticated;
grant execute on function public.confirm_legacy_planner_migration(uuid) to authenticated;

insert into storage.buckets (
  id, name, public, file_size_limit, allowed_mime_types
) values (
  'vision-boards',
  'vision-boards',
  false,
  2097152,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy "Users can read their own vision-board images"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'vision-boards'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Users can upload their own vision-board images"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'vision-boards'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Users can update their own vision-board images"
  on storage.objects for update to authenticated
  using (
    bucket_id = 'vision-boards'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  )
  with check (
    bucket_id = 'vision-boards'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "Users can delete their own vision-board images"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'vision-boards'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

commit;
