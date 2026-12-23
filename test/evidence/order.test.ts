// Two facts at once give the same in any order (spec learning-memory C2): the facts of each day, given in any order by the
// keys of one account on one item, leave the same counts, that day and after. Each random plan of three days is played
// in several orders, each day shuffled, on an item of its own. RSC_EVIDENCE_SEEDS adds plans (default 40).
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import type { Ctx } from '../../src/domain/context.ts'
import { type FactInput, recount } from '../../src/domain/evidence.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'
import { asAccount, record } from './helpers.ts'

const DAY = 86_400_000
type Step = { key: number; fact: FactInput['fact'] }

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('the order of the facts of a day changes nothing (spec learning-memory C2)', {
  skip: skipPg,
}, () => {
  let w: World
  let key: string
  let me: Ctx
  let brainId: string
  let items = 0

  before(async () => {
    w = await world()
    const cur = await w.person('Cora')
    key = cur.key
    await w.call(key, 'POST', '/v1/brains', { slug: 'od', purpose: 'Order.' })
    brainId = String((await w.db.one("SELECT id FROM brains WHERE slug = 'od'"))?.id)
    me = asAccount(w, (await w.service('Fab')).id)
  })
  after(async () => w.close())

  // What a plan leaves: the counts of the item after each day.
  const play = async (days: Step[][]) => {
    items += 1
    const from = w.now
    const r = await w.call(key, 'POST', '/v1/brains/od/entries', {
      type: 'fact',
      title: `Item ${items}`,
      content: `Number ${items}.`,
    })
    const itemId = (r.body.receipt as { entryId: string }).entryId
    const left = []
    let n = 0
    for (const day of days) {
      for (const s of day) {
        n += 1
        const id = `run:${itemId}:${s.key}`
        await record(me, [
          {
            brainId,
            kind: 'entry',
            itemId,
            fact: s.fact,
            session: { id, evidenceKey: id, work: 'task' },
            cause: `c${n}`,
          },
        ])
      }
      const c = await w.db.one('SELECT ev_for::text AS f, ev_against::text AS a FROM entries WHERE id = $1', [
        itemId,
      ])
      left.push(`${c?.f}/${c?.a}`)
      w.advance(DAY)
    }
    // A minute later each time, for the limit of requests.
    w.now = new Date(from.getTime() + 60_000)
    return left
  }

  it('the cases the last review found', async () => {
    const [A, B] = [0, 1]
    const u = (k: number): Step => ({ key: k, fact: 'used' })
    const n = (k: number): Step => ({ key: k, fact: 'unused' })
    // A did not use it one day and uses it the next, when B uses it too: its «unused» goes, whoever comes first.
    assert.deepEqual(await play([[n(A)], [u(A), u(B)]]), ['1.00/1.25', '1.50/1.00'])
    assert.deepEqual(await play([[n(A)], [u(B), u(A)]]), ['1.00/1.25', '1.50/1.00'])
    // Two that use it the same day are one use, and neither has another left for the next.
    assert.deepEqual(await play([[u(A), u(B)], [u(A)]]), ['1.50/1.00', '1.50/1.00'])
    assert.deepEqual(await play([[u(B), u(A)], [u(A)]]), ['1.50/1.00', '1.50/1.00'])
    // Two that do not are one «unused», which either of them takes back by using it later.
    for (const first of [
      [n(A), n(B)],
      [n(B), n(A)],
    ]) {
      assert.deepEqual(await play([first, [n(A)]]), ['1.00/1.25', '1.00/1.25'])
      assert.deepEqual(await play([first, [u(A)]]), ['1.00/1.25', '1.50/1.00'])
    }
    // A's «unused» was taken back when B used it; another day C's stands for A too, so A using it later takes that back.
    const C = 2
    for (const third of [
      [n(C), n(A)],
      [n(A), n(C)],
    ])
      assert.deepEqual(await play([[n(A), n(B)], [u(B)], third, [u(A)]]), [
        '1.00/1.25',
        '1.50/1.00',
        '1.50/1.25',
        '2.00/1.00',
      ])
    // Only the «unused» of its own day stands for a key: B, that did not use it a day C did, takes nothing off A's.
    for (const second of [
      [u(C), n(B)],
      [n(B), u(C)],
    ])
      assert.deepEqual(await play([[n(A)], second, [u(B)]]), ['1.00/1.25', '1.50/1.25', '2.00/1.25'])
    // The same for what repeats it.
    const r = (k: number): Step => ({ key: k, fact: 'reinforced' })
    assert.deepEqual(await play([[r(A), r(B)], [r(A)]]), ['2.00/1.00', '2.00/1.00'])
    assert.deepEqual(await play([[r(B), r(A)], [r(A)]]), ['2.00/1.00', '2.00/1.00'])
    assert.deepEqual(await recount(w.db), [])
  })

  it('random plans, each day shuffled: the same counts at the end of every day', async () => {
    const seeds = Math.max(40, Number(process.env.RSC_EVIDENCE_SEEDS ?? 0) / 50)
    for (let seed = 1; seed <= seeds; seed++) {
      const r = rng(seed)
      const pick = <T>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)] as T
      const days = [0, 1, 2].map(() =>
        Array.from({ length: 1 + Math.floor(r() * 4) }, () => ({
          key: Math.floor(r() * 3),
          fact: pick(['used', 'useful', 'unused', 'unused', 'reinforced'] as const),
        })),
      )
      const first = await play(days)
      for (let i = 0; i < 4; i++) {
        const other = days.map((d) =>
          d
            .map((s) => ({ s, at: r() }))
            .sort((a, b) => a.at - b.at)
            .map((x) => x.s),
        )
        assert.deepEqual(await play(other), first, `seed ${seed}: ${JSON.stringify([days, other])}`)
      }
    }
    assert.deepEqual(await recount(w.db), [])
  })
})
