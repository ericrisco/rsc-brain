-- The comment of an undo has up to 4000 characters, as the API says, and it is the «why» of its log line and of the
-- revisions it makes too. The three columns took 2600, so a longer one failed. They get the same room over the limit
-- that a reason has over its own (2000 and 2600). Every row of before fits: the limit only grows.
ALTER TABLE wiki_changes DROP CONSTRAINT wiki_changes_comment_check;
ALTER TABLE wiki_changes ADD CONSTRAINT wiki_changes_comment_check CHECK (length(comment) <= 5200);
ALTER TABLE wiki_log DROP CONSTRAINT wiki_log_reason_check;
ALTER TABLE wiki_log ADD CONSTRAINT wiki_log_reason_check CHECK (length(reason) <= 5200);
ALTER TABLE page_revisions DROP CONSTRAINT page_revisions_reason_check;
ALTER TABLE page_revisions ADD CONSTRAINT page_revisions_reason_check CHECK (length(reason) <= 5200);
