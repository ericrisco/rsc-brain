// Spec rsc-brain-trust-valid-keys, C4 and C9: migration 0049 on what v0.14 left (test/helpers/v014.ts). After it nothing
// waits for a review and no page is marked; who kept or undid each change, when and why stays. A brain that asked first
// applies at once, and what waited there still waits. And a large one: 80 000 pages and 5 000 changes, in seconds.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { tidySearch } from '../../src/db/extensions.ts'
import { migrate } from '../../src/db/migrate.ts'
import { freshDatabase, skipPg, type TestDb } from '../helpers/pg.ts'
import { AT, fill014, historyOf, migrateTo014, OLD_STATES } from '../helpers/v014.ts'
import { type World, world } from '../helpers/world.ts'

describe('the update to v0.16 (migration 0049)', { skip: skipPg }, () => {
  let t: TestDb
  let was: unknown
  const pages = () =>
    t.db.query('SELECT id, revision, reviewed_revision, body, updated_at FROM pages ORDER BY id')

  before(async () => {
    t = await freshDatabase()
    await migrateTo014(t.db)
    await fill014(t.db)
    was = await historyOf(t.db)
  })
  after(async () => t.drop())

  it('no change waits and no page is marked; the rest of the history is as it was', async () => {
    const before = await pages()
    const applied = await migrate(t.db)
    assert.deepEqual(applied, ['0048_pieces', '0049_trust_valid_keys'])
    assert.deepEqual(
      (await t.db.query('SELECT state FROM wiki_changes ORDER BY id')).map((r) => r.state),
      ['accepted', ...OLD_STATES.slice(1)],
    )
    assert.deepEqual(await historyOf(t.db), was)
    assert.deepEqual(
      await pages(),
      before.map((p) => ({ ...p, reviewed_revision: p.revision })),
      'only what was seen of each page changes',
    )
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

  it('from v0.15.1 only 0049 is applied, after 0048; the vectors of the pieces of a long text stay as they are', async () => {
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
      assert.deepEqual(await migrate(from.db), ['0049_trust_valid_keys'])
      assert.equal(had.length, 3)
      assert.deepEqual(await vectors(), had)
      const left = await from.db.one(
        `SELECT (SELECT count(*)::int FROM pages WHERE reviewed_revision <> revision) AS pages,
                (SELECT count(*)::int FROM wiki_changes WHERE state = 'pending_review') AS changes`,
      )
      assert.deepEqual({ ...left }, { pages: 0, changes: 0 })
    } finally {
      await from.drop()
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
    // 0048 was taken when this one was made: the migrator applies whatever is not there yet, in order.
    await t.db.query("DELETE FROM schema_migrations WHERE id = '0047_order_by_value'")
    await t.db.query('DROP INDEX pages_valued, entries_valued; DROP FUNCTION public.brain_usefulness')
    assert.deepEqual(await migrate(t.db), ['0047_order_by_value'])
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
  it('80 000 pages and 5 000 changes, in seconds; what is searched is found before and after the index is tidied', async (c) => {
    const t = await freshDatabase()
    try {
      await migrateTo014(t.db)
      // The words each page has are few here: what a long text takes was measured apart (CHANGELOG, v0.16.0).
      await t.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, revision, reviewed_revision, created_at, updated_at)
         SELECT 'pg_' || i, 'brn_old000000', 'a' || i % 40 || '/p-' || i, 'topic', 'Page ' || i, '',
                'It says word' || i % 977 || ' and word' || i % 1009 || '.', 2, 0, $1, $1 FROM generate_series(1, 80000) i`,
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
      const start = performance.now()
      await migrate(t.db)
      const took = Math.round(performance.now() - start)
      c.diagnostic(`migrated 80 000 pages and 5 000 changes in ${took} ms`)
      // Seconds on a machine with nothing else to do; other programs may make it wait.
      assert.ok(took < 30_000, `${took} ms`)
      const left = await t.db.one(
        `SELECT (SELECT count(*)::int FROM pages WHERE reviewed_revision <> revision) AS pages,
                (SELECT count(*)::int FROM wiki_changes WHERE state <> 'accepted') AS changes`,
      )
      assert.deepEqual({ ...left }, { pages: 0, changes: 0 })
      assert.equal(await found(), had)
      await tidySearch(t.db)
      assert.equal(await found(), had)
    } finally {
      await t.drop()
    }
  })
})
