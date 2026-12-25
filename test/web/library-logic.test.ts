// The library of a wiki, free of the DOM (spec rsc-brain-wiki-library, C5, C6, C8).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  alike,
  drawnAreas,
  exploring,
  pagesAsked,
  pieces,
  readAsked,
  sideFor,
  sortOf,
  squaresOf,
  startOf,
} from '../../web/src/lib/library.ts'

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

  it('the best match first when there are words, by title when there are none', () => {
    assert.equal(sortOf({ q: 'iva', sort: '' }), 'best')
    assert.equal(sortOf({ q: ' ', sort: '' }), 'title')
    assert.equal(sortOf({ q: '', sort: 'best' }), 'title')
    assert.equal(sortOf({ q: 'iva', sort: '-in' }), '-in')
  })
})

describe('the drawing of the areas', () => {
  const areas = (counts: number[]) => counts.map((count, i) => ({ count, i }))
  const fits = (d: ReturnType<typeof drawnAreas>, w: number, h: number) => {
    for (const b of d) {
      assert.ok(b.x >= -0.01 && b.y >= -0.01 && b.x + b.w <= w + 0.01 && b.y + b.h <= h + 0.01)
      if (d.length > 1) assert.ok(b.w >= 96 && b.h >= 64, `${b.w} × ${b.h}`)
    }
    const all = d.reduce((n, b) => n + b.w * b.h, 0)
    if (d.length) assert.ok(Math.abs(all - w * h) < 1, 'it fills its place')
  }

  it('gives every one drawn room for its name, from the largest, whatever their sizes', () => {
    const cases = [
      areas([1]),
      areas([9, 9, 8, 6, 5, 4, 3]),
      areas(Array.from({ length: 40 }, (_, i) => Math.round(18_000 / (i + 1.2)))),
      areas(Array.from({ length: 2400 }, (_, i) => 180 - Math.floor(i / 14))),
      areas([70_000, 5, 4, 3, 2, 2]),
    ]
    for (const a of cases)
      for (const [w, h] of [
        [1156, 420],
        [700, 380],
        [350, 420],
        [272, 420],
      ] as const) {
        const d = drawnAreas(a, w, h)
        assert.ok(d.length > 0)
        assert.deepEqual(
          d.map((x) => (x.of as { i: number }).i),
          d.map((_, i) => i),
        )
        fits(d, w, h)
      }
    assert.equal(drawnAreas(areas([9, 9, 8, 6, 5, 4, 3]), 1156, 320).length, 7, 'a small wiki, whole')
  })

  it('draws nothing where there is no room or no area', () => {
    assert.deepEqual(drawnAreas([], 900, 400), [])
    assert.deepEqual(drawnAreas(areas([3]), 0, 400), [])
  })
})

describe('the squares of an area', () => {
  const count = (s: { of: string }[]) =>
    s.reduce<Record<string, number>>((n, x) => ({ ...n, [x.of]: (n[x.of] ?? 0) + 1 }), {})
  const inside = (s: { x: number; y: number }[], w: number, h: number, side: number) => {
    assert.equal(new Set(s.map((x) => `${x.x},${x.y}`)).size, s.length, 'one over another')
    for (const x of s) assert.ok(x.x >= 0 && x.y >= 0 && x.x + side <= w && x.y + side <= h)
  }
  it('are a page each, and of one size in every area, while they fit', () => {
    const rooms = [
      { w: 186, h: 190, count: 7 },
      { w: 186, h: 60, count: 3 },
    ]
    const { side, each } = sideFor(rooms)
    assert.equal(each, true)
    const s = squaresOf(
      [
        ['topic', 4],
        ['guide', 3],
      ] as const,
      rooms[0] as { w: number; h: number },
      side,
    )
    assert.deepEqual(count(s), { topic: 4, guide: 3 })
    inside(s, 186, 190, side)
  })
  it('are shared among the types as the pages are when they do not fit', () => {
    const { side, each } = sideFor([{ w: 200, h: 90, count: 17_000 }])
    assert.equal(each, false)
    const s = squaresOf(
      [
        ['topic', 15_000],
        ['source', 1_500],
        ['decision', 500],
      ] as const,
      { w: 200, h: 90 },
      side,
    )
    const c = count(s)
    assert.ok(Math.abs((c.topic as number) / s.length - 15 / 17) < 0.02, JSON.stringify(c))
    assert.ok((c.decision as number) >= 1)
    inside(s, 200, 90, side)
  })
  it('are none where there is no room', () => {
    assert.deepEqual(squaresOf([['topic', 4]] as const, { w: 200, h: -3 }, 8), [])
    assert.deepEqual(squaresOf([], { w: 200, h: 50 }, 8), [])
  })
  it('a wiki of many areas all as big has a small drawing', () => {
    assert.equal(alike(Array.from({ length: 2400 }, (_, i) => ({ count: 146 - Math.floor(i / 20) }))), true)
    assert.equal(
      alike(Array.from({ length: 40 }, (_, i) => ({ count: Math.round(18_000 / (i + 1)) }))),
      false,
    )
    assert.equal(alike(Array.from({ length: 9 }, () => ({ count: 4 }))), false)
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
