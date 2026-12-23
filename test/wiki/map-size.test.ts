import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { MapGroup } from '../../src/domain/wiki/pages.ts'
import { MAX_REPLY_CHARS } from '../../src/http/bounds.ts'
import { createClient } from '../../web/src/api/client.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

describe('loading a large wiki map (#55)', { skip: skipPg }, () => {
  let w: World
  let session: string
  const path = '/v1/brains/sample/wiki/map'
  const get = (q: string) => w.callWeb(session, 'GET', path + q)
  before(async () => {
    w = await world()
    const curator = await w.person('Curator')
    assert.equal((await w.call(curator.key, 'POST', '/v1/brains', { slug: 'sample' })).status, 201)
    session = await w.web(curator.id)
    await w.db.query(`INSERT INTO pages
      (id,brain_id,address,type,title,summary,tags,status,created_at,updated_at)
      SELECT i::text,b.id,'area'||(i%19)||'/page-'||i,'topic','Page '||i,repeat('😀"',95),
        ARRAY['sample'],CASE WHEN i=588 THEN 'retired' ELSE 'current' END,now(),now()
      FROM brains b CROSS JOIN generate_series(1,588) i WHERE b.slug='sample'`)
  })
  after(async () => w?.close())

  it('returns all groups and summaries through the web client, preserving the status filter in every part', async () => {
    const urls: string[] = []
    const c = createClient({
      here: () => '/b/sample/wiki',
      onSignedOut: () => assert.fail('unexpected sign out'),
      transport: async (url) => {
        urls.push(url)
        const r = await w.callWeb(session, 'GET', url)
        assert.ok(r.text.length <= MAX_REPLY_CHARS)
        return { status: r.status, text: async () => r.text }
      },
    })
    for (const all of [true, false]) {
      urls.length = 0
      const map = await c.call<{ count: number; groups: MapGroup[] }>('wikiMap', {
        path: { slug: 'sample' },
        query: all ? { status: 'all' } : {},
      })
      assert.ok(urls.length > 1)
      assert.equal(map.groups.length, 19)
      assert.equal(map.count, all ? 588 : 587)
      const pages = map.groups.flatMap((g) => g.pages)
      assert.equal(new Set(pages.map((p) => p.address)).size, map.count)
      assert.equal(pages.length, map.count)
      assert.ok(pages.every((p) => p.summary === '😀"'.repeat(95) && p.tags[0] === 'sample'))
      assert.equal(pages.filter((p) => p.status === 'retired').length, all ? 1 : 0)
    }
  })

  it('B2: asked by areas, a small wiki still comes whole and a big one as its areas, in one short answer', async () => {
    const small = await get('?status=all&areas=1&max=2048')
    assert.ok(small.body.mapChunk, 'under the limit the whole map comes, in parts as ever')
    await w.db.query(`INSERT INTO pages
      (id,brain_id,address,type,title,summary,tags,status,revision,reviewed_revision,created_at,updated_at)
      SELECT 'big'||i,b.id,CASE WHEN i<=40 THEN 'law'||i ELSE 'law'||(i%40+1)||'/art-'||i END,
        CASE WHEN i<=40 THEN 'source' ELSE 'topic' END,'Law or article '||i,'','{}','current',
        2,CASE WHEN i%2=0 THEN 1 ELSE 2 END,now(),now()-(i||' seconds')::interval
      FROM brains b CROSS JOIN generate_series(1,1200) i WHERE b.slug='sample'`)
    try {
      const r = await get('?status=all&areas=1')
      assert.equal(r.status, 200, r.text)
      const areas = r.body.areas as Array<Record<string, unknown>>
      assert.equal(r.body.mapChunk, undefined)
      assert.equal(r.body.count, 1788)
      assert.equal(areas.length, 19 + 40)
      assert.equal(
        areas.reduce((n, a) => n + Number(a.count), 0),
        1788,
      )
      const law = areas.find((a) => a.area === 'law1')
      assert.deepEqual([law?.title, law?.count, law?.types], ['Law or article 1', 30, ['source', 'topic']])
      assert.equal(areas.find((a) => a.area === 'area1')?.title, null)
      assert.ok(Number(law?.unreviewed) > 0 && Number(law?.unreviewed) < 30)
      const at = areas.map((a) => String(a.updatedAt))
      assert.deepEqual(at, [...at].sort().reverse(), 'the last to change first')
      // Whoever does not ask by areas (an agent, an older web) gets every page, as always.
      assert.ok((await get('?status=all')).body.mapChunk)
    } finally {
      await w.db.query("DELETE FROM pages WHERE id LIKE 'big%'")
    }
  })

  it('rejects continuation after a map edit', async () => {
    const first = await get('?status=all')
    const part = first.body.mapChunk as { snapshot: string; next: number }
    assert.ok(part?.next)
    await w.db.query("UPDATE pages SET title='Changed' WHERE id='1'")
    const next = await get(`?status=all&snapshot=${part.snapshot}&offset=${part.next}`)
    assert.equal(next.status, 409)
    assert.equal(next.body.error?.code, 'map_changed')
    assert.equal((await get('?offset=1')).status, 400)
  })
})
