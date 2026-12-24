-- Who gave each thing of an invitation, and who has its link (security rounds 3 and 4 of the people manager). What it
-- gives is given, when it is accepted, only while whoever gave it still could, and an invitation passes through several
-- hands: a service takes it over, an administrator invites or sends it again. Each grant carries its giver (`by`, inside
-- it, and `under` it whoever gave it before); the two rights, theirs here. `left_out`: what fell from it since it was
-- sent, told to whoever joins with the rest. `link_by`: who was handed the link that works now; every time it is handed
-- out it is a new one, so there is only one. Null: nobody has it, and it has to be sent again.
ALTER TABLE invitations ADD COLUMN admin_by text[] NOT NULL DEFAULT '{}';
ALTER TABLE invitations ADD COLUMN create_by text[] NOT NULL DEFAULT '{}';
ALTER TABLE invitations ADD COLUMN left_out jsonb NOT NULL DEFAULT '[]';
ALTER TABLE invitations ADD COLUMN link_by text REFERENCES accounts(id);

-- The open ones never said who gave what. A grant stands on who holds the invitation now: if a service took it over from
-- someone, only what the service itself could give is left. The rights stand on nobody known, so they go. The link, whoever
-- sent it has it; if it was sent again, nobody knows who did, so nobody has it and it has to be sent once more.
UPDATE invitations SET
  grants = (SELECT coalesce(jsonb_agg(jsonb_build_object('by', invited_by) || g.value ORDER BY g.ordinality), '[]')
              FROM jsonb_array_elements(grants) WITH ORDINALITY g),
  left_out = CASE WHEN is_admin THEN '[{"right":"admin"}]'::jsonb ELSE '[]'::jsonb END
          || CASE WHEN can_create_brains THEN '[{"right":"create"}]'::jsonb ELSE '[]'::jsonb END,
  is_admin = false,
  can_create_brains = false,
  link_by = CASE WHEN resent_at IS NULL THEN invited_by END
 WHERE used_at IS NULL AND revoked_at IS NULL;

-- The last time someone was deactivated, from when to when: what they were told meanwhile is shown from their return.
ALTER TABLE accounts ADD COLUMN away_from timestamptz;
ALTER TABLE accounts ADD COLUMN away_until timestamptz;

-- Until when someone who is no longer an administrator was one: they are told of the mail for some days more.
ALTER TABLE accounts ADD COLUMN admin_until timestamptz;

-- Who made the mail go through the server it goes through, and when. Until now only the audit says it: the first of the last
-- lines that name the same server.
ALTER TABLE installation ADD COLUMN mail_server_by text;
ALTER TABLE installation ADD COLUMN mail_server_at timestamptz;
UPDATE installation SET (mail_server_by, mail_server_at) = (
  SELECT actor_id, at FROM (
    SELECT id, actor_id, at, split_part(detail, ' from ', 1) AS server,
           lag(split_part(detail, ' from ', 1)) OVER (ORDER BY id) AS before
      FROM audit WHERE action = 'settings.mail' AND outcome = 'ok') m
   WHERE server IS DISTINCT FROM before ORDER BY id DESC LIMIT 1);
