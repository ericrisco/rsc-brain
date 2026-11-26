// Spec learning-memory, pack rules 4 and 7 (plan §11.X H4, T028): who may do each thing tranche 2 added, by the API and
// by MCP. Rows: curator, contributor, reader, a person who is not a member, an administrator who is not a member, a
// revoked key, a short key of a service that may only write elsewhere (a brain it consults), and two traps — a session
// of another account and an item of another brain. A brain one may not read answers byte for byte as one that does not
// exist.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Actor = 'curator' | 'contributor' | 'reader' | 'outsider' | 'admin' | 'revoked' | 'short'
const ACTORS: Actor[] = ['curator', 'contributor', 'reader', 'outsider', 'admin', 'revoked', 'short']

describe('the permission matrix of tranche 2 (plan §11.X H4)', { skip: skipPg }, () => {
  let w: World
  const key = {} as Record<Actor, string>
  const id = {} as Record<Actor, string>
  let item = ''
  let foreign = ''
  let otherSession = ''
  let n = 0
  const missing = async (k: string, m: string, path: string, b?: Json) =>
    (await w.call(k, m, path.replace('/brains/mx/', '/brains/no-such/'), b)).text

  async function mcp(k: string, name: string, args: Json): Promise<string> {
    n += 1
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${k}`,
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
    if (res.status !== 200) return `http_${res.status}`
    const body = (await res.json()) as {
      result?: { isError: boolean; content: Array<{ text: string }> }
      error?: Json
    }
    if (body.error) return `rpc_${String(body.error.code)}`
    const text = body.result?.content[0]?.text ?? ''
    return body.result?.isError ? text.slice(0, text.indexOf(':')) : 'ok'
  }
  // A session of the actor's own, in mx, that was shown the item (where it may open one).
  const shownSession = async (a: Actor) => {
    const s = await w.call(key[a], 'POST', '/v1/brains/mx/sessions', { purpose: 'm' })
    if (s.status !== 201) return undefined
    const sid = (s.body.session as { id: string }).id
    await w.call(key[a], 'GET', `/v1/entries/${item}?session=${sid}`)
    return sid
  }

  before(async () => {
    w = await world()
    const cur = await w.person('Cora')
    const con = await w.person('Cole')
    const rea = await w.person('Rita')
    const out = await w.person('Otto')
    const adm = await w.person('Ada', { isAdmin: true })
    const rex = await w.person('Rex')
    const svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'mx', purpose: 'Matrix.' })
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'wb', purpose: 'Where the service writes.' })
    await w.member('wb', svc.id, 'contributor')
    await w.call(out.key, 'POST', '/v1/brains', { slug: 'ot', purpose: 'Another brain.' })
    await w.member('mx', con.id, 'contributor')
    await w.member('mx', rea.id, 'reader')
    await w.member('mx', rex.id, 'contributor')
    await w.member('mx', svc.id, 'contributor')
    item = (
      (
        await w.call(cur.key, 'POST', '/v1/brains/mx/entries', {
          type: 'fact',
          title: 'Item',
          content: 'The item.',
        })
      ).body.receipt as { entryId: string }
    ).entryId
    foreign = (
      (
        await w.call(out.key, 'POST', '/v1/brains/ot/entries', {
          type: 'fact',
          title: 'Foreign',
          content: 'Elsewhere.',
        })
      ).body.receipt as { entryId: string }
    ).entryId
    otherSession = (
      (await w.call(con.key, 'POST', '/v1/brains/mx/sessions', { purpose: 'Cole only' })).body.session as {
        id: string
      }
    ).id
    // A page of mx, for the reads of a page with a session (round 3, H-4).
    const made = await w.callWeb(await w.web(cur.id), 'POST', '/v1/brains/mx/wiki/changes', {
      op: 'create',
      address: 'runbook',
      type: 'topic',
      title: 'Runbook',
      summary: '',
      body: 'How to run it.',
      links: [],
    })
    assert.equal(made.status, 201, made.text)
    const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
      writeBrain: 'wb',
      readBrains: ['mx'],
      onBehalf: cur.id,
      ttlMinutes: 600,
      ref: 'r1',
      run: 'r1',
    })
    assert.equal(k.status, 201, k.text)
    Object.assign(key, {
      curator: cur.key,
      contributor: con.key,
      reader: rea.key,
      outsider: out.key,
      admin: adm.key,
      revoked: rex.key,
      short: (k.body.key as { secret: string }).secret,
    })
    Object.assign(id, {
      curator: cur.id,
      contributor: con.id,
      reader: rea.id,
      outsider: out.id,
      admin: adm.id,
      revoked: rex.id,
    })
    await w.db.query("UPDATE credentials SET revoked_at = $2 WHERE account_id = $1 AND kind = 'token'", [
      rex.id,
      w.clock(),
    ])
    w.advance(60_000)
  })
  after(async () => w.close())

  // What each actor gets, by the API: [method, path, body] → status per actor.
  const NOT = 404
  const API: {
    what: string
    call: (a: Actor) => Promise<[string, string, Json?]>
    want: Record<Actor, number>
  }[] = [
    // Round 3 (H-4): reads tied to a session of Cole's, and the close with the lists.
    {
      what: 'GET a page with a session of Cole’s',
      call: async () => ['GET', `/v1/brains/mx/pages/runbook?session=${otherSession}`],
      want: {
        curator: 404,
        contributor: 200,
        reader: 404,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 404,
      },
    },
    {
      what: 'GET an entry with a session of Cole’s',
      call: async () => ['GET', `/v1/entries/${item}?session=${otherSession}`],
      want: {
        curator: 404,
        contributor: 200,
        reader: 404,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 404,
      },
    },
    {
      what: 'GET search with its own session (a filter by the session that wrote)',
      call: async (a) => [
        'GET',
        `/v1/search?q=Item&brains=mx${(await shownSession(a)) ? `&session=${await shownSession(a)}` : ''}`,
      ],
      want: {
        curator: 200,
        contributor: 200,
        reader: 200,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 200,
      },
    },
    {
      what: 'POST summary with the three lists (its own session; else one of Cole’s)',
      call: async (a) => [
        'POST',
        `/v1/sessions/${(await shownSession(a)) ?? otherSession}/summary`,
        {
          content: 'Done.',
          learnings: [{ title: `Lesson of ${a}`, content: `What ${a} learned.` }],
          used: [item],
          misleading: [],
        },
      ],
      want: {
        curator: 201,
        contributor: 201,
        reader: 404,
        outsider: 404,
        admin: 404,
        revoked: 401,
        short: 404,
      },
    },
    {
      what: 'POST ratings (useful, on what its session was shown)',
      call: async (a) => [
        'POST',
        '/v1/brains/mx/ratings',
        { item, verdict: 'useful', ...((await shownSession(a)) ? { session: await shownSession(a) } : {}) },
      ],
      want: {
        curator: 201,
        contributor: 201,
        reader: 403,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 403,
      },
    },
    {
      what: 'GET items/:id/evidence',
      call: async () => ['GET', `/v1/brains/mx/items/${item}/evidence`],
      want: {
        curator: 200,
        contributor: 200,
        reader: 200,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 200,
      },
    },
    {
      what: 'GET memory/health',
      call: async () => ['GET', '/v1/brains/mx/memory/health'],
      want: {
        curator: 200,
        contributor: 403,
        reader: 403,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 403,
      },
    },
    {
      what: 'POST entries with used',
      call: async () => [
        'POST',
        '/v1/brains/mx/entries',
        { type: 'note', title: 'N', content: 'With used.', used: [item] },
      ],
      want: {
        curator: 201,
        contributor: 201,
        reader: 403,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 403,
      },
    },
    {
      what: 'POST sessions with work',
      call: async () => ['POST', '/v1/brains/mx/sessions', { purpose: 'w', work: 'task' }],
      want: {
        curator: 201,
        contributor: 201,
        reader: 403,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 403,
      },
    },
    {
      what: 'GET context with session (one of its own, where it has one)',
      call: async (a) => [
        'GET',
        `/v1/brains/mx/context${(await shownSession(a)) ? `?session=${await shownSession(a)}` : ''}`,
      ],
      want: {
        curator: 200,
        contributor: 200,
        reader: 200,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 200,
      },
    },
    {
      what: 'GET trail',
      call: async () => ['GET', '/v1/brains/mx/trail'],
      want: {
        curator: 200,
        contributor: 200,
        reader: 200,
        outsider: NOT,
        admin: NOT,
        revoked: 401,
        short: 200,
      },
    },
  ]

  for (const op of API) {
    it(`API: ${op.what}`, async () => {
      const got: Record<string, number> = {}
      for (const a of ACTORS) {
        const [m, p, b] = await op.call(a)
        const r = await w.call(key[a], m, p, b)
        got[a] = r.status
        // Not a member: the very bytes of a brain that does not exist.
        if (r.status === 404 && p.includes('/brains/mx/') && (a === 'outsider' || a === 'admin'))
          assert.equal(r.text, await missing(key[a], m, p, b), `${op.what}: ${a}`)
      }
      assert.deepEqual(got, op.want)
    })
  }

  it('API traps: a session of another account is not found; so is an item of another brain', async () => {
    const cur = key.curator
    for (const [m, p, b] of [
      ['GET', `/v1/brains/mx/context?session=${otherSession}`],
      ['GET', `/v1/entries/${item}?session=${otherSession}`],
      ['POST', '/v1/brains/mx/ratings', { item, verdict: 'useful', session: otherSession }],
      [
        'POST',
        '/v1/brains/mx/entries',
        { type: 'note', title: 'X', content: 'X.', sessionId: otherSession, used: [] },
      ],
      ['POST', `/v1/sessions/${otherSession}/summary`, { content: 'Not mine.', used: [] }],
    ] as [string, string, Json?][]) {
      const r = await w.call(cur, m, p, b)
      assert.equal(r.status, 404, `${m} ${p}: ${r.text}`)
    }
    assert.equal((await w.call(cur, 'GET', `/v1/brains/mx/items/${foreign}/evidence`)).status, 404)
    const s = await shownSession('curator')
    const r = await w.call(cur, 'POST', '/v1/brains/mx/ratings', {
      item: foreign,
      verdict: 'useful',
      session: s,
    })
    assert.equal((r.body.error as Json)?.code, 'not_shown')
  })

  it('API: keys/short with run and work is for a service main key only', async () => {
    const svcMain = (await w.db.one<{ id: string }>("SELECT id FROM accounts WHERE name = 'Fab'"))?.id
    assert.ok(svcMain)
    for (const a of ACTORS) {
      const r = await w.call(key[a], 'POST', '/v1/keys/short', {
        writeBrain: 'mx',
        ttlMinutes: 10,
        ref: 'r9',
        run: 'r9',
        work: 'compile',
      })
      assert.ok([401, 403, 404].includes(r.status), `${a}: ${r.status}`)
    }
  })

  // The same through MCP: the outcome, as its code.
  const MCP: { tool: string; args: (a: Actor) => Promise<Json>; want: Record<Actor, string> }[] = [
    // Round 3 (H-4): the same reads tied to a session of Cole's, and the close with the lists.
    {
      tool: 'brain_page',
      args: async () => ({ brain: 'mx', address: 'runbook', session: otherSession }),
      want: {
        curator: 'not_found',
        contributor: 'ok',
        reader: 'not_found',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'not_found',
      },
    },
    {
      tool: 'mem_context',
      args: async () => ({ brain: 'mx', session: otherSession }),
      want: {
        curator: 'not_found',
        contributor: 'ok',
        reader: 'not_found',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'not_found',
      },
    },
    {
      tool: 'mem_session_summary',
      args: async (a) => ({
        session: (await shownSession(a)) ?? otherSession,
        content: 'Done by MCP.',
        learnings: [{ title: `MCP lesson of ${a}`, content: `What ${a} learned by MCP.` }],
        used: [],
        misleading: [],
      }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'not_found',
        outsider: 'not_found',
        admin: 'not_found',
        revoked: 'http_401',
        short: 'not_found',
      },
    },
    {
      tool: 'mem_rate',
      args: async (a) => ({
        brain: 'mx',
        item,
        verdict: 'useful',
        ...((await shownSession(a)) ? { session: await shownSession(a) } : {}),
      }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'forbidden',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'forbidden',
      },
    },
    {
      tool: 'mem_save',
      args: async () => ({ brain: 'mx', type: 'note', title: 'M', content: 'By MCP.', used: [item] }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'forbidden',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'forbidden',
      },
    },
    {
      tool: 'mem_session_start',
      args: async () => ({ brain: 'mx', purpose: 'by MCP' }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'forbidden',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'forbidden',
      },
    },
    {
      tool: 'mem_context',
      args: async () => ({ brain: 'mx' }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'ok',
        outsider: 'brain_not_found',
        admin: 'brain_not_found',
        revoked: 'http_401',
        short: 'ok',
      },
    },
    {
      tool: 'mem_get',
      args: async () => ({ id: item }),
      want: {
        curator: 'ok',
        contributor: 'ok',
        reader: 'ok',
        outsider: 'not_found',
        admin: 'not_found',
        revoked: 'http_401',
        short: 'ok',
      },
    },
  ]
  for (const op of MCP) {
    it(`MCP: ${op.tool}`, async () => {
      const got: Record<string, string> = {}
      for (const a of ACTORS) got[a] = await mcp(key[a], op.tool, await op.args(a))
      assert.deepEqual(got, op.want)
    })
  }

  it('MCP traps: a session of another account is not found, for reads and for closing', async () => {
    assert.equal(await mcp(key.curator, 'mem_context', { brain: 'mx', session: otherSession }), 'not_found')
    assert.equal(
      await mcp(key.curator, 'mem_session_summary', { session: otherSession, content: 'x', used: [] }),
      'not_found',
    )
    assert.equal(
      await mcp(key.curator, 'mem_rate', { brain: 'mx', item, verdict: 'useful', session: otherSession }),
      'not_found',
    )
  })
})
