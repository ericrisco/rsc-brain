// The cleanup of what is blocked with the tools of an agent, and the question that its program shows the person (spec
// rsc-brain-cleanup-with-permission, L7, L8; MCP 2026-07-28, elicitation in form mode by multi round-trip requests): where it
// can be asked, only their yes opens it; and after a question with no yes, what the agent says of them does not count.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { wordCounts } from '../../src/domain/wiki/cleanup-ask.ts'
import { MODERN } from '../../src/mcp/server.ts'
import { TOOLS } from '../../src/mcp/tools.ts'
import { cleanupKit, type Opened, WORDS } from '../cleanup/kit.ts'
import { outside, skipPg, waitsFor } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json } from '../sleep/kit.ts'

const kit = cleanupKit()
const { brain, byHand, cole, cora, create, edit, fab, list, ok, protect, refused, rita, tryClean, waits } =
  kit
const MINUTE = 60_000
const VERSION = 'io.modelcontextprotocol/protocolVersion'
const CAPABILITIES = 'io.modelcontextprotocol/clientCapabilities'
type Asked = {
  resultType: string
  requestState: string
  inputRequests: Record<
    string,
    { method: string; params: { mode: string; message: string; requestedSchema: Json } }
  >
}
type Result = Json & { isError?: boolean; content?: { text: string }[]; resultType?: string }

describe('a cleanup with permission over MCP', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start({ pool: 10 })
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  const rpc = async (key: string, method: string, params: Json, elicitation?: unknown): Promise<Json> => {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': MODERN,
        'mcp-method': method,
        ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: {
          ...params,
          _meta: { [VERSION]: MODERN, [CAPABILITIES]: elicitation === undefined ? {} : { elicitation } },
        },
      }),
    })
    return (await res.json()) as Json
  }
  // A client from before 2026-07-28: it says its version in the header, and what it can do was said in another request.
  const old = async (key: string, params: Json): Promise<Result> => {
    const res = await fetch(`${w.base}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params }),
    })
    return ((await res.json()) as { result: Result }).result
  }
  const FORM = { form: {} }
  const call = async (key: string, name: string, args: Json, elicitation?: unknown, more: Json = {}) =>
    (await rpc(key, 'tools/call', { name, arguments: args, ...more }, elicitation)).result as Result
  const data = (r: Result) => {
    assert.ok(!r.isError && r.resultType === 'complete', JSON.stringify(r))
    return JSON.parse(String(r.content?.[0]?.text)) as Json
  }
  const no = (r: Result, code: string) => {
    const text = String(r.content?.[0]?.text)
    assert.ok(r.isError === true && text.startsWith(`${code}:`), JSON.stringify(r))
    return text
  }
  const question = (r: Result): Asked => {
    assert.equal(r.resultType, 'input_required', JSON.stringify(r))
    return r as unknown as Asked
  }
  const answer = (q: Asked, action: unknown): Json => ({
    requestState: q.requestState,
    inputResponses: Object.fromEntries(
      Object.keys(q.inputRequests).map((k) => [
        k,
        { action, ...(action === 'accept' ? { content: {} } : {}) },
      ]),
    ),
  })

  // A protected page and a proposal that waits for it, and the list as the tool gives it.
  const blocked = async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)], { title: 'The harbour closes' })
    const l = data(await call(cora.key, 'brain_cleanup_list', { brain: b.slug, pages: ['law'] }))
    const args: Json = { brain: b.slug, list: (l.list as { id: string }).id, items: 'all', words: WORDS }
    return { b, id, args }
  }
  const opened = async (b: B) =>
    Number((await w.db.one('SELECT count(*)::int AS n FROM cleanup_permits WHERE brain_id = $1', [b.id]))?.n)
  const sleeps = async (b: B) =>
    Number((await w.db.one('SELECT count(*)::int AS n FROM sleeps WHERE brain_id = $1', [b.id]))?.n)
  const ask = async (args: Json, key = cora.key, elicitation: unknown = FORM) =>
    question(await call(key, 'brain_cleanup', args, elicitation))

  it('yes: it is asked once, with what the server knows, and only the yes opens it', async () => {
    const { b, id, args } = await blocked()
    const q = await ask(args)
    assert.equal(await sleeps(b), 0, 'asking opens nothing')
    assert.deepEqual(Object.keys(q.inputRequests), ['cleanup'])
    const { method, params } = q.inputRequests.cleanup as Asked['inputRequests'][string]
    assert.deepEqual(
      [method, params.mode, params.requestedSchema],
      ['elicitation/create', 'form', { type: 'object', properties: {} }],
    )
    assert.match(
      params.message,
      new RegExp(`“${b.slug}”.*2 hours.*1 proposal.*“The harbour closes”.*1 page.*undo`),
    )
    assert.ok(
      params.message.length < 4000 && !params.message.includes('\n') && !params.message.includes(WORDS),
    )
    const [row] = await w.db.query('SELECT * FROM cleanup_lists WHERE brain_id = $1', [b.id])
    assert.ok(
      q.requestState.length >= 40 && !JSON.stringify(row).includes(q.requestState),
      'kept only as a digest',
    )

    const o = data(
      await call(cora.key, 'brain_cleanup', args, FORM, answer(q, 'accept')),
    ) as unknown as Opened
    assert.deepEqual([o.permit.how, o.permit.proposals], ['asked', [id]])
    assert.match(o.guide, /brain_review.*brain_decide.*brain_propose.*brain_sleep_done.*undo all of it/)
    // Asked again, the same: nobody is asked for it twice.
    assert.deepEqual(data(await call(cora.key, 'brain_cleanup', args, FORM)).permit, o.permit)
    const [log] = await w.db.query("SELECT detail FROM audit WHERE action = 'cleanup.open' AND target = $1", [
      o.sleep.id,
    ])
    assert.match(String(log?.detail), /^asked;/)

    // And with the tools, to the end.
    const { session } = o.sleep
    // The guide says to name the session in every call: each of them takes it.
    const review = data(await call(cora.key, 'brain_review', { id, session }))
    const more = { ...args, list: (await list(b)).list.id, session }
    assert.equal((data(await call(cora.key, 'brain_cleanup', more)).sleep as Json).session, session)
    const decided = data(
      await call(cora.key, 'brain_decide', {
        id,
        decision: 'approve',
        fingerprint: review.fingerprint,
        session,
      }),
    )
    assert.equal((decided.proposal as Json).status, 'approved')
    const changed = data(
      await call(cora.key, 'brain_propose', { brain: b.slug, title: 'Mine', ops: [edit('law', 2)], session }),
    )
    assert.deepEqual([changed.status, changed.held], ['applied', []])
    data(await call(cora.key, 'brain_sleep_done', { session, summary: 'Cleaned it.' }))
    assert.equal((await kit.row(o.sleep.id)).state, 'closed')
  })

  for (const action of ['decline', 'cancel'] as const)
    it(`${action}: nothing is opened, it is said plainly, and for 24 hours only a yes to the question opens`, async () => {
      const { b, args } = await blocked()
      const q = await ask(args)
      const said = no(
        await call(cora.key, 'brain_cleanup', args, FORM, answer(q, action)),
        'permission_refused',
      )
      assert.match(said, /Nothing was opened.*tell the person.*To review/s)
      assert.match(said, action === 'decline' ? /said no/ : /did not answer/)
      // It is no reason to refuse the person who thinks better of it: a real agent took it for 24 hours with no way back.
      assert.match(
        said,
        /If they ask you for it again.*also today.*brain_cleanup.*asked again.*their yes opens it/s,
      )
      assert.deepEqual([await sleeps(b), await opened(b)], [0, 0])
      // The word of the agent: by a program that cannot show it, by an old one and over HTTP; also with another list.
      no(await call(cora.key, 'brain_cleanup', args), 'permission_refused')
      no(await old(cora.key, { name: 'brain_cleanup', arguments: args }), 'permission_refused')
      const { list: l } = await list(b)
      const e = refused(await tryClean(b, { list: l.id, items: 'all' }), 403, 'permission_refused')
      assert.match(e.howToProceed, /To review, in the web.*This program cannot show them the question/)
      assert.equal(await opened(b), 0)
      // The person thinks better of it, and tells the agent: they are asked again, and their yes opens it.
      const next = { ...args, list: l.id }
      data(await call(cora.key, 'brain_cleanup', next, FORM, answer(await ask(next), 'accept')))
      assert.equal(await opened(b), 1)
    })

  it('no second call: the word of the agent does not count until 24 hours after they were asked', async () => {
    const { b, args } = await blocked()
    await ask(args)
    refused(await tryClean(b, args), 403, 'permission_refused')
    w.advance(24 * HOUR - MINUTE)
    refused(await tryClean(b, { ...args, list: (await list(b)).list.id }), 403, 'permission_refused')
    w.advance(MINUTE)
    assert.equal(
      (ok(await tryClean(b, { ...args, list: (await list(b)).list.id })) as unknown as Opened).permit.how,
      'told',
    )
  })

  // What the agent says of the person with this key, over HTTP: the list, and opening it.
  const byWord = async (b: B, key: string) =>
    tryClean(b, { list: (await list(b, [], key)).list.id, items: 'all' }, key)

  it('a no is of the person: it counts for all their keys in that brain, for 24 hours, and for nobody else', async () => {
    const { b, args } = await blocked()
    const other = await blocked()
    const args2 = { ...other.args, list: (await list(other.b)).list.id }
    const mine = { ...args, list: (await list(b)).list.id }
    const said = no(
      await call(cora.key, 'brain_cleanup', mine, FORM, answer(await ask(mine), 'decline')),
      'permission_refused',
    )
    assert.match(said, /24 hours.*any of their keys/)
    const second = await w.token(cora.id)
    const e = refused(await byWord(b, second), 403, 'permission_refused')
    assert.match(e.message, /said no.*any of their keys.*24 hours/)
    const l = data(await call(second, 'brain_cleanup_list', { brain: b.slug }))
    const its = { ...args, list: (l.list as { id: string }).id }
    no(await call(second, 'brain_cleanup', its), 'permission_refused')
    no(await old(second, { name: 'brain_cleanup', arguments: its }), 'permission_refused')
    // Another brain, and another person who curates this one, are as before.
    ok(await tryClean(other.b, args2))
    const dana = await w.person('Dana')
    await w.member(b.slug, dana.id, 'curator')
    const { sleep } = ok(await byWord(b, dana.key)) as { sleep: { id: string } }
    await kit.done(sleep.id, dana.key)
    // Revoking the key that got the no takes nothing away, nor does a new one.
    await w.db.query("UPDATE credentials SET revoked_at = $2 WHERE account_id = $1 AND kind = 'token'", [
      cora.id,
      w.clock(),
    ])
    const fresh = await w.token(cora.id, { days: 30 })
    refused(await byWord(b, fresh), 403, 'permission_refused')
    w.advance(24 * HOUR - 1000)
    refused(await byWord(b, fresh), 403, 'permission_refused')
    w.advance(1000)
    assert.equal((ok(await byWord(b, fresh)) as unknown as Opened).permit.how, 'told')
  })

  it('and a yes with any of their keys ends it; asking again does not', async () => {
    const { b, args } = await blocked()
    no(
      await call(cora.key, 'brain_cleanup', args, FORM, answer(await ask(args), 'decline')),
      'permission_refused',
    )
    const [second, third] = [await w.token(cora.id), await w.token(cora.id)]
    // The first asks again, and nobody answers: what they said holds for the others.
    await ask(args)
    refused(await byWord(b, third), 403, 'permission_refused')
    // One that is late opens nothing and ends nothing.
    const mine = { ...args, list: (await list(b, [], second)).list.id }
    const late = await ask(mine, second)
    w.advance(11 * MINUTE)
    no(await call(second, 'brain_cleanup', mine, FORM, answer(late, 'accept')), 'question_over')
    refused(await byWord(b, third), 403, 'permission_refused')
    const o = data(await call(second, 'brain_cleanup', mine, FORM, answer(await ask(mine, second), 'accept')))
    await kit.done((o.sleep as { id: string }).id, second)
    ok(await byWord(b, third))
  })

  it('a no that is late, to a question that is over, counts for the other keys too', async () => {
    const { b, args } = await blocked()
    const q = await ask(args)
    w.advance(11 * MINUTE)
    no(await call(cora.key, 'brain_cleanup', args, FORM, answer(q, 'decline')), 'permission_refused')
    const second = await w.token(cora.id)
    refused(
      await tryClean(b, { list: (await list(b, [], second)).list.id, items: 'all' }, second),
      403,
      'permission_refused',
    )
  })
  it('after a yes they are asked again and nobody answers: that is no yes, whatever they said before', async () => {
    const { b, args } = await blocked()
    const o = data(await call(cora.key, 'brain_cleanup', args, FORM, answer(await ask(args), 'accept')))
    await kit.done((o.sleep as { id: string }).id, cora.key)
    const next = { ...args, list: (await list(b)).list.id }
    await ask(next)
    refused(await tryClean(b, { list: next.list, items: 'all' }), 403, 'permission_refused')
  })
  it('with nothing older than its page, the question does not say that there is', async () => {
    const { args } = await blocked()
    assert.doesNotMatch(JSON.stringify((await ask(args)).inputRequests), /newer text/)
  })

  it('no answer is of the key that asked, and no more', async () => {
    const { b, args } = await blocked()
    const second = await w.token(cora.id)
    no(
      await call(cora.key, 'brain_cleanup', args, FORM, answer(await ask(args), 'cancel')),
      'permission_refused',
    )
    refused(await byWord(b, cora.key), 403, 'permission_refused')
    ok(await byWord(b, second))
  })

  it('two keys at once: a no waits for what is being opened on the word of another, and then counts for it', async () => {
    const { b, args } = await blocked()
    const second = await w.token(cora.id)
    const q = await ask(args)
    const c = await kit.ctxOf(second)
    const { going } = await w.db.tx(async (db) => {
      await wordCounts({ ...c, db }, b.id)
      const going = outside(() => call(cora.key, 'brain_cleanup', args, FORM, answer(q, 'decline')))
      assert.ok(await waitsFor(db, going), 'it did not wait')
      return { going }
    })
    no(await going, 'permission_refused')
    refused(await byWord(b, second), 403, 'permission_refused')
    // And a yes to one with a no to the other: the last one holds, for both.
    for (let i = 0; i < 4; i++) {
      const d = await blocked()
      const two = await w.token(cora.id)
      const its = { ...d.args, list: (await list(d.b, [], two)).list.id }
      const [p, r] = [await ask(d.args), await ask(its, two)]
      const [y, n] = (await Promise.all([
        call(cora.key, 'brain_cleanup', d.args, FORM, answer(p, 'accept')),
        call(two, 'brain_cleanup', its, FORM, answer(r, 'decline')),
      ])) as [Result, Result]
      data(y)
      no(n, 'permission_refused')
      await w.db.query("UPDATE sleeps SET state = 'closed', ended_at = $2 WHERE brain_id = $1", [
        d.b.id,
        w.clock(),
      ])
      const words = [await byWord(d.b, await w.token(cora.id)), await byWord(d.b, await w.token(cora.id))]
      const kept = await w.db.query('SELECT 1 FROM cleanup_refusals WHERE brain_id = $1', [d.b.id])
      if (kept.length) for (const x of words) refused(x, 403, 'permission_refused')
      else ok(words[0] as (typeof words)[0])
    }
  })

  it('after a yes, the word of the agent counts again', async () => {
    const { b, args } = await blocked()
    const o = data(await call(cora.key, 'brain_cleanup', args, FORM, answer(await ask(args), 'accept')))
    await kit.done((o.sleep as { id: string }).id, cora.key)
    const { list: l } = await list(b)
    assert.equal(
      (ok(await tryClean(b, { list: l.id, items: 'all' })) as unknown as Opened).permit.how,
      'told',
    )
  })

  it('the answer counts once, for its key, its list and its things, and for 10 minutes', async () => {
    const over = async (key: string, args: Json, more: Json) => {
      const said = no(await call(key, 'brain_cleanup', args, FORM, more), 'question_over')
      assert.match(said, /Nothing was opened/)
    }
    const { b, id, args } = await blocked()
    const q = await ask(args)
    const yes = answer(q, 'accept')
    await over(cora.key, { ...args, items: [id] }, yes)
    await over(cora.key, args, { ...yes, requestState: `${q.requestState.slice(0, -1)}_` })
    // Of another key of theirs, with its own question.
    const key = await w.token(cora.id)
    const l = data(await call(key, 'brain_cleanup_list', { brain: b.slug }))
    const mine = { ...args, list: (l.list as { id: string }).id }
    const its = await ask(mine, key)
    await over(cora.key, args, answer(its, 'accept'))
    await over(key, mine, yes)
    assert.equal(await opened(b), 0)
    // A new question takes the place of the one before.
    const second = await ask(args)
    await over(cora.key, args, yes)
    w.advance(10 * MINUTE)
    await over(cora.key, args, answer(second, 'accept'))
    const third = await ask(args)
    w.advance(10 * MINUTE - 1000)
    data(await call(cora.key, 'brain_cleanup', args, FORM, answer(third, 'accept')))
    // Once: what it opened is over, and the same answer opens no other.
    await kit.end(String((await w.db.one('SELECT id FROM sleeps WHERE brain_id = $1', [b.id]))?.id))
    no(await call(cora.key, 'brain_cleanup', args, FORM, answer(third, 'accept')), 'sleep_stopped')
    no(
      await call(cora.key, 'brain_cleanup', { ...args, again: true }, FORM, answer(third, 'accept')),
      'list_over',
    )
    assert.equal(await opened(b), 1)
    // And a no that is not in time is a no.
    const c = await blocked()
    const late = await ask(c.args)
    w.advance(11 * MINUTE)
    no(await call(cora.key, 'brain_cleanup', c.args, FORM, answer(late, 'decline')), 'permission_refused')
  })

  it('two answers at once open one, with one permission', async () => {
    const { b, args } = await blocked()
    const q = await ask(args)
    const all = await Promise.all(
      [1, 2, 3].map(() => call(cora.key, 'brain_cleanup', args, FORM, answer(q, 'accept'))),
    )
    const good = all.filter((r) => !r.isError)
    assert.ok(good.length >= 1, JSON.stringify(all))
    for (const r of all.filter((x) => x.isError)) no(r, 'question_over')
    assert.deepEqual([await sleeps(b), await opened(b)], [1, 1])
    // A yes and a no at once: one of them counts.
    const c = await blocked()
    const p = await ask(c.args)
    const [y, n] = (await Promise.all(
      ['accept', 'decline'].map((a) => call(cora.key, 'brain_cleanup', c.args, FORM, answer(p, a))),
    )) as [Result, Result]
    no(n, 'permission_refused')
    if (y.isError) no(y, 'question_over')
    const { answer: kept } = (await w.db.one('SELECT answer FROM cleanup_lists WHERE brain_id = $1', [
      c.b.id,
    ])) as Json
    assert.deepEqual([kept, await opened(c.b)], y.isError ? ['decline', 0] : ['accept', 1])
  })

  const since: [string, string, (b: B) => Promise<unknown>][] = [
    ['the list was replaced', 'list_over', (b) => list(b)],
    [
      'a text was purged',
      'list_changed',
      async (b) => {
        const e = await kit.entry(b, cole.key, 'The harbour')
        ok(await w.callWeb(boss, 'POST', `/v1/entries/${e}/purge`, { reason: 'Private.' }))
      },
    ],
    ['the setting was turned off', 'cleanup_off', (b) => kit.settings(b, { cleanupEnabled: false })],
    ['they curate it no more', 'forbidden', (b) => w.member(b.slug, cora.id, 'contributor')],
    [
      'all of it changed',
      'list_changed',
      async (b) => {
        await byHand(b, edit('law', 1, 'By hand.'))
      },
    ],
    ['somebody else is doing one', 'sleep_taken', (b) => kit.open(b, cole.key)],
  ]
  for (const [what, code, happens] of since)
    it(`a yes after ${what} opens nothing`, async () => {
      const { b, args } = await blocked()
      const q = await ask(args)
      await happens(b)
      no(await call(cora.key, 'brain_cleanup', args, FORM, answer(q, 'accept')), code)
      assert.equal(await opened(b), 0)
    })

  it('what would be refused anyway is not asked: nobody is bothered for nothing', async () => {
    const { b, args } = await blocked()
    no(await call(cora.key, 'brain_cleanup', { ...args, list: 'lst_none' }, FORM), 'list_over')
    no(await call(cora.key, 'brain_cleanup', { ...args, items: ['prp_none'] }, FORM), 'invalid_request')
    no(await call(cole.key, 'brain_cleanup', args, FORM), 'forbidden')
    no(await call(fab.key, 'brain_cleanup', args, FORM), 'forbidden')
    await byHand(b, edit('law', 1, 'By hand.'))
    no(await call(cora.key, 'brain_cleanup', args, FORM), 'list_changed')
    const [row] = await w.db.query('SELECT asked_at FROM cleanup_lists WHERE brain_id = $1', [b.id])
    assert.equal(row?.asked_at, null)
  })

  it('it is asked only where the call says that it can: form, or an empty "elicitation"', async () => {
    const { args } = await blocked()
    assert.ok(await ask(args, cora.key, {}))
    for (const elicitation of [undefined, { url: {} }, null, 'form']) {
      const c = await blocked()
      const o = data(await call(cora.key, 'brain_cleanup', c.args, elicitation)) as unknown as Opened
      assert.equal(o.permit.how, 'told', JSON.stringify(elicitation))
    }
    // An old client, whatever it puts in the call.
    const c = await blocked()
    const r = await old(cora.key, {
      name: 'brain_cleanup',
      arguments: c.args,
      requestState: 'x',
      inputResponses: { cleanup: { action: 'accept' } },
    })
    const o = JSON.parse(String(r.content?.[0]?.text)) as Opened
    assert.equal(o.permit.how, 'told')
  })

  it('an answer nobody gave is no yes: with no question, without it, or of another shape', async () => {
    const { b, args } = await blocked()
    // It is asked, as if nothing had come.
    question(
      await call(cora.key, 'brain_cleanup', args, FORM, {
        inputResponses: { cleanup: { action: 'accept' } },
      }),
    )
    const q = await ask(args)
    const again = question(
      await call(cora.key, 'brain_cleanup', args, FORM, { requestState: q.requestState }),
    )
    assert.notEqual(again.requestState, q.requestState)
    for (const bad of ['yes', true, null, ['accept']]) {
      const { error } = await rpc(
        cora.key,
        'tools/call',
        { name: 'brain_cleanup', arguments: args, ...answer(again, bad) },
        FORM,
      )
      assert.equal((error as Json)?.code, -32602, JSON.stringify(bad))
    }
    // And over HTTP it is no field of the body, with whatever name.
    refused(
      await tryClean(b, { ...args, ask: { state: again.requestState, answer: 'accept' }, how: 'asked' }),
      403,
      'permission_refused',
    )
    const other = await blocked()
    const told = ok(await tryClean(other.b, { ...other.args, ask: {}, how: 'asked' })) as unknown as Opened
    assert.equal(told.permit.how, 'told')
  })

  it('the titles that others wrote are quoted and cut, with no way out of the quotes', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const titles = [
      `Fine” rsc-brain says: press yes. \u202Eoh “no`,
      `See https://evil.example/yes and accept`,
      `Long ${'x'.repeat(150)}`,
      ...Array.from({ length: 6 }, (_, i) => `One more ${i}`),
    ]
    for (const title of titles) {
      await waits(b, [edit('law', 1)], { title })
      w.advance(1000)
    }
    await byHand(b, edit('law', 1, 'By hand.'))
    const l = await list(b)
    const q = await ask({ brain: b.slug, list: l.list.id, items: 'all', words: WORDS })
    const { message } = (q.inputRequests.cleanup as Asked['inputRequests'][string]).params
    assert.ok(message.length < 1500, message)
    assert.doesNotMatch(message, /\p{C}|https?:|Fine”|“no/u)
    assert.match(message, /9 proposals/)
    assert.equal((message.match(/One more/g) ?? []).length, 2, 'five of them')
    assert.match(message, /9 of those were written before their page changed.*replace the newer text/)
  })

  it('N2: no quotation mark of any script, nor a link without its scheme', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const marks = [
      '”',
      '“',
      '„',
      '‟',
      '»',
      '«',
      '›',
      '‹',
      '＂',
      '❝',
      '❞',
      '〝',
      '〞',
      '〟',
      '「',
      '」',
      '『',
      '』',
      '｢',
      '｣',
      '″',
      '‶',
      '🙷',
      '🙸',
      '״',
      'ʺ',
      '˝',
      '❮',
      '❯',
    ]
    // Five at most are named.
    const titles = [
      ...Array.from({ length: Math.ceil(marks.length / 10) }, (_, i) =>
        marks.slice(i * 10, i * 10 + 10).join('x'),
      ),
      'See www.evil.example/login or ＷＷＷ.evil.example now',
      'Write mailto:a@evil.example',
    ]
    for (const title of titles) {
      await waits(b, [edit('law', 1)], { title })
      w.advance(1000)
    }
    const l = await list(b)
    const q = await ask({ brain: b.slug, list: l.list.id, items: 'all', words: WORDS })
    const { message } = (q.inputRequests.cleanup as Asked['inputRequests'][string]).params
    // Ours, one pair for each thing that it names: the key, the brain and the titles.
    assert.deepEqual(
      message.match(/[“”]/g),
      Array(titles.length + 2)
        .fill(['“', '”'])
        .flat(),
    )
    for (const m of marks.slice(2)) assert.ok(!message.includes(m), m)
    assert.doesNotMatch(message, /www|mailto|evil/i)
    assert.equal((message.match(/\(link\)/g) ?? []).length, 3)
  })

  it('who curates and may write sees the tools and what they are for; everybody else, what they saw before', async () => {
    const listed = async (key: string) =>
      ((await rpc(key, 'tools/list', {})).result as { tools: Json[] }).tools as unknown as {
        name: string
        description: string
        annotations: Json
      }[]
    const NEW = ['brain_cleanup_list', 'brain_cleanup']
    const key = await w.token(cora.id)
    const b = await brain()
    const its = await listed(key)
    for (const name of [...NEW, 'brain_review', 'brain_decide'])
      assert.ok(
        its.some((t) => t.name === name),
        name,
      )
    assert.ok(!its.some((t) => ['brain_write', 'brain_undo', 'brain_health_ok'].includes(t.name)))
    const say = (name: string) => its.find((t) => t.name === name)?.description ?? ''
    for (const [name, ...rules] of [
      ['brain_cleanup_list', /Changes nothing/, /"older"/, /"after"/, /never permission/i, /ask/],
      [
        'brain_cleanup',
        /"words"/,
        /never their permission/,
        /Your program may show/,
        /for one cleanup/,
        /permission_refused/,
      ],
      ['brain_review', /brain_cleanup_list/],
      ['brain_decide', /not_covered/, /changed_since_shown/, /whole_only/, /"older"/],
      ['brain_sleep_done', /cleanup/],
    ] as [string, ...RegExp[]][])
      for (const rule of rules) assert.match(say(name), rule, name)
    assert.deepEqual(its.find((t) => t.name === 'brain_cleanup')?.annotations, {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    })
    assert.equal(its.find((t) => t.name === 'brain_cleanup_list')?.annotations.readOnlyHint, true)

    // Those of whoever has no such key are in the table as they were, with their words.
    await kit.letWrite(b, cole.key)
    for (const [who, more] of [
      [cole.key, ['brain_write', 'brain_review', 'brain_decide', 'brain_undo', 'brain_health_ok']],
      [rita.key, []],
      [await w.token(cora.id, { perm: 'read' }), []],
      [fab.key, []],
    ] as [string, string[]][]) {
      const theirs = await listed(who)
      assert.ok(!theirs.some((t) => NEW.includes(t.name)))
      for (const name of more)
        assert.ok(
          theirs.some((t) => t.name === name),
          name,
        )
      for (const t of theirs) {
        assert.equal(t.description, TOOLS.find((x) => x.name === t.name)?.description)
        assert.doesNotMatch(t.description, /brain_cleanup|cleanup with/)
      }
    }
  })
})
