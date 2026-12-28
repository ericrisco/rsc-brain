// What waits for a decision in all the brains a person curates, in one list (spec rsc-brain-one-queue, C1, C2, C4 and
// C5): the oldest first, by pages, by brain and by reason; what follows one just decided; and who may see it. The brains
// come from who curates them at that moment: nothing of any other is there, not its name nor its number, not even for
// who administers the installation.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import pg from 'pg'
import { curates, type Principal, roleIn } from '../../src/auth/principal.ts'
import type { Db, Params, Row } from '../../src/db/db.ts'
import type { Ctx } from '../../src/domain/context.ts'
import { waitingFor, waitingMark } from '../../src/domain/wiki/waiting.ts'
import { skipPg } from '../helpers/pg.ts'
import { principalOfKey, principalOfSession } from '../helpers/principal.ts'
import { type Call, type World, world } from '../helpers/world.ts'

type Item = {
  id: string
  title: string
  brain: { slug: string; name: string }
  reasons: string[]
  waiting: number
  opCount: number
  authorName: string
  createdAt: string
  status: string
}
type Queue = {
  items: Item[]
  total: number
  next: string | null
  brains: Array<{ slug: string; name: string; count: number }>
  reasons: Array<{ reason: string; count: number }>
  lastDecisionAt: string | null
  mark: string
}

describe('what waits in all the brains a person curates', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let olga: { id: string; key: string }
  let bot: { id: string; key: string }
  let web = ''
  const entry: Record<string, string> = {}
  const queue = (q = '', session = web) => w.callWeb(session, 'GET', `/v1/proposals${q}`)
  const read = async (q = '', session = web): Promise<Queue> => {
    const r = await queue(q, session)
    assert.equal(r.status, 200, r.text)
    return r.body as unknown as Queue
  }
  const titles = async (q = '', session = web) => (await read(q, session)).items.map((i) => i.title)
  const brain = async (slug: string, name: string, curator: { key: string }) => {
    const r = await w.call(curator.key, 'POST', '/v1/brains', { slug, name, purpose: 'x' })
    assert.equal(r.status, 201, r.text)
    await w.member(slug, bot.id, 'contributor')
    const saved = await w.call(bot.key, 'POST', `/v1/brains/${slug}/entries`, {
      type: 'learning',
      title: 'One',
      content: 'One learning.',
    })
    entry[slug] = (saved.body.receipt as { entryId: string }).entryId
  }
  // Each a minute after the one before, unless `at` keeps the clock where it is.
  const propose = async (slug: string, title: string, ops?: unknown[], still = false) => {
    if (!still) w.advance(60_000)
    const r = await w.call(bot.key, 'POST', `/v1/brains/${slug}/proposals`, {
      title,
      reason: 'The journal says so.',
      agent: 'Claude Code',
      ops: ops ?? [
        {
          op: 'create',
          address: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
          type: 'topic',
          title,
          summary: 'A page.',
          body: 'Text.',
          sources: [{ entryId: entry[slug] }],
          reason: 'One learning.',
        },
      ],
    })
    assert.equal(r.status, 201, r.text)
    return (r.body.proposal as { id: string }).id
  }
  const decide = async (session: string, id: string, how: 'approve' | 'return') => {
    const review = await w.callWeb(session, 'GET', `/v1/proposals/${id}/review`)
    const r = await w.callWeb(session, 'POST', `/v1/proposals/${id}/${how}`, {
      fingerprint: review.body.fingerprint,
      ...(how === 'return' ? { comment: 'Not like this.' } : {}),
    })
    assert.equal(r.status, 200, r.text)
  }
  const id: Record<string, string> = {}

  before(async () => {
    w = await world({ allWait: true, events: { recheckMs: 30 } })
    // She administers the installation too: it must give her nothing here.
    cora = await w.person('Cora', { isAdmin: true })
    olga = await w.person('Olga')
    bot = await w.service('Bot')
    web = await w.web(cora.id)
    await brain('beta', 'Beta', cora)
    await brain('alfa', 'Alfa', cora)
    await brain('gamma', 'Gamma', cora)
    await brain('hidden', 'Hidden treasure', olga)
    await brain('read-only', 'Only read', olga)
    await w.member('read-only', cora.id, 'reader')
    id.b1 = await propose('beta', 'B1')
    id.h1 = await propose('hidden', 'H1')
    id.a1 = await propose('alfa', 'A1')
    id.r1 = await propose('read-only', 'R1')
    id.g1 = await propose('gamma', 'G1')
    id.b2 = await propose('beta', 'B2')
    // The same instant: the id decides, and no page leaves one out.
    id.a2 = await propose('alfa', 'A2')
    id.a3 = await propose('alfa', 'A3', undefined, true)
    id.a4 = await propose('alfa', 'A4', undefined, true)
  })
  after(async () => w.close())

  it('C1: those of the brains I curate, the oldest first; nothing of the others, though I administer', async () => {
    const q = await read()
    assert.deepEqual(
      q.items.slice(0, 4).map((i) => [i.title, i.brain.slug, i.brain.name]),
      [
        ['B1', 'beta', 'Beta'],
        ['A1', 'alfa', 'Alfa'],
        ['G1', 'gamma', 'Gamma'],
        ['B2', 'beta', 'Beta'],
      ],
    )
    assert.deepEqual(
      q.items
        .slice(4)
        .map((i) => i.title)
        .sort(),
      ['A2', 'A3', 'A4'],
    )
    const order = q.items.map((i) => `${i.createdAt} ${i.id}`)
    assert.deepEqual(order, [...order].sort())
    assert.equal(q.total, 7)
    assert.deepEqual(q.brains, [
      { slug: 'alfa', name: 'Alfa', count: 4 },
      { slug: 'beta', name: 'Beta', count: 2 },
      { slug: 'gamma', name: 'Gamma', count: 1 },
    ])
    const text = JSON.stringify(q)
    for (const secret of ['idden', 'read-only', 'Only read', id.h1, id.r1])
      assert.ok(!text.includes(secret as string), `${secret} is not told`)
    const first = q.items[0] as Item
    assert.deepEqual(
      [first.authorName, first.waiting, first.opCount, first.reasons, first.status],
      ['Bot', 1, 1, ['correction'], 'pending'],
    )
  })

  it('C1: by pages, without repeating nor leaving one out, those of one instant included', async () => {
    const whole = (await read()).items.map((i) => i.id)
    for (const limit of [1, 2, 5]) {
      const got: string[] = []
      let next: string | null = ''
      while (next !== null) {
        const p: Queue = await read(`?limit=${limit}${next ? `&cursor=${encodeURIComponent(next)}` : ''}`)
        assert.ok(p.items.length <= limit)
        assert.equal(p.total, 7)
        got.push(...p.items.map((i) => i.id))
        next = p.next
      }
      assert.deepEqual(got, whole, `by ${limit}`)
    }
    assert.equal((await queue('?cursor=nonsense')).status, 400)
  })

  it('C5: the total is the sum of what each brain says waits in it', async () => {
    const brains = (await w.callWeb(web, 'GET', '/v1/brains')).body.brains as Array<{
      role: string
      stats: { pendingProposals: number }
    }>
    const sum = brains.filter((b) => b.role === 'curator').reduce((n, b) => n + b.stats.pendingProposals, 0)
    assert.equal((await read()).total, sum)
  })

  it('filters by brain and by reason, and each filter counts what the other leaves', async () => {
    assert.deepEqual(await titles('?brain=beta'), ['B1', 'B2'])
    // One sent when the brain asked first (before v0.16), one on a protected page.
    await w.db.query("UPDATE proposal_ops SET hold_reason = 'ask_first' WHERE proposal_id = $1", [id.b1])
    await w.db.query("UPDATE proposal_ops SET hold_reason = 'protected' WHERE proposal_id = $1", [id.g1])
    // One that would take off what a person marked as fine.
    await w.db.query("UPDATE proposal_ops SET hold_reason = 'marked' WHERE proposal_id = $1", [id.a4])
    try {
      assert.deepEqual(await titles('?reason=marked'), ['A4'])
      assert.deepEqual((await read('?reason=marked')).items[0]?.reasons, ['marked'])
      assert.deepEqual(await titles('?reason=ask_first'), ['B1'])
      assert.deepEqual(await titles('?reason=protected'), ['G1'])
      const q = await read('?reason=correction&brain=beta')
      assert.deepEqual([q.items.map((i) => i.title), q.total], [['B2'], 1])
      assert.deepEqual(
        q.brains.map((b) => [b.slug, b.count]),
        [
          ['alfa', 3],
          ['beta', 1],
        ],
      )
      assert.deepEqual(q.reasons, [
        { reason: 'correction', count: 1 },
        { reason: 'ask_first', count: 1 },
      ])
      // A part sent before the reasons were kept waited because everything did.
      await w.db.query('UPDATE proposal_ops SET hold_reason = NULL WHERE proposal_id = $1', [id.b1])
      assert.deepEqual(await titles('?reason=ask_first'), ['B1'])
      assert.equal((await queue('?reason=depends')).status, 400)
    } finally {
      await w.db.query("UPDATE proposal_ops SET hold_reason = 'correction'")
    }
  })

  it('a brain I do not curate answers byte for byte as one that does not exist', async () => {
    const none = await queue('?brain=no-such')
    assert.deepEqual([none.status, none.body.error?.code], [404, 'brain_not_found'])
    for (const slug of ['hidden', 'read-only']) assert.equal((await queue(`?brain=${slug}`)).text, none.text)
  })

  it('what follows one: those after it, then those before; never itself', async () => {
    const all = (await read()).items.map((i) => i.id)
    const at = all.indexOf(id.g1 as string)
    const q = await read(`?after=${id.g1}`)
    assert.deepEqual(
      q.items.map((i) => i.id),
      [...all.slice(at + 1), ...all.slice(0, at)],
    )
    // Of the filter in use, though the one just decided is not in it.
    assert.deepEqual(await titles(`?after=${id.a1}&brain=beta`), ['B2', 'B1'])
    const one = await read(`?after=${all.at(-1)}&limit=1`)
    // More follow, but it is no page of a list to go on with.
    assert.deepEqual([one.items.map((i) => i.title), one.next], [['B1'], null])
    // The mark is of all that waits, whatever is asked for: the feed knows of no filter.
    const { mark } = await read()
    for (const ask of ['?brain=beta', '?reason=protected', `?after=${id.g1}&limit=1`, '?limit=1'])
      assert.equal((await read(ask)).mark, mark, ask)
    // One of a brain that is not mine says where nothing is: as one that does not exist.
    const stranger = await queue('?after=prp_000000000000')
    assert.equal((await queue(`?after=${id.h1}`)).text, stranger.text)
    assert.equal((await queue(`?after=${id.r1}`)).text, stranger.text)
    assert.equal((await queue(`?after=${id.g1}&cursor=x`)).status, 400)
  })

  it('C2: who curates nothing gets a clear refusal, by the web and by every kind of key', async () => {
    const cole = await w.person('Cole')
    const rita = await w.person('Rita')
    const nadia = await w.person('Nadia', { isAdmin: true })
    await w.member('beta', cole.id, 'contributor')
    await w.member('beta', rita.id, 'reader')
    const refused = async (what: string, r: Call) => {
      assert.deepEqual([r.status, r.body.error?.code], [403, 'forbidden'], `${what}: ${r.text}`)
      assert.match(r.body.error?.howToProceed ?? '', /curator/)
      for (const word of ['Beta', 'beta', 'Alfa', 'Gamma', 'Hidden']) assert.ok(!r.text.includes(word), what)
    }
    await refused('a contributor', await queue('', await w.web(cole.id)))
    await refused('a reader', await queue('', await w.web(rita.id)))
    await refused('an administrator in no brain', await queue('', await w.web(nadia.id)))
    await refused('a service', await w.call(bot.key, 'GET', '/v1/proposals'))
    await refused(
      'the read-only key of a curator',
      await w.call(await w.token(cora.id, { perm: 'read' }), 'GET', '/v1/proposals'),
    )
    // Even asking for a brain it is in.
    await refused('a contributor by brain', await queue('?brain=beta', await w.web(cole.id)))
    assert.equal((await w.call(null, 'GET', '/v1/proposals')).status, 401)
  })

  it('C2: the key of a curator sees the brains it reaches and no more', async () => {
    const ids = new Map(
      (await w.db.query('SELECT id, slug FROM brains')).map((r) => [String(r.slug), String(r.id)]),
    )
    const [beta, hidden] = [ids.get('beta') as string, ids.get('hidden') as string]
    const brainsOf = async (key: string) => {
      const r = await w.call(key, 'GET', '/v1/proposals')
      assert.equal(r.status, 200, r.text)
      return (r.body as unknown as Queue).brains.map((b) => b.slug)
    }
    assert.deepEqual(await brainsOf(cora.key), ['alfa', 'beta', 'gamma'])
    // A brain the key names and its owner is not in gives nothing.
    assert.deepEqual(await brainsOf(await w.token(cora.id, { brainIds: [beta, hidden] })), ['beta'])
    assert.deepEqual(await brainsOf(await w.app(cora.id, [beta])), ['beta'])
  })

  it('the rule of the list and the rule of each brain (roleIn) are the same one, for every kind of key', async () => {
    const rows = await w.db.query('SELECT id FROM brains')
    const beta = String((await w.db.one("SELECT id FROM brains WHERE slug = 'beta'"))?.id)
    const people: Array<[string, Principal]> = [
      ['web', await principalOfSession(w, web)],
      ['token', await principalOfKey(w, cora.key)],
      ['token of one', await principalOfKey(w, await w.token(cora.id, { brainIds: [beta] }))],
      ['token to read', await principalOfKey(w, await w.token(cora.id, { perm: 'read' }))],
      ['app', await principalOfKey(w, await w.app(cora.id, [beta]))],
      ['app to read', await principalOfKey(w, await w.app(cora.id, [beta], { perm: 'read' }))],
      ['service', await principalOfKey(w, bot.key)],
    ]
    // A service is never a curator, whatever its membership says.
    await w.db.query("UPDATE memberships SET role = 'curator' WHERE account_id = $1", [
      people.at(-1)?.[1].accountId,
    ])
    for (const [what, p] of people) {
      const scope = curates(p)
      for (const { id: b } of rows) {
        const listed =
          scope !== null &&
          (scope.all || scope.brainIds.includes(String(b))) &&
          Boolean(
            await w.db.one(
              "SELECT 1 FROM memberships WHERE brain_id = $1 AND account_id = $2 AND role = 'curator'",
              [b, p.accountId],
            ),
          )
        assert.equal(listed, (await roleIn(w.db, p, String(b))) === 'curator', `${what} in ${b}`)
      }
    }
  })

  it('who stops curating a brain stops seeing it in the next request, and so with an archived one', async () => {
    const eva = await w.person('Eva')
    const evaWeb = await w.web(eva.id)
    await w.member('alfa', eva.id, 'curator')
    await w.member('gamma', eva.id, 'curator')
    assert.equal((await read('', evaWeb)).total, 5)
    await w.member('alfa', eva.id, 'contributor')
    assert.deepEqual(await titles('', evaWeb), ['G1'])
    assert.equal((await w.callWeb(web, 'POST', '/v1/brains/gamma/archive')).status, 200)
    // She still curates it, so it is no refusal; but nothing of it can be decided.
    const q = await read('', evaWeb)
    assert.deepEqual([q.items, q.total, q.brains], [[], 0, []])
    assert.equal((await w.callWeb(web, 'POST', '/v1/brains/gamma/unarchive')).status, 200)
    await w.db.query('DELETE FROM memberships WHERE account_id = $1', [eva.id])
    assert.equal((await queue('', evaWeb)).status, 403)
  })

  it('one decided leaves the list, by whoever; empty, it says when the last one was decided', async () => {
    const eva = await w.person('Eva')
    const evaWeb = await w.web(eva.id)
    await w.member('alfa', eva.id, 'curator')
    assert.equal((await read('', evaWeb)).lastDecisionAt, null)
    await decide(web, id.a1 as string, 'approve')
    assert.deepEqual((await titles('', evaWeb)).sort(), ['A2', 'A3', 'A4'])
    for (const k of ['a2', 'a3', 'a4']) {
      w.advance(60_000)
      await decide(evaWeb, id[k] as string, 'return')
    }
    const q = await read('', evaWeb)
    assert.deepEqual([q.items, q.total, q.next], [[], 0, null])
    assert.equal(q.lastDecisionAt, w.now.toISOString())
    // One decided later in a brain that is archived now is no part of this list.
    await w.member('beta', eva.id, 'curator')
    w.advance(60_000)
    await decide(evaWeb, id.b1 as string, 'return')
    const beta = w.now.toISOString()
    for (const left of (await read('?brain=beta', evaWeb)).items) await decide(evaWeb, left.id, 'return')
    assert.equal((await read('', evaWeb)).lastDecisionAt, beta)
    assert.equal((await w.callWeb(web, 'POST', '/v1/brains/beta/archive')).status, 200)
    assert.equal((await read('', evaWeb)).lastDecisionAt, q.lastDecisionAt)
    assert.equal((await w.callWeb(web, 'POST', '/v1/brains/beta/unarchive')).status, 200)
    // Something waits elsewhere for the other one: the list is not empty, though its filter is.
    const mine = await read('?brain=alfa')
    assert.deepEqual([mine.total, mine.lastDecisionAt], [0, null])
  })

  it('one that applied in part waits too, with only the parts that wait', async () => {
    w.allWait = false
    try {
      const page = (address: string) => ({
        op: 'create',
        address,
        type: 'topic',
        title: address,
        summary: 'x',
        body: 'Text.',
        sources: [{ entryId: entry.beta }],
        reason: 'x',
      })
      await propose('beta', 'The page', [page('kept')])
      const on = await w.callWeb(web, 'PUT', '/v1/brains/beta/protection/kept', { protected: true })
      assert.equal(on.status, 200, on.text)
      const half = await propose('beta', 'Half', [
        page('free'),
        { op: 'edit', address: 'kept', baseRevision: 1, body: 'Other.', reason: 'x' },
      ])
      const got = (await read('?reason=protected')).items
      assert.deepEqual(
        got.map((i) => [i.id, i.status, i.waiting, i.opCount, i.reasons]),
        [[half, 'partially_applied', 1, 2, ['protected']]],
      )
      // The feed counts its parts as the list does.
      const at: Ctx = { db: w.db, who: await principalOfSession(w, web), clock: () => w.now }
      const listed = await read('')
      assert.deepEqual(await waitingMark(at), {
        total: listed.items.length,
        mark: listed.mark,
      })
      // One of its parts less, and it still waits: it is not what it was, and the mark says so.
      const two = await propose('beta', 'Two', [
        { op: 'edit', address: 'kept', baseRevision: 1, body: 'One.', reason: 'x' },
        { op: 'status', address: 'kept', status: 'stale', reason: 'x' },
      ])
      const before = await read('')
      assert.equal(before.items.find((i) => i.id === two)?.waiting, 2)
      await w.db.query("UPDATE proposal_ops SET status = 'applied' WHERE proposal_id = $1 AND idx = 0", [two])
      const less = await read('')
      assert.equal(less.items.find((i) => i.id === two)?.waiting, 1)
      assert.equal(less.total, before.total)
      assert.notEqual(less.mark, before.mark)
      await w.db.query("UPDATE proposals SET status = 'withdrawn' WHERE id = $1", [two])
      await decide(web, half, 'return')
      assert.deepEqual(await titles('?reason=protected'), [])
    } finally {
      w.allWait = true
    }
  })

  it('the numbers, the mark and the rows are of one moment, though something is decided while they are read', async () => {
    const id = await propose('beta', 'Decided meanwhile')
    const name = String((await w.db.one('SELECT current_database() AS name'))?.name)
    const url = new URL(process.env.RSC_BRAIN_PG_URL as string)
    url.pathname = `/${name}`
    const other = new pg.Client({ connectionString: url.href })
    await other.connect()
    try {
      let left = 1
      // As soon as the numbers are read, somebody else decides one.
      const between = (db: Db): Db => ({
        ...db,
        query: async <T extends Row>(text: string, params?: Params) => {
          const rows = await db.query<T>(text, params)
          if (/GROUP BY mine/.test(text) && left-- > 0)
            await other.query("UPDATE proposals SET status = 'withdrawn' WHERE id = $1", [id])
          return rows
        },
        tx: (fn) => db.tx((inner) => fn(between(inner))),
      })
      const at: Ctx = { db: between(w.db), who: await principalOfSession(w, web), clock: () => w.now }
      const q = await waitingFor(at, { brain: 'beta' })
      assert.equal(left, 0)
      assert.equal(q.items.length, q.total)
      assert.ok(q.items.some((i) => i.id === id))
      const after = await waitingFor(at, { brain: 'beta' })
      assert.deepEqual([after.items.length, after.total], [q.total - 1, q.total - 1])
      assert.notEqual(after.mark, q.mark)
    } finally {
      await other.end()
    }
  })

  it('C5: the live feed says when what waits changes, and ends when the session does', async () => {
    const dora = await w.person('Dora')
    const doraWeb = await w.web(dora.id)
    await w.member('gamma', dora.id, 'curator')
    const ac = new AbortController()
    const res = await fetch(`${w.base}/v1/proposals/events`, {
      headers: { cookie: `rscb_session=${doraWeb}` },
      // An event that never comes is a failure, not a test that hangs.
      signal: AbortSignal.any([ac.signal, AbortSignal.timeout(20_000)]),
    })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/)
    const reader = (res.body as ReadableStream<Uint8Array>).getReader()
    const decoder = new TextDecoder()
    let text = ''
    // The next event of the stream, whatever its comments.
    const event = async (): Promise<string> => {
      for (;;) {
        const end = text.indexOf('\n\n')
        if (end >= 0) {
          const one = text.slice(0, end)
          text = text.slice(end + 2)
          if (one.includes('data:')) return one
          continue
        }
        const { value, done } = await reader.read()
        if (done) return 'ended'
        text += decoder.decode(value, { stream: true })
      }
    }
    const dataOf = (e: string) =>
      JSON.parse(/^data: (.*)$/m.exec(e)?.[1] ?? 'null') as Record<string, unknown>
    try {
      const start = await read('', doraWeb)
      assert.deepEqual(dataOf(await event()), { total: 1, mark: start.mark })
      // In a brain that is not hers: she hears nothing of it.
      await propose('beta', 'Not hers')
      await propose('gamma', 'G2')
      const second = await read('', doraWeb)
      assert.notEqual(second.mark, start.mark)
      assert.deepEqual(dataOf(await event()), { total: 2, mark: second.mark })
      // One leaves and another comes: the number is the same and it is told all the same.
      await w.db.tx(async (db) => {
        await db.query("UPDATE proposals SET status = 'withdrawn' WHERE id = $1", [id.g1])
        await db.query(
          "INSERT INTO proposals (id, brain_id, title, reason, author_id, credential_id, collected, created_at, maintenance, status) SELECT 'prp_00000000beef', brain_id, 'Swapped', '', author_id, credential_id, collected, created_at, false, 'pending' FROM proposals WHERE id = $1",
          [id.g1],
        )
      })
      const third = await read('', doraWeb)
      assert.deepEqual(dataOf(await event()), { total: 2, mark: third.mark })
      // Archived, she still curates it: nothing waits, and the feed goes on.
      assert.equal((await w.callWeb(web, 'POST', '/v1/brains/gamma/archive')).status, 200)
      assert.deepEqual(dataOf(await event()), { total: 0, mark: '0' })
      assert.equal((await w.callWeb(web, 'POST', '/v1/brains/gamma/unarchive')).status, 200)
      assert.deepEqual(dataOf(await event()), { total: 2, mark: third.mark })
      await w.db.query('UPDATE credentials SET revoked_at = now() WHERE account_id = $1', [dora.id])
      assert.match(await event(), /^event: closed\ndata: .*"key_revoked"/)
      assert.equal(await event(), 'ended')
    } finally {
      ac.abort()
    }
  })

  it('C2: the live feed ends when its follower curates nothing any more, as a new one is refused', async () => {
    const hugo = await w.person('Hugo')
    await w.member('gamma', hugo.id, 'curator')
    const res = await fetch(`${w.base}/v1/proposals/events`, {
      headers: { cookie: `rscb_session=${await w.web(hugo.id)}` },
      signal: AbortSignal.timeout(20_000),
    })
    assert.equal(res.status, 200)
    await w.member('gamma', hugo.id, 'reader')
    // It ends by itself: all of it can be read.
    const text = await res.text()
    assert.match(text, /event: closed\ndata: .*"forbidden"/)
    assert.doesNotMatch(text, /"total":0/)
  })

  it('a feed that ended gives its place back, whoever ended it', async () => {
    const ivo = await w.person('Ivo')
    const cookie = `rscb_session=${await w.web(ivo.id)}`
    const follow = (signal: AbortSignal) =>
      fetch(`${w.base}/v1/proposals/events`, {
        headers: { cookie },
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      })
    await w.member('gamma', ivo.id, 'curator')
    // Ended by the server, more times than one key may listen at once.
    for (let i = 0; i < 7; i++) {
      await w.member('gamma', ivo.id, 'curator')
      const res = await follow(new AbortController().signal)
      assert.equal(res.status, 200, `the feed ${i + 1}`)
      await w.member('gamma', ivo.id, 'reader')
      assert.match(await res.text(), /event: closed/)
    }
    // Ended by whoever listens.
    await w.member('gamma', ivo.id, 'curator')
    for (let i = 0; i < 7; i++) {
      const ac = new AbortController()
      const until = Date.now() + 10_000
      let res = await follow(ac.signal)
      // The server hears a moment later that the last one went.
      while (res.status === 429 && Date.now() < until) res = await follow(ac.signal)
      assert.equal(res.status, 200, `the feed ${i + 1}`)
      ac.abort()
    }
  })

  it('C2: the live feed refuses who curates nothing, before it starts', async () => {
    const rita = await w.person('Rita')
    await w.member('beta', rita.id, 'reader')
    const r = await fetch(`${w.base}/v1/proposals/events`, {
      headers: { cookie: `rscb_session=${await w.web(rita.id)}` },
      // A feed that starts has no end: what is read of it is bounded.
      signal: AbortSignal.timeout(20_000),
    })
    assert.equal(r.status, 403)
    assert.equal(((await r.json()) as { error?: { code?: string } }).error?.code, 'forbidden')
  })
})
