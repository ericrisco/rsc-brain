// Spec rsc-brain-search-at-scale, CA9 «Listar no es buscar»: an agent asks for every page that meets some filters, with
// the exact total and by parts, and is told which tool counts and which one searches.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { INSTRUCTIONS } from '../../src/mcp/instructions.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Row = { address: string; title: string; type: string; status: string; tags: string[]; summary: string }
type Listed = { items: Row[]; total: number; next: string | null }

describe('brain_pages: every page that meets the filters (CA9)', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }

  const rpc = async (key: string, method: string, params: Record<string, unknown> = {}) => {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    return ((await res.json()) as { result: Record<string, unknown> }).result
  }
  const call = async (args: Record<string, unknown>, key = eric.key) => {
    const r = (await rpc(key, 'tools/call', { name: 'brain_pages', arguments: args })) as {
      content: { text: string }[]
      isError?: boolean
    }
    return { error: r.isError === true, text: r.content[0]?.text ?? '' }
  }
  const list = async (args: Record<string, unknown>) => {
    const r = await call({ brain: 'arc', ...args })
    assert.equal(r.error, false, r.text)
    return JSON.parse(r.text) as Listed
  }
  const every = async (args: Record<string, unknown>) => {
    const rows: Row[] = []
    const totals = new Set<number>()
    let cursor: string | null = null
    let parts = 0
    do {
      const r: Listed = await list({ ...args, ...(cursor ? { cursor } : {}) })
      rows.push(...r.items)
      totals.add(r.total)
      cursor = r.next
      parts += 1
      assert.ok(parts < 300)
    } while (cursor)
    return { rows, totals: [...totals], parts }
  }
  const pages = (sql: string) =>
    w.db.query(
      `INSERT INTO pages (id, brain_id, address, type, title, summary, body, tags, status, created_at, updated_at)
       SELECT x.id, b.id, x.address, x.type, x.title, x.summary, x.body, x.tags, x.status, $1, $1
         FROM brains b, (${sql}) x WHERE b.slug = 'arc'`,
      [w.now],
    )

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    await w.call(eric.key, 'POST', '/v1/brains', { slug: 'arc', purpose: 'An archive.' })
    // 120 with the word in the title, one in six superseded, half with each apostrophe; and what only says it inside.
    await pages(`SELECT 'pg_a' || g AS id, 'actes/' || (2000 + g % 7) || '/a-' || g AS address, 'topic' AS type,
                        'Acta ' || g || ' d' || CASE WHEN g % 2 = 0 THEN '’' ELSE '''' END || 'Inspecció' AS title,
                        'Resum ' || g AS summary, 'Text.' AS body,
                        CASE WHEN g % 3 = 0 THEN ARRAY['compres'] ELSE '{}'::text[] END AS tags,
                        CASE WHEN g % 6 = 0 THEN 'superseded' ELSE 'current' END AS status
                   FROM generate_series(1, 120) g`)
    await pages(`SELECT 'pg_b' || g AS id, 'altres/b-' || g AS address, 'guide' AS type, 'Guia ' || g AS title,
                        '' AS summary, 'Parla d’una inspecció.' AS body, '{}'::text[] AS tags, 'current' AS status
                   FROM generate_series(1, 30) g`)
    // Rows as long as they may be: a part of them does not fit in one answer.
    await pages(`SELECT 'pg_l' || g AS id, 'long/' || repeat('x', 180) || g AS address, 'topic' AS type,
                        repeat('"\\', 125) || g AS title, repeat('"\\', 200) AS summary, 'x' AS body,
                        ARRAY[repeat('t', 40), repeat('u', 40)] AS tags, 'current' AS status
                   FROM generate_series(1, 230) g`)
  })
  after(async () => w.close())

  it('the exact total, and the 120 once each, with their state', async () => {
    for (const q of ["d'inspeccio", 'd’Inspecció', 'INSPECCIÓ']) {
      const { rows, totals, parts } = await every({ q })
      assert.deepEqual([rows.length, totals, parts], [120, [120], 3], q)
      assert.equal(new Set(rows.map((r) => r.address)).size, 120)
      assert.equal(rows.filter((r) => r.status === 'superseded').length, 20)
    }
  })

  it('without a status, the pages of every status: what is stale, superseded or retired is counted too', async () => {
    await pages(`SELECT 'pg_s' || g AS id, 'states/s-' || g AS address, 'topic' AS type, 'State ' || g AS title,
                        '' AS summary, 'x' AS body, '{}'::text[] AS tags,
                        (ARRAY['current', 'stale', 'superseded', 'retired'])[1 + g % 4] AS status
                   FROM generate_series(1, 9) g`)
    const { items, total } = await list({ prefix: 'states' })
    const by = (s: string) => items.filter((r) => r.status === s).length
    assert.deepEqual([total, items.length], [9, 9])
    assert.deepEqual([by('current'), by('stale'), by('superseded'), by('retired')], [2, 3, 2, 2])
    for (const [status, n] of [
      ['current', 2],
      ['stale', 3],
      ['superseded', 2],
      ['retired', 2],
    ] as const)
      assert.equal((await list({ prefix: 'states', status: [status] })).total, n, status)
  })

  it('short rows: what says which page it is, and its summary', async () => {
    const { items } = await list({ q: 'acta 7 ', limit: 1 })
    assert.deepEqual(items, [
      {
        address: 'actes/2000/a-7',
        title: "Acta 7 d'Inspecció",
        type: 'topic',
        status: 'current',
        tags: [],
        summary: 'Resum 7',
      },
    ])
  })

  it('filters by the start or a part of the address, tag, type and status, in the order asked for', async () => {
    assert.equal((await list({ prefix: 'actes/2003' })).total, 17)
    assert.equal((await list({ q: '2003/a-1' })).total, 5)
    assert.equal((await list({ tag: 'compres', status: ['superseded'] })).total, 20)
    assert.equal((await list({ type: 'guide' })).total, 30)
    assert.equal((await list({ q: 'inspecció', status: ['current', 'stale'] })).total, 100)
    const down = await every({ type: 'guide', sort: '-title', limit: 12 })
    const titles = down.rows.map((r) => r.title)
    assert.equal(down.parts, 3)
    assert.deepEqual(titles, [...titles].sort().reverse())
    assert.equal((await list({ q: 'res que hi sigui' })).total, 0)
  })

  it('rows that do not fit in one answer come in more parts, whole', async () => {
    const { rows, totals, parts } = await every({ prefix: 'long', limit: 200 })
    assert.deepEqual([rows.length, new Set(rows.map((r) => r.address)).size, totals], [230, 230, [230]])
    assert.ok(parts > 2, String(parts))
    const sorted = await every({ prefix: 'long', limit: 200, sort: '-address' })
    assert.equal(new Set(sorted.rows.map((r) => r.address)).size, 230)
  })

  it('the list of the web keeps its rows, and finds with the same words', async () => {
    const r = await w.call(eric.key, 'GET', '/v1/brains/arc/wiki/pages?q=d%27inspeccio&limit=2')
    assert.equal(r.body.total, 120)
    assert.deepEqual(Object.keys((r.body.items as object[])[0] ?? {}).sort(), [
      'address',
      'in',
      'out',
      'reviewedByAgent',
      'status',
      'summary',
      'tags',
      'title',
      'type',
      'unreviewed',
      'updatedAt',
    ])
    const g = await w.call(eric.key, 'GET', '/v1/brains/arc/wiki/graph?q=d%27inspeccio&prefix=actes/2003')
    assert.equal(g.status, 200, g.text)
    assert.ok(g.text.includes('Inspecció'), g.text.slice(0, 500))
  })

  it('a wrong filter says how to put it right; a brain you are not in answers like one that is not there', async () => {
    const bad = await call({ brain: 'arc', status: ['gone'] })
    assert.ok(bad.error && /status/.test(bad.text), bad.text)
    const ana = await w.person('Ana')
    const closed = await call({ brain: 'arc' }, ana.key)
    const missing = await call({ brain: 'nowhere' }, ana.key)
    assert.ok(closed.error)
    assert.equal(closed.text, missing.text)
  })

  it('says it is the one that counts, and search says it is not', async () => {
    const tools = (await rpc(eric.key, 'tools/list')).tools as {
      name: string
      description: string
      annotations: { readOnlyHint: boolean }
    }[]
    const pagesTool = tools.find((t) => t.name === 'brain_pages')
    assert.equal(pagesTool?.annotations.readOnlyHint, true)
    assert.match(pagesTool?.description ?? '', /count/)
    assert.match(pagesTool?.description ?? '', /total/)
    assert.match(pagesTool?.description ?? '', /mem_search/)
    assert.match(tools.find((t) => t.name === 'mem_search')?.description ?? '', /brain_pages/)
    assert.match(INSTRUCTIONS, /brain_pages/)
  })
})
