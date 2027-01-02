-- ============================================================================
-- DSA Patterns Mindmap — Private Voice Explanations (Storage + Metadata + RLS)
-- ============================================================================
-- Safe to run on an existing project AFTER supabase/schema.sql has been applied.
-- All statements are idempotent.
--
-- Security guarantees:
--   1. Creates a strictly PRIVATE storage bucket: "voice-notes" (public = false)
--   2. Rejects all anon / unauthenticated access to both metadata and audio files
--   3. Restricts SELECT / INSERT / UPDATE / DELETE to the single owner verified
--      by public.is_owner() and matching auth.uid()
--   4. Scopes every file path to <owner_id>/<question_id>/<recording_id>.<ext>
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Metadata table (no audio blobs stored in Postgres / questions table)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 2. Strict Row Level Security on public.question_recordings
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 3. Private Supabase Storage bucket ("voice-notes")
-- ----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'voice-notes',
  'voice-notes',
  false,
  26214400, -- 25 MB per recording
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

-- ----------------------------------------------------------------------------
-- 4. Strict Storage RLS policies on storage.objects for "voice-notes"
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 5. Optional quick RLS verification checks (run separately in SQL Editor)
-- ----------------------------------------------------------------------------
-- Verify bucket is strictly private:
--   select id, public, file_size_limit from storage.buckets where id = 'voice-notes';
--   -- MUST show public = false
--
-- Verify anon role cannot read metadata:
--   set local role anon;
--   select * from public.question_recordings; -- MUST fail: permission denied
--   reset role;
--
-- Verify non-owner authenticated JWT sees 0 rows in both metadata and storage:
--   set local role authenticated;
--   select set_config('request.jwt.claims', '{"role":"authenticated","sub":"00000000-0000-0000-0000-000000000000","email":"intruder@example.com"}', true);
--   select * from public.question_recordings; -- MUST return 0 rows
--   select * from storage.objects where bucket_id = 'voice-notes'; -- MUST return 0 rows
--   reset role;
