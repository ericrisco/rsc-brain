// Spec rsc-brain-health-for-agents: the health of a wiki says what to do about each problem and what is safe to do
// without asking (C1), a problem that is fine as it is can be marked and unmarked (C2, D2), and who may do it (C3).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Todo = {
  kind: string
  count: number
  safe: boolean
  tool: string
  ops: string[]
  what: string
  how: string
}
type Mark = {
  kind: string
  address: string
  title: string
  other: string | null
  by: string
  keyName: string | null
  at: string
  reason: string
}
type Pair = { a: string; b: string; waits?: true }
type Health = {
  orphans: { address: string; waits?: true }[]
  broken: { from: string; to: string }[]
  conflicts: Pair[]
  debates: Pair[]
  stale: { address: string; updatedAt: string; newEntries: number }[]
  unavailableSources: { address: string; entryId: string }[]
  long: { address: string; chars: number; waits?: true }[]
  similarTitles: Pair[]
  counts: Record<string, number>
  left: Record<string, number>
  limits?: { longChars: number }
  todo?: Todo[]
  todoNote?: string
  waiting?: Record<string, number>
  marked?: { count: number; items: Mark[] }
  maintenance: {
    suggested: boolean
    last: { by: string; keyName: string | null; summary: string; pages: string[]; at: string } | null
  }
}

const DAY = 86_400_000
const WORDS = 'one two three four five six seven eight nine ten '

describe('the health of a wiki for agents', { skip: skipPg }, () => {
  let w: World
  let eric: { id: string; key: string }
  let ana: { id: string; key: string }
  let rita: { id: string; key: string }
  let otto: { id: string; key: string }
  let web: string
  let writer = ''
  let n = 0

  // As an agent does it: a call of a tool, and what it answered.
  async function mcp(
    key: string,
    name: string,
    args: Json,
  ): Promise<{ ok: boolean; body: Json; text: string }> {
    n += 1
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': MODERN,
        'mcp-method': 'tools/call',
        'mcp-name': name,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: n,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      }),
    })
    const body = (await res.json()) as {
      result?: { isError: boolean; content: { text: string }[] }
      error?: Json
    }
    const text = body.result?.content[0]?.text ?? JSON.stringify(body.error)
    const ok = body.result?.isError === false
    return { ok, text, body: ok ? (JSON.parse(text) as Json) : {} }
  }
  const health = async (slug: string, key = writer, query = '') =>
    (await w.call(key, 'GET', `/v1/brains/${slug}/wiki/health${query}`)).body as unknown as Health
  const save = async (slug: string, title: string, content: string, topic?: string) => {
    const r = await w.call(eric.key, 'POST', `/v1/brains/${slug}/entries`, {
      type: 'fact',
      title,
      content,
      ...(topic ? { topic } : {}),
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.receipt as { entryId: string }).entryId
  }
  const change = async (slug: string, op: Json) => {
    const r = await w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes`, { reason: 'Test.', ...op })
    assert.equal(r.status, 201, r.text)
  }
  const make = (slug: string, address: string, title: string, extra: Json = {}) =>
    change(slug, {
      op: 'create',
      address,
      type: 'topic',
      title,
      summary: '',
      body: `About ${title}.`,
      ...extra,
    })
  const ok = (key: string | null, slug: string, body: Json) =>
    key === null
      ? w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/health/ok`, body)
      : w.call(key, 'POST', `/v1/brains/${slug}/wiki/health/ok`, body)
  const brain = async (slug: string) => {
    assert.equal((await w.call(eric.key, 'POST', '/v1/brains', { slug, purpose: 'x' })).status, 201)
    await w.member(slug, ana.id, 'contributor')
    await w.member(slug, rita.id, 'reader')
    const id = (await w.db.one<{ id: string }>(
      'SELECT id FROM credentials WHERE account_id = $1 AND kind = $2',
      [ana.id, 'token'],
    )) as { id: string }
    const r = await w.callWeb(web, 'PUT', `/v1/brains/${slug}/wiki/writers/${id.id}`)
    assert.equal(r.status, 200, r.text)
    // A hub every page may hang from.
    await make(slug, 'hub', 'Hub', { body: 'See [[hub/first]].' })
    await make(slug, 'hub/first', 'First')
  }
  const hung = (extra: Json = {}) => ({ links: [{ kind: 'part-of', to: 'hub' }], ...extra })

  // A wiki with one problem of each kind (C1).
  const ill = async (slug: string) => {
    await brain(slug)
    const gone = await save(slug, 'Rent', 'The rent is 900 a month.')
    await save(slug, 'Rent again', 'The rent is 900 a month, says the contract.')
    await make(slug, 'rent', 'Rent', hung({ sources: [{ entryId: gone }] }))
    await make(slug, 'opening', 'Opening hours', hung())
    await make(slug, 'typo', 'Spelling', hung({ body: 'Look at [[openings]] before you call.' }))
    await make(slug, 'alone', 'Parking')
    await make(slug, 'fee-old', 'Fees of last year', hung({ body: 'It costs 10.' }))
    await make(
      slug,
      'fee-new',
      'What a visit costs',
      hung({
        body: 'It costs 12.',
        links: [
          { kind: 'part-of', to: 'hub' },
          { kind: 'contradicts', to: 'fee-old' },
        ],
      }),
    )
    await make(
      slug,
      'handbook',
      'Handbook',
      hung({ body: `# Holidays\n${WORDS.repeat(250)}\n# Pay\n${WORDS.repeat(250)}` }),
    )
    await make(slug, 'staff-list', 'List of the staff', hung())
    await make(slug, 'staff', 'The list of the staff', hung())
    const f = await w.call(eric.key, 'POST', `/v1/entries/${gone}/forget`, { reason: 'Wrong entry.' })
    assert.equal(f.status, 200, f.text)
    // Untouched for a day is old here (the keys of the tests last less than 90).
    assert.equal(
      (await w.callWeb(web, 'PUT', `/v1/brains/${slug}/wiki/settings`, { staleDays: 1 })).status,
      200,
    )
    w.advance(2 * DAY)
    web = await w.web(eric.id)
    // The journal goes on about one page only.
    await save(slug, 'Hours', 'We now open at eight.', 'opening')
  }

  before(async () => {
    w = await world()
    eric = await w.person('Eric')
    ana = await w.person('Ana')
    rita = await w.person('Rita')
    otto = await w.person('Otto')
    writer = ana.key
    web = await w.web(eric.id)
    await ill('ill')
  })
  after(async () => w.close())

  it('C1: one problem of each kind, in order of importance, each with how many, what to do, with what and whether it is safe', async () => {
    const h = await health('ill')
    assert.deepEqual(h.counts, {
      broken: 1,
      conflicts: 1,
      orphans: 1,
      stale: 1,
      unavailableSources: 1,
      long: 1,
      similarTitles: 1,
    })
    assert.deepEqual(
      h.todo?.map((t) => [t.kind, t.count, t.safe, t.tool]),
      [
        ['broken', 1, true, 'brain_propose'],
        ['conflicts', 1, false, 'brain_propose'],
        ['orphans', 1, true, 'brain_propose'],
        ['stale', 1, true, 'brain_propose'],
        ['unavailableSources', 1, true, 'brain_propose'],
        ['long', 1, false, 'brain_propose'],
        ['similarTitles', 1, false, 'brain_propose'],
      ],
    )
    for (const t of h.todo ?? []) assert.ok(t.what && t.how && t.ops.length, t.kind)
    for (const k of ['conflicts', 'long', 'similarTitles'])
      assert.match(h.todo?.find((t) => t.kind === k)?.how ?? '', /brain_health_ok/, k)
    assert.match(h.todoNote ?? '', /"maintenance": true/)
    // The same through MCP, and with the suggestion of a start.
    const m = await mcp(writer, 'brain_health', { brain: 'ill' })
    assert.deepEqual(m.body.todo, h.todo)
    const c = (await w.call(writer, 'GET', '/v1/brains/ill/context')).body as { cleanup?: { health: Health } }
    assert.deepEqual(c.cleanup?.health.todo, h.todo)
  })

  it('C1: following only what «todo» says, an agent leaves it empty', async () => {
    type Page = { page: { address: string; body: string; revision: number }; links: { out: Json[] } }
    const page = async (address: string) =>
      (await mcp(writer, 'brain_page', { brain: 'ill', address })).body as unknown as Page
    // What an agent does with each problem of the report, with the operations its line of `todo` names.
    const fix: Record<string, (h: Health) => Promise<Json[]>> = {
      broken: async (h) => {
        const x = h.broken[0] as { from: string; to: string }
        const p = await page(x.from)
        return [
          {
            op: 'edit',
            address: x.from,
            baseRevision: p.page.revision,
            body: p.page.body.replace(`[[${x.to}]]`, '[[opening]]'),
            reason: 'The page is at another address.',
          },
        ]
      },
      conflicts: async (h) => {
        const x = h.conflicts[0] as Pair
        const old = await page('fee-old')
        const from = ((await page(x.a)).links.out as { kind: string }[]).some((l) => l.kind === 'contradicts')
          ? x.a
          : x.b
        return [
          {
            op: 'edit',
            address: 'fee-old',
            baseRevision: old.page.revision,
            body: 'It costed 10 last year.',
            reason: 'Newer.',
          },
          {
            op: 'unlink',
            address: from,
            kind: 'contradicts',
            to: from === x.a ? x.b : x.a,
            reason: 'Settled.',
          },
        ]
      },
      orphans: async (h) => [
        {
          op: 'link',
          address: h.orphans[0]?.address,
          kind: 'part-of',
          to: 'hub',
          reason: 'It belongs there.',
        },
      ],
      stale: async (h) => {
        const x = h.stale[0] as Health['stale'][number]
        const found = await mcp(writer, 'mem_search', {
          q: x.address,
          brains: ['ill'],
          in: 'entries',
          from: x.updatedAt.slice(0, 10),
        })
        const entry = (found.body.items as { id: string; title: string }[]).find((i) => i.title === 'Hours')
        const p = await page(x.address)
        return [
          {
            op: 'edit',
            address: x.address,
            baseRevision: p.page.revision,
            body: 'We open at eight.',
            sources: [{ entryId: entry?.id }],
            reason: 'The journal says so.',
          },
        ]
      },
      unavailableSources: async (h) => {
        const x = h.unavailableSources[0] as { address: string }
        const found = await mcp(writer, 'mem_search', { q: 'rent month', brains: ['ill'], in: 'entries' })
        const p = await page(x.address)
        return [
          {
            op: 'edit',
            address: x.address,
            baseRevision: p.page.revision,
            sources: [{ entryId: (found.body.items as { id: string }[])[0]?.id }],
            reason: 'It says the same.',
          },
        ]
      },
      long: async (h) => {
        const x = h.long[0] as { address: string }
        const p = await page(x.address)
        const [first, second] = p.page.body.split('# Pay')
        const source = await save('ill', 'Split', 'The handbook covers two subjects.')
        return [
          {
            op: 'edit',
            address: x.address,
            baseRevision: p.page.revision,
            body: `${first}See [[handbook/pay]].`,
            reason: 'Split.',
          },
          {
            op: 'create',
            address: 'handbook/pay',
            type: 'topic',
            title: 'Pay day',
            summary: '',
            body: second,
            sources: [{ entryId: source }],
            links: [{ kind: 'part-of', to: x.address }],
            reason: 'Split.',
          },
        ]
      },
      similarTitles: async (h) => {
        const x = h.similarTitles[0] as Pair
        return [{ op: 'merge', address: x.a, from: x.b, body: 'The staff.', reason: 'The same list twice.' }]
      },
    }
    for (let i = 0; i < 12; i += 1) {
      w.advance(1000)
      const h = (await mcp(writer, 'brain_health', { brain: 'ill' })).body as unknown as Health
      const next = h.todo?.[0]
      if (!next) break
      const ops = (await fix[next.kind]?.(h)) as Json[]
      for (const o of ops)
        assert.ok(next.ops.includes(String(o.op)), `${next.kind}: ${o.op} is not in its line`)
      const r = await mcp(writer, next.tool, {
        brain: 'ill',
        title: `Fix ${next.kind}`,
        maintenance: true,
        ops,
      })
      assert.ok(r.ok, `${next.kind}: ${r.text}`)
      assert.equal(r.body.status, 'applied', r.text)
    }
    const h = await health('ill')
    assert.deepEqual(h.todo, [])
    assert.equal(
      Object.values(h.counts).reduce((a, b) => a + b, 0),
      0,
      JSON.stringify(h.counts),
    )
    // What the last cleanup was, who did it and what it changed.
    assert.equal(h.maintenance.last?.by, 'Ana')
    assert.match(h.maintenance.last?.summary ?? '', /Fix similarTitles/)
    assert.ok(h.maintenance.last?.pages.includes('staff'))
  })

  describe('«fine as it is»', () => {
    before(async () => {
      await ill('fine')
      // An entry a page cites, and one more pair.
      await make('fine', 'law-a', 'Law 8/2013 of the banks of the country', hung())
      await make('fine', 'law-b', 'Law 9/2013 of the banks of the country', hung())
    })
    const item: Record<string, (h: Health) => Json> = {
      broken: (h) => ({ address: h.broken[0]?.from, other: h.broken[0]?.to }),
      conflicts: (h) => ({ address: h.conflicts[0]?.a, other: h.conflicts[0]?.b }),
      orphans: (h) => ({ address: h.orphans[0]?.address }),
      stale: (h) => ({ address: h.stale[0]?.address }),
      unavailableSources: (h) => ({
        address: h.unavailableSources[0]?.address,
        other: h.unavailableSources[0]?.entryId,
      }),
      long: (h) => ({ address: h.long[0]?.address }),
      similarTitles: (h) => ({ address: h.similarTitles[0]?.b, other: h.similarTitles[0]?.a }),
    }

    for (const kind of [
      'broken',
      'conflicts',
      'orphans',
      'stale',
      'unavailableSources',
      'long',
      'similarTitles',
    ])
      it(`C2: ${kind}: marked, it leaves the list, the count, the overview and todo; unmarked, it comes back`, async () => {
        const was = await health('fine')
        const count = was.counts[kind] as number
        assert.ok(count > 0)
        const items = [item[kind]?.(was) as Json]
        const r = await mcp(writer, 'brain_health_ok', {
          brain: 'fine',
          kind,
          items,
          reason: 'It is meant so.',
        })
        assert.ok(r.ok, r.text)
        assert.deepEqual(r.body, { kind, ok: true, changed: 1 })
        const h = await health('fine')
        assert.equal(h.counts[kind], count - 1)
        assert.equal((h[kind as 'long'] as unknown[]).length, count - 1)
        assert.equal(h.todo?.find((t) => t.kind === kind)?.count ?? 0, count - 1)
        const o = (await w.call(eric.key, 'GET', '/v1/brains/fine/overview')).body.health as Json
        assert.equal(o[kind], count - 1)
        const m = h.marked?.items[0] as Mark
        assert.equal(h.marked?.count, 1)
        assert.equal(m.kind, kind)
        assert.equal(m.by, 'Ana')
        assert.ok(m.keyName)
        assert.equal(m.reason, 'It is meant so.')
        assert.equal(m.at, w.clock().toISOString())
        // Twice is once.
        assert.equal((await ok(writer, 'fine', { kind, items, ok: true, reason: 'Again.' })).body.changed, 0)
        const back = await ok(writer, 'fine', { kind, items, ok: false })
        assert.equal(back.body.changed, 1, back.text)
        const again = await health('fine')
        assert.equal(again.counts[kind], count)
        assert.equal(again.marked?.count, 0)
      })

    it('C2: with all of it marked no cleanup is asked for; a curator marks a whole kind, saying how many they saw', async () => {
      const cleanup = async () => (await w.call(writer, 'GET', '/v1/brains/fine/context')).body.cleanup
      assert.ok(await cleanup())
      const h = await health('fine')
      const all = (kind: string, count: number) =>
        ok(null, 'fine', { kind, ok: true, all: true, count, reason: 'Laws are like this.' })
      const wrong = await all('similarTitles', 1)
      assert.deepEqual([wrong.status, wrong.body.error?.code], [409, 'health_changed'], wrong.text)
      for (const [kind, count] of Object.entries(h.counts)) {
        const r = await all(kind, count)
        assert.equal(r.status, 200, r.text)
        assert.equal(r.body.changed, count, kind)
      }
      assert.equal(await cleanup(), undefined)
      assert.equal((await health('fine')).maintenance.suggested, false)
      // A key marks what it has read, one by one; never a whole kind.
      const k = await ok(writer, 'fine', { kind: 'long', ok: false, all: true, count: 1 })
      assert.equal(k.status, 403, k.text)
      for (const [kind, count] of Object.entries(h.counts)) {
        const r = await ok(null, 'fine', { kind, ok: false, all: true, count })
        assert.equal(r.body.changed, count, r.text)
      }
      assert.deepEqual((await health('fine')).counts, h.counts)
      assert.ok(await cleanup())
    })

    it('D2: a long page that grows a quarter more is a problem again; a little more is not', async () => {
      const at = (await health('fine')).long[0] as { address: string; chars: number }
      assert.equal(
        (
          await ok(null, 'fine', {
            kind: 'long',
            ok: true,
            items: [{ address: at.address }],
            reason: 'A handbook.',
          })
        ).status,
        200,
      )
      const grow = async (chars: number) => {
        const p = (await w.call(eric.key, 'GET', `/v1/brains/fine/pages/${at.address}`)).body.page as {
          revision: number
        }
        await change('fine', {
          op: 'edit',
          address: at.address,
          baseRevision: p.revision,
          body: 'x'.repeat(chars),
        })
      }
      await grow(Math.floor(at.chars * 1.2))
      assert.equal((await health('fine')).counts.long, 0)
      await grow(Math.ceil(at.chars * 1.26))
      assert.equal((await health('fine')).counts.long, 1)
      assert.equal((await health('fine')).marked?.count, 0)
    })

    it('D2: two titles almost the same are a problem again when one of them changes', async () => {
      const items = [{ address: 'law-a', other: 'law-b' }]
      const before = (await health('fine')).counts.similarTitles as number
      assert.equal(
        (await ok(null, 'fine', { kind: 'similarTitles', ok: true, items, reason: 'Two laws.' })).status,
        200,
      )
      await change('fine', { op: 'edit', address: 'law-b', baseRevision: 1, body: 'Another text.' })
      assert.equal((await health('fine')).counts.similarTitles, before - 1, 'the text is not the title')
      await change('fine', {
        op: 'edit',
        address: 'law-b',
        baseRevision: 2,
        title: 'Law 9/2013 of the bank of the country',
      })
      assert.equal((await health('fine')).counts.similarTitles, before)
    })

    it('D2: a page that was fine with what the journal said is asked about again when it says more', async () => {
      assert.equal(
        (
          await ok(null, 'fine', {
            kind: 'stale',
            ok: true,
            items: [{ address: 'opening' }],
            reason: 'Still so.',
          })
        ).status,
        200,
      )
      assert.equal((await health('fine')).counts.stale, 0)
      w.advance(1000)
      await save('fine', 'Hours again', 'And we close at six. See [[opening]].')
      const h = await health('fine')
      assert.equal(h.counts.stale, 1)
      assert.equal(
        (await ok(null, 'fine', { kind: 'stale', ok: true, items: [{ address: 'opening' }], reason: 'Yes.' }))
          .body.changed,
        1,
      )
      assert.equal((await health('fine')).counts.stale, 0)
    })

    it('only what is a problem now is marked, with a reason, and nothing of a list with a mistake in it', async () => {
      const bad = async (body: Json, code = 'invalid_request') => {
        const r = await ok(null, 'fine', body)
        assert.deepEqual([r.status, r.body.error?.code], [400, code], r.text)
      }
      await bad(
        { kind: 'long', ok: true, items: [{ address: 'handbook' }, { address: 'hub' }], reason: 'x' },
        'not_a_problem',
      )
      assert.equal(
        (await health('fine')).marked?.items.some((m) => m.address === 'handbook'),
        false,
      )
      await bad({ kind: 'long', ok: true, items: [{ address: 'handbook' }] })
      await bad({ kind: 'long', ok: true, items: [{ address: 'handbook' }], reason: '  ' })
      await bad({ kind: 'similarTitles', ok: true, items: [{ address: 'law-a' }], reason: 'x' })
      await bad({ kind: 'everything', ok: true, items: [{ address: 'hub' }], reason: 'x' })
      await bad({ kind: 'long', ok: true, items: [], reason: 'x' })
      await bad({ kind: 'long', items: [{ address: 'handbook' }], reason: 'x' })
    })

    it('each problem says what it hangs from: the title of the page at the first part of its address', async () => {
      await make('fine', 'code', 'The code of commerce', hung())
      await make('fine', 'code/art-1', 'Article 1', { body: 'x' })
      const h = (await health('fine')) as unknown as { orphans: { address: string; area: string | null }[] }
      const area = (a: string) => h.orphans.find((x) => x.address === a)?.area
      assert.deepEqual([area('code/art-1'), area('alone')], ['The code of commerce', null])
    })

    it('a secret in the reason is not kept', async () => {
      const secret = `ghp_${'a1B2'.repeat(9)}`
      const items = [{ address: 'law-a', other: 'law-b' }]
      assert.equal(
        (await ok(null, 'fine', { kind: 'similarTitles', ok: true, items, reason: `Laws ${secret}` })).status,
        200,
      )
      const m = (await health('fine')).marked?.items.find((x) => x.kind === 'similarTitles') as Mark
      assert.doesNotMatch(m.reason, /ghp_/)
      await ok(null, 'fine', { kind: 'similarTitles', ok: false, items })
    })
  })

  describe('who', () => {
    it('text purged from a page leaves the reasons that quote it too, and the marks stay', async () => {
      await brain('quoted')
      const said = 'The tenant in 4B owes two months'
      await make('quoted', 'flats', 'Flats', hung({ body: `${said}. ${WORDS.repeat(500)}` }))
      await make('quoted', 'rents', 'What they pay', hung({ links: [{ kind: 'contradicts', to: 'flats' }] }))
      const reason = `It says: ${said}.`
      const long = await ok(null, 'quoted', { kind: 'long', ok: true, items: [{ address: 'flats' }], reason })
      const pair = { address: 'rents', other: 'flats' }
      const two = await ok(null, 'quoted', { kind: 'conflicts', ok: true, items: [pair], reason })
      assert.deepEqual([long.status, two.status], [200, 200], long.text + two.text)
      await change('quoted', { op: 'edit', address: 'flats', baseRevision: 1, body: WORDS.repeat(500) })
      const admin = await w.web((await w.person('Cora', { isAdmin: true })).id)
      const r = await w.callWeb(admin, 'POST', '/v1/brains/quoted/wiki/purge', {
        address: 'flats',
        revisions: [1],
        text: [said],
        reason: 'Private.',
      })
      assert.equal(r.status, 200, r.text)
      const { marked } = await health('quoted')
      assert.equal(marked?.count, 2)
      for (const m of marked?.items ?? []) {
        assert.doesNotMatch(m.reason, /4B/, m.kind)
        assert.match(m.reason, /^It says: /, m.kind)
      }
    })

    it('C3: only a curator in the web or a key that may write to the wiki marks; a brain one is not in is not there', async () => {
      const body = { kind: 'long', ok: true, items: [{ address: 'handbook' }], reason: 'x' }
      const codes = async (key: string, slug = 'fine') => {
        const r = await ok(key, slug, body)
        return [r.status, r.body.error?.code]
      }
      assert.deepEqual(await codes(eric.key), [403, 'wiki_write_not_allowed'])
      assert.deepEqual(await codes(rita.key), [403, 'forbidden'])
      const none = await ok(otto.key, 'fine', body)
      const missing = await ok(otto.key, 'no-such', body)
      assert.deepEqual([none.status, none.text], [404, missing.text])
      const anaWeb = await w.web(ana.id)
      assert.equal((await w.callWeb(anaWeb, 'POST', '/v1/brains/fine/wiki/health/ok', body)).status, 403)
      const readOnly = await w.token(ana.id, { perm: 'read' })
      assert.equal((await ok(readOnly, 'fine', body)).status, 403)
      assert.equal((await ok(readOnly, 'fine', { ...body, ok: false })).status, 403)
      assert.equal(
        (await health('fine')).marked?.items.some((m) => m.address === 'handbook'),
        false,
      )
    })

    it('C3: a reader gets the lists and how many, and nothing about marks, what to do or what waits', async () => {
      await ok(null, 'fine', {
        kind: 'orphans',
        ok: true,
        items: [{ address: 'alone' }],
        reason: 'Private words.',
      })
      const r = await w.call(rita.key, 'GET', '/v1/brains/fine/wiki/health')
      assert.equal(r.status, 200)
      for (const k of ['marked', 'todo', 'todoNote', 'waiting']) assert.equal(k in r.body, false, k)
      assert.doesNotMatch(r.text, /Private words|"waits"/)
      const h = await health('fine')
      assert.equal(h.marked?.items[0]?.reason, 'Private words.')
      // A key that may propose but not write marks nothing: it is told who can.
      const plain = await w.token(ana.id)
      const mine = await health('fine', plain)
      const long = mine.todo?.find((t) => t.kind === 'long')?.how ?? ''
      assert.doesNotMatch(long, /brain_health_ok/)
      assert.match(long, /curator/)
      await ok(null, 'fine', { kind: 'orphans', ok: false, items: [{ address: 'alone' }] })
    })

    it('a protected page, and what already waits for a person, leave «todo» and are told apart', async () => {
      const p = await w.callWeb(web, 'PUT', '/v1/brains/fine/protection/handbook', { protected: true })
      assert.equal(p.status, 200, p.text)
      let h = await health('fine')
      assert.equal(h.counts.long, 1)
      assert.equal(h.long[0]?.waits, true)
      assert.equal(
        h.todo?.some((t) => t.kind === 'long'),
        false,
      )
      assert.equal(h.waiting?.long, 1)
      // A person's correction: the change is held, and the contradiction waits for them.
      const said = await w.callWeb(web, 'POST', '/v1/brains/fine/corrections', {
        title: 'Fee',
        content: 'It is 10.',
        page: 'fee-old',
      })
      assert.equal(said.status, 201, said.text)
      const marking = await ok(writer, 'fine', {
        kind: 'conflicts',
        ok: true,
        items: [{ address: 'fee-new', other: 'fee-old' }],
        reason: 'x',
      })
      assert.deepEqual([marking.status, marking.body.error?.code], [403, 'waits_for_person'], marking.text)
      const r = await mcp(writer, 'brain_propose', {
        brain: 'fine',
        title: 'Settle',
        maintenance: true,
        ops: [{ op: 'edit', address: 'fee-old', baseRevision: 1, body: 'It is 12.', reason: 'x' }],
      })
      assert.equal(r.body.status, 'held', r.text)
      h = await health('fine')
      assert.equal(h.counts.conflicts, 1)
      assert.equal(
        h.todo?.some((t) => t.kind === 'conflicts'),
        false,
      )
      assert.equal(h.waiting?.conflicts, 1)
    })
  })

  describe('a wiki with many problems (D4)', () => {
    before(async () => {
      await brain('many')
      await w.db.query(`INSERT INTO pages (id, brain_id, address, type, title, body, created_at, updated_at)
        SELECT 'many'||i, b.id, 'alone/p'||lpad(i::text, 3, '0'), 'topic', 'Subject'||i, 'x', now(), now()
          FROM brains b CROSS JOIN generate_series(1, 57) i WHERE b.slug = 'many'`)
    })

    it('an agent gets the first 20 of each kind and how many are left; the rest by asking for them', async () => {
      const m = (await mcp(writer, 'brain_health', { brain: 'many' })).body as unknown as Health
      assert.equal(m.orphans.length, 20)
      assert.deepEqual([m.counts.orphans, m.left.orphans, m.todo?.[0]?.count], [57, 37, 57])
      const rest = (await mcp(writer, 'brain_health', { brain: 'many', kind: 'orphans', offset: 40 }))
        .body as unknown as Health
      assert.equal(rest.orphans[0]?.address, 'alone/p041')
      assert.deepEqual([rest.orphans.length, rest.left.orphans, rest.counts.orphans], [17, 0, 57])
    })

    it('C4: whoever asks for no limit gets every one, as always', async () => {
      const h = await health('many')
      assert.deepEqual([h.orphans.length, h.left.orphans], [57, 0])
      for (const q of ['?limit=0', '?limit=201', '?offset=3', '?kind=all', '?kind=long&offset=-1'])
        assert.equal((await w.call(writer, 'GET', `/v1/brains/many/wiki/health${q}`)).status, 400, q)
    })
  })
})
