-- Spec own-email-and-address (D19): the last email that counts as this person's. It is theirs because they were invited to
-- it by an administrator, or had none, and accepted with its link, or because an administrator said so; never because they typed it. While it is not the one
-- they sign in with, that one gives them no right: whatever is given to it waits, as if nobody had it (src/domain/accounts.ts).
-- One email is of one person at most. The accounts of until now were all made by invitation or in the setup.
-- emails_off: the ones an administrator took off them, which they do not put on again; an email leaves it when an
-- administrator allows it, or when it is confirmed for anybody.
ALTER TABLE accounts ADD COLUMN confirmed_email text, ADD COLUMN emails_off text[] NOT NULL DEFAULT '{}';
UPDATE accounts SET confirmed_email = email WHERE email IS NOT NULL;
-- email_unsure: an email that nobody had confirmed was on the account and left it, and no new password by link came since.
-- Whoever put it there may have been a stranger, and left keys behind: the first such password ends them (src/domain/login.ts).
-- Or the one that was confirmed became another account's, on the word of nobody who administers: then joining a brain does not
-- confirm the one there is (src/domain/accounts.ts, joiningConfirms).
ALTER TABLE accounts ADD COLUMN email_unsure boolean NOT NULL DEFAULT false;
-- recovers: made by an administrator or at the terminal, for whoever cannot get in: used on an account whose email is not its
-- last confirmed one, it puts that one back. One the person asked for themselves does not.
ALTER TABLE password_resets ADD COLUMN recovers boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX accounts_confirmed_email ON accounts (confirmed_email) WHERE confirmed_email IS NOT NULL;

-- Whoever stopped a Sleep in the web while its agent could go on with it, or undid one it left half done: the agent is told,
-- and not to begin another unless the person asks (src/domain/sleep.ts).
ALTER TABLE sleeps ADD COLUMN stopped_by text REFERENCES accounts (id);
