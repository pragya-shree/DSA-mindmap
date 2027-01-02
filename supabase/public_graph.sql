-- ============================================================================
-- DSA Patterns Mindmap — Leak-Proof Public Read-Only Graph Projection
-- ============================================================================
-- Run this once in Supabase Dashboard -> SQL Editor AFTER supabase/schema.sql.
-- Safe and idempotent to re-run.
--
-- Security architecture:
--   - Does NOT modify or weaken any existing RLS policy on public.questions,
--     public.custom_patterns, public.question_recordings, public.app_owner,
--     or the private "voice-notes" Storage bucket.
--   - Creates SEPARATE public-safe projection tables that literally DO NOT
--     CONTAIN any personal data:
--       * public.public_graph_patterns (topic, name)
--       * public.public_graph_nodes    (node_key, title, links)
--   - NO notes, hints, code, URLs, difficulty, status, solved/attempted dates,
--     revisions, voice recordings, storage paths, owner_id, timestamps, or real
--     question IDs exist on the public tables.
--   - Internal mapping (public.public_graph_map) is fully locked down with
--     zero grants to anon or authenticated.
--   - anon & authenticated have strictly SELECT-only access to the projection
--     tables (zero INSERT / UPDATE / DELETE privileges or policies).
--   - SECURITY DEFINER triggers automatically keep the projection tables in
--     sync whenever the authenticated owner mutates questions or patterns.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Public-safe projection tables (structure & labels ONLY)
-- ----------------------------------------------------------------------------
create table if not exists public.public_graph_patterns (
  topic text not null check (char_length(trim(topic)) between 1 and 120),
  name  text not null check (char_length(trim(name)) between 1 and 160),
  primary key (topic, name)
);

create table if not exists public.public_graph_nodes (
  node_key uuid primary key default gen_random_uuid(),
  title    text not null check (char_length(trim(title)) between 1 and 300),
  links    text[] not null check (cardinality(links) >= 1)
);

-- Private bridge table (maps real question_id -> random public node_key)
-- Completely inaccessible to both anon and authenticated clients.
create table if not exists public.public_graph_map (
  question_id uuid primary key references public.questions (id) on delete cascade,
  node_key    uuid not null unique references public.public_graph_nodes (node_key) on delete cascade
);

-- ----------------------------------------------------------------------------
-- 2. Strict Row Level Security & privilege lockdown
-- ----------------------------------------------------------------------------
alter table public.public_graph_patterns enable row level security;
alter table public.public_graph_patterns force row level security;

alter table public.public_graph_nodes enable row level security;
alter table public.public_graph_nodes force row level security;

alter table public.public_graph_map enable row level security;
alter table public.public_graph_map force row level security;

revoke all on table public.public_graph_patterns from public, anon, authenticated;
revoke all on table public.public_graph_nodes from public, anon, authenticated;
revoke all on table public.public_graph_map from public, anon, authenticated;

-- Strictly read-only SELECT grants on the two public-safe projection tables
grant select on table public.public_graph_patterns to anon, authenticated;
grant select on table public.public_graph_nodes to anon, authenticated;

drop policy if exists "public_graph_patterns_select_all" on public.public_graph_patterns;
create policy "public_graph_patterns_select_all"
  on public.public_graph_patterns
  for select
  to anon, authenticated
  using (true);

drop policy if exists "public_graph_nodes_select_all" on public.public_graph_nodes;
create policy "public_graph_nodes_select_all"
  on public.public_graph_nodes
  for select
  to anon, authenticated
  using (true);

-- Note: public.public_graph_map intentionally has ZERO policies and ZERO grants.

-- ----------------------------------------------------------------------------
-- 3. Trigger functions (server-side only; NOT callable via client RPC)
-- ----------------------------------------------------------------------------
create or replace function public.sync_public_graph_question_upsert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_title    text;
  v_node_key uuid;
begin
  -- Skip unnecessary writes when only private fields (notes, status, etc.) change
  if tg_op = 'UPDATE'
     and old.title is not distinct from new.title
     and old.links is not distinct from new.links then
    return new;
  end if;

  v_title := trim(coalesce(new.title, ''));

  select m.node_key
    into v_node_key
    from public.public_graph_map m
   where m.question_id = new.id;

  -- Never publish blank/untitled drafts to the public graph
  if v_title = '' then
    if v_node_key is not null then
      delete from public.public_graph_nodes where node_key = v_node_key;
    end if;
    return new;
  end if;

  if v_node_key is not null then
    update public.public_graph_nodes
       set title = v_title,
           links = new.links
     where node_key = v_node_key;
  else
    insert into public.public_graph_nodes (title, links)
    values (v_title, new.links)
    returning node_key into v_node_key;

    insert into public.public_graph_map (question_id, node_key)
    values (new.id, v_node_key);
  end if;

  return new;
end;
$$;

create or replace function public.sync_public_graph_question_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_node_key uuid;
begin
  -- Runs BEFORE DELETE so public_graph_map row still exists before FK cascade
  select m.node_key
    into v_node_key
    from public.public_graph_map m
   where m.question_id = old.id;

  if v_node_key is not null then
    delete from public.public_graph_nodes where node_key = v_node_key;
  end if;

  return old;
end;
$$;

create or replace function public.sync_public_graph_pattern()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.public_graph_patterns (topic, name)
    values (new.topic, new.name)
    on conflict (topic, name) do nothing;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if old.topic is distinct from new.topic or old.name is distinct from new.name then
      if not exists (
        select 1 from public.custom_patterns c
         where c.topic = old.topic and c.name = old.name
      ) then
        delete from public.public_graph_patterns
         where topic = old.topic and name = old.name;
      end if;

      insert into public.public_graph_patterns (topic, name)
      values (new.topic, new.name)
      on conflict (topic, name) do nothing;
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if not exists (
      select 1 from public.custom_patterns c
       where c.topic = old.topic and c.name = old.name
    ) then
      delete from public.public_graph_patterns
       where topic = old.topic and name = old.name;
    end if;
    return old;
  end if;

  return null;
end;
$$;

revoke all on function public.sync_public_graph_question_upsert() from public, anon, authenticated;
revoke all on function public.sync_public_graph_question_delete() from public, anon, authenticated;
revoke all on function public.sync_public_graph_pattern() from public, anon, authenticated;

drop trigger if exists questions_public_graph_upsert on public.questions;
create trigger questions_public_graph_upsert
  after insert or update on public.questions
  for each row
  execute function public.sync_public_graph_question_upsert();

drop trigger if exists questions_public_graph_delete on public.questions;
create trigger questions_public_graph_delete
  before delete on public.questions
  for each row
  execute function public.sync_public_graph_question_delete();

drop trigger if exists custom_patterns_public_graph_sync on public.custom_patterns;
create trigger custom_patterns_public_graph_sync
  after insert or update or delete on public.custom_patterns
  for each row
  execute function public.sync_public_graph_pattern();

-- ----------------------------------------------------------------------------
-- 4. One-time idempotent backfill from existing owner data (labels ONLY)
-- ----------------------------------------------------------------------------
insert into public.public_graph_patterns (topic, name)
select distinct topic, name
  from public.custom_patterns
on conflict (topic, name) do nothing;

do $$
declare
  rec        record;
  v_node_key uuid;
begin
  for rec in
    select q.id, trim(q.title) as title, q.links
      from public.questions q
     where char_length(trim(coalesce(q.title, ''))) > 0
       and not exists (
         select 1 from public.public_graph_map m where m.question_id = q.id
       )
  loop
    insert into public.public_graph_nodes (title, links)
    values (rec.title, rec.links)
    returning node_key into v_node_key;

    insert into public.public_graph_map (question_id, node_key)
    values (rec.id, v_node_key);
  end loop;
end;
$$;

-- ----------------------------------------------------------------------------
-- 5. Security verification checks (run separately in SQL Editor)
-- ----------------------------------------------------------------------------
-- Confirm anon can ONLY read safe labels and CANNOT read private tables or write:
--   set local role anon;
--   select title, links from public.public_graph_nodes;       -- MUST succeed (titles & links ONLY)
--   select topic, name from public.public_graph_patterns;     -- MUST succeed (topic & name ONLY)
--   select * from public.public_graph_map;                    -- MUST fail: permission denied
--   select * from public.questions;                           -- MUST fail: permission denied
--   select * from public.custom_patterns;                     -- MUST fail: permission denied
--   select * from public.question_recordings;                 -- MUST fail: permission denied
--   select * from public.app_owner;                           -- MUST fail: permission denied
--   insert into public.public_graph_nodes (title, links)
--     values ('Hack', array['Arrays|Two Pointers']);          -- MUST fail: permission denied
--   reset role;
