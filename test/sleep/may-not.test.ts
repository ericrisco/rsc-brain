// What a Sleep may not do (spec rsc-brain-sleep, S7; plan §5): write a correction, forget or purge, by whatever way there
// is, over HTTP and over MCP. It is told so, nothing changes, and it leaves the matter for a person. The same key may do it
// in a session of its own work, or once the Sleep is over, as always.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { MODERN } from '../../src/mcp/server.ts'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, ok, refused, entry, propose, edit, cole, cora, fab } = kit

describe('what a Sleep may not do (S7)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  // The answer of a tool: what it gives, or the code of its refusal.
  const tool = async (
    key: string,
    name: string,
    args: Json,
  ): Promise<{ code: string | null; text: string }> => {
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
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args, _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN } },
      }),
    })
    const { result } = (await res.json()) as { result: { isError: boolean; content: { text: string }[] } }
    const text = result.content[0]?.text ?? ''
    return { code: result.isError ? text.slice(0, text.indexOf(':')) : null, text }
  }
  const mayNot = (r: Call) => assert.match(refused(r, 403, 'sleep_may_not').howToProceed, /"left"/)

  // All that a brain says that these would change.
  const whole = async (b: B) =>
    JSON.stringify([
      await w.db.query(
        "SELECT id, type, state, expires_at, title, content FROM entries WHERE brain_id = $1 AND type <> 'summary' ORDER BY id",
        [b.id],
      ),
      await w.db.query('SELECT id, revision, status FROM pages WHERE brain_id = $1 ORDER BY id', [b.id]),
      await w.db.query('SELECT id, status, comment FROM proposals WHERE brain_id = $1 ORDER BY id', [b.id]),
      await w.db.query('SELECT id, state, comment FROM wiki_changes WHERE brain_id = $1 ORDER BY id', [b.id]),
    ])

  // A brain where Cole's key may write to the wiki, with a change to undo and a proposal of two parts that waits.
  const setUp = async () => {
    const b = await brain()
    await kit.pages(b, 3)
    await kit.letWrite(b, cole.key)
    const change = ok(await propose(b, fab.key, [edit('p/0', 1)])).undo as string
    for (const i of [1, 2])
      ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/protection/p/${i}`, { protected: true }))
    const waits = (ok(await propose(b, fab.key, [edit('p/1', 1), edit('p/2', 1)])).proposal as { id: string })
      .id
    const { fingerprint } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${waits}/review`))
    return { b, change, waits, fingerprint: String(fingerprint), note: await entry(b, cole.key, 'Mine') }
  }

  it('S7: over what a topic had, nothing is saved with an expiry date, though it names the session of the Sleep', async () => {
    const b = await brain()
    const topic = { type: 'learning', title: 'Hours', topic: 'hours' }
    const id = await entry(b, cole.key, 'Hours', topic)
    const { sleep } = await open(b, cole.key)
    const save = (o: Json) =>
      w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, { ...topic, content: 'Never mind.', ...o })
    for (const o of [{}, { sessionId: sleep.session }])
      mayNot(await save({ expiresAt: '2099-01-01T00:00:00.000Z', ...o }))
    const now = await w.db.one('SELECT revision, expires_at FROM entries WHERE id = $1', [id])
    assert.deepEqual(now, { revision: 1, expires_at: null })
    // Without the date it is revised, as ever.
    ok(await save({ sessionId: sleep.session }))
  })

  it('S7: it writes no correction, whichever way: the comment of an undo, a return, an approval in part', async () => {
    const { b, change, waits, fingerprint } = await setUp()
    await open(b, cole.key)
    const was = await whole(b)
    const comment = 'It was better before.'
    const [undo, yes, no] = [`/v1/wiki/changes/${change}/undo`, 'approve', 'return'].map((x) =>
      x.startsWith('/') ? x : `/v1/proposals/${waits}/${x}`,
    ) as [string, string, string]
    mayNot(await w.call(cole.key, 'POST', undo, { comment }))
    mayNot(await w.call(cole.key, 'POST', no, { fingerprint, comment }))
    mayNot(await w.call(cole.key, 'POST', yes, { fingerprint, approve: [0], comment }))
    for (const [name, args] of [
      ['brain_undo', { id: change, comment }],
      ['brain_decide', { id: waits, decision: 'return', fingerprint, comment }],
      ['brain_decide', { id: waits, decision: 'approve', approve: [0], fingerprint, comment }],
    ] as const)
      assert.equal((await tool(cole.key, name, args)).code, 'sleep_may_not', name)
    // As ever, an agent saves none.
    const saves = { type: 'correction', title: 'So', content: 'It is so.' }
    refused(await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, saves), 400, 'invalid_request')
    assert.equal(await whole(b), was)
    // What writes none it does: undoing without a comment, and approving all of it.
    ok(await w.call(cole.key, 'POST', undo, {}))
    ok(await w.call(cole.key, 'POST', yes, { fingerprint }))
    assert.deepEqual(
      await w.db.query("SELECT 1 FROM entries WHERE brain_id = $1 AND type = 'correction'", [b.id]),
      [],
    )
  })

  it('S7: nor does a service relay one with the key that does it', async () => {
    const b = await brain()
    await open(b, fab.key)
    const was = await whole(b)
    const relay = (o: Json = {}) =>
      w.call(fab.key, 'POST', `/v1/brains/${b.slug}/corrections/relay`, {
        onBehalf: cora.id,
        title: 'So',
        content: 'It is so.',
        ...o,
      })
    mayNot(await relay())
    assert.equal(await whole(b), was)
    // That of a person’s own work, in another session of the service, is relayed.
    ok(await relay({ sessionId: await kit.session(b, fab.key) }))
  })

  it('S7: it forgets nothing, nor lets anything lapse', async () => {
    const { b, note } = await setUp()
    const topic = { topic: 'port/hours' }
    const kept = await entry(b, cole.key, 'Hours', topic)
    await open(b, cole.key)
    const was = await whole(b)
    const past = '2026-01-01'
    mayNot(await w.call(cole.key, 'POST', `/v1/entries/${note}/forget`, { reason: 'Old.' }))
    mayNot(await w.call(cole.key, 'POST', `/v1/entries/${note}/schedule`, { expiresAt: past }))
    assert.equal((await tool(cole.key, 'mem_forget', { id: note, reason: 'Old.' })).code, 'sleep_may_not')
    // The same date, said when saving over what its topic had.
    const over = { type: 'learning', title: 'Hours', content: 'Never mind.', ...topic, expiresAt: past }
    mayNot(await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/entries`, over))
    assert.equal((await tool(cole.key, 'mem_save', { brain: b.slug, ...over })).code, 'sleep_may_not')
    assert.equal(await whole(b), was)
    // A date to look at it again, taking one off, and a new text for the topic hide nothing.
    ok(await w.call(cole.key, 'POST', `/v1/entries/${note}/schedule`, { reviewAfter: past, expiresAt: null }))
    assert.equal(await entry(b, cole.key, 'Hours', { ...topic, content: 'From nine.' }), kept)
  })

  it('S7: it purges nothing, though the key is of the administration', async () => {
    const boss = await w.person('Ada', { isAdmin: true })
    const { b, note, waits } = await setUp()
    await w.member(b.slug, boss.id, 'contributor')
    await open(b, boss.key)
    const was = await whole(b)
    mayNot(await w.call(boss.key, 'POST', `/v1/entries/${note}/purge`, { reason: 'Private.' }))
    // The text of the wiki no key purges, with a Sleep or without.
    const text = { address: 'p/0', revision: 1, text: ['Text'], reason: 'Private.' }
    refused(await w.call(boss.key, 'POST', `/v1/brains/${b.slug}/wiki/purge`, text), 403, 'web_only')
    refused(
      await w.call(boss.key, 'POST', `/v1/proposals/${waits}/purge`, { reason: 'Private.' }),
      403,
      'web_only',
    )
    assert.equal(await whole(b), was)
    // The person does, in the web, while the Sleep goes on.
    ok(await w.callWeb(await w.web(boss.id), 'POST', `/v1/entries/${note}/purge`, { reason: 'Private.' }))
  })

  it('in another session that it names, or once the Sleep is over, the same key does it as always', async () => {
    const { b, change, note } = await setUp()
    const mine = await kit.session(b, cole.key)
    const { sleep } = await open(b, cole.key)
    const other = await entry(b, cole.key, 'Another', { sessionId: mine })
    ok(await w.call(cole.key, 'POST', `/v1/entries/${note}/forget`, { reason: 'Old.', session: mine }))
    ok(
      await w.call(cole.key, 'POST', `/v1/entries/${other}/schedule`, {
        expiresAt: '2027-01-01',
        session: mine,
      }),
    )
    const undone = ok(
      await w.call(cole.key, 'POST', `/v1/wiki/changes/${change}/undo`, { comment: 'No.', session: mine }),
    )
    assert.match(String(undone.correction), /^ent_/)
    mayNot(await w.call(cole.key, 'POST', `/v1/entries/${other}/forget`, { reason: 'Old.' }))
    await kit.done(sleep.id, cole.key)
    ok(await w.call(cole.key, 'POST', `/v1/entries/${other}/forget`, { reason: 'Old.' }))
    // Nor is one that nobody closed in the way after its 2 hours; naming it, it still is.
    const late = await entry(b, cole.key, 'Late')
    const left = (await open(b, cole.key)).sleep
    w.advance(2 * HOUR)
    mayNot(
      await w.call(cole.key, 'POST', `/v1/entries/${late}/forget`, { reason: 'Old.', session: left.session }),
    )
    ok(await w.call(cole.key, 'POST', `/v1/entries/${late}/forget`, { reason: 'Old.' }))
  })

  it('whoever may not do it anyway is told that, and not that there is a Sleep', async () => {
    const b = await brain()
    const theirs = await entry(b, cora.key, 'Of Cora')
    await open(b, cole.key)
    refused(
      await w.call(cole.key, 'POST', `/v1/entries/${theirs}/forget`, { reason: 'Old.' }),
      403,
      'forbidden',
    )
    refused(
      await w.call(cole.key, 'POST', `/v1/entries/${theirs}/purge`, { reason: 'Old.' }),
      403,
      'forbidden',
    )
  })
})
