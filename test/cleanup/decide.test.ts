// Deciding what waits in a cleanup with permission (spec rsc-brain-cleanup-with-permission, L1, L3, L4, L11; plan §2.2, §2.4,
// §2.5): a proposal that the person was shown is approved whole or returned whole, by a key with no standing permission; one
// that they were not, or that changed since, is not decided. Returning one writes no correction in their name.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { HOUR, type Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  clean,
  cole,
  cora,
  correct,
  correctionsOf,
  create,
  debate,
  decide,
  edit,
  inIt,
  list,
  ok,
  outcomes,
  protect,
  refused,
  review,
  revision,
  waits,
} = kit

describe('deciding what waits, in a cleanup with permission', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const law = async () => {
    const b = await brain()
    for (const a of ['law', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    return b
  }
  const statusOf = async (id: string) =>
    (await w.db.one('SELECT status, comment, decided_by AS by FROM proposals WHERE id = $1', [id])) as Json

  it('L1: it approves what a person protected, corrected and marked', async () => {
    const b = await law()
    await correct(b, 'law')
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'free' }] }))
    await debate(b, 'y', 'free')
    const one = await waits(b, [edit('law', 1)])
    w.advance(1000)
    const two = await waits(b, [
      { op: 'unlink', address: 'y', kind: 'contradicts', to: 'free', reason: 'They agree.' },
    ])
    const o = await clean(b)
    for (const id of [one, two]) {
      const d = ok(await decide(id, 'approve', o.sleep.session))
      assert.equal((d.proposal as Json).status, 'approved')
      const of = await w.db.one('SELECT sleep_id FROM wiki_changes WHERE id = $1', [d.undo])
      assert.equal(of?.sleep_id, o.sleep.id)
    }
    assert.deepEqual([await revision(b, 'law'), await revision(b, 'y')], [2, 2])
    assert.deepEqual(await outcomes(b), { [one]: 'approved', [two]: 'approved' })
    assert.equal((await statusOf(one)).by, cora.id)
  })

  it('it returns one whole, with its comment for whoever sent it, and no correction of anybody', async () => {
    const b = await law()
    const r = ok(await kit.propose(b, cole.key, [edit('free', 1), edit('law', 1)]))
    const id = (r.proposal as { id: string }).id
    const o = await clean(b)
    const d = ok(await decide(id, 'return', o.sleep.session))
    assert.deepEqual(
      (d.ops as { status: string }[]).map((x) => x.status),
      ['applied', 'returned'],
    )
    assert.deepEqual(await statusOf(id), { status: 'returned', comment: 'It says nothing new.', by: cora.id })
    assert.deepEqual(await correctionsOf(b), [])
    assert.deepEqual(await outcomes(b), { [id]: 'returned' })
    const seen = ok(await w.call(cole.key, 'GET', `/v1/proposals/${id}`)).proposal as Json
    assert.equal(seen.comment, 'It says nothing new.')
  })

  it('L3: not one that was not shown, nor allowed, nor one that it sent itself after', async () => {
    const b = await law()
    const [one, two] = [await waits(b, [edit('law', 1)]), await waits(b, [edit('law', 1, 'Other.')])]
    const o = await clean(b, [one])
    const own = await waits(b, [edit('law', 1, 'Mine.')], { session: o.sleep.session })
    for (const id of [two, own])
      for (const how of ['approve', 'return'] as const) {
        const e = refused(await decide(id, how, o.sleep.session), 403, 'not_covered')
        assert.match(e.howToProceed, /list what is blocked again/)
        assert.equal((await statusOf(id)).status, 'pending')
      }
    assert.equal(await revision(b, 'law'), 1)
    // With no session named, or another, or another key: as any key with no permission.
    for (const [session, key] of [
      [undefined, cora.key],
      [await kit.session(b, cora.key), cora.key],
      [o.sleep.session, cole.key],
      [o.sleep.session, await w.token(cora.id)],
    ] as const)
      refused(await decide(one, 'approve', session, {}, key), 403, 'web_only')
    w.advance(2 * HOUR)
    refused(await decide(one, 'approve', o.sleep.session), 403, 'web_only')
  })

  it('L4: nor one that changed since, or whose page did', async () => {
    const changes: Record<string, (b: Awaited<ReturnType<typeof law>>, id: string) => Promise<unknown>> = {
      'its page was edited': (b) => byHand(b, edit('law', 1, 'By hand.')),
      'its page was corrected': (b) => correct(b, 'law'),
    }
    for (const [what, change] of Object.entries(changes)) {
      const b = await law()
      const id = await waits(b, [edit('law', 1)])
      const o = await clean(b)
      await change(b, id)
      const now = await revision(b, 'law')
      for (const more of [{}, { baseReviewed: [0] }]) {
        const e = refused(await decide(id, 'approve', o.sleep.session, more), 409, 'changed_since_shown')
        assert.match(e.howToProceed, /show it to the person/)
      }
      refused(await decide(id, 'return', o.sleep.session), 409, 'changed_since_shown')
      assert.deepEqual([(await statusOf(id)).status, await revision(b, 'law')], ['pending', now], what)
      w.advance(1000)
      await clean(b)
      ok(await decide(id, 'approve', o.sleep.session, now > 1 ? { baseReviewed: [0] } : {}))
    }
    // Its page was edited, and then shown and allowed alone: that the agent goes on with it says nothing of the proposal.
    {
      const b = await law()
      const id = await waits(b, [edit('law', 1)])
      const o = await clean(b)
      await byHand(b, edit('law', 1, 'By hand.'))
      w.advance(1000)
      const { list: l } = await list(b, ['law'])
      ok(await kit.tryClean(b, { list: l.id, items: [await kit.idOf(b, 'law')] }))
      assert.equal(ok(await inIt(b, o.sleep.session, [edit('law', 2, 'Mine.')])).status, 'applied')
      refused(await decide(id, 'approve', o.sleep.session, { baseReviewed: [0] }), 409, 'changed_since_shown')
    }
    // Replaced by its author: the new one was not shown.
    const b = await law()
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    const next = await waits(b, [edit('law', 1, 'Better.')], { supersedes: id })
    refused(await decide(next, 'approve', o.sleep.session), 403, 'not_covered')
  })

  it('whole or not at all, and as it was sent', async () => {
    const b = await law()
    await protect(b, 'free')
    const id = await waits(b, [edit('law', 1), edit('free', 1)])
    const o = await clean(b)
    const { purges } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${id}/review`))
    for (const more of [
      { approve: [0], comment: 'Not the other.' },
      { corrections: { 0: { body: 'What nobody saw.', purges } } },
    ])
      refused(await decide(id, 'approve', o.sleep.session, more), 400, 'whole_only')
    assert.deepEqual([await revision(b, 'law'), (await statusOf(id)).status], [1, 'pending'])
    ok(await decide(id, 'approve', o.sleep.session, { approve: [0, 1] }))
  })

  it('what it did itself does not block the next: two of the same page, and one of a page it changed', async () => {
    const b = await law()
    const ids: string[] = []
    for (const body of ['One.', 'Two.', 'Three.']) {
      ids.push(await waits(b, [edit('law', 1, body)]))
      w.advance(1000)
    }
    const { list: l } = await list(b, ['law'])
    const o = ok(await kit.tryClean(b, { list: l.id, items: 'all' })) as unknown as Awaited<
      ReturnType<typeof clean>
    >
    const [one, two, three] = ids as [string, string, string]
    ok(await decide(one, 'approve', o.sleep.session))
    assert.equal((await outcomes(b)).law, null, 'what a proposal did is said of the proposal')
    // But it was not shown that the second is written on an older text than the page has by now: it is shown again.
    const e = refused(await decide(two, 'approve', o.sleep.session), 409, 'stale_base')
    assert.match(e.howToProceed, /list what is blocked again/i)
    refused(await decide(two, 'approve', o.sleep.session, { baseReviewed: [0] }), 409, 'older_not_shown')
    assert.equal(await revision(b, 'law'), 2)
    const again = await list(b, ['law'])
    ok(await kit.tryClean(b, { list: again.list.id, items: 'all' }))
    ok(await decide(two, 'approve', o.sleep.session, { baseReviewed: [0] }))
    assert.equal(ok(await inIt(b, o.sleep.session, [edit('law', 3, 'Four.')])).status, 'applied')
    ok(await decide(three, 'return', o.sleep.session))
    assert.deepEqual(await outcomes(b), {
      [one]: 'approved',
      [two]: 'approved',
      [three]: 'returned',
      law: 'changed',
    })
  })

  it('what is written on an older revision is shown so, and approved over the newer text only then', async () => {
    const b = await law()
    await protect(b, 'free')
    const id = await waits(b, [edit('law', 1), create('new'), edit('free', 1)])
    await byHand(b, edit('law', 1, 'By hand.'))
    await byHand(b, edit('law', 2, 'Again.'))
    const { proposals, guide } = await list(b)
    assert.deepEqual(
      proposals[0]?.parts.map((p) => p.older),
      [{ base: 1, current: 3 }, undefined],
    )
    assert.match(guide, /"older".*replaces the newer text/)
    const o = await clean(b)
    const last = proposals[0]?.parts.at(-1)?.index as number
    // Not of a part that was not shown so, though it changes nothing.
    refused(await decide(id, 'approve', o.sleep.session, { baseReviewed: [0, last] }), 409, 'older_not_shown')
    const e = refused(await decide(id, 'approve', o.sleep.session), 409, 'stale_base')
    assert.match(e.howToProceed, /baseReviewed/)
    assert.deepEqual([(await statusOf(id)).status, await revision(b, 'law')], ['partially_applied', 3])
    ok(await decide(id, 'approve', o.sleep.session, { baseReviewed: [0] }))
    assert.equal(await revision(b, 'law'), 4)
  })

  it('the standing permission says what it reviewed as before', async () => {
    const b = await law()
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await inIt(b, o.sleep.session, [create('new')]))
    await kit.letWrite(b, cora.key)
    ok(await decide(id, 'approve', o.sleep.session, { baseReviewed: [0] }))
  })

  it('C7: with the permission to write, of one that was allowed and changed since it says to list it again', async () => {
    const b = await law()
    const id = await waits(b, [edit('law', 1)])
    await kit.letWrite(b, cora.key)
    const o = await clean(b)
    w.advance(1000)
    await correct(b, 'law')
    const e = refused(await decide(id, 'return', o.sleep.session), 409, 'changed_since_shown')
    assert.match(e.howToProceed, /List what is blocked again/)
    assert.equal((await statusOf(id)).status, 'pending')
    // It decides it by itself where it needs no permission of anybody, as before.
    ok(await decide(id, 'approve', o.sleep.session))
    // What a person marked is not its to take off: with the permission of the cleanup it was.
    const c = await law()
    await byHand(c, { op: 'link', address: 'law', kind: 'contradicts', to: 'free', reason: 'R.' })
    await kit.debate(c, 'law', 'free')
    await kit.letWrite(c, cora.key)
    const drop = { op: 'unlink', address: 'law', kind: 'contradicts', to: 'free', reason: 'R.' }
    const two = await waits(c, [drop])
    const p = await clean(c)
    w.advance(1000)
    await correct(c, 'law')
    refused(await decide(two, 'approve', p.sleep.session), 409, 'changed_since_shown')
    await clean(c)
    ok(await decide(two, 'approve', p.sleep.session))
  })

  it('a retry gets the same decision; another decision is told that there is one', async () => {
    const b = await law()
    const [one, two] = [await waits(b, [edit('law', 1)]), await waits(b, [create('new'), edit('law', 1)])]
    const o = await clean(b, [one])
    const { fingerprint } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${one}/review`))
    const send = (more: Json) =>
      w.call(cora.key, 'POST', `/v1/proposals/${one}/approve`, {
        fingerprint,
        session: o.sleep.session,
        ...more,
      })
    const first = ok(await send({ requestKey: 'k' }))
    const again = ok(await send({ requestKey: 'k' }))
    assert.deepEqual([again.applied, again.undo], [first.applied, first.undo])
    refused(await send({}), 409, 'already_decided')
    assert.equal(await revision(b, 'law'), 2)
    assert.ok(two)
  })

  it('it reads the review of what it was shown, before and after the person allows it; nobody else does', async () => {
    const b = await law()
    const id = await waits(b, [edit('law', 1)])
    refused(await review(id), 403, 'web_only')
    await list(b)
    assert.equal(ok(await review(id)).canDecide, false)
    refused(await review(id, await w.token(cora.id)), 403, 'web_only')
    refused(await review(id, cole.key), 403, 'web_only')
    const later = await waits(b, [edit('law', 1)])
    refused(await review(later), 403, 'web_only')
    await clean(b, [id])
    assert.equal(ok(await review(id)).canDecide, true)
    await w.member(b.slug, cora.id, 'contributor')
    refused(await review(id), 403, 'web_only')
    await w.member(b.slug, cora.id, 'curator')
    w.advance(2 * HOUR)
    refused(await review(id), 403, 'web_only')
  })

  it('L14: the standing permission decides as before, in part too; of what the person allowed, with no correction', async () => {
    const b = await law()
    await protect(b, 'free')
    const key = await w.token(cora.id)
    await kit.letWrite(b, key)
    const parts = () => waits(b, [edit('law', 1), edit('free', 1)])
    const [one, two] = [await parts(), await parts()]
    const { list: l } = await list(b, [], key)
    const o = ok(await kit.tryClean(b, { list: l.id, items: [one] }, key)).sleep as {
      session: string
      id: string
    }
    ok(await decide(one, 'return', o.session, {}, key))
    assert.deepEqual(await correctionsOf(b), [])
    const e = refused(await decide(two, 'return', o.session, {}, key), 403, 'sleep_may_not')
    assert.match(e.message, /corrections/)
    await kit.done(o.id, key)
    ok(await decide(two, 'approve', undefined, { approve: [0], comment: 'Not the other.' }, key))
    assert.equal((await correctionsOf(b)).length, 1)
  })
})
