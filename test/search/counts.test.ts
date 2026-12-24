// How many rows have a common word is kept for a while; what has few, or none, is always counted. So nothing written since is
// missed, and nobody's forgotten entries are told by the figures of the others.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { keptCounts, rankingOf } from '../../src/domain/rarity.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('the counts of a search', { skip: skipPg, timeout: 120_000 }, () => {
  let w: World
  let key: string
  let id: string
  const was = { ...keptCounts }
  let asked: string[] = []

  const page = (n: string, body: string) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       VALUES ('pg_' || $1, $2, $1, 'topic', $1, '', $3, 'current', $4, $4)`,
      [n, id, body, w.now],
    )
  const find = async (q: string) => {
    const r = await w.call(key, 'GET', `/v1/search?brains=counts&q=${encodeURIComponent(q)}&limit=50`)
    assert.equal(r.status, 200, r.text)
    return (r.body.items as { id: string }[]).map((x) => x.id)
  }
  const counting = (words: string[], forgottenOf: string[] = []) =>
    rankingOf(w.db, ['entries', 'pages'], [id], words, words.join(' '), [], undefined, undefined, forgottenOf)

  before(async () => {
    keptCounts.from = 10
    w = await world({})
    key = (await w.person('Ada', { isAdmin: true })).key
    const r = await w.call(key, 'POST', '/v1/brains', { slug: 'counts', purpose: 'P.' })
    assert.equal(r.status, 201, r.text)
    id = String((await w.db.one("SELECT id FROM brains WHERE slug = 'counts'"))?.id)
    for (let i = 0; i < 20; i++) await page(`p${i}`, `The workshop, number ${i}.`)
    const query = w.db.query
    w.db.query = ((sql: string, params?: unknown[]) => {
      if (/count\(\*\)::int AS n/.test(sql)) asked.push(sql)
      return query.call(w.db, sql, params)
    }) as typeof query
  })
  after(async () => {
    Object.assign(keptCounts, was)
    await w.close()
  })

  it('a word that many have is counted once, and again when its time is over', async () => {
    const first = (await counting(['workshop'])).get('pages')
    assert.deepEqual(first?.rows.get('workshop'), { any: 20, top: 0 })
    asked = []
    const again = (await counting(['workshop'])).get('pages')
    assert.deepEqual(
      [again?.rows.get('workshop'), again?.size, again?.words],
      [first?.rows.get('workshop'), 20, first?.words],
    )
    // Of the pages only what few have is counted: none has it in the title.
    assert.equal(asked.join().match(/FROM pages/g)?.length, 1)
    keptCounts.forMs = -1
    await page('late', 'The workshop.')
    await counting(['bench'])
    // What was kept stays so until its own time; what is counted from now on is not kept.
    assert.equal((await counting(['workshop'])).get('pages')?.rows.get('workshop')?.any, 20)
    keptCounts.forMs = was.forMs
  })

  it('what is new is found at once, by a rare word and by a common one', async () => {
    assert.equal((await find('workshop')).length, 21)
    await page('zinc', 'The workshop has zinc.')
    assert.deepEqual(await find('zinc'), ['pg_zinc'])
    assert.ok((await find('workshop')).includes('pg_zinc'))
    await w.db.query("UPDATE pages SET status = 'retired' WHERE id = 'pg_zinc'")
    assert.deepEqual(await find('zinc'), [])
  })

  it('when most of what had a word is gone, what is left is still found', async () => {
    await w.db.query("DELETE FROM pages WHERE id LIKE 'pg_p%' AND id <> 'pg_p7'")
    assert.deepEqual((await find('workshop')).sort(), ['pg_late', 'pg_p7'])
  })

  it('the count of who sees the forgotten entries is not that of who does not', async () => {
    const opened = await w.call(key, 'POST', '/v1/brains/counts/sessions', { purpose: 'x' })
    assert.ok(opened.status < 300, opened.text)
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, state, lapse_from, created_at, updated_at)
       SELECT 'ent_f' || n, brain_id, id, 'fact', 'Lathe', 'The lathe ' || n, account_id, n::text, 'forgotten', $2, $2, $2
         FROM sessions, generate_series(1, 15) n WHERE brain_id = $1`,
      [id, w.now],
    )
    const n = async (of: string[]) => (await counting(['lathe'], of)).get('entries')?.rows.get('lathe')?.any
    assert.deepEqual([await n([id]), await n([]), await n([id])], [15, 0, 15])
  })
})
