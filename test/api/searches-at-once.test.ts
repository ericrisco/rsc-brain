// At most four searches of one caller at once (src/http/turns.ts), as a client sees it: by the API, by MCP and in the
// web, the start context and the pack to compile included. A lock on the tables a search reads holds them all while a
// test looks at how many reached the database.
import assert from 'node:assert/strict'
import { after, afterEach, before, beforeEach, describe, it } from 'node:test'
import { openPool, type Pool } from '../../src/db/db.ts'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

// Long enough for a busy machine; one test waits for all of it.
const WAIT_MS = 4000

describe('searches at once', { skip: skipPg }, () => {
  let w: World
  let holder: Pool
  let ana: { id: string; key: string }
  let joan: { id: string; key: string }
  let free: () => Promise<void>

  before(async () => {
    // Five connections: four searches running leave one for everybody else.
    w = await world({ pool: 5, searchWaitMs: WAIT_MS })
    holder = openPool(w.url, { max: 2 })
    ana = await w.person('Ana')
    joan = await w.person('Joan')
    await w.call(ana.key, 'POST', '/v1/brains', { slug: 'acme', name: 'Acme' })
    await w.member('acme', joan.id, 'curator')
  })
  after(async () => {
    await holder.close()
    await w.close()
  })

  // Nobody reads pages nor entries until `free()`.
  const hold = async () => {
    let let_go = () => {}
    const until = new Promise<void>((r) => {
      let_go = r
    })
    let held = () => {}
    const locked = new Promise<void>((r) => {
      held = r
    })
    const tx = holder.tx(async (db) => {
      await db.query('LOCK TABLE pages, entries IN ACCESS EXCLUSIVE MODE')
      held()
      await until
    })
    await Promise.race([locked, tx])
    free = async () => {
      let_go()
      await tx
    }
  }
  beforeEach(hold)
  afterEach(() => free())

  const inTheDatabase = async () =>
    Number(
      (
        await holder.one(
          "SELECT count(*) AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        )
      )?.n,
    )
  // How many are in the database once they are `n` for a while; or, if they never are, in the end.
  const settled = async (n: number, withinMs = 3000) => {
    const end = Date.now() + withinMs
    for (let since = 0; Date.now() < end; ) {
      if ((await inTheDatabase()) !== n) since = 0
      else if (since === 0) since = Date.now()
      else if (Date.now() - since > 150) return n
      await new Promise((r) => setTimeout(r, 10))
    }
    return inTheDatabase()
  }

  const SEARCH = '/v1/search?q=contract'
  const search = (key: string) => w.call(key, 'GET', SEARCH)
  const tool = (key: string, name: string, args: Record<string, unknown>) =>
    w.raw('POST', '/mcp', {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      },
      headers: {
        authorization: `Bearer ${key}`,
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
    })
  const all200 = async (asked: Array<Promise<{ status: number; text: string }>>) => {
    for (const r of await Promise.all(asked)) assert.equal(r.status, 200, r.text)
  }

  it('four of one key run; the rest wait without a connection, and everybody else goes on', async () => {
    const asked = Array.from({ length: 12 }, () => search(ana.key))
    assert.equal(await settled(4), 4)
    // The one connection left answers others, the same key too for what is no search.
    assert.equal((await w.call(joan.key, 'GET', '/v1/me')).status, 200)
    assert.equal((await w.call(ana.key, 'GET', '/v1/me')).status, 200)
    const other = search(joan.key)
    assert.equal(await settled(5), 5)
    await free()
    await all200([...asked, other])
  })

  it('the API, MCP, the start context and the pack count together', async () => {
    const asked = [
      search(ana.key),
      tool(ana.key, 'mem_search', { q: 'contract' }),
      tool(ana.key, 'mem_context', { brain: 'acme', task: 'contract' }),
      w.call(ana.key, 'GET', '/v1/brains/acme/context?task=contract'),
      w.call(ana.key, 'GET', '/v1/brains/acme/wiki/compile'),
      tool(ana.key, 'mem_search', { q: 'contract' }),
      search(ana.key),
    ]
    assert.equal(await settled(4), 4)
    await free()
    await all200(asked)
  })

  for (const [name, one] of [
    ['a search by MCP', () => tool(ana.key, 'mem_search', { q: 'contract' })],
    ['the start context', () => w.call(ana.key, 'GET', '/v1/brains/acme/context?task=contract')],
    ['the pack to compile', () => w.call(ana.key, 'GET', '/v1/brains/acme/wiki/compile')],
  ] as const)
    it(`${name}: four at once`, async () => {
      const asked = Array.from({ length: 6 }, one)
      assert.equal(await settled(4), 4)
      await free()
      await all200(asked)
    })

  it('a person in the web is one caller over all the sessions', async () => {
    const [a, b] = [await w.web(ana.id), await w.web(ana.id)]
    const asked = [a, a, a, b, b, b].map((s) => w.callWeb(s, 'GET', SEARCH))
    assert.equal(await settled(4), 4)
    await free()
    await all200(asked)
  })

  it('one that waits too long gets 503 busy with how to proceed, by the API and by MCP; the four go on', async () => {
    const asked = Array.from({ length: 4 }, () => search(ana.key))
    assert.equal(await settled(4), 4)
    const [late, tooLate] = await Promise.all([
      w.raw('GET', SEARCH, { headers: { authorization: `Bearer ${ana.key}` } }),
      tool(ana.key, 'mem_search', { q: 'contract' }),
    ])
    assert.equal(late.status, 503, late.text)
    assert.equal(late.headers.get('retry-after'), '5')
    assert.equal(late.body.error?.code, 'busy')
    assert.match(late.body.error?.howToProceed ?? '', /Try again in a few seconds/)
    assert.match(tooLate.text, /busy: .*How to proceed: Try again in a few seconds/)
    await free()
    await all200(asked)
    await hold()
    const again = Array.from({ length: 5 }, () => search(ana.key))
    assert.equal(await settled(4), 4)
    await free()
    await all200(again)
  })

  it('clients that go away, waiting or running, lose no place for the ones to come', async () => {
    const left = new AbortController()
    const gone = Array.from({ length: 9 }, () =>
      fetch(`${w.base}${SEARCH}`, {
        headers: { authorization: `Bearer ${ana.key}` },
        signal: left.signal,
      }).then(
        () => 'answered',
        () => 'gone',
      ),
    )
    assert.equal(await settled(4), 4)
    left.abort()
    assert.deepEqual(new Set(await Promise.all(gone)), new Set(['gone']))
    // The four that run still hold their places: leaving and asking again gives no more.
    const next = Array.from({ length: 6 }, () => search(ana.key))
    assert.equal(await settled(5, 600), 4)
    await free()
    await all200(next)
    await hold()
    const again = Array.from({ length: 6 }, () => search(ana.key))
    assert.equal(await settled(4), 4)
    await free()
    await all200(again)
  })

  it('those that wait and whose clients have gone are never searched', async () => {
    const searched = async () =>
      Number((await w.db.one("SELECT count(*) AS n FROM trail WHERE kind = 'search'"))?.n)
    const was = await searched()
    const left = new AbortController()
    const gone = Array.from({ length: 20 }, () =>
      fetch(`${w.base}${SEARCH}`, {
        headers: { authorization: `Bearer ${ana.key}` },
        signal: left.signal,
      }).catch(() => null),
    )
    assert.equal(await settled(4), 4)
    left.abort()
    await Promise.all(gone)
    // The server learns that they left before the four end.
    await new Promise((r) => setTimeout(r, 300))
    await free()
    // Its turn comes after all of those there were.
    assert.equal((await search(ana.key)).status, 200)
    assert.ok((await searched()) - was <= 5, `${(await searched()) - was} searches`)
  })

  it('searches that fail lose no place', async () => {
    await free()
    for (let i = 0; i < 6; i += 1)
      assert.equal((await w.call(ana.key, 'GET', `${SEARCH}&brains=none`)).status, 404)
    await hold()
    const asked = Array.from({ length: 5 }, () => search(ana.key))
    assert.equal(await settled(4), 4)
    await free()
    await all200(asked)
  })
})
