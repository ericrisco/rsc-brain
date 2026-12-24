// The count of a common word that is kept is of these brains, of this table and of who sees what; it is made again when the
// brain is another size, and when its time is over. The brains here have the same size, so that only the question tells
// their counts apart.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { keptCounts, rankingOf, type Table } from '../../src/domain/rarity.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('what is kept of a count', { skip: skipPg, timeout: 120_000 }, () => {
  let w: World
  let key: string
  const was = { ...keptCounts }

  const brain = async (slug: string) => {
    const r = await w.call(key, 'POST', '/v1/brains', { slug, purpose: 'P.' })
    assert.equal(r.status, 201, r.text)
    return String((await w.db.one('SELECT id FROM brains WHERE slug = $1', [slug]))?.id)
  }
  const pages = (id: string, name: string, n: number, body: string) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, status, created_at, updated_at)
       SELECT 'pg_' || $1 || n, $2, $1 || n, 'topic', 't', '', $5, 'current', $3, $3 FROM generate_series(1, $4::int) n`,
      [name, id, w.now, n, body],
    )
  const entries = async (slug: string, name: string, n: number, body: string, state: string) => {
    const opened = await w.call(key, 'POST', `/v1/brains/${slug}/sessions`, { purpose: name })
    assert.ok(opened.status < 300, opened.text)
    await w.db.query(
      `INSERT INTO entries (id, brain_id, session_id, type, title, content, author_id, norm_hash, state, lapse_from, created_at, updated_at)
       SELECT 'ent_' || $3 || n, s.brain_id, s.id, 'fact', 'T', $4, s.account_id, $3 || n, $5, $2, $2, $2
         FROM (SELECT * FROM sessions WHERE brain_id = (SELECT id FROM brains WHERE slug = $1) LIMIT 1) s, generate_series(1, $6::int) n`,
      [slug, w.now, name, body, state, n],
    )
  }
  const ranked = (t: Table, of: string, word: string, forgottenOf: string[] = []) =>
    rankingOf(w.db, [t], [of], [word], word, [], undefined, undefined, forgottenOf)
  const n = async (t: Table, of: string, word: string, forgottenOf: string[] = []) =>
    (await ranked(t, of, word, forgottenOf)).get(t)?.rows.get(word)?.any

  before(async () => {
    keptCounts.from = 10
    w = await world({})
    key = (await w.person('Ada', { isAdmin: true })).key
  })
  after(async () => {
    Object.assign(keptCounts, was)
    await w.close()
  })

  it('is of these brains and of this table', async () => {
    const [one, two] = [await brain('one'), await brain('two')]
    await pages(one, 'a', 20, 'The workshop.')
    await pages(two, 'b', 12, 'The workshop.')
    await pages(two, 'bb', 8, 'Nothing.')
    assert.deepEqual([await n('pages', one, 'workshop'), await n('pages', two, 'workshop')], [20, 12])
    await entries('one', 'ea', 5, 'The workshop.', 'active')
    await entries('one', 'eb', 15, 'Nothing.', 'active')
    assert.equal(await n('entries', one, 'workshop'), 5)
  })

  it('of forgotten entries, is only for who may see them', async () => {
    const id = await brain('three')
    await entries('three', 'ec', 985, 'Nothing.', 'active')
    await entries('three', 'ef', 15, 'The lathe.', 'forgotten')
    assert.deepEqual([await n('entries', id, 'lathe', [id]), await n('entries', id, 'lathe')], [15, 0])
  })

  it('is made again when the brain grows or shrinks, and when its time is over, asked for meanwhile or not', async () => {
    const id = await brain('four')
    await pages(id, 'c', 20, 'The workshop.')
    assert.equal(await n('pages', id, 'workshop'), 20)
    await pages(id, 'more', 20, 'Nothing.')
    assert.equal(await n('pages', id, 'workshop'), 20)
    await w.db.query("DELETE FROM pages WHERE id LIKE 'pg_more%'")
    assert.equal(await n('pages', id, 'workshop'), 20)
    await w.db.query("UPDATE pages SET body = 'Nothing.' WHERE id = 'pg_c1'")
    const now = performance.now
    let later = 0
    performance.now = () => now.call(performance) + later
    try {
      later = 6 * 60_000
      assert.equal(await n('pages', id, 'workshop'), 20)
      later = 11 * 60_000
      assert.equal(await n('pages', id, 'workshop'), 19)
    } finally {
      performance.now = now
    }
  })

  it('a word written while it is counted is never in more pages than there are', async () => {
    const id = await brain('five')
    await pages(id, 'd', 3, 'The chuck.')
    const query = w.db.query
    let asked = 0
    w.db.query = (async (sql: string, params?: unknown[]) => {
      const r = await query.call(w.db, sql, params)
      if (/count\(\*\)::int AS n/.test(sql) && asked++ === 0) await pages(id, 'dd', 3, 'The chuck.')
      return r
    }) as typeof query
    try {
      const words = (await ranked('pages', id, 'chuck')).get('pages')?.words ?? []
      assert.equal(asked, 2)
      assert.ok(words.length === 1 && words.every((x) => x.weight > 0), JSON.stringify(words))
    } finally {
      w.db.query = query
    }
  })
})
