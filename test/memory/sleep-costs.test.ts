// What the memory of another brain costs to whoever saves in this one, is offered the small care, compares its entries or is
// given what to go through in a Sleep: nothing (spec rsc-brain-sleep, S16). The other has thousands of entries, all of them
// in one band, which this brain has too. Told by the rows that are gone through, not by how long it takes, with and without
// what PostgreSQL knows of the tables. The other tables are in test/sleep/costs.test.ts.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { saveEntry } from '../../src/domain/entries.ts'
import { doneSleep } from '../../src/domain/sleep.ts'
import { beginSleep } from '../../src/domain/sleep-pack.ts'
import { compareSome } from '../../src/domain/suspects.ts'
import { careDue } from '../../src/domain/wiki/health.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, entry, cole } = kit
const MANY = 20_000
const FEW = 40

// In a database of its own: what other tests leave changes how PostgreSQL goes about it.
describe('what another brain compared, which most of the bands are of, costs this one nothing', {
  skip: skipPg,
}, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('a save, the save that offers the care, comparing what waits, and the package of a Sleep', async () => {
    const [loud, b] = [await brain(), await brain()]
    for (const t of ['entries', 'entry_bands', 'entry_sketches', 'entry_suspects', 'pages', 'page_addresses'])
      await w.db.query(`ALTER TABLE ${t} SET (autovacuum_enabled = false)`)
    const said = 'The boat leaves the harbour at nine with the morning tide and comes back before the night'
    const fill = async (to: B, many: number) => {
      const first = await entry(to, cole.key, 'Boat', { content: said })
      await compareSome(w.db, w.clock, to.id, { entries: 10, ms: 60_000 })
      await w.db.query(
        `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, credential_id, norm_hash, created_at, updated_at)
         SELECT 'ent_' || $2 || i, brain_id, session_id, type, 'Boat', content || ' ' || i, author_id, credential_id, $2 || i, created_at, updated_at
           FROM entries CROSS JOIN generate_series(1, $3::int) i WHERE id = $1`,
        [first, to.slug, many],
      )
      // All of them share the bands of the first.
      await w.db.query(
        `INSERT INTO entry_bands (brain_id, band, entry_id)
         SELECT x.brain_id, x.band, 'ent_' || $2 || i FROM entry_bands x CROSS JOIN generate_series(1, $3::int) i WHERE x.entry_id = $1`,
        [first, to.slug, many],
      )
      await w.db.query('UPDATE entry_sketches SET compared_at = $2 WHERE brain_id = $1', [to.id, w.clock()])
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, created_at, updated_at)
         SELECT 'pg_' || $2 || i, $1, 'p/' || i, 'topic', 'Subject' || i, 's', 'b', $4, $4 FROM generate_series(1, $3::int) i`,
        [to.id, to.slug, many, w.clock()],
      )
      await w.db.query(
        'INSERT INTO page_addresses (brain_id, address, page_id, created_at) SELECT brain_id, address, id, created_at FROM pages WHERE brain_id = $1',
        [to.id],
      )
    }
    await fill(loud, MANY)
    await fill(b, FEW)
    const shared = await w.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM entry_bands l JOIN (SELECT DISTINCT band FROM entry_bands WHERE brain_id = $1) q USING (band)
        WHERE l.brain_id = $2`,
      [b.id, loud.id],
    )
    assert.ok((shared?.n ?? 0) > MANY, 'the two share their bands')

    const ctx = await kit.ctxOf(cole.key)
    const back = new Error('put back')
    // The rows of each table that `f` goes through, all of it put back.
    const read = async (f: (c: typeof ctx) => Promise<unknown>) => {
      const out: Record<string, number> = {}
      await w.db
        .tx(async (db) => {
          const now = () =>
            db.query<{ t: string; n: number }>(
              'SELECT relname AS t, (seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n FROM pg_stat_xact_user_tables',
            )
          const was = new Map((await now()).map((r) => [r.t, r.n]))
          await f({ ...ctx, db })
          for (const { t, n } of await now()) out[t] = n - (was.get(t) ?? 0)
          throw back
        })
        .catch((err) => assert.equal(err, back))
      return out
    }
    const note = { type: 'learning', title: 'Boat', content: `${said} today` }
    for (const analyzed of [false, true]) {
      if (analyzed) await w.db.query('ANALYZE')
      const rows = {
        save: await read((c) => saveEntry(c, b.slug, note)),
        offer: await read(async (c) => {
          await saveEntry(c, b.slug, note)
          assert.match((await careDue(c, b.slug)) ?? '', /little care/)
        }),
        compare: await read(async (c) => {
          await saveEntry(c, b.slug, note)
          await compareSome(c.db, w.clock, b.id, { entries: 10, ms: 60_000 })
          const pairs = await c.db.one<{ n: number }>(
            'SELECT count(*)::int AS n FROM entry_suspects WHERE brain_id = $1',
            [b.id],
          )
          assert.ok((pairs?.n ?? 0) > 0)
        }),
        sleep: await read(async (c) => {
          await saveEntry(c, b.slug, note)
          const p = await beginSleep(c, b.slug)
          assert.ok(p.suspects.length > 0 && p.wiki.length > 0 && p.entries.length > 0)
          await doneSleep(c, p.sleep.id, { summary: 'Done.' })
        }),
      }
      for (const [k, list] of Object.entries(rows))
        for (const [t, n] of Object.entries(list))
          assert.ok(n < MANY / 4, `${k}, analyzed: ${analyzed}: ${n} rows of ${t}`)
    }
  })
})
