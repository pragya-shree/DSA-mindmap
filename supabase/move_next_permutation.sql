-- ============================================================================
-- Move "Next Permutation" -> Arrays | Special Tricks & Observations
-- ============================================================================
-- Run this once in Supabase Dashboard -> SQL Editor.
--
-- Safety guarantees:
--   - Updates the EXISTING row in place (never creates a duplicate question).
--   - Preserves id, title, url, platform, diff, status, attempted, solved,
--     revisions, notes, hint, objective, observation, approach, logic,
--     time/space complexity, code, revnote, owner_id, and created_at.
--   - Preserves all linked voice recordings (public.question_recordings and
--     storage objects reference question_id, which does NOT change).
--   - Fails loudly if more than one matching row is found so you can review
--     manually instead of modifying unintended records.
-- ============================================================================

-- Preview matching row(s) first:
select id, title, links, status, solved, updated_at
  from public.questions
 where lower(trim(title)) = 'next permutation';

do $$
declare
  v_count integer;
  v_id    uuid;
begin
  select count(*), (array_agg(id))[1]
    into v_count, v_id
    from public.questions
   where lower(trim(title)) = 'next permutation';

  if v_count = 0 then
    raise notice 'No existing question titled "Next Permutation" was found. Nothing changed.';
    return;
  end if;

  if v_count > 1 then
    raise exception 'Found % questions titled "Next Permutation". Resolve manually by id so no unintended record is moved.', v_count;
  end if;

  update public.questions
     set links = array['Arrays|Special Tricks & Observations']
   where id = v_id;

  raise notice 'Moved "Next Permutation" (id=%) to Arrays|Special Tricks & Observations.', v_id;
end;
$$;

-- Verify the moved question and its preserved voice recording count:
select
  q.id,
  q.title,
  q.links,
  q.status,
  q.solved,
  q.updated_at,
  (select count(*) from public.question_recordings r where r.question_id = q.id) as voice_recording_count
from public.questions q
where lower(trim(q.title)) = 'next permutation';
