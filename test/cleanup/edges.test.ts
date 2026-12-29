// Where a slip would open what nobody allowed, or lose what somebody said (spec rsc-brain-cleanup-with-permission, L3, L4, L9):
// each of these was a hole that no other test looked at.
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
  cora,
  cole,
  correct,
  create,
  debate,
  decide,
  different,
  edit,
  idOf,
  inIt,
  list,
  mark,
  ok,
  protect,
  refused,
  review,
  tryClean,
  undoSleep,
  waits,
} = kit
describe('the edges of the permission of a cleanup', { skip: skipPg }, () => {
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
  const held = (r: Json) => (r.held as Json[]).map((h) => [h.op, h.address, h.reason])
  const marks = (b: B) =>
    w.db.query('SELECT to_jsonb(d) AS d FROM wiki_debates d WHERE brain_id = $1 ORDER BY page_a, page_b', [
      b.id,
    ])
  const against = (to: string) => ({ links: [{ kind: 'contradicts', to }] })
  const unlink = { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'No.' }
  for (const [n, change] of [
    ['corrected', (b: B) => correct(b, 'law')],
    ['marked', (b: B) => mark(b, 'law', 'nowhere')],
  ] as const)
    it(`${n} since, then only the page is shown again: the proposal stays uncovered`, async () => {
      const b = await brain()
      await byHand(b, create('law', { body: 'See [[nowhere]].' }))
      await protect(b, 'law')
      const id = await waits(b, [edit('law', 1)])
      const o = await clean(b)
      await change(b)
      w.advance(1000)
      const { list: l } = await list(b, ['law'])
      ok(await tryClean(b, { list: l.id, items: [await idOf(b, 'law')] }))
      assert.equal(
        ok(await inIt(b, o.sleep.session, [edit('law', 1, 'Mine, see [[nowhere]].')])).status,
        'applied',
      )
      refused(await decide(id, 'approve', o.sleep.session, { baseReviewed: [0] }), 409, 'changed_since_shown')
    })
  it('closed: the review says that it decides no more', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    await kit.done(o.sleep.id, cora.key)
    assert.equal(ok(await review(id)).canDecide, false)
  })
  it('the same request after a purge is not answered as covered', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const e = await kit.entry(b, cole.key, 'The harbour')
    const { list: l } = await list(b, ['law'])
    ok(await tryClean(b, { list: l.id, items: 'all' }))
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${e}/purge`, { reason: 'Private.' }))
    refused(await tryClean(b, { list: l.id, items: 'all' }), 409, 'list_changed')
  })
  it('the page that a merge takes in, protected and not covered', async () => {
    const b = await brain()
    for (const a of ['law', 'old']) await byHand(b, create(a))
    for (const a of ['law', 'old']) await protect(b, a)
    const { session } = await covering(b, 'law')
    assert.deepEqual(
      held(
        ok(
          await inIt(b, session, [{ op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'S.' }]),
        ),
      ),
      [[0, 'old', 'protected']],
    )
  })
  it('the page that another takes the place of, protected and not covered', async () => {
    const b = await brain()
    for (const a of ['law', 'old']) await byHand(b, create(a))
    for (const a of ['law', 'old']) await protect(b, a)
    const { session } = await covering(b, 'law')
    assert.deepEqual(
      held(ok(await inIt(b, session, [create('n', { links: [{ kind: 'supersedes', to: 'old' }] })]))),
      [[0, 'old', 'protected']],
    )
    assert.deepEqual(
      held(
        ok(
          await inIt(b, session, [
            { op: 'link', address: 'law', kind: 'supersedes', to: 'old', reason: 'S.' },
          ]),
        ),
      ),
      [[0, 'old', 'protected']],
    )
  })
  it('a key with the standing permission writes directly over a mark that is covered', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const key = await w.token(cora.id)
    await kit.letWrite(b, key)
    const { list: l } = await list(b, ['x', 'y'], key)
    const o = ok(await tryClean(b, { list: l.id, items: 'all' }, key)).sleep as Json
    const r = ok(
      await kit.write(b, key, [{ op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'So.' }], {
        session: o.session,
      }),
    )
    assert.deepEqual([r.applied, r.held], [true, []])
  })
  it('going back over a mark of two titles, whichever of the two is covered', async () => {
    for (const which of ['p', 'q'])
      for (const goes of ['p', 'q']) {
        const d = await brain()
        for (const a of ['p', 'q']) {
          await byHand(d, create(a, { title: `Another ${a}` }))
          await byHand(d, { op: 'edit', address: a, baseRevision: 1, title: 'The same title', reason: 'So.' })
        }
        await different(d, 'p', 'q')
        const { session } = await covering(d, which)
        const r = ok(await inIt(d, session, [{ op: 'revert', address: goes, toRevision: 1, reason: 'So.' }]))
        assert.deepEqual(held(r), [[0, goes, 'marked']], `${which} covered, ${goes} goes back`)
      }
  })
  it('what an agent marked since gives way to the mark of a person', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', against('x')))
    await debate(b, 'x', 'y')
    const was = await marks(b)
    const o = await covering(b, 'x', 'y')
    ok(await inIt(b, o.session, [unlink]))
    await kit.done(o.id, cora.key)
    w.advance(1000)
    await byHand(b, { op: 'link', address: 'x', kind: 'contradicts', to: 'y', reason: 'It does.' })
    await debate(b, 'x', 'y')
    await w.db.query("UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1", [b.id])
    ok(await undoSleep(o.id, { overwrite: ['x', 'y'] }))
    assert.deepEqual(await marks(b), was)
  })
  it('what a person marked again of the pair where a merge had put a mark stays', async () => {
    const b = await brain()
    await byHand(b, create('z'))
    await byHand(b, create('x', { title: 'Of x', ...against('z') }))
    await byHand(b, create('y', { title: 'Of y', ...against('z') }))
    await protect(b, 'x')
    await debate(b, 'y', 'z')
    const [was] = await marks(b)
    const o = await covering(b, 'x', 'y', 'z')
    ok(await inIt(b, o.session, [{ op: 'merge', address: 'x', from: 'y', body: 'Both.', reason: 'S.' }]))
    await kit.done(o.id, cora.key)
    assert.equal((await marks(b)).length, 1)
    w.advance(1000)
    ok(
      await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/debates`, { a: 'x', b: 'z', known: false }),
    )
    await debate(b, 'x', 'z')
    const [mine] = await marks(b)
    ok(await undoSleep(o.id))
    const now = (await marks(b)).map((m) => JSON.stringify(m)).sort()
    assert.deepEqual(now, [was, mine].map((m) => JSON.stringify(m)).sort())
  })
  it('the page of the link stays as it is: no mark of two pages that contradict each other no more', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', against('x')))
    await byHand(b, create('law'))
    await protect(b, 'law')
    await debate(b, 'x', 'y')
    const o = await covering(b, 'x', 'y', 'law')
    ok(await inIt(b, o.session, [unlink, edit('law', 1)]))
    await kit.done(o.id, cora.key)
    await byHand(b, edit('y', 2, 'By hand.'))
    const out = ok(await undoSleep(o.id, { partial: true }))
    assert.equal((out.notUndone as Json[]).length, 1)
    assert.deepEqual(await marks(b), [])
  })
  it('one returned whose applied part was undone before waits again as it was', async () => {
    const b = await brain()
    for (const a of ['law', 'free']) await byHand(b, create(a))
    await protect(b, 'law')
    const r = ok(await kit.propose(b, cole.key, [edit('free', 1), edit('law', 1)]))
    const id = (r.proposal as Json).id as string
    ok(await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${r.undo}/undo`, {}))
    const st = async () => [
      (await w.db.one('SELECT status FROM proposals WHERE id=$1', [id]))?.status,
      (await w.db.query('SELECT status FROM proposal_ops WHERE proposal_id=$1 ORDER BY idx', [id])).map(
        (x) => x.status,
      ),
    ]
    const was = await st()
    const o = await clean(b)
    ok(await decide(id, 'return', o.sleep.session))
    ok(await undoSleep(o.sleep.id))
    assert.deepEqual(await st(), was)
  })
  const titled = async (b: B) => {
    for (const a of ['p', 'q']) {
      await byHand(b, create(a, { title: `Another ${a}` }))
      await byHand(b, { op: 'edit', address: a, baseRevision: 1, title: 'The same title', reason: 'So.' })
    }
    await different(b, 'p', 'q')
  }
  it('a proposal that goes back over a mark of two titles is approved whole', async () => {
    const b = await brain()
    await titled(b)
    const id = await waits(b, [{ op: 'revert', address: 'p', toRevision: 1, reason: 'So.' }])
    const o = await clean(b)
    ok(await decide(id, 'approve', o.sleep.session))
  })
  it('and not when the other page of the mark changed since', async () => {
    const b = await brain()
    await titled(b)
    const id = await waits(b, [{ op: 'revert', address: 'p', toRevision: 1, reason: 'So.' }])
    const o = await clean(b)
    await byHand(b, edit('q', 2, 'By hand.'))
    refused(await decide(id, 'approve', o.sleep.session), 409, 'changed_since_shown')
  })
  it('a proposal that merges a page with a known debate with a third is approved whole', async () => {
    const b = await brain()
    for (const a of ['v', 'x']) await byHand(b, create(a, { title: `Of ${a}` }))
    await byHand(b, create('y', { title: 'Of y', ...against('x') }))
    await byHand(b, { op: 'link', address: 'y', kind: 'contradicts', to: 'v', reason: 'R.' })
    await debate(b, 'y', 'x')
    await debate(b, 'y', 'v')
    const id = await waits(b, [{ op: 'merge', address: 'x', from: 'y', body: 'Both.', reason: 'So.' }])
    const o = await clean(b)
    ok(await decide(id, 'approve', o.sleep.session))
    ok(await undoSleep(o.sleep.id))
    assert.equal((await w.db.query('SELECT 1 FROM wiki_debates WHERE brain_id=$1', [b.id])).length, 2)
  })
  it('a page that a waiting link would supersede is under its proposal', async () => {
    const b = await brain()
    for (const a of ['law', 'hub']) await byHand(b, create(a, { body: 'See [[nowhere]].' }))
    await protect(b, 'law')
    await waits(b, [{ op: 'link', address: 'hub', kind: 'supersedes', to: 'law', reason: 'So.' }])
    assert.deepEqual(
      (await list(b)).pages.map((p) => p.address),
      [],
    )
  })
  it('a stop counts for 2 hours and no more, for a Sleep too', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    await waits(b, [edit('law', 1)])
    ok(await kit.end((await kit.open(b, cora.key)).sleep.id))
    w.advance(2 * 3600_000)
    ok(await tryClean(b, { list: (await list(b)).list.id, items: 'all' }))
  })
  it('purge in between: a proposal that was allowed is not decided, and it says to show it again', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const e = await kit.entry(b, cole.key, 'The harbour')
    const o = await clean(b)
    ok(await w.callWeb(boss, 'POST', `/v1/entries/${e}/purge`, { reason: 'Private.' }))
    refused(await decide(id, 'approve', o.sleep.session), 409, 'changed_since_shown')
  })
  it('one that was decided already and was never shown says nothing of how', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const [one, two] = [await waits(b, [edit('law', 1)]), await waits(b, [edit('law', 1)])]
    const o = await clean(b, [one])
    const { fingerprint } = ok(await w.callWeb(cora.web, 'GET', `/v1/proposals/${two}/review`))
    ok(await w.callWeb(cora.web, 'POST', `/v1/proposals/${two}/return`, { fingerprint, comment: 'No.' }))
    refused(await decide(two, 'approve', o.sleep.session), 403, 'not_covered')
  })
  it('one that it returned and whose author replaced it since does not wait again', async () => {
    const b = await brain()
    await byHand(b, create('law'))
    await protect(b, 'law')
    const id = await waits(b, [edit('law', 1)])
    const o = await clean(b)
    ok(await decide(id, 'return', o.sleep.session))
    await kit.done(o.sleep.id, cora.key)
    const next = await kit.propose(b, cole.key, [edit('law', 1, 'Better.')], { supersedes: id })
    const status = async () => (await w.db.one('SELECT status FROM proposals WHERE id = $1', [id]))?.status
    const was = await status()
    if (next.status < 300) assert.equal(was, 'superseded')
    else await w.db.query("UPDATE proposals SET status = 'superseded' WHERE id = $1", [id])
    ok(await undoSleep(o.sleep.id))
    assert.equal(await status(), 'superseded')
  })
  it('a purge of a text of the wiki takes it out of the reason of a mark that is kept to come back', async () => {
    const b = await brain()
    await byHand(b, create('x'))
    await byHand(b, create('y', against('x')))
    await debate(b, 'x', 'y')
    await w.db.query("UPDATE wiki_debates SET reason = 'Because of zorbelina.' WHERE brain_id = $1", [b.id])
    const o = await covering(b, 'x', 'y')
    ok(await inIt(b, o.session, [unlink]))
    await byHand(b, create('secret', { body: 'It says zorbelina.' }))
    ok(
      await w.callWeb(boss, 'POST', `/v1/brains/${b.slug}/wiki/purge`, {
        address: 'secret',
        revision: 1,
        text: ['zorbelina'],
        reason: 'Private.',
      }),
    )
    const [kept] = await w.db.query('SELECT reason FROM cleanup_marks WHERE brain_id = $1', [b.id])
    assert.doesNotMatch(String(kept?.reason), /zorbelina/)
  })
})
