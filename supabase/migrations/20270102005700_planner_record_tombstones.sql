begin;

alter table public.planner_records
  add column if not exists is_deleted boolean not null default false;

commit;
