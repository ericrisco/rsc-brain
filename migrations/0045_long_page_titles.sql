-- Spec rsc-brain-search-at-scale, CA10: the title of a page holds 700 characters (WIKI_LIMITS.title). As before, the
-- column leaves room for what a purge puts in place of what it takes out. The titles of proposals and entries stay.
ALTER TABLE pages DROP CONSTRAINT pages_title_check;
ALTER TABLE pages ADD CONSTRAINT pages_title_check CHECK (length(title) BETWEEN 1 AND 900);
