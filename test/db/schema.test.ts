// Migration 0001 enforces its own rules, so no code path can store an account or key that breaks them.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { openPool } from '../../src/db/db.ts'
import { MIGRATIONS_DIR, migrate, migrationFiles, STEPS } from '../../src/db/migrate.ts'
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

// Migration 0037 (spec rsc-brain-agent-review): what an agent reviewed is stored apart from what a person did.
describe('schema 0037: an agent’s review', { skip: skipPg }, () => {
  let t: TestDb
  const now = new Date('2026-12-22T10:00:00Z')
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
      `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary) VALUES ('wlg_1', 'brn_a', $1, 'acc_p', 'write', 'W')`,
      [now],
    )
    await t.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at)
       VALUES ('chg_1', 'brn_a', 'wlg_1', 'acc_p', 'crd_x', $1)`,
      [now],
    )
  })
  after(async () => t.drop())
  const rejects = (sql: string, params: unknown[] = []) => assert.rejects(() => t.db.query(sql, params))

  it('a page starts with no agent’s review; one names who, with which key and when', async () => {
    const p = await t.db.one("SELECT * FROM pages WHERE id = 'pg_a'")
    assert.deepEqual([p?.agent_reviewed_revision, p?.agent_reviewed_by], [0, null])
    await rejects("UPDATE pages SET agent_reviewed_revision = 1 WHERE id = 'pg_a'")
    await t.db.query(
      `UPDATE pages SET agent_reviewed_revision = 1, agent_reviewed_by = 'acc_p', agent_reviewed_key = 'K',
         agent_reviewed_reason = 'R', agent_reviewed_at = $1 WHERE id = 'pg_a'`,
      [now],
    )
    await rejects("UPDATE pages SET agent_reviewed_by = 'acc_nobody' WHERE id = 'pg_a'")
    // A purge takes the reason away, never who and when.
    await t.db.query("UPDATE pages SET agent_reviewed_reason = NULL WHERE id = 'pg_a'")
  })

  it('a change kept by an agent has a state of its own, and names who, with which key and when', async () => {
    await rejects("UPDATE wiki_changes SET state = 'kept_by_agent' WHERE id = 'chg_1'")
    await t.db.query(
      `UPDATE wiki_changes SET state = 'kept_by_agent', agent_reviewed_by = 'acc_p', agent_reviewed_key = 'K',
         agent_reviewed_at = $1 WHERE id = 'chg_1'`,
      [now],
    )
    await t.db.query("UPDATE wiki_changes SET state = 'kept' WHERE id = 'chg_1'")
    await rejects("UPDATE wiki_changes SET agent_reviewed_reason = repeat('x', 2601) WHERE id = 'chg_1'")
  })
})

// Migration 0039 (spec rsc-brain-agent-review, CA3): a revision that puts an earlier one back says which, also those
// written before the column was there, told from what a revert and an undo left written then.
describe('schema 0039: the revision a revision puts back', { skip: skipPg }, () => {
  let t: TestDb
  const now = new Date('2026-12-22T10:00:00Z')
  before(async () => {
    t = await freshDatabase()
    const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
    const until = [...files, ...STEPS.map((x) => x.id)].filter((id) => id < '0039').sort()
    await migrate(t.db, MIGRATIONS_DIR, { until })
    const q = (sql: string) => t.db.query(sql, [now])
    await q(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
    )
    await q(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
    )
    await q(
      "INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at) VALUES ('pg_a', 'brn_a', 'a', 'topic', 'A', 6, $1, $1)",
    )
    for (const [n, kind, note] of [
      [1, 'direct', null],
      [2, 'write', null],
      [3, 'undo', 'undo of change chg_1'],
      [4, 'revert', 'back to revision 2'],
      [5, 'direct', 'back to revision 99'],
      [6, 'undo', 'undo of change chg_2'],
      // What a history brought by hand may say: no such revision, none, itself, and what is no number.
      [7, 'revert', 'back to revision 0'],
      [8, 'revert', 'back to revision 000000000'],
      [9, 'revert', 'back to revision 9'],
      [10, 'revert', 'back to revision 99999999999999999999'],
      [11, 'revert', 'back to revision 3\nback to revision 4'],
      [12, 'revert', 'back to revision -1'],
      [0, 'revert', 'back to revision 1'],
      [-1, 'revert', 'back to revision 1'],
      [13, 'revert', 'back to revision 0004'],
    ] as const)
      await t.db.query(
        `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, sources, links,
           kind, author_id, credential_id, note, created_at)
         VALUES ('pg_a', $1, 'a', 'topic', 'A', '', '', '{}', 'current', '[]', '[]', $2, 'acc_p', 'crd_x', $3, $4)`,
        [n, kind, note, now],
      )
    for (const [i, before, after, undone, created] of [
      [1, 1, 2, 3, false],
      // A page it created is retired by its undo: nothing earlier comes back.
      [2, null, 5, 6, true],
      // Undos that go round, of a revision that is not there, and of one that is none.
      [3, 0, 20, 12, false],
      [4, 19, 21, 20, false],
      [7, 18, 20, 21, false],
      [5, null, 30, null, false],
      [6, 40, 31, 13, false],
    ] as const) {
      await q(
        `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary) VALUES ('wlg_${i}', 'brn_a', $1, 'acc_p', 'write', 'W')`,
      )
      await q(
        `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at)
         VALUES ('chg_${i}', 'brn_a', 'wlg_${i}', 'acc_p', 'crd_x', $1)`,
      )
      await t.db.query(
        `INSERT INTO wiki_change_parts (change_id, part, page_id, created, revision_before, revision_after, address_after,
           undo_revision) VALUES ($1, 0, 'pg_a', $2, $3, $4, 'a', $5)`,
        [`chg_${i}`, created, before, after, undone],
      )
    }
    // Purges of the last revision: of the last two at once, and of the last one and then the one before.
    for (const [page, two, three] of [
      ['pg_b', 1, 1],
      ['pg_c', 2, 1],
    ] as const) {
      await t.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at)
         VALUES ($2, 'brn_a', $2, 'topic', 'A', 3, $1, $1)`,
        [now, page],
      )
      for (const [n, purged] of [
        [1, null],
        [2, two],
        [3, three],
      ] as const)
        await t.db.query(
          `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, sources, links,
             kind, author_id, credential_id, created_at, purged_at, purged_by, purged_reason)
           VALUES ($1, $2, $1, 'topic', 'A', '', '', '{}', 'current', '[]', '[]', 'direct', 'acc_p', 'crd_x', $3::timestamptz,
             $3::timestamptz + make_interval(hours => $4::int), $5, $6)`,
          [page, n, now, purged, purged && 'acc_p', purged && 'R'],
        )
    }
    // What was written after the purge of the second, in hours: at the same moment; later, and one more that says before
    // it (a history brought by hand); only later.
    for (const [page, ...written] of [
      ['pg_d', 1],
      ['pg_e', 2, 0],
      ['pg_f', 2, 3],
    ] as const) {
      await t.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at)
         VALUES ($2, 'brn_a', $2, 'topic', 'A', 3, $1, $1)`,
        [now, page],
      )
      for (const [i, h] of [0, 0, ...written].entries())
        await t.db.query(
          `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, sources, links,
             kind, author_id, credential_id, created_at, purged_at, purged_by, purged_reason)
           VALUES ($1, $2, $1, 'topic', 'A', '', '', '{}', 'current', '[]', '[]', 'direct', 'acc_p', 'crd_x',
             $3::timestamptz + make_interval(hours => $4::int),
             CASE WHEN $2 = 2 THEN $3::timestamptz + interval '1 hour' END, CASE WHEN $2 = 2 THEN 'acc_p' END,
             CASE WHEN $2 = 2 THEN 'R' END)`,
          [page, i + 1, now, h],
        )
    }
    await migrate(t.db)
  })
  after(async () => t.drop())

  it('one was the last when it was purged only if all that follow were written after that', async () => {
    const r = await t.db.query(
      "SELECT page_id, restores FROM page_revisions WHERE page_id IN ('pg_d', 'pg_e', 'pg_f') AND revision = 2 ORDER BY 1",
    )
    assert.deepEqual(
      r.map((x) => [x.page_id, x.restores]),
      [
        ['pg_d', null],
        ['pg_e', null],
        ['pg_f', 1],
      ],
    )
  })

  it('a purge of the last revision put back the last one that stayed, not one purged with it', async () => {
    const r = await t.db.query(
      "SELECT page_id, restores FROM page_revisions WHERE page_id IN ('pg_b', 'pg_c') ORDER BY page_id, revision",
    )
    assert.deepEqual(
      r.map((x) => [x.page_id, x.restores]),
      [
        ['pg_b', null],
        ['pg_b', null],
        ['pg_b', 1],
        ['pg_c', null],
        ['pg_c', null],
        ['pg_c', 2],
      ],
    )
  })

  it('those of before say it too; what puts nothing back says nothing', async () => {
    const r = await t.db.query(
      "SELECT revision, restores FROM page_revisions WHERE page_id = 'pg_a' AND revision BETWEEN 1 AND 6 ORDER BY revision",
    )
    assert.deepEqual(
      r.map((x) => x.restores),
      [null, null, 1, 2, null, null],
    )
  })

  // An import of before could bring a page with thousands of purged revisions, and an update that takes hours is one that
  // never ends. This takes a moment; looked for one by one, it took minutes with half of them.
  it('a page with thousands of purged revisions does not hold the update', async () => {
    const x = await freshDatabase()
    try {
      const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
      const until = [...files, ...STEPS.map((y) => y.id)].filter((id) => id < '0039').sort()
      await migrate(x.db, MIGRATIONS_DIR, { until })
      await x.db.query(
        "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
        [now],
      )
      await x.db.query(
        "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
        [now],
      )
      await x.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at)
         SELECT 'pg_' || k, 'brn_a', 'a' || k, 'topic', 'A', 4000, $1, $1 FROM generate_series(1, 3) k`,
        [now],
      )
      // Each purged before the one it follows, each after it, and all at once.
      await x.db.query(
        `INSERT INTO page_revisions (page_id, revision, address, type, title, summary, body, tags, status, sources, links,
           kind, author_id, credential_id, created_at, purged_at, purged_by, purged_reason)
         SELECT 'pg_' || k, g, 'a', 'topic', 'A', '', '', '{}', 'current', '[]', '[]', 'direct', 'acc_p', 'crd_x',
                $1::timestamptz, $1::timestamptz - make_interval(days => 1, secs => (CASE k WHEN 1 THEN g WHEN 2 THEN -g ELSE 0 END)),
                'acc_p', 'R' FROM generate_series(1, 3) k, generate_series(1, 4000) g`,
        [now],
      )
      await x.db.query(
        `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET statement_timeout = ''30s''', current_database()); END $$`,
      )
      const fresh = openPool(x.url, { max: 1 })
      try {
        await migrate(fresh)
      } finally {
        await fresh.close()
      }
      const r = await x.db.query(
        'SELECT page_id, count(restores)::int AS n, count(*) FILTER (WHERE restores = revision - 1)::int AS before FROM page_revisions GROUP BY 1 ORDER BY 1',
      )
      assert.deepEqual(
        r.map((y) => [y.n, y.before]),
        [
          [3999, 3999],
          [0, 0],
          [0, 0],
        ],
      )
    } finally {
      await x.drop()
    }
  })

  it('odd history never stops the update: what is no earlier revision says nothing', async () => {
    const r = await t.db.query(
      "SELECT revision, restores FROM page_revisions WHERE page_id = 'pg_a' AND revision NOT BETWEEN 1 AND 6 ORDER BY revision",
    )
    assert.deepEqual(
      r.map((x) => [x.revision, x.restores]),
      [...[-1, 0, 7, 8, 9, 10, 11, 12].map((n) => [n, null]), [13, 4]],
    )
  })

  it('it is always an earlier one', async () => {
    for (const n of [0, 6, 7])
      await assert.rejects(() =>
        t.db.query('UPDATE page_revisions SET restores = $1 WHERE revision = 6', [n]),
      )
  })
})

// Migration 0040 (spec rsc-brain-agent-review): the activity of before did not say which proposal an undo was of. It is
// told by the line of the log nearest to it with its words; nothing else of the same account gets a proposal.
// An undo undone, that one undone, and so on, thousands of times on one page: an agent can do it in an afternoon. The chain
// is followed one by one, and each step finds the next without going through the others, or the update takes hours.
describe('schema 0040: a very long chain of undos', { skip: skipPg }, () => {
  it('does not hold the update, and all of it says its proposal', async () => {
    const x = await freshDatabase()
    try {
      const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
      const until = [...files, ...STEPS.map((y) => y.id)].filter((id) => id < '0040').sort()
      await migrate(x.db, MIGRATIONS_DIR, { until })
      const n = 24_000
      const id = (kind: string, i = 'i') => `'${kind}_' || lpad(to_hex(${i}), 12, '0')`
      const each = `FROM generate_series(1, ${n}) i`
      await x.db.query(`
        INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', now());
        INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', now(), now());
        INSERT INTO proposals (id, brain_id, title, author_id, credential_id, status, created_at)
          VALUES ('prp_1', 'brn_a', 'P', 'acc_p', 'crd_x', 'approved', now());
        INSERT INTO pages (id, brain_id, address, type, title, revision, created_at, updated_at)
          VALUES ('pg_1', 'brn_a', 'a', 'topic', 'A', ${n}, now(), now());
        INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary)
          SELECT ${id('wlg')}, 'brn_a', now() - i * interval '1 minute', 'acc_p', 'undo', 'Undone: P' ${each};
        INSERT INTO wiki_changes (id, brain_id, log_id, proposal_id, actor_id, credential_id, created_at, state)
          SELECT ${id('chg')}, 'brn_a', ${id('wlg')}, CASE WHEN i = 1 THEN 'prp_1' END, 'acc_p', 'crd_x', now(), 'undone' ${each};
        INSERT INTO wiki_change_parts (change_id, part, page_id, revision_before, revision_after, address_after, state, undo_revision)
          SELECT ${id('chg')}, 0, 'pg_1', i - 1, i, 'a', 'undone', CASE WHEN i < ${n} THEN i + 1 END ${each};`)
      await x.db.query(
        `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET statement_timeout = ''30s''', current_database()); END $$`,
      )
      const fresh = openPool(x.url, { max: 1 })
      try {
        await migrate(fresh)
      } finally {
        await fresh.close()
      }
      const r = await x.db.one("SELECT count(*)::int AS n FROM wiki_log WHERE proposal_id = 'prp_1'")
      assert.equal(r?.n, n)
    } finally {
      await x.drop()
    }
  })
})

describe('schema 0040: the activity of an undo, and what is near it', { skip: skipPg }, () => {
  let t: TestDb
  const at = (seconds: number) => new Date(Date.parse('2026-12-22T10:00:00Z') + seconds * 1000)
  before(async () => {
    t = await freshDatabase()
    const files = (await migrationFiles(MIGRATIONS_DIR)).map((f) => f.slice(0, -4))
    const until = [...files, ...STEPS.map((x) => x.id)].filter((id) => id < '0040').sort()
    await migrate(t.db, MIGRATIONS_DIR, { until })
    const q = (sql: string, ...p: unknown[]) => t.db.query(sql, p)
    await q(
      "INSERT INTO accounts (id, kind, email, name, created_at) VALUES ('acc_p', 'person', 'p@x.com', 'P', $1)",
      at(0),
    )
    await q(
      "INSERT INTO brains (id, slug, name, created_by, created_at, updated_at) VALUES ('brn_a', 'aa', 'A', 'acc_p', $1, $1)",
      at(0),
    )
    const log = (id: string, s: number, kind: string, summary: string, change: string | null = null) =>
      q(
        `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, change_id) VALUES ($1, 'brn_a', $2, 'acc_p', $3, $4, $5)`,
        id,
        at(s),
        kind,
        summary,
        change,
      )
    const event = (s: number, label: string) =>
      q(
        "INSERT INTO events (brain_id, at, kind, account_id, label) VALUES ('brn_a', $1, 'wiki.changed', 'acc_p', $2)",
        at(s),
        label,
      )
    // Two proposals with one title, undone in the web 5 seconds apart, and between them something written directly.
    for (const [n, s] of [
      [1, 100],
      [2, 105],
    ] as const) {
      await q(
        `INSERT INTO proposals (id, brain_id, title, author_id, credential_id, status, created_at)
         VALUES ($1, 'brn_a', 'The same', 'acc_p', 'crd_x', 'approved', $2)`,
        `prp_${n}`,
        at(n),
      )
      await log(`wlg_${n}`, n, 'proposal', 'The same')
      await q(
        `INSERT INTO wiki_changes (id, brain_id, log_id, proposal_id, actor_id, credential_id, created_at)
         VALUES ($1, 'brn_a', $2, $3, 'acc_p', 'crd_x', $4)`,
        `chg_${n}`,
        `wlg_${n}`,
        `prp_${n}`,
        at(n),
      )
      await log(`wlg_u${n}`, s, 'undo', 'Undone: The same', `chg_${n}`)
      await event(s, 'Undone: The same')
    }
    await log('wlg_d', 101, 'direct', 'Direct edit: another')
    await event(101, 'Direct edit: another')
    await migrate(t.db)
  })
  after(async () => t.drop())

  it('each undo has its own proposal, and a direct write a second later has none', async () => {
    const r = await t.db.query('SELECT label, target_id FROM events ORDER BY at')
    assert.deepEqual(
      r.map((x) => [x.label, x.target_id]),
      [
        ['Undone: The same', 'prp_1'],
        ['Direct edit: another', null],
        ['Undone: The same', 'prp_2'],
      ],
    )
  })
})

// Spec learning-memory C1, C2 (plan §11.3.1): the retrievals, the evidence register and its slots keep closed lists
// and their own uniqueness, so no path can store a way, a fact or a weight the rules do not know.
describe('schema 0041 constraints', { skip: skipPg }, () => {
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
