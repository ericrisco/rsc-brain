-- An agent a curator trusted reviews «Review later» (spec rsc-brain-agent-review; constitution P5). What it kept is stored
-- apart from what a person saw: a state of its own for the change, and its own columns on the change and on each page.
-- pages.reviewed_revision stays what a person saw. Every column takes a constant default or none, so no table is
-- rewritten, and no row of before changes.

-- Who kept it, with which key (named as it was then), why and when. They stay when a person reviews the change later or
-- undoes it. The reason goes with a purge.
ALTER TABLE wiki_changes DROP CONSTRAINT wiki_changes_state_check;
ALTER TABLE wiki_changes
  ADD COLUMN agent_reviewed_by text REFERENCES accounts(id),
  ADD COLUMN agent_reviewed_key text CHECK (length(agent_reviewed_key) <= 200),
  ADD COLUMN agent_reviewed_reason text CHECK (length(agent_reviewed_reason) <= 2600),
  ADD COLUMN agent_reviewed_at timestamptz,
  ADD CONSTRAINT wiki_changes_state_check
    CHECK (state IN ('pending_review', 'kept', 'kept_by_agent', 'undone', 'partly_undone')),
  ADD CONSTRAINT wiki_changes_agent_check
    CHECK (state <> 'kept_by_agent'
           OR (agent_reviewed_by IS NOT NULL AND agent_reviewed_key IS NOT NULL AND agent_reviewed_at IS NOT NULL));

-- The last revision an agent reviewed with nothing still awaiting under it (0: none), and whose review it was.
ALTER TABLE pages
  ADD COLUMN agent_reviewed_revision integer NOT NULL DEFAULT 0 CHECK (agent_reviewed_revision >= 0),
  ADD COLUMN agent_reviewed_by text REFERENCES accounts(id),
  ADD COLUMN agent_reviewed_key text CHECK (length(agent_reviewed_key) <= 200),
  ADD COLUMN agent_reviewed_reason text CHECK (length(agent_reviewed_reason) <= 2600),
  ADD COLUMN agent_reviewed_at timestamptz,
  ADD CONSTRAINT pages_agent_review_check
    CHECK (agent_reviewed_revision = 0
           OR (agent_reviewed_by IS NOT NULL AND agent_reviewed_key IS NOT NULL AND agent_reviewed_at IS NOT NULL));
