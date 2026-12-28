-- Spec rsc-brain-trust-valid-keys: what comes in with a valid key is accepted. No change waits for a review any more and
-- no page is marked. Who kept or undid a change, when and why stays as it is.

-- Every change that waited is accepted, and so is every new one.
ALTER TABLE wiki_changes DROP CONSTRAINT wiki_changes_state_check;
UPDATE wiki_changes SET state = 'accepted' WHERE state = 'pending_review';
ALTER TABLE wiki_changes
  ALTER COLUMN state SET DEFAULT 'accepted',
  ADD CONSTRAINT wiki_changes_state_check
    CHECK (state IN ('accepted', 'kept', 'kept_by_agent', 'undone', 'partly_undone'));

-- Whether a brain has a page seen as it is: now all of them are.
DROP INDEX pages_seen;

-- What a person had seen of each page goes with its column, and no page is written: a page written again puts all its words
-- in the text index and in the BM25 one again (38 seconds with 80 000 pages, and slower searches after). The column is not
-- left behind either: whatever still read it would show marks of before.
ALTER TABLE pages DROP COLUMN reviewed_revision;

-- A proposal purged when it had applied only in part kept its emptied parts waiting: they are discarded, as a purge does now.
UPDATE proposal_ops o SET status = 'undone'
  FROM proposals p WHERE p.id = o.proposal_id AND p.purged_at IS NOT NULL AND o.status = 'pending';
UPDATE proposals SET status = CASE status WHEN 'pending' THEN 'withdrawn' ELSE 'applied' END
 WHERE purged_at IS NOT NULL AND status IN ('pending', 'partially_applied');

-- «Ask first» is gone: what an agent changes applies at once. What was waiting for that reason still waits: nothing is
-- applied here. Each brain it changes has a line in the audit, as when v0.8.0 set the mode, and its curators a notice,
-- which names it by its address: a name may hold what must not be copied, and only the code can redact it.
WITH changed AS (
  UPDATE wiki_settings SET write_mode = 'auto' WHERE write_mode <> 'auto' RETURNING brain_id
), told AS (
  INSERT INTO notices (account_id, at, kind, brain_id, text)
  SELECT m.account_id, now(), 'wiki_mode', b.id,
         'The wiki of "' || b.slug || '" no longer asks before it applies what agents change: it applies at once, with undo.'
         || ' What was already waiting still waits for a curator. To make a page wait, protect it.'
    FROM changed c JOIN brains b ON b.id = c.brain_id JOIN memberships m ON m.brain_id = b.id
    JOIN accounts a ON a.id = m.account_id
   WHERE m.role = 'curator' AND a.status = 'active'
   ORDER BY b.id, m.account_id
)
INSERT INTO audit (at, actor_id, credential_id, action, brain_id, target, outcome, detail)
SELECT now(), NULL, NULL, 'wiki.mode', brain_id, NULL, 'ok', 'auto (upgrade)' FROM changed ORDER BY brain_id;
-- The notice of v0.8.0 told where to go back to it.
UPDATE notices SET text = regexp_replace(text, ' To ask first, open Settings › Memory: /b/[^ ]*$',
                                         ' To make a page wait for a curator, protect it.')
 WHERE kind = 'wiki_mode';
