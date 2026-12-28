// A page that has the correction of a person among its sources, in a cleanup with permission (spec
// rsc-brain-cleanup-with-permission): what would take it out of them waits, also when the page was shown and allowed. The
// correction would be about that page no more, and nobody was asked that.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const { brain, byHand, cora, correct, create, decide, edit, idOf, inIt, list, ok, refused, revision, waits } =
  kit

describe('a page that cites a correction, in a cleanup with permission', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const url = { url: 'https://example.com' }
  // "law" cites the correction since its revision 2; "free" is another page, that nothing blocks.
  const cited = async () => {
    const b = await brain()
    await byHand(b, create('law', { title: 'Boats' }))
    await byHand(b, create('free', { title: 'Cranes' }))
    const said = await correct(b, 'law', 'It closes at ten.', true)
    await w.db.query("UPDATE entries SET refs = '{}' WHERE id = $1", [said])
    await byHand(b, { ...edit('law', 1), sources: [url, { entryId: said }] })
    return { b, said }
  }
  const covering = async (b: B, addresses: string[], key = cora.key) => {
    const { list: l } = await list(b, addresses, key)
    const items = await Promise.all(addresses.map((a) => idOf(b, a)))
    return ok(await kit.tryClean(b, { list: l.id, items }, key)).sleep as { session: string; id: string }
  }
  const held = (r: Call) =>
    (ok(r).held as Json[]).map((h) => [h.op, h.address, h.reason, h.dropsCorrection === true])
  const reason = 'R.'
  const drops: [string, (said: string) => Json][] = [
    ['an edit of its sources', () => ({ ...edit('law', 2), sources: [url] })],
    [
      'a merge that leaves it out',
      (said) => ({
        op: 'merge',
        address: 'free',
        from: 'law',
        body: 'Both.',
        dropSources: [{ entryId: said }],
        reason,
      }),
    ],
    ['going back to a revision without it', () => ({ op: 'revert', address: 'law', toRevision: 1, reason })],
  ]
  const DETAIL = /correction is a source of .*take it out.*a person decides this part/

  for (const [what, op] of drops)
    for (const standing of [false, true])
      it(`${what} waits${standing ? ', also with the permission to write to the wiki' : ''}`, async () => {
        const { b, said } = await cited()
        const key = await w.token(cora.id)
        if (standing) await kit.letWrite(b, key)
        const s = await covering(b, ['law'], key)
        const send = () => inIt(b, s.session, [op(said), create('new')], { requestKey: 'k' }, key)
        const r = await send()
        const address = 'law'
        assert.deepEqual(held(r), [[0, address, 'correction', true]])
        const [h] = r.body.held as { detail: string }[]
        assert.match(String(h?.detail), DETAIL)
        // Asked again, it says the same.
        assert.deepEqual((await send()).body.held, r.body.held)
        assert.deepEqual([await revision(b, 'law'), await revision(b, 'new')], [2, 1])
        if (!standing) return
        const written = await kit.write(b, key, [op(said)], { session: s.session })
        assert.deepEqual(held(written), [[0, address, 'correction', true]])
      })

  it('what keeps it does not wait: an edit that says nothing of its sources, or keeps it; and a merge', async () => {
    const { b, said } = await cited()
    const s = await covering(b, ['law'])
    for (const op of [
      edit('law', 2),
      { ...edit('law', 3), sources: [{ entryId: said }] },
      { op: 'merge', address: 'free', from: 'law', body: 'Both.', dropSources: [url], reason },
    ])
      assert.deepEqual(held(await inIt(b, s.session, [op])), [])
    // Of a page that cites it already, it can be left out of the other.
    await byHand(b, { ...create('more', { title: 'Tides' }), sources: [{ entryId: said }] })
    const t = await covering(b, ['more', 'free'])
    const twice = {
      op: 'merge',
      address: 'free',
      from: 'more',
      body: 'All.',
      dropSources: [{ entryId: said }],
      reason,
    }
    assert.deepEqual(held(await inIt(b, t.session, [twice])), [])
  })

  it('of one that is in force no more, nothing is said', async () => {
    const { b, said } = await cited()
    const s = await covering(b, ['law'])
    await w.db.query("UPDATE entries SET state = 'forgotten' WHERE id = $1", [said])
    const r = ok(await inIt(b, s.session, [{ ...edit('law', 2), sources: [url] }]))
    assert.ok(!(r.held as Json[]).some((h) => h.dropsCorrection))
  })

  for (const [what, op] of drops)
    it(`a proposal with ${what}: the list says so, and in a cleanup it is only returned`, async () => {
      const { b, said } = await cited()
      const id = await waits(b, [op(said)])
      const { proposals } = await list(b)
      assert.ok(proposals[0]?.parts[0]?.why.includes('drops_correction'), JSON.stringify(proposals[0]?.parts))
      const { sleep } = await kit.clean(b)
      const e = refused(await decide(id, 'approve', sleep.session), 403, 'waits_for_person')
      assert.match(e.message, /correction is a source of .*take it out/)
      assert.equal(await revision(b, 'law'), 2)
      const [p] = await w.db.query('SELECT status, last_error FROM proposals WHERE id = $1', [id])
      assert.deepEqual([p?.status, p?.last_error], ['pending', null])
      ok(await decide(id, 'return', sleep.session))
    })

  it('a key with the permission to write to the wiki approves it, as before; and what keeps it is approved', async () => {
    const { b } = await cited()
    const [one, two] = [
      await waits(b, [edit('law', 2)]),
      await waits(b, [{ op: 'revert', address: 'law', toRevision: 1, reason }]),
    ]
    const { proposals } = await list(b)
    const says = (id: string) =>
      proposals.find((p) => p.id === id)?.parts[0]?.why.includes('drops_correction')
    assert.deepEqual([says(one), says(two)], [false, true])
    const { sleep } = await kit.clean(b)
    ok(await decide(one, 'approve', sleep.session))
    refused(await decide(two, 'approve', sleep.session), 403, 'waits_for_person')
    await kit.letWrite(b, cora.key)
    ok(await decide(two, 'approve', sleep.session))
  })
})
