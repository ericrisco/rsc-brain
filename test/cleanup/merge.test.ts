// Merging pages in a cleanup with permission (spec rsc-brain-cleanup-with-permission): what a person said of the page that is
// taken in goes on holding for the one that stays, and all of it goes back when it is undone.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { skipPg } from '../helpers/pg.ts'
import type { Call, World } from '../helpers/world.ts'
import type { B, Json } from '../sleep/kit.ts'
import { cleanupKit } from './kit.ts'

const kit = cleanupKit()
const {
  brain,
  byHand,
  cole,
  cora,
  correct,
  create,
  decide,
  edit,
  idOf,
  inIt,
  list,
  ok,
  protect,
  revision,
  waits,
} = kit
const merge = (address: string, from: string, o: Json = {}) => ({
  op: 'merge',
  address,
  from,
  body: 'Both.',
  reason: 'The same.',
  ...o,
})

describe('merging in a cleanup with permission', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const covering = async (b: B, addresses: string[], key = cora.key) => {
    const { list: l } = await list(b, addresses, key)
    const items = await Promise.all(addresses.map((a) => idOf(b, a)))
    return ok(await kit.tryClean(b, { list: l.id, items }, key)).sleep as { session: string; id: string }
  }
  const pages = async (b: B, ...addresses: string[]) => {
    for (const [i, a] of addresses.entries())
      await byHand(b, create(a, { title: ['Boats', 'Cranes', 'Tides', 'Nets'][i] }))
  }
  const guards = async (b: B) =>
    Object.fromEntries(
      (
        await w.db.query(
          `SELECT address, protected_by AS by, protected_at AS at FROM pages WHERE brain_id = $1 AND protected ORDER BY address`,
          [b.id],
        )
      ).map((r) => [String(r.address), [r.by, (r.at as Date).toISOString()]]),
    )

  const heldOf = (r: Call) => (ok(r).held as Json[]).map((h) => [h.reason, h.changed === true])

  describe('C5: two corrected pages that are covered', () => {
    const cleaning = async (o: Json = {}) => {
      const b = await brain()
      await pages(b, 'law', 'port', 'far')
      const [one, two] = [await correct(b, 'law'), await correct(b, 'port')]
      const s = await covering(b, ['law', 'port'])
      return { b, s, one, two, merged: ok(await inIt(b, s.session, [merge('law', 'port', o)])) }
    }
    it('the one that stays is still covered, with the corrections of both', async () => {
      const { b, s, merged } = await cleaning()
      assert.deepEqual(merged.held, [])
      assert.deepEqual(heldOf(await inIt(b, s.session, [edit('law', 2)])), [])
      assert.deepEqual(heldOf(await inIt(b, s.session, [edit('port', 3)])), [])
      // Outside the cleanup it waits.
      assert.deepEqual(heldOf(await kit.propose(b, cora.key, [edit('law', 4)])), [['correction', false]])
    })
    it('and one after the other in one change', async () => {
      const b = await brain()
      await pages(b, 'law', 'port', 'far')
      for (const a of ['law', 'port', 'far']) await correct(b, a)
      const s = await covering(b, ['law', 'port', 'far'])
      ok(await inIt(b, s.session, [merge('port', 'far'), merge('law', 'port')]))
      assert.deepEqual(heldOf(await inIt(b, s.session, [edit('law', 2)])), [])
    })
    it('also when the page was in a proposal that is approved', async () => {
      const b = await brain()
      await pages(b, 'law', 'port')
      await correct(b, 'law')
      await correct(b, 'port')
      const id = await waits(b, [merge('law', 'port')])
      const { list: l } = await list(b, ['law'])
      const { session } = ok(await kit.tryClean(b, { list: l.id, items: 'all' })).sleep as { session: string }
      ok(await decide(id, 'approve', session))
      assert.deepEqual(heldOf(await inIt(b, session, [edit('law', 2)])), [])
    })
    it('not with another correction since, nor with one of them written again, of either', async () => {
      for (const which of ['another', 'one', 'two'] as const) {
        const { b, s, one, two } = await cleaning()
        if (which === 'another') await correct(b, 'port', 'Nor this.')
        else
          await w.db.query('UPDATE entries SET revision = revision + 1 WHERE id = $1', [
            which === 'one' ? one : two,
          ])
        assert.deepEqual(heldOf(await inIt(b, s.session, [edit('law', 2)])), [['correction', true]], which)
      }
    })
  })

  describe('S1: a protected page into one that is not', () => {
    const ways: [string, (b: B, session: string) => Promise<string>][] = [
      ['by writing', async (b, session) => String(ok(await inIt(b, session, [merge('open', 'law')])).undo)],
      [
        'by approving',
        async (b, session) => {
          const [p] = await w.db.query(
            "SELECT id FROM proposals WHERE brain_id = $1 AND status = 'pending'",
            [b.id],
          )
          return String(ok(await decide(String(p?.id), 'approve', session)).undo)
        },
      ],
    ]
    const cleaning = async (how: string) => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      w.advance(1000)
      if (how === 'by writing') return { b, s: await covering(b, ['law']) }
      await waits(b, [merge('open', 'law')])
      const { sleep } = await kit.clean(b)
      return { b, s: sleep }
    }
    for (const [how, go] of ways) {
      it(`${how}: the one that stays is protected, as that was, and undoing the cleanup gives both back`, async () => {
        const { b, s } = await cleaning(how)
        const was = await guards(b)
        await go(b, s.session)
        const now = await guards(b)
        assert.deepEqual(now, { law: was.law, open: was.law })
        // Whoever has no permission waits now, as with that one.
        const r = ok(await kit.propose(b, cole.key, [edit('open', await revision(b, 'open'))]))
        assert.deepEqual(
          (r.held as Json[]).map((h) => h.reason),
          ['protected'],
        )
        ok(await kit.undoSleep(s.id))
        assert.deepEqual(await guards(b), was)
      })
      it(`${how}: so does undoing that change, by a person or by a key, whose undo can be undone`, async () => {
        const { b, s } = await cleaning(how)
        const was = await guards(b)
        const change = await go(b, s.session)
        await kit.done(s.id, cora.key)
        const now = await guards(b)
        assert.deepEqual(Object.keys(now), ['law', 'open'])
        await kit.letWrite(b, cora.key)
        ok(await kit.undoChange(change, cora.key))
        assert.deepEqual(await guards(b), was)
        const [undo] = await w.db.query(
          `SELECT c.id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.brain_id = $1 AND l.kind = 'undo'`,
          [b.id],
        )
        assert.ok(undo)
        ok(await kit.undoChange(undo?.id, cora.key))
        assert.deepEqual(await guards(b), now)
      })
    }

    it('one after the other, also in one change: each that stays is', async () => {
      const b = await brain()
      await pages(b, 'law', 'open', 'end')
      await protect(b, 'law')
      const was = await guards(b)
      const s = await covering(b, ['law'])
      const r = ok(await inIt(b, s.session, [merge('open', 'law'), merge('end', 'open')]))
      assert.deepEqual(r.held, [])
      assert.deepEqual(Object.keys(await guards(b)), ['end', 'law', 'open'])
      ok(await kit.undoSleep(s.id))
      assert.deepEqual(await guards(b), was)
    })

    it('what a person says of its protection since holds when it is undone', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      const s = await covering(b, ['law'])
      ok(await inIt(b, s.session, [merge('open', 'law')]))
      await kit.done(s.id, cora.key)
      w.advance(1000)
      await protect(b, 'open', false)
      w.advance(1000)
      await protect(b, 'open')
      const now = await guards(b)
      ok(await kit.undoSleep(s.id))
      assert.deepEqual(await guards(b), now)
    })

    it('one that was protected already goes on as it was', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      w.advance(1000)
      await protect(b, 'open')
      const was = await guards(b)
      const s = await covering(b, ['law', 'open'])
      ok(await inIt(b, s.session, [merge('open', 'law')]))
      assert.deepEqual(await guards(b), was)
      ok(await kit.undoSleep(s.id))
      assert.deepEqual(await guards(b), was)
    })

    it('the one that stays is still covered, protected as it is by now', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      await correct(b, 'open')
      const s = await covering(b, ['law', 'open'])
      ok(await inIt(b, s.session, [merge('open', 'law')]))
      assert.deepEqual(ok(await inIt(b, s.session, [edit('open', 2)])).held, [])
      // A person unprotects it: it is not as they left it.
      await protect(b, 'open', false)
      assert.deepEqual(heldOf(await inIt(b, s.session, [edit('open', 3)])), [['correction', true]])
    })

    it('outside a cleanup a key with the permission to write protects nothing, as before', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      await kit.letWrite(b, cora.key)
      ok(await kit.propose(b, cora.key, [merge('open', 'law')]))
      assert.deepEqual(Object.keys(await guards(b)), ['law'])
    })
  })
})
