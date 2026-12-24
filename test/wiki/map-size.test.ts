import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { MapGroup } from '../../src/domain/wiki/pages.ts'
import { MAX_REPLY_CHARS } from '../../src/http/bounds.ts'
import { toolResult } from '../../src/mcp/server.ts'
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
      assert.equal(law?.unreviewed, 0, 'kept for older clients: nothing waits for a look any more')
      const at = areas.map((a) => String(a.updatedAt))
      assert.deepEqual(at, [...at].sort().reverse(), 'the last to change first')
      // Whoever does not ask by areas (an agent, an older web) gets every page, as always.
      assert.ok((await get('?status=all')).body.mapChunk)
    } finally {
      await w.db.query("DELETE FROM pages WHERE id LIKE 'big%'")
    }
  })

  const client = (urls: string[]) =>
    createClient({
      here: () => '/b/sample/wiki',
      onSignedOut: () => assert.fail('unexpected sign out'),
      transport: async (url, init) => {
        urls.push(url)
        const r = await w.callWeb(
          session,
          init.method,
          url,
          init.body ? JSON.parse(String(init.body)) : undefined,
        )
        assert.ok(r.text.length <= MAX_REPLY_CHARS, `${r.text.length} characters`)
        return { status: r.status, text: async () => r.text }
      },
    })

  it('a wiki with thousands of areas comes whole to the web, in parts', async () => {
    await w.db.query(`INSERT INTO pages
      (id,brain_id,address,type,title,summary,tags,status,created_at,updated_at)
      SELECT 'big'||i,b.id,'law'||i||'/text','source',repeat('Law ',20)||i,'','{}','current',now(),now()
      FROM brains b CROSS JOIN generate_series(1,2400) i WHERE b.slug='sample'`)
    try {
      const urls: string[] = []
      const map = await client(urls).call<{ count: number; areas: { area: string; count: number }[] }>(
        'wikiMap',
        {
          path: { slug: 'sample' },
          query: { status: 'all', areas: '1' },
        },
      )
      assert.ok(urls.length > 1, 'it does not fit in one answer')
      assert.equal(new Set(map.areas.map((a) => a.area)).size, 19 + 2400)
      assert.equal(map.count, 588 + 2400)
    } finally {
      await w.db.query("DELETE FROM pages WHERE id LIKE 'big%'")
    }
  })

  // A law, and as many articles that are part of it.
  const law = async (n: number, title = "repeat('Article ',12)||i") => {
    await w.db.query(`INSERT INTO pages
      (id,brain_id,address,type,title,summary,tags,status,created_at,updated_at)
      SELECT 'big'||i,b.id,CASE WHEN i=0 THEN 'law' ELSE 'law/article-'||i END,'topic',${title},'','{}','current',now(),now()
      FROM brains b CROSS JOIN generate_series(0,${n}) i WHERE b.slug='sample'`)
    await w.db.query(`INSERT INTO page_addresses (brain_id,address,page_id,created_at)
      SELECT brain_id,address,id,now() FROM pages WHERE id='big0'`)
    await w.db.query(`INSERT INTO page_links (brain_id,from_page,to_page,to_address,kind)
      SELECT p.brain_id,p.id,'big0',NULL,CASE WHEN p.id='big${n}' THEN 'supersedes' ELSE 'part-of' END
      FROM pages p WHERE p.id LIKE 'big%' AND p.id <> 'big0'`)
  }
  const noLaw = async () => {
    await w.db.query("DELETE FROM page_links WHERE to_page='big0'")
    await w.db.query("DELETE FROM pages WHERE id LIKE 'big%'")
  }
  const reads = async () =>
    (
      await w.db.one<{ n: number }>(
        "SELECT count(*)::int AS n FROM trail WHERE kind='read' AND 'big0' = ANY(result_ids)",
      )
    )?.n
  type Read = {
    page: { address: string; title: string; protected?: boolean; revision: number }
    links: Links
  }
  type Links = { in: { kind: string }[]; inLeft?: number }

  it('a page thousands link to comes whole to the web, in parts, and counts as one read', async () => {
    await law(2400)
    try {
      const urls: string[] = []
      const page = await client(urls).call<Read & { history: unknown[] }>('page', {
        path: { slug: 'sample', address: 'law' },
        query: { include: 'history' },
      })
      assert.ok(urls.length > 1, 'it does not fit in one answer')
      assert.equal(page.page.address, 'law')
      assert.equal(page.links.in.length, 2400)
      assert.equal(page.links.inLeft, undefined)
      assert.ok(Array.isArray(page.history))
      assert.equal(await reads(), 1)
      const refused = await w.callWeb(session, 'GET', '/v1/brains/sample/pages/law?include=history&max=5')
      assert.equal(refused.status, 400)
      assert.equal(await reads(), 1, 'a refused request is no read')
    } finally {
      await noLaw()
    }
  })

  it('that page is protected and edited, and read by an agent, with an answer that arrives whole', async () => {
    await law(2400)
    try {
      const path = { slug: 'sample', address: 'law' }
      const c = client([])
      const on = await c.call<Read>('protectPage', { path, body: { protected: true } })
      assert.equal(on.page.protected, true)
      assert.equal(on.links.in.length + (on.links.inLeft ?? 0), 2400)
      assert.ok(
        on.links.in.some((l) => l.kind === 'supersedes'),
        'the page that replaces it is never left out',
      )
      const change = { title: 'The law', baseRevision: 1 }
      const saved = await c.call<{ page: Read }>('editPage', { path, body: change })
      assert.deepEqual([saved.page.page.title, saved.page.page.revision], ['The law', 2])
      await assert.rejects(
        c.call('editPage', { path, body: change }),
        (e: { code: string; current: Read }) => {
          assert.equal(e.code, 'page_changed')
          assert.equal(e.current.page.revision, 2)
          return true
        },
      )
      const plain = await w.callWeb(session, 'GET', '/v1/brains/sample/pages/law')
      assert.equal(plain.body.cut, undefined)
      assert.equal((plain.body as unknown as Read).page.title, 'The law')
      const agent = toolResult(await c.call('page', { path, query: { include: 'history' } }))
      const said = JSON.parse((agent.content as { text: string }[])[0]?.text ?? '') as Read
      assert.equal(said.links.in.length, 100)
    } finally {
      await noLaw()
    }
  })

  it('a page whose long titles were enough to shorten still comes in one answer', async () => {
    await law(700, "repeat('A long title ',19)||i")
    try {
      const r = await w.callWeb(session, 'GET', '/v1/brains/sample/pages/law?include=history')
      assert.equal(r.body.pageChunk, undefined)
      assert.equal((r.body as unknown as Read).links.in.length, 700)
    } finally {
      await noLaw()
    }
  })

  it('starts again when something changes between two parts, and gives up the third time', async () => {
    let writes = 0
    let every = false
    const urls: string[] = []
    const c = createClient({
      here: () => '/b/sample/wiki',
      onSignedOut: () => assert.fail('unexpected sign out'),
      transport: async (url) => {
        urls.push(url)
        const r = await w.callWeb(session, 'GET', url)
        if (writes === 0 || every) {
          writes += 1
          await w.db.query("UPDATE pages SET title = 'Now ' || $1 WHERE id = '2'", [String(writes)])
        }
        return { status: r.status, text: async () => r.text }
      },
    })
    const ask = () => c.call<{ groups: MapGroup[] }>('wikiMap', { path: { slug: 'sample' }, query: {} })
    const map = await ask()
    assert.ok(map.groups.flatMap((g) => g.pages).some((p) => p.title === 'Now 1'))
    every = true
    await assert.rejects(ask(), { code: 'map_changed' })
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
