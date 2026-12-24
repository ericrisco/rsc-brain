-- Spec learning-memory D4: a long text has a vector for each of its pieces (src/domain/pieces.ts), and not one for all.
-- `pieces` says in how many it was cut. The vectors there are have none: that of a short text is still good; that of a long
-- one is used until the worker makes those of its pieces, which take its place all at once.
ALTER TABLE meaning_vectors ADD COLUMN piece integer NOT NULL DEFAULT 0;
ALTER TABLE meaning_vectors ADD COLUMN pieces integer;
ALTER TABLE meaning_vectors DROP CONSTRAINT meaning_vectors_pkey;
ALTER TABLE meaning_vectors ADD PRIMARY KEY (kind, target_id, piece);
