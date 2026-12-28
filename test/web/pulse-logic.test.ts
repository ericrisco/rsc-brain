// The sums behind the Activity page (spec activity-live), free of the DOM: who and where as the page names them, what a
// choice leaves, the drawing, and what is new between two answers (what lights a ribbon).
import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import type { Pulse as ServerPulse } from '../../src/domain/pulse.ts'
import { clientLabel } from '../../web/src/lib/brains.ts'
import {
  type Cut,
  columnsOf,
  countsBy,
  cutOf,
  dayOf,
  doerKey,
  fold,
  layout,
  NO_CUT,
  type Pulse,
  quietFor,
  ribbonsOf,
  rises,
  sum4,
  view,
} from '../../web/src/lib/pulse.ts'
import { setLocale } from '../../web/src/locale.ts'
import { stretch } from '../../web/src/screens/activity/words.ts'

afterEach(() => setLocale('en'))

const who = (id: string, name: string, client: string | null, lastAt = '2026-10-29T10:00:00.000Z') => ({
  kind: 'who' as const,
  id,
  name,
  client,
  service: false,
  lastAt,
  keys: 1,
})
const area = (a: string, title: string | null = null) => ({ kind: 'area' as const, area: a, title, areas: 1 })
const place = (kind: 'journal' | 'several' | 'gone') => ({ kind, area: null, title: null, areas: 0 })

const P: Pulse = {
  now: '2026-10-29T10:07:00.000Z',
  since: '2026-10-28T10:15:00.000Z',
  until: '2026-10-29T10:15:00.000Z',
  own: false,
  lastAt: '2026-10-29T10:00:00.000Z',
  recent: { minutes: 5, reads: 0, searches: 0, writes: 0, wiki: 0 },
  who: [
    who('eric', 'Eric', 'curl/8.7.1'),
    who('eric', 'Eric', 'python-requests/2'),
    who('ana', 'Ana', 'codex'),
  ],
  where: [area('law', 'The law'), place('journal'), place('several')],
  cells: [
    [0, 0, 0, 'reads', 2, 2],
    [0, 1, 0, 'reads', 3, 3],
    [95, 2, 1, 'writes', 1, 0],
    [95, 0, 2, 'reads', 1, 51],
    [40, 2, 0, 'searches', 4, 0],
  ],
}
// The shape the page reads is the one the server sends.
const _same: ServerPulse = P as ServerPulse
void _same

describe('the pulse, as the page reads it', () => {
  it('programs of one person that read the same are one doer; the key is the same in any language', () => {
    const v = view(P)
    assert.deepEqual(
      v.doers.map((d) => [d.key, d.name, d.client]),
      [
        ['eric.api', 'Eric', 'an API client'],
        ['ana.codex', 'Ana', 'Codex'],
      ],
    )
    setLocale('es')
    assert.equal(view(P).doers[0]?.key, 'eric.api')
    assert.equal(view(P).doers[0]?.client, 'un cliente de API')
    assert.equal(doerKey('eric', 'web'), 'eric.web')
    assert.equal(doerKey('eric', null), 'eric.')
    assert.equal(clientLabel('unknown program'), 'programa desconocido')
    assert.equal(doerKey('eric', 'unknown program'), 'eric.unknown')
    assert.deepEqual(
      v.places.map((p) => p.key),
      ['law', '~journal', '~several'],
    )
  })

  it('counts by quarter, by kind, and by any choice; each part leaves its own choice out', () => {
    const v = view(P)
    assert.equal(v.quarters, 96)
    assert.deepEqual(columnsOf(v, NO_CUT)[0], [5, 0, 0, 0])
    assert.deepEqual(columnsOf(v, NO_CUT)[95], [1, 0, 1, 0])
    const ana: Cut = { ...NO_CUT, who: 'ana.codex' }
    assert.equal(sum4(columnsOf(v, ana)), 5)
    // The columns show the whole day whatever stretch is chosen; the rest goes by it.
    const late: Cut = { ...NO_CUT, from: 90, to: 96 }
    assert.equal(sum4(columnsOf(v, late)), 11)
    assert.deepEqual(countsBy(v, late), { reads: 1, searches: 0, writes: 1, wiki: 0 })
    assert.deepEqual(countsBy(v, { ...ana, kind: 'writes' }), { reads: 0, searches: 4, writes: 1, wiki: 0 })
    // A kind the drawing does not have (sessions, proposals) is only for the list.
    assert.equal(sum4(columnsOf(v, { ...NO_CUT, kind: 'proposals' })), 11)
    assert.equal(sum4(columnsOf(v, { ...NO_CUT, client: 'Codex' })), 5)
    assert.deepEqual(
      ribbonsOf(v, late).map((r) => [r.who, r.where, r.kind, r.n, r.pages]),
      [
        ['ana.codex', '~journal', 'writes', 1, 0],
        ['eric.api', '~several', 'reads', 1, 51],
      ],
    )
  })

  it('reads the choice from the address, and lets go of one that is not in the day', () => {
    const v = view(P)
    const none = { who: '', area: '', kind: '', client: '' }
    const c = cutOf(v, {
      ...none,
      who: 'ana.codex',
      area: 'law',
      from: '2026-10-29T09:00:00.000Z',
      to: '2026-10-29T09:30:00.000Z',
    })
    assert.deepEqual([c.who, c.area, c.from, c.to], ['ana.codex', 'law', 91, 93])
    const out = cutOf(v, { ...none, from: '2026-10-01T09:00:00Z', to: '2026-10-01T10:00:00Z' })
    assert.deepEqual([out.from, out.to], [null, null])
    const wrong = cutOf(v, { ...none, from: 'x', to: 'y' })
    assert.deepEqual([wrong.from, wrong.to], [null, null])
  })

  it('what is new between two answers lights its ribbon, also when the quarter turned; what left the day does not', () => {
    const later: Pulse = {
      ...P,
      since: '2026-10-28T10:30:00.000Z',
      until: '2026-10-29T10:30:00.000Z',
      cells: [
        [94, 2, 1, 'writes', 3, 0],
        [94, 0, 2, 'reads', 1, 51],
        [95, 2, 0, 'wiki', 1, 0],
        [39, 2, 0, 'searches', 4, 0],
      ],
    }
    assert.deepEqual(
      rises(view(P), view(later)).map((r) => [r.who, r.where, r.kind, r.n]),
      [
        ['ana.codex', '~journal', 'writes', 2],
        ['ana.codex', 'law', 'wiki', 1],
      ],
    )
    assert.deepEqual(rises(view(P), view(P)), [])
  })

  it('who or what comes out of «the rest», or goes into it, lights nothing: only what was done does', () => {
    const rest = (areas: number) => ({ kind: 'rest' as const, area: null, title: null, areas })
    const was: Pulse = {
      ...P,
      where: [area('a'), area('b'), rest(5)],
      cells: [
        [95, 2, 0, 'reads', 9, 9],
        [95, 2, 1, 'reads', 4, 4],
        [95, 2, 2, 'reads', 20, 20],
      ],
    }
    // Two more reads in `c`, which was in the rest with three: it takes the place of `b`.
    const is: Pulse = {
      ...was,
      where: [area('a'), area('c'), rest(5)],
      cells: [
        [95, 2, 0, 'reads', 10, 10],
        [95, 2, 1, 'reads', 5, 5],
        [95, 2, 2, 'reads', 21, 21],
      ],
    }
    assert.deepEqual(
      rises(view(was), view(is)).map((r) => [r.where, r.n]),
      [['a', 1]],
    )
    // The same ones in it: what the rest gained was done now.
    const more: Pulse = { ...was, cells: [...was.cells.slice(0, 2), [95, 2, 2, 'reads', 22, 22]] }
    assert.deepEqual(
      rises(view(was), view(more)).map((r) => [r.where, r.n]),
      [['~rest', 2]],
    )
    // With the rest of the people changed, who gained what cannot be told.
    const crowd = (keys: number): Pulse => ({
      ...was,
      who: [...P.who, { ...who('', '', null), kind: 'rest', id: null, name: null, keys }],
    })
    const crowded: Pulse = { ...crowd(4), cells: [[95, 2, 0, 'reads', 12, 12]] }
    assert.deepEqual(rises(view(crowd(3)), view(crowded)), [])
  })

  it('a stretch of another day says its day, also the same day of another month', () => {
    const at = (day: string) => Date.parse(`${day}T10:00:00`)
    const hour = 3_600_000
    assert.equal(stretch(at('2026-10-29'), at('2026-10-29') + hour, at('2026-10-29')), '10:00–11:00')
    assert.match(stretch(at('2026-10-29'), at('2026-10-29') + hour, at('2026-11-29')), /29 Oct, 10:00–11:00$/)
  })

  it('keeps the busiest of each side, whatever is chosen always in, and says how many are left', () => {
    const many: Pulse = {
      ...P,
      where: [
        ...Array.from({ length: 20 }, (_, i) => area(`a${i}`)),
        { kind: 'rest', area: null, title: null, areas: 7 },
      ],
      cells: Array.from({ length: 21 }, (_, i): Pulse['cells'][number] => [1, 0, i, 'reads', 30 - i, 1]),
    }
    const v = view(many)
    const f = fold(v, ribbonsOf(v, NO_CUT), { who: 6, where: 5, keep: ['a19'] })
    assert.deepEqual(
      f.where.map((x) => x.key),
      ['a0', 'a1', 'a2', 'a19', '~rest'],
    )
    // Sixteen folded here, and the seven the server had folded already.
    assert.equal(f.where.at(-1)?.place.areas, 23)
    assert.equal(
      f.ribbons.reduce((n, r) => n + r.n, 0),
      many.cells.reduce((n, c) => n + c[4], 0),
    )
  })

  it('draws every ribbon inside its ends, in proportion, and none too thin to see', () => {
    const v = view(P)
    const f = fold(v, ribbonsOf(v, NO_CUT), { who: 6, where: 8, keep: [] })
    const d = layout(f, { height: 400, slot: 48, gap: 16 })
    for (const side of [d.who, d.where]) {
      let y = 0
      for (const n of side) {
        assert.ok(n.y >= y && n.h >= 48 && n.y + n.h <= 400.01, JSON.stringify(n))
        y = n.y + n.h
      }
    }
    for (const r of d.ribbons) {
      assert.ok(r.h >= 2)
      const a = d.who.find((n) => n.key === r.who)
      const b = d.where.find((n) => n.key === r.where)
      assert.ok(a && r.y0 >= a.y - 0.01 && r.y0 + r.h <= a.y + a.h + 0.01)
      assert.ok(b && r.y1 >= b.y - 0.01 && r.y1 + r.h <= b.y + b.h + 0.01)
    }
    const [five, four] = [d.ribbons.find((r) => r.n === 5), d.ribbons.find((r) => r.n === 4)]
    assert.ok(Math.abs((five?.h ?? 0) / (four?.h ?? 1) - 5 / 4) < 0.01)
  })

  it('says for how long it has been quiet in the largest whole unit', () => {
    const now = Date.parse('2026-10-29T10:00:00Z')
    assert.deepEqual(quietFor('2026-10-28T19:00:00Z', now), { unit: 'hours', n: 15 })
    assert.deepEqual(quietFor('2026-10-29T09:50:00Z', now), { unit: 'minutes', n: 10 })
    assert.deepEqual(quietFor('2026-10-26T09:50:00Z', now), { unit: 'days', n: 3 })
  })

  it('the day of an instant is the one of the person, 25 hours when the clocks go back', () => {
    const was = process.env.TZ
    process.env.TZ = 'Europe/Madrid'
    try {
      assert.deepEqual(dayOf('2026-10-24T22:30:00Z'), {
        since: '2026-10-24T22:00:00.000Z',
        until: '2026-10-25T23:00:00.000Z',
      })
    } finally {
      if (was === undefined) delete process.env.TZ
      else process.env.TZ = was
    }
  })
})
