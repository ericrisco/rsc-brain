-- A revision that puts an earlier one back (an undo, a revert) says which: the words are that one's, whoever put them
-- back, and a key never keeps words of its own account (spec rsc-brain-agent-review, CA3).
ALTER TABLE page_revisions ADD COLUMN restores integer CHECK (restores > 0 AND restores < revision);
-- Those of before: a revert said it in its note, an undo in the part it undid.
UPDATE page_revisions SET restores = substring(note FROM '^back to revision ([0-9]{1,9})$')::int
 WHERE note ~ '^back to revision [0-9]{1,9}$' AND substring(note FROM '^back to revision ([0-9]{1,9})$')::int < revision;
UPDATE page_revisions r SET restores = x.revision_before
  FROM wiki_change_parts x
 WHERE x.page_id = r.page_id AND x.undo_revision = r.revision AND NOT x.created
   AND x.revision_before > 0 AND x.revision_before < r.revision;
