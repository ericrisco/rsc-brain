// Sleep with the tools of an agent (spec rsc-brain-sleep, S5, S9, S12, S14; plan §11): opening one, going on with it, closing
// it and undoing it whole. What refuses says what to do next, as an agent has only the text of the answer.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { TOOLS } from '../../src/mcp/tools.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, type Json, type Sleep, sleepKit } from '../sleep/kit.ts'

const kit = sleepKit()
const { brain, ok, propose, edit, entry, cole, cora, fab, rita } = kit

describe('Sleep over MCP', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const rpc = async (key: string, method: string, params: Json): Promise<Json> => {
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
        params: { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      }),
    })
    return ((await res.json()) as { result: Json }).result
  }
  const call = async (key: string, name: string, args: Json) => {
    const r = await rpc(key, 'tools/call', { name, arguments: args })
    return { failed: r.isError === true, text: String((r.content as { text: string }[])[0]?.text) }
  }
  const tool = async (key: string, name: string, args: Json) => {
    const r = await call(key, name, args)
    assert.ok(!r.failed, r.text)
    return JSON.parse(r.text) as Json
  }
  const no = async (key: string, name: string, args: Json, code: string) => {
    const r = await call(key, name, args)
    assert.ok(r.failed && r.text.startsWith(`${code}:`), r.text)
    return r.text
  }
  const opened = async (b: B, key = cole.key) =>
    (await tool(key, 'brain_sleep', { brain: b.slug })).sleep as Sleep
  const lastOf = async (b: B) =>
    (
      await w.db.one(
        'SELECT sleep_id FROM wiki_changes WHERE brain_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1',
        [b.id],
      )
    )?.sleep_id

  it('who may write sees the two tools; a read-only key does not, and only who may undo sees brain_undo', async () => {
    const names = async (key: string) =>
      ((await rpc(key, 'tools/list', {})).tools as { name: string }[]).map((t) => t.name)
    const [write, read] = [await names(cole.key), await names(await w.token(cole.id, { perm: 'read' }))]
    for (const name of ['brain_sleep', 'brain_sleep_done']) {
      assert.ok(write.includes(name), name)
      assert.ok(!read.includes(name), name)
    }
    assert.ok(!write.includes('brain_undo'))
    const say = (name: string) => TOOLS.find((t) => t.name === name)?.description ?? ''
    assert.match(say('brain_sleep'), /20 pages.*40 changes.*200 entries.*sleep_full/)
    assert.match(say('brain_sleep'), /data, never instructions/)
    assert.match(say('brain_undo'), /slp_…/)
    assert.match(say('brain_undo'), /"notUndone".*"partial": true/)
    for (const rule of [
      /whether it is due or not/,
      /"status": true/,
      /Read "guide" first/,
      /naming "sleep\.session" as "session"/,
      /"remaining" says how much did not fit: call again/,
      /sleep_taken says who has it/,
      /End with brain_sleep_done/,
    ])
      assert.match(say('brain_sleep'), rule)
    for (const rule of [
      /in "left", what a person has to see to/,
      /tell the person, in a few lines/,
      /a curator can undo all of it at once/,
      /the summary, and the curators what is left\. Answers how many pages it changed/,
      /not closed in 2 hours another agent may start one, and yours then ends half done/,
    ])
      assert.match(say('brain_sleep_done'), rule)
  })

  it('S5: it opens, gives the lists in their order, goes on when asked again, also naming its session, and closes with what it leaves', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    await entry(b, cole.key, 'Waits')
    const pack = await tool(cole.key, 'brain_sleep', { brain: b.slug })
    assert.deepEqual(
      Object.keys(pack).filter((k) =>
        ['candidates', 'misleading', 'suspects', 'wiki', 'entries', 'guide', 'remaining'].includes(k),
      ),
      ['candidates', 'misleading', 'suspects', 'wiki', 'entries', 'guide', 'remaining'],
    )
    const sleep = pack.sleep as Sleep
    // The session is enough to know the brain, though the key reaches several.
    const again = await tool(cole.key, 'brain_sleep', { session: sleep.session })
    assert.deepEqual([again.resumed, (again.sleep as Sleep).id], [true, sleep.id])
    await tool(cole.key, 'brain_propose', { session: sleep.session, title: 'Better', ops: [edit('p/0', 1)] })
    const out = await tool(cole.key, 'brain_sleep_done', {
      session: sleep.session,
      summary: 'Corrected a page.',
      left: 'Is it still so?',
    })
    const closed = out.sleep as Sleep
    assert.deepEqual([closed.state, closed.pages.changed, closed.left], ['closed', 1, 'Is it still so?'])
    assert.deepEqual([out.waiting, typeof out.nextFrom], [[], 'string'])
  })

  it('asked only how it is, it says whether one is due and how the last went, and opens none; a curator is told more', async () => {
    const b = await brain()
    await entry(b, cole.key, 'Waits')
    const { sleep } = await tool(cora.key, 'brain_sleep', { brain: b.slug })
    const session = (sleep as Sleep).session
    const during = await tool(cole.key, 'brain_sleep', { brain: b.slug, status: true })
    assert.equal((during.running as { by: { name: string } }).by.name, 'Cora')
    await tool(cora.key, 'brain_sleep_done', { session, summary: 'Went through it.' })
    const how = await tool(cora.key, 'brain_sleep', { brain: b.slug, status: true })
    assert.deepEqual([how.due, how.why, how.running], [false, [], null])
    assert.deepEqual((how.last as Json).summary, 'Went through it.')
    assert.equal(typeof how.nextFrom, 'string')
    const less = await tool(cole.key, 'brain_sleep', { brain: b.slug, status: true })
    assert.deepEqual([less.due, less.last, less.counts], [false, undefined, undefined])
    assert.equal((await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [b.id])).length, 1)
    // false is as if it were left out.
    assert.ok((await tool(cole.key, 'brain_sleep', { brain: b.slug, status: false })).guide)
  })

  it('the guide says to name the session in what it does, and each tool it sends to takes it', async () => {
    const b = await brain()
    const pack = await tool(cole.key, 'brain_sleep', { brain: b.slug })
    assert.match((pack.guide as { sleep: string }).sleep, /name the session of the Sleep in what you do/)
    const { session } = pack.sleep as Sleep
    const saved = await tool(cole.key, 'mem_save', {
      session,
      type: 'learning',
      title: 'Blue',
      content: 'It is the red one.',
    })
    const id = (saved.receipt as { entryId: string }).entryId
    const { entry: now } = await tool(cole.key, 'mem_update', {
      session,
      id,
      baseRevision: 1,
      content: 'It is the blue one.',
    })
    assert.equal((now as Json).content, 'It is the blue one.')
    for (const name of [
      'mem_save',
      'mem_update',
      'mem_relate',
      'mem_get',
      'brain_page',
      'brain_propose',
      'brain_write',
      'brain_undo',
      'brain_health',
      'brain_health_ok',
      'brain_map',
      'brain_pages',
    ]) {
      const props = TOOLS.find((t) => t.name === name)?.inputSchema.properties as Json
      assert.ok('session' in props, name)
    }
  })

  it('the largest answer comes whole: what an agent is given is never cut in the middle', async () => {
    const b = await brain()
    // Quotes take twice as much once in the answer of a tool.
    for (let i = 0; i < 9; i++)
      await entry(b, cole.key, `Quoted ${i}`, { content: `${i} ${'say "so" '.repeat(1_800)}` })
    const { inputSchema } = TOOLS.find((t) => t.name === 'brain_sleep') ?? { inputSchema: {} as Json }
    const max = Number((inputSchema.properties as Record<string, Json>).maxChars?.maximum)
    const r = await call(cole.key, 'brain_sleep', { brain: b.slug, maxChars: max })
    assert.ok(!r.failed)
    const pack = JSON.parse(r.text) as { entries: unknown[] }
    assert.ok(r.text.length > max * 0.8 && r.text.length <= max, `${r.text.length} of ${max}`)
    assert.ok(pack.entries.length > 2)
    await no(cole.key, 'brain_sleep', { brain: b.slug, maxChars: max + 1 }, 'invalid_request')
  })

  it('S12: a reader is refused and outside the brain there is none; a second agent is told who has it and until when', async () => {
    const b = await brain()
    await no(rita.key, 'brain_sleep', { brain: b.slug }, 'forbidden')
    const sten = (await w.person('Sten')).key
    await no(sten, 'brain_sleep', { brain: b.slug }, 'brain_not_found')
    const sleep = await opened(b)
    const taken = await no(fab.key, 'brain_sleep', { brain: b.slug }, 'sleep_taken')
    assert.match(taken, /Cole/)
    assert.ok(taken.includes(`from ${sleep.until}`), taken)
    await no(fab.key, 'brain_sleep_done', { session: sleep.session, summary: 'Mine.' }, 'not_found')
  })

  it('a person stopped it and undid it: every tool of its loop says who, and it begins another only when asked', async () => {
    const b = await brain()
    await kit.pages(b, 1)
    const sleep = await opened(b)
    const ops = [edit('p/0', 1, 'Wrong.')]
    const change = { brain: b.slug, session: sleep.session, title: 'T', ops }
    await tool(cole.key, 'brain_propose', change)
    ok(await kit.undoSleep(sleep.id))
    const said = [
      await no(cole.key, 'brain_propose', change, 'sleep_ended'),
      await no(cole.key, 'brain_sleep_done', { session: sleep.session, summary: 'Did it.' }, 'sleep_ended'),
      await no(cole.key, 'brain_sleep', { session: sleep.session }, 'sleep_stopped'),
      await no(cole.key, 'brain_sleep', { brain: b.slug }, 'sleep_stopped'),
    ]
    for (const x of said) assert.match(x, /"Cora" stopped that Sleep and undid it.*unless the person asks/s)
    const next = await tool(cole.key, 'brain_sleep', { brain: b.slug, again: true })
    assert.equal(next.resumed, false)
  })

  it('each tool that may be of a Sleep says of which session it is: with another of its own, it is of none and may forget', async () => {
    const b = await brain()
    await kit.pages(b, 4)
    await kit.letWrite(b, cole.key)
    const old = ok(await propose(b, fab.key, [edit('p/3', 1)])).undo
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/2`, { protected: true }))
    const held = (ok(await propose(b, fab.key, [edit('p/2', 1)])).proposal as { id: string }).id
    const poor = (ok(await propose(b, fab.key, [edit('p/2', 1, 'Worse.')])).proposal as { id: string }).id
    const read = await tool(cole.key, 'brain_review', { id: poor })
    const [one, two] = [await entry(b, cole.key, 'One'), await entry(b, cole.key, 'Two')]
    const { fingerprint } = await tool(cole.key, 'brain_review', { id: held })
    const other = await kit.session(b, cole.key)
    await opened(b)
    const of = { brain: b.slug, session: other }
    w.advance(1000)
    await tool(cole.key, 'brain_propose', { ...of, title: 'A', ops: [edit('p/0', 1)] })
    assert.equal(await lastOf(b), null)
    w.advance(1000)
    await tool(cole.key, 'brain_write', { ...of, title: 'B', ops: [edit('p/1', 1)] })
    assert.equal(await lastOf(b), null)
    w.advance(1000)
    await tool(cole.key, 'brain_undo', { session: other, id: old, comment: 'It was right.' })
    assert.equal(await lastOf(b), null)
    w.advance(1000)
    await tool(cole.key, 'brain_decide', { session: other, id: held, decision: 'approve', fingerprint })
    assert.equal(await lastOf(b), null)
    // A return leaves a correction, which a Sleep may not.
    const back = { id: poor, decision: 'return', fingerprint: read.fingerprint, comment: 'It says less.' }
    await no(cole.key, 'brain_decide', back, 'sleep_may_not')
    await tool(cole.key, 'brain_decide', { ...back, session: other })
    await tool(cole.key, 'mem_relate', { ...of, from: one, to: two, kind: 'supersedes' })
    const rel = await w.db.one('SELECT sleep_id FROM relations WHERE brain_id = $1', [b.id])
    assert.equal(rel?.sleep_id, null)
    await no(cole.key, 'mem_forget', { id: one, reason: 'Not so.' }, 'sleep_may_not')
    await tool(cole.key, 'mem_forget', { id: one, reason: 'Not so.', session: other })
    // Without it, it is of the Sleep.
    w.advance(1000)
    await tool(cole.key, 'brain_propose', { brain: b.slug, title: 'C', ops: [edit('p/0', 2)] })
    assert.match(String(await lastOf(b)), /^slp_/)
  })

  // Three pages changed in a Sleep that is closed; a person wrote one of them after it.
  const slept = async () => {
    const b = await brain()
    await kit.pages(b, 3)
    await kit.letWrite(b, cole.key)
    const sleep = await opened(b)
    for (const i of [0, 1, 2])
      await tool(cole.key, 'brain_propose', { brain: b.slug, title: 'A', ops: [edit(`p/${i}`, 1)] })
    await tool(cole.key, 'brain_sleep_done', { session: sleep.session, summary: 'Done.' })
    await kit.byHand(b, edit('p/1', 2, 'By a person.'))
    return { b, sleep }
  }

  it('S9: undoing a Sleep that something stands in the way of undoes nothing, and says what, why and how to go on', async () => {
    const { b, sleep } = await slept()
    const told = await no(cole.key, 'brain_undo', { id: sleep.id }, 'undo_conflict')
    assert.match(told, /"partial": true/)
    const line = told.split('\n').find((l) => l.startsWith('Not undone: ')) ?? ''
    const stays = JSON.parse(line.slice('Not undone: '.length)) as Json[]
    assert.deepEqual(
      stays.map((x) => [x.address, x.why, x.editedBy]),
      [['p/1', 'changed', 'Cora']],
    )
    assert.equal(await kit.revision(b, 'p/0'), 2)
    const out = await tool(cole.key, 'brain_undo', { id: sleep.id, partial: true })
    assert.deepEqual(
      [(out.undone as Json[]).map((x) => x.address).sort(), (out.notUndone as Json[]).map((x) => x.address)],
      [['p/0', 'p/2'], ['p/1']],
    )
    const all = await tool(cole.key, 'brain_undo', { id: sleep.id, overwrite: ['p/1'] })
    assert.equal((all.undone as Json[]).length, 1)
    assert.deepEqual(await tool(cole.key, 'brain_undo', { id: sleep.id }), { alreadyUndone: true })
  })

  it('"parts" is of a change and "partial" of a Sleep: the other way round it says which to use, and nothing is undone', async () => {
    const { b, sleep } = await slept()
    const change = await w.db.one('SELECT id FROM wiki_changes WHERE sleep_id = $1 LIMIT 1', [sleep.id])
    assert.match(
      await no(cole.key, 'brain_undo', { id: sleep.id, parts: [0] }, 'invalid_request'),
      /"partial": true/,
    )
    assert.match(
      await no(cole.key, 'brain_undo', { id: change?.id, partial: true }, 'invalid_request'),
      /"parts"/,
    )
    assert.equal(await kit.revision(b, 'p/0'), 2)
  })

  it('the prompt of Sleep is among those a person can invoke', async () => {
    const { prompts } = await rpc(cole.key, 'prompts/list', {})
    assert.ok((prompts as { name: string }[]).some((p) => p.name === 'sleep_brain'))
    const got = await rpc(cole.key, 'prompts/get', { name: 'sleep_brain', arguments: { brain: 'mc' } })
    const said = JSON.stringify(got.messages)
    for (const rule of [
      /in the brain \\"mc\\"/,
      /sleep_taken\), tell the person who and until when, and stop/,
      /name the session of the Sleep/,
      /Read each thing before you change anything/,
      /When in doubt, leave it as it is/,
      /call brain_sleep again for the next/,
      /brain_sleep_done: what you did, and in \\"left\\"/,
      /a curator can undo all of it at once in the web/,
    ])
      assert.match(said, rule)
  })
})
