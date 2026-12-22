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
-- A purge of the last revision then: the page took the last one that was not purged, nor was in the same purge. Page by
-- page and in one pass, however many revisions it has: `revs` holds those a later purge can still have fallen back to,
-- each purged before the one under it.
DO $$
DECLARE
  r record;
  page text;
  top integer := 0;
  revs integer[] := '{}';
  ats timestamptz[] := '{}';
BEGIN
  FOR r IN
    SELECT page_id, revision, purged_at, coalesce(purged_at, 'infinity') AS at,
           min(created_at) OVER (PARTITION BY page_id ORDER BY revision DESC
                                 ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS written_after
      FROM page_revisions WHERE page_id IN (SELECT page_id FROM page_revisions WHERE purged_at IS NOT NULL)
     ORDER BY page_id, revision
  LOOP
    IF page IS DISTINCT FROM r.page_id THEN
      page := r.page_id;
      top := 0;
    END IF;
    WHILE top > 0 AND ats[top] <= r.at LOOP
      top := top - 1;
    END LOOP;
    -- It was the last one when it was purged: none after it was written before that.
    IF r.purged_at IS NOT NULL AND top > 0 AND (r.written_after IS NULL OR r.written_after > r.purged_at) THEN
      UPDATE page_revisions SET restores = revs[top] WHERE page_id = r.page_id AND revision = r.revision;
    END IF;
    IF r.revision > 0 THEN
      top := top + 1;
      revs[top] := r.revision;
      ats[top] := r.at;
    END IF;
  END LOOP;
END $$;
