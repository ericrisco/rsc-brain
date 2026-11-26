// Migration 0001 enforces its own rules, so no code path can store an account or key that breaks them.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { migrate } from '../../src/db/migrate.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'

describe('schema 0001 constraints', { skip: skipPg }, () => {
  let t: TestDb
  const now = new Date('2026-10-29T10:00:00Z')
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
    await t.db.query(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1), ('acc_s', 'service', NULL, 'S', $1)",
      [now],
    )
    await t.db.query(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
      [now],
    )
  })
  after(async () => t.drop())

  const rejects = (sql: string, params: unknown[] = []) => assert.rejects(() => t.db.query(sql, params))

  it('a person has an email and a service has none', async () => {
    await rejects("INSERT INTO accounts (id, kind, name, created_at) VALUES ('acc_x', 'person', 'X', $1)", [
      now,
    ])
    await rejects(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_y', 'service', 'y@x.com', 'Y', $1)",
      [now],
    )
  })

  it('a service is never an administrator, and emails are stored lowercase', async () => {
    await rejects(
      "INSERT INTO accounts (id, kind, name, is_admin, created_at) VALUES ('acc_z', 'service', 'Z', true, $1)",
      [now],
    )
    await rejects(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_w', 'person', 'W@X.com', 'W', $1)",
      [now],
    )
  })

  it('brain names are slugs', async () => {
    await rejects(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_b', 'Bad Name', 'B', 'acc_p', $1, $1)",
      [now],
    )
  })

  it('a short key has a parent, an expiry and a brain; read brains need on-behalf', async () => {
    await t.db.query(
      "INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, created_at) VALUES ('crd_m', 'acc_s', 'main', 'm', 'h1', 'abcd', 'write', $1)",
      [now],
    )
    await rejects(
      "INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, write_brain_id, created_at, expires_at) VALUES ('crd_1', 'acc_s', 'short', 'k', 'h2', 'abcd', 'write', 'brn_a', $1, $1)",
      [now],
    )
    await rejects(
      "INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, parent_id, write_brain_id, read_brain_ids, created_at, expires_at) VALUES ('crd_2', 'acc_s', 'short', 'k', 'h3', 'abcd', 'write', 'crd_m', 'brn_a', '{brn_a}', $1, $1)",
      [now],
    )
    await rejects(
      "INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, created_at) VALUES ('crd_3', 'acc_p', 'token', 't', 'h4', 'abcd', 'write', $1)",
      [now],
    )
  })
})

// Migration 0032 (spec learning-memory, plan §3.1): the states and reasons of tranche 1 are closed lists.
describe('schema 0032 constraints', { skip: skipPg }, () => {
  let t: TestDb
  const now = new Date('2026-11-25T10:00:00Z')
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
    await t.db.query(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
      [now],
    )
    await t.db.query(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
      [now],
    )
    await t.db.query(
      "INSERT INTO pages (id, brain_id, address, type, title, created_at, updated_at) VALUES ('pg_a', 'brn_a', 'a', 'topic', 'A', $1, $1)",
      [now],
    )
    await t.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary) VALUES ('wlg_1', 'brn_a', $1, 'acc_p', 'undo', 'Undone')`,
      [now],
    )
  })
  after(async () => t.drop())

  const rejects = (sql: string, params: unknown[] = []) => assert.rejects(() => t.db.query(sql, params))

  it('a wiki writes in «auto» or «ask_first» only', async () => {
    await t.db.query("INSERT INTO wiki_settings (brain_id, write_mode) VALUES ('brn_a', 'ask_first')")
    await rejects("UPDATE wiki_settings SET write_mode = 'sometimes' WHERE brain_id = 'brn_a'")
  })

  it('the lifetime of each type is whole days from 1 to 3650, or null; keys are types of entry (review R1)', async () => {
    const set = (v: string) =>
      t.db.query("UPDATE wiki_settings SET entry_lifetimes = $1::jsonb WHERE brain_id = 'brn_a'", [v])
    await set('{"step": 1, "note": 3650, "decision": null, "learning": 60}')
    for (const bad of [
      '{"step": 7.5}',
      '{"step": "x"}',
      '{"note": 1e300}',
      '{"step": 0}',
      '{"step": 3651}',
      '{"step": -3}',
      '{"weapon": 5}',
      '{"step": true}',
      '[]',
    ])
      await assert.rejects(() => set(bad), bad)
    await set('{}')
  })

  it('a proposal may be applied, partly applied or stale; a part says why it waits', async () => {
    for (const [i, status] of ['applied', 'partially_applied', 'stale'].entries())
      await t.db.query(
        `INSERT INTO proposals (id, brain_id, title, author_id, credential_id, status, created_at)
         VALUES ($1, 'brn_a', 'T', 'acc_p', 'crd_x', $2, $3)`,
        [`prp_${i}`, status, now],
      )
    for (const [i, status] of ['applied', 'stale', 'undone', 'pending'].entries())
      await t.db.query(
        "INSERT INTO proposal_ops (proposal_id, idx, op, status) VALUES ('prp_0', $1, '{}', $2)",
        [i, status],
      )
    for (const reason of ['protected', 'correction', 'ask_first', 'depends'])
      await t.db.query("UPDATE proposal_ops SET hold_reason = $1 WHERE proposal_id = 'prp_0' AND idx = 3", [
        reason,
      ])
    await rejects("UPDATE proposal_ops SET hold_reason = 'whim' WHERE proposal_id = 'prp_0' AND idx = 3")
    await rejects("UPDATE proposals SET status = 'lost' WHERE id = 'prp_0'")
  })

  it('a change for review has a closed list of states; its parts too', async () => {
    await t.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at)
       VALUES ('chg_1', 'brn_a', 'wlg_1', 'acc_p', 'crd_x', $1)`,
      [now],
    )
    const c = await t.db.one("SELECT state FROM wiki_changes WHERE id = 'chg_1'")
    assert.equal(c?.state, 'pending_review')
    for (const state of ['kept', 'undone', 'partly_undone'])
      await t.db.query("UPDATE wiki_changes SET state = $1 WHERE id = 'chg_1'", [state])
    await rejects("UPDATE wiki_changes SET state = 'forgotten' WHERE id = 'chg_1'")
    await t.db.query(
      `INSERT INTO wiki_change_parts (change_id, part, page_id, created, revision_after, address_after, status_before)
       VALUES ('chg_1', 0, 'pg_a', true, 1, 'a', NULL)`,
    )
    const p = await t.db.one(
      "SELECT state, undone_by_person FROM wiki_change_parts WHERE change_id = 'chg_1'",
    )
    assert.deepEqual({ ...p }, { state: 'applied', undone_by_person: false })
    await rejects("UPDATE wiki_change_parts SET state = 'kept' WHERE change_id = 'chg_1'")
  })

  it('the log and the revisions know «undo»; only the log knows «protect»', async () => {
    await t.db.query(
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary) VALUES ('wlg_2', 'brn_a', $1, 'acc_p', 'protect', 'Protected: a')`,
      [now],
    )
    await t.db.query(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id, credential_id, created_at)
       VALUES ('pg_a', 1, 'a', 'topic', 'A', '', '', '{}', 'current', 'undo', 'acc_p', 'crd_x', $1)`,
      [now],
    )
    await rejects(
      `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, kind, author_id, credential_id, created_at)
       VALUES ('pg_a', 2, 'a', 'topic', 'A', '', '', '{}', 'current', 'protect', 'acc_p', 'crd_x', $1)`,
      [now],
    )
  })
})

// Spec learning-memory C1, C2 (plan §11.3.1): the retrievals, the evidence register and its slots keep closed lists
// and their own uniqueness, so no path can store a way, a fact or a weight the rules do not know.
describe('schema 0036 constraints', { skip: skipPg }, () => {
  let t: TestDb
  const now = new Date('2026-11-26T10:00:00Z')
  before(async () => {
    t = await freshDatabase()
    await migrate(t.db)
    await t.db.query(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
      [now],
    )
    await t.db.query(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
      [now],
    )
    await t.db.query(
      `INSERT INTO credentials (id, account_id, kind, name, secret_hash, last4, perm, all_brains, created_at, expires_at)
       VALUES ('crd_p', 'acc_p', 'token', 't', 'h', 'abcd', 'write', true, $1, $1)`,
      [now],
    )
    await t.db.query(
      `INSERT INTO trail (brain_id, at, account_id, credential_id, kind, result_ids) VALUES ('brn_a', $1, 'acc_p', 'crd_p', 'context', '{}')`,
      [now],
    )
  })
  after(async () => t.drop())

  const rejects = (sql: string, params: unknown[] = []) => assert.rejects(() => t.db.query(sql, params))
  const item = (position: number, via: string, origin = 'entry', kind = 'entry') =>
    t.db.query(
      `INSERT INTO trail_items (trail_id, position, brain_id, account_id, at, item_kind, item_id, item_type, via, origin, shown)
       VALUES ((SELECT max(id) FROM trail), $1, 'brn_a', 'acc_p', $2, $3, 'ent_x', 'note', $4, $5, true)`,
      [position, now, kind, via, origin],
    )

  it('a served item has a known way, origin and kind; one item per position of a retrieval', async () => {
    for (const [i, via] of [
      'words',
      'meaning',
      'words+meaning',
      'link',
      'recent',
      'priority',
      'direct',
    ].entries())
      await item(i + 1, via)
    await assert.rejects(item(20, 'guess'))
    await assert.rejects(item(21, 'words', 'page_maybe'))
    await assert.rejects(item(22, 'words', 'entry', 'file'))
    await assert.rejects(item(1, 'words'), /duplicate key/)
  })

  it('keys and sessions do «task», «compile» or «sleep» work', async () => {
    await rejects("UPDATE credentials SET work = 'play' WHERE id = 'crd_p'")
    await t.db.query("UPDATE credentials SET work = 'compile', run_ref = 'r1' WHERE id = 'crd_p'")
  })

  it('a line of evidence has a known fact and side, a note of up to 500, and one line per item, fact and cause', async () => {
    const line = (fact: string, side: string, cause: string, note: string | null = null) =>
      t.db.query(
        `INSERT INTO evidence (brain_id, item_kind, item_id, fact, side, weight, error, evidence_key, account_id, day, note, cause, at)
         VALUES ('brn_a', 'entry', 'ent_x', $1, $2, 0.5, false, 'k', 'acc_p', '2026-11-26', $3, $4, $5)`,
        [fact, side, note, cause, now],
      )
    for (const f of [
      'used',
      'useful',
      'unused',
      'unused_retracted',
      'misleading',
      'reinforced',
      'person_error',
      'person_error_retracted',
    ])
      await line(f, 'for', `c:${f}`)
    await assert.rejects(line('liked', 'for', 'c:x'))
    await assert.rejects(line('used', 'sideways', 'c:y'))
    await assert.rejects(line('misleading', 'against', 'c:z', 'x'.repeat(501)))
    await assert.rejects(line('used', 'for', 'c:used'), /duplicate key/)
  })

  it('a slot is in the «use» or «reinforce» lane, in a known state, once per account, item and day', async () => {
    const slot = (lane: string, state: string) =>
      t.db.query(
        `INSERT INTO evidence_slots (account_id, item_id, day, lane, brain_id, state) VALUES ('acc_p', 'ent_x', '2026-11-26', $1, 'brn_a', $2)`,
        [lane, state],
      )
    await slot('use', 'unused')
    await slot('reinforce', 'done')
    await assert.rejects(slot('use', 'used'), /duplicate key/)
    await assert.rejects(slot('vote', 'used'))
    await assert.rejects(t.db.query("UPDATE evidence_slots SET state = 'maybe' WHERE lane = 'use'"))
  })

  it('a session mark is «rated» or «misleading»; revisions of an entry may name their session', async () => {
    await t.db.query(
      "INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ('k', 'ent_x', 'rated', 'brn_a', $1)",
      [now],
    )
    await rejects(
      "INSERT INTO session_marks (evidence_key, item_id, mark, brain_id, at) VALUES ('k', 'ent_x', 'liked', 'brn_a', $1)",
      [now],
    )
    const col = await t.db.one(
      "SELECT is_nullable FROM information_schema.columns WHERE table_name = 'entry_revisions' AND column_name = 'session_id'",
    )
    assert.equal(col?.is_nullable, 'YES')
  })
})
