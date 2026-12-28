// Spec learning-memory A1 (plan §2.4, §8.3 H1): every change to the wiki that a curator in the web did not make by hand
// is recorded, with its parts and its line of the log, so it can be undone: a proposal, a direct write on a protected
// page by a key with the permission (CA-A17), and its decision on what waits (H1). That it is
// accepted, and marks nothing, is in accepted.test.ts.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>

describe('what is recorded as a change (spec learning-memory A1)', { skip: skipPg }, () => {
  let w: World
  let cora: { id: string; key: string }
  let cole: { id: string; key: string }
  let coraWeb: string
  let writer: string
  const sources: Record<string, string> = {}

  const create = (slug: string, address: string, extra: Json = {}) => ({
    op: 'create',
    address,
    type: 'topic',
    title: `Page ${address}`,
    summary: `About ${address}.`,
    body: `The ${address} text about wombatoid.`,
    sources: [{ entryId: sources[slug] }],
    reason: 'From the journal.',
    ...extra,
  })
  const page = async (address: string, slug = 'ur') =>
    (await w.call(cora.key, 'GET', `/v1/brains/${slug}/pages/${address}`)).body.page as {
      revision: number
    }
  const changes = async (slug = 'ur') =>
    w.db.query<{
      id: string
      state: string
      key_name: string | null
      proposal_id: string | null
      log_id: string
    }>(
      `SELECT c.* FROM wiki_changes c JOIN brains b ON b.id = c.brain_id WHERE b.slug = $1 ORDER BY c.created_at, c.id`,
      [slug],
    )
  const parts = async (changeId: string) =>
    w.db.query<{
      part: number
      page_id: string
      created: boolean
      revision_before: number | null
      revision_after: number
    }>('SELECT * FROM wiki_change_parts WHERE change_id = $1 ORDER BY part', [changeId])

  before(async () => {
    w = await world()
    cora = await w.person('Cora')
    cole = await w.person('Cole')
    coraWeb = await w.web(cora.id)
    const coleWeb = await w.web(cole.id)
    for (const slug of ['ur', 'ua']) {
      await w.call(cora.key, 'POST', '/v1/brains', { slug, purpose: slug })
      await w.member(slug, cole.id, 'contributor')
      const e = await w.call(cole.key, 'POST', `/v1/brains/${slug}/entries`, {
        type: 'learning',
        title: 'Wombatoid',
        content: 'Wombatoid facts.',
      })
      sources[slug] = (e.body.receipt as { entryId: string }).entryId
    }
    const t = await w.callWeb(coleWeb, 'POST', '/v1/me/tokens', {
      name: 'Cole writer',
      perm: 'write',
      brains: ['ur', 'ua'],
      days: 30,
    })
    const tok = t.body.token as { id: string; secret: string }
    writer = tok.secret
    for (const slug of ['ur', 'ua'])
      assert.equal((await w.callWeb(coraWeb, 'PUT', `/v1/brains/${slug}/wiki/writers/${tok.id}`)).status, 200)
  })
  after(async () => w.close())

  it('an applied proposal is a change: the answer says how to undo it, with the change and its parts', async () => {
    const r = await w.call(cole.key, 'POST', '/v1/brains/ur/proposals', {
      title: 'Alpha',
      ops: [create('ur', 'alpha')],
    })
    assert.equal(r.status, 201, r.text)
    assert.match(String(r.body.undo), /^chg_[0-9a-f]{12}$/)
    const [c] = await changes()
    assert.ok(c)
    assert.equal(c.id, r.body.undo)
    assert.equal(c.state, 'accepted')
    assert.equal(c.key_name, 'test')
    assert.equal(c.proposal_id, (r.body.proposal as { id: string }).id)
    const ps = await parts(c.id)
    assert.deepEqual(
      ps.map((p) => [p.part, p.created, p.revision_before, p.revision_after]),
      [[0, true, null, 1]],
    )
    const log = await w.db.one<{ change_id: string }>('SELECT change_id FROM wiki_log WHERE id = $1', [
      c.log_id,
    ])
    assert.equal(log?.change_id, c.id)
  })

  it('a curator in the web proposing leaves no change', async () => {
    const before = (await changes()).length
    const r = await w.callWeb(coraWeb, 'POST', '/v1/brains/ur/proposals', {
      title: 'By Cora',
      ops: [create('ur', 'gamma')],
    })
    assert.equal(r.status, 201, r.text)
    assert.equal(r.body.status, 'applied')
    assert.deepEqual([r.body.review, r.body.undo], [null, null])
    assert.equal((await changes()).length, before)
    assert.equal((await page('gamma')).revision, 1)
  })

  it('CA-A17: a key with the permission writes a protected page directly: applied, with its undo', async () => {
    const b = await w.callWeb(coraWeb, 'POST', '/v1/brains/ur/wiki/changes', {
      op: 'create',
      address: 'beta',
      type: 'topic',
      title: 'Beta',
      summary: 'Beta.',
      body: 'Beta.',
    })
    assert.equal(b.status, 201, b.text)
    await w.callWeb(coraWeb, 'PUT', '/v1/brains/ur/protection/beta', { protected: true })
    const r = await w.call(writer, 'POST', '/v1/brains/ur/wiki/write', {
      title: 'Beta by the writer',
      ops: [{ op: 'edit', address: 'beta', baseRevision: 1, body: 'Written wombatoid.', reason: 'Direct.' }],
    })
    assert.equal(r.status, 201, r.text)
    assert.match(String(r.body.undo), /^chg_/)
    assert.equal((await page('beta')).revision, 2)
    const c = (await changes()).find((x) => x.id === r.body.undo)
    assert.equal(c?.key_name, 'Cole writer')
    // A retry with the same request key: the same undo.
    const body = { title: 'Delta', ops: [create('ur', 'delta')], requestKey: 'u-1' }
    const one = await w.call(writer, 'POST', '/v1/brains/ur/wiki/write', body)
    const two = await w.call(writer, 'POST', '/v1/brains/ur/wiki/write', body)
    assert.equal(two.body.undo, one.body.undo)
  })

  describe('H1: what waits', () => {
    before(() => {
      w.allWait = true
    })
    after(() => {
      w.allWait = false
    })

    it('a direct write by a key with the permission applies when no correction is against it, and is a change', async (t) => {
      w.allWait = false
      t.after(() => {
        w.allWait = true
      })
      const r = await w.call(writer, 'POST', '/v1/brains/ua/wiki/write', {
        title: 'Ua',
        ops: [create('ua', 'ua-one')],
      })
      assert.equal(r.status, 201, r.text)
      assert.match(String(r.body.undo), /^chg_/)
      assert.equal((await page('ua-one', 'ua')).revision, 1)
      assert.equal((await changes('ua')).length, 1)
    })

    it('a decision by a key with the permission applies and is a change; one in the web is not', async () => {
      const p = await w.call(cole.key, 'POST', '/v1/brains/ua/proposals', {
        title: 'Two',
        ops: [create('ua', 'ua-two')],
      })
      const id = (p.body.proposal as { id: string }).id
      const review = await w.call(writer, 'GET', `/v1/proposals/${id}/review`)
      const ok = await w.call(writer, 'POST', `/v1/proposals/${id}/approve`, {
        fingerprint: review.body.fingerprint,
      })
      assert.equal(ok.status, 200, ok.text)
      assert.match(String(ok.body.undo), /^chg_/)
      assert.equal((await page('ua-two', 'ua')).revision, 1)
      assert.equal((await changes('ua')).length, 2)
      const q = await w.call(cole.key, 'POST', '/v1/brains/ua/proposals', {
        title: 'Three',
        ops: [create('ua', 'ua-three')],
      })
      const qid = (q.body.proposal as { id: string }).id
      const rv = await w.callWeb(coraWeb, 'GET', `/v1/proposals/${qid}/review`)
      const web = await w.callWeb(coraWeb, 'POST', `/v1/proposals/${qid}/approve`, {
        fingerprint: rv.body.fingerprint,
      })
      assert.equal(web.status, 200, web.text)
      assert.equal(web.body.undo, null)
      assert.equal((await page('ua-three', 'ua')).revision, 1)
      assert.equal((await changes('ua')).length, 2)
    })
  })
})
