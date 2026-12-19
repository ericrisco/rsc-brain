// Keeping a copy of a wiki up to date: the index says in one short answer whether anything changed and what; the
// pages are read many at a time. For a client that keeps the pages as files. Same permissions as every reading.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Item = { id: string; address: string; revision: number; status: string; updatedAt: string }
type Index = { stamp: string; count: number; unchanged?: true; items?: Item[]; next?: string | null }
type Read = {
  pages: Array<{ id: string; address: string; body: string; revision: number }>
  missing: string[]
  rest: string[]
}

describe('a copy of a wiki kept up to date', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let rita: { id: string; key: string }
  let stranger: { id: string; key: string }
  let web: string

  const change = async (op: Record<string, unknown>) => {
    const r = await w.callWeb(web, 'POST', '/v1/brains/wk/wiki/changes', { reason: 'Seeding.', ...op })
    assert.equal(r.status, 201, r.text)
  }
  const create = (address: string, body = `Text of ${address}.`) =>
    change({
      op: 'create',
      address,
      type: 'topic',
      title: `Page ${address}`,
      summary: '',
      body,
      tags: [],
      sources: [],
    })
  const index = async (query = '', key = eric.key) => {
    const r = await w.call(key, 'GET', `/v1/brains/wk/wiki/index${query}`)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Index
  }
  const read = async (addresses: string[], key = eric.key) => {
    const r = await w.call(key, 'POST', '/v1/brains/wk/wiki/read', { addresses })
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Read
  }

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    rita = await w.person('Rita')
    stranger = await w.person('Stranger')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'wk', purpose: 'Pages.' })
    await w.member('wk', rita.id, 'reader')
    web = await w.web(eric.id)
    for (const a of ['a', 'b/one', 'b/two']) await create(a)
  })
  after(() => w?.close())

  it('lists every page with its revision, and says when nothing changed', async () => {
    const all = await index()
    assert.deepEqual(
      all.items?.map((i) => [i.address, i.revision, i.status]),
      [
        ['a', 1, 'current'],
        ['b/one', 1, 'current'],
        ['b/two', 1, 'current'],
      ],
    )
    assert.equal(all.next, null)
    assert.deepEqual(await index(`?stamp=${all.stamp}`), { stamp: all.stamp, count: 3, unchanged: true })
  })

  it('the stamp changes with an edit, a move, a retirement and a new page, even within one clock tick', async () => {
    const seen = new Set([(await index()).stamp])
    const moved = async () => {
      const { stamp } = await index()
      assert.ok(!seen.has(stamp))
      seen.add(stamp)
    }
    await change({ op: 'edit', address: 'a', baseRevision: 1, body: 'Other.' })
    await moved()
    await change({ op: 'move', address: 'b/one', to: 'b/uno' })
    await moved()
    await change({ op: 'status', address: 'b/two', status: 'retired' })
    await moved()
    await create('c')
    await moved()
    assert.equal((await index()).items?.find((i) => i.address === 'b/two')?.status, 'retired')
  })

  it('goes by parts, and a part read after a change says the index moved', async () => {
    const first = await index('?limit=2')
    assert.equal(first.items?.length, 2)
    const second = await index(`?limit=2&cursor=${encodeURIComponent(first.next ?? '')}&stamp=${first.stamp}`)
    assert.equal(second.items?.length, 2)
    assert.equal(second.next, null)
    await create('d')
    const r = await w.call(
      eric.key,
      'GET',
      `/v1/brains/wk/wiki/index?limit=2&cursor=${encodeURIComponent(first.next ?? '')}&stamp=${first.stamp}`,
    )
    assert.equal(r.status, 409)
    assert.equal(r.body.error?.code, 'index_changed')
  })

  it('reads many pages at once, by any address they had, and names what it did not find', async () => {
    const r = await read(['a', 'b/one', 'nope'])
    assert.deepEqual(
      r.pages.map((p) => [p.address, p.body]),
      [
        ['a', 'Other.'],
        ['b/uno', 'Text of b/one.'],
      ],
    )
    assert.deepEqual([r.missing, r.rest], [['nope'], []])
  })

  it('never cuts a page: what does not fit is left for the next request', async () => {
    const big = 'x"\\\n'.repeat(24_000)
    for (const a of ['big/a', 'big/b', 'big/c']) await create(a, big)
    const got: string[] = []
    let ask = ['big/a', 'big/b', 'big/c']
    for (let i = 0; ask.length && i < 5; i += 1) {
      const r = await read(ask)
      assert.ok(r.pages.length > 0)
      for (const p of r.pages) {
        assert.equal(p.body, big)
        got.push(p.address)
      }
      ask = r.rest
    }
    assert.deepEqual(got, ['big/a', 'big/b', 'big/c'])
  })

  it('a reader reads; anyone else is told the brain does not exist', async () => {
    assert.ok((await index('', rita.key)).count > 0)
    assert.equal((await read(['a'], rita.key)).pages.length, 1)
    assert.equal((await w.call(stranger.key, 'GET', '/v1/brains/wk/wiki/index')).status, 404)
    assert.equal(
      (await w.call(stranger.key, 'POST', '/v1/brains/wk/wiki/read', { addresses: ['a'] })).status,
      404,
    )
  })

  it('leaves one line in the trail for the pages read together', async () => {
    const before = Number((await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM trail'))?.n)
    await read(['a', 'b/uno'])
    const rows = await w.db.query('SELECT kind, result_ids FROM trail ORDER BY id DESC LIMIT 1')
    assert.equal(
      Number((await w.db.one<{ n: number }>('SELECT count(*)::int AS n FROM trail'))?.n),
      before + 1,
    )
    assert.equal(rows[0]?.kind, 'read')
    assert.equal((rows[0]?.result_ids as string[] | undefined)?.length, 2)
  })

  it('refuses a list that is empty, too long or not of addresses', async () => {
    for (const addresses of [[], Array(201).fill('a'), ['../x'], 'a'])
      assert.equal((await w.call(eric.key, 'POST', '/v1/brains/wk/wiki/read', { addresses })).status, 400)
  })
})

describe('a purge reaches the copies', { skip: skipPg }, () => {
  let w: World
  after(async () => w?.close())
  it('purging the current revision changes the stamp and the item', async () => {
    w = await world()
    const owner = await w.person('Eric')
    const admin = await w.person('Admin', { isAdmin: true })
    await w.call(owner.key, 'POST', '/v1/brains', { slug: 'pg', purpose: 'P.' })
    const web = await w.web(owner.id)
    const adminWeb = await w.web(admin.id)
    const secret = 'Paco Perez, DNI 12345678Z'
    let r = await w.callWeb(web, 'POST', '/v1/brains/pg/wiki/changes', {
      reason: 'x',
      op: 'create',
      address: 'contacts',
      type: 'topic',
      title: 'Contacts',
      summary: 'S',
      body: 'Ask the team.',
    })
    assert.equal(r.status, 201, r.text)
    r = await w.callWeb(web, 'PATCH', '/v1/brains/pg/pages/contacts', {
      baseRevision: 1,
      body: `Call ${secret}`,
    })
    assert.ok(r.status < 300, r.text)
    const before = (await w.call(owner.key, 'GET', '/v1/brains/pg/wiki/index')).body as Index
    w.now = new Date(w.now.getTime() + 60_000) // the purge comes later
    r = await w.callWeb(adminWeb, 'POST', '/v1/brains/pg/wiki/purge', {
      address: 'contacts',
      revision: 2,
      text: [secret],
      reason: 'Personal data.',
    })
    assert.equal(r.status, 200, r.text)
    const now = (await w.call(owner.key, 'GET', `/v1/brains/pg/wiki/index?stamp=${before.stamp}`))
      .body as Index
    assert.notEqual(now.stamp, before.stamp)
    assert.ok(!now.unchanged)
    const was = before.items?.find((i) => i.address === 'contacts')
    const is = now.items?.find((i) => i.address === 'contacts')
    assert.ok(was && is && is.updatedAt !== was.updatedAt, 'a client sees the page changed')
  })
})
