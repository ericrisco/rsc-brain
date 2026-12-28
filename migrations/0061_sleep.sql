-- Spec rsc-brain-sleep: Sleep, the pass an agent makes over the memory of a brain. The server says when one is due and gives
-- what to go through; what the agent changes in it is kept together, so a person sees it and undoes it whole.

-- One row per Sleep. Its summary is the entry its session closes with, so search, purges and copies already reach it.
CREATE TABLE sleeps (
  id            text PRIMARY KEY,
  brain_id      text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  session_id    text NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
  account_id    text NOT NULL REFERENCES accounts(id),
  credential_id text NOT NULL,
  -- Who does it: a connection is one key across those its refreshes hand out; a short key is itself, not its service.
  key_id        text NOT NULL,
  key_name      text NOT NULL CHECK (length(key_name) <= 200),
  -- left: half done. It ran out of time and another key began one, or its session ended with no summary.
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'closed', 'left')),
  opened_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  ended_at      timestamptz,
  -- The pages it changed, once each: they have a limit.
  page_ids      text[] NOT NULL DEFAULT '{}',
  -- What it was given to go through: {entries, marks, health, pairs}, identifiers only.
  shown         jsonb NOT NULL DEFAULT '{}',
  -- What it leaves for a person. With room for the marks of a purge.
  left_note     text CHECK (length(left_note) <= 2600),
  undone_at     timestamptz,
  undone_by     text REFERENCES accounts(id),
  CHECK ((state = 'open') = (ended_at IS NULL)),
  CHECK ((undone_at IS NULL) = (undone_by IS NULL))
);
-- One at a time in each brain.
CREATE UNIQUE INDEX sleeps_open ON sleeps (brain_id) WHERE state = 'open';
CREATE INDEX sleeps_brain ON sleeps (brain_id, opened_at DESC);

-- When the next one of a brain is due, and who is in charge of it. A brain without a row counts from when it was made.
CREATE TABLE sleep_state (
  brain_id       text PRIMARY KEY REFERENCES brains(id) ON DELETE CASCADE,
  since          timestamptz NOT NULL,
  last_closed_at timestamptz,
  last_sleep_id  text REFERENCES sleeps(id) ON DELETE SET NULL,
  -- What the ones before were given and left: it is not new.
  seen           jsonb NOT NULL DEFAULT '{}',
  due_since      timestamptz,
  due_why        jsonb,
  -- The last look of the server, whether or not it was over in time.
  checked_at     timestamptz,
  -- How many problems of the health were new, and when that was found out. Null: not known, which is not none.
  health_new     integer,
  health_at      timestamptz,
  keeper_account_id text REFERENCES accounts(id),
  keeper_at      timestamptz,
  CHECK ((due_since IS NULL) = (due_why IS NULL)),
  CHECK ((health_new IS NULL) = (health_at IS NULL)),
  CHECK ((keeper_account_id IS NULL) = (keeper_at IS NULL))
);
CREATE INDEX sleep_state_last ON sleep_state (last_sleep_id) WHERE last_sleep_id IS NOT NULL;
-- Nothing of what a brain already holds makes one due before its hours are over.
INSERT INTO sleep_state (brain_id, since) SELECT id, now() FROM brains;

-- The entries that may say the same: bands of a sketch of their words, and the pairs found with them. The key starts with
-- the brain, and it is asked one band at a time, so what another brain holds costs nothing.
CREATE TABLE entry_bands (
  brain_id text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  band     bigint NOT NULL,
  entry_id text NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  PRIMARY KEY (brain_id, band, entry_id)
);
CREATE INDEX entry_bands_entry ON entry_bands (entry_id);
-- Whether each entry was compared, as it is now. Those that were not wait in their turn, the newest first: whoever compares
-- them (the sweep, and whoever opens a Sleep) reads which they are here, and never goes through the entries.
CREATE TABLE entry_sketches (
  entry_id    text PRIMARY KEY REFERENCES entries(id) ON DELETE CASCADE,
  brain_id    text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  -- When the entry was made.
  said_at     timestamptz NOT NULL,
  compared_at timestamptz
);
CREATE INDEX entry_sketches_waiting ON entry_sketches (brain_id, said_at DESC, entry_id) WHERE compared_at IS NULL;
-- However it comes in (saved, revised, brought back, imported, restored from a copy), and only of what is compiled.
CREATE FUNCTION public.brain_to_compare() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  INSERT INTO public.entry_sketches (entry_id, brain_id, said_at)
  VALUES (NEW.id, NEW.brain_id, NEW.created_at)
  ON CONFLICT (entry_id) DO UPDATE SET compared_at = NULL;
  RETURN NULL;
END $$;
CREATE TRIGGER entries_to_compare AFTER INSERT OR UPDATE OF revision, state, superseded_by ON entries
  FOR EACH ROW WHEN (NEW.state = 'active' AND NEW.superseded_by IS NULL AND NEW.type NOT IN ('summary', 'correction'))
  EXECUTE FUNCTION public.brain_to_compare();
-- What is not in force any more leaves its bands, however it goes: only a few of each band are looked at, and it would take the
-- place of others.
CREATE FUNCTION public.brain_not_compared() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  DELETE FROM public.entry_bands WHERE entry_id = NEW.id;
  RETURN NULL;
END $$;
CREATE TRIGGER entries_not_compared AFTER UPDATE OF state, superseded_by ON entries
  FOR EACH ROW WHEN (NEW.state <> 'active' OR NEW.superseded_by IS NOT NULL) EXECUTE FUNCTION public.brain_not_compared();
INSERT INTO entry_sketches (entry_id, brain_id, said_at)
SELECT id, brain_id, created_at FROM entries WHERE state = 'active' AND type NOT IN ('summary', 'correction');
CREATE TABLE entry_suspects (
  brain_id text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  a        text NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  b        text NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  rev_a    integer NOT NULL,
  rev_b    integer NOT NULL,
  score    real NOT NULL,
  why      text NOT NULL CHECK (why IN ('words', 'meaning')),
  -- A Sleep saw it and left it as it is.
  left_at  timestamptz,
  PRIMARY KEY (a, b),
  CHECK (a < b)
);
CREATE INDEX entry_suspects_b ON entry_suspects (b);
CREATE INDEX entry_suspects_waiting ON entry_suspects (brain_id, score DESC) WHERE left_at IS NULL;

-- What was done in a Sleep.
ALTER TABLE wiki_changes ADD COLUMN sleep_id text REFERENCES sleeps(id) ON DELETE SET NULL;
-- Which one it was of those of its Sleep: they are undone from the last to the first, and two may have the same date.
ALTER TABLE wiki_changes ADD COLUMN sleep_order integer;
-- Where the links of a page led before a change of a Sleep, by page, and what it mentioned, by address (null in any other). A revision keeps them by address, and
-- the Sleep may have taken that address away since, or moved the links with a merge.
ALTER TABLE wiki_change_parts ADD COLUMN links_out_before jsonb;
ALTER TABLE proposals    ADD COLUMN sleep_id text REFERENCES sleeps(id) ON DELETE SET NULL;
ALTER TABLE relations    ADD COLUMN sleep_id text REFERENCES sleeps(id) ON DELETE SET NULL;
CREATE INDEX wiki_changes_sleep ON wiki_changes (sleep_id) WHERE sleep_id IS NOT NULL;
CREATE INDEX proposals_sleep ON proposals (sleep_id) WHERE sleep_id IS NOT NULL;
CREATE INDEX relations_sleep ON relations (sleep_id) WHERE sleep_id IS NOT NULL;

ALTER TABLE wiki_settings
  ADD COLUMN sleep_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN sleep_hours   integer NOT NULL DEFAULT 24 CHECK (sleep_hours BETWEEN 1 AND 720),
  ADD COLUMN sleep_entries integer NOT NULL DEFAULT 20 CHECK (sleep_entries BETWEEN 1 AND 1000);

-- A report of the health that a Sleep was given: the last ones are kept apart from those of whoever asks for the health.
ALTER TABLE wiki_health_shown ADD COLUMN sleep boolean NOT NULL DEFAULT false;

-- The entries of a brain in the order of their ids: whoever goes through them in parts (the health of the wiki) does not go
-- through those of the others.
CREATE INDEX entries_brain_id ON entries (brain_id, id);
-- What was marked as misleading in a brain, without the rest of what was said of its entries.
CREATE INDEX evidence_misleading ON evidence (brain_id, at) WHERE fact = 'misleading';

-- The entries that wait to be compiled, by when they were saved: whether there are enough is read without the rest.
CREATE INDEX entries_uncompiled ON entries (brain_id, created_at)
  WHERE state = 'active' AND NOT compiled AND type <> 'summary';
