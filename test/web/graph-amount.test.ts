// How many nodes the graph draws (spec rsc-brain-graph-3d, D2 and C3): from 10 to 1 000, or all when there are fewer;
// what is out of range is brought in and said; the largest groups or the most linked pages are the ones kept.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Answer, amountOf, modelOf, partOf } from '../../web/src/graph/model.ts'

const base = {
  kinds: ['mentions', 'related'],
  prefix: null,
  left: 0,
  nodes: [],
  edges: [],
  across: [],
  groups: [],
  groupEdges: [],
}
const law = (i: number, count: number) => ({ prefix: `law-${i}`, count, types: { topic: count } })

describe('the number asked for', () => {
  it('without one: the usual number, never more than there are', () => {
    assert.deepEqual(amountOf('', { total: 2352, usual: 60 }), { n: 60, min: 10, max: 1000, wrong: false })
    assert.deepEqual(amountOf('', { total: 20, usual: 60 }), { n: 20, min: 10, max: 20, wrong: false })
    assert.deepEqual(amountOf('', { total: 1500, usual: 1500 }), {
      n: 1000,
      min: 10,
      max: 1000,
      wrong: false,
    })
  })
  it('in range it is used as it is', () => {
    assert.equal(amountOf('150', { total: 2352, usual: 60 }).n, 150)
    assert.equal(amountOf('150', { total: 2352, usual: 60 }).wrong, false)
  })
  it('out of range it is brought in, and said', () => {
    assert.deepEqual(amountOf('5000', { total: 2352, usual: 60 }), {
      n: 1000,
      min: 10,
      max: 1000,
      wrong: true,
    })
    assert.deepEqual(amountOf('3', { total: 2352, usual: 60 }), { n: 10, min: 10, max: 1000, wrong: true })
    assert.deepEqual(amountOf('500', { total: 282, usual: 282 }), { n: 282, min: 10, max: 282, wrong: true })
  })
  it('any number gives the nearest there is, and it is said', () => {
    for (const [raw, n] of [
      ['-5', 10],
      ['0', 10],
      ['12.5', 13],
      ['99.2', 99],
      ['1000.4', 1000],
      ['9999999999', 1000],
      ['9'.repeat(400), 1000],
    ] as const)
      assert.deepEqual(amountOf(raw, { total: 2352, usual: 60 }), { n, min: 10, max: 1000, wrong: true }, raw)
  })
  it('what is no number counts as none, and is said', () => {
    for (const raw of ['many', '1e2', '12,5', '-', ' ']) {
      const a = amountOf(raw, { total: 2352, usual: 60 })
      assert.equal(a.n, 60, raw)
      assert.equal(a.wrong, true, raw)
    }
  })
  it('fewer than ten things: all of them, with nothing to choose', () => {
    assert.deepEqual(amountOf('', { total: 4, usual: 60 }), { n: 4, min: 4, max: 4, wrong: false })
  })
})

describe('the part drawn', () => {
  const many: Answer = {
    ...base,
    mode: 'groups',
    total: 9000,
    groups: [
      ...Array.from({ length: 300 }, (_, i) => law(i, i + 1)),
      { prefix: '', count: 1, types: { topic: 1 }, loose: true as const },
    ],
    groupEdges: [
      ['law-298', 'law-299', 4],
      ['law-1', 'law-299', 2],
    ],
  }
  it('by groups: the largest, as many as asked, and the gathered pages of the level beside them', () => {
    const a = partOf(many, 150)
    assert.equal(a.groups.filter((g) => !g.loose).length, 150)
    assert.ok(a.groups.some((g) => g.loose))
    assert.ok(a.groups.some((g) => g.prefix === 'law-299') && !a.groups.some((g) => g.prefix === 'law-1'))
    assert.deepEqual(a.groupEdges, [['law-298', 'law-299', 4]])
    assert.equal(a.total, 9000)
  })
  // A star: hub ← s0…s9, and s0 – s1 linked too; far alone. `rim` is another group s9 links with, `lost` one far does.
  const star: Answer = {
    ...base,
    mode: 'pages',
    prefix: 'a',
    total: 12,
    nodes: [
      ...Array.from(
        { length: 10 },
        (_, i) => [`a/s${i}`, `S${i}`, 'topic', 'current', []] as Answer['nodes'][number],
      ),
      ['a/far', 'Far', 'topic', 'current', []],
      ['a/hub', 'Hub', 'topic', 'current', []],
    ],
    edges: [...Array.from({ length: 10 }, (_, i) => [i, 11, 1] as [number, number, number]), [0, 1, 0]],
    across: [
      [0, 'rim', 3],
      [10, 'lost', 1],
    ],
    groups: [law(1, 2), { ...law(2, 5), prefix: 'rim' }, { ...law(3, 5), prefix: 'lost' }],
  }
  it('by pages: the most linked, with the links between them and the groups they still lead to', () => {
    const a = partOf(star, 3)
    assert.deepEqual(
      a.nodes.map((n) => n[0]),
      ['a/s0', 'a/s1', 'a/hub'],
    )
    assert.deepEqual(a.edges, [
      [0, 2, 1],
      [1, 2, 1],
      [0, 1, 0],
    ])
    assert.deepEqual(a.across, [[0, 'rim', 3]])
    assert.deepEqual(
      a.groups.map((g) => g.prefix),
      ['rim'],
    )
    assert.equal(modelOf(a).pages, 3)
  })
  it('what a filter leaves out does not take a place', () => {
    const m = modelOf(star)
    const seen = new Uint8Array(m.items.length).fill(1)
    seen[11] = 0
    seen[0] = 0
    assert.deepEqual(
      partOf(star, 2, seen).nodes.map((n) => n[0]),
      ['a/s1', 'a/s2'],
    )
  })
  it('by groups under a filter: those with most pages that match, not the largest', () => {
    const two: Answer = {
      ...base,
      mode: 'groups',
      total: 1000,
      groups: [
        { prefix: 'big', count: 900, types: { topic: 899, source: 1 } },
        { prefix: 'match', count: 100, types: { source: 100 } },
      ],
    }
    const drawn = (count?: (g: Answer['groups'][number]) => number) =>
      partOf(two, 1, undefined, count).groups.map((g) => g.prefix)
    assert.deepEqual(drawn(), ['big'])
    assert.deepEqual(
      drawn((g) => g.types.source ?? 0),
      ['match'],
    )
  })
  it('all of it when there is no more than asked for: the same answer, untouched', () => {
    assert.equal(partOf(star, 12), star)
    assert.equal(partOf(many, 300), many)
  })
  it('the same answer always gives the same part', () => {
    assert.deepEqual(partOf(star, 5), partOf(star, 5))
  })
})
