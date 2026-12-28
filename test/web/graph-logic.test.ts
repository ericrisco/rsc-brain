// Spec B6 «Graph» (T032, T033): the logic of the graph screen, without the DOM. The graph's answer becomes
// items and edges by index; filters by type, status, tag, words and link kind decide what is drawn, the same
// way the list filters; focus keeps a page and its neighbours at one or two hops; the arrow keys walk to the
// linked page that lies that way; a click finds the page under the pointer; the view fits what is drawn.
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ROLE } from '../../web/src/graph/layout.ts'
import {
  type Answer,
  boxScale,
  fit,
  fitPad,
  focusView,
  groupRadius,
  groupTitle,
  hit,
  hubs,
  keepInView,
  keyOf,
  LARGEST,
  linksOf,
  modelOf,
  NO_FILTERS,
  neighbourhood,
  partOf,
  placeOf,
  RINGS,
  radial,
  roles,
  step,
  visibility,
} from '../../web/src/graph/model.ts'

const KINDS = ['mentions', 'related', 'depends-on', 'contradicts', 'supersedes', 'part-of', 'example-of']
const base = {
  kinds: KINDS,
  nodes: [],
  edges: [],
  across: [],
  groups: [],
  groupEdges: [],
}
// a/one → a/two (related), a/two → b/three (mentions), b/three → a/one (depends-on); c/four alone.
const pages: Answer = {
  ...base,
  mode: 'pages',
  prefix: null,
  total: 4,
  left: 0,
  nodes: [
    ['a/one', 'One', 'topic', 'current', ['q4']],
    ['a/two', 'Two', 'decision', 'superseded', []],
    ['b/three', 'Three', 'topic', 'stale', ['q4', 'risk']],
    ['c/four', 'Four', 'guide', 'current', []],
  ],
  edges: [
    [0, 1, 1],
    [1, 2, 0],
    [2, 0, 2],
  ],
}
const groups: Answer = {
  ...base,
  mode: 'groups',
  prefix: null,
  total: 30,
  left: 0,
  groups: [
    { prefix: 'a', count: 20, types: { topic: 15, decision: 5 } },
    { prefix: 'b', count: 10, types: { topic: 10 } },
  ],
  groupEdges: [['a', 'b', 7]],
}
const oneGroup: Answer = {
  ...base,
  mode: 'pages',
  prefix: 'a',
  total: 2,
  left: 0,
  nodes: [
    ['a/one', 'One', 'topic', 'current', []],
    ['a/two', 'Two', 'topic', 'current', []],
  ],
  edges: [[0, 1, 1]],
  across: [[1, 'b', 3]],
  groups: [{ prefix: 'b', count: 10, types: { topic: 10 } }],
}

describe('the graph model', () => {
  it('pages become items with their edges by index and kind', () => {
    const m = modelOf(pages)
    assert.equal(m.items.length, 4)
    assert.equal(m.pages, 4)
    assert.deepEqual(m.items[1], {
      kind: 'page',
      address: 'a/two',
      title: 'Two',
      type: 'decision',
      status: 'superseded',
      tags: [],
    })
    assert.deepEqual(Array.from(m.edges), [0, 1, 1, 2, 2, 0])
    assert.deepEqual(Array.from(m.kind), [1, 0, 2])
    assert.equal(m.index.get(keyOf({ kind: 'page', address: 'b/three' })), 2)
  })

  it('groups become heavy items linked by how many links they share', () => {
    const m = modelOf(groups)
    assert.equal(m.pages, 0)
    assert.deepEqual(
      m.items.map((i) => (i.kind === 'group' ? [i.prefix, i.count] : null)),
      [
        ['a', 20],
        ['b', 10],
      ],
    )
    assert.deepEqual(Array.from(m.weights), [20, 10])
    assert.deepEqual(Array.from(m.edges), [0, 1])
    assert.deepEqual(Array.from(m.kind), [-1])
    assert.deepEqual(Array.from(m.count), [7])
  })

  it('a group opened further: its own page beside the groups, linked to the group it links into', () => {
    const m = modelOf({
      ...base,
      mode: 'groups',
      prefix: 'a',
      total: 5,
      left: 0,
      nodes: [['a', 'A', 'overview', 'current', []]],
      across: [[0, 'a/x', 2]],
      groups: [
        { prefix: 'a/x', count: 3, types: { topic: 3 } },
        { prefix: 'a/y', count: 1, types: { topic: 1 } },
      ],
      groupEdges: [['a/x', 'a/y', 1]],
    })
    assert.equal(m.pages, 1)
    assert.deepEqual(
      m.items.map((i) => i.kind),
      ['page', 'group', 'group'],
    )
    assert.deepEqual(Array.from(m.edges), [0, 1, 1, 2])
    const v = visibility(m, NO_FILTERS)
    assert.deepEqual(Array.from(v.nodes), [1, 1, 1])
    assert.equal(v.pages, 5)
  })

  it('by groups, the loose pages beside them keep their links: degree, hubs and focus count them', () => {
    const m = modelOf({
      ...groups,
      nodes: [
        ['faq', 'FAQ', 'guide', 'current', []],
        ['intro', 'Intro', 'topic', 'current', []],
        ['readme', 'Readme', 'topic', 'current', []],
      ],
      edges: [
        [0, 1, 2],
        [2, 0, 1],
      ],
      across: [[2, 'a', 1]],
    })
    assert.deepEqual(Array.from(m.degree).slice(0, 3), [2, 1, 2])
    // FAQ links with two pages and is linked to once: it leads the hubs.
    assert.deepEqual(hubs(m, new Uint8Array(m.items.length).fill(1), 1), [0])
    assert.deepEqual([...neighbourhood(m, 0, 1).keys()].sort(), [0, 1, 2])
    const v = visibility(m, NO_FILTERS)
    assert.deepEqual(Array.from(v.edges).slice(0, 2), [1, 1])
  })

  it('one group: its pages, and the groups they link with as items after them', () => {
    const m = modelOf(oneGroup)
    assert.equal(m.pages, 2)
    assert.equal(m.items.length, 3)
    assert.equal(m.items[2]?.kind, 'group')
    assert.deepEqual(Array.from(m.edges), [0, 1, 1, 2])
    assert.deepEqual(Array.from(m.kind), [1, -1])
    assert.deepEqual(Array.from(m.count), [1, 3])
  })
})

describe('filters, the same as the list', () => {
  const m = modelOf(pages)
  const shown = (f: Partial<typeof NO_FILTERS>) => {
    const v = visibility(m, { ...NO_FILTERS, ...f })
    return m.items.flatMap((it, i) => (v.nodes[i] && it.kind === 'page' ? [it.address] : []))
  }
  it('no filter shows everything', () => {
    const v = visibility(m, NO_FILTERS)
    assert.equal(v.shown, 4)
    assert.deepEqual(Array.from(v.edges), [1, 1, 1])
    assert.equal(v.pages, 4)
  })
  it('a link kind that does not exist filters nothing, the same as the list ignores it', () => {
    const v = visibility(m, { ...NO_FILTERS, linkKind: 'likes' })
    assert.equal(v.shown, 4)
    assert.deepEqual(Array.from(v.edges), [1, 1, 1])
  })
  it('several statuses at once, comma separated, as the list asks for them', () => {
    assert.deepEqual(shown({ status: 'stale,superseded' }), ['a/two', 'b/three'])
  })
  it('by type, status, tag and words in the title or the address', () => {
    assert.deepEqual(shown({ type: 'topic' }), ['a/one', 'b/three'])
    assert.deepEqual(shown({ status: 'superseded' }), ['a/two'])
    assert.deepEqual(shown({ tag: 'risk' }), ['b/three'])
    assert.deepEqual(shown({ q: 'THR' }), ['b/three'])
    assert.deepEqual(shown({ q: 'c/fo' }), ['c/four'])
  })
  it('by link kind: the pages with a link of that kind, either way, and only those links', () => {
    assert.deepEqual(shown({ linkKind: 'depends-on' }), ['a/one', 'b/three'])
    const v = visibility(m, { ...NO_FILTERS, linkKind: 'depends-on' })
    assert.deepEqual(Array.from(v.edges), [0, 0, 1])
  })
  it('a link kind keeps a page whose partner of that kind another filter hides, as the server does', () => {
    // a/one is related to a/two, a decision: by topic, a/two is hidden but a/one still has a related link.
    assert.deepEqual(shown({ linkKind: 'related', type: 'topic' }), ['a/one'])
    const v = visibility(m, { ...NO_FILTERS, linkKind: 'related', type: 'topic' })
    assert.deepEqual(Array.from(v.edges), [0, 0, 0])
  })
  it('in one group, the pages the server says match a link kind (links out of the group carry no kind)', () => {
    const one = modelOf(oneGroup)
    const v = visibility(one, { ...NO_FILTERS, linkKind: 'depends-on' }, undefined, new Set(['a/two']))
    assert.deepEqual(Array.from(v.nodes), [0, 1, 0])
    assert.equal(v.pages, 1)
  })
  it('an edge is drawn only when both its pages are', () => {
    const v = visibility(m, { ...NO_FILTERS, type: 'topic' })
    assert.deepEqual(Array.from(v.edges), [0, 0, 1])
  })
  it('groups show the counts the server gave for these filters, and hide a group left with none', () => {
    const g = modelOf(groups)
    const v = visibility(g, { ...NO_FILTERS, tag: 'q4' }, new Map([['a', 3]]))
    assert.deepEqual(Array.from(v.nodes), [1, 0])
    assert.deepEqual(Array.from(v.edges), [0])
    assert.equal(v.pages, 3)
    assert.equal(visibility(g, NO_FILTERS).pages, 30)
  })
  it('in one group, a box of another group shows while a page drawn links to it; it is never a page', () => {
    const one = modelOf(oneGroup)
    const v = visibility(one, NO_FILTERS)
    assert.deepEqual(Array.from(v.nodes), [1, 1, 1])
    assert.equal(v.pages, 2)
    const hidden = visibility(one, { ...NO_FILTERS, q: 'one' })
    assert.deepEqual(Array.from(hidden.nodes), [1, 0, 0])
    assert.equal(hidden.pages, 1)
  })
})

describe('reading the picture', () => {
  it('degree: how many items each links with; hubs are the most linked drawn ones', () => {
    const m = modelOf(pages)
    assert.deepEqual(Array.from(m.degree), [2, 2, 2, 0])
    const all = new Uint8Array([1, 1, 1, 1])
    assert.deepEqual(hubs(m, all, 2), [0, 2])
    assert.deepEqual(hubs(m, new Uint8Array([0, 1, 1, 1]), 5), [2, 1])
  })
  it('hubs: ties go to the page linked to most, then by title', () => {
    // All three linked pages link with two and are linked to once: by title, One, Three, Two.
    assert.deepEqual(hubs(modelOf(pages), new Uint8Array([1, 1, 1, 1]), 3), [0, 2, 1])
    const m = modelOf({
      ...pages,
      nodes: [
        ['p/b', 'B', 'topic', 'current', []],
        ['p/a', 'A', 'topic', 'current', []],
        ['p/c', 'C', 'topic', 'current', []],
        ['p/d', 'D', 'topic', 'current', []],
      ],
      edges: [
        [2, 0, 1],
        [0, 3, 1],
        [1, 3, 1],
      ],
    })
    // B and D both link with two; D is linked to twice.
    assert.deepEqual(hubs(m, new Uint8Array([1, 1, 1, 1]), 2), [3, 0])
  })
  it('roles: pages without links go on the ring, the boxes of other groups go on the rim', () => {
    assert.deepEqual(Array.from(roles(modelOf(pages))), [ROLE.free, ROLE.free, ROLE.free, ROLE.orphan])
    assert.deepEqual(Array.from(roles(modelOf(oneGroup))), [ROLE.free, ROLE.free, ROLE.rim])
    assert.deepEqual(Array.from(roles(modelOf(groups))), [ROLE.free, ROLE.free])
  })
  it('focus lays the page in the middle, one hop on a ring, two hops on a wider one', () => {
    const m = modelOf(pages)
    const hood = new Map([
      [0, 0],
      [1, 1],
      [2, 2],
    ])
    const xy = radial(m, hood, 4)
    const r = (i: number) => Math.hypot(xy[2 * i] as number, xy[2 * i + 1] as number)
    assert.equal(r(0), 0)
    assert.ok(Math.abs(r(1) - RINGS[0]) < 1e-3)
    assert.ok(Math.abs(r(2) - RINGS[1]) < 1e-3)
  })
})

describe('focus', () => {
  const m = modelOf(pages)
  it('one hop: the page and the pages it links with, either way', () => {
    assert.deepEqual([...neighbourhood(m, 0, 1)].sort(), [
      [0, 0],
      [1, 1],
      [2, 1],
    ])
  })
  it('two hops reach further; a page alone is alone', () => {
    const one = modelOf({
      ...pages,
      edges: [
        [0, 1, 1],
        [1, 2, 0],
      ],
    })
    assert.deepEqual([...neighbourhood(one, 0, 2)].sort(), [
      [0, 0],
      [1, 1],
      [2, 2],
    ])
    assert.deepEqual([...neighbourhood(m, 3, 2)], [[3, 0]])
  })
  it('focus with a filter: a hidden one-hop page still leads to its two-hop pages, by a faint line', () => {
    // one → two → three, all linked in a chain from a/one; two is a decision, hidden by type.
    const chain = modelOf({
      ...pages,
      edges: [
        [0, 1, 1],
        [1, 2, 0],
      ],
    })
    const base = visibility(chain, { ...NO_FILTERS, type: 'topic' })
    const f = focusView(chain, base, 0, 2)
    assert.deepEqual(Array.from(f.nodes), [1, 0, 1, 0])
    assert.equal(f.shown, 2)
    // three is reached through two, which the filter hides: one line from the page in focus.
    assert.deepEqual([...f.via], [[2, 1]])
    assert.deepEqual(f.bridges, [[0, 2]])
    assert.deepEqual(f.hiddenVia, new Set([1]))
    const plain = focusView(chain, visibility(chain, NO_FILTERS), 0, 2)
    assert.deepEqual(plain.bridges, [])
    assert.deepEqual([...plain.via], [[2, 1]])
  })
  it('the links of an item, both ways, with their kind', () => {
    assert.deepEqual(linksOf(m, 0), [
      { index: 1, kind: 'related', way: 'out', count: 1 },
      { index: 2, kind: 'depends-on', way: 'in', count: 1 },
    ])
    assert.deepEqual(linksOf(modelOf(oneGroup), 1), [
      { index: 0, kind: 'related', way: 'in', count: 1 },
      { index: 2, kind: null, way: 'both', count: 3 },
    ])
  })
})

describe('moving around', () => {
  // 0 in the middle, 1 to the right, 2 above (y grows down), 3 far left, not linked to 0.
  const m = modelOf({
    ...pages,
    edges: [
      [0, 1, 1],
      [2, 0, 1],
    ],
  })
  const xy = new Float32Array([0, 0, 50, 5, -5, -40, -200, 0])
  const all = new Uint8Array([1, 1, 1, 1])
  it('an arrow goes to the linked page that lies that way', () => {
    assert.equal(step(m, xy, all, 0, 'right'), 1)
    assert.equal(step(m, xy, all, 0, 'up'), 2)
  })
  it('with no linked page that way, to the nearest page that way; none: stays', () => {
    assert.equal(step(m, xy, all, 0, 'left'), 3)
    assert.equal(step(m, xy, all, 3, 'left'), 3)
    assert.equal(step(m, xy, all, 0, 'down'), 0)
  })
  it('hidden pages are skipped', () => {
    assert.equal(step(m, xy, new Uint8Array([1, 0, 1, 1]), 0, 'right'), 0)
  })
  it('a click finds the nearest drawn page within reach', () => {
    assert.equal(hit(xy, all, 48, 4, 8), 1)
    assert.equal(hit(xy, all, 25, 0, 8), -1)
    assert.equal(hit(xy, new Uint8Array([1, 0, 1, 1]), 48, 4, 8), -1)
  })
  it('fits what is drawn into the canvas, centred, never zoomed in past 2', () => {
    const f = fit(xy, all, 400, 300, 20)
    // From x −200 to 50 and y −40 to 5: 250 × 45 into 360 × 260.
    assert.ok(Math.abs(f.scale - 360 / 250) < 1e-6)
    assert.ok(Math.abs(f.tx - (200 - -75 * f.scale)) < 1e-6)
    const single = fit(new Float32Array([10, 10]), new Uint8Array([1]), 400, 300, 20)
    assert.equal(single.scale, 2)
  })
  // PR26 (pending from PR22): the zoom buttons sit over the top of the picture, and the outer ring was cut
  // at the top. A band reserved at the top keeps every drawn centre below it, and the pad around them.
  it('leaves the band at the top free: every centre lands between it (plus the pad) and the bottom pad', () => {
    const ring = new Float32Array(
      Array.from({ length: 24 }, (_, i) => (i % 2 ? Math.sin : Math.cos)((i >> 1) * 0.5) * 100),
    )
    const on = new Uint8Array(12).fill(1)
    for (const [w, h, top] of [
      [320, 360, 48],
      [1024, 600, 48],
      [300, 400, 90],
    ] as const) {
      const f = fit(ring, on, w, h, 40, top)
      for (let i = 0; i < 12; i++) {
        const x = (ring[2 * i] as number) * f.scale + f.tx
        const y = (ring[2 * i + 1] as number) * f.scale + f.ty
        assert.ok(x >= 40 - 1e-6 && x <= w - 40 + 1e-6, `x ${x} in ${w}`)
        assert.ok(y >= top + 40 - 1e-6 && y <= h - 40 + 1e-6, `y ${y} under a band of ${top} in ${h}`)
      }
    }
    // A canvas too short for the band still draws something.
    assert.ok(fit(ring, on, 300, 120, 40, 90).scale > 0)
  })
  // canvas-ui D9: the inspector is a panel over the right of the canvas; Fit puts the picture in the rest,
  // centred there.
  it('leaves the panel at the right free: every centre lands left of it, centred in the rest', () => {
    const ring = new Float32Array(
      Array.from({ length: 24 }, (_, i) => (i % 2 ? Math.sin : Math.cos)((i >> 1) * 0.5) * 100),
    )
    const on = new Uint8Array(12).fill(1)
    for (const [w, h, right] of [
      [1920, 1080, 420],
      [1366, 768, 320],
    ] as const) {
      const f = fit(ring, on, w, h, 40, 0, { right })
      let x0 = Number.POSITIVE_INFINITY
      let x1 = Number.NEGATIVE_INFINITY
      for (let i = 0; i < 12; i++) {
        const x = (ring[2 * i] as number) * f.scale + f.tx
        assert.ok(x >= 40 - 1e-6 && x <= w - right - 40 + 1e-6, `x ${x} left of a panel of ${right} in ${w}`)
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x)
      }
      assert.ok(Math.abs((x0 + x1) / 2 - (w - right) / 2) < 1e-3, 'centred in what the panel leaves')
    }
    // A panel wider than the canvas leaves a sliver to draw in, never a negative one.
    assert.ok(fit(ring, on, 300, 300, 40, 0, { right: 400 }).scale > 0)
  })
})

// Review of PR26: the pad around the fitted picture holds the biggest group box drawn (a box is sized in
// pixels): with only pages, 48; with a big group, its box and 24 more.
describe('the pad around the fitted picture', () => {
  it('48 for pages; a big group box widens it; a group hidden from the fit does not', () => {
    const scene = (counts: number[], groups: boolean[], byGroups = true) => ({
      n: counts.length,
      group: Uint8Array.from(groups.map((g) => (g ? 1 : 0))),
      count: Uint32Array.from(counts),
      byGroups,
    })
    assert.equal(fitPad(scene([0, 0], [false, false]), new Uint8Array([1, 1])), 48)
    const big = scene([2000, 1], [true, false])
    assert.equal(fitPad(big, new Uint8Array([1, 1])), 24 + groupRadius(2000))
    assert.ok(fitPad(big, new Uint8Array([1, 1])) > 48)
    assert.equal(fitPad(big, new Uint8Array([0, 1])), 48)
    // Drawn among pages (the gathered pages of a level), a group box is smaller.
    assert.equal(fitPad(scene([2000], [true], false), new Uint8Array([1])), 48)
  })
})

// Review R2-4: keeping an item in view moves the picture only by what sticks out, never re-centres an item
// already in view, and settles even when the card is wider than the room left.
describe('keeping an item in view', () => {
  const room = { left: 0, top: 60, right: 1000, bottom: 700 }
  it('in view: nothing moves', () => {
    assert.equal(keepInView({ sx: 500, sy: 400, hw: 50, hh: 14, ...room }), null)
  })
  it('sticking out at the right: moved back by that much only', () => {
    // The card's edge plus the 24 px gap reaches 1030: 30 too far.
    assert.deepEqual(keepInView({ sx: 956, sy: 400, hw: 50, hh: 14, ...room }), { dx: -30, dy: 0 })
  })
  it('under the top controls: moved down by that much only', () => {
    assert.deepEqual(keepInView({ sx: 500, sy: 80, hw: 50, hh: 14, ...room }), { dx: 0, dy: 18 })
  })
  it('a card wider than the room: centred once, then left alone', () => {
    const wide = { hw: 700, hh: 48, ...room }
    const first = keepInView({ sx: 900, sy: 400, ...wide })
    assert.ok(first)
    const again = keepInView({ sx: 900 + (first?.dx ?? 0), sy: 400 + (first?.dy ?? 0), ...wide })
    assert.equal(again, null)
  })
})

describe('a graph of hundreds of groups (spec web-decidir-brain-factory, B8)', () => {
  const many: Answer = {
    ...base,
    mode: 'groups',
    prefix: null,
    total: 9000,
    left: 0,
    groups: [
      ...Array.from({ length: 300 }, (_, i) => ({
        prefix: `law-${i}`,
        count: i + 1,
        types: { topic: i + 1 },
      })),
      { prefix: '', count: 1, types: { topic: 1 }, loose: true as const },
    ],
    groupEdges: [
      ['law-298', 'law-299', 4],
      ['law-1', 'law-299', 2],
    ],
  }
  it('keeps the largest, the gathered pages of the level and the links between those kept', () => {
    const a = partOf(many, LARGEST)
    assert.equal(a.groups.length, LARGEST + 1)
    assert.ok(a.groups.some((g) => g.prefix === 'law-299') && !a.groups.some((g) => g.prefix === 'law-1'))
    assert.ok(a.groups.some((g) => g.loose))
    assert.deepEqual(a.groupEdges, [['law-298', 'law-299', 4]])
    assert.equal(a.total, 9000, 'the total stays the whole wiki’s')
  })
  it('a graph with few groups, or of pages, is left as it is', () => {
    assert.equal(partOf(groups, LARGEST), groups)
    assert.equal(partOf(pages, LARGEST), pages)
  })
  it('the words find a title whatever its accents, as the server does', () => {
    const m = modelOf({
      ...pages,
      nodes: [['a/x', 'Código d’inversió', 'topic', 'current', []]],
      edges: [],
      total: 1,
    })
    for (const q of ['codigo', 'CÓDIGO', "d'inversio"])
      assert.deepEqual([...visibility(m, { ...NO_FILTERS, q }).nodes], [1], q)
    assert.deepEqual([...visibility(m, { ...NO_FILTERS, q: 'other' }).nodes], [0])
  })
  it('the more groups drawn, the smaller their boxes; few keep their size, and beside pages they are small', () => {
    const of = (n: number, byGroups = true) => boxScale({ group: new Uint8Array(n).fill(1), byGroups })
    assert.deepEqual([of(0), of(5), of(20), of(5, false)], [1, 1, 1, 0.6])
    assert.ok(of(61) < 0.6 && of(61) > of(200))
    assert.equal(of(2000), 0.4)
  })
  it('a page that is not drawn is looked for where it is: its group, its group left out, the gathered pages', () => {
    const at = (a: Partial<Answer>, address: string) =>
      placeOf(modelOf({ ...many, groupEdges: [], ...a }), address)
    assert.deepEqual(at({}, 'law-7/art-1'), { group: 'law-7', loose: false })
    assert.deepEqual(at({}, 'readme'), { group: '', loose: true })
    // One of the laws left out: never the gathered pages, though there are some.
    assert.deepEqual(at({ left: 9 }, 'law-900/art-1/a'), { group: 'law-900', loose: false })
    assert.deepEqual(at({ left: 9 }, 'law-900'), { group: 'law-900', loose: false })
    const inBig = {
      prefix: 'big',
      left: 9,
      groups: [{ prefix: 'big', count: 61, types: {}, loose: true as const }],
    }
    assert.deepEqual(at(inBig, 'big/x/y/z'), { group: 'big/x', loose: false })
    assert.deepEqual(at(inBig, 'big'), { group: 'big', loose: true }, 'the page the group is named after')
    // Pages with nothing deeper, sent in part: the page alone; and one that is drawn is here.
    const flat = { mode: 'pages' as const, groups: [], nodes: pages.nodes, left: 5 }
    assert.deepEqual(at(flat, 'another'), { group: 'another', loose: false })
    assert.equal(at(flat, pages.nodes[0]?.[0] as string), null)
    assert.equal(at({ ...flat, left: 0 }, 'another'), null)
  })
  it('a group goes by the title of its page, or by the last part of its address', () => {
    assert.equal(groupTitle({ prefix: 'law/boe-a-1978', title: 'The constitution' }), 'The constitution')
    assert.equal(groupTitle({ prefix: 'law/boe-a-1978' }), 'boe-a-1978')
  })
})
