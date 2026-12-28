// What a person's undo looks up of the sources that come back does not grow with all that was undone before: told by the
// rows read, with statistics of when there was little, which is what a server has while a Sleep is undone. With none at all, or
// with new ones, the slow query was sometimes planned as well as the good one.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { marksByHand } from '../../src/domain/undone-sources.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, propose, ok, cole, cora } = kit

describe('what comes back is looked up by what comes back', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  it('whatever was undone in the brain before', async () => {
    const b = await brain()
    await kit.letWrite(b, cole.key)
    await kit.pages(b, 20)
    const e: string[] = []
    for (let i = 0; i < 20; i++) e.push(await kit.entry(b, cora.key, `Note ${i} of ${b.slug}`))
    const { undo } = ok(await propose(b, cole.key, [kit.edit('p/0', 1)])) as Json
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undo}/undo`, {}))
    for (const t of ['undone_sources', 'wiki_changes', 'wiki_change_parts', 'page_sources'])
      await w.db.query(`ALTER TABLE ${t} SET (autovacuum_enabled = false)`)
    await w.db.query('ANALYZE')
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, key_name, ref, created_at)
       SELECT 'chg_' || i, brain_id, log_id, actor_id, credential_id, key_name, ref, created_at FROM wiki_changes, generate_series(1, 1000) i WHERE id = $1`,
      [undo],
    )
    const all =
      '(SELECT id, address, row_number() OVER (ORDER BY address)::int n FROM pages WHERE brain_id = $1) p'
    await w.db.query(
      `INSERT INTO wiki_change_parts (change_id, part, op_index, page_id, created, revision_before, revision_after, address_before, address_after, status_before, addresses_before, addresses_added, sources_added, state)
       SELECT 'chg_' || i, p.n - 1, p.n - 1, p.id, false, 1, 2, p.address, p.address, 'current', jsonb_build_array(p.address), '[]'::jsonb, '[]'::jsonb, 'undone'
         FROM generate_series(1, 1000) i CROSS JOIN ${all}`,
      [b.id],
    )
    await w.db.query(
      `INSERT INTO undone_sources (brain_id, entry_id, change_id, part, page_id, at)
       SELECT $1, ($2::text[])[1 + (p.n + i) % 19], 'chg_' || i, p.n - 1, p.id, now() FROM generate_series(1, 1000) i CROSS JOIN ${all}`,
      [b.id, e],
    )
    // Now each page cites the last one, which nobody undid.
    await w.db.query(
      'INSERT INTO page_sources (page_id, entry_id) SELECT id, $2 FROM pages WHERE brain_id = $1',
      [b.id, e[19]],
    )
    const pages = (await w.db.query('SELECT id FROM pages WHERE brain_id = $1', [b.id])).map((r) => ({
      pageId: String(r.id),
      revision: 1,
    }))
    let n = 0
    const back = new Error('put back')
    await w.db
      .tx(async (db) => {
        const rows = async () =>
          Number(
            (
              await db.one(
                "SELECT sum(seq_tup_read + coalesce(idx_tup_fetch, 0))::int AS n FROM pg_stat_xact_user_tables WHERE relname IN ('undone_sources', 'wiki_change_parts')",
              )
            )?.n,
          )
        const was = await rows()
        await marksByHand(db, pages)
        n = (await rows()) - was
        throw back
      })
      .catch((err) => assert.equal(err, back))
    assert.ok(n < 200, `${n} rows of what was undone before`)
  })
})
