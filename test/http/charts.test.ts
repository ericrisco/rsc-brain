// What the overview of a brain draws (spec overview-charts): counted as the database has it, in the days of the person's
// time zone; and never what others did, to someone who is not a curator (pack rule 7).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Charts } from '../../src/domain/charts.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('the charts of the overview', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let brain: string
  const get = async (key: string, q = '') => {
    const r = await w.call(key, 'GET', `/v1/brains/charts/charts${q}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Charts
  }
  const uses = (c: Charts) => c.points.reduce((n, p) => n + p.reads + p.searches + p.contexts, 0)
  const track = async (who: string, at: string, kind: string, ids: string[] = []) =>
    w.db.query(
      `INSERT INTO trail (brain_id, at, account_id, credential_id, kind, result_ids)
       SELECT $1, $2, $3, id, $4, $5 FROM credentials WHERE account_id = $3 LIMIT 1`,
      [brain, at, who, kind, ids],
    )
  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'charts' })
    await w.member('charts', ana.id, 'contributor')
    brain = String((await w.db.one("SELECT id FROM brains WHERE slug = 'charts'"))?.id)
    await w.db.query("UPDATE brains SET created_at = '2026-10-01T00:00:00Z' WHERE id = $1", [brain])
    await w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, status, created_at, updated_at) VALUES
         ('p1', $1, 'law', 'source', 'The law', 'current', '2026-10-02T10:00:00Z', now()),
         ('p2', $1, 'law/one', 'topic', 'One', 'stale', '2026-10-28T10:00:00Z', now()),
         ('p3', $1, 'law/two', 'topic', 'Two', 'superseded', '2026-10-28T22:30:00Z', now()),
         ('p4', $1, 'other/gone', 'topic', 'Gone', 'retired', '2026-10-28T10:00:00Z', now()),
         ('p5', $1, 'other/here', 'topic', 'Here', 'current', '2026-10-29T08:00:00Z', now())`,
      [brain],
    )
    await w.db.query(
      "INSERT INTO page_links (brain_id, from_page, to_page, kind) VALUES ($1, 'p2', 'p1', 'part-of'), ($1, 'p3', 'p1', 'part-of'), ($1, 'p2', 'p4', 'related')",
      [brain],
    )
    // Now is 2026-10-29T10:00Z. 23:30 UTC of the 28th is already the 29th in Madrid.
    await track(eric.id, '2026-10-29T09:30:00Z', 'read', ['p1'])
    await track(eric.id, '2026-10-28T23:30:00Z', 'read', ['p1'])
    await track(eric.id, '2026-10-28T12:00:00Z', 'search', ['p2'])
    await track(ana.id, '2026-10-28T12:00:00Z', 'read', ['p2'])
    await track(ana.id, '2026-10-27T12:00:00Z', 'context')
    // Before the last 7 days, in the 7 before them; and one later in that stretch than now is in this one.
    await track(eric.id, '2026-10-20T12:00:00Z', 'read', ['p1'])
    await track(eric.id, '2026-10-22T18:00:00Z', 'read', ['p1'])
    await w.db.query(
      "INSERT INTO wiki_log (id, brain_id, at, actor_id, kind, summary) VALUES ('l1', $1, '2026-10-28T12:00:00Z', $2, 'direct', 'x')",
      [brain, eric.id],
    )
  })
  after(async () => w?.close())

  it('counts the last 7 days by day, with the days of the time zone asked for', async () => {
    const c = await get(eric.key)
    assert.deepEqual([c.days, c.step, c.own], [7, 'day', false])
    assert.deepEqual(
      c.points.map((p) => p.at),
      ['2026-10-23', '2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29'],
    )
    const at = (x: Charts, day: string) => x.points.find((p) => p.at === day)
    assert.deepEqual(at(c, '2026-10-28'), {
      at: '2026-10-28',
      reads: 2,
      searches: 1,
      contexts: 0,
      changes: 1,
      pages: 3,
      entries: 0,
    })
    assert.equal(at(c, '2026-10-23')?.pages, 1, 'what there was before the first day counts')
    assert.equal(at(c, '2026-10-29')?.pages, 4, 'a retired page does not')
    const madrid = await get(eric.key, '?tz=Europe/Madrid')
    assert.equal(at(madrid, '2026-10-28')?.reads, 1)
    assert.equal(at(madrid, '2026-10-29')?.reads, 2)
    assert.equal(uses(madrid), uses(c))
  })

  it('compares with the same stretch before it, only when the brain existed and it is kept', async () => {
    assert.deepEqual((await get(eric.key)).before, { uses: 1, changes: 0 })
    assert.equal((await get(eric.key, '?days=30')).before, null)
    assert.equal((await get(eric.key, '?days=90')).before, null)
  })

  it('has each hour once on the days the clocks change', async () => {
    const was = w.now
    try {
      for (const [now, hours] of [
        ['2026-03-29T10:30:00Z', 24],
        ['2026-10-25T10:30:00Z', 24],
      ] as const) {
        w.now = new Date(now)
        const c = await get(eric.key, '?days=1&tz=Europe/Madrid')
        assert.equal(new Set(c.points.map((p) => p.at)).size, hours, now)
        assert.equal(Date.parse(c.points[23]?.at ?? '') - Date.parse(c.points[0]?.at ?? ''), 23 * 3_600_000)
      }
    } finally {
      w.now = was
    }
  })

  it('cleans the name of a key, and tells two people with one name apart', async () => {
    const twin = await w.person('Eric')
    await w.member('charts', twin.id, 'reader')
    await w.db.query('UPDATE credentials SET agent = $2 WHERE account_id = $1', [
      twin.id,
      `bot ghp_${'a1B2'.repeat(9)}`,
    ])
    await track(twin.id, '2026-10-29T09:00:00Z', 'search')
    const c = await get(eric.key, '?days=1')
    const named = c.keys.find((k) => k.name.startsWith('bot'))
    assert.ok(named && !named.name.includes('ghp_'), named?.name)
    assert.equal(c.keys.filter((k) => k.who === 'Eric').length, 2)
    await w.db.query('DELETE FROM trail WHERE account_id = $1', [twin.id])
  })

  it('goes by hours for one day', async () => {
    const c = await get(eric.key, '?days=1')
    assert.equal(c.points.length, 24)
    assert.equal(c.points[0]?.at, '2026-10-28T11:00:00Z')
    assert.equal(c.points[23]?.at, '2026-10-29T10:00:00Z')
    assert.equal(uses(c), 4)
  })

  it('says what the wiki is made of, its areas, its links and what is read most', async () => {
    const c = await get(eric.key)
    assert.deepEqual(c.types, [
      { type: 'topic', current: 1, stale: 1, superseded: 1 },
      { type: 'source', current: 1, stale: 0, superseded: 0 },
    ])
    assert.deepEqual(c.areas, [
      { area: 'law', title: 'The law', count: 3, current: 1 },
      { area: 'other', title: null, count: 1, current: 1 },
    ])
    assert.deepEqual(
      [c.links, c.areasLeft],
      [2, { areas: 0, pages: 0 }],
      'only links between pages that are there',
    )
    assert.deepEqual(c.added, { pages: 3, entries: 0 })
    assert.deepEqual(c.read, [
      { address: 'law', title: 'The law', type: 'source', reads: 2 },
      { address: 'law/one', title: 'One', type: 'topic', reads: 1 },
    ])
  })

  it('a contributor gets only their own use, in every part that says it', async () => {
    const all = await get(eric.key)
    assert.equal(uses(all), 5)
    assert.deepEqual(all.keys.map((k) => k.who).sort(), ['Ana', 'Eric'])
    const c = await get(ana.key)
    assert.equal(c.own, true)
    assert.equal(uses(c), 2)
    assert.deepEqual(
      c.keys.map((k) => k.who),
      ['Ana'],
    )
    assert.deepEqual(
      c.read.map((p) => p.address),
      ['law/one'],
    )
    assert.deepEqual(c.before, { uses: 0, changes: 0 })
    assert.ok(!JSON.stringify(c).includes('Eric'))
  })

  it('refuses a length or a time zone it does not know, and a brain one is not in', async () => {
    assert.equal((await w.call(eric.key, 'GET', '/v1/brains/charts/charts?days=8')).status, 400)
    assert.equal((await w.call(eric.key, 'GET', '/v1/brains/charts/charts?days=x')).status, 400)
    assert.equal((await w.call(eric.key, 'GET', '/v1/brains/charts/charts?tz=Moon/Sea')).status, 400)
    assert.equal((await w.call(eric.key, 'GET', '/v1/brains/charts/charts?tz=-08:00')).status, 400)
    const other = await w.person('Other')
    assert.equal((await w.call(other.key, 'GET', '/v1/brains/charts/charts')).status, 404)
  })
})
