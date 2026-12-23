-- Spec learning-memory, tranche 3 (C3, D1): what a search and the start context order by.

-- How useful an entry or a page has proved to be, from its counts (0041): 1 is neutral. It goes up to 2 with what speaks
-- for it. Not being used never takes it below 1; what says it is wrong does, down to 0.5, and then only what says so counts:
-- somebody corrected it, marked it contradicted or undid the page that cited it (each adds 1 to «against of error», and so
-- does each «misleading», which is taken off here), or more «misleading» than uses. src/domain/value.ts says the same.
CREATE FUNCTION public.brain_usefulness(ev_for numeric, ev_against numeric, ev_error numeric, used integer, misleading integer)
  RETURNS double precision LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT CASE
    WHEN ev_for >= ev_against THEN least(2, 2 * ev_for / (ev_for + ev_against))
    WHEN ev_error - 1 - misleading > 0 OR misleading > used THEN least(1, greatest(0.5, 2 * ev_for / (ev_for + ev_error)))
    ELSE 1 END::double precision
$$;

-- The few whose value is above that of the rest: a search reads them apart, so it does not have to read, for all the
-- others, what only these could reach.
CREATE INDEX pages_valued ON pages (brain_id) WHERE ev_for > ev_against;
CREATE INDEX entries_valued ON entries (brain_id) WHERE ev_for > ev_against OR pinned;
-- Whether a brain has any page a person has seen as it is.
CREATE INDEX pages_seen ON pages (brain_id) WHERE revision <= reviewed_revision;
