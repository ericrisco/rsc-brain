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
    // Of the pages, how many there are and what few have: none has it in the title.
    assert.equal(asked.join().match(/FROM pages/g)?.length, 2)
    // A text says it no more: until its time is over, the count is the one kept.
    await w.db.query("UPDATE pages SET body = 'Nothing.' WHERE id = 'pg_p19'")
    const any = async () => (await counting(['workshop'])).get('pages')?.rows.get('workshop')?.any
    assert.equal(await any(), 20)
    const now = performance.now
    performance.now = () => now.call(performance) + keptCounts.forMs + 1
    try {
      assert.equal(await any(), 19)
    } finally {
      performance.now = now
    }
    await w.db.query("UPDATE pages SET body = 'The workshop, number 19.' WHERE id = 'pg_p19'")
  })

  it('what is kept goes with how many rows there are now: a common word always weighs something', async () => {
    const weights = async () =>
      (await counting(['workshop', 'number'])).get('pages')?.words.map((x) => x.weight) as number[]
    const fresh = async () => {
      const { drift } = keptCounts
      keptCounts.drift = -1
      const x = await weights()
      keptCounts.drift = drift
      return x
    }
    // One more, in a brain where every page has the word: more than what is kept lets pass, so it is counted again.
    await fresh()
    await page('late', 'The workshop, number 20.')
    assert.deepEqual(await weights(), await fresh())
    // Within it, what was kept is taken in the measure of what there is now.
    keptCounts.drift = 0.5
    for (const n of ['more1', 'more2']) await page(n, 'The workshop, number many.')
    const kept = await weights()
    assert.ok(kept.length === 2 && kept.every((x) => x > 0), String(kept))
    assert.deepEqual(kept, await fresh())
    // And when there are fewer.
    await w.db.query("DELETE FROM pages WHERE id LIKE 'pg_more%'")
    const fewer = await weights()
    assert.ok(fewer.length === 2 && fewer.every((x) => x > 0), String(fewer))
    assert.deepEqual(fewer, await fresh())
    keptCounts.drift = was.drift
    const r = await w.call(key, 'GET', '/v1/search?brains=counts&q=workshop&limit=50')
    const scores = (r.body.items as { score: number }[]).map((x) => x.score)
    assert.ok(scores.length === 21 && scores.every((x) => x > 0 && x <= 1.5), String(scores))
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

  it('what is kept of one brain is not told of another, nor of both', async () => {
    const r = await w.call(key, 'POST', '/v1/brains', { slug: 'counts2', purpose: 'P.' })
    assert.equal(r.status, 201, r.text)
    const other = String((await w.db.one("SELECT id FROM brains WHERE slug = 'counts2'"))?.id)
    for (const [brain, many] of [
      [id, 20],
      [other, 30],
    ] as const)
      await w.db.query(
        `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
         SELECT 'pg_v' || $3 || '_' || n, $1, 'v' || n, 'topic', 'V', '', 'A vice.', 'current', $4, $4
           FROM generate_series(1, $2::int) n`,
        [brain, many, many, w.now],
      )
    const n = async (of: string[]) =>
      (await rankingOf(w.db, ['pages'], of, ['vice'], 'vice')).get('pages')?.rows.get('vice')?.any
    assert.deepEqual([await n([id]), await n([other]), await n([id, other]), await n([id])], [20, 30, 50, 20])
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
