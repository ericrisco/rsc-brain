// The charts of a brain in the fixture (spec overview-charts): the same numbers every time, on the days of the seeded
// data, shaped like a brain at work: more on weekdays, and a page read far more than the rest.
import type { Charts } from '../../../src/domain/charts.ts'

const LAST = Date.parse('2026-10-29T10:00:00Z')

export function chartsOf(o: {
  days: number
  own: boolean
  pages: number
  entries: number
  used: boolean
}): Charts {
  const step = o.days === 1 ? 'hour' : 'day'
  const n = o.days === 1 ? 24 : o.days
  const points = Array.from({ length: n }, (_, i) => {
    const back = n - 1 - i
    const at = new Date(LAST - back * (step === 'hour' ? 3_600_000 : 86_400_000)).toISOString()
    const wave = o.used ? 6 + ((i * 7) % 11) + (i % 5) * 3 : 0
    return {
      at: step === 'hour' ? `${at.slice(0, 13)}:00:00Z` : at.slice(0, 10),
      reads: wave * 3,
      searches: wave,
      contexts: Math.floor(wave / 3),
      changes: o.used ? i % 4 : 0,
      pages: Math.max(0, o.pages - back * Math.floor(o.pages / (n * 3))),
      entries: Math.max(0, o.entries - back * Math.floor(o.entries / (n * 3))),
    }
  })
  const uses = points.reduce((t, p) => t + p.reads + p.searches + p.contexts, 0)
  const key = (name: string, who: string, part: number) => ({
    name,
    who,
    lastAt: '2026-10-29T09:30:00.000Z',
    reads: Math.round(uses * part * 0.7),
    searches: Math.round(uses * part * 0.2),
    contexts: Math.round(uses * part * 0.1),
  })
  const area = (name: string, title: string | null, part: number, current: number) => {
    const count = Math.max(1, Math.round(o.pages * part))
    return { area: name, title, count, current: Math.round(count * current) }
  }
  const has = o.pages > 0
  return {
    days: o.days as Charts['days'],
    step,
    own: o.own,
    points,
    before: o.days <= 30 && o.used ? { uses: Math.round(uses * 0.8), changes: 4 } : null,
    added: { pages: Math.floor(o.pages / 3), entries: Math.floor(o.entries / 3) },
    keys: o.used
      ? o.own
        ? [key('Claude Code', 'Ana', 1)]
        : [key('Claude Code', 'Eric', 0.6), key('curl/8.7.1', 'Ana', 0.3), key('web', 'Eric', 0.1)]
      : [],
    keysLeft: { keys: 0, uses: 0 },
    types: has
      ? [
          {
            type: 'topic',
            current: Math.ceil(o.pages * 0.6),
            stale: Math.floor(o.pages * 0.1),
            superseded: 0,
          },
          {
            type: 'decision',
            current: Math.floor(o.pages * 0.2),
            stale: 0,
            superseded: Math.floor(o.pages * 0.1),
          },
        ]
      : [],
    links: o.pages * 2,
    areas: has
      ? [
          area('audience', 'Audience', 0.4, 1),
          area('product', null, 0.3, 0.8),
          area('intros', 'Intros', 0.2, 0.4),
          area('old', null, 0.1, 0),
        ]
      : [],
    areasLeft: { areas: 0, pages: 0 },
    read:
      o.used && has
        ? [
            { address: 'audience/retention', title: 'Retention', type: 'topic', reads: 41 },
            { address: 'product/pricing', title: 'Annual plans', type: 'decision', reads: 12 },
          ]
        : [],
  }
}
