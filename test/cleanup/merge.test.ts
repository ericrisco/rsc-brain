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
    it('a correction that one merge brings to a page, the next one of the same call does not drop', async () => {
      const b = await brain()
      await pages(b, 'law', 'free', 'end')
      const said = await correct(b, 'law')
      // Cited by the page, and about none.
      await w.db.query("UPDATE entries SET refs = '{}' WHERE id = $1", [said])
      await byHand(b, { ...edit('law', 1), sources: [{ entryId: said }] })
      const s = await covering(b, ['law'])
      ok(
        await inIt(b, s.session, [
          merge('free', 'law'),
          merge('end', 'free', { dropSources: [{ entryId: said }] }),
        ]),
      )
      const cites = await w.db.query(
        "SELECT 1 FROM page_sources s JOIN pages p ON p.id = s.page_id WHERE s.entry_id = $1 AND p.status = 'current'",
        [said],
      )
      assert.equal(cites.length, 1, 'a page in force cites it')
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
    it('not when the agent itself makes it be about another correction, that nobody was shown', async () => {
      const b = await brain()
      await pages(b, 'law', 'port', 'far')
      await correct(b, 'law')
      await correct(b, 'port')
      const other = await correct(b, 'far', 'Nor this.')
      const s = await covering(b, ['law', 'port'])
      const cites = { ...edit('law', 1), sources: [{ entryId: other }] }
      assert.deepEqual(heldOf(await inIt(b, s.session, [cites, merge('law', 'port')])), [])
      assert.deepEqual(heldOf(await inIt(b, s.session, [edit('law', 3)])), [['correction', true]])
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

  describe('C2: both pages of a known debate, in one change', () => {
    const marks = (b: B) =>
      w.db.query(
        `SELECT p.address AS a, q.address AS b, d.reason, d.acknowledged_at AS at, d.key_name AS key FROM wiki_debates d
           JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b WHERE d.brain_id = $1 ORDER BY 1, 2`,
        [b.id],
      )
    const ended = (b: B) =>
      w.db.query('SELECT page_id, other_page, why FROM wiki_health_ended WHERE brain_id = $1 ORDER BY 1, 2', [
        b.id,
      ])
    // a and b contradict each other, and a person marked it. Then a goes into c, and b into d.
    const cleaning = async (already: boolean) => {
      const b = await brain()
      await pages(b, 'a', 'b', 'c', 'd')
      const against = (x: string, y: string) =>
        byHand(b, { op: 'link', address: x, kind: 'contradicts', to: y, reason: 'R.' })
      await against('a', 'b')
      if (already) await against('c', 'd')
      await kit.debate(b, 'a', 'b')
      const was = [await marks(b), await ended(b)]
      w.advance(1000)
      const s = await covering(b, ['a', 'b'])
      const r = ok(await inIt(b, s.session, [merge('c', 'a'), merge('d', 'b')]))
      assert.deepEqual(r.held, [])
      const [m] = await marks(b)
      assert.deepEqual([m?.a, m?.b].sort(), ['c', 'd'])
      assert.deepEqual(m?.reason, was[0]?.[0]?.reason)
      return { b, s, was, change: String(r.undo) }
    }
    for (const already of [false, true]) {
      const and = already ? ', which contradicted each other already' : ''
      it(`the mark goes to the two that stay${and}; undoing the cleanup leaves it where it was, and nothing else`, async () => {
        const { b, s, was } = await cleaning(already)
        ok(await kit.undoSleep(s.id))
        assert.deepEqual([await marks(b), await ended(b)], was)
      })
      it(`and undone by the agent, and that undone${and}: each time it is where it was`, async () => {
        const { b, s, was, change } = await cleaning(already)
        // The marks are of a person, and a key takes none off: here all is an agent's.
        await w.db.query("UPDATE wiki_debates SET key_name = 'k' WHERE brain_id = $1", [b.id])
        await w.db.query("UPDATE cleanup_marks SET key_name = 'k' WHERE brain_id = $1", [b.id])
        await kit.letWrite(b, cora.key)
        ok(await kit.undoChange(change, cora.key, { session: s.session }))
        const places = async () => (await marks(b)).map((m) => [m.a, m.b].sort().join())
        assert.deepEqual([await places(), (await ended(b)).length], [['a,b'], was[1]?.length])
        const [undo] = await w.db.query(
          `SELECT c.id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.brain_id = $1 AND l.kind = 'undo'`,
          [b.id],
        )
        ok(await kit.undoChange(undo?.id, cora.key, { session: s.session }))
        assert.deepEqual(await places(), ['c,d'])
        ok(await kit.undoSleep(s.id))
        assert.deepEqual([await places(), (await ended(b)).length], [['a,b'], was[1]?.length])
      })
    }
    it('undone in part, a mark that went to pages that stay is theirs still', async () => {
      const b = await brain()
      const titles = { x: 'Boats', y: 'Ropes', z: 'Tides', p: 'Nets', q: 'Sails', r: 'Cranes' }
      for (const a of ['x', 'z', 'p', 'r'] as const) await byHand(b, create(a, { title: titles[a] }))
      for (const [a, to] of [
        ['y', 'z'],
        ['q', 'r'],
      ] as const) {
        await byHand(b, create(a, { title: titles[a], links: [{ kind: 'contradicts', to }] }))
        await kit.debate(b, a, to)
        w.advance(1000)
      }
      const s = await covering(b, ['y', 'z', 'q', 'r'])
      ok(await inIt(b, s.session, [merge('x', 'y'), merge('p', 'q')]))
      await kit.done(s.id, cora.key)
      const marks = async () =>
        (
          await w.db.query(
            `SELECT ARRAY[least(p.title, q.title), greatest(p.title, q.title)] AS of FROM wiki_debates d
               JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b WHERE d.brain_id = $1 ORDER BY 1`,
            [b.id],
          )
        ).map((m) => m.of)
      assert.deepEqual(await marks(), [
        ['Boats', 'Tides'],
        ['Cranes', 'Nets'],
      ])
      w.advance(1000)
      await byHand(b, edit('p', 2, 'By hand.'))
      ok(await kit.undoSleep(s.id, { partial: true }))
      assert.deepEqual(await marks(), [
        ['Cranes', 'Nets'],
        ['Ropes', 'Tides'],
      ])
    })

    it('two marks that become one: both are there again', async () => {
      const b = await brain()
      await pages(b, 'a', 'b', 'c', 'd')
      for (const x of ['a', 'b']) {
        await byHand(b, { op: 'link', address: x, kind: 'contradicts', to: 'c', reason: 'R.' })
        await kit.debate(b, x, 'c')
      }
      const was = [await marks(b), await ended(b)]
      w.advance(1000)
      const s = await covering(b, ['a', 'b', 'c'])
      ok(await inIt(b, s.session, [merge('d', 'a'), merge('d', 'b')]))
      assert.equal((await marks(b)).length, 1)
      ok(await kit.undoSleep(s.id))
      assert.deepEqual([await marks(b), await ended(b)], was)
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

    for (const [how, at, op] of [
      [
        'a new page that takes its place',
        'new',
        create('new', { links: [{ kind: 'supersedes', to: 'law' }] }),
      ],
      [
        'a link that says so',
        'open',
        { op: 'link', address: 'open', to: 'law', kind: 'supersedes', reason: 'So.' },
      ],
      [
        'its state',
        'open',
        { op: 'status', address: 'law', status: 'superseded', supersededBy: 'open', reason: 'So.' },
      ],
    ] as [string, string, Json][])
      it(`N1: ${how} is protected as it was, and undoing it gives that back, and undoing that protects it again`, async () => {
        const b = await brain()
        await pages(b, 'law', 'open')
        await protect(b, 'law')
        const was = await guards(b)
        const s = await covering(b, ['law'])
        const r = ok(await inIt(b, s.session, [op]))
        assert.deepEqual([r.held, await guards(b)], [[], { law: was.law, [at]: was.law }])
        assert.deepEqual(heldOf(await kit.propose(b, cole.key, [edit(at, await revision(b, at))])), [
          ['protected', false],
        ])
        await kit.letWrite(b, cora.key)
        await kit.done(s.id, cora.key)
        const now = await guards(b)
        ok(await kit.undoChange(r.undo, cora.key))
        assert.deepEqual(await guards(b), was)
        const undo = await w.db.one(
          "SELECT c.id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.brain_id = $1 AND l.kind = 'undo'",
          [b.id],
        )
        ok(await kit.undoChange(undo?.id, cora.key))
        assert.deepEqual(await guards(b), now, 'and that undone')
      })
    const status = (address: string, by: string) => ({
      op: 'status',
      address,
      status: 'superseded',
      supersededBy: by,
      reason: 'So.',
    })
    for (const [how, into] of [
      ['its state', (a: string) => status(a, 'open')],
      ['a link', (a: string) => ({ op: 'link', address: 'open', to: a, kind: 'supersedes', reason: 'So.' })],
      ['a merge', (a: string) => merge('open', a)],
    ] as [string, (a: string) => Json][])
      it(`one that took the place of two, by ${how}, is protected until neither is under it`, async () => {
        // Undone one by one in each order, and all at once after one of them: the last, when both wrote the page. Once the
        // first of two merges is undone, the page has not the address that the second would give back.
        const orders: (number | 'all')[][] = [how === 'a merge' ? [0] : [0, 1], [1, 0], [1, 'all']]
        if (how === 'its state') orders.push([0, 'all'])
        for (const order of orders) {
          const b = await brain()
          await pages(b, 'law', 'port', 'open')
          await protect(b, 'law')
          w.advance(1000)
          await protect(b, 'port')
          // For it to be covered too: the second change of it is of a protected page.
          await correct(b, 'open')
          const was = await guards(b)
          const s = await covering(b, ['law', 'port', 'open'])
          const undos: unknown[] = []
          for (const a of ['law', 'port']) undos.push(ok(await inIt(b, s.session, [into(a)])).undo)
          // A change of one that is under it already does not put it there.
          if (how === 'its state' && !order.includes('all')) {
            const [law, port] = [await kit.revision(b, 'law'), await kit.revision(b, 'port')]
            ok(await inIt(b, s.session, [edit('law', Number(law))]))
            ok(await inIt(b, s.session, [edit('port', Number(port))]))
          }
          await kit.done(s.id, cora.key)
          assert.deepEqual(Object.keys(await guards(b)), ['law', 'open', 'port'])
          const undo = async (x: unknown) =>
            x === 'all'
              ? ok(await kit.undoSleep(s.id))
              : ok(
                  await w.callWeb(cora.web, 'POST', `/v1/wiki/changes/${undos[x as number]}/undo`, {
                    overwrite: ['law', 'port', 'open'],
                  }),
                )
          const what = JSON.stringify(order)
          await undo(order[0])
          // One that was linked or merged into it is undone with what came after it in that page.
          const under = await w.db.query(
            `SELECT 1 FROM pages y JOIN pages x ON x.id = y.superseded_by WHERE x.brain_id = $1 AND x.address = 'open' AND y.protected`,
            [b.id],
          )
          assert.equal('open' in (await guards(b)), under.length > 0, what)
          if (order.length === 1) continue
          await undo(order[1])
          assert.deepEqual(await guards(b), was, what)
        }
      })
    it('one that had taken the place of a protected one before the cleanup is as it was, though it is said again', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await byHand(b, status('law', 'open'))
      await protect(b, 'law')
      const was = await guards(b)
      const s = await covering(b, ['law'])
      ok(await inIt(b, s.session, [status('law', 'open')]))
      assert.deepEqual(await guards(b), was)
      ok(await kit.undoSleep(s.id))
      assert.deepEqual(await guards(b), was)
    })
    it('a covered page that the cleanup protects by the state of another is still covered; not once a person says so', async () => {
      const after = async (person: (b: B) => Promise<unknown>, before = false) => {
        const b = await brain()
        await pages(b, 'law', 'open')
        await protect(b, 'law')
        await correct(b, 'open')
        const s = await covering(b, ['law', 'open'])
        if (before) await person(b)
        ok(await inIt(b, s.session, [status('law', 'open')]))
        w.advance(1000)
        if (!before) await person(b)
        return heldOf(await inIt(b, s.session, [edit('open', 1)]))
      }
      const again = async (b: B) => {
        await protect(b, 'open', false)
        await protect(b, 'open')
      }
      assert.deepEqual(await after(async () => {}), [])
      assert.notDeepEqual(await after(again), [], 'protected anew since')
      assert.notDeepEqual(await after((b) => protect(b, 'open', false)), [], 'open since')
      assert.notDeepEqual(await after((b) => protect(b, 'open'), true), [], 'protected before')
    })
    it('N1: also of two new ones that link each other; and outside a cleanup nothing is, as before', async () => {
      const b = await brain()
      await pages(b, 'law', 'open')
      await protect(b, 'law')
      const was = await guards(b)
      const s = await covering(b, ['law'])
      ok(
        await inIt(b, s.session, [
          create('index', { links: [{ kind: 'related', to: 'part' }] }),
          create('part', {
            links: [
              { kind: 'part-of', to: 'index' },
              { kind: 'supersedes', to: 'law' },
            ],
          }),
        ]),
      )
      assert.deepEqual(Object.keys(await guards(b)), ['law', 'part'])
      ok(await kit.undoSleep(s.id))
      assert.deepEqual(await guards(b), was)
      await kit.letWrite(b, cora.key)
      ok(await kit.propose(b, cora.key, [create('later', { links: [{ kind: 'supersedes', to: 'law' }] })]))
      assert.deepEqual(await guards(b), was)
    })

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

    it('a page that stays when it is undone in part keeps the protection that it got', async () => {
      const b = await brain()
      await pages(b, 'law', 'open', 'free')
      await protect(b, 'law')
      const s = await covering(b, ['law'])
      ok(await inIt(b, s.session, [merge('open', 'law'), edit('free', 1)]))
      await kit.done(s.id, cora.key)
      const now = await guards(b)
      w.advance(1000)
      await byHand(b, edit('open', 2, 'By hand.'))
      const out = ok(await kit.undoSleep(s.id, { partial: true }))
      assert.deepEqual(
        [(out.undone as Json[]).map((x) => x.address), (out.notUndone as Json[]).map((x) => x.address)],
        [['free'], ['open', 'law']],
      )
      assert.deepEqual(await guards(b), now)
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
