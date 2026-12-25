-- Spec rsc-brain-one-ranking: every database ranks the same way (src/domain/rarity.ts), so what rsc-brain made for
-- pg_search goes: its two indexes, and the functions of 0026 they were made with. The extension belongs to whoever
-- administers the database, and stays.
-- What something else was made with, or belongs to another role, stays: it is no reason not to update.
DO $$
DECLARE it text;
BEGIN
  FOREACH it IN ARRAY ARRAY['INDEX IF EXISTS pages_bm25', 'INDEX IF EXISTS entries_bm25',
    'FUNCTION IF EXISTS public.brain_page_text(text, text, text, text[])',
    'FUNCTION IF EXISTS public.brain_entry_text(text, text, text[])'] LOOP
    BEGIN
      EXECUTE 'DROP ' || it;
    EXCEPTION WHEN dependent_objects_still_exist OR insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END $$;
