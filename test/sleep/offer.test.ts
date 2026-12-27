// The small care that nobody asked for, once a day, with what a Sleep would take to a page (spec rsc-brain-sleep, S10, «Un
// poco, sin pedirlo»; plan §9): three things at most, candidates among them; not while somebody does a Sleep, nor the day after
// one. With Sleep off, as in v0.23.0. It is no Sleep, and does not move its hours.
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { careSaving } from '../helpers/care.ts'
import { skipPg } from '../helpers/pg.ts'
import type { World } from '../helpers/world.ts'
import { type B, HOUR, type Json, sleepKit } from './kit.ts'

const kit = sleepKit()
const { brain, open, done, ok, create, stateOf, cole, cora, fab, rita } = kit
const DAY = 24 * HOUR

type Health = Json & {
  checkedAt: string
  todo: { kind: string; count: number; safe: boolean; ops: string[]; how: string }[]
  candidates?: { id: string; title: string }[]
  counts: Record<string, number>
  maintenance: { suggested: boolean }
}

describe('the small care, with candidates (S10)', { skip: skipPg }, () => {
  let w: World
  before(async () => {
    w = await kit.start()
  })
  after(async () => w?.close())

  const renew = async () => {
    for (const p of [cora, cole, rita]) p.key = await w.token(p.id, { days: 365 })
  }
  // So many pages that mention one that is not, which is safe to fix; and so many entries that use has earned a page.
  const has = async (repairs: number, candidates: number): Promise<B & { ids: string[] }> => {
    const b = await brain()
    for (let i = 0; i < repairs; i++) await kit.byHand(b, create(`p/${i}`, { body: `See [[gone/${i}]].` }))
    const ids: string[] = []
    for (let i = 0; i < candidates; i++) ids.push(await kit.candidate(b, `Liked ${i} of ${b.slug}`, 9 - i))
    w.advance(2 * DAY)
    await renew()
    return { ...b, ids }
  }
  const offered = async (b: B, key = cole.key) => (await careSaving(w, key, b.slug)) !== undefined
  const small = async (b: B, key = cole.key, q = '?small=1') =>
    ok(await w.call(key, 'GET', `/v1/brains/${b.slug}/wiki/health${q}`)) as unknown as Health
  const things = (h: Health) => [h.candidates?.map((c) => c.id) ?? [], h.todo.map((t) => [t.kind, t.count])]
  const settings = async (b: B, o: Json) =>
    ok(await w.callWeb(cora.web, 'PUT', `/v1/brains/${b.slug}/wiki/settings`, o))

  it('three things at most: up to two candidates, the most useful, and repairs; three of one when there is none of the other', async () => {
    for (const [repairs, candidates, taken, fixed] of [
      [5, 5, 2, 1],
      [1, 5, 2, 1],
      [5, 1, 1, 2],
      [0, 5, 3, 0],
      [5, 0, 0, 3],
      [2, 1, 1, 2],
    ] as const) {
      const b = await has(repairs, candidates)
      assert.equal(await offered(b), true, `${repairs} and ${candidates}`)
      const h = await small(b)
      assert.deepEqual(
        things(h),
        [
          b.ids.slice(0, taken),
          [...(taken ? [['candidates', taken]] : []), ...(fixed ? [['broken', fixed]] : [])],
        ],
        `${repairs} and ${candidates}`,
      )
      assert.equal(h.maintenance.suggested, true)
    }
  })

  it('each comes with its title and what to do about it, for nobody else to be asked', async () => {
    const b = await has(0, 1)
    const h = await small(b)
    assert.deepEqual(h.candidates, [{ id: b.ids[0], title: `Liked 0 of ${b.slug}` }])
    const [line] = h.todo
    assert.deepEqual([line?.safe, line?.ops], [true, ['edit', 'create']])
    assert.match(String(line?.how), /"entryId"/)
    // Nor who only reads, nor the whole report, which is as it was.
    assert.equal((await small(b, rita.key)).candidates, undefined)
    const all = await small(b, cole.key, '')
    assert.ok(!('candidates' in all) && !all.todo.some((t) => t.kind === 'candidates'))
    assert.equal(all.maintenance.suggested, false)
  })

  it('S10: with Sleep off, what is offered is what v0.23.0 offered: repairs, and nothing when there are none', async () => {
    const [none, some] = [await has(0, 3), await has(4, 3)]
    for (const b of [none, some]) await settings(b, { sleepEnabled: false })
    assert.deepEqual([await offered(none), await offered(some)], [false, true])
    assert.deepEqual(things(await small(none)), [[], []])
    const h = await small(some)
    assert.deepEqual(things(h), [[], [['broken', 3]]])
    assert.ok(!('candidates' in h))
    const s = ok(await w.call(cora.key, 'GET', `/v1/brains/${none.slug}/sleep`))
    assert.deepEqual([s.enabled, s.due, s.why], [false, false, []])
    // A Sleep that a person asks for does not stop those repairs either.
    const b = await has(2, 0)
    await settings(b, { sleepEnabled: false })
    await done((await open(b, fab.key)).sleep.id, fab.key)
    assert.equal(await offered(b), true)
  })

  it('not while somebody does a Sleep, nor in the day after it is closed; one left half done stops nothing', async () => {
    const b = await has(3, 3)
    const { sleep } = await open(b, fab.key)
    assert.equal(await offered(b), false)
    await done(sleep.id, fab.key)
    w.advance(DAY - 1)
    assert.equal(await offered(b), false)
    w.advance(1)
    // The look of the day was not spent on those.
    assert.equal(await offered(b), true)
    const c = await has(3, 3)
    const half = (await open(c, fab.key)).sleep
    ok(await w.call(fab.key, 'POST', `/v1/sessions/${half.session}/end`))
    assert.equal(await offered(c), true)
    // Nor one whose key can do it no more.
    const d = await has(3, 3)
    await open(d, fab.key)
    await w.member(d.slug, fab.id, 'reader')
    assert.equal(await offered(d), true)
  })

  it('once a day, and to do it is no Sleep: its hours, and what was seen, do not move', async () => {
    const b = await has(0, 4)
    assert.equal(await offered(b), true)
    assert.equal(await offered(b), false)
    const [one] = (await small(b)).candidates as { id: string }[]
    const page = create('n/a', { sources: [{ entryId: one?.id }] })
    ok(await kit.propose(b, cole.key, [page], { maintenance: true }))
    assert.equal(await stateOf(b), undefined)
    assert.deepEqual(await w.db.query('SELECT 1 FROM sleeps WHERE brain_id = $1', [b.id]), [])
    // What a page has is no candidate, and the next day there are others: two, beside that page, which no other mentions.
    w.advance(DAY + 1)
    await renew()
    assert.equal(await offered(b), true)
    assert.deepEqual(
      (await small(b)).candidates?.map((c) => c.id),
      b.ids.slice(1, 3),
    )
  })

  it('a candidate that one left is left for all, also for a key that may mark for good', async () => {
    const b = await has(0, 1)
    await kit.letWrite(b, cora.key)
    const h = await small(b)
    assert.equal(h.candidates?.length, 1)
    const said = { note: 'Not worth a page.', checkedAt: h.checkedAt }
    ok(await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/wiki/health/done`, said))
    assert.deepEqual((await small(b, cora.key)).candidates ?? [], [])
  })

  it('what is left for a person is not offered for a week, beside what else was left; a new text is new', async () => {
    const b = await has(1, 2)
    const leaves = async (h: Health, note: string) =>
      ok(
        await w.call(cole.key, 'POST', `/v1/brains/${b.slug}/wiki/health/done`, {
          note,
          checkedAt: h.checkedAt,
        }),
      )
    assert.deepEqual(await leaves(await small(b), 'Not worth a page.'), { left: 3, newer: 0 })
    // No page mentions that one either: what is left later does not take back what was left before.
    assert.deepEqual(things(await small(b)), [[], [['orphans', 1]]])
    await leaves(await small(b), 'It stands alone.')
    w.advance(DAY + 1)
    await renew()
    assert.deepEqual(things(await small(b)), [[], []])
    assert.equal(await offered(b), false)
    // Going through the whole report says nothing of them.
    await leaves(await small(b, cole.key, ''), 'All looked at.')
    assert.deepEqual(things(await small(b)), [[], []])
    const said = { baseRevision: 1, content: 'It is another thing.' }
    ok(await w.call(cole.key, 'PATCH', `/v1/entries/${b.ids[1]}`, said))
    assert.deepEqual(
      (await small(b)).candidates?.map((c) => c.id),
      [b.ids[1]],
    )
    w.advance(7 * DAY)
    await renew()
    assert.deepEqual(
      (await small(b)).candidates?.map((c) => c.id),
      b.ids,
    )
  })
})
