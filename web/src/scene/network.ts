// What lives on the brain of the door: the points scattered over its surface, the threads that join near ones,
// and the hubs with the long fibres between them. Pure.
import { PART, type Surface } from './anatomy.ts'
import { type Random, seeded } from './random.ts'

export type Dots = { position: Float32Array; normal: Float32Array; look: Float32Array; count: number }
export type Link = { a: number; b: number; length: number }
export type Network = {
  hubs: Float32Array
  normals: Float32Array
  links: Link[]
  // The links of each hub, by their place in `links`.
  of: number[][]
}

// Points over the surface, as many per square millimetre everywhere, and more on the crowns than in the
// furrows. `look`: size, brightness, a phase of its own, and the height of the fold it sits on.
export function scatter(s: Surface, wanted: number, random: Random = seeded(7)): Dots {
  const faces = s.index.length / 3
  const sum = new Float64Array(faces)
  let all = 0
  const p = (i: number) => s.position[i] as number
  for (let f = 0; f < faces; f++) {
    const a = s.index[f * 3] as number
    const b = s.index[f * 3 + 1] as number
    const c = s.index[f * 3 + 2] as number
    const e = (k: number, l: number, axis: number) => p(k * 3 + axis) - p(l * 3 + axis)
    const x = e(b, a, 1) * e(c, a, 2) - e(b, a, 2) * e(c, a, 1)
    const y = e(b, a, 2) * e(c, a, 0) - e(b, a, 0) * e(c, a, 2)
    const z = e(b, a, 0) * e(c, a, 1) - e(b, a, 1) * e(c, a, 0)
    const h = s.height[a] as number
    // The side of a hemisphere that faces the other one is never seen: no points there.
    const inner = s.part[a] === PART.cortex && Math.abs(p(a * 3)) < 2.4 ? 0.05 : 1
    all += Math.hypot(x, y, z) * (0.12 + h ** 1.5) * inner
    sum[f] = all
  }
  const position = new Float32Array(wanted * 3)
  const normal = new Float32Array(wanted * 3)
  const look = new Float32Array(wanted * 4)
  for (let i = 0; i < wanted; i++) {
    // Spread along the running total, so no part is left bare by chance.
    const at = ((i + random()) / wanted) * all
    let lo = 0
    let hi = faces - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if ((sum[mid] as number) < at) lo = mid + 1
      else hi = mid
    }
    let u = random()
    let v = random()
    if (u + v > 1) {
      u = 1 - u
      v = 1 - v
    }
    const a = s.index[lo * 3] as number
    const b = s.index[lo * 3 + 1] as number
    const c = s.index[lo * 3 + 2] as number
    const w = 1 - u - v
    const blend = (from: Float32Array, axis: number) =>
      w * (from[a * 3 + axis] as number) +
      u * (from[b * 3 + axis] as number) +
      v * (from[c * 3 + axis] as number)
    for (let k = 0; k < 3; k++) {
      position[i * 3 + k] = blend(s.position, k)
      normal[i * 3 + k] = blend(s.normal, k)
    }
    const size = random()
    look[i * 4] = 0.55 + 0.9 * size ** 5
    look[i * 4 + 1] = 0.35 + 0.65 * random()
    look[i * 4 + 2] = random()
    look[i * 4 + 3] = s.height[a] as number
  }
  // Any first part of the list is spread over the whole brain: a slow machine draws only that part.
  const order = Array.from({ length: wanted }, (_, i) => i)
  for (let i = wanted - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    ;[order[i], order[j]] = [order[j] as number, order[i] as number]
  }
  const pick = (from: Float32Array, size: number) => {
    const out = new Float32Array(from.length)
    for (let i = 0; i < wanted; i++)
      for (let k = 0; k < size; k++) out[i * size + k] = from[(order[i] as number) * size + k] as number
    return out
  }
  return { position: pick(position, 3), normal: pick(normal, 3), look: pick(look, 4), count: wanted }
}

// Joins each of the first `among` points to its nearest neighbours: pairs of places in the list, each pair once.
export function threads(d: Dots, among: number, each: number, reach: number): Uint32Array {
  const n = Math.min(among, d.count)
  const cells = new Map<string, number[]>()
  const cell = (i: number, k: number) => Math.floor((d.position[i * 3 + k] as number) / reach)
  for (let i = 0; i < n; i++) {
    const key = `${cell(i, 0)},${cell(i, 1)},${cell(i, 2)}`
    const list = cells.get(key)
    if (list) list.push(i)
    else cells.set(key, [i])
  }
  const seen = new Set<number>()
  const out: number[] = []
  for (let i = 0; i < n; i++) {
    const near: [number, number][] = []
    for (let x = -1; x <= 1; x++)
      for (let y = -1; y <= 1; y++)
        for (let z = -1; z <= 1; z++)
          for (const j of cells.get(`${cell(i, 0) + x},${cell(i, 1) + y},${cell(i, 2) + z}`) ?? []) {
            if (j === i) continue
            const dist = Math.hypot(
              (d.position[i * 3] as number) - (d.position[j * 3] as number),
              (d.position[i * 3 + 1] as number) - (d.position[j * 3 + 1] as number),
              (d.position[i * 3 + 2] as number) - (d.position[j * 3 + 2] as number),
            )
            const same =
              (d.normal[i * 3] as number) * (d.normal[j * 3] as number) +
              (d.normal[i * 3 + 1] as number) * (d.normal[j * 3 + 1] as number) +
              (d.normal[i * 3 + 2] as number) * (d.normal[j * 3 + 2] as number)
            if (dist < reach && same > 0.3) near.push([dist, j])
          }
    near.sort((a, b) => a[0] - b[0])
    for (const [, j] of near.slice(0, each)) {
      const key = Math.min(i, j) * n + Math.max(i, j)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(i, j)
    }
  }
  return Uint32Array.from(out)
}

// The hubs: points on the crowns, far from each other; then the fibres. Each hub reaches its nearest hubs, its
// twin on the other side (through the middle), and now and then a far one.
export function network(d: Dots, hubs: number, random: Random = seeded(11)): Network {
  const gap = new Float32Array(d.count).fill(Number.POSITIVE_INFINITY)
  const chosen: number[] = []
  let next = 0
  const at = (i: number, k: number) => d.position[i * 3 + k] as number
  while (chosen.length < Math.min(hubs, d.count)) {
    chosen.push(next)
    let far = -1
    let best = next
    for (let i = 0; i < d.count; i++) {
      const dist = Math.hypot(at(i, 0) - at(next, 0), at(i, 1) - at(next, 1), at(i, 2) - at(next, 2))
      if (dist < (gap[i] as number)) gap[i] = dist
      const inside = Math.abs(at(i, 0)) < 4
      const g = (gap[i] as number) * (inside ? 0.2 : 1) * ((d.look[i * 4 + 3] as number) > 0.7 ? 1 : 0.3)
      if (g > far) {
        far = g
        best = i
      }
    }
    next = best
  }
  const n = chosen.length
  const pos = new Float32Array(n * 3)
  const nor = new Float32Array(n * 3)
  chosen.forEach((c, i) => {
    for (let k = 0; k < 3; k++) {
      pos[i * 3 + k] = d.position[c * 3 + k] as number
      nor[i * 3 + k] = d.normal[c * 3 + k] as number
    }
  })
  const between = (a: number, b: number, flip = 1) =>
    Math.hypot(
      (pos[a * 3] as number) - flip * (pos[b * 3] as number),
      (pos[a * 3 + 1] as number) - (pos[b * 3 + 1] as number),
      (pos[a * 3 + 2] as number) - (pos[b * 3 + 2] as number),
    )
  const links: Link[] = []
  const of: number[][] = Array.from({ length: n }, () => [])
  const has = new Set<number>()
  const join = (a: number, b: number) => {
    const key = Math.min(a, b) * n + Math.max(a, b)
    if (a === b || has.has(key)) return
    has.add(key)
    of[a]?.push(links.length)
    of[b]?.push(links.length)
    links.push({ a, b, length: between(a, b) })
  }
  const all = Array.from({ length: n }, (_, i) => i)
  for (let i = 0; i < n; i++) {
    const near = all.filter((j) => j !== i).sort((a, b) => between(i, a) - between(i, b))
    for (const j of near.slice(0, 3)) join(i, j)
    if (random() < 0.4) {
      const twin = all
        .filter((j) => (pos[j * 3] as number) * (pos[i * 3] as number) < 0)
        .sort((a, b) => between(i, a, -1) - between(i, b, -1))[0]
      if (twin !== undefined) join(i, twin)
    }
    const far = near.filter((j) => between(i, j) > 60 && (pos[j * 3] as number) * (pos[i * 3] as number) > 0)
    const j = far[Math.floor(random() * far.length)]
    if (j !== undefined && random() < 0.9) join(i, j)
  }
  return { hubs: pos, normals: nor, links, of }
}

// The line of a fibre: out of the hub into the white matter, across, and up to the other one. `strand` sets a
// few of them side by side, as a bundle that opens in the middle.
export function fibre(
  net: Network,
  link: Link,
  steps: number,
  spread = 0,
  random: Random = seeded(1),
): Float32Array {
  const out = new Float32Array((steps + 1) * 3)
  const dive = Math.min(34, link.length * 0.42)
  const jig = [0, 1, 2].map(() => (random() - 0.5) * spread)
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    for (let k = 0; k < 3; k++) {
      const a = net.hubs[link.a * 3 + k] as number
      const b = net.hubs[link.b * 3 + k] as number
      const ca = a - (net.normals[link.a * 3 + k] as number) * dive + (jig[k] as number)
      const cb = b - (net.normals[link.b * 3 + k] as number) * dive + (jig[k] as number)
      out[i * 3 + k] = u * u * u * a + 3 * u * u * t * ca + 3 * u * t * t * cb + t * t * t * b
    }
  }
  return out
}

// All the fibres as lines to draw: each a bundle of strands, two ends to every short piece. `along`: how far on the
// fibre a point is, which fibre, and how strong the strand.
export type Fibres = { line: Float32Array; along: Float32Array }
const STEPS = 26
const STRANDS = 6
export function fibres(net: Network, random: Random = seeded(23)): Fibres {
  const line: number[] = []
  const along: number[] = []
  net.links.forEach((link, l) => {
    for (let s = 0; s < STRANDS; s++) {
      const path = fibre(net, link, STEPS, s === 0 ? 0 : 7 + link.length * 0.07, random)
      const share = s === 0 ? 1 : 0.35 + 0.4 * random()
      for (let i = 0; i < STEPS; i++)
        for (const k of [i, i + 1]) {
          line.push(path[k * 3] as number, path[k * 3 + 1] as number, path[k * 3 + 2] as number)
          along.push(k / STEPS, l, share)
        }
    }
  })
  return { line: Float32Array.from(line), along: Float32Array.from(along) }
}
