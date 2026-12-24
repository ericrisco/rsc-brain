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
  WITH gone AS (
    DELETE FROM public.wiki_health_ok m
     WHERE (m.page_id = NEW.id OR m.other_page = NEW.id)
       AND ((m.kind = 'similarTitles' AND NEW.title IS DISTINCT FROM OLD.title)
         OR (m.kind IN ('long', 'orphans') AND length(NEW.body) > m.chars * 1.25)) RETURNING *)
  INSERT INTO public.wiki_health_ended
         (brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name, why, ended_at)
  SELECT brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name, 'changed', now()
    FROM gone;
  RETURN NULL;
END $$;
CREATE TRIGGER pages_health_ok AFTER UPDATE OF title, body ON pages
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.body IS DISTINCT FROM NEW.body)
  EXECUTE FUNCTION public.brain_health_ok_on_page();

-- What a mark was when it went, so nobody undoes what somebody decided without leaving word: who marked it and why, and
-- who took it off (nobody: it fell by itself). `why`: 'unmarked' by somebody, 'changed' the page, 'person': a person
-- protected or corrected a page an agent had judged, or 'again': it no longer held and was marked anew.
CREATE TABLE wiki_health_ended (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id   text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  other_page text REFERENCES pages(id) ON DELETE CASCADE,
  to_address text,
  entry_id   text REFERENCES entries(id) ON DELETE CASCADE,
  reason     text NOT NULL CHECK (length(reason) <= 1000),
  marked_by  text NOT NULL REFERENCES accounts(id),
  marked_at  timestamptz NOT NULL,
  key_name   text,
  why        text NOT NULL CHECK (why IN ('unmarked', 'changed', 'person', 'again')),
  ended_by   text REFERENCES accounts(id),
  ended_key  text,
  ended_at   timestamptz NOT NULL
);
CREATE INDEX wiki_health_ended_brain ON wiki_health_ended (brain_id, ended_at DESC);
CREATE INDEX wiki_health_ended_page ON wiki_health_ended (page_id);
CREATE INDEX wiki_health_ended_other ON wiki_health_ended (other_page) WHERE other_page IS NOT NULL;
CREATE INDEX wiki_health_ended_entry ON wiki_health_ended (entry_id) WHERE entry_id IS NOT NULL;

-- A contradiction an agent said was fine is a person's to judge once a person protects or corrects one of its pages.
-- What a person marked (no key) stays.
CREATE FUNCTION public.brain_debates_to_a_person(pages text[]) RETURNS void
  LANGUAGE sql AS $$
  WITH gone AS (
    DELETE FROM public.wiki_debates
     WHERE key_name IS NOT NULL AND (page_a = ANY (pages) OR page_b = ANY (pages)) RETURNING *)
  INSERT INTO public.wiki_health_ended
         (brain_id, kind, page_id, other_page, reason, marked_by, marked_at, key_name, why, ended_at)
  SELECT brain_id, 'conflicts', page_a, page_b, reason, acknowledged_by, acknowledged_at, key_name, 'person', now()
    FROM gone;
$$;
CREATE FUNCTION public.brain_debates_on_protect() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.brain_debates_to_a_person(ARRAY[NEW.id]);
  RETURN NULL;
END $$;
CREATE TRIGGER pages_debates_protect AFTER UPDATE OF protected ON pages
  FOR EACH ROW WHEN (NEW.protected AND NOT OLD.protected)
  EXECUTE FUNCTION public.brain_debates_on_protect();
CREATE FUNCTION public.brain_debates_on_correction() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.brain_debates_to_a_person(ARRAY(
    SELECT a.page_id FROM public.page_addresses a
     WHERE a.brain_id = NEW.brain_id
       AND a.address IN (SELECT substr(x, 6) FROM unnest(NEW.refs) x WHERE x LIKE 'page:%')));
  RETURN NULL;
END $$;
CREATE TRIGGER entries_debates AFTER INSERT OR UPDATE OF refs ON entries
  FOR EACH ROW WHEN (NEW.type = 'correction' AND NEW.state = 'active' AND NEW.superseded_by IS NULL)
  EXECUTE FUNCTION public.brain_debates_on_correction();
CREATE FUNCTION public.brain_debates_on_source() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.entries e WHERE e.id = NEW.entry_id AND e.type = 'correction'
                AND e.state = 'active' AND e.superseded_by IS NULL) THEN
    PERFORM public.brain_debates_to_a_person(ARRAY[NEW.page_id]);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER page_sources_debates AFTER INSERT ON page_sources
  FOR EACH ROW WHEN (NEW.entry_id IS NOT NULL)
  EXECUTE FUNCTION public.brain_debates_on_source();

-- The daily cleanup of a brain: when it was last offered to an agent, and what an agent that looked left for a person.
-- What it left is kept as digests of the problems, so that only something new is asked about.
CREATE TABLE wiki_cleanup (
  brain_id   text PRIMARY KEY REFERENCES brains(id) ON DELETE CASCADE,
  offered_at timestamptz,
  looked_at  timestamptz,
  looked_by  text REFERENCES accounts(id),
  key_name   text,
  -- Whether its key could mark what is fine: what one that could not left is still for one that can.
  may_mark   boolean NOT NULL DEFAULT false,
  note       text CHECK (length(note) <= 1000),
  left_keys  text[] NOT NULL DEFAULT '{}',
  CHECK ((looked_at IS NULL) = (looked_by IS NULL) AND (looked_at IS NULL) = (note IS NULL))
);
