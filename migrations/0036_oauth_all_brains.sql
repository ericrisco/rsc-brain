-- A connection made with the standard sign-in can reach "all my brains, including ones I create or join later"
-- (e2e finding F38): an explicit flag the person ticks on the consent page, kept on the code and on the grant.
-- It never widens a role: each request still goes through the person's membership of the brain it names, so a
-- brain the person is not an active member of stays out of reach, flag or not. Off for every existing connection.
ALTER TABLE oauth_codes ADD COLUMN all_brains boolean NOT NULL DEFAULT false;
ALTER TABLE oauth_grants ADD COLUMN all_brains boolean NOT NULL DEFAULT false;
