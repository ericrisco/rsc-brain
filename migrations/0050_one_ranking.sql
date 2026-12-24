-- Spec rsc-brain-one-ranking: every database ranks the same way (src/domain/rarity.ts), so what rsc-brain made for
-- pg_search goes: its two indexes, and the functions of 0026 they were made with. The extension belongs to whoever
-- administers the database, and stays.
DROP INDEX IF EXISTS pages_bm25;
DROP INDEX IF EXISTS entries_bm25;

-- A function that something else was made with, or that belongs to another role, stays: it is no reason not to update.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['brain_page_text(text, text, text, text[])', 'brain_entry_text(text, text, text[])'] LOOP
    BEGIN
      EXECUTE 'DROP FUNCTION IF EXISTS public.' || f;
    EXCEPTION WHEN dependent_objects_still_exist OR insufficient_privilege THEN
      NULL;
    END;
  END LOOP;
END $$;
