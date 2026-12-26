-- Spec rsc-brain-memory-candidates (CA-A28): the entries that a change of the wiki had added as sources, once it is
-- undone, by anybody. They are not given to compile again on their own: they earn it anew, with the sessions opened after
-- `at` that use them. A row goes when the undo that left it is undone, or when a curator brings the source back in the web
-- (src/domain/undone-sources.ts). Nothing but undoing and bringing back reads this table: the entry holds the last date.
CREATE TABLE undone_sources (
  brain_id  text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  entry_id  text NOT NULL REFERENCES entries(id) ON DELETE CASCADE,
  change_id text NOT NULL REFERENCES wiki_changes(id) ON DELETE CASCADE,
  part      integer NOT NULL,
  page_id   text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  at        timestamptz NOT NULL,
  PRIMARY KEY (entry_id, change_id, part)
);
-- The last `at` of its rows there; null: it has none. Whatever lists or searches entries reads it here, so how many undone
-- changes there are, in this brain or in another, costs it nothing.
ALTER TABLE entries ADD COLUMN undone_at timestamptz;
CREATE INDEX entries_undone ON entries (brain_id) WHERE undone_at IS NOT NULL;

-- An undo that put a page in force again had, until now, no source as added, since the page had them when it was retired.
-- They are what it brought back, and undoing it takes them out again.
UPDATE wiki_change_parts x
   SET sources_added = (SELECT coalesce(jsonb_agg(DISTINCT s.v ->> 'entryId'), '[]') FROM jsonb_array_elements(r.sources) s(v)
                         WHERE s.v ->> 'entryId' IS NOT NULL)
  FROM wiki_changes c, wiki_log l, page_revisions r
 WHERE c.id = x.change_id AND l.id = c.log_id AND l.kind = 'undo'
   AND NOT x.created AND x.status_before NOT IN ('current', 'stale')
   AND r.page_id = x.page_id AND r.revision = x.revision_after AND r.status IN ('current', 'stale');

-- What was undone until now, but for what a page of the change cited before it (a merge, a page split in two), and what was
-- brought back since: by whoever undid that undo, or by a curator by hand, who left that page, or one at its address,
-- citing it when it did not. By hand is what no change recorded (what a curator does in the web is not one).
WITH undone AS MATERIALIZED (
  SELECT c.brain_id, e.id AS entry_id, x.change_id, x.part, x.page_id, x.address_after, x.undo_revision,
         coalesce(u.created_at, c.decided_at, c.created_at) AS at
    FROM wiki_change_parts x
    JOIN wiki_changes c ON c.id = x.change_id
    CROSS JOIN LATERAL jsonb_array_elements_text(x.sources_added) s(id)
    JOIN entries e ON e.id = s.id AND e.state <> 'purged'
    LEFT JOIN page_revisions u ON u.page_id = x.page_id AND u.revision = x.undo_revision
   WHERE x.state = 'undone'
     AND NOT EXISTS (SELECT 1 FROM wiki_change_parts y
                       JOIN page_revisions r ON r.page_id = y.page_id AND r.revision = y.revision_before
                      WHERE y.change_id = x.change_id AND y.status_before IN ('current', 'stale')
                        AND r.sources @> jsonb_build_array(jsonb_build_object('entryId', s.id)))
), by_hand AS MATERIALIZED (
  SELECT m.entry_id, m.change_id, max(r.created_at) AS at
    FROM undone m
    CROSS JOIN LATERAL (SELECT m.page_id AS id
                        UNION SELECT a.page_id FROM page_addresses a
                               WHERE a.brain_id = m.brain_id AND a.address = m.address_after) p
    JOIN page_revisions r ON r.page_id = p.id AND r.created_at >= m.at AND r.status IN ('current', 'stale')
     AND r.sources @> jsonb_build_array(jsonb_build_object('entryId', m.entry_id))
   WHERE NOT EXISTS (SELECT 1 FROM page_revisions b
                      WHERE b.page_id = r.page_id AND b.revision = r.revision - 1 AND b.status IN ('current', 'stale')
                        AND b.sources @> jsonb_build_array(jsonb_build_object('entryId', m.entry_id)))
     AND NOT EXISTS (SELECT 1 FROM wiki_change_parts y
                      WHERE y.page_id = r.page_id AND r.revision > coalesce(y.revision_before, 0)
                        AND r.revision <= y.revision_after)
   GROUP BY m.entry_id, m.change_id
)
INSERT INTO undone_sources (brain_id, entry_id, change_id, part, page_id, at)
SELECT m.brain_id, m.entry_id, m.change_id, m.part, m.page_id, m.at
  FROM undone m LEFT JOIN by_hand h ON h.entry_id = m.entry_id AND h.change_id = m.change_id AND h.at >= m.at
 WHERE h.entry_id IS NULL
   AND NOT EXISTS (SELECT 1 FROM wiki_change_parts y
                    WHERE y.page_id = m.page_id AND y.revision_after = m.undo_revision AND y.state = 'undone')
ON CONFLICT DO NOTHING;
UPDATE entries e SET undone_at = m.at
  FROM (SELECT entry_id, max(at) AS at FROM undone_sources GROUP BY entry_id) m WHERE e.id = m.entry_id;
CREATE INDEX undone_sources_brain ON undone_sources (brain_id);
CREATE INDEX undone_sources_change ON undone_sources (change_id);
CREATE INDEX undone_sources_page ON undone_sources (page_id);

-- When the last session that used an item under this key was opened: its own, or that of a step of the run. Of those of
-- before nobody knows it: after an undo they do not count.
ALTER TABLE evidence_guards ADD COLUMN used_at timestamptz;
-- The uses of an item, in order: whether it has three, or three after a date, is read without going through the rest.
CREATE INDEX evidence_guards_uses ON evidence_guards (item_id, used_at) WHERE lane = 'use' AND state IN ('used', 'done');
