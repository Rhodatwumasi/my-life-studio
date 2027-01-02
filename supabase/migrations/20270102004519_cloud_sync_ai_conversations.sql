begin;

create table public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null default 'New conversation',
  messages jsonb not null default '[]'::jsonb
    check (jsonb_typeof(messages) = 'array'),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now()
);

create index ai_conversations_owner_updated_idx
  on public.ai_conversations (user_id, updated_at desc);

alter table public.ai_conversations enable row level security;
alter table public.ai_conversations force row level security;

create policy "Users can read their own AI conversations"
  on public.ai_conversations for select to authenticated
  using ((select auth.uid()) = user_id);
create policy "Users can create their own AI conversations"
  on public.ai_conversations for insert to authenticated
  with check ((select auth.uid()) = user_id);
create policy "Users can update their own AI conversations"
  on public.ai_conversations for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "Users can delete their own AI conversations"
  on public.ai_conversations for delete to authenticated
  using ((select auth.uid()) = user_id);

revoke all on public.ai_conversations from public, anon, authenticated;
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.ai_conversations to authenticated;

create trigger ai_conversations_set_updated_at
before update on public.ai_conversations
for each row execute function public.set_updated_at();

commit;
