-- Spec learning-memory, tranche 2 (plan §11.3.1): the register of retrievals (one row per item served), the evidence
-- register with its slots and session marks, what each session wrote and the snapshot taken when it closes with a
-- declaration, the run and the kind of work of keys and sessions, the counts of every entry and page, the normalised key
-- of «almost the same», and the silence alert. Every new column takes a constant default when added, so PostgreSQL adds
-- it without rewriting the table; the two fills (the evidence key of each session, the normalised key of each entry)
-- are one statement each. Everything starts at 1 for and 1 against; an old repetition is not evidence.

-- The normalised text of «almost the same» (spec B1): NFKC, simple lowercase, list signs at the start of a line gone,
-- punctuation gone except between digits (1.2.3, 3,5, 03:00), spaces joined. The same as nearNormalize in
-- src/domain/near.ts. The builtin C.UTF-8 collation (PostgreSQL 17) gives the same case and classes on every server.
CREATE FUNCTION public.brain_near_normalize(t text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$
    SELECT pg_catalog.btrim(pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.normalize(t, 'NFKC') COLLATE pg_catalog."pg_c_utf8"),
      '^[ \t]*([-*•]|[0-9]+\.)[ \t]+', '', 'gn'),
      '(?<![0-9])[.,:]|[.,:](?![0-9])|[^[:alnum:][:space:].,:]', ' ', 'g'),
      '[[:space:]]+', ' ', 'g'), ' ')
  $$;

-- The register of evidence never changes (spec C2): only the purge removes lines, with SET LOCAL rsc.purge = 'on'.
CREATE FUNCTION public.evidence_append_only() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
    BEGIN
      IF pg_catalog.current_setting('rsc.purge', true) IS DISTINCT FROM 'on' THEN
        RAISE EXCEPTION 'the evidence register is append-only: its lines cannot be edited or deleted';
      END IF;
      RETURN COALESCE(OLD, NEW);
    END
  $$;

-- Retrievals (spec C1): the trail line is the retrieval; each item it served is a row here, with its position in the
-- answer, the way it was found, its origin when served and whether it reached the agent. Brain, account, session and
-- time are copied so «was it shown to this account» is an index, not a join. Folded with its trail line at 90 days.
CREATE TABLE trail_items (
  trail_id bigint NOT NULL REFERENCES trail(id) ON DELETE CASCADE,
  position smallint NOT NULL,
  brain_id text NOT NULL,
  account_id text NOT NULL,
  session_id text,
  at timestamptz NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN ('entry', 'page')),
  item_id text NOT NULL,
  item_type text NOT NULL,
  via text NOT NULL CHECK (via IN ('words', 'meaning', 'words+meaning', 'link', 'recent', 'priority', 'direct')),
  origin text NOT NULL CHECK (origin IN ('entry', 'page_reviewed', 'page_unreviewed')),
  shown boolean NOT NULL,
  PRIMARY KEY (trail_id, position)
);
CREATE INDEX trail_items_shown ON trail_items (brain_id, account_id, item_id, at) WHERE shown;
CREATE INDEX trail_items_session ON trail_items (session_id) WHERE session_id IS NOT NULL;
CREATE INDEX trail_items_item ON trail_items (item_id);
ALTER TABLE trail_counts
  ADD COLUMN served bigint NOT NULL DEFAULT 0,
  ADD COLUMN shown bigint NOT NULL DEFAULT 0;

-- The run a short key of a service belongs to, and the kind of work it does (spec C2: compiling and Sleep give no
-- evidence). A session copies them from its key; its evidence key is the run when there is one (a whole run is one
-- session for the evidence, CA-C23), else the session itself.
ALTER TABLE credentials
  ADD COLUMN run_ref text,
  ADD COLUMN work text NOT NULL DEFAULT 'task' CHECK (work IN ('task', 'compile', 'sleep'));
ALTER TABLE sessions
  ADD COLUMN run_ref text,
  ADD COLUMN work text NOT NULL DEFAULT 'task' CHECK (work IN ('task', 'compile', 'sleep')),
  ADD COLUMN evidence_key text,
  ADD COLUMN declared boolean NOT NULL DEFAULT false;
UPDATE sessions SET evidence_key = id;
ALTER TABLE sessions ALTER COLUMN evidence_key SET NOT NULL;
CREATE INDEX sessions_evidence_key ON sessions (brain_id, evidence_key);
-- A new session is its own evidence key unless it says otherwise.
CREATE FUNCTION public.sessions_evidence_key() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
    BEGIN
      IF NEW.evidence_key IS NULL THEN
        NEW.evidence_key := NEW.id;
      END IF;
      RETURN NEW;
    END
  $$;
CREATE TRIGGER sessions_evidence_key BEFORE INSERT ON sessions
  FOR EACH ROW EXECUTE FUNCTION public.sessions_evidence_key();

-- The normalised key of «almost the same» (spec B1) on the text as stored (already redacted), and the usage
-- declaration of an entry's last write (null: it declared nothing; empty: «I used nothing», spec C4).
ALTER TABLE entries
  ADD COLUMN near_hash text,
  ADD COLUMN used_declared text[];
UPDATE entries SET near_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
  public.brain_near_normalize(title || E'\n' || content), 'UTF8')), 'hex');
CREATE INDEX entries_near ON entries (brain_id, type, near_hash) WHERE state = 'active';

-- The count of every entry and page (spec C2): for, against and against of error start at 1; the uses and misleading
-- marks behind the proof of error (tranche 3) at 0. Exact decimals: two facts at once give the same in any order.
ALTER TABLE entries
  ADD COLUMN ev_for numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_against numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_against_error numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_used integer NOT NULL DEFAULT 0,
  ADD COLUMN ev_misleading integer NOT NULL DEFAULT 0;
ALTER TABLE pages
  ADD COLUMN ev_for numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_against numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_against_error numeric(12,2) NOT NULL DEFAULT 1,
  ADD COLUMN ev_used integer NOT NULL DEFAULT 0,
  ADD COLUMN ev_misleading integer NOT NULL DEFAULT 0;

-- The session of each revision of an entry, from now on.
ALTER TABLE entry_revisions ADD COLUMN session_id text;

-- The evidence register (spec C2): one line per fact, never edited. A retraction is a line of its own that points at
-- the line it takes back. The cause makes a fact idempotent inside the server (a retry of the client is the request
-- key's business).
CREATE TABLE evidence (
  id bigserial PRIMARY KEY,
  brain_id text NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN ('entry', 'page')),
  item_id text NOT NULL,
  fact text NOT NULL CHECK (fact IN ('used', 'useful', 'unused', 'unused_retracted', 'misleading', 'reinforced',
                                     'person_error', 'person_error_retracted')),
  side text NOT NULL CHECK (side IN ('for', 'against')),
  weight numeric(6,2) NOT NULL,
  error boolean NOT NULL DEFAULT false,
  evidence_key text NOT NULL,
  session_id text,
  account_id text NOT NULL,
  credential_id text,
  day date NOT NULL,
  note text CHECK (pg_catalog.length(note) <= 500),
  cause text NOT NULL,
  retracts bigint REFERENCES evidence(id),
  at timestamptz NOT NULL,
  UNIQUE (item_id, fact, cause)
);
CREATE INDEX evidence_item ON evidence (brain_id, item_id);
CREATE INDEX evidence_at ON evidence (brain_id, at);
CREATE TRIGGER evidence_append_only BEFORE UPDATE OR DELETE ON evidence
  FOR EACH ROW EXECUTE FUNCTION public.evidence_append_only();

-- The daily slot of an account on an item (spec C2, «one fact of use a day, the same for and against»), on the real day
-- of the fact: the use lane goes empty → unused → used; the reinforce lane empty → done. The line an «unused» would
-- retract is kept.
CREATE TABLE evidence_slots (
  account_id text NOT NULL,
  item_id text NOT NULL,
  day date NOT NULL,
  lane text NOT NULL CHECK (lane IN ('use', 'reinforce')),
  brain_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('empty', 'unused', 'used', 'done')),
  unused_line bigint,
  PRIMARY KEY (account_id, item_id, day, lane)
);

-- The guard of an evidence key on an item (review round 1, E1): whatever days its facts fall on, a key (a session, or a
-- whole run) contributes once per item and lane — a run that crosses midnight adds +0.5 once (CA-C23). «retracted»: its
-- «unused» was taken back by a use of the same account that day.
CREATE TABLE evidence_guards (
  evidence_key text NOT NULL,
  item_id text NOT NULL,
  lane text NOT NULL CHECK (lane IN ('use', 'reinforce')),
  brain_id text NOT NULL,
  state text NOT NULL CHECK (state IN ('empty', 'unused', 'used', 'retracted', 'done')),
  unused_line bigint,
  PRIMARY KEY (evidence_key, item_id, lane)
);
CREATE INDEX evidence_guards_item ON evidence_guards (item_id);

-- One rating and one misleading mark per evidence key and item (CA-C11).
CREATE TABLE session_marks (
  evidence_key text NOT NULL,
  item_id text NOT NULL,
  mark text NOT NULL CHECK (mark IN ('rated', 'misleading')),
  brain_id text NOT NULL,
  at timestamptz NOT NULL,
  PRIMARY KEY (evidence_key, item_id, mark)
);

-- What each evidence key wrote: a session gives no evidence to what it wrote itself (CA-B4, C13).
CREATE TABLE session_writes (
  brain_id text NOT NULL,
  evidence_key text NOT NULL,
  item_id text NOT NULL,
  PRIMARY KEY (brain_id, evidence_key, item_id)
);

-- The snapshot of a session closed with a declaration (spec E): one row per item counted for it, the base of Memory
-- health, fixed when it closes.
CREATE TABLE session_items (
  session_id text NOT NULL,
  item_id text NOT NULL,
  brain_id text NOT NULL,
  item_kind text NOT NULL CHECK (item_kind IN ('entry', 'page')),
  item_type text NOT NULL,
  via text NOT NULL CHECK (via IN ('words', 'meaning', 'words+meaning', 'link', 'recent', 'priority', 'direct')),
  origin text NOT NULL CHECK (origin IN ('entry', 'page_reviewed', 'page_unreviewed')),
  used boolean NOT NULL,
  closed_at timestamptz NOT NULL,
  week date NOT NULL,
  PRIMARY KEY (session_id, item_id)
);
CREATE INDEX session_items_week ON session_items (brain_id, week);
CREATE INDEX session_items_item ON session_items (item_id);

-- When each brain was last warned of a silence (spec E, CA-E4).
CREATE TABLE memory_alerts (
  brain_id text PRIMARY KEY REFERENCES brains(id) ON DELETE CASCADE,
  silence_at timestamptz
);

-- Since when the installation counts (the upgrade, or the installation itself): the silence alert waits 7 days.
ALTER TABLE installation ADD COLUMN memory_since timestamptz NOT NULL DEFAULT now();
