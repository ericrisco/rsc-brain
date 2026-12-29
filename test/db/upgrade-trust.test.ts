// Spec rsc-brain-trust-valid-keys, C4 and C9: migration 0049 on what v0.14 left (test/helpers/v014.ts). After it nothing
// waits for a review; what a person had seen of each page is no longer kept, and no page is written again; who kept or undid each change, when and why stays. A brain that asked first
// applies at once, and what waited there still waits. And a large one: 20 000 pages as long as real ones and 5 000 changes, in seconds.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Db } from '../../src/db/db.ts'
import { migrate } from '../../src/db/migrate.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'
import { AT, fill014, historyOf, migrateTo014, OLD_STATES } from '../helpers/v014.ts'
import { type World, world } from '../helpers/world.ts'

// Which row version each page is: a page written again, even with the same words, has another, and all its words go into
// the text index again (with 80 000 pages and pg_search, 38 seconds and an index ten times larger).
const versions = async (db: Db) =>
  (await db.one("SELECT md5(string_agg(id || ' ' || ctid || ' ' || xmin, ',' ORDER BY id)) AS v FROM pages"))
    ?.v
// How much of the text index of the pages is still to be put in order, in pages of the index: it puts it in.
const pendingWords = async (db: Db) =>
  Number((await db.one("SELECT gin_clean_pending_list('pages_search') AS n"))?.n)

describe('the update to v0.16 (migration 0049)', { skip: skipPg }, () => {
  let t: TestDb
  let was: unknown
  const pages = () => t.db.query('SELECT id, revision, body, updated_at FROM pages ORDER BY id')

  before(async () => {
    t = await freshDatabase()
    await migrateTo014(t.db)
    await fill014(t.db)
    was = await historyOf(t.db)
  })
  after(async () => t.drop())

  it('no change waits, no page is written again and what was seen of them is gone; the rest of the history is as it was', async () => {
    const before = await pages()
    await pendingWords(t.db)
    const rows = await versions(t.db)
    const applied = await migrate(t.db)
    assert.deepEqual(applied, [
      '0048_pieces',
      '0049_trust_valid_keys',
      '0050_one_ranking',
      '0051_health_ok',
      '0052_invitation_givers',
      '0060_undone_sources',
      '0061_sleep',
      '0062_confirmed_email',
      '0063_cleanup',
    ])
    assert.deepEqual(
      (await t.db.query('SELECT state FROM wiki_changes ORDER BY id')).map((r) => r.state),
      ['accepted', ...OLD_STATES.slice(1)],
    )
    assert.deepEqual(await historyOf(t.db), was)
    assert.deepEqual(await pages(), before)
    assert.equal(await versions(t.db), rows, 'no page is written again')
    assert.equal(await pendingWords(t.db), 0)
    // A reader that was forgotten fails, and does not show old marks (A8).
    await assert.rejects(t.db.query('SELECT reviewed_revision FROM pages'), /reviewed_revision/)
    assert.deepEqual(await migrate(t.db), [], 'once')
  })

  it('a brain that asked first has a line in the audit and a notice for each of its curators, once (A5)', async () => {
    const fresh = await freshDatabase()
    try {
      await migrateTo014(fresh.db)
      await fill014(fresh.db)
      // Another curator, one who is gone, and a brain that applied at once: nothing changes for it.
      await fresh.db.query(
        `INSERT INTO accounts (id, kind, email, name, status, created_at) VALUES
           ('acc_bea000000', 'person', 'bea@example.com', 'Bea', 'active', $1),
           ('acc_gone00000', 'person', 'gone@example.com', 'Gone', 'removed', $1)`,
        [AT],
      )
      await fresh.db.query(
        `INSERT INTO brains (id, slug, name, created_by, created_at, updated_at)
         VALUES ('brn_auto00000', 'auto', 'Auto', 'acc_ana000000', $1, $1)`,
        [AT],
      )
      await fresh.db.query(
        `INSERT INTO memberships (brain_id, account_id, role, created_at) VALUES
           ('brn_old000000', 'acc_bea000000', 'curator', $1), ('brn_old000000', 'acc_gone00000', 'curator', $1),
           ('brn_auto00000', 'acc_ana000000', 'curator', $1)`,
        [AT],
      )
      await fresh.db.query(
        "INSERT INTO wiki_settings (brain_id, write_mode, stale_days) VALUES ('brn_auto00000', 'auto', 90)",
      )
      const last = Number((await fresh.db.one('SELECT max(id)::int AS id FROM notices'))?.id)
      await migrate(fresh.db)
      const audit = await fresh.db.query(
        `SELECT actor_id, credential_id, brain_id, target, outcome, detail FROM audit WHERE action = 'wiki.mode'`,
      )
      assert.deepEqual(
        audit.map((a) => ({ ...a })),
        [
          {
            actor_id: null,
            credential_id: null,
            brain_id: 'brn_old000000',
            target: null,
            outcome: 'ok',
            detail: 'auto (upgrade)',
          },
        ],
      )
      const told = await fresh.db.query(
        'SELECT account_id, brain_id, kind, text, read_at FROM notices WHERE id > $1 ORDER BY account_id',
        [last],
      )
      const text =
        'The wiki of "old" no longer asks before it applies what agents change: it applies at once, with undo. What was already waiting still waits for a curator. To make a page wait, protect it.'
      assert.deepEqual(
        told.map((n) => ({ ...n })),
        ['acc_ana000000', 'acc_bea000000'].map((account_id) => ({
          account_id,
          brain_id: 'brn_old000000',
          kind: 'wiki_mode',
          text,
          read_at: null,
        })),
      )
      assert.deepEqual(await migrate(fresh.db), [])
    } finally {
      await fresh.drop()
    }
  })

  it('from v0.15.1, 0049 and what came later are applied, after 0048; the vectors of the pieces of a long text stay as they are', async () => {
    const from = await freshDatabase()
    try {
      await migrateTo014(from.db, '0049')
      await fill014(from.db)
      await from.db.query(
        `INSERT INTO meaning_vectors (kind, target_id, piece, pieces, brain_id, provider, model, text_hash, vec, updated_at)
         SELECT 'page', 'pg_unseen0000', i, 3, 'brn_old000000', 'p', 'm', 'h', '{0.5}', $1 FROM generate_series(0, 2) i`,
        [AT],
      )
      const vectors = () => from.db.query('SELECT * FROM meaning_vectors ORDER BY kind, target_id, piece')
      const had = await vectors()
      assert.deepEqual(await migrate(from.db), [
        '0049_trust_valid_keys',
        '0050_one_ranking',
        '0051_health_ok',
        '0052_invitation_givers',
        '0060_undone_sources',
        '0061_sleep',
        '0062_confirmed_email',
        '0063_cleanup',
      ])
      assert.equal(had.length, 3)
      assert.deepEqual(await vectors(), had)
      const left = await from.db.one(
        `SELECT (SELECT count(*)::int FROM pages) AS pages,
                (SELECT count(*)::int FROM wiki_changes WHERE state = 'pending_review') AS changes`,
      )
      assert.deepEqual({ ...left }, { pages: 3, changes: 0 })
    } finally {
      await from.drop()
    }
  })

  it('a proposal an older version purged and left waiting in part waits no more; one not purged still waits (A7)', async () => {
    const old = await freshDatabase()
    try {
      await migrateTo014(old.db, '0049')
      await fill014(old.db)
      await old.db.query(
        `INSERT INTO proposals (id, brain_id, title, author_id, credential_id, created_at, status, purged_at)
         SELECT 'prp_' || s, 'brn_old000000', '[purged]', 'acc_hermes000', 'crd_gone', $1, s, $1
           FROM unnest(ARRAY['partially_applied', 'withdrawn']) s`,
        [AT],
      )
      await old.db.query(
        `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason)
         SELECT p, i, '{"op": "create", "address": "x", "purged": true}', s, CASE s WHEN 'pending' THEN 'protected' END
           FROM (VALUES ('prp_partially_applied', 0, 'applied'), ('prp_partially_applied', 1, 'pending'),
                        ('prp_withdrawn', 0, 'pending')) v(p, i, s)`,
      )
      await old.db.query(
        `INSERT INTO proposals (id, brain_id, title, author_id, credential_id, created_at, status)
         VALUES ('prp_not_purged', 'brn_old000000', 'Half', 'acc_hermes000', 'crd_gone', $1, 'partially_applied')`,
        [AT],
      )
      await old.db.query(
        `INSERT INTO proposal_ops (proposal_id, idx, op, status, hold_reason) VALUES
           ('prp_not_purged', 0, '{"op": "create", "address": "y"}', 'applied', NULL),
           ('prp_not_purged', 1, '{"op": "edit", "address": "person"}', 'pending', 'protected')`,
      )
      await migrate(old.db)
      const now = await old.db.query(
        `SELECT p.id, p.status, string_agg(o.status, ' ' ORDER BY o.idx) AS parts
           FROM proposals p JOIN proposal_ops o ON o.proposal_id = p.id GROUP BY p.id ORDER BY p.id`,
      )
      assert.deepEqual(
        now.map((p) => [p.id, p.status, p.parts]),
        [
          ['prp_0a0b0c0d0e0f', 'pending', 'pending'],
          ['prp_not_purged', 'partially_applied', 'applied pending'],
          ['prp_partially_applied', 'applied', 'applied undone'],
          ['prp_withdrawn', 'withdrawn', 'undone'],
        ],
      )
    } finally {
      await old.drop()
    }
  })

  it('a new change is accepted, and none can wait', async () => {
    const change = (id: string, columns = '', values = '') =>
      t.db.query(
        `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at${columns})
         VALUES ($1, 'brn_old000000', 'wlg_old000000', 'acc_hermes000', 'crd', $2${values})`,
        [id, AT],
      )
    await change('chg_new')
    assert.equal((await t.db.one("SELECT state FROM wiki_changes WHERE id = 'chg_new'"))?.state, 'accepted')
    await assert.rejects(change('chg_old', ', state', ", 'pending_review'"), /wiki_changes_state_check/)
  })

  it('a migration of another branch numbered before it, that comes later, is applied too', async () => {
    // The migrator applies whatever is not there yet, in order. (0047 cannot come later: it reads the column that goes.)
    await t.db.query("DELETE FROM schema_migrations WHERE id = '0048_pieces'")
    await t.db.query(
      `ALTER TABLE meaning_vectors DROP CONSTRAINT meaning_vectors_pkey, DROP COLUMN piece, DROP COLUMN pieces,
         ADD PRIMARY KEY (kind, target_id)`,
    )
    assert.deepEqual(await migrate(t.db), ['0048_pieces'])
  })
})

describe('a brain that asked first, after the update (C9)', { skip: skipPg }, () => {
  let w: World
  let ana: string
  let hermes: string
  before(async () => {
    w = await world({
      from: async (db) => {
        await migrateTo014(db)
        await fill014(db)
      },
    })
    ana = await w.web('acc_ana000000')
    hermes = await w.token('acc_hermes000')
  })
  after(async () => w.close())
  const propose = (address: string, baseRevision: number, body: string) =>
    w.call(hermes, 'POST', '/v1/brains/old/proposals', {
      title: address,
      ops: [{ op: 'edit', address, baseRevision, body, reason: 'R.' }],
    })

  it('what waited still waits, and is all that counts; nothing was applied on its own', async () => {
    const brain = (await w.callWeb(ana, 'GET', '/v1/brains/old')).body.brain as {
      stats: { pendingProposals: number; pendingReview: number; pages: number }
    }
    const { pendingProposals, pendingReview, pages } = brain.stats
    assert.deepEqual([pendingProposals, pendingReview, pages], [1, 0, 3])
    const p = await w.callWeb(ana, 'GET', '/v1/proposals/prp_0a0b0c0d0e0f')
    assert.equal((p.body.proposal as { status: string }).status, 'pending')
    assert.equal((p.body.ops as Array<{ holdReason: string }>)[0]?.holdReason, 'ask_first')
  })

  it('its other settings stay, and what an agent sends now applies at once', async () => {
    const s = (await w.callWeb(ana, 'GET', '/v1/brains/old/wiki/settings')).body
    assert.deepEqual([s.writeMode, s.staleDays], ['auto', 77])
    const r = await propose('unseen', 3, 'Written after the update.')
    assert.equal(r.body.status, 'applied', r.text)
    const { change } = (await w.callWeb(ana, 'GET', `/v1/wiki/changes/${r.body.undo}`)).body as {
      change: { state: string }
    }
    assert.equal(change.state, 'accepted')
  })

  it('a curator decides what waited as before', async () => {
    const { fingerprint } = (await w.callWeb(ana, 'GET', '/v1/proposals/prp_0a0b0c0d0e0f/review')).body
    const r = await w.callWeb(ana, 'POST', '/v1/proposals/prp_0a0b0c0d0e0f/approve', { fingerprint })
    assert.equal(r.status, 200, r.text)
    assert.equal((await w.callWeb(ana, 'GET', '/v1/brains/old/pages/asked')).status, 200)
  })

  it('the notice of v0.8.0 no longer sends to a setting that is gone', async () => {
    const n = await w.db.one("SELECT text FROM notices WHERE kind = 'wiki_mode' ORDER BY id LIMIT 1")
    assert.match(String(n?.text), /at once, with undo\. To make a page wait for a curator, protect it\.$/)
  })
})

describe('the update to v0.16 of a large installation', { skip: skipPg }, () => {
  it('20 000 pages of 3 000 characters and 5 000 changes, in seconds, and no page is written again', async (c) => {
    const t = await freshDatabase()
    try {
      await migrateTo014(t.db)
      await t.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, revision, reviewed_revision, created_at, updated_at)
         SELECT 'pg_' || i, 'brn_old000000', 'a' || i % 40 || '/p-' || i, 'topic', 'Page ' || i, '',
                -- As long as a page is: with a line for each, writing them again took no time to speak of.
                (SELECT string_agg('word' || (i * 7919 + k * 104729) % 20011, ' ') FROM generate_series(1, 330) k),
                2, 0, $1, $1 FROM generate_series(1, 20000) i`,
        [AT],
      )
      await t.db.query(
        `INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary, pages, credential_id)
         SELECT 'wlg_' || i, 'brn_old000000', $1, 'acc_hermes000', 'write', 'W', '{a}', 'crd' FROM generate_series(1, 5000) i`,
        [AT],
      )
      await t.db.query(
        `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at)
         SELECT 'chg_' || i, 'brn_old000000', 'wlg_' || i, 'acc_hermes000', 'crd', $1 FROM generate_series(1, 5000) i`,
        [AT],
      )
      const found = async () =>
        (
          await t.db.one<{ n: number }>(
            "SELECT count(*)::int AS n FROM pages WHERE search @@ brain_query(ARRAY['word500'], '{}', '{}')",
          )
        )?.n
      const had = await found()
      assert.ok(had && had > 100)
      await pendingWords(t.db)
      const rows = await versions(t.db)
      const start = performance.now()
      await migrate(t.db)
      const took = Math.round(performance.now() - start)
      c.diagnostic(`migrated 20 000 pages of 3 000 characters and 5 000 changes in ${took} ms`)
      // Seconds on a machine with nothing else to do; other programs may make it wait.
      assert.ok(took < 5_000, `${took} ms`)
      const left = await t.db.one(
        "SELECT count(*)::int AS changes FROM wiki_changes WHERE state <> 'accepted'",
      )
      assert.deepEqual({ ...left }, { changes: 0 })
      assert.equal(await versions(t.db), rows)
      assert.equal(await pendingWords(t.db), 0)
      assert.equal(await found(), had)
    } finally {
      await t.drop()
    }
  })
})
