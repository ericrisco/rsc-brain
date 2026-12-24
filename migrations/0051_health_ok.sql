-- Spec rsc-brain-health-for-agents (D1, D2): a problem of the wiki's health that is fine as it is — a law that is long
-- because it is long, two laws with almost the same title — is marked, with who, when and why. It then leaves the
-- problems, their count and the cleanup agents are asked for, and shows in a list of its own; taking the mark off
-- deletes the row. A contradiction that is fine as it is stays a known debate (0030), which now keeps the reason too.
-- New tables and columns with a constant default only: nothing is rewritten, whatever the size of the wiki.
CREATE TABLE wiki_health_ok (
  brain_id   text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('broken', 'orphans', 'stale', 'unavailableSources', 'long', 'similarTitles')),
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  -- The rest of what the problem is about: the other page of a pair (smaller id first, as in wiki_debates), the address
  -- a broken link leads to, or the entry that is no longer available.
  other_page text REFERENCES pages(id) ON DELETE CASCADE,
  to_address text,
  entry_id   text REFERENCES entries(id) ON DELETE CASCADE,
  -- How long the page was when it was marked: one that grows a quarter more is looked at again.
  chars      integer NOT NULL CHECK (chars >= 0),
  reason     text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  marked_by  text NOT NULL REFERENCES accounts(id),
  marked_at  timestamptz NOT NULL,
  -- The key it was marked with, by its name then; null for a person in the web.
  key_name   text,
  CHECK ((kind = 'similarTitles') = (other_page IS NOT NULL)),
  CHECK (other_page IS NULL OR page_id < other_page),
  CHECK ((kind = 'broken') = (to_address IS NOT NULL)),
  CHECK ((kind = 'unavailableSources') = (entry_id IS NOT NULL))
);
CREATE UNIQUE INDEX wiki_health_ok_one ON wiki_health_ok (brain_id, kind, page_id, other_page, to_address, entry_id)
  NULLS NOT DISTINCT;
CREATE INDEX wiki_health_ok_page ON wiki_health_ok (page_id);
CREATE INDEX wiki_health_ok_other ON wiki_health_ok (other_page) WHERE other_page IS NOT NULL;
CREATE INDEX wiki_health_ok_entry ON wiki_health_ok (entry_id) WHERE entry_id IS NOT NULL;

ALTER TABLE wiki_debates
  ADD COLUMN reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  ADD COLUMN key_name text;

-- A mark falls by itself when what was judged is no longer what is there: the title of one of the two changes, or the
-- page grows a quarter more. Done in the database, so every path that changes a page does it.
CREATE FUNCTION public.brain_health_ok_on_page() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.wiki_health_ok m
   WHERE (m.page_id = NEW.id OR m.other_page = NEW.id)
     AND ((m.kind = 'similarTitles' AND NEW.title IS DISTINCT FROM OLD.title)
       OR (m.kind IN ('long', 'orphans') AND length(NEW.body) > m.chars * 1.25));
  RETURN NULL;
END $$;
CREATE TRIGGER pages_health_ok AFTER UPDATE OF title, body ON pages
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.body IS DISTINCT FROM NEW.body)
  EXECUTE FUNCTION public.brain_health_ok_on_page();
