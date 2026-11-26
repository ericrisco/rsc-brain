// Spec learning-memory C2, pack rule 7 (plan §11.2.8, T026; CA-C19): the evidence of one item. A curator sees every
// line and the counts; a contributor or a reader only the lines of their own sessions, and «counts: null»; a short key
// only its own credential's lines. An item of another brain, or a brain one is not in, is not found.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type View = {
  counts: Record<string, string> | null
  facts: { fact: string; session: string; note?: string }[]
}

describe('the evidence of an item (spec learning-memory C2, CA-C19)', { skip: skipPg }, () => {
  let w: World
  let cur: { id: string; key: string }
  let con: { id: string; key: string }
  let rea: { id: string; key: string }
  let out: { id: string; key: string }
  let svc: { id: string; key: string }
  let x: string
  let shortKey: string
  let other: string
  const view = (key: string, id = x, slug = 'ev') =>
    w.call(key, 'GET', `/v1/brains/${slug}/items/${id}/evidence`)
  const useIn = async (key: string, note?: string) => {
    const s = (
      (await w.call(key, 'POST', '/v1/brains/ev/sessions', { purpose: 'w' })).body.session as { id: string }
    ).id
    await w.call(key, 'GET', `/v1/entries/${x}?session=${s}`)
    const r = await w.call(key, 'POST', '/v1/brains/ev/ratings', {
      item: x,
      verdict: note ? 'misleading' : 'useful',
      ...(note ? { note } : {}),
      session: s,
    })
    assert.equal(r.status, 201, r.text)
    return s
  }

  before(async () => {
    w = await world()
    cur = await w.person('Cora')
    con = await w.person('Cole')
    rea = await w.person('Rita')
    out = await w.person('Otto')
    svc = await w.service('Fab')
    await w.call(cur.key, 'POST', '/v1/brains', { slug: 'ev', purpose: 'Evidence.' })
    await w.call(out.key, 'POST', '/v1/brains', { slug: 'ot', purpose: 'Other.' })
    await w.member('ev', con.id, 'contributor')
    await w.member('ev', rea.id, 'reader')
    await w.member('ev', svc.id, 'contributor')
    x = (
      (
        await w.call(cur.key, 'POST', '/v1/brains/ev/entries', {
          type: 'fact',
          title: 'X',
          content: 'The fact x.',
        })
      ).body.receipt as { entryId: string }
    ).entryId
    other = (
      (
        await w.call(out.key, 'POST', '/v1/brains/ot/entries', {
          type: 'fact',
          title: 'O',
          content: 'Other.',
        })
      ).body.receipt as { entryId: string }
    ).entryId
    w.advance(86_400_000)
    await useIn(cur.key)
    w.advance(86_400_000)
    await useIn(con.key, 'It was wrong for Cole.')
    // The service's main key, another day, in a session of its own: a line of the account, not of the short key.
    w.advance(86_400_000)
    await useIn(svc.key)
    w.advance(86_400_000)
    const k = await w.call(svc.key, 'POST', '/v1/keys/short', {
      writeBrain: 'ev',
      ttlMinutes: 60,
      ref: 'r1 s1',
      run: 'r1',
    })
    assert.equal(k.status, 201, k.text)
    shortKey = (k.body.key as { secret: string }).secret
    await w.call(shortKey, 'GET', `/v1/entries/${x}`)
    const r = await w.call(shortKey, 'POST', '/v1/brains/ev/ratings', { item: x, verdict: 'useful' })
    assert.equal(r.status, 201, r.text)
  })
  after(async () => w.close())

  it('a curator sees every line and the counts', async () => {
    const r = await view(cur.key)
    assert.equal(r.status, 200, r.text)
    const v = r.body as View
    assert.deepEqual(v.counts, { for: '2.50', against: '2.00', againstError: '2.00' })
    assert.deepEqual(
      v.facts.map((f) => f.fact),
      ['useful', 'misleading', 'useful', 'useful'],
    )
  })

  it('a contributor sees only the lines of their sessions, with no counts', async () => {
    const v = (await view(con.key)).body as View
    assert.equal(v.counts, null)
    assert.deepEqual(
      v.facts.map((f) => [f.fact, f.note]),
      [['misleading', 'It was wrong for Cole.']],
    )
  })

  it('a reader who did nothing sees no lines; a short key sees only its own credential', async () => {
    assert.deepEqual((await view(rea.key)).body, { counts: null, facts: [] })
    const v = (await view(shortKey)).body as View
    assert.equal(v.counts, null)
    assert.deepEqual(
      v.facts.map((f) => f.fact),
      ['useful'],
    )
    assert.ok(v.facts[0]?.session.startsWith('run:'), v.facts[0]?.session)
    // The service's main key is its account: it sees the run's line too.
    assert.deepEqual(
      ((await view(svc.key)).body as View).facts.map((f) => f.fact),
      ['useful', 'useful'],
    )
  })

  it('an item of another brain is not found; a brain one is not in answers as one that does not exist', async () => {
    assert.equal((await view(cur.key, other)).status, 404)
    const none = await view(out.key)
    const missing = await view(out.key, x, 'no-such-brain')
    assert.equal(none.status, 404)
    assert.equal(none.text, missing.text)
  })
})
