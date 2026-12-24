// The shape of the brain at the door: one cerebral hemisphere, in millimetres (x to the side, y up, z to the
// front), built lobe by lobe, and the folds of its surface. Run once, by hand, to write web/src/scene/brain.bin
// (scripts/brain/build.ts): the web only reads the result.
import { cubeSphere } from '../../web/src/scene/sphere.ts'

export type V3 = [number, number, number]

import { CENTRE, STRETCH } from '../../web/src/scene/anatomy.ts'

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}

type Lobe = { c: V3; r: V3; pitch: number }
const LOBES: Record<'frontal' | 'parietal' | 'occipital' | 'temporal' | 'core', Lobe> = {
  frontal: { c: [26, 17, 36], r: [29, 38, 47], pitch: 0.1 },
  parietal: { c: [27, 24, -16], r: [34, 41, 50], pitch: 0 },
  occipital: { c: [23, 11, -54], r: [26, 30, 34], pitch: 0.12 },
  temporal: { c: [44, -21, 2], r: [20, 18, 48], pitch: 0.2 },
  core: { c: [30, 4, 4], r: [30, 28, 56], pitch: 0 },
}

function ellipsoid(p: V3, l: Lobe): number {
  const cs = Math.cos(l.pitch)
  const sn = Math.sin(l.pitch)
  const x = p[0] - l.c[0]
  const y0 = p[1] - l.c[1]
  const z0 = p[2] - l.c[2]
  const y = y0 * cs + z0 * sn
  const z = z0 * cs - y0 * sn
  const [a, b, c] = l.r
  const k0 = Math.hypot(x / a, y / b, z / c)
  const k1 = Math.hypot(x / (a * a), y / (b * b), z / (c * c))
  return k1 < 1e-6 ? -Math.min(a, b, c) : (k0 * (k0 - 1)) / k1
}
const union = (a: number, b: number, k: number) => {
  const h = clamp(0.5 + (0.5 * (b - a)) / k, 0, 1)
  return mix(b, a, h) - k * h * (1 - h)
}
const both = (a: number, b: number, k: number) => -union(-a, -b, k)

// How far a point is from the smooth hemisphere (negative inside).
export function hemisphere(p: V3): number {
  let d = ellipsoid(p, LOBES.frontal)
  d = union(d, ellipsoid(p, LOBES.parietal), 14)
  d = union(d, ellipsoid(p, LOBES.occipital), 14)
  d = union(d, ellipsoid(p, LOBES.core), 10)
  d = union(d, ellipsoid(p, LOBES.temporal), 7)
  // The inner side is flat: the two hemispheres face each other across the great fissure.
  return both(d, 1.4 - p[0], 12)
}

export function lobeOf(p: V3): 'frontal' | 'parietal' | 'occipital' | 'temporal' {
  if (below(p, SYLVIAN) && p[2] > -48 && p[1] < 14) return 'temporal'
  if (p[2] < -50) return 'occipital'
  return p[2] > centralZ(p[1]) ? 'frontal' : 'parietal'
}

type Line = [number, number][]
// The named furrows, as lines on the side view: [z, y].
export const SYLVIAN: Line = [
  [52, -23],
  [40, -13],
  [22, -5],
  [0, 1],
  [-20, 9],
  [-32, 20],
]
export const CENTRAL: Line = [
  [-16, 68],
  [-10, 50],
  [-5, 38],
  [3, 24],
  [8, 9],
]
const FURROWS: Line[] = [
  // The two of the temporal lobe, along it.
  [
    [34, -27],
    [22, -21],
    [0, -15],
    [-24, -6],
    [-40, 8],
    [-46, 22],
  ],
  [
    [24, -37],
    [8, -31],
    [-16, -26],
    [-42, -16],
  ],
  // Before and after the central one, beside it.
  [
    [2, 66],
    [7, 48],
    [13, 34],
    [20, 12],
  ],
  [
    [-34, 66],
    [-26, 48],
    [-20, 34],
    [-12, 18],
  ],
  // The two of the frontal lobe, towards the front.
  [
    [8, 48],
    [30, 46],
    [50, 39],
    [64, 31],
  ],
  [
    [14, 28],
    [36, 24],
    [54, 13],
    [66, 4],
  ],
  // Between the parietal lobules, and before the occipital lobe.
  [
    [-24, 42],
    [-42, 42],
    [-60, 32],
    [-74, 16],
  ],
  [
    [-54, 56],
    [-60, 40],
    [-62, 24],
  ],
]

function centralZ(y: number): number {
  for (let i = 1; i < CENTRAL.length; i++) {
    const a = CENTRAL[i - 1] as [number, number]
    const b = CENTRAL[i] as [number, number]
    if (y >= b[1]) return mix(b[0], a[0], clamp((y - b[1]) / (a[1] - b[1]), 0, 1))
  }
  return (CENTRAL.at(-1) as [number, number])[0]
}
function below(p: V3, line: Line): boolean {
  let y = (line[0] as [number, number])[1]
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1] as [number, number]
    const b = line[i] as [number, number]
    if (p[2] <= a[0] && p[2] >= b[0]) y = mix(a[1], b[1], (a[0] - p[2]) / (a[0] - b[0]))
  }
  if (p[2] < (line.at(-1) as [number, number])[0]) y = (line.at(-1) as [number, number])[1]
  return p[1] < y
}

// The distance to a line on the side view, and how far along it the nearest point is (0 to 1).
export function toLine(z: number, y: number, line: Line): { d: number; s: number } {
  let best = Number.POSITIVE_INFINITY
  let s = 0
  for (let i = 1; i < line.length; i++) {
    const [az, ay] = line[i - 1] as [number, number]
    const [bz, by] = line[i] as [number, number]
    const vz = bz - az
    const vy = by - ay
    const t = clamp(((z - az) * vz + (y - ay) * vy) / (vz * vz + vy * vy), 0, 1)
    const d = Math.hypot(z - az - vz * t, y - ay - vy * t)
    if (d < best) {
      best = d
      s = (i - 1 + t) / (line.length - 1)
    }
  }
  return { d: best, s }
}

// Smooth noise, the same on every machine.
const hash = (x: number, y: number, z: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(z, 2147483647 ^ 0x5bd1e995)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295
}
export function noise(x: number, y: number, z: number): number {
  const X = Math.floor(x)
  const Y = Math.floor(y)
  const Z = Math.floor(z)
  const f = (t: number) => t * t * t * (t * (t * 6 - 15) + 10)
  const u = f(x - X)
  const v = f(y - Y)
  const w = f(z - Z)
  const layer = (dz: number) =>
    mix(
      mix(hash(X, Y, Z + dz), hash(X + 1, Y, Z + dz), u),
      mix(hash(X, Y + 1, Z + dz), hash(X + 1, Y + 1, Z + dz), u),
      v,
    )
  return mix(layer(0), layer(1), w) * 2 - 1
}

export type Cortex = { n: number; radius: Float32Array; height: Float32Array; carve: Float32Array }

// The hemisphere over the cube's sphere: for each point, how far out the smooth surface is, how high the folds
// stand there (0 in a furrow, 1 on a crown), and how deep the great furrows cut.
export function cortex(n: number, rounds = 70): Cortex {
  const { dirs, index, count } = cubeSphere(n)
  const radius = new Float32Array(count)
  const pos = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const dx = (dirs[i * 3] as number) * STRETCH[0]
    const dy = (dirs[i * 3 + 1] as number) * STRETCH[1]
    const dz = (dirs[i * 3 + 2] as number) * STRETCH[2]
    let lo = 0
    let hi = 2
    for (let k = 0; k < 22; k++) {
      const t = (lo + hi) / 2
      if (hemisphere([CENTRE[0] + dx * t, CENTRE[1] + dy * t, CENTRE[2] + dz * t]) < 0) lo = t
      else hi = t
    }
    radius[i] = lo
    pos.set([CENTRE[0] + dx * lo, CENTRE[1] + dy * lo, CENTRE[2] + dz * lo], i * 3)
  }
  const area = new Float32Array(count)
  for (let t = 0; t < index.length; t += 3) {
    const [a, b, c] = [index[t] as number, index[t + 1] as number, index[t + 2] as number]
    const e = (k: number, l: number) => (pos[k] as number) - (pos[l] as number)
    const ux = e(b * 3, a * 3)
    const uy = e(b * 3 + 1, a * 3 + 1)
    const uz = e(b * 3 + 2, a * 3 + 2)
    const vx = e(c * 3, a * 3)
    const vy = e(c * 3 + 1, a * 3 + 1)
    const vz = e(c * 3 + 2, a * 3 + 2)
    const s = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 6
    for (const k of [a, b, c]) area[k] = (area[k] as number) + s
  }

  // The great furrows: cut into the shape, and holding the pattern of the small ones beside them.
  const force = new Float32Array(count)
  const carve = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const x = pos[i * 3] as number
    const y = pos[i * 3 + 1] as number
    const z = pos[i * 3 + 2] as number
    const wz = z + 3.4 * noise(x * 0.06, y * 0.07, z * 0.07) + 1.6 * noise(x * 0.15 + 9, y * 0.16, z * 0.16)
    const wy =
      y + 3.4 * noise(x * 0.06 + 40, y * 0.07, z * 0.07) + 1.6 * noise(x * 0.15, y * 0.16 + 7, z * 0.16)
    const side = smooth(8, 24, x)
    const syl = toLine(wz, wy, SYLVIAN)
    const cen = toLine(wz, wy, CENTRAL)
    const deep = Math.exp(-((syl.d / 3.4) ** 2)) * mix(0.8, 0.45, syl.s) * side
    const mid = Math.exp(-((cen.d / 2.6) ** 2)) * smooth(2, 10, x)
    carve[i] = Math.min(1, deep + mid * 0.42)
    let f =
      1.5 * Math.exp(-((syl.d / 3.6) ** 2)) * side + 1.4 * Math.exp(-((cen.d / 3) ** 2)) * smooth(2, 10, x)
    for (const l of FURROWS) f += 0.4 * Math.exp(-((toLine(wz, wy, l).d / 3) ** 2)) * side
    force[i] = -f + 0.2 * noise(x * 0.3, y * 0.4, z * 0.4)
  }

  // The small folds draw themselves: near neighbours pull the same way and farther ones the other way, which
  // settles into winding ridges of one width, as in a cortex.
  const NEAR = 2.25
  const FAR = 4.15
  const REACH = 10
  const cell = new Map<number, number[]>()
  const key = (a: number, b: number, c: number) => (a + 50) * 40000 + (b + 50) * 200 + (c + 50)
  for (let i = 0; i < count; i++) {
    const k = key(
      Math.floor((pos[i * 3] as number) / REACH),
      Math.floor((pos[i * 3 + 1] as number) / REACH),
      Math.floor((pos[i * 3 + 2] as number) / REACH),
    )
    const l = cell.get(k)
    if (l) l.push(i)
    else cell.set(k, [i])
  }
  const start = new Uint32Array(count + 1)
  const who: number[] = []
  const weight: number[] = []
  for (let i = 0; i < count; i++) {
    const px = pos[i * 3] as number
    const py = pos[i * 3 + 1] as number
    const pz = pos[i * 3 + 2] as number
    const cx = Math.floor(px / REACH)
    const cy = Math.floor(py / REACH)
    const cz = Math.floor(pz / REACH)
    const from = who.length
    let sa = 0
    let sb = 0
    const as: number[] = []
    const bs: number[] = []
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++)
          for (const j of cell.get(key(cx + a, cy + b, cz + c)) ?? []) {
            const d2 =
              ((pos[j * 3] as number) - px) ** 2 +
              ((pos[j * 3 + 1] as number) - py) ** 2 +
              ((pos[j * 3 + 2] as number) - pz) ** 2
            if (d2 > REACH * REACH) continue
            const w = area[j] as number
            const g = w * Math.exp(-d2 / (2 * NEAR * NEAR))
            const h = w * Math.exp(-d2 / (2 * FAR * FAR))
            who.push(j)
            as.push(g)
            bs.push(h)
            sa += g
            sb += h
          }
    for (let k = 0; k < as.length; k++) weight.push((as[k] as number) / sa - (bs[k] as number) / sb)
    start[i] = from
    start[i + 1] = who.length
  }
  const W = Float32Array.from(weight)
  const N = Uint32Array.from(who)
  let u = new Float32Array(count)
  let next = new Float32Array(count)
  for (let i = 0; i < count; i++) u[i] = force[i] as number
  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < count; i++) {
      let s = 0
      for (let k = start[i] as number; k < (start[i + 1] as number); k++)
        s += (W[k] as number) * (u[N[k] as number] as number)
      next[i] = Math.tanh(5 * s + 0.26 + 0.5 * (force[i] as number))
    }
    ;[u, next] = [next, u]
  }
  // The slopes softened over a millimetre or so, and the crowns made wider than the furrows.
  const height = new Float32Array(count)
  const SOFT = 1.25
  for (let i = 0; i < count; i++) {
    let s = 0
    let all = 0
    for (let k = start[i] as number; k < (start[i + 1] as number); k++) {
      const j = N[k] as number
      const d2 =
        ((pos[j * 3] as number) - (pos[i * 3] as number)) ** 2 +
        ((pos[j * 3 + 1] as number) - (pos[i * 3 + 1] as number)) ** 2 +
        ((pos[j * 3 + 2] as number) - (pos[i * 3 + 2] as number)) ** 2
      const w = (area[j] as number) * Math.exp(-d2 / (2 * SOFT * SOFT))
      s += w * (u[j] as number)
      all += w
    }
    height[i] = 1 - (1 - clamp((s / all + 0.92) / 1.84, 0, 1)) ** 2
  }
  return { n, radius, height, carve }
}
