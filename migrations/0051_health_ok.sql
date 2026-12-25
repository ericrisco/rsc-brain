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
  -- What the two titles were, as a digest: with other titles it is another question. Empty for the other kinds.
  titles     text NOT NULL DEFAULT '',
  reason     text NOT NULL CHECK (length(reason) BETWEEN 1 AND 1000),
  marked_by  text NOT NULL REFERENCES accounts(id),
  marked_at  timestamptz NOT NULL,
  -- Up to when what the journal says was read: when the report they looked at was made (a stale page).
  covers     timestamptz NOT NULL,
  -- The key it was marked with, by its name then; null for a person in the web.
  key_name   text,
  CHECK ((kind = 'similarTitles') = (other_page IS NOT NULL)),
  CHECK (other_page IS NULL OR page_id < other_page),
  CHECK ((kind = 'broken') = (to_address IS NOT NULL)),
  CHECK ((kind = 'unavailableSources') = (entry_id IS NOT NULL))
);
-- One of a person and one of a key, side by side: a key never replaces what a person said.
CREATE UNIQUE INDEX wiki_health_ok_one
  ON wiki_health_ok (brain_id, kind, page_id, other_page, to_address, entry_id, (key_name IS NULL)) NULLS NOT DISTINCT;
CREATE INDEX wiki_health_ok_page ON wiki_health_ok (page_id);
CREATE INDEX wiki_health_ok_other ON wiki_health_ok (other_page) WHERE other_page IS NOT NULL;
CREATE INDEX wiki_health_ok_entry ON wiki_health_ok (entry_id) WHERE entry_id IS NOT NULL;

ALTER TABLE wiki_debates
  ADD COLUMN reason text NOT NULL DEFAULT '' CHECK (length(reason) <= 1000),
  ADD COLUMN key_name text;

-- Who is changing the wiki in this transaction, as apply.ts says it (nobody: another way in).
CREATE FUNCTION public.brain_wiki_writer(OUT who text, OUT key text, OUT at timestamptz, OUT merging boolean)
  LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('rsc.wiki_who', true), ''), nullif(current_setting('rsc.wiki_key', true), ''),
         coalesce(nullif(current_setting('rsc.wiki_at', true), '')::timestamptz, now()),
         coalesce(current_setting('rsc.wiki_merging', true), '') = 'on';
$$;

-- Two titles as one digest, whichever comes first: the same pair under other ids is the same pair.
CREATE FUNCTION public.brain_title_pair(a text, b text) RETURNS text
  LANGUAGE sql IMMUTABLE AS $$
  SELECT md5(least(a COLLATE "C", b COLLATE "C") || chr(10) || greatest(a COLLATE "C", b COLLATE "C"));
$$;

-- Whether what a mark judged is what there is: the same two titles, or a page that did not grow more than a quarter since.
-- It is asked of what there is now, so a mark that lapsed because the page changed holds again when the page is back.
CREATE FUNCTION public.brain_mark_holds(m public.wiki_health_ok, title text, body text, other_title text) RETURNS boolean
  LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN m.kind = 'similarTitles' THEN m.titles = public.brain_title_pair(title, other_title)
              WHEN m.kind IN ('long', 'orphans') THEN length(body) <= m.chars * 1.25
              ELSE true END;
$$;

-- When a change of the page makes a mark lapse, it is written down, with who changed it; when it holds again, that line
-- goes. Done in the database, so every path that changes a page does it.
CREATE FUNCTION public.brain_health_ok_on_page() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  WITH marks AS (
    SELECT m.*, public.brain_mark_holds(m, OLD.title, OLD.body, o.title) AS held,
           public.brain_mark_holds(m, NEW.title, NEW.body, o.title) AS holds
      FROM public.wiki_health_ok m
           LEFT JOIN public.pages o ON o.id = CASE WHEN m.page_id = NEW.id THEN m.other_page ELSE m.page_id END
     WHERE m.page_id = NEW.id OR m.other_page = NEW.id),
  back AS (
    DELETE FROM public.wiki_health_ended e USING marks m
     WHERE m.holds AND NOT m.held AND e.why = 'changed' AND e.brain_id = m.brain_id AND e.kind = m.kind
       AND e.page_id = m.page_id AND e.other_page IS NOT DISTINCT FROM m.other_page AND e.marked_by = m.marked_by
       AND e.marked_at = m.marked_at AND e.key_name IS NOT DISTINCT FROM m.key_name)
  INSERT INTO public.wiki_health_ended
         (brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name, why,
          ended_by, ended_key, ended_at)
  SELECT brain_id, kind, page_id, other_page, to_address, entry_id, reason, marked_by, marked_at, key_name, 'changed',
         w.who, w.key, w.at
    FROM marks, public.brain_wiki_writer() w WHERE held AND NOT holds;
  RETURN NULL;
END $$;
CREATE TRIGGER pages_health_ok AFTER UPDATE OF title, body ON pages
  FOR EACH ROW WHEN (OLD.title IS DISTINCT FROM NEW.title OR OLD.body IS DISTINCT FROM NEW.body)
  EXECUTE FUNCTION public.brain_health_ok_on_page();

-- The problems a person's undo brought back: they did not want the repair, so they wait for a person, with what was said.
CREATE TABLE wiki_health_undone (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  brain_id   text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  kind       text NOT NULL,
  page_id    text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  other_page text REFERENCES pages(id) ON DELETE CASCADE,
  to_address text,
  entry_id   text REFERENCES entries(id) ON DELETE CASCADE,
  comment    text NOT NULL DEFAULT '' CHECK (length(comment) <= 5200),
  undone_by  text NOT NULL REFERENCES accounts(id),
  undone_at  timestamptz NOT NULL,
  -- Of a page behind the journal: when the text the undo put back was written.
  since      timestamptz,
  CHECK ((since IS NOT NULL) = (kind = 'stale'))
);
CREATE INDEX wiki_health_undone_brain ON wiki_health_undone (brain_id, kind);
CREATE INDEX wiki_health_undone_page ON wiki_health_undone (page_id);
CREATE INDEX wiki_health_undone_other ON wiki_health_undone (other_page) WHERE other_page IS NOT NULL;
CREATE INDEX wiki_health_undone_entry ON wiki_health_undone (entry_id) WHERE entry_id IS NOT NULL;

-- Whether a text of the journal names a page. An address of one word may be an ordinary one («equipo», «legal»), so it counts
-- only when it is written as a page: [[equipo]], page:equipo, `equipo`, or a link to it. health.ts does the same, over many.
CREATE FUNCTION public.brain_names_page(content text, address text) RETURNS boolean
  LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN address ~ '[/-]' THEN content ~ ('(^|[^a-z0-9/-])' || address || '($|[^a-z0-9/-])')
              ELSE content ~ ('\[\[ *' || address || ' *(\||\]\])|`' || address || '`|(^|[^a-z0-9/-])page:' || address ||
                              '($|[^a-z0-9/-])|/pages/' || address || '($|[^a-z0-9/-])|\]\([.]?/?' || address || '([.]md)?[)#]') END;
$$;

-- What a mark was when it went, so nobody undoes what somebody decided without leaving word: who marked it and why, and
-- who took it off. `why`: 'unmarked' by somebody; 'changed', the page, while it stays so; 'again', it was marked
-- anew, as it no longer held or a person made an agent's theirs; 'link', the contradiction it was about is no longer
-- linked; or 'merged', one of its pages went into another, which takes the mark if the contradiction goes with it.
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
  why        text NOT NULL CHECK (why IN ('unmarked', 'changed', 'again', 'link', 'merged')),
  ended_by   text REFERENCES accounts(id),
  ended_key  text,
  ended_at   timestamptz NOT NULL
);
CREATE INDEX wiki_health_ended_brain ON wiki_health_ended (brain_id, ended_at DESC);
CREATE INDEX wiki_health_ended_page ON wiki_health_ended (page_id);
CREATE INDEX wiki_health_ended_other ON wiki_health_ended (other_page) WHERE other_page IS NOT NULL;
CREATE INDEX wiki_health_ended_entry ON wiki_health_ended (entry_id) WHERE entry_id IS NOT NULL;

-- Of each brain, the last 500 marks of people and the last 100 of agents are kept, apart: neither pushes the other out.
CREATE FUNCTION public.brain_health_ended_keep() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM public.wiki_health_ended e USING (
    SELECT id FROM (
      SELECT x.id, x.key_name, row_number() OVER (PARTITION BY x.brain_id, x.key_name IS NULL ORDER BY x.ended_at DESC, x.id) AS n
        FROM public.wiki_health_ended x WHERE x.brain_id IN (SELECT DISTINCT brain_id FROM added)) y
     WHERE n > CASE WHEN key_name IS NULL THEN 500 ELSE 100 END) extra
   WHERE e.id = extra.id;
  RETURN NULL;
END $$;
CREATE TRIGGER wiki_health_ended_keep AFTER INSERT ON wiki_health_ended
  REFERENCING NEW TABLE AS added FOR EACH STATEMENT EXECUTE FUNCTION public.brain_health_ended_keep();

-- The mark of a known debate still goes with its last contradicts link (0031), and now it is written down.
CREATE OR REPLACE FUNCTION public.brain_debates_on_unlink() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  WITH gone AS (
    DELETE FROM public.wiki_debates d
     WHERE d.brain_id = OLD.brain_id
       AND d.page_a = least(OLD.from_page, OLD.to_page)
       AND d.page_b = greatest(OLD.from_page, OLD.to_page)
       AND NOT EXISTS (SELECT 1 FROM public.page_links l
                        WHERE l.kind = 'contradicts'
                          AND ((l.from_page = OLD.from_page AND l.to_page = OLD.to_page)
                            OR (l.from_page = OLD.to_page AND l.to_page = OLD.from_page))) RETURNING *)
  INSERT INTO public.wiki_health_ended
         (brain_id, kind, page_id, other_page, reason, marked_by, marked_at, key_name, why, ended_by, ended_key, ended_at)
  SELECT brain_id, 'conflicts', page_a, page_b, reason, acknowledged_by, acknowledged_at, key_name,
         CASE WHEN w.merging THEN 'merged' ELSE 'link' END, w.who, w.key, w.at
    FROM gone, public.brain_wiki_writer() w
   -- Not when the pages go, nor when the whole brain does.
   WHERE EXISTS (SELECT 1 FROM public.brains b WHERE b.id = gone.brain_id)
     AND EXISTS (SELECT 1 FROM public.pages WHERE id = page_a) AND EXISTS (SELECT 1 FROM public.pages WHERE id = page_b);
  RETURN NULL;
END $$;

-- A part that would take off what a person marked waits for a person too.
ALTER TABLE proposal_ops DROP CONSTRAINT proposal_ops_hold_reason_check,
  ADD CONSTRAINT proposal_ops_hold_reason_check
    CHECK (hold_reason IN ('protected', 'correction', 'marked', 'ask_first', 'depends'));

-- The daily cleanup of a brain: when the start of a session last looked whether to offer it, once a day for the keys that
-- may mark what is fine and once for the others (`_plain`), which never spend it for the first; and what an agent that
-- went through it left for a person, as digests of the problems, so that only something new is asked about.
CREATE TABLE wiki_cleanup (
  brain_id   text PRIMARY KEY REFERENCES brains(id) ON DELETE CASCADE,
  checked_at timestamptz,
  checked_plain_at timestamptz,
  looked_at  timestamptz,
  looked_by  text REFERENCES accounts(id),
  key_name   text,
  note       text CHECK (length(note) <= 1000),
  -- {digest: [when, in milliseconds, whether its key could mark what is fine, the account]}: what one that could not left is still for one
  -- that can, and each is offered again in a week.
  left_keys  jsonb NOT NULL DEFAULT '{}',
  CHECK ((looked_at IS NULL) = (looked_by IS NULL) AND (looked_at IS NULL) = (note IS NULL))
);

-- What the last reports of the health had for an agent to do, as digests of the problems, by when each was made: what an
-- agent says it leaves for a person is what its report showed, and nothing newer.
CREATE TABLE wiki_health_shown (
  brain_id text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  shown_at timestamptz NOT NULL,
  keys     text[] NOT NULL,
  -- A report of a few problems, for the care nobody asked for: it did not say all there was.
  small    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (brain_id, shown_at)
);
