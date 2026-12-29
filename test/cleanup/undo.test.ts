// Undoing a cleanup with permission (spec rsc-brain-cleanup-with-permission, L9; plan §2.8): all of it goes back at once, also
// what a person protected, corrected or marked; what it returned waits again; what it approved stays decided, as in a Sleep.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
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
  different,
  edit,
  idOf,
  inIt,
  list,
  ok,
  outcomes,
  protect,
  refused,
  revision,
  tryClean,
  undoSleep,
  waits,
} = kit

describe('undoing a cleanup with permission', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  const covering = async (b: B, ...addresses: string[]) => {
    const { list: l } = await list(b, addresses)
    const items = await Promise.all(addresses.map((a) => idOf(b, a)))
    return ok(await tryClean(b, { list: l.id, items })).sleep as { session: string; id: string }
  }
  const proposal = async (id: string) => {
    const p = (await w.db.one('SELECT status, comment, decided_by, decided_at FROM proposals WHERE id = $1', [
      id,
    ])) as Json
    const ops = await w.db.query('SELECT status FROM proposal_ops WHERE proposal_id = $1 ORDER BY idx', [id])
    return { ...p, ops: ops.map((o) => o.status) } as Json
  }
  const marks = (b: B) =>
    w.db.query(
      `SELECT p.address AS a, q.address AS b, d.reason, d.acknowledged_at AS at, d.acknowledged_by AS by, d.key_name AS key
         FROM wiki_debates d JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b WHERE d.brain_id = $1 ORDER BY 1, 2`,
      [b.id],
    )
  const ended = (b: B) => w.db.query('SELECT why FROM wiki_health_ended WHERE brain_id = $1', [b.id])

  it('L9: what was protected and corrected is as it was, and goes on protected and corrected', async () => {
    const b = await brain()
    for (const a of ['law', 'port']) await byHand(b, create(a))
    await protect(b, 'law')
    await correct(b, 'port')
    const id = await waits(b, [edit('law', 1), create('new')])
    const was = await kit.whole(b)
    const { list: l } = await list(b, ['port'])
    const o = ok(await tryClean(b, { list: l.id, items: 'all' })).sleep as { session: string; id: string }
    ok(await decide(id, 'approve', o.session))
    ok(await inIt(b, o.session, [edit('port', 1)]))
    ok(await undoSleep(o.id))
    assert.deepEqual(await kit.notAsWas(b, was), [])
    const { pages } = await list(b, ['law', 'port'])
    assert.deepEqual(pages.map((p) => [p.address, p.why]).sort(), [
      ['law', ['protected']],
      ['port', ['corrected']],
    ])
    // Decided is decided, as in a Sleep.
    assert.equal((await proposal(id)).status, 'approved')
    assert.equal(ok(await undoSleep(o.id)).alreadyUndone, true)
  })

  it('L9: what it returned waits again, as it did: whole, or the parts that waited; and once', async () => {
    const b = await brain()
    for (const a of ['law', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    const one = await waits(b, [edit('law', 1)])
    w.advance(1000)
    const r = ok(await kit.propose(b, cole.key, [edit('free', 1), edit('law', 1)]))
    const two = (r.proposal as { id: string }).id
    const was = [await proposal(one), await proposal(two)]
    const o = await clean(b)
    for (const id of [one, two]) ok(await decide(id, 'return', o.sleep.session))
    await kit.done(o.sleep.id, cora.key)
    // It changed no page: there is something to undo all the same, and it is told so.
    const { sleeps } = ok(await w.callWeb(cora.web, 'GET', `/v1/brains/${b.slug}/wiki/log`)) as {
      sleeps: Record<string, { undoable: boolean }>
    }
    assert.notEqual(sleeps[o.sleep.id]?.undoable, false)
    const out = ok(await undoSleep(o.sleep.id))
    assert.deepEqual([out.undone, out.waitingAgain], [[], [one, two]])
    assert.deepEqual([await proposal(one), await proposal(two)], was)
    assert.deepEqual(await outcomes(b), { [one]: 'waits', [two]: 'waits' })
    assert.ok((await kit.row(o.sleep.id)).undone_at)
    assert.deepEqual(
      (await list(b)).proposals.map((p) => p.id),
      [one, two],
    )
    // A person returns one now, and that is theirs: undoing the cleanup again does not touch it.
    const { fingerprint } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${one}/review`))
    ok(await w.callWeb(cora.web, 'POST', `/v1/proposals/${one}/return`, { fingerprint, comment: 'No.' }))
    assert.equal(ok(await undoSleep(o.sleep.id)).alreadyUndone, true)
    assert.equal((await proposal(one)).status, 'returned')
    assert.equal((await correctionsOf(b)).length, 1)
  })

  it('only a curator makes what it returned wait again: the key of anybody else undoes nothing of it', async () => {
    const b = await brain()
    for (const a of ['law', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await decide(id, 'return', o.sleep.session))
    ok(await inIt(b, o.sleep.session, [edit('free', 1)]))
    await kit.done(o.sleep.id, cora.key)
    await kit.letWrite(b, cole.key)
    const undo = (key: string, more: Json = {}) => w.call(key, 'POST', `/v1/sleeps/${o.sleep.id}/undo`, more)
    const undoable = async (key: string) => {
      const { sleeps } = ok(await w.call(key, 'GET', `/v1/brains/${b.slug}/wiki/log`)) as {
        sleeps: Record<string, { undoable: boolean }>
      }
      return sleeps[o.sleep.id]?.undoable
    }
    for (const more of [{}, { partial: true }]) {
      const e = refused(await undo(cole.key, more), 403, 'forbidden')
      assert.match(`${e.message} ${e.howToProceed}`, /returned 1 proposal.*a curator/s)
    }
    assert.deepEqual([(await proposal(id)).status, await revision(b, 'free')], ['returned', 2])
    assert.equal((await kit.row(o.sleep.id)).undone_at, null)
    // The key of a curator, with the permission to write, may.
    await kit.letWrite(b, cora.key)
    assert.equal(await undoable(cora.key), true)
    assert.deepEqual(ok(await undo(cora.key)).waitingAgain, [id])
    assert.deepEqual([(await proposal(id)).status, await revision(b, 'free')], ['pending', 3])
  })

  it('and once nothing of what it returned is left, the key of a contributor undoes it as any Sleep', async () => {
    const b = await brain()
    for (const a of ['law', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await decide(id, 'approve', o.sleep.session))
    await kit.letWrite(b, cole.key)
    ok(await w.call(cole.key, 'POST', `/v1/sleeps/${o.sleep.id}/undo`, {}))
    assert.equal(await revision(b, 'law'), 3)
  })

  // T1. A proposal of the agent in the cleanup: the page it creates is there at once, and its link from a protected page waits.
  for (const sent of ['in the cleanup', 'before it'] as const)
    it(`a returned part that needs one that the undo takes back does not wait: ${sent}`, async () => {
      const b = await brain()
      for (const a of ['law', 'port']) await byHand(b, create(a))
      for (const a of ['law', 'port']) await protect(b, a)
      const link = { op: 'link', address: 'law', kind: 'related', to: 'n/1', reason: 'R.' }
      const { list: l } = await list(b, ['port'])
      const early = sent === 'before it' ? ok(await kit.propose(b, cole.key, [create('n/1'), link])) : null
      const o = ok(await tryClean(b, { list: l.id, items: [await idOf(b, 'port')] })).sleep as {
        session: string
        id: string
      }
      const r = early ?? ok(await inIt(b, o.session, [create('n/1'), link]))
      const id = (r.proposal as { id: string }).id
      w.advance(1000)
      ok(await tryClean(b, { list: (await list(b)).list.id, items: [id] }))
      ok(await decide(id, 'return', o.session))
      // Of the one sent before, somebody undoes the page by hand.
      if (early) ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${early.undo}/undo`, {}))
      const out = ok(await undoSleep(o.id))
      assert.deepEqual(await proposal(id), {
        ...(await proposal(id)),
        status: 'applied',
        ops: ['undone', 'undone'],
      })
      assert.deepEqual(
        [out.discarded, out.waiting, out.waitingAgain],
        [[{ proposal: id, parts: [1] }], [], undefined],
      )
      assert.deepEqual((await list(b)).proposals, [])
    })

  it('one still open that only returned something ends with its undo', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await decide(id, 'return', o.sleep.session))
    ok(await undoSleep(o.sleep.id))
    assert.deepEqual([(await kit.row(o.sleep.id)).state, (await proposal(id)).status], ['left', 'pending'])
  })

  it('a refusal undoes nothing: what it returned stays returned; with "partial", it waits again', async () => {
    const b = await brain()
    for (const a of ['law', 'port']) await byHand(b, create(a))
    for (const a of ['law', 'port']) await protect(b, a)
    const id = await waits(b, [edit('law', 1)])
    const { list: l } = await list(b, ['port'])
    const o = ok(await tryClean(b, { list: l.id, items: 'all' })).sleep as { session: string; id: string }
    ok(await decide(id, 'return', o.session))
    ok(await inIt(b, o.session, [edit('port', 1)]))
    await kit.done(o.id, cora.key)
    await byHand(b, edit('port', 2, 'By hand.'))
    refused(await undoSleep(o.id), 409, 'undo_conflict')
    assert.equal((await proposal(id)).status, 'returned')
    const out = ok(await undoSleep(o.id, { partial: true }))
    assert.deepEqual([out.waitingAgain, (out.notUndone as Json[]).length], [[id], 1])
    assert.equal(await revision(b, 'port'), 3)
  })

  it('undoing a cleanup leaves returned what another one returned', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const returned: string[] = []
    let last = ''
    for (let i = 0; i < 2; i++) {
      const id = await waits(b, [edit('law', 1)])
      const o = await clean(b)
      ok(await decide(id, 'return', o.sleep.session))
      await kit.done(o.sleep.id, cora.key)
      returned.push(id)
      last = o.sleep.id
      w.advance(1000)
    }
    assert.deepEqual(ok(await undoSleep(last)).waitingAgain, [returned[1]])
    assert.equal((await proposal(returned[0] as string)).status, 'returned')
  })

  it('one that it returned and whose text was purged since stays as it is', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await decide(id, 'return', o.sleep.session))
    await kit.done(o.sleep.id, cora.key)
    ok(await w.callWeb(boss, 'POST', `/v1/proposals/${id}/purge`, { reason: 'Private.' }))
    const was = await proposal(id)
    ok(await undoSleep(o.sleep.id))
    assert.deepEqual(await proposal(id), was)
  })

  it('L9: a known debate that it took off is there again, with who said it, when and why', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const [was, before] = [await marks(b), await ended(b)]
    assert.equal(was.length, 1)
    w.advance(1000)
    const o = await covering(b, 'x', 'y')
    ok(
      await inIt(b, o.session, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }]),
    )
    assert.deepEqual([(await marks(b)).length, (await ended(b)).length], [0, before.length + 1])
    ok(await undoSleep(o.id))
    assert.deepEqual([await marks(b), await ended(b)], [was, before])
  })

  it('and the marks that a merge passed from one page to another, over what an agent had said', async () => {
    const b = await brain()
    for (const a of ['z', 'v']) await byHand(b, create(a))
    const against = { links: [{ kind: 'contradicts', to: 'z' }] }
    await byHand(b, create('x', { title: 'Just the same', ...against }))
    await byHand(
      b,
      create('y', { title: 'Just the same', links: [...against.links, { kind: 'contradicts', to: 'v' }] }),
    )
    for (const [p, q] of [
      ['x', 'z'],
      ['y', 'z'],
      ['y', 'v'],
    ] as const) {
      w.advance(1000)
      await debate(b, p, q)
    }
    // That of x and z was an agent's.
    await w.db.query(
      "UPDATE wiki_debates SET key_name = 'k', reason = 'An agent.' WHERE brain_id = $1 AND acknowledged_at = (SELECT min(acknowledged_at) FROM wiki_debates WHERE brain_id = $1)",
      [b.id],
    )
    await different(b, 'x', 'y')
    const [was, before, all] = [await marks(b), await ended(b), await kit.whole(b)]
    const o = await covering(b, 'x', 'y', 'z', 'v')
    ok(
      await inIt(b, o.session, [
        { op: 'merge', address: 'x', from: 'y', body: 'Both.', reason: 'The same.' },
      ]),
    )
    assert.deepEqual(
      (await marks(b)).map((m) => m.key),
      [null, null],
    )
    ok(await undoSleep(o.id))
    assert.deepEqual([await marks(b), await ended(b)], [was, before])
    assert.deepEqual(await kit.notAsWas(b, all), [])
  })

  it('L14: a Sleep with no permission keeps nothing of the marks of agents that go, and undoes as before', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    await w.db.query("UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1", [b.id])
    const { sleep } = await kit.open(b, cole.key)
    ok(
      await kit.propose(b, cole.key, [
        { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' },
      ]),
    )
    assert.deepEqual(await w.db.query('SELECT 1 FROM cleanup_marks WHERE brain_id = $1', [b.id]), [])
    ok(await undoSleep(sleep.id))
    assert.deepEqual([(await marks(b)).length, (await ended(b)).length], [0, 1])
  })

  it('what a person marked since holds over what comes back', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const o = await covering(b, 'x', 'y')
    ok(
      await inIt(b, o.session, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }]),
    )
    await kit.done(o.id, cora.key)
    w.advance(1000)
    await byHand(b, { op: 'link', address: 'x', kind: 'contradicts', to: 'y', reason: 'It does.' })
    await debate(b, 'x', 'y')
    const now = await marks(b)
    ok(await undoSleep(o.id, { overwrite: ['x', 'y'] }))
    assert.deepEqual(await marks(b), now)
  })

  it('undoing only that change brings its marks back too', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const was = await marks(b)
    const o = await covering(b, 'x', 'y')
    const r = ok(
      await inIt(b, o.session, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }]),
    )
    await kit.done(o.id, cora.key)
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${r.undo}/undo`, {}))
    assert.deepEqual(await marks(b), was)
  })

  it('the comment that a proposal was returned with goes with the purge of an entry that it quotes', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const said = 'the gates of the harbour stay shut from nine in the evening'
    const entry = await kit.entry(b, cole.key, 'Harbour', { content: `Know that ${said} until dawn.` })
    const ids = [await waits(b, [edit('law', 1)]), await waits(b, [edit('law', 1)])] as const
    const o = await clean(b)
    ok(await decide(ids[0], 'return', o.sleep.session, { comment: `No: ${said}.` }))
    ok(await decide(ids[1], 'return', o.sleep.session, { comment: 'It says nothing new.' }))
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${entry}/purge`, { reason: 'Private.' }))
    assert.deepEqual(
      [(await proposal(ids[0])).comment, (await proposal(ids[1])).comment],
      ['[purged]', 'It says nothing new.'],
    )
  })

  it('the words of a mark that is kept to come back go with a purge that quotes them', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const said = 'the gates of the harbour stay shut from nine in the evening'
    await w.db.query('UPDATE wiki_debates SET reason = $2 WHERE brain_id = $1', [b.id, `Because ${said}.`])
    const entry = await kit.entry(b, cole.key, 'Harbour', { content: `Know that ${said} until dawn.` })
    const o = await covering(b, 'x', 'y')
    ok(
      await inIt(b, o.session, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }]),
    )
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${entry}/purge`, { reason: 'Private.' }))
    ok(await undoSleep(o.id))
    assert.deepEqual(
      (await marks(b)).map((m) => m.reason),
      ['[purged]'],
    )
  })
})
