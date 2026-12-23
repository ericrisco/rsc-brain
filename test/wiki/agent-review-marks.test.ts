// Spec rsc-brain-agent-review, CA5 (plan §1 «Qué dice unreviewed»): wherever a page is said to be unreviewed, one an
// agent reviewed says so beside it, and never that a person did: the page (with which key, whose, why and when), the
// map, the list, search, neighbours, the context and the copy a client keeps. A person's look, or a later change, ends it.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
type Marked = { address?: string; unreviewed?: boolean; reviewedByAgent?: boolean }

describe('a page an agent reviewed says so, everywhere (spec rsc-brain-agent-review CA5)', {
  skip: skipPg,
}, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let hermes: { id: string; key: string }
  let coraWeb: string
  let change: string
  let source: string

  const get = async (path: string, key = cole.key) => {
    const r = await w.call(key, 'GET', path)
    assert.equal(r.status, 200, r.text)
    return r.body
  }
  const reading = async (address = 'alpha', key = cole.key) =>
    (await get(`/v1/brains/am/pages/${address}`, key)) as unknown as {
      page: Marked
      agentReview: Json | null
      reviewChange: string | null
    }
  const marks = (x: Marked | undefined) => [x?.unreviewed, x?.reviewedByAgent]
  const stamp = async () => (await get('/v1/brains/am/wiki/index')).stamp
  const keep = async (id: string) => {
    const { fingerprint } = await get(`/v1/wiki/changes/${id}`, hermes.key)
    const r = await w.call(hermes.key, 'POST', `/v1/wiki/changes/${id}/keep`, {
      fingerprint,
      reason: 'It matches its source.',
    })
    assert.equal(r.status, 200, r.text)
  }

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    hermes = await w.service('Hermes')
    await w.call(cora.key, 'POST', '/v1/brains', { slug: 'am', purpose: 'Marks.' })
    await w.member('am', cole.id, 'contributor')
    await w.member('am', hermes.id, 'contributor')
    coraWeb = await w.web(cora.id)
    const k = await w.db.one('SELECT id FROM credentials WHERE account_id = $1', [hermes.id])
    assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/am/wiki/writers/${k?.id}`)).status, 200)
    const e = await w.call(cole.key, 'POST', '/v1/brains/am/entries', {
      type: 'learning',
      title: 'Wombatoid',
      content: 'Wombatoid facts.',
    })
    source = (e.body.receipt as { entryId: string }).entryId
    const page = (address: string, links: Json[] = []) => ({
      op: 'create',
      address,
      type: 'topic',
      title: `Page ${address}`,
      summary: `About ${address}.`,
      body: `Wombatoid ${address}.`,
      sources: [{ entryId: source }],
      links,
      reason: 'From the journal.',
    })
    const p = await w.call(cole.key, 'POST', '/v1/brains/am/proposals', {
      title: 'Alpha',
      ops: [page('alpha')],
    })
    change = String(p.body.undo)
    await w.callWeb(coraWeb, 'POST', '/v1/brains/am/wiki/changes', {
      ...page('beta', [{ kind: 'related', to: 'alpha' }]),
      sources: [],
    })
  })
  after(async () => w.close())

  it('before: unreviewed, by no agent; the stamp of the copy changes when an agent reviews', async () => {
    const r = await reading()
    assert.deepEqual([...marks(r.page), r.agentReview], [true, false, null])
    const was = await stamp()
    w.advance(60_000)
    await keep(change)
    assert.notEqual(await stamp(), was)
  })

  it('the page: which key, whose, why and when; the change only for who may open it', async () => {
    const r = await reading()
    assert.deepEqual(marks(r.page), [true, true], 'no person has seen it')
    assert.deepEqual(r.agentReview, {
      agent: 'Hermes',
      keyName: 'main',
      owner: { id: hermes.id, name: 'Hermes' },
      reason: 'It matches its source.',
      at: w.now.toISOString(),
      change: null,
    })
    assert.equal((await reading('alpha', cora.key)).agentReview?.change, change)
    assert.equal((await reading('alpha', hermes.key)).agentReview?.change, change)
    assert.equal((await reading('alpha', cora.key)).reviewChange, null, 'nothing awaits on it')
    const person = await reading('beta')
    assert.deepEqual([...marks(person.page), person.agentReview], [false, false, null])
  })

  it('the map, the list, search, neighbours and the pages of a copy', async () => {
    const map = (await get('/v1/brains/am/wiki/map')).groups as Array<{ pages: Marked[] }>
    const onMap = (a: string) => map.flatMap((g) => g.pages).find((p) => p.address === a)
    assert.deepEqual(marks(onMap('alpha')), [true, true])
    assert.deepEqual(marks(onMap('beta')), [undefined, undefined], 'said only when so')
    const listed = (await get('/v1/brains/am/wiki/pages?unreviewed=1')).items as Marked[]
    assert.deepEqual(
      listed.map((p) => [p.address, p.reviewedByAgent]),
      [['alpha', true]],
    )
    const nobody = (await get('/v1/brains/am/wiki/pages?unreviewed=nobody')).items as Marked[]
    assert.deepEqual(nobody, [], 'an agent reviewed it: it is not among those nobody has')
    const hits = (await get('/v1/search?q=wombatoid&brains=am&in=pages')).items as Marked[]
    assert.deepEqual(marks(hits.find((h) => h.address === 'alpha')), [true, true])
    assert.deepEqual(marks(hits.find((h) => h.address === 'beta')), [false, false])
    const near = (await get('/v1/brains/am/neighbours?address=beta')).items as Marked[]
    assert.deepEqual(marks(near.find((h) => h.address === 'alpha')), [true, true])
    const check = await w.call(cole.key, 'POST', '/v1/brains/am/wiki/check', {
      ops: [{ op: 'edit', address: 'beta', baseRevision: 1, body: 'Beta.', reason: 'R.' }],
    })
    const around = check.body.neighbours as Marked[]
    assert.deepEqual(marks(around.find((h) => h.address === 'alpha')), [true, true])
    const copy = await w.call(cole.key, 'POST', '/v1/brains/am/wiki/read', { addresses: ['alpha', 'beta'] })
    assert.deepEqual((copy.body.pages as Marked[]).map(marks), [
      [true, true],
      [false, false],
    ])
  })

  it('the context an agent starts with: reviewed=agent, never reviewed=no nor silence', async () => {
    const ctx = await get('/v1/brains/am/context?task=wombatoid')
    assert.match(String(ctx.text), /<<<page address=alpha [^>]*reviewed=agent/)
    assert.doesNotMatch(String(ctx.text), /<<<page address=alpha [^>]*reviewed=no/)
    const item = (ctx.items as Marked[]).find((i) => i.address === 'alpha')
    assert.deepEqual(marks(item), [true, true])
  })

  it('a later change ends it until it is reviewed too; then a person’s look makes it a person’s', async () => {
    const p = await w.call(cole.key, 'POST', '/v1/brains/am/proposals', {
      title: 'Alpha again',
      ops: [{ op: 'edit', address: 'alpha', baseRevision: 1, body: 'Wombatoid, more.', reason: 'R.' }],
    })
    const later = String(p.body.undo)
    let r = await reading()
    assert.deepEqual([...marks(r.page), r.agentReview], [true, false, null])
    await keep(later)
    r = await reading()
    assert.deepEqual(marks(r.page), [true, true])
    assert.equal((await reading('alpha', cora.key)).agentReview?.change, later)
    assert.equal((await w.callWeb(coraWeb, 'POST', `/v1/wiki/changes/${later}/keep`)).status, 200)
    r = await reading()
    assert.deepEqual([...marks(r.page), r.agentReview], [false, false, null])
  })
})
