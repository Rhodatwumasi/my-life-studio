begin;

alter table public.planner_records
  add column if not exists is_deleted boolean not null default false;

create or replace function public.preserve_planner_record_tombstone()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_deleted then
    return old;
  end if;
  return new;
end;
$$;

create trigger planner_records_preserve_tombstones
before update on public.planner_records
for each row execute function public.preserve_planner_record_tombstone();

revoke all on function public.preserve_planner_record_tombstone() from public, anon, authenticated;

commit;
