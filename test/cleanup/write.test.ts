// Changing pages in a cleanup with permission (spec rsc-brain-cleanup-with-permission, L1 to L4; plan §2.4): what the
// permission covers applies at once, whatever blocked it, and only in the calls that name the session; everything else waits
// as before, and says so.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  clean,
  cole,
  cora,
  correct,
  create,
  debate,
  different,
  edit,
  end,
  idOf,
  inIt,
  list,
  ok,
  outcomes,
  protect,
  refused,
  revision,
  settings,
  tryClean,
  waits,
} = kit

type Held = { op: number; address: string; reason: string; detail: string; changed?: true }
const heldOf = (r: unknown) => ((r as Json).held as Held[]).map((h) => [h.op, h.address, h.reason])
const CHANGED = /changed since the person was shown it.*list what is blocked again/i

describe('changing what is blocked, in a cleanup with permission', { skip: skipPg }, () => {
  let w: World
  let boss: string
  before(async () => {
    w = await kit.start()
    boss = await w.web((await w.person('Ada', { isAdmin: true })).id)
  })
  after(async () => w?.close())

  const made = async (...addresses: string[]) => {
    const b = await brain()
    for (const a of addresses) await byHand(b, create(a))
    return b
  }
  // A cleanup that covers these pages.
  const covering = async (b: B, ...addresses: string[]) => {
    const { list: l } = await list(b, addresses)
    const items = await Promise.all(addresses.map((a) => idOf(b, a)))
    return ok(await tryClean(b, { list: l.id, items })).sleep as { session: string; id: string }
  }

  it('L1: a page that is protected, corrected, or both, with no standing permission; and it stays so', async () => {
    const b = await made('law', 'port', 'both')
    for (const a of ['law', 'both']) await protect(b, a)
    for (const a of ['port', 'both']) await correct(b, a)
    const { session, id } = await covering(b, 'law', 'port', 'both')
    const r = ok(await inIt(b, session, [edit('law', 1), edit('port', 1), edit('both', 1)]))
    assert.deepEqual([r.status, r.held], ['applied', []])
    for (const a of ['law', 'port', 'both']) assert.equal(await revision(b, a), 2)
    const page = await w.db.one('SELECT protected FROM pages WHERE brain_id = $1 AND address = $2', [
      b.id,
      'law',
    ])
    assert.equal(page?.protected, true)
    const of = await w.db.one('SELECT sleep_id FROM wiki_changes WHERE id = $1', [r.undo])
    assert.equal(of?.sleep_id, id)
    assert.deepEqual(await outcomes(b), { both: 'changed', law: 'changed', port: 'changed' })
    // Its own change does not block it: once more, and the correction still holds for everybody else.
    assert.equal(ok(await inIt(b, session, [edit('both', 2, 'Again.')])).status, 'applied')
    assert.deepEqual(heldOf(ok(await kit.propose(b, cole.key, [edit('port', 2)]))), [
      [0, 'port', 'correction'],
    ])
  })

  it('L2: only in the calls that name its session, by its key, until it ends', async () => {
    const b = await made('law')
    await protect(b, 'law')
    const { session, id } = await covering(b, 'law')
    const waitsFor = async (r: ReturnType<typeof inIt>) =>
      assert.deepEqual(heldOf(ok(await r)), [[0, 'law', 'protected']])
    await waitsFor(kit.propose(b, cora.key, [edit('law', 1)]))
    await waitsFor(inIt(b, await kit.session(b, cora.key), [edit('law', 1)]))
    await waitsFor(inIt(b, session, [edit('law', 1)], {}, cole.key))
    await waitsFor(inIt(b, session, [edit('law', 1)], {}, await w.token(cora.id)))
    w.advance(2 * HOUR - 1)
    ok(await inIt(b, session, [edit('law', 1)]))
    assert.equal(await revision(b, 'law'), 2)
    w.advance(1)
    // The group still takes in what names it; the permission is over.
    await waitsFor(inIt(b, session, [edit('law', 2)]))
    assert.equal((await kit.row(id)).state, 'open')

    const c = await made('law')
    await protect(c, 'law')
    const it = await covering(c, 'law')
    await kit.done(it.id, cora.key)
    assert.deepEqual(heldOf(ok(await inIt(c, it.session, [edit('law', 1)]))), [[0, 'law', 'protected']])
    const d = await made('law')
    await protect(d, 'law')
    const stopped = await covering(d, 'law')
    ok(await end(stopped.id))
    refused(await inIt(d, stopped.session, [edit('law', 1)]), 409, 'sleep_ended')
    assert.deepEqual([await revision(c, 'law'), await revision(d, 'law')], [1, 1])
  })

  it('L3: what it does not cover waits, and the answer says what and why; the rest applies', async () => {
    const b = await made('law', 'port', 'free')
    for (const a of ['law', 'port']) await protect(b, a)
    const { session } = await covering(b, 'law')
    const r = ok(await inIt(b, session, [edit('law', 1), edit('port', 1), edit('free', 1)]))
    assert.deepEqual(heldOf(r), [[1, 'port', 'protected']])
    assert.equal((r.held as Held[])[0]?.changed, undefined)
    assert.doesNotMatch(String((r.held as Held[])[0]?.detail), /changed/)
    assert.deepEqual(await Promise.all(['law', 'port', 'free'].map((a) => revision(b, a))), [2, 1, 2])
    // A proposal that it covers opens its page for that proposal and for nothing else.
    const c = await made('law')
    await protect(c, 'law')
    await waits(c, [edit('law', 1)])
    const o = await clean(c)
    assert.deepEqual(heldOf(ok(await inIt(c, o.sleep.session, [edit('law', 1, 'Mine.')]))), [
      [0, 'law', 'protected'],
    ])
  })

  it('L4: what changed since they were shown it waits, and it says to show it again', async () => {
    const ways: Record<string, (b: B) => Promise<unknown>> = {
      'edited by hand': (b) => byHand(b, edit('law', 1, 'By hand.')),
      'corrected since': (b) => correct(b, 'law'),
      'a text was purged': async (b) => {
        const id = await kit.entry(b, cole.key, 'The harbour')
        ok(await w.callWeb(boss, 'POST', `/v1/entries/${id}/purge`, { reason: 'Private.' }))
      },
    }
    for (const [what, change] of Object.entries(ways)) {
      const b = await made('law', 'port')
      for (const a of ['law', 'port']) await protect(b, a)
      const { session } = await covering(b, 'law', 'port')
      ok(await inIt(b, session, [edit('port', 1)]))
      await change(b)
      const now = await revision(b, 'law')
      const r = ok(await inIt(b, session, [edit('law', now, 'Mine.')]))
      const [held] = r.held as Held[]
      assert.deepEqual([held?.address, held?.changed], ['law', true], what)
      assert.match(String(held?.detail), CHANGED, what)
      assert.equal(await revision(b, 'law'), now, what)
      // Shown again, they are covered again. The proposal it left is about it by now, so it is named.
      w.advance(1000)
      const again = await covering(b, 'law')
      assert.equal(again.session, session)
      assert.equal(ok(await inIt(b, session, [edit('law', now, 'Mine.')])).status, 'applied', what)
    }
  })

  it('a retry with the same request key gets the same answer, also why it waits', async () => {
    const b = await made('law', 'port')
    for (const a of ['law', 'port']) await protect(b, a)
    const { session } = await covering(b, 'law', 'port')
    await byHand(b, edit('port', 1, 'By hand.'))
    const send = () => inIt(b, session, [edit('law', 1), edit('port', 2)], { requestKey: 'k1' })
    const [first, second] = [ok(await send()), ok(await send())]
    assert.deepEqual([second.held, second.pages, second.undo], [first.held, first.pages, first.undo])
    assert.match(String((second.held as Held[])[0]?.detail), CHANGED)
    assert.equal(await revision(b, 'law'), 2)
  })

  it('a merge writes in all that link to the page it takes in: each that is blocked has to be covered', async () => {
    const b = await made('law', 'old')
    await byHand(b, create('one', { links: [{ kind: 'related', to: 'old' }] }))
    await byHand(b, create('two', { links: [{ kind: 'related', to: 'old' }] }))
    for (const a of ['law', 'one']) await protect(b, a)
    await correct(b, 'two')
    const merge = { op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'The same.' }
    const { session } = await covering(b, 'law', 'one')
    assert.deepEqual(heldOf(ok(await inIt(b, session, [merge]))), [[0, 'two', 'correction']])
    await covering(b, 'two')
    assert.equal(ok(await inIt(b, session, [merge])).status, 'applied')
    assert.deepEqual(await outcomes(b), { law: 'changed', one: null, two: null })
    // Those linked again are as the cleanup left them: it goes on with them.
    assert.deepEqual(ok(await inIt(b, session, [edit('one', 1), edit('two', 1)])).held, [])
  })

  it('a link against a page that a person corrected, and an address that they corrected', async () => {
    const b = await made('free', 'law')
    await protect(b, 'free')
    await correct(b, 'law')
    await correct(b, 'new', 'Not there.', true)
    const against = { op: 'link', address: 'free', kind: 'contradicts', to: 'law', reason: 'It does.' }
    const { session } = await covering(b, 'free')
    assert.deepEqual(heldOf(ok(await inIt(b, session, [against]))), [[0, 'law', 'correction']])
    await covering(b, 'law')
    assert.equal(ok(await inIt(b, session, [against])).status, 'applied')
    // Nobody was shown the correction of an address with no page: it is in no list by itself.
    const r = ok(
      await inIt(
        b,
        session,
        [create('new'), { op: 'move', address: 'free', to: 'new', reason: 'So.' }].slice(0, 1),
      ),
    )
    assert.deepEqual(heldOf(r), [[0, 'new', 'correction']])
    assert.deepEqual(
      heldOf(ok(await inIt(b, session, [{ op: 'move', address: 'free', to: 'new', reason: 'So.' }]))),
      [[0, 'new', 'correction']],
    )
  })

  it('L1: what a person marked as fine goes when both its pages are covered, and not with one', async () => {
    const b = await made('x')
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    await protect(b, 'x')
    const unlink = { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'They agree.' }
    const { session } = await covering(b, 'y')
    assert.deepEqual(heldOf(ok(await inIt(b, session, [unlink]))), [[0, 'y', 'marked']])
    await covering(b, 'x')
    assert.equal(ok(await inIt(b, session, [unlink])).status, 'applied')
    assert.equal((await w.db.query('SELECT 1 FROM wiki_debates WHERE brain_id = $1', [b.id])).length, 0)
    // Both are as it left them, with no mark by now, also the one that only lost its mark.
    assert.deepEqual(ok(await inIt(b, session, [edit('x', 1), edit('y', 2)])).held, [])

    // Two titles that are of two things, and a merge of both.
    const c = await brain()
    for (const a of ['p', 'q']) await byHand(c, create(a, { title: 'The same title' }))
    await different(c, 'p', 'q')
    const merge = { op: 'merge', address: 'p', from: 'q', body: 'Both.', reason: 'The same.' }
    const one = await covering(c, 'p')
    assert.deepEqual(heldOf(ok(await inIt(c, one.session, [merge]))), [[0, 'p', 'marked']])
    await covering(c, 'q')
    assert.equal(ok(await inIt(c, one.session, [merge])).status, 'applied')

    // Going back to a title of before, which is not what they judged.
    const d = await brain()
    await byHand(d, create('p', { title: 'Another' }))
    await byHand(d, { op: 'edit', address: 'p', baseRevision: 1, title: 'The same title', reason: 'So.' })
    await byHand(d, create('q', { title: 'The same title' }))
    await different(d, 'p', 'q')
    const back = { op: 'revert', address: 'p', toRevision: 1, reason: 'So.' }
    const two = await covering(d, 'p')
    assert.deepEqual(heldOf(ok(await inIt(d, two.session, [back]))), [[0, 'p', 'marked']])
    await covering(d, 'q')
    assert.equal(ok(await inIt(d, two.session, [back])).status, 'applied')
  })

  it('of a mark, it also says when it is the other page that changed since', async () => {
    const b = await made('x')
    await byHand(b, create('y', { links: [{ kind: 'contradicts', to: 'x' }] }))
    await debate(b, 'x', 'y')
    const { session } = await covering(b, 'x', 'y')
    await byHand(b, edit('x', 1, 'By hand.'))
    const unlink = { op: 'unlink', address: 'y', kind: 'contradicts', to: 'x', reason: 'They agree.' }
    const [held] = ok(await inIt(b, session, [unlink])).held as Held[]
    assert.deepEqual([held?.reason, held?.changed], ['marked', true])
  })

  it('a page that takes in one that was corrected is corrected too: it has to be shown again', async () => {
    const b = await made('law', 'old')
    await protect(b, 'law')
    await correct(b, 'old')
    const { session } = await covering(b, 'law', 'old')
    const merge = { op: 'merge', address: 'law', from: 'old', body: 'Both.', reason: 'The same.' }
    assert.equal(ok(await inIt(b, session, [merge])).status, 'applied')
    const [held] = ok(await inIt(b, session, [edit('law', 2)])).held as Held[]
    assert.deepEqual([held?.address, held?.changed], ['law', true])
  })

  it('what somebody else writes in a covered page meanwhile is not taken for its own', async () => {
    const b = await made('law', 'free')
    await protect(b, 'law')
    const { session } = await covering(b, 'law')
    ok(await inIt(b, session, [edit('law', 1)]))
    await byHand(b, edit('law', 2, 'By hand.'))
    // A change of its own of something else does not bring it up to date either.
    ok(await inIt(b, session, [edit('free', 1)]))
    assert.equal((ok(await inIt(b, session, [edit('law', 3)])).held as Held[])[0]?.changed, true)
  })

  it('L6, L10: the next one waits when they curate no more or it is turned off; a revoked key does nothing', async () => {
    const b = await made('law')
    await protect(b, 'law')
    const { session } = await covering(b, 'law')
    const key = cora.key
    await w.member(b.slug, cora.id, 'contributor')
    const held = [[0, 'law', 'protected']]
    assert.deepEqual(heldOf(ok(await inIt(b, session, [edit('law', 1)], {}, key))), held)
    await w.member(b.slug, cora.id, 'curator')
    await settings(b, { cleanupEnabled: false })
    assert.deepEqual(heldOf(ok(await inIt(b, session, [edit('law', 1)]))), held)
    await settings(b, { cleanupEnabled: true })
    const c = await made('law')
    await protect(c, 'law')
    const other = await w.token(cora.id)
    const { list: l } = await list(c, ['law'], other)
    const o = ok(await tryClean(c, { list: l.id, items: 'all' }, other)).sleep as { session: string }
    await w.db.query(
      'UPDATE credentials SET revoked_at = $1 WHERE id = (SELECT credential_id FROM sleeps WHERE session_id = $2)',
      [w.clock(), o.session],
    )
    refused(await inIt(c, o.session, [edit('law', 1)], {}, other), 401, 'key_revoked')
    assert.equal(await revision(c, 'law'), 1)
  })

  it('the key with the standing permission writes what it covers directly, corrected too; the rest of what is corrected waits', async () => {
    const b = await made('port', 'gate')
    for (const a of ['port', 'gate']) await correct(b, a)
    const key = await w.token(cora.id)
    await kit.letWrite(b, key)
    const { list: l } = await list(b, ['port'], key)
    const o = ok(await tryClean(b, { list: l.id, items: [await idOf(b, 'port')] }, key)).sleep as {
      session: string
    }
    const write = (session: Json) => kit.write(b, key, [edit('port', 1), edit('gate', 1)], session)
    const r = ok(await write({ session: o.session }))
    assert.deepEqual([r.applied, heldOf(r)], [true, [[1, 'gate', 'correction']]])
    assert.deepEqual([await revision(b, 'port'), await revision(b, 'gate')], [2, 1])
    // With nothing that waits, one after the other.
    for (const n of [2, 3])
      assert.deepEqual(ok(await kit.write(b, key, [edit('port', n)], { session: o.session })).held, [])
    // Whoever has not the standing one proposes, as before.
    refused(
      await kit.write(b, cora.key, [edit('port', 2)], { session: o.session }),
      403,
      'wiki_write_not_allowed',
    )
  })

  it('asking first says what would wait, with the session and without it', async () => {
    const b = await made('law')
    await protect(b, 'law')
    const { session } = await covering(b, 'law')
    const check = (o: Json) =>
      w.call(cora.key, 'POST', `/v1/brains/${b.slug}/wiki/check`, { ops: [edit('law', 1)], ...o })
    assert.deepEqual(
      [heldOf(ok(await check({}))).length, heldOf(ok(await check({ session }))).length],
      [1, 0],
    )
    assert.equal(await revision(b, 'law'), 1)
    assert.deepEqual(await outcomes(b), { law: null })
  })
})
