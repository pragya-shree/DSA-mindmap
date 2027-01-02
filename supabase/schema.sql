-- ============================================================================
-- DSA Patterns Mindmap — Owner-Only Database Schema & Row Level Security (RLS)
-- ============================================================================
-- Run this in your Supabase project's SQL Editor AFTER:
--   1. Creating your single owner account under Authentication -> Users -> Add user
--   2. Disabling public signups under Authentication -> Sign In / Providers -> Email
--      (turn OFF "Allow new users to sign up")
--
-- Then replace the placeholder email in Section 6 (bottom) with your own email
-- and re-run ONLY Section 6 (or replace it before running the whole script).
-- ============================================================================

create extension if not exists pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. Single-owner registry (locks the entire app to exactly ONE user)
-- ----------------------------------------------------------------------------
create table if not exists public.app_owner (
  id            smallint primary key default 1 check (id = 1),
  owner_user_id uuid not null unique references auth.users (id) on delete cascade,
  owner_email   text not null unique check (position('@' in owner_email) > 1),
  created_at    timestamptz not null default now()
);

alter table public.app_owner enable row level security;

revoke all on table public.app_owner from public, anon, authenticated;
grant select on table public.app_owner to authenticated;

drop policy if exists "app_owner_select_owner_only" on public.app_owner;
create policy "app_owner_select_owner_only"
  on public.app_owner
  for select
  to authenticated
  using (
    owner_user_id = (select auth.uid())
    and lower(owner_email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
  );

-- Note: No INSERT / UPDATE / DELETE policies exist on public.app_owner.
-- It can only be managed by a database admin (SQL Editor / service role).

-- ----------------------------------------------------------------------------
-- 2. Server-side ownership helper used by all RLS policies & frontend gate
-- ----------------------------------------------------------------------------
create or replace function public.is_owner()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.app_owner o
    where (select auth.role()) = 'authenticated'
      and o.owner_user_id = (select auth.uid())
      and lower(o.owner_email) = lower(coalesce((select auth.jwt() ->> 'email'), ''))
  );
$$;

revoke all on function public.is_owner() from public, anon;
grant execute on function public.is_owner() to authenticated;

-- ----------------------------------------------------------------------------
-- 3. Before User Created Auth Hook (defense in depth against unauthorized signups)
-- ----------------------------------------------------------------------------
-- Enable this in Supabase Dashboard:
--   Authentication -> Hooks -> Before User Created -> Postgres Function
--   Schema: public   Function: restrict_signup_to_owner
--
-- Even if public signup were accidentally re-enabled or someone called
-- /auth/v1/signup directly with your public anon key, this rejects every email
-- except the authorized owner email in public.app_owner.
create or replace function public.restrict_signup_to_owner(event jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  incoming_email text;
  allowed_email  text;
begin
  incoming_email := lower(trim(coalesce(event -> 'user' ->> 'email', '')));

  select lower(trim(o.owner_email))
    into allowed_email
    from public.app_owner o
   where o.id = 1;

  if allowed_email is null or incoming_email = '' or incoming_email <> allowed_email then
    return jsonb_build_object(
      'error', jsonb_build_object(
        'http_code', 403,
        'message', 'Registration is disabled. Only the authorized owner account is permitted.'
      )
    );
  end if;

  return '{}'::jsonb;
end;
$$;

revoke all on function public.restrict_signup_to_owner(jsonb) from public, anon, authenticated;
grant execute on function public.restrict_signup_to_owner(jsonb) to supabase_auth_admin;

-- ----------------------------------------------------------------------------
-- 4. Application tables (persistent storage across all devices)
-- ----------------------------------------------------------------------------
create table if not exists public.questions (
  id              uuid primary key default gen_random_uuid(),
  owner_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title           text not null default '' check (char_length(title) <= 300),
  url             text not null default '' check (url = '' or url ~* '^https?://'),
  platform        text not null default 'LeetCode' check (char_length(platform) <= 80),
  diff            text not null default 'Medium' check (diff in ('Easy', 'Medium', 'Hard')),
  status          text not null default 'Not Started' check (status in ('Not Started', 'Attempted', 'Solved', 'Revision Needed')),
  links           text[] not null check (cardinality(links) >= 1),
  attempted       date,
  solved          date,
  revisions       date[] not null default '{}'::date[],
  objective       text not null default '',
  observation     text not null default '',
  hint            text not null default '',
  approach        text not null default '',
  logic           text not null default '',
  time_complexity text not null default '',
  space_complexity text not null default '',
  code            text not null default '',
  notes           text not null default '',
  revnote         text not null default '',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists questions_owner_updated_idx
  on public.questions (owner_id, updated_at desc);

create index if not exists questions_owner_solved_idx
  on public.questions (owner_id, solved);

create table if not exists public.custom_patterns (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  topic      text not null check (char_length(trim(topic)) between 1 and 120),
  name       text not null check (char_length(trim(name)) between 1 and 160),
  created_at timestamptz not null default now(),
  constraint custom_patterns_owner_topic_name_key unique (owner_id, topic, name)
);

create index if not exists custom_patterns_owner_topic_idx
  on public.custom_patterns (owner_id, topic);

-- Server-authoritative updated_at & immutable owner_id trigger
create or replace function public.handle_questions_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.owner_id := old.owner_id;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists questions_before_update on public.questions;
create trigger questions_before_update
  before update on public.questions
  for each row
  execute function public.handle_questions_before_update();

-- ----------------------------------------------------------------------------
-- 5. Strict Row Level Security (RLS) on all personal data tables
-- ----------------------------------------------------------------------------
alter table public.questions enable row level security;
alter table public.questions force row level security;

alter table public.custom_patterns enable row level security;
alter table public.custom_patterns force row level security;

-- Revoke everything from public/anon; grant only explicit privileges to authenticated
revoke all on table public.questions from public, anon;
revoke all on table public.custom_patterns from public, anon;

grant select, insert, update, delete on table public.questions to authenticated;
grant select, insert, update, delete on table public.custom_patterns to authenticated;

-- questions policies
drop policy if exists "questions_select_owner_only" on public.questions;
create policy "questions_select_owner_only"
  on public.questions
  for select
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "questions_insert_owner_only" on public.questions;
create policy "questions_insert_owner_only"
  on public.questions
  for insert
  to authenticated
  with check (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "questions_update_owner_only" on public.questions;
create policy "questions_update_owner_only"
  on public.questions
  for update
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner())
  with check (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "questions_delete_owner_only" on public.questions;
create policy "questions_delete_owner_only"
  on public.questions
  for delete
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

-- custom_patterns policies
drop policy if exists "custom_patterns_select_owner_only" on public.custom_patterns;
create policy "custom_patterns_select_owner_only"
  on public.custom_patterns
  for select
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "custom_patterns_insert_owner_only" on public.custom_patterns;
create policy "custom_patterns_insert_owner_only"
  on public.custom_patterns
  for insert
  to authenticated
  with check (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "custom_patterns_update_owner_only" on public.custom_patterns;
create policy "custom_patterns_update_owner_only"
  on public.custom_patterns
  for update
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner())
  with check (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "custom_patterns_delete_owner_only" on public.custom_patterns;
create policy "custom_patterns_delete_owner_only"
  on public.custom_patterns
  for delete
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

-- ----------------------------------------------------------------------------
-- 6. Register your single authorized owner account
-- ----------------------------------------------------------------------------
-- IMPORTANT: Uncomment the block below, replace YOUR_OWNER_EMAIL_HERE with the
-- exact email of the user you created in Authentication -> Users, and run it.
--
do $$
declare
  v_email   constant text := 'pragyashree1667@gmail.com';
  v_user_id uuid;
begin
  select id
    into v_user_id
    from auth.users
   where lower(email) = lower(trim(v_email))
   limit 1;

  if v_user_id is null then
    raise exception 'No user found in auth.users for email "%". Create it first under Authentication -> Users -> Add user.', v_email;
  end if;

  insert into public.app_owner (id, owner_user_id, owner_email)
  values (1, v_user_id, lower(trim(v_email)))
  on conflict (id) do update
    set owner_user_id = excluded.owner_user_id,
        owner_email   = excluded.owner_email;
end;
$$;

-- ----------------------------------------------------------------------------
-- 7. Optional quick RLS verification checks (run separately in SQL Editor)
-- ----------------------------------------------------------------------------
-- Verify anon role is denied access:
--   set local role anon;
--   select * from public.questions;       -- MUST fail: permission denied
--   select * from public.custom_patterns; -- MUST fail: permission denied
--   select * from public.app_owner;       -- MUST fail: permission denied
--   reset role;
--
-- Verify an arbitrary authenticated non-owner UID sees 0 rows and cannot write:
--   set local role authenticated;
--   select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000","email":"intruder@example.com"}', true);
--   select * from public.questions;       -- MUST return 0 rows
--   select public.is_owner();             -- MUST return false
--   reset role;

-- ----------------------------------------------------------------------------
-- 8. Private Voice Explanations (see also supabase/voice_notes.sql)
-- ----------------------------------------------------------------------------
-- For existing projects, run supabase/voice_notes.sql separately.
-- Fresh projects get the same table, private bucket, and RLS policies below.
create table if not exists public.question_recordings (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  question_id      uuid not null references public.questions (id) on delete cascade,
  label            text not null default '' check (char_length(label) <= 120),
  storage_path     text not null unique check (char_length(trim(storage_path)) between 1 and 500),
  mime_type        text not null default 'audio/webm' check (char_length(trim(mime_type)) between 1 and 100),
  duration_seconds integer not null default 0 check (duration_seconds >= 0 and duration_seconds <= 86400),
  size_bytes       bigint not null default 0 check (size_bytes >= 0 and size_bytes <= 26214400),
  recorded_at      timestamptz not null default now(),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists question_recordings_owner_question_idx
  on public.question_recordings (owner_id, question_id, recorded_at desc);

create or replace function public.handle_question_recordings_before_update()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.owner_id := old.owner_id;
  new.question_id := old.question_id;
  new.created_at := old.created_at;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists question_recordings_before_update on public.question_recordings;
create trigger question_recordings_before_update
  before update on public.question_recordings
  for each row
  execute function public.handle_question_recordings_before_update();

alter table public.question_recordings enable row level security;
alter table public.question_recordings force row level security;

revoke all on table public.question_recordings from public, anon;
grant select, insert, update, delete on table public.question_recordings to authenticated;

drop policy if exists "question_recordings_select_owner_only" on public.question_recordings;
create policy "question_recordings_select_owner_only"
  on public.question_recordings
  for select
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

drop policy if exists "question_recordings_insert_owner_only" on public.question_recordings;
create policy "question_recordings_insert_owner_only"
  on public.question_recordings
  for insert
  to authenticated
  with check (
    owner_id = (select auth.uid())
    and public.is_owner()
    and storage_path like ((select auth.uid())::text || '/' || question_id::text || '/%')
    and exists (
      select 1
      from public.questions q
      where q.id = question_id
        and q.owner_id = (select auth.uid())
    )
  );

drop policy if exists "question_recordings_update_owner_only" on public.question_recordings;
create policy "question_recordings_update_owner_only"
  on public.question_recordings
  for update
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner())
  with check (
    owner_id = (select auth.uid())
    and public.is_owner()
    and storage_path like ((select auth.uid())::text || '/' || question_id::text || '/%')
  );

drop policy if exists "question_recordings_delete_owner_only" on public.question_recordings;
create policy "question_recordings_delete_owner_only"
  on public.question_recordings
  for delete
  to authenticated
  using (owner_id = (select auth.uid()) and public.is_owner());

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'voice-notes',
  'voice-notes',
  false,
  26214400,
  array[
    'audio/webm',
    'audio/mp4',
    'audio/ogg',
    'audio/mpeg',
    'audio/wav',
    'audio/x-m4a',
    'audio/aac'
  ]
)
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "voice_notes_select_owner_only" on storage.objects;
create policy "voice_notes_select_owner_only"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_owner()
  );

drop policy if exists "voice_notes_insert_owner_only" on storage.objects;
create policy "voice_notes_insert_owner_only"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'voice-notes'
    and array_length(storage.foldername(name), 1) = 2
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_owner()
    and exists (
      select 1
      from public.questions q
      where q.id::text = (storage.foldername(name))[2]
        and q.owner_id = (select auth.uid())
    )
  );

drop policy if exists "voice_notes_update_owner_only" on storage.objects;
create policy "voice_notes_update_owner_only"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_owner()
  )
  with check (
    bucket_id = 'voice-notes'
    and array_length(storage.foldername(name), 1) = 2
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_owner()
  );

drop policy if exists "voice_notes_delete_owner_only" on storage.objects;
create policy "voice_notes_delete_owner_only"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'voice-notes'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_owner()
  );
