// The graph as a cloud in three dimensions (spec rsc-brain-graph-3d), without the DOM: where each node goes, the
// camera, what turns and when, and what is painted (on a recording stand-in for the canvas).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Area, frontYaw, project, roomFor, round, wrap } from '../../web/src/graph/camera.ts'
import { Cloud, REST_MS, shorten } from '../../web/src/graph/cloud.ts'
import { createLayout3, shells } from '../../web/src/graph/layout3d.ts'
import type { Palette, Scene, State } from '../../web/src/graph/render.ts'

// Three clusters of ten pages in a ring, joined by one link each; four pages without links.
const N = 34
const edges: number[] = []
for (let c = 0; c < 3; c++) {
  for (let i = 0; i < 10; i++) edges.push(c * 10 + i, c * 10 + ((i + 1) % 10), c * 10, c * 10 + i)
  edges.push(c * 10, ((c + 1) % 3) * 10)
}
const pairs = new Uint32Array(edges.filter((_, k) => edges[k - (k % 2)] !== edges[k - (k % 2) + 1]))
const cluster = Int32Array.from({ length: N }, (_, i) => (i < 30 ? Math.floor(i / 10) : -1))
const role = Uint8Array.from({ length: N }, (_, i) => (i < 30 ? 0 : 1))
const radius = Float32Array.from({ length: N }, (_, i) => (i % 10 === 0 ? 9 : 5))
const input = { n: N, edges: pairs, radius, cluster, role }
const place = () => {
  const l = createLayout3(input)
  while (!l.run(1000)) {}
  return l.positions()
}
const dist = (p: Float32Array, i: number, j: number) =>
  Math.hypot(
    (p[3 * i] as number) - (p[3 * j] as number),
    (p[3 * i + 1] as number) - (p[3 * j + 1] as number),
    (p[3 * i + 2] as number) - (p[3 * j + 2] as number),
  )

describe('where the cloud puts each node', () => {
  it('the same wiki always gives the same cloud (D4)', () => {
    assert.deepEqual(place(), place())
  })
  it('it has depth: about as deep as it is wide', () => {
    const p = place()
    const span = (axis: number) => {
      const v = Array.from({ length: 30 }, (_, i) => p[3 * i + axis] as number)
      return Math.max(...v) - Math.min(...v)
    }
    assert.ok(p.every(Number.isFinite))
    assert.ok(span(2) > 0.5 * span(0), `${span(2)} against ${span(0)}`)
    assert.ok(span(1) > 0.3 * span(0))
  })
  it('no two spheres run into each other', () => {
    const p = place()
    for (let i = 0; i < N; i++)
      for (let j = 0; j < i; j++)
        assert.ok(dist(p, i, j) > (radius[i] as number) + (radius[j] as number), `${i} and ${j}`)
  })
  it('those of a community sit together', () => {
    const p = place()
    let near = 0
    let far = 0
    let a = 0
    let b = 0
    for (let i = 0; i < 30; i++)
      for (let j = 0; j < i; j++)
        if (cluster[i] === cluster[j]) {
          near += dist(p, i, j)
          a++
        } else {
          far += dist(p, i, j)
          b++
        }
    assert.ok(near / a < 0.75 * (far / b), `${near / a} against ${far / b}`)
  })
  it('the pages without links go on a belt around the others', () => {
    const p = place()
    const flat = (i: number) => Math.hypot(p[3 * i] as number, p[3 * i + 2] as number)
    const reach = Math.max(...Array.from({ length: 30 }, (_, i) => flat(i)))
    for (let i = 30; i < N; i++) assert.ok(flat(i) > reach, `${i}: ${flat(i)} against ${reach}`)
  })
  it('a wiki with no links at all is still a cloud, and one page sits in the middle', () => {
    const l = createLayout3({ n: 20, edges: new Uint32Array(), radius: new Float32Array(20).fill(5) })
    while (!l.run(1000)) {}
    const p = l.positions()
    assert.ok(p.every(Number.isFinite))
    assert.ok(dist(p, 0, 1) > 10)
    const one = createLayout3({ n: 1, edges: new Uint32Array(), radius: new Float32Array([5]) })
    while (!one.run(1000)) {}
    assert.deepEqual([...one.positions()], [0, 0, 0])
  })
  it('in focus: the page in the middle, one hop around it, two hops further out, none over another', () => {
    const hood = new Map([
      [5, 0],
      [1, 1],
      [2, 1],
      [3, 1],
      [7, 2],
      [8, 2],
      [9, 2],
    ])
    const via = (i: number) => (i === 9 ? 2 : 1)
    const p = shells(10, hood, via, new Float32Array(10).fill(5))
    const r = (i: number) => Math.hypot(p[3 * i] as number, p[3 * i + 1] as number, p[3 * i + 2] as number)
    assert.equal(r(5), 0)
    for (const i of [1, 2, 3]) assert.ok(Math.abs(r(i) - r(1)) < 0.01)
    for (const i of [7, 8, 9]) assert.ok(r(i) > r(1) * 1.5)
    for (const i of [7, 8]) assert.ok(dist(p, i, 1) < dist(p, i, 3), 'beside the page that leads to it')
    assert.ok(dist(p, 7, 8) > 10)
  })
})

const CAM = { yaw: 0, pitch: 0, scale: 1, ox: 400, oy: 300, tx: 0, ty: 0, tz: 0 }

describe('the camera', () => {
  it('perspective: the near one is bigger and further from the middle than the far one', () => {
    const out = new Float32Array(3)
    project(CAM, 1000, 100, 0, -300, out)
    const [nx, , nk] = [...out] as [number, number, number]
    project(CAM, 1000, 100, 0, 300, out)
    const [fx, , fk] = [...out] as [number, number, number]
    assert.ok(nk > 1 && fk < 1)
    assert.ok(nx - 400 > 100 && fx - 400 < 100)
  })
  it('it turns a node to the front by the short way', () => {
    const yaw = frontYaw(200, 0, 0)
    const out = new Float32Array(3)
    project({ ...CAM, yaw }, 1000, 200, 0, 0, out)
    assert.ok(Math.abs((out[0] as number) - 400) < 1e-3, 'in the middle')
    assert.ok((out[2] as number) > 1.2, 'in front')
    assert.ok(Math.abs(wrap(3.5 * Math.PI)) <= Math.PI)
  })
  it('the room for the cloud keeps clear of the panels over the picture', () => {
    const area: Area = { x: 0, y: 48, w: 1400, h: 800, blocks: [16, 60, 440, 180] }
    const free = roomFor({ ...area, blocks: [] }, round(1), 0)
    const c = roomFor(area, round(1), 0)
    assert.ok(c.scale <= free.scale)
    // The nearest point of the panel is outside the circle.
    const px = Math.min(Math.max(c.x, 16), 456)
    const py = Math.min(Math.max(c.y, 60), 240)
    assert.ok(Math.hypot(px - c.x, py - c.y) >= c.scale * 0.985)
    assert.ok(c.x - c.scale >= -0.5 && c.x + c.scale <= 1400.5)
  })
})

type Op = { op: string; args: unknown[]; alpha: number; stroke: string; fill: string }
function recorder() {
  const ops: Op[] = []
  const state: Record<string, unknown> = { globalAlpha: 1 }
  const ctx = new Proxy(state, {
    get(t, k: string) {
      if (k in t) return t[k]
      if (k === 'measureText') return (s: string) => ({ width: s.length * 7 })
      if (k.startsWith('create')) return () => ({ addColorStop() {} })
      return (...args: unknown[]) => {
        ops.push({
          op: k,
          args,
          alpha: Number(t.globalAlpha ?? 1),
          stroke: String(t.strokeStyle ?? ''),
          fill: String(t.fillStyle ?? ''),
        })
      }
    },
    set(t, k: string, v) {
      t[k] = v
      return true
    },
  })
  return { ctx: ctx as unknown as CanvasRenderingContext2D, ops }
}
const palette: Palette = {
  edge: '#888888',
  text: '#eeeeee',
  muted: '#999999',
  accent: '#00ff00',
  ground: '#000000',
  com: ['#cc0000', '#00cc00', '#0000cc'],
  other: '#777777',
  lone: '#555555',
  ring: 2.5,
}
const scene: Scene = {
  n: N,
  pages: N,
  byGroups: false,
  group: new Uint8Array(N),
  superseded: new Uint8Array(N),
  count: new Uint32Array(N),
  degree: Uint32Array.from({ length: N }, (_, i) => (i < 30 ? 3 : 0)),
  edges: pairs,
  colour: Uint8Array.from({ length: N }, (_, i) => (i < 30 ? Math.floor(i / 10) : 4)),
  radius,
  labelOf: Uint32Array.from({ length: 30 }, (_, i) => i),
  labelText: Array.from({ length: 30 }, (_, i) => `Page ${i}`),
}
const state = (o: Partial<State> = {}): State => ({
  width: 900,
  height: 700,
  dpr: 1,
  palette,
  nodes: new Uint8Array(N).fill(1),
  edges: new Uint8Array(pairs.length / 2).fill(1),
  fit: new Uint8Array(N).fill(1),
  autoFit: true,
  view: { scale: 1, tx: 0, ty: 0 },
  active: -1,
  selected: -1,
  focus: -1,
  hover: -1,
  hop: null,
  xy: null,
  bridges: null,
  inset: 0,
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
  seq: 1,
  probe: true,
  ...o,
})
// A cloud opened and at rest, with a clock of its own.
function open(o: { reduced?: boolean; spin?: boolean; state?: Partial<State> } = {}) {
  const cloud = new Cloud(() => ({ width: 1, height: 1, getContext: () => recorder().ctx }) as never)
  cloud.setMotion({ reduced: o.reduced ?? false, seen: true, spin: o.spin ?? true })
  cloud.setScene(scene)
  cloud.setState(state(o.state), 0)
  cloud.setPositions(place(), 0)
  let now = 0
  const paint = () => {
    const { ctx, ops } = recorder()
    const d = cloud.paint(ctx, now)
    assert.ok(d)
    return { d, ops }
  }
  const run = (ms: number) => {
    let last = paint()
    for (let t = 0; t < ms; t += 16) {
      now += 16
      last = paint()
    }
    return last
  }
  return { cloud, paint, run, at: () => now }
}

describe('what turns, and when (C1, C2)', () => {
  it('it opens in under a second and then turns by itself', () => {
    const c = open()
    assert.equal(c.paint().d.settled, false)
    const settled = c.run(1000).d
    assert.equal(settled.settled, true)
    const later = c.run(1000).d
    assert.notEqual(later.yaw, settled.yaw)
    assert.equal(later.spinning, true)
    assert.equal(c.cloud.animating(c.at()), true)
  })
  it('with reduced motion: one still picture, nothing to paint after it', () => {
    const c = open({ reduced: true })
    const { d } = c.paint()
    assert.equal(d.settled, true)
    assert.equal(c.cloud.animating(0), false)
    assert.equal(c.cloud.wakeAt(), null)
    const s = open({ reduced: true, state: { selected: 3 } })
    assert.equal(s.paint().d.pulses, 0)
    assert.equal(s.cloud.animating(0), false)
  })
  it('less motion asked for in the middle of a flight: the camera is at its end at once', () => {
    const c = open({ spin: false })
    c.run(1200)
    const from = c.paint().d
    c.cloud.setState(state({ selected: 3, seq: 2 }), c.at())
    const half = c.run(100).d
    assert.equal(half.moving, true)
    c.cloud.setMotion({ reduced: true, seen: true, spin: false })
    const end = c.paint().d
    assert.equal(end.moving, false)
    assert.equal(c.cloud.animating(c.at()), false)
    // Where the same flight ends when nothing stops it.
    const whole = open({ spin: false })
    whole.run(1200)
    whole.cloud.setState(state({ selected: 3, seq: 2 }), whole.at())
    const there = whole.run(3000).d
    const x = (d: typeof end) => d.at[4 * 3] as number
    assert.ok(Math.abs(x(end) - x(there)) < 0.5, `${x(end)} against ${x(there)}`)
    assert.ok(Math.abs(x(from) - x(there)) > 5, 'it had somewhere to go')
    assert.deepEqual(c.run(500).d.at, end.at)
  })
  it('the person stops it: it stays stopped', () => {
    const c = open({ spin: false })
    c.run(1200)
    const yaw = c.paint().d.yaw
    assert.equal(c.run(REST_MS * 2).d.yaw, yaw)
    assert.equal(c.cloud.animating(c.at()), false)
  })
  it('touched it stops, and starts again by itself a few seconds after; held it waits', () => {
    const c = open()
    c.run(1500)
    c.cloud.touch(false, c.at())
    c.run(700)
    const yaw = c.paint().d.yaw
    assert.equal(c.run(1000).d.yaw, yaw, 'still')
    assert.ok((c.cloud.wakeAt() ?? 0) > c.at(), 'it says when to wake')
    c.run(REST_MS)
    assert.notEqual(c.run(500).d.yaw, yaw, 'turning again')
    c.cloud.touch(true, c.at())
    c.run(700)
    const held = c.paint().d.yaw
    assert.equal(c.run(REST_MS * 2).d.yaw, held, 'held: it waits')
  })
  it('out of sight nothing is painted', () => {
    const c = open()
    c.run(1500)
    c.cloud.setMotion({ reduced: false, seen: false, spin: true })
    assert.equal(c.cloud.animating(c.at()), false)
    assert.equal(c.cloud.wakeAt(), null)
  })
  it('a drag turns it the way the pointer goes', () => {
    const c = open({ reduced: true })
    const front = (d: { at: Float32Array }) => {
      let best = 0
      for (let i = 0; i < N; i++) if ((d.at[4 * i + 3] as number) > (d.at[4 * best + 3] as number)) best = i
      return best
    }
    const a = c.paint().d
    const i = front(a)
    c.cloud.camera({ op: 'turn', dx: 40, dy: 25 }, 0)
    const b = c.paint().d
    assert.ok((b.at[4 * i] as number) > (a.at[4 * i] as number) + 5, 'right')
    assert.ok((b.at[4 * i + 1] as number) > (a.at[4 * i + 1] as number) + 2, 'down')
  })
  it('the wheel zooms toward the pointer: what is under it stays there', () => {
    const c = open({ reduced: true, state: { autoFit: false } })
    const a = c.paint().d
    const [x, y] = [a.at[4 * 7] as number, a.at[4 * 7 + 1] as number]
    c.cloud.camera({ op: 'zoom', k: 1.8, x, y }, 0)
    const b = c.paint().d
    assert.ok(Math.abs((b.at[4 * 7] as number) - x) < 0.01)
    assert.ok(Math.abs((b.at[4 * 7 + 1] as number) - y) < 0.01)
    const spread = (d: typeof a) => Math.abs((d.at[4 * 3] as number) - (d.at[4 * 12] as number))
    assert.ok(Math.abs(spread(b) / spread(a) - 1.8) < 0.01)
  })
  for (const [what, order] of [
    ['a turn of the wheel', { op: 'zoom', k: 0.9, x: 300, y: 200 }],
    ['a move', { op: 'pan', dx: 30, dy: -10 }],
  ] as const)
    it(`${what} while the camera flies to a much bigger cloud loses no node`, () => {
      const c = open({ spin: false })
      c.run(1000)
      // The next wiki is thirty times as wide: from the eye of the first, half of it is behind.
      c.cloud.setScene(scene)
      c.cloud.setState(state({ seq: 2 }), c.at())
      c.cloud.setPositions(
        place().map((v) => 30 * v),
        c.at(),
      )
      c.run(60)
      const before = c.paint().d
      c.cloud.camera(order, c.at())
      // The picture goes on from where it was: what is under the pointer stays there.
      const after = c.paint().d
      const goes = (v: number, axis: 0 | 1) =>
        order.op === 'pan'
          ? v + (axis ? order.dy : order.dx)
          : (axis ? order.y : order.x) + (v - (axis ? order.y : order.x)) * order.k
      for (let i = 0; i < N; i++) {
        if (!before.at[4 * i + 2]) continue
        for (const axis of [0, 1] as const)
          assert.ok(
            Math.abs(goes(before.at[4 * i + axis] as number, axis) - (after.at[4 * i + axis] as number)) < 1,
            `node ${i} jumps`,
          )
      }
      const { d } = c.run(2000)
      const lost = Array.from({ length: N }, (_, i) => i).filter((i) => !d.at[4 * i + 2])
      assert.deepEqual(lost, [])
      assert.equal(d.moving, false)
    })
  for (const reduced of [false, true])
    it(`turned by hand and let go, the last picture says it is still${reduced ? ', with reduced motion too' : ''}`, () => {
      const c = open({ spin: false, reduced })
      c.run(1200)
      c.cloud.camera({ op: 'turn', dx: 40, dy: 0 }, c.at())
      assert.equal(c.paint().d.moving, true)
      // As the worker does: a picture while something moves, or when it asked to be woken.
      let last = c.paint().d
      for (let k = 0; k < 400; k++) {
        const now = c.at()
        const at = c.cloud.wakeAt()
        if (!c.cloud.animating(now) && (at === null || at < now)) break
        last = c.run(16).d
      }
      assert.equal(last.moving, false)
      assert.equal(c.cloud.animating(c.at()), false)
    })
})

describe('what is painted', () => {
  it('near nodes are bigger than far ones of the same size', () => {
    const { d } = open({ reduced: true }).paint()
    const plain = Array.from({ length: 30 }, (_, i) => i).filter((i) => i % 10 !== 0)
    plain.sort((a, b) => (d.at[4 * a + 3] as number) - (d.at[4 * b + 3] as number))
    const far = plain[0] as number
    const near = plain.at(-1) as number
    assert.ok((d.at[4 * near + 2] as number) > 1.25 * (d.at[4 * far + 2] as number))
  })
  it('a node picked comes to the middle and to the front, smoothly; it and its neighbours light, the rest dims', () => {
    const c = open({ spin: false })
    const before = c.run(1200).d
    c.cloud.setState(state({ selected: 14, seq: 2 }), c.at())
    const mid = c.run(200).d
    assert.equal(mid.seq, 1, 'not there yet')
    const { d } = c.run(1200)
    assert.equal(d.seq, 2)
    assert.ok(Math.abs((d.at[4 * 14] as number) - 450) < 2)
    assert.ok(Math.abs((d.at[4 * 14 + 1] as number) - 350) < 2)
    const travelled = Math.abs((mid.at[4 * 14] as number) - (before.at[4 * 14] as number))
    const whole = Math.abs((d.at[4 * 14] as number) - (before.at[4 * 14] as number))
    assert.ok(travelled < whole || whole < 5)
    const near = new Set<number>()
    for (let e = 0; e < pairs.length; e += 2) {
      if (pairs[e] === 14) near.add(pairs[e + 1] as number)
      if (pairs[e + 1] === 14) near.add(pairs[e] as number)
    }
    assert.equal(d.counts?.lit, near.size + 1)
    assert.equal(d.counts?.dim, N - near.size - 1)
    assert.ok((d.pulses ?? 0) > 0, 'light travels its links')
    // Let go: the whole cloud again.
    c.cloud.setState(state({ seq: 3 }), c.at())
    const back = c.run(1200).d
    assert.ok(Math.abs(back.view.scale - before.view.scale) < 1e-3)
  })
  it('what is hidden is not drawn and is nowhere to pick', () => {
    const nodes = new Uint8Array(N).fill(1)
    nodes[4] = 0
    const { d } = open({ reduced: true, state: { nodes } }).paint()
    assert.equal(d.at[4 * 4 + 2], 0)
    assert.equal(d.counts?.lit, N - 1)
  })
  it('every node stays inside the picture at any point of the turn', () => {
    const c = open({ reduced: true })
    for (let k = 0; k < 40; k++) {
      const { d } = c.paint()
      for (let i = 0; i < N; i++) {
        const [x, y, r] = [d.at[4 * i], d.at[4 * i + 1], d.at[4 * i + 2]] as [number, number, number]
        assert.ok(x - r >= 0 && x + r <= 900 && y - r >= 0 && y + r <= 700, `${i} at ${x}, ${y}`)
      }
      c.cloud.camera({ op: 'turn', dx: 27, dy: 0 }, 0)
    }
  })
  it('names: some, only of what is in front, never two over each other', () => {
    const { d } = open({ reduced: true }).paint()
    const names = d.names ?? []
    assert.ok(names.length > 2 && names.length <= 16, `${names.length}`)
    for (const a of names) {
      assert.ok((d.at[4 * a.i + 3] as number) > 0.35, 'in front')
      for (const b of names)
        if (a !== b)
          assert.ok(
            a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y,
            `${a.i} over ${b.i}`,
          )
    }
  })
  it('a name never lies over another node, at any point of the turn: without a clean place it is left out', () => {
    const c = open({ reduced: true })
    let written = 0
    for (let k = 0; k < 24; k++) {
      const { d } = c.paint()
      for (const n of d.names ?? []) {
        written++
        for (let j = 0; j < N; j++) {
          const [x, y, r] = [d.at[4 * j], d.at[4 * j + 1], d.at[4 * j + 2]] as [number, number, number]
          if (!r || j === n.i) continue
          const dx = x - Math.min(n.x + n.w, Math.max(n.x, x))
          const dy = y - Math.min(n.y + n.h, Math.max(n.y, y))
          assert.ok(Math.hypot(dx, dy) >= r, `the name of ${n.i} over ${j}, turn ${k}`)
        }
      }
      c.cloud.camera({ op: 'turn', dx: 47, dy: 0 }, 0)
    }
    assert.ok(written > 24, `${written} names`)
  })
  it('a long name is shortened to one line that still tells it: its date goes first', () => {
    const wide = (s: string) => s.length * 7
    const cut = (s: string) => shorten(s, wide, 36 * 7)
    assert.equal(cut('Retention'), 'Retention')
    assert.equal(
      cut('Llei 1/2019, del 17 de gener, de la funció pública'),
      'Llei 1/2019 · de la funció pública',
    )
    assert.equal(cut('Codi Penal de Andorra, de l’11 de juliol de 1990'), 'Codi Penal de Andorra')
    const long = cut('Llei 8/2013, sobre els requisits organitzatius i les condicions de funcionament')
    assert.match(long, /^Llei 8\/2013, sobre els requisits…$/)
    assert.ok(cut('Donaudampfschifffahrtselektrizitätenhauptbetriebswerk').length <= 36)
  })
  it('at rest a few lights travel its links while it turns; stopped, none', () => {
    const c = open()
    const { d } = c.run(2500)
    assert.ok(d.pulses > 0 && d.pulses <= 9, `${d.pulses}`)
    const still = open({ spin: false })
    assert.equal(still.run(1500).d.pulses, 0)
  })
  it('the lights it counts are seen: each is painted, as bright as a light', () => {
    // At rest: small white points.
    const c = open()
    c.run(2500)
    let [counted, seen] = [0, 0]
    for (let k = 0; k < 60; k++) {
      const { d, ops } = c.run(80)
      counted += d.pulses
      seen += ops.filter((o) => o.op === 'fill' && o.fill === '#ffffff' && o.alpha > 0.25).length
    }
    assert.ok(seen > 0.4 * counted, `${seen} of ${counted} at rest`)
    // Picked: points along its links, their heads brighter than the accent.
    const p = open({ spin: false, state: { selected: 14 } })
    p.run(1500)
    ;[counted, seen] = [0, 0]
    for (let k = 0; k < 60; k++) {
      const { d, ops } = p.run(80)
      counted += d.pulses
      seen += ops.filter(
        (o) => o.op === 'fill' && o.fill === 'rgba(115, 255, 115, 1)' && o.alpha > 0.4,
      ).length
    }
    assert.ok(counted > 0 && seen > 0.4 * counted, `${seen} of ${counted} picked`)
  })
  it('the name of the node picked leaves the nodes it links with in sight: it lies over a paled one before', () => {
    const linked = (i: number) =>
      edges.flatMap((a, k) => (k % 2 ? [] : a === i ? [edges[k + 1]] : edges[k + 1] === i ? [a] : []))
    let hidden = 0
    for (let i = 0; i < 30; i++) {
      const c = open({ reduced: true, state: { selected: i } })
      for (let k = 0; k < 12; k++) {
        const { d } = c.paint()
        const n = d.names?.find((x) => x.i === i)
        assert.ok(n, `the name of ${i}`)
        for (const j of linked(i) as number[]) {
          const [x, y, r] = [d.at[4 * j], d.at[4 * j + 1], d.at[4 * j + 2]] as [number, number, number]
          if (!r || j === i) continue
          const dx = x - Math.min(n.x + n.w, Math.max(n.x, x))
          const dy = y - Math.min(n.y + n.h, Math.max(n.y, y))
          if (Math.hypot(dx, dy) < r) hidden++
        }
        c.cloud.camera({ op: 'turn', dx: 95, dy: 0 }, 0)
      }
    }
    assert.equal(hidden, 0)
  })
  it('a name that had to go further out is tied to its node by a thin line; one beside it is not', () => {
    let far = 0
    for (let i = 0; i < 30; i++) {
      const c = open({ reduced: true, state: { selected: i } })
      for (let k = 0; k < 12; k++) {
        const { d, ops } = c.paint()
        const n = d.names?.find((x) => x.i === i) as NonNullable<typeof d.names>[number]
        const [x, y, r] = [d.at[4 * i], d.at[4 * i + 1], d.at[4 * i + 2]] as [number, number, number]
        const away =
          Math.hypot(x - Math.min(n.x + n.w, Math.max(n.x, x)), y - Math.min(n.y + n.h, Math.max(n.y, y))) - r
        // From the edge of its node to the edge of its name.
        const tied = ops.some((o, at) => {
          const to = ops[at + 1]
          if (o.op !== 'moveTo' || to?.op !== 'lineTo') return false
          const [ax, ay] = o.args as [number, number]
          const [bx, by] = to.args as [number, number]
          return (
            Math.abs(Math.hypot(ax - x, ay - y) - r) < 8 &&
            bx >= n.x - 1 &&
            bx <= n.x + n.w + 1 &&
            by >= n.y - 1 &&
            by <= n.y + n.h + 1
          )
        })
        assert.equal(tied, away > 14, `the name of ${i}, turn ${k}: ${away.toFixed(1)} away`)
        if (tied) far++
        assert.ok(away < 130, `never lost: ${away}`)
        c.cloud.camera({ op: 'turn', dx: 95, dy: 0 }, 0)
      }
    }
    assert.ok(far > 0 && far < 60, `${far} of 360 names go out`)
  })
  it('the sheets it keeps are painted again when the browser has thrown them away', () => {
    const made: { restored: (() => void) | undefined }[] = []
    const cloud = new Cloud(() => {
      const sheet = {
        width: 1,
        height: 1,
        getContext: () => recorder().ctx,
        addEventListener: (what: string, f: () => void) => {
          if (what === 'contextrestored') sheet.restored = f
        },
        restored: undefined as (() => void) | undefined,
      }
      made.push(sheet)
      return sheet as never
    })
    let asked = 0
    cloud.onLost = () => asked++
    cloud.setMotion({ reduced: true, seen: true, spin: false })
    cloud.setScene(scene)
    cloud.setState(state(), 0)
    cloud.setPositions(place(), 0)
    const paint = () => cloud.paint(recorder().ctx, 0)
    paint()
    const first = made.length
    assert.ok(first > 10)
    paint()
    assert.equal(made.length, first, 'kept from one picture to the next')
    made[0]?.restored?.()
    assert.equal(asked, 1, 'and another picture is asked for')
    paint()
    assert.equal(made.length, 2 * first, 'all of them again')
  })
  it('the name of the node picked is there wherever it is', () => {
    const { d } = open({ reduced: true, state: { selected: 22 } }).paint()
    assert.ok(d.names?.some((x) => x.i === 22))
  })
})
