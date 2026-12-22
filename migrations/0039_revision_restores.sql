-- A revision that puts an earlier one back (an undo, a revert) says which: the words are that one's, whoever put them
-- back, and a key never keeps words of its own account (spec rsc-brain-agent-review, CA3). A purge of the last revision
-- puts the one before back on the page, so the purged one says it too.
ALTER TABLE page_revisions ADD COLUMN restores integer CHECK (restores > 0 AND restores < revision);
-- Those of before: a revert said it in its note, an undo in the part it undid. A history brought by hand can say
-- anything in a note: only an earlier revision counts.
UPDATE page_revisions r SET restores = n.said
  FROM (SELECT page_id, revision, substring(note FROM '^back to revision ([0-9]{1,9})$')::int AS said
          FROM page_revisions WHERE note ~ '^back to revision [0-9]{1,9}$') n
 WHERE n.page_id = r.page_id AND n.revision = r.revision AND n.said > 0 AND n.said < r.revision;
UPDATE page_revisions r SET restores = x.revision_before
  FROM wiki_change_parts x
 WHERE x.page_id = r.page_id AND x.undo_revision = r.revision AND NOT x.created
   AND x.revision_before > 0 AND x.revision_before < r.revision;
-- A purge of the last revision then: the page took the last one that was not purged, nor was in the same purge.
UPDATE page_revisions r SET restores = b.revision
  FROM (SELECT p.page_id, p.revision AS purged, max(q.revision) AS revision
          FROM page_revisions p JOIN page_revisions q ON q.page_id = p.page_id AND q.revision > 0
           AND q.revision < p.revision AND (q.purged_at IS NULL OR q.purged_at > p.purged_at)
         WHERE p.purged_at IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM page_revisions n WHERE n.page_id = p.page_id AND n.revision > p.revision
              AND n.created_at <= p.purged_at)
         GROUP BY p.page_id, p.revision) b
 WHERE b.page_id = r.page_id AND b.purged = r.revision;
