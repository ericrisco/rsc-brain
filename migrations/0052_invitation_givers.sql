-- Who gave each thing of an invitation (third security round of the people manager): it is given, when it is accepted, only
-- while whoever gave it still could, and an invitation passes through several hands (a service takes it over, an
-- administrator invites again). Each grant carries its giver (`by`, inside it); the two rights, theirs here. `left_out`:
-- what fell from it since it was sent, told to whoever joins with the rest.
ALTER TABLE invitations ADD COLUMN admin_by text REFERENCES accounts(id);
ALTER TABLE invitations ADD COLUMN create_by text REFERENCES accounts(id);
ALTER TABLE invitations ADD COLUMN left_out jsonb NOT NULL DEFAULT '[]';

-- The open ones never said who gave what. A grant stands on who holds the invitation now: if a service took it over from
-- someone, only what the service itself could give is left. The rights stand on nobody known, so they go.
UPDATE invitations SET
  grants = (SELECT coalesce(jsonb_agg(jsonb_build_object('by', invited_by) || g.value ORDER BY g.ordinality), '[]')
              FROM jsonb_array_elements(grants) WITH ORDINALITY g),
  left_out = CASE WHEN is_admin THEN '[{"right":"admin"}]'::jsonb ELSE '[]'::jsonb END
          || CASE WHEN can_create_brains THEN '[{"right":"create"}]'::jsonb ELSE '[]'::jsonb END,
  is_admin = false,
  can_create_brains = false
 WHERE used_at IS NULL AND revoked_at IS NULL;
