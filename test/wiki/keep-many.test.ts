// Keeping many changes at once (spec web-decidir-brain-factory, B1c): a curator in the web keeps the ones they chose, or
// all that waited when they opened the list; what was decided meanwhile stays as it is, and nobody else may.
import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('keeping many changes at once', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let otto: { id: string; key: string }
  let coraWeb: string
  let coleWeb: string
  let ottoWeb: string
  let n = 0

  const write = async (address = `page-${++n}`, slug = 'many') => {
    const r = await w.call(cole.key, 'POST', `/v1/brains/${slug}/proposals`, {
      title: `About ${address}`,
      ops: [
        {
          op: 'create',
          address,
          type: 'topic',
          title: `Page ${address}`,
          summary: '',
          body: `Text of ${address}.`,
          sources: [{ url: 'https://example.com' }],
          reason: 'New.',
        },
      ],
    })
    assert.ok(r.body.undo, r.text)
    w.advance(1000)
    return { address, change: String(r.body.undo) }
  }
  const edit = async (address: string, baseRevision: number) => {
    const r = await w.call(cole.key, 'POST', '/v1/brains/many/proposals', {
      title: `More about ${address}`,
      ops: [{ op: 'edit', address, baseRevision, body: `Rewritten ${baseRevision}.`, reason: 'Better.' }],
    })
    assert.ok(r.body.undo, r.text)
    w.advance(1000)
    return String(r.body.undo)
  }
  const keep = (body: Json, web = coraWeb, slug = 'many') =>
    w.callWeb(web, 'POST', `/v1/brains/${slug}/wiki/changes/keep`, body)
  const waiting = async (slug = 'many') =>
    ((await w.callWeb(coraWeb, 'GET', `/v1/brains/${slug}/wiki/changes?limit=200`)).body.items as Json[]).map(
      (c) => String(c.id),
    )
  const unreviewed = async (address: string) =>
    ((await w.call(cora.key, 'GET', `/v1/brains/many/pages/${address}`)).body.page as Json).unreviewed
  const now = () => new Date(w.clock().getTime()).toISOString()

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    otto = await w.person('Otto')
    for (const slug of ['many', 'other']) {
      await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: 'Many.' })
      await w.member(slug, cole.id, 'contributor')
    }
    coraWeb = await w.web(cora.id)
    coleWeb = await w.web(cole.id)
    ottoWeb = await w.web(otto.id)
  })
  after(async () => w?.close())
  beforeEach(async () => {
    await w.db.query("UPDATE wiki_changes SET state = 'kept' WHERE state <> 'undone'")
  })

  it('keeps the chosen ones only: they leave the tray and their pages lose the mark', async () => {
    const [a, b, c] = [await write(), await write(), await write()]
    const r = await keep({ ids: [a.change, c.change] })
    assert.equal(r.status, 200, r.text)
    assert.deepEqual(r.body, { kept: 2, left: 0 })
    assert.deepEqual(await waiting(), [b.change])
    assert.deepEqual(
      [await unreviewed(a.address), await unreviewed(b.address), await unreviewed(c.address)],
      [false, true, false],
    )
  })

  it('a page changed twice is reviewed up to the last change kept, whatever the order they are sent in', async () => {
    const a = await write()
    const two = await edit(a.address, 1)
    const three = await edit(a.address, 2)
    await keep({ ids: [two, a.change] })
    assert.equal(await unreviewed(a.address), true, 'the third change still waits')
    await keep({ ids: [three] })
    assert.equal(await unreviewed(a.address), false)
  })

  it('«until» keeps everything that waited then, and what came after still waits', async () => {
    await write()
    await write()
    const opened = now()
    w.advance(1000)
    const late = await write()
    const r = await keep({ until: opened })
    assert.deepEqual(r.body, { kept: 2, left: 0 })
    assert.deepEqual(await waiting(), [late.change])
  })

  it('the list says when it was read, and «since» keeps only what was made from then on', async () => {
    const old = await write()
    w.advance(3_600_000)
    const since = now()
    await write()
    const list = await w.callWeb(coraWeb, 'GET', '/v1/brains/many/wiki/changes')
    assert.equal(list.body.asOf, now())
    const r = await keep({ until: list.body.asOf, since })
    assert.deepEqual(r.body, { kept: 1, left: 0 })
    assert.deepEqual(await waiting(), [old.change])
  })

  it('what was undone or kept meanwhile neither counts nor fails', async () => {
    const [a, b, c] = [await write(), await write(), await write()]
    assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${a.change}/undo`, {})).status, 200)
    assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${b.change}/keep`)).status, 200)
    const r = await keep({ ids: [a.change, b.change, c.change] })
    assert.deepEqual(r.body, { kept: 1, left: 0 })
    const state = async (id: string) =>
      ((await w.callWeb(coraWeb, 'GET', `/v1/wiki/changes/${id}`)).body.change as Json).state
    assert.deepEqual([await state(a.change), await state(c.change)], ['undone', 'kept'])
  })

  it('a change of another brain is not touched, even by a curator of both', async () => {
    const mine = await write()
    const other = await write('elsewhere', 'other')
    const r = await keep({ ids: [mine.change, other.change] })
    assert.deepEqual(r.body, { kept: 1, left: 0 })
    assert.deepEqual(await waiting('other'), [other.change])
  })

  it('only a curator, in the web: a contributor, a key and an outsider are refused, and nothing is kept', async () => {
    const a = await write()
    assert.equal((await keep({ ids: [a.change] }, coleWeb)).status, 403)
    assert.equal((await keep({ ids: [a.change] }, ottoWeb)).status, 404)
    const key = await w.call(cora.key, 'POST', '/v1/brains/many/wiki/changes/keep', { ids: [a.change] })
    assert.equal(key.status, 403)
    assert.equal((key.body.error as Json).code, 'web_only')
    assert.deepEqual(await waiting(), [a.change])
  })

  it('asks for one of the two ways, with a list of a sensible size', async () => {
    for (const body of [{}, { ids: [] }, { ids: ['chg_1'], until: now() }, { until: 'soon' }])
      assert.equal((await keep(body)).status, 400, JSON.stringify(body))
    assert.equal((await keep({ ids: Array.from({ length: 501 }, (_, i) => `chg_${i}`) })).status, 400)
  })

  // Closing review of 0.13.0: rules that held and that no test would have missed.
  const stateOf = async (id: string) =>
    w.db.one<{ state: string; decided_by: string | null; agent_reviewed_by: string | null }>(
      'SELECT state, decided_by, agent_reviewed_by FROM wiki_changes WHERE id = $1',
      [id],
    )
  const keptByAgent = (id: string) =>
    w.db.query(
      `UPDATE wiki_changes SET state = 'kept_by_agent', agent_reviewed_by = $2, agent_reviewed_key = 'Hermes',
              agent_reviewed_reason = 'Read.', agent_reviewed_at = created_at WHERE id = $1`,
      [id, cole.id],
    )

  it('500 at a time, the oldest first, and it says how many are left until none is', async () => {
    const a = await write()
    // 501 more of the same, each a second later.
    await w.db.query(
      `INSERT INTO wiki_changes (id, brain_id, log_id, actor_id, credential_id, created_at, state)
       SELECT 'chg_copy_' || lpad(i::text, 3, '0'), brain_id, log_id, actor_id, credential_id,
              created_at + i * interval '1 second', 'pending_review'
         FROM wiki_changes, generate_series(1, 501) i WHERE id = $1`,
      [a.change],
    )
    w.advance(3_600_000)
    const until = now()
    assert.deepEqual((await keep({ until })).body, { kept: 500, left: 2 })
    assert.deepEqual((await waiting()).sort(), ['chg_copy_500', 'chg_copy_501'])
    assert.deepEqual((await keep({ until })).body, { kept: 2, left: 0 })
    assert.deepEqual((await keep({ until })).body, { kept: 0, left: 0 })
    // As many, by their names.
    await w.db.query("UPDATE wiki_changes SET state = 'pending_review' WHERE id LIKE 'chg_copy_%'")
    const ids = Array.from({ length: 500 }, (_, i) => `chg_copy_${String(i + 1).padStart(3, '0')}`)
    assert.deepEqual((await keep({ ids })).body, { kept: 500, left: 0 })
    await w.db.query("DELETE FROM wiki_changes WHERE id LIKE 'chg_copy_%'")
  })

  it('«everything that waited» is not what an agent kept already; chosen by hand, a person keeps that too', async () => {
    const [byAgent, waits] = [await write(), await write()]
    await keptByAgent(byAgent.change)
    assert.deepEqual((await keep({ until: now() })).body, { kept: 1, left: 0 })
    assert.deepEqual(
      [(await stateOf(byAgent.change))?.state, (await stateOf(waits.change))?.state],
      ['kept_by_agent', 'kept'],
    )
    assert.deepEqual((await keep({ ids: [byAgent.change] })).body, { kept: 1, left: 0 })
    const after = await stateOf(byAgent.change)
    assert.deepEqual([after?.state, after?.decided_by], ['kept', cora.id])
    assert.equal(after?.agent_reviewed_by, cole.id, 'what the agent did stays written')
  })

  it('kept out of order, a page does not go back to unreviewed', async () => {
    const a = await write()
    const two = await edit(a.address, 1)
    await keep({ ids: [two] })
    await keep({ ids: [a.change] })
    assert.equal(await unreviewed(a.address), false)
  })

  it('what an agent had kept over a change that waited counts once that one is kept', async () => {
    const a = await write()
    const two = await edit(a.address, 1)
    await keptByAgent(two)
    const mark = async () =>
      (
        await w.db.one<{ n: number }>('SELECT agent_reviewed_revision AS n FROM pages WHERE address = $1', [
          a.address,
        ])
      )?.n
    assert.equal(Number(await mark()), 0)
    await keep({ ids: [a.change] })
    assert.equal(Number(await mark()), 2)
  })

  it('nothing is decided in an archived brain', async () => {
    const a = await write('shelved', 'other')
    await w.db.query("UPDATE brains SET status = 'archived' WHERE slug = 'other'")
    assert.equal((await keep({ ids: [a.change] }, coraWeb, 'other')).status, 403)
    await w.db.query("UPDATE brains SET status = 'active' WHERE slug = 'other'")
    assert.equal((await stateOf(a.change))?.state, 'pending_review')
  })

  it('it is one line of the audit, with how many', async () => {
    const [a, b] = [await write(), await write()]
    await keep({ ids: [a.change, b.change] })
    const line = await w.db.one<{ detail: string }>(
      "SELECT detail FROM audit WHERE action = 'wiki.keep' ORDER BY at DESC, id DESC LIMIT 1",
    )
    assert.equal(line?.detail, '2 changes at once')
  })
})
