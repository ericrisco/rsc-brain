// Deleting a brain (seen on a server with 21 881 pages: more than five minutes). PostgreSQL looks, for every row that goes,
// for what points to it in each table that may; without an index that takes a whole table each time, so a brain of twice
// the pages took four times as long.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { deleteBrain } from '../../src/domain/brains.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfSession } from '../helpers/principal.ts'
import { type World, world } from '../helpers/world.ts'

describe('deleting a brain', { skip: skipPg }, () => {
  let w: World
  let boss: { id: string; key: string }
  before(async () => {
    w = await world()
    boss = await w.person('Bruna', { isAdmin: true })
  })
  after(async () => w?.close())

  it('whatever points to a row that goes with its brain is found by an index', async () => {
    const without = await w.db.query<{ fk: string }>(
      `WITH RECURSIVE goes(t) AS (
         SELECT 'brains'::regclass::oid
         UNION SELECT c.conrelid FROM goes JOIN pg_constraint c ON c.confrelid = goes.t AND c.contype = 'f' AND c.confdeltype = 'c')
       SELECT c.conrelid::regclass || ' ' || a.attname AS fk
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
        WHERE c.contype = 'f' AND c.confrelid IN (SELECT t FROM goes) AND c.confrelid <> 'brains'::regclass
          AND NOT EXISTS (
            SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid AND i.indisvalid AND i.indkey[0] = a.attnum
               AND (i.indpred IS NULL OR pg_get_expr(i.indpred, i.indrelid) = '(' || a.attname || ' IS NOT NULL)'))
        ORDER BY 1`,
    )
    assert.deepEqual(
      without.map((r) => r.fk),
      [],
    )
  })

  it('takes as long as what it has, not its square', async () => {
    const many = 2000
    for (const slug of ['gone', 'stays'])
      assert.equal((await w.call(boss.key, 'POST', '/v1/brains', { slug, purpose: 'P.' })).status, 201)
    for (const slug of ['gone', 'stays']) {
      const id = String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
      const add = (sql: string) => w.db.query(sql, [id, many])
      await add(`INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, revision, created_at, updated_at)
        SELECT $1 || i, $1, 'p/n' || i, 'topic', 'T', '', 'B.', 'current', 1, now(), now() FROM generate_series(1, $2::int) i`)
      await add(`INSERT INTO page_links (brain_id, from_page, kind, to_address)
        SELECT $1, $1 || i, 'mentions', 'p/n1' FROM generate_series(2, $2::int) i`)
      await add(
        `INSERT INTO page_sources (page_id, url) SELECT $1 || i, 'https://example.com' FROM generate_series(1, $2::int) i`,
      )
    }
    await w.db.query('ANALYZE')
    const ctx = { who: await principalOfSession(w, await w.web(boss.id)), clock: w.clock }
    const back = new Error('put back')
    let read = 0
    await w.db
      .tx(async (db) => {
        const rows = async () =>
          Number(
            (
              await db.one(
                'SELECT sum(seq_tup_read + idx_tup_fetch)::text AS n FROM pg_stat_xact_user_tables',
              )
            )?.n,
          )
        const was = await rows()
        await deleteBrain({ ...ctx, db }, 'gone', 'gone')
        read = (await rows()) - was
        const left = await db.query('SELECT brain_id, count(*)::int AS n FROM pages GROUP BY 1')
        assert.deepEqual(
          left.map((r) => r.n),
          [many],
        )
        throw back
      })
      .catch((err) => assert.equal(err, back))
    // Three rows for each page, and those of the other brain where a table is gone through once.
    assert.ok(read < many * 40, `${many} pages, ${read} rows read`)
  })

  it('a read that waited for the brain to go is told that there is none', async () => {
    assert.equal((await w.call(boss.key, 'POST', '/v1/brains', { slug: 'soon', purpose: 'P.' })).status, 201)
    const made = await w.callWeb(await w.web(boss.id), 'POST', '/v1/brains/soon/wiki/changes', {
      op: 'create',
      address: 'p/a',
      type: 'topic',
      title: 'T',
      summary: '',
      body: 'B.',
    })
    assert.equal(made.status, 201, made.text)
    const reads: Array<ReturnType<World['call']>> = []
    const all: Array<ReturnType<World['call']>> = []
    await w.db.tx(async (db) => {
      await db.query("DELETE FROM brains WHERE slug = 'soon'")
      reads.push(w.call(boss.key, 'GET', '/v1/brains/soon/pages/p/a'))
      all.push(
        w.call(boss.key, 'GET', '/v1/search?q=t'),
        w.call(boss.key, 'GET', '/v1/search?q=t&brains=all'),
      )
      const end = Date.now() + 5000
      const waiting = async () => {
        await db.query('SELECT pg_stat_clear_snapshot()')
        const rows = await db.query(
          "SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        )
        return rows.length === 3
      }
      while (!(await waiting()) && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
      assert.ok(await waiting())
    })
    for (const r of await Promise.all(reads)) {
      assert.equal(r.status, 404, r.text)
      assert.equal(r.body.error?.code, 'brain_not_found')
    }
    // Who named no brain, or all, searches those that are left.
    for (const found of await Promise.all(all)) {
      assert.equal(found.status, 200, found.text)
      const items = found.body.items as { brain: string }[]
      assert.ok(items.length > 0 && items.every((x) => x.brain === 'stays'))
    }
    // Each of the two is written down once in every brain left, though it was searched again.
    const said = await w.db.query(
      "SELECT b.slug, count(*)::int AS n FROM trail t JOIN brains b ON b.id = t.brain_id WHERE t.query = 't' GROUP BY 1",
    )
    assert.ok(said.length > 0 && said.every((x) => x.n === 2), JSON.stringify(said))
  })

  it('only what waited for a brain says that there is none: another row that is not there is a fault, told as it is', async () => {
    const add = (brain: string, page: string) =>
      w.db
        .query(
          "INSERT INTO page_addresses (brain_id, address, page_id, created_at) VALUES ($1, 'p/x', $2, now())",
          [brain, page],
        )
        .then(
          () => assert.fail('it was added'),
          (err: { status?: number; code?: string }) => [err.status, err.code],
        )
    const stays = String((await w.db.one("SELECT id FROM brains WHERE slug = 'stays'"))?.id)
    const page = String((await w.db.one('SELECT id FROM pages LIMIT 1'))?.id)
    assert.deepEqual(await add(stays, 'pg_none'), [undefined, '23503'])
    assert.deepEqual(await add('br_none', page), [404, 'brain_not_found'])
  })
})
