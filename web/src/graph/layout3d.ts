// Where the cloud puts each node, in three dimensions (spec rsc-brain-graph-3d): every pair pushes apart, links pull
// their two ends together, and each community is drawn to its own middle, so that the groups that link with each other
// are seen as clusters. Items without links go on a belt around the cloud, and in one group the other groups its pages
// link with on a wider one. Nothing is left to chance: the same wiki always gives the same cloud. It runs in slices, in
// the graph's worker. No DOM here.
import { ROLE } from './layout.ts'

export type Layout3Input = {
  n: number
  // Links as pairs of node indices.
  edges: Uint32Array
  // How big each node is, in the same units.
  radius: Float32Array
  // Per node: its community; −1 for none.
  cluster?: Int32Array
  // Per node: layout.ts ROLE.
  role?: Uint8Array
}

export type Layout3 = {
  // Works for about this long; says whether it is done.
  run(budgetMs: number): boolean
  done(): boolean
  // [x0, y0, z0, …], a new array each time.
  positions(): Float32Array
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5))
// The k-th of n places spread evenly over a ball of radius 1.
function ball(k: number, n: number): [number, number, number] {
  const y = n === 1 ? 0 : 1 - (2 * (k + 0.5)) / n
  const flat = Math.sqrt(1 - y * y)
  // Filled from the inside out, in an order that does not follow the height.
  const r = Math.cbrt((((k * 7919) % n) + 0.5) / n)
  const a = k * GOLDEN
  return [r * flat * Math.cos(a), r * y, r * flat * Math.sin(a)]
}
// The k-th of n places spread evenly over a sphere of radius 1.
function sphere(k: number, n: number): [number, number, number] {
  const y = n === 1 ? 0 : 1 - (2 * (k + 0.5)) / n
  const flat = Math.sqrt(1 - y * y)
  return [flat * Math.cos(k * GOLDEN), y, flat * Math.sin(k * GOLDEN)]
}

// The room kept between two spheres that touch neither.
const GAP = 1.5
// How much flatter than wide the cloud is: a window is wider than it is tall.
const FLAT = 0.78

export function createLayout3(input: Layout3Input): Layout3 {
  const { n, radius } = input
  const all = input.role ?? new Uint8Array(n)
  const free: number[] = []
  for (let i = 0; i < n; i++) if (all[i] === ROLE.free) free.push(i)
  // Nothing linked at all: the items without links are the cloud.
  const alone = free.length === 0
  if (alone) for (let i = 0; i < n; i++) free.push(i)
  const m = free.length
  const xyz = new Float32Array(3 * n)
  const at = new Int32Array(n).fill(-1)
  free.forEach((i, k) => {
    at[i] = k
  })
  // By place in `free`.
  const x = new Float64Array(m)
  const y = new Float64Array(m)
  const z = new Float64Array(m)
  const vx = new Float64Array(m)
  const vy = new Float64Array(m)
  const vz = new Float64Array(m)
  const r = Float64Array.from(free, (i) => radius[i] as number)
  const mean = r.reduce((a, b) => a + b, 0) / Math.max(1, m)
  // The room each node would like around it.
  const room = 2 * mean + 6
  // How hard each pushes, spread over as many as there are.
  const bulk = Float64Array.from(r, (v) => Math.sqrt((0.5 + 0.5 * (v / mean)) / Math.cbrt(Math.max(1, m))))
  const s: number[] = []
  const t: number[] = []
  const degree = new Float64Array(m)
  for (let e = 0; e + 1 < input.edges.length; e += 2) {
    const a = at[input.edges[e] as number] as number
    const b = at[input.edges[e + 1] as number] as number
    if (a === b || a < 0 || b < 0) continue
    s.push(a)
    t.push(b)
    degree[a] = (degree[a] as number) + 1
    degree[b] = (degree[b] as number) + 1
  }
  // The communities of two or more, the biggest first; the rest stand on their own.
  const by = new Map<number, number[]>()
  free.forEach((i, k) => {
    const c = input.cluster?.[i] ?? -1
    if (c < 0) return
    const list = by.get(c)
    if (list) list.push(k)
    else by.set(c, [k])
  })
  const teams = [...by.entries()]
    .filter(([, list]) => list.length > 1)
    .sort((a, b) => b[1].length - a[1].length || a[0] - b[0])
    .map(([, list]) => list)
  const R = room * Math.cbrt(m) * 0.72
  const single = new Uint8Array(m).fill(1)
  teams.forEach((list, k) => {
    const [cx, cy, cz] = teams.length === 1 ? [0, 0, 0] : sphere(k, teams.length)
    const wide = room * Math.cbrt(list.length) * 0.6
    // Near the middle: the communities are the heart of the cloud.
    const out = Math.max(0, 0.5 * R - wide * 0.3)
    list.forEach((i, j) => {
      const [bx, by2, bz] = ball(j, list.length)
      single[i] = 0
      x[i] = cx * out + bx * wide
      y[i] = cy * out + by2 * wide
      z[i] = cz * out + bz * wide
    })
  })
  const singles: number[] = []
  for (let i = 0; i < m; i++) if (single[i]) singles.push(i)
  singles.forEach((i, k) => {
    // Those that link with nothing are scattered all around them.
    const [bx, by2, bz] = sphere(k, singles.length)
    const out = teams.length
      ? (0.8 + 0.3 * ((k * 0.618034) % 1)) * R
      : R * Math.cbrt((k + 0.5) / singles.length)
    x[i] = bx * out
    y[i] = by2 * out
    z[i] = bz * out
  })

  // The more nodes, the fewer steps: about the same time for 100 as for 1 000.
  const STEPS = m <= 1 ? 0 : Math.round(Math.min(260, Math.max(70, 60_000 / m)))
  let step = 0
  let parting = 0
  let filled = false
  let done = false

  function tick() {
    const heat = (1 - step / STEPS) ** 1.5
    // Every pair pushes apart, less with the distance, and big nodes push harder: `bulk` is each one's share.
    // (The arrays are named again here: read from this function's own frame, the loop runs several times faster.)
    const [X, Y, Z, VX, VY, VZ, B, S] = [x, y, z, vx, vy, vz, bulk, r]
    const push = room * room * 0.5 * heat
    const M = m
    for (let i = 1; i < M; i++) {
      const xi = X[i] as number
      const yi = Y[i] as number
      const zi = Z[i] as number
      const bi = push * (B[i] as number)
      const ri = S[i] as number
      let fx = 0
      let fy = 0
      let fz = 0
      for (let j = 0; j < i; j++) {
        const dx = xi - (X[j] as number)
        const dy = yi - (Y[j] as number)
        const dz = zi - (Z[j] as number)
        const d2 = dx * dx + dy * dy + dz * dz + 0.01
        let f = (bi * (B[j] as number)) / d2
        const near = (ri + (S[j] as number)) * 1.12 + GAP
        if (d2 < near * near) f += (0.4 * (near - Math.sqrt(d2))) / Math.sqrt(d2)
        const px = dx * f
        const py = dy * f
        const pz = dz * f
        fx += px
        fy += py
        fz += pz
        VX[j] = (VX[j] as number) - px
        VY[j] = (VY[j] as number) - py
        VZ[j] = (VZ[j] as number) - pz
      }
      VX[i] = (VX[i] as number) + fx
      VY[i] = (VY[i] as number) + fy
      VZ[i] = (VZ[i] as number) + fz
    }
    for (let e = 0; e < s.length; e++) {
      const a = s[e] as number
      const b = t[e] as number
      const dx = (x[b] as number) - (x[a] as number)
      const dy = (y[b] as number) - (y[a] as number)
      const dz = (z[b] as number) - (z[a] as number)
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-6
      const rest = (r[a] as number) + (r[b] as number) + room * 0.7
      const f = (((d - rest) / d) * 0.5 * heat) / Math.min(degree[a] as number, degree[b] as number)
      const share = (degree[a] as number) / ((degree[a] as number) + (degree[b] as number))
      vx[b] = (vx[b] as number) - dx * f * share
      vy[b] = (vy[b] as number) - dy * f * share
      vz[b] = (vz[b] as number) - dz * f * share
      vx[a] = (vx[a] as number) + dx * f * (1 - share)
      vy[a] = (vy[a] as number) + dy * f * (1 - share)
      vz[a] = (vz[a] as number) + dz * f * (1 - share)
    }
    for (const list of teams) {
      let cx = 0
      let cy = 0
      let cz = 0
      for (const i of list) {
        cx += x[i] as number
        cy += y[i] as number
        cz += z[i] as number
      }
      cx /= list.length
      cy /= list.length
      cz /= list.length
      const k = 0.14 * heat
      for (const i of list) {
        vx[i] = (vx[i] as number) + (cx - (x[i] as number)) * k
        vy[i] = (vy[i] as number) + (cy - (y[i] as number)) * k
        vz[i] = (vz[i] as number) + (cz - (z[i] as number)) * k
      }
    }
    const most = room * 1.5
    for (let i = 0; i < m; i++) {
      // Those that link with nothing are drawn in more: they fill the cloud, they do not stretch it.
      const g = (single[i] ? 0.11 : 0.06) * heat
      vx[i] = ((vx[i] as number) - (x[i] as number) * g) * 0.6
      vy[i] = ((vy[i] as number) - ((y[i] as number) * g) / FLAT ** 2) * 0.6
      vz[i] = ((vz[i] as number) - (z[i] as number) * g) * 0.6
      const v = Math.hypot(vx[i] as number, vy[i] as number, vz[i] as number)
      const k = v > most ? most / v : 1
      x[i] = (x[i] as number) + (vx[i] as number) * k
      y[i] = (y[i] as number) + (vy[i] as number) * k
      z[i] = (z[i] as number) + (vz[i] as number) * k
    }
  }

  // Parts whatever still touches; says whether nothing did.
  function part(): boolean {
    let touching = false
    const [X, Y, Z, S] = [x, y, z, r]
    const M = m
    for (let i = 0; i < M; i++)
      for (let j = 0; j < i; j++) {
        let dx = (X[i] as number) - (X[j] as number)
        const dy = (Y[i] as number) - (Y[j] as number)
        const dz = (Z[i] as number) - (Z[j] as number)
        const near = ((S[i] as number) + (S[j] as number)) * 1.12 + GAP
        let d2 = dx * dx + dy * dy + dz * dz
        if (d2 >= near * near * 0.998) continue
        touching = true
        if (d2 < 1e-9) {
          dx = 1e-3 * (1 + i)
          d2 = dx * dx
        }
        const d = Math.sqrt(d2)
        const k = (0.51 * (near - d)) / d
        x[i] = (x[i] as number) + dx * k
        y[i] = (y[i] as number) + dy * k
        z[i] = (z[i] as number) + dz * k
        x[j] = (x[j] as number) - dx * k
        y[j] = (y[j] as number) - dy * k
        z[j] = (z[j] as number) - dz * k
      }
    return !touching
  }

  // No hole in the middle, and nobody far out: each keeps its direction, and goes part of the way to where it would be
  // if the cloud were filled evenly from the inside out.
  function fill(cx: number, cy: number, cz: number) {
    if (m < 8 || filled) return
    filled = true
    const far = Array.from({ length: m }, (_, i) =>
      Math.hypot((x[i] as number) - cx, ((y[i] as number) - cy) / FLAT, (z[i] as number) - cz),
    )
    const order = Array.from({ length: m }, (_, i) => i).sort(
      (a, b) => (far[a] as number) - (far[b] as number) || a - b,
    )
    const out = far[order[Math.floor(m * 0.7)] as number] as number
    order.forEach((i, k) => {
      const even = out * Math.cbrt((k + 0.5) / m)
      const now = Math.max(1e-6, far[i] as number)
      const s = 1 + 0.85 * (even / now - 1)
      x[i] = cx + ((x[i] as number) - cx) * s
      y[i] = cy + ((y[i] as number) - cy) * s
      z[i] = cz + ((z[i] as number) - cz) * s
    })
    for (let k = 0; k < 60 && !part(); k++);
  }

  function finish() {
    // The middle of the cloud is the middle of the world.
    let cx = 0
    let cy = 0
    let cz = 0
    for (let i = 0; i < m; i++) {
      cx += (x[i] as number) / m
      cy += (y[i] as number) / m
      cz += (z[i] as number) / m
    }
    fill(cx, cy, cz)
    let reach = 0
    free.forEach((i, k) => {
      const px = (x[k] as number) - cx
      const pz = (z[k] as number) - cz
      xyz[3 * i] = m === 1 ? 0 : px
      xyz[3 * i + 1] = m === 1 ? 0 : (y[k] as number) - cy
      xyz[3 * i + 2] = m === 1 ? 0 : pz
      reach = Math.max(reach, Math.hypot(px, pz) + (r[k] as number))
    })
    if (!alone) belts(xyz, reach, all, input)
    done = true
  }

  const layout: Layout3 = {
    run(budgetMs) {
      const from = performance.now()
      while (!done) {
        if (step < STEPS) {
          tick()
          step += 1
        } else if (m > 1 && parting < 80) {
          parting = part() ? 80 : parting + 1
        } else finish()
        if (performance.now() - from >= budgetMs) break
      }
      return done
    },
    done: () => done,
    positions: () => xyz.slice(),
  }
  return layout
}

// The belt: the items without links, side by side on rings around the cloud, as many rings as they need; and outside
// it the other groups a group links with, each on the side of the pages it links with.
function belts(xyz: Float32Array, reach: number, role: Uint8Array, input: Layout3Input): void {
  const { radius, edges } = input
  let out = reach
  const lone: number[] = []
  const rim: number[] = []
  for (let i = 0; i < role.length; i++) {
    if (role[i] === ROLE.orphan) lone.push(i)
    else if (role[i] === ROLE.rim) rim.push(i)
  }
  const wave = (a: number, k: number) => 0.035 * reach * Math.sin(3 * a + k)
  for (let from = 0, ring = 0; from < lone.length; ring++) {
    const size = Math.max(...lone.map((i) => radius[i] as number))
    out += ring === 0 ? size + 0.14 * reach + 12 : 3.4 * size
    const fit = Math.max(6, Math.floor((2 * Math.PI * out) / (4.2 * size)))
    // The last ring is as evenly spread as the others.
    const now = lone.slice(from, from + fit)
    now.forEach((i, k) => {
      const a = (k / now.length) * 2 * Math.PI + ring * 1.3
      xyz[3 * i] = out * Math.cos(a)
      xyz[3 * i + 1] = wave(a, ring)
      xyz[3 * i + 2] = out * Math.sin(a)
    })
    from += fit
  }
  if (!rim.length) return
  const size = Math.max(...rim.map((i) => radius[i] as number))
  out = Math.max(out + size + 0.16 * reach + 14, (rim.length * 2.4 * size) / (2 * Math.PI))
  const toward = new Map(rim.map((i) => [i, [0, 0] as [number, number]]))
  for (let e = 0; e + 1 < edges.length; e += 2)
    for (const [g, p] of [
      [edges[e], edges[e + 1]],
      [edges[e + 1], edges[e]],
    ] as [number, number][]) {
      const v = toward.get(g)
      if (!v || toward.has(p)) continue
      v[0] += xyz[3 * p] as number
      v[1] += xyz[3 * p + 2] as number
    }
  const angle = (i: number) =>
    Math.atan2((toward.get(i) as number[])[1] as number, (toward.get(i) as number[])[0] as number)
  const order = [...rim].sort((a, b) => angle(a) - angle(b) || a - b)
  // Evenly spread in that order, turned to sit as near its own side as the others let it.
  const step = (2 * Math.PI) / order.length
  let sx = 0
  let sy = 0
  order.forEach((i, k) => {
    sx += Math.cos(angle(i) - k * step)
    sy += Math.sin(angle(i) - k * step)
  })
  const turn = Math.atan2(sy, sx)
  order.forEach((i, k) => {
    const a = turn + k * step
    xyz[3 * i] = out * Math.cos(a)
    xyz[3 * i + 1] = wave(a, 2)
    xyz[3 * i + 2] = out * Math.sin(a)
  })
}

// Focus as a cloud: the page in the middle, its neighbours on a sphere around it, theirs on a wider one, each beside the
// neighbour that leads to it. `hood`: how far each item is; `via`: the neighbour a two-hop item is reached through.
export function shells(
  n: number,
  hood: ReadonlyMap<number, number>,
  via: (i: number) => number | undefined,
  radius: Float32Array,
): Float32Array {
  const xyz = new Float32Array(3 * n)
  const of = (h: number) => [...hood].filter(([, d]) => d === h).map(([i]) => i)
  const one = of(1).sort((a, b) => a - b)
  const two = of(2).sort((a, b) => a - b)
  const big = Math.max(4, ...[...hood.keys()].map((i) => radius[i] as number))
  // Wide enough for its items to sit side by side.
  const wide = (count: number) => 1.5 * big * Math.sqrt(count)
  const r1 = Math.max(6 * big, wide(one.length))
  const r2 = Math.max(1.9 * r1, wide(two.length))
  const dir = new Map<number, [number, number, number]>()
  one.forEach((i, k) => {
    dir.set(i, sphere(k, one.length))
  })
  const kids = new Map<number, number[]>()
  for (const i of two) {
    const v = via(i) ?? one[0] ?? -1
    kids.set(v, [...(kids.get(v) ?? []), i])
  }
  for (const [v, list] of kids) {
    const p = dir.get(v) ?? [0, 0, -1]
    // Two directions across it.
    const flat = Math.abs(p[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]
    const u = unit([
      (p[1] as number) * (flat[2] as number) - (p[2] as number) * (flat[1] as number),
      (p[2] as number) * (flat[0] as number) - (p[0] as number) * (flat[2] as number),
      (p[0] as number) * (flat[1] as number) - (p[1] as number) * (flat[0] as number),
    ])
    const w: [number, number, number] = [
      p[1] * u[2] - p[2] * u[1],
      p[2] * u[0] - p[0] * u[2],
      p[0] * u[1] - p[1] * u[0],
    ]
    list.forEach((i, k) => {
      const a = k * GOLDEN
      const away = (list.length === 1 ? 0 : 1.25 * big * Math.sqrt(k + 0.6)) / r2
      dir.set(
        i,
        unit([
          p[0] + away * (u[0] * Math.cos(a) + w[0] * Math.sin(a)),
          p[1] + away * (u[1] * Math.cos(a) + w[1] * Math.sin(a)),
          p[2] + away * (u[2] * Math.cos(a) + w[2] * Math.sin(a)),
        ]),
      )
    })
  }
  // Those of two parents that meet part, along the sphere.
  const need = (2.5 * big) / r2
  for (let pass = 0; pass < 30; pass++) {
    let moved = false
    for (let i = 0; i < two.length; i++)
      for (let j = 0; j < i; j++) {
        const a = dir.get(two[i] as number) as [number, number, number]
        const b = dir.get(two[j] as number) as [number, number, number]
        const d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]] as [number, number, number]
        const l = Math.hypot(...d)
        if (l >= need) continue
        moved = true
        const k = l < 1e-6 ? 0 : (0.5 * (need - l)) / l
        const e = l < 1e-6 ? 1e-3 * (1 + i) : 0
        dir.set(two[i] as number, unit([a[0] + d[0] * k + e, a[1] + d[1] * k, a[2] + d[2] * k]))
        dir.set(two[j] as number, unit([b[0] - d[0] * k, b[1] - d[1] * k + e, b[2] - d[2] * k]))
      }
    if (!moved) break
  }
  for (const [list, r] of [
    [one, r1],
    [two, r2],
  ] as const)
    for (const i of list) {
      const d = dir.get(i) as [number, number, number]
      xyz.set([d[0] * r, d[1] * r, d[2] * r], 3 * i)
    }
  return xyz
}

function unit(v: [number, number, number]): [number, number, number] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / l, v[1] / l, v[2] / l]
}
