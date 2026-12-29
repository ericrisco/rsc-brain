-- Spec rsc-brain-cleanup-with-permission: whoever curates a brain tells their agent to clean also what waits for a person, and
-- it may, for that one cleanup: what they were shown, as it was, for 2 hours at most. What it changes is kept together as
-- what a Sleep changes is, and undone whole in the same way.
ALTER TABLE sleeps ADD COLUMN kind text NOT NULL DEFAULT 'sleep' CHECK (kind IN ('sleep', 'cleanup'));
ALTER TABLE wiki_settings ADD COLUMN cleanup_enabled boolean NOT NULL DEFAULT true;

-- What each key was shown last of what is blocked in a brain. It holds ids and numbers, never a text.
CREATE TABLE cleanup_lists (
  id          text NOT NULL UNIQUE,
  brain_id    text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  -- As in sleeps: a connection is one key across those its refreshes hand out.
  key_id      text NOT NULL,
  account_id  text NOT NULL REFERENCES accounts(id),
  made_at     timestamptz NOT NULL,
  -- How many purges the brain had, of its wiki and its journal: any since, and all of it is shown again.
  purges      integer NOT NULL,
  -- [{kind, id, version, pages, older}], as in cleanup_permit_items.
  items       jsonb NOT NULL,
  -- What the lists before it had shown, when the caller went on after one of them, and is as it was: of each its id, a digest of
  -- how it was and which of its parts were written before their page changed. This one has none of those.
  shown       text[] NOT NULL DEFAULT '{}',
  -- The question that the program of the agent shows the person, if it can: its answer comes back with a secret, used once.
  state_hash  text,
  asked_at    timestamptz,
  asked_for   jsonb,
  answer      text CHECK (answer IN ('accept', 'decline', 'cancel')),
  answered_at timestamptz,
  PRIMARY KEY (brain_id, key_id),
  CHECK (answer IS NULL OR asked_at IS NOT NULL),
  CHECK ((answer IS NULL) = (answered_at IS NULL))
);

-- That a person said no to the question, in a brain, with whatever key: for 24 hours only a yes of theirs to it opens a cleanup
-- there (wiki/cleanup-ask.ts). It outlives the key; a yes takes it away.
CREATE TABLE cleanup_refusals (
  brain_id   text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id),
  at         timestamptz NOT NULL,
  PRIMARY KEY (brain_id, account_id)
);

-- Each yes of a person, in the cleanup or the Sleep it was given for. It is over with it.
CREATE TABLE cleanup_permits (
  id         text PRIMARY KEY,
  brain_id   text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  sleep_id   text NOT NULL REFERENCES sleeps(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES accounts(id),
  key_id     text NOT NULL,
  -- With which list (cleanup_lists), which is for one cleanup; and what was asked for of it, as a digest of ids: the same
  -- request again is the same yes.
  list_id    text NOT NULL,
  request    text NOT NULL,
  at         timestamptz NOT NULL,
  -- How many purges the brain had when they were shown it: any since, and it covers nothing.
  purges     integer NOT NULL,
  -- told: the agent says that the person did. asked: they answered the question that rsc-brain put to them.
  how        text NOT NULL CHECK (how IN ('asked', 'told')),
  -- all: all that was on the list.
  scope      text NOT NULL CHECK (scope IN ('all', 'some')),
  -- With which words. With room for the marks of a purge.
  words      text NOT NULL CHECK (length(words) <= 650),
  -- The entry or the page that says those same words, when the agent had read it.
  seen_in    text,
  UNIQUE (sleep_id, list_id, request)
);
CREATE INDEX cleanup_permits_list ON cleanup_permits (list_id);
CREATE INDEX cleanup_permits_brain ON cleanup_permits (brain_id);

-- What each yes covers, as it was shown.
CREATE TABLE cleanup_permit_items (
  permit_id text NOT NULL REFERENCES cleanup_permits(id) ON DELETE CASCADE,
  kind      text NOT NULL CHECK (kind IN ('proposal', 'page')),
  target_id text NOT NULL,
  -- Of a proposal, a digest of what it says and of how its parts were.
  version   text,
  -- How each page that it may write was, by its id: its revision, and digests of what blocks it (wiki/blocked.ts). As the
  -- cleanup itself writes one, how it leaves it.
  pages     jsonb NOT NULL,
  -- Of a proposal, its parts that were shown as written on an older revision of their page: approving one of those replaces a
  -- newer text, and the person knew.
  older     integer[] NOT NULL DEFAULT '{}',
  -- waits: it was returned, and waits again because a person undid the cleanup.
  outcome   text CHECK (outcome IN ('approved', 'returned', 'changed', 'waits')),
  PRIMARY KEY (permit_id, kind, target_id),
  CHECK ((kind = 'proposal') = (version IS NOT NULL))
);

-- The known debates that each change of a cleanup took off (`gone`), and those it put in their place: undoing it gives them
-- back (wiki/cleanup-marks.ts). `goes`: what was put in the place of what, a number for each lot of a change.
CREATE TABLE cleanup_marks (
  brain_id        text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  change_id       text NOT NULL REFERENCES wiki_changes(id) ON DELETE CASCADE,
  gone            boolean NOT NULL,
  goes            integer NOT NULL,
  page_a          text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  page_b          text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  acknowledged_by text NOT NULL REFERENCES accounts(id),
  acknowledged_at timestamptz NOT NULL,
  reason          text NOT NULL CHECK (length(reason) <= 1000),
  key_name        text,
  PRIMARY KEY (change_id, gone, page_a, page_b)
);
CREATE INDEX cleanup_marks_brain ON cleanup_marks (brain_id);
CREATE INDEX cleanup_marks_a ON cleanup_marks (page_a);
CREATE INDEX cleanup_marks_b ON cleanup_marks (page_b);

-- What each change of a cleanup did to the protection of a page: merging one that a person protected into one that was not
-- protects the one that stays, and undoing it takes that back (wiki/cleanup-protection.ts).
CREATE TABLE cleanup_protection (
  brain_id     text NOT NULL REFERENCES brains(id) ON DELETE CASCADE,
  change_id    text NOT NULL REFERENCES wiki_changes(id) ON DELETE CASCADE,
  page_id      text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  "on"         boolean NOT NULL,
  protected_by text REFERENCES accounts(id),
  protected_at timestamptz,
  PRIMARY KEY (change_id, page_id)
);
CREATE INDEX cleanup_protection_brain ON cleanup_protection (brain_id);
CREATE INDEX cleanup_protection_page ON cleanup_protection (page_id);

-- In v0.25.0 an account that lost its confirmed email because an administrator gave it to another was not left in doubt
-- (src/domain/accounts.ts, notOthers). Every person had one until then, so whoever has none lost it. Not those whose owner got
-- the account back already, with a link for a new password: they sign in with an address of nobody (guards.ts, NOBODYS).
UPDATE accounts SET email_unsure = true
 WHERE kind = 'person' AND confirmed_email IS NULL AND email NOT LIKE '%@no-email.invalid';
