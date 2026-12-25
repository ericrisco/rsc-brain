// The library of a wiki, free of the DOM (spec rsc-brain-wiki-library, C5, C6, C8).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  exploring,
  holds,
  logTells,
  pagesAsked,
  pieces,
  readAsked,
  shapeOf,
  shownOf,
  sortOf,
  startOf,
} from '../../web/src/lib/library.ts'
import { gapOf, type Part, pacer } from '../../web/src/live/library.ts'

describe('what the address of the pages says', () => {
  it('alone it is the front page; with any of its parts, the list', () => {
    assert.equal(exploring(readAsked({})), false)
    assert.equal(exploring(readAsked({ other: 'x' })), false)
    for (const k of ['q', 'area', 'loose', 'tag', 'peek'])
      assert.equal(exploring(readAsked({ [k]: 'x' })), true, k)
    assert.equal(exploring(readAsked({ sort: 'title' })), true)
  })

  it('the addresses of before go on meaning the same (C8), and what means nothing filters nothing', () => {
    const v = readAsked({ q: 'iva', status: 'stale', type: 'decision', tag: 'q4', area: 'taxes' })
    assert.deepEqual(pagesAsked(v, 50), {
      q: 'iva',
      words: '1',
      prefix: 'taxes',
      type: 'decision',
      status: 'stale',
      tag: 'q4',
      sort: 'best',
      facets: '1',
      limit: '50',
    })
    assert.equal(exploring(readAsked({ type: 'essay', status: 'gone', sort: 'size' })), false)
    assert.equal(readAsked({ area: 'a', loose: '1' }).loose, '', 'the pages with no area are not in one')
  })

  it('the pages with no area are asked for as the ones in no area, whatever their depth', () => {
    const v = readAsked({ loose: '1', type: 'topic' })
    assert.deepEqual(pagesAsked(v, 50), {
      loose: 'all',
      type: 'topic',
      sort: 'title',
      facets: '1',
      limit: '50',
    })
    assert.equal('loose' in pagesAsked(readAsked({ sort: 'title' }), 50), false)
  })

  it('the best match first when there are words, by title when there are none', () => {
    assert.equal(sortOf({ q: 'iva', sort: '' }), 'best')
    assert.equal(sortOf({ q: ' ', sort: '' }), 'title')
    assert.equal(sortOf({ q: '', sort: 'best' }), 'title')
    assert.equal(sortOf({ q: 'iva', sort: '-in' }), '-in')
  })
})

const sizes = (counts: number[]) => counts.map((count, i) => ({ count, i }))
const uneven = sizes(Array.from({ length: 40 }, (_, i) => Math.round(18_000 / (i + 1.2))))
const even = sizes(Array.from({ length: 200 }, (_, i) => 180 - Math.floor(i / 14)))
const pagesOf = (a: { count: number }[]) => a.reduce((n, x) => n + x.count, 0)

describe('how the front page shows the areas', () => {
  it('a small wiki shows its pages; one of uneven areas, the largest; one of areas alike, what changed last', () => {
    assert.equal(shapeOf(37, sizes([7, 6, 5, 5, 4]), 0), 'pages')
    assert.equal(shapeOf(200, sizes([150, 50]), 0), 'pages')
    assert.equal(shapeOf(pagesOf(uneven), uneven, 0), 'largest')
    assert.equal(shapeOf(77_786, even, 2198), 'recent')
    assert.equal(shapeOf(3390, sizes([458, 438, 433, 430, 423, 421, 414, 404]), 0), 'recent')
    // Few pages in as many areas: no list of titles.
    assert.equal(shapeOf(120, sizes(Array.from({ length: 60 }, () => 2)), 0), 'recent')
  })

  it('of an area with more pages than fit, shows those most led to, in their order; one alone is not left out', () => {
    const pages = [3, 9, 1, 4, 0, 7].map((n, i) => ({ in: n, i }))
    assert.deepEqual(
      shownOf(pages, 3).map((p) => p.in),
      [9, 4, 7],
    )
    assert.equal(shownOf(pages, 5).length, 6)
    assert.equal(shownOf([], 3).length, 0)
  })
})

describe('the page looked at, in the address', () => {
  it('is one a page may have, or nothing', () => {
    for (const a of ['taxes', 'taxes/vat-2024', 'a/b/c']) assert.equal(readAsked({ peek: a }).peek, a)
    for (const a of [
      '../export',
      'a/../b',
      '/a',
      'a//b',
      'A',
      'a b',
      'a?x=1',
      '%2e%2e',
      'a/',
      '\u202Ea',
      'x'.repeat(201),
    ])
      assert.equal(readAsked({ peek: a }).peek, '', a)
  })
})

describe('how often the library asks again', () => {
  const play = (pages: number, every: number, whole: number) => {
    let at = 0
    let timers: { t: number; f: () => void }[] = []
    const runs: Record<Part, number[]> = { rows: [], counts: [] }
    const p = pacer(
      { gap: (part) => gapOf(part, pages), run: (part) => runs[part].push(at) },
      {
        now: () => at,
        after: (ms, f) => {
          const x = { t: at + ms, f }
          timers.push(x)
          return x
        },
        cancel: (x) => {
          timers = timers.filter((y) => y !== x)
        },
      },
    )
    let heard = 0
    for (; at <= whole + 60_000; at += 100) {
      for (const x of timers.filter((y) => y.t <= at)) {
        timers = timers.filter((y) => y !== x)
        x.f()
      }
      if (at <= whole && at % every === 0) {
        p.hear()
        heard = at
      }
    }
    return { runs, heard, p, timers: () => timers.length }
  }
  it('an agent that writes for ten minutes: a large wiki is counted about twice a minute, and nothing is left unheard', () => {
    const { runs, heard, timers } = play(77_786, 500, 600_000)
    assert.ok(runs.counts.length <= 22, `${runs.counts.length} counts`)
    assert.ok(runs.rows.length >= 100 && runs.rows.length <= 125, `${runs.rows.length} rows`)
    for (const part of ['rows', 'counts'] as const) assert.ok((runs[part].at(-1) as number) > heard)
    assert.equal(timers(), 0)
  })
  it('one change is there at once, whatever the size', () => {
    for (const n of [12, 77_786]) {
      const { runs } = play(n, 1_000_000, 0)
      assert.deepEqual([runs.rows, runs.counts], [[300], [300]])
    }
  })
  it('the more rows there are to ask for again, the less often: never a fifth of what a session may ask', () => {
    for (const pages of [300, 77_786])
      for (const rows of [0, 50, 200, 500, 2000, 10_000]) {
        const gap = gapOf('rows', pages, rows)
        const parts = Math.max(1, Math.ceil(rows / 50))
        assert.ok(gap >= gapOf('rows', pages), 'never sooner than with none')
        assert.ok(
          (parts * 60_000) / gap <= 120,
          `${rows} rows of ${pages}: ${(parts * 60_000) / gap} a minute`,
        )
      }
    assert.equal(gapOf('rows', 77_786, 50), 5_000)
    assert.equal(gapOf('rows', 77_786, 2_000), 20_000)
    assert.equal(gapOf('counts', 77_786, 2_000), 30_000)
  })
  it('a part that failed is asked again by itself, at its pace', () => {
    let at = 0
    const timers: { t: number; f: () => void }[] = []
    const ran: string[] = []
    const p = pacer(
      { gap: (x) => (x === 'rows' ? 5_000 : 30_000), run: (x) => ran.push(`${x} ${at}`) },
      { now: () => at, after: (ms, f) => timers.push({ t: at + ms, f }), cancel: () => {} },
    )
    p.hear(true)
    at = 400
    p.again('counts')
    p.again('counts')
    assert.deepEqual(
      timers.map((x) => x.t),
      [30_000],
    )
    at = 30_000
    timers[0]?.f()
    assert.deepEqual(ran, ['rows 0', 'counts 0', 'counts 30000'])
  })
  it('what cannot wait does not', () => {
    const ran: string[] = []
    const p = pacer(
      { gap: () => 30_000, run: (x) => ran.push(x) },
      { now: () => 5, after: () => 1, cancel: () => {} },
    )
    p.hear()
    assert.deepEqual(ran, [])
    p.hear(true)
    assert.deepEqual(ran, ['rows', 'counts'])
  })
})

describe('what changed last', () => {
  const now = new Date(2026, 11, 25, 18)
  const at = (h: number) => new Date(+now - h * 3_600_000).toISOString()
  it('is told by the log, unless it has nothing or pages changed today and it knows nothing of today', () => {
    assert.equal(logTells(at(1), 3, now), true)
    assert.equal(logTells(at(90), 0, now), true)
    assert.equal(logTells(undefined, 0, now), false)
    assert.equal(logTells(at(90), 3, now), false)
  })
})

describe('a name looked for among the areas', () => {
  it('holds every word, whatever the accents and the case', () => {
    assert.equal(holds('Medio ambiente, aguas y residuos', 'AGUAS medio'), true)
    assert.equal(holds('Código penal', 'codigo'), true)
    assert.equal(holds('Código penal', 'codigo civil'), false)
    assert.equal(holds('Código penal', ' '), true)
  })
})

describe('the words found in a title', () => {
  const hits = (t: string, w: string) =>
    pieces(t, w)
      .filter((p) => p.hit)
      .map((p) => p.text)
  it('are marked whatever their accents and their case, and the title stays as it is', () => {
    assert.deepEqual(hits('Ámbito de la SANCIÓN', 'sancion ambito'), ['Ámbito', 'SANCIÓN'])
    assert.deepEqual(hits('El IVA y el iva', 'iva'), ['IVA', 'iva'])
    assert.deepEqual(hits('El ﬁn', 'fin'), ['ﬁn'])
    assert.deepEqual(hits('Nada', 'x'), [])
    for (const t of ['Ámbito 😀 de la SANCIÓN', 'e\u0301xito', '', 'İstanbul'])
      for (const w of ['a', 'exito', 'i', ' ', '😀'])
        assert.equal(
          pieces(t, w)
            .map((p) => p.text)
            .join(''),
          t,
        )
  })
})

describe('the start of a long text', () => {
  it('ends at a paragraph, and says there is more', () => {
    assert.deepEqual(startOf('short'), { text: 'short', more: false })
    const long = Array.from({ length: 300 }, (_, i) => `Paragraph ${i} of the law.`).join('\n\n')
    const s = startOf(long, 1000)
    assert.ok(s.more && s.text.length <= 1000 && s.text.endsWith('of the law.'))
  })
  it('closes the block of code it cuts', () => {
    const s = startOf(`Text.\n\n\`\`\`\n${'line\n'.repeat(400)}\`\`\`\n`, 500)
    assert.equal((s.text.match(/^```/gm) ?? []).length % 2, 0)
  })
})
