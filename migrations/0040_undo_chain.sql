-- An undo says which proposal it comes from, however many undos ago, so a purge of the proposal reaches it (spec
-- rsc-brain-agent-review). Up to v0.9 only the first undo said it: the undo of an undo did not. Their lines of the log,
-- their revisions and their activity get it here, along the chain. Nothing here can refuse a row: each UPDATE writes a
-- proposal another row of the same brain names already, and a chain that goes round (a history made by hand) ends too.
-- (An ordinary table, dropped at the end: a temporary one needs a permission a hardened database may not give.)
CREATE TABLE undo_chain AS
WITH RECURSIVE undid AS (
  -- The line of the log of each undo, and the change it undid: in the web the line names the change…
  SELECT l.id AS log_id, l.change_id FROM wiki_log l JOIN wiki_changes c ON c.id = l.change_id
   WHERE l.kind = 'undo' AND c.log_id <> l.id
  UNION
  SELECT undo_log_id, id FROM wiki_changes WHERE undo_log_id IS NOT NULL
  UNION
  -- …and with a key it is a change of its own, which left the page at the revision of the undo.
  SELECT u.log_id, x.change_id FROM wiki_change_parts x
    JOIN wiki_change_parts y ON y.page_id = x.page_id AND y.revision_after = x.undo_revision
    JOIN wiki_changes u ON u.id = y.change_id),
chain AS (
  SELECT c.log_id, coalesce(c.proposal_id, l.proposal_id) AS proposal_id
    FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE coalesce(c.proposal_id, l.proposal_id) IS NOT NULL
  UNION
  SELECT u.log_id, s.proposal_id FROM chain s JOIN wiki_changes c ON c.log_id = s.log_id JOIN undid u ON u.change_id = c.id)
SELECT DISTINCT ON (log_id) log_id, proposal_id FROM chain ORDER BY log_id, proposal_id;

UPDATE wiki_log l SET proposal_id = s.proposal_id FROM undo_chain s
 WHERE l.id = s.log_id AND l.kind = 'undo' AND l.proposal_id IS NULL;

UPDATE page_revisions r SET proposal_id = s.proposal_id
  FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id JOIN undo_chain s ON s.log_id = c.log_id
 WHERE x.page_id = r.page_id AND x.undo_revision = r.revision AND r.kind = 'undo' AND r.proposal_id IS NULL;

-- The activity has no link to the log: an undo wrote both, one right after the other, by the same account and with the
-- same words, unless a purge took them from the log.
UPDATE events e SET target_id = m.proposal_id
  FROM (SELECT DISTINCT ON (v.id) v.id, l.proposal_id
          FROM events v JOIN wiki_log l ON l.brain_id = v.brain_id AND l.actor_id = v.account_id AND l.kind = 'undo'
           AND l.at BETWEEN v.at - interval '10 seconds' AND v.at + interval '10 seconds'
         WHERE v.kind = 'wiki.changed' AND v.target_id IS NULL AND v.label ~ '^(Undone|Partly undone): '
         ORDER BY v.id, starts_with(l.summary, v.label) DESC, abs(extract(epoch FROM l.at - v.at)), l.id) m
 WHERE e.id = m.id AND m.proposal_id IS NOT NULL;

DROP TABLE undo_chain;
