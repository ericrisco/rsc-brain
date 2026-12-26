-- Spec rsc-brain-memory-candidates (CA-A28): the entries that a change of the wiki had added as sources, once it is
-- undone, by anybody. They are not given to compile again on their own: they earn it anew, with what uses them after `at`.
-- A row goes when the undo is undone, or when a curator brings the source back in the web (src/domain/undone-sources.ts).
-- In a table of its own, so the undone changes of a brain cost nothing to the others, and little to itself.
CREATE TABLE undone_sources (
  brain_id  text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  entry_id  text NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  change_id text NOT NULL REFERENCES wiki_changes(id) ON DELETE CASCADE,
  part      integer NOT NULL,
  page_id   text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  PRIMARY KEY (entry_id, change_id, part)
);

-- What was undone until now, but for what a page of the change cited before it (a merge, a page split in two) and what
-- its page cites again.
INSERT INTO undone_sources (brain_id, entry_id, change_id, part, page_id, at)
SELECT c.brain_id, e.id, x.change_id, x.part, x.page_id, coalesce(u.created_at, c.decided_at, c.created_at)
  FROM wiki_change_parts x
  JOIN wiki_changes c ON c.id = x.change_id
  CROSS JOIN LATERAL jsonb_array_elements_text(x.sources_added) s(id)
  JOIN entries e ON e.id = s.id AND e.state <> 'purged'
  LEFT JOIN page_revisions u ON u.page_id = x.page_id AND u.revision = x.undo_revision
 WHERE x.state = 'undone'
   AND NOT EXISTS (SELECT 1 FROM wiki_change_parts y JOIN page_revisions r ON r.page_id = y.page_id AND r.revision = y.revision_before
                    WHERE y.change_id = x.change_id AND y.status_before IN ('current', 'stale')
                      AND r.sources @> jsonb_build_array(jsonb_build_object('entryId', s.id)))
   AND NOT EXISTS (SELECT 1 FROM page_sources n JOIN pages p ON p.id = n.page_id
                    WHERE n.entry_id = s.id AND n.page_id = x.page_id AND p.status IN ('current', 'stale'))
ON CONFLICT DO NOTHING;
CREATE INDEX undone_sources_brain ON undone_sources (brain_id);
CREATE INDEX undone_sources_change ON undone_sources (change_id);
CREATE INDEX undone_sources_page ON undone_sources (page_id);

-- When a session, or a whole run, last used an item. Of those of before nobody knows it: after an undo they do not count.
ALTER TABLE evidence_guards ADD COLUMN used_at timestamptz;
