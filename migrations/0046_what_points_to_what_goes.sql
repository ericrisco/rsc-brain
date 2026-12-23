-- Deleting a brain took a time that grew with the square of its pages (21 881 pages: more than five minutes). For every
-- row that goes PostgreSQL looks for what points to it, and these had no index it could use: each time it read the whole
-- table. Where few rows point to anything, the index has only those.
CREATE INDEX pages_superseded_by ON pages (superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX page_links_from ON page_links (from_page);
CREATE INDEX page_sources_page ON page_sources (page_id);
CREATE INDEX page_revisions_proposal ON page_revisions (proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX wiki_debates_a ON wiki_debates (page_a);
CREATE INDEX wiki_debates_b ON wiki_debates (page_b);
CREATE INDEX entries_superseded_by ON entries (superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX relations_from ON relations (from_id);
CREATE INDEX relations_to ON relations (to_id);
CREATE INDEX sessions_summary_entry ON sessions (summary_entry_id) WHERE summary_entry_id IS NOT NULL;
CREATE INDEX proposals_superseded_by ON proposals (superseded_by) WHERE superseded_by IS NOT NULL;
CREATE INDEX proposals_supersedes ON proposals (supersedes_id) WHERE supersedes_id IS NOT NULL;
CREATE INDEX wiki_log_proposal ON wiki_log (proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX wiki_changes_proposal ON wiki_changes (proposal_id) WHERE proposal_id IS NOT NULL;
CREATE INDEX wiki_changes_log ON wiki_changes (log_id);
CREATE INDEX wiki_changes_undo_log ON wiki_changes (undo_log_id) WHERE undo_log_id IS NOT NULL;
