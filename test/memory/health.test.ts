// Spec learning-memory E (plan §11.2.8, T026; CA-E1, E2, E3, E5, E7, E8; gate E): Memory health of the test brain is
// what was counted by hand before the panel existed (test/fixtures/memory-brain). Built on the World clock across three
// weeks (plan §11.X H8); read at the fixed «now». Only curators read it; anyone else gets 403, a non-member the 404 of a
// brain that does not exist.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { after, before, describe, it } from 'node:test'
import { build, type Ids, NOW, SLUG } from '../fixtures/memory-brain/build.ts'
import { skipPg } from '../helpers/pg.ts'
import { type World, world } from '../helpers/world.ts'

type Json = Record<string, unknown>
const expected = JSON.parse(
  await readFile(new URL('../fixtures/memory-brain/expected.json', import.meta.url), 'utf8'),
) as { health: Json; counts: Record<string, Json>; lines: number }

describe('Memory health of the test brain (spec learning-memory E)', { skip: skipPg }, () => {
  let w: World
  let ids: Ids
  let cora: string
  let health: Json
  // The product's answer, with ids written back as the names of build.ts, to compare with the hand count.
  const named = (v: unknown): unknown => {
    const name = new Map(Object.entries(ids.items).map(([k, id]) => [id, k]))
    const walk = (x: unknown): unknown => {
      if (typeof x === 'string') {
        let s = x
        for (const [id, n] of name) s = s.replaceAll(id, `{${n}}`)
        return s.replaceAll(`/b/${SLUG}/`, '/b/{slug}/')
      }
      if (Array.isArray(x)) return x.map(walk)
      if (x && typeof x === 'object')
        return Object.fromEntries(
          Object.entries(x).map(([k, y]) =>
            k === 'id' ? ['item', String(walk(y)).slice(1, -1)] : [k, walk(y)],
          ),
        )
      return x
    }
    return walk(v)
  }

  before(async () => {
    w = await world()
    ids = await build(w)
    w.advance(Date.parse(NOW) - w.clock().getTime())
    cora = (await w.db.one<{ id: string }>("SELECT id FROM accounts WHERE name = 'Cora'"))?.id as string
    const r = await w.callWeb(await w.web(cora), 'GET', `/v1/brains/${SLUG}/memory/health?weeks=3`)
    assert.equal(r.status, 200, r.text)
    health = r.body
  })
  after(async () => w.close())

  it('every figure but the most used is the hand count', () => {
    const got = named(health) as Json
    // Who marked each misleading item and whether it was acted on came after the hand count (usability T2, U-4):
    // checked on their own, then left out of the comparison with the frozen figures.
    const mis = got.misleading as Json[]
    assert.deepEqual(
      mis.map((x) => [x.state, (x.by as Json)?.name]),
      [['open', 'Cora']],
    )
    for (const x of mis) {
      delete x.by
      delete x.state
    }
    // Since 0.14.0 (learning-memory D2) the last summary that goes in by rule is one's own: the one of another account that
    // the hand count has as «priority» is there by what it is worth, so it counts as «recent» (README, «Since then»).
    const via = (got.usage as { byVia: Json[] }).byVia
    const recent = via.find((x) => x.key === 'recent') as { shown: number; used: number; rate: number }
    assert.deepEqual([recent.shown, recent.used, via.some((x) => x.key === 'priority')], [19, 5, false])
    assert.ok(Math.abs(recent.rate - 5 / 19) < 1e-9, `${recent.rate}`)
    recent.shown -= 1
    recent.rate = recent.used / recent.shown
    via.unshift({ key: 'priority', rate: 0, shown: 1, used: 0 })
    via.sort((a, b) => (String(a.key) < String(b.key) ? -1 : 1))
    // Since tranche 3c: the candidates and the most useful, counted by hand from the same table (README, «Since then»).
    assert.deepEqual([got.candidates, got.availableFrom], [{ count: 0, items: [] }, { sleep: 'tranche 4' }])
    got.candidates = null
    got.availableFrom = expected.health.availableFrom
    const useful = (got.mostUseful as Json[]).map((x) => [x.item, x.usefulness])
    assert.deepEqual(
      [useful.slice(0, 2).sort(), useful[2], useful.slice(3).sort()],
      [
        [
          ['E4', 1.231],
          ['E7', 1.231],
        ],
        ['P1', 1.2],
        [
          ['E1', 1.091],
          ['E10', 1.091],
          ['E2', 1.091],
        ],
      ],
    )
    delete got.mostUseful
    for (const k of Object.keys(expected.health)) {
      if (k === 'mostUsed') continue
      assert.deepEqual(got[k], expected.health[k], k)
    }
    assert.deepEqual(Object.keys(got).sort(), Object.keys(expected.health).sort())
  })

  it('a page that a session of before v0.16 says nobody had seen counts as any other page', async () => {
    const pages = await w.db.query(
      "UPDATE session_items SET origin = 'page_unreviewed' WHERE origin = 'page_reviewed' RETURNING used",
    )
    assert.ok(pages.length > 0)
    const r = await w.callWeb(await w.web(cora), 'GET', `/v1/brains/${SLUG}/memory/health?weeks=3`)
    const usage = (x: Json) => x.usage as { byOrigin: Json[] }
    assert.deepEqual(usage(r.body), usage(health))
    assert.ok(usage(r.body).byOrigin.some((x) => x.key === 'page_reviewed'))
  })

  it('the most used: by «for», each run of equal «for» as a set, ties by id in the product', () => {
    const got = (named(health) as { mostUsed: Json[] }).mostUsed
    // A page says its address, for the web (usability T2, U-1); not part of the hand count.
    assert.deepEqual(
      got.filter((x) => x.kind === 'page').map((x) => x.address),
      ['ibex-guide'],
    )
    for (const x of got) delete x.address
    const want = expected.health.mostUsed as Json[]
    assert.equal(got.length, want.length)
    const runs = (xs: Json[]) => {
      const m = new Map<string, Set<string>>()
      for (const x of xs) m.set(String(x.for), (m.get(String(x.for)) ?? new Set()).add(JSON.stringify(x)))
      return [...m].map(([f, s]) => [f, [...s].sort()])
    }
    assert.deepEqual(runs(got), runs(want))
    const raw = (health as { mostUsed: { id: string; for: string }[] }).mostUsed
    for (let i = 1; i < raw.length; i++) {
      const [a, b] = [raw[i - 1], raw[i]] as [{ id: string; for: string }, { id: string; for: string }]
      assert.ok(Number(a.for) > Number(b.for) || (a.for === b.for && a.id < b.id), `${a.id} before ${b.id}`)
    }
  })

  it('the counts of every item and the lines of the register are the hand count', async () => {
    const web = await w.web(cora)
    for (const [n, want] of Object.entries(expected.counts)) {
      const r = await w.callWeb(web, 'GET', `/v1/brains/${SLUG}/items/${ids.items[n]}/evidence`)
      assert.equal(r.status, 200, `${n}: ${r.text}`)
      assert.deepEqual(r.body.counts, want, n)
    }
    const lines = await w.db.one<{ n: number }>(
      'SELECT count(*)::int AS n FROM evidence WHERE brain_id = $1',
      [ids.brain],
    )
    assert.equal(lines?.n, expected.lines)
  })

  it('CA-E3: a contributor and a reader get 403; a non-member gets the 404 of a brain that does not exist, byte for byte', async () => {
    const coleKey = (await w.person('Cole2')).key
    const reader = await w.person('Rita')
    await w.member(SLUG, reader.id, 'reader')
    const cole = ids.accounts.cole
    const coleWeb = await w.web(cole)
    assert.equal((await w.callWeb(coleWeb, 'GET', `/v1/brains/${SLUG}/memory/health`)).status, 403)
    assert.equal((await w.call(reader.key, 'GET', `/v1/brains/${SLUG}/memory/health`)).status, 403)
    const none = await w.call(coleKey, 'GET', `/v1/brains/${SLUG}/memory/health`)
    const missing = await w.call(coleKey, 'GET', '/v1/brains/no-such-brain/memory/health')
    assert.equal(none.status, 404)
    assert.equal(none.text, missing.text)
    assert.equal((await w.call(coleKey, 'GET', `/v1/brains/${SLUG}/memory/health?weeks=53`)).status, 404)
  })

  it('weeks: 1 to 52, 12 by default', async () => {
    const web = await w.web(cora)
    const d = await w.callWeb(web, 'GET', `/v1/brains/${SLUG}/memory/health`)
    assert.equal((d.body.window as { weeks: number }).weeks, 12)
    assert.equal((d.body.weeks as unknown[]).length, 12)
    for (const bad of ['0', '53', 'x'])
      assert.equal(
        (await w.callWeb(web, 'GET', `/v1/brains/${SLUG}/memory/health?weeks=${bad}`)).status,
        400,
        bad,
      )
  })
})
