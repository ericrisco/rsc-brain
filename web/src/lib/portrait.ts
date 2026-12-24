// The portrait of a brain (spec home-brains): a constellation of its largest areas in three dimensions, free of the DOM.
// Each area is a star with its pages around it, as many as it has (a share of them in a large wiki), in the colours of
// their state; the threads are the links between areas. Where each star falls comes from the name of the brain and of
// the area, so a brain always looks like itself, and never like another. ui/sky.ts paints it.
export type Area = { area: string; title: string | null; count: number; current: number; stale: number }
export type Between = { a: number; b: number; links: number }
export type State = 'current' | 'stale' | 'old'
export type Point = { x: number; y: number; z: number }
// `r`: all it takes, its pages included; `core`: its body alone. A page is where it is seen from its star.
export type Star = Point & {
  key: string
  r: number
  core: number
  // The state most of its pages are in.
  state: State
  pages: (Point & { state: State })[]
}
export type Thread = { a: number; b: number; weight: number }
export type Portrait = { stars: Star[]; threads: Thread[] }
// A star as it is seen: in pixels of its frame, and how near it is, from 0 (far) to 1 (near).
export type Spot = { x: number; y: number; r: number; core: number; near: number; scale: number }
// Where a name goes: under its star, or over it near the bottom edge.
export type Name = { star: number; over: boolean }

// How many pages are drawn at most, in all; and how big one is.
const PAGES_DRAWN = 760
export const PAGE_R = 1.15
const TURN = Math.PI * (3 - Math.sqrt(5))

// A number from a text (FNV-1a), and from it a series of numbers from 0 to 1 (mulberry32).
export function seedOf(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193)
  return h >>> 0
}
export function randomOf(seed: number): () => number {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const stateOf = (a: Area): State => {
  const old = a.count - a.current - a.stale
  return a.current >= a.stale && a.current >= old ? 'current' : a.stale >= old ? 'stale' : 'old'
}

export function layout(slug: string, areas: readonly Area[], between: readonly Between[]): Portrait {
  const total = areas.reduce((n, a) => n + a.count, 0)
  const share = Math.min(1, PAGES_DRAWN / Math.max(1, total))
  const drawn = areas.map((a) => (share === 1 ? a.count : Math.max(3, Math.round(a.count * share))))
  const biggest = Math.max(1, ...drawn)
  // Few areas lie nearly on one plane, so none hides another; many fill the space.
  const deep = Math.min(0.85, 0.2 + areas.length * 0.03)
  const spots = areas.map((a, i) => {
    const n = drawn[i] as number
    // Next to the largest, a small one looks smaller than its share: they are told apart at a glance.
    const weight = Math.sqrt(n) * (0.6 + 0.4 * (n / biggest))
    const core = 2.4 + 1.15 * weight
    const random = randomOf(seedOf(`${slug}/${a.area}`))
    return {
      core,
      r: core + 3 + 2.7 * weight,
      u: random(),
      v: random(),
      w: random(),
      turn: random() * 2 * Math.PI,
    }
  })
  // The space they are dealt into is as large as all they take.
  const size = Math.cbrt(spots.reduce((n, s) => n + s.r ** 3, 0) / Math.max(0.35, deep)) * 1.05
  const stars: Star[] = spots.map((s, i) => {
    const a = areas[i] as Area
    const n = drawn[i] as number
    // Anywhere in an oval, the largest nearer to the middle.
    const up = 2 * s.u - 1
    const flat = Math.sqrt(1 - up * up)
    const far = areas.length === 1 ? 0 : Math.cbrt(0.08 + 0.92 * s.v) * (1 - 0.45 * (n / biggest))
    const round = s.w * 2 * Math.PI
    const current = Math.round((a.current / a.count) * n)
    const stale = Math.min(n - current, Math.round((a.stale / a.count) * n))
    return {
      key: a.area,
      x: flat * Math.cos(round) * far * size * 1.7,
      y: up * far * size * 0.8,
      z: flat * Math.sin(round) * far * size * deep,
      r: s.r,
      core: s.core,
      state: stateOf(a),
      // Even over a ball; what is up to date nearest the core, what was left behind at the rim.
      pages: Array.from({ length: n }, (_, k) => {
        const y = n === 1 ? 0.3 : 1 - (2 * (k + 0.5)) / n
        const out = Math.sqrt(1 - y * y)
        const t = s.turn + k * TURN
        const from = s.core + 2.4
        const d = from + (s.r - PAGE_R - from) * (0.25 + 0.75 * ((k * 0.618034) % 1))
        return { d, x: out * Math.cos(t) * d, y: y * d, z: out * Math.sin(t) * d }
      })
        .sort((p, q) => p.d - q.d)
        .map(({ x, y, z }, k) => ({
          x,
          y,
          z,
          state: (k < current ? 'current' : k < current + stale ? 'stale' : 'old') as State,
        })),
    }
  })

  const ROUNDS = 140
  for (let round = 0; round < ROUNDS; round++) {
    const cool = 1 - round / ROUNDS
    // Areas with links draw near each other, the more the stronger; and all of them, a little, to the middle.
    for (const l of between) {
      const [p, q] = [stars[l.a], stars[l.b]] as [Star, Star]
      const d = Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z) || 1
      const want = (d - p.r - q.r) / d
      if (want <= 0) continue
      const f = want * 0.02 * cool * Math.min(1, 0.3 + Math.log2(1 + l.links) / 8)
      for (const k of ['x', 'y', 'z'] as const) {
        const step = (q[k] - p[k]) * f
        p[k] += step
        q[k] -= step
      }
    }
    for (const s of stars) {
      s.x *= 1 - 0.004 * cool
      s.y *= 1 - 0.012 * cool
      s.z *= 1 - 0.012 * cool
    }
    for (let i = 0; i < stars.length; i++)
      for (let j = i + 1; j < stars.length; j++) {
        const [p, q] = [stars[i], stars[j]] as [Star, Star]
        const dx = q.x - p.x || 0.01
        const dy = q.y - p.y || 0.01
        // What is behind another counts as nearer than it is: they part to the sides, where it shows.
        const dz = (q.z - p.z) * 0.6
        const d = Math.hypot(dx, dy, dz)
        const over = (p.r + q.r) * 0.94 - d
        if (over <= 0) continue
        // The smaller one gives way more.
        const part = (q.r / (p.r + q.r)) * 0.55
        const rest = 0.55 - part
        p.x -= (dx / d) * over * part
        p.y -= (dy / d) * over * part * 0.8
        p.z -= (dz / d) * over * part * deep
        q.x += (dx / d) * over * rest
        q.y += (dy / d) * over * rest * 0.8
        q.z += (dz / d) * over * rest * deep
      }
  }
  for (const k of ['x', 'y', 'z'] as const) {
    const low = Math.min(...stars.map((s) => s[k] - s.r))
    const high = Math.max(...stars.map((s) => s[k] + s.r))
    for (const s of stars) s[k] -= (low + high) / 2
  }
  const most = Math.max(1, ...between.map((l) => l.links))
  return {
    stars,
    threads: between.map((l) => ({ a: l.a, b: l.b, weight: Math.log2(1 + l.links) / Math.log2(1 + most) })),
  }
}

// The camera: how it is turned, and how the constellation fits the frame. `sx` and `sy` draw the stars apart along the
// side with room to spare; the stars themselves stay round.
export type Pose = { yaw: number; pitch: number }
export type Fit = { scale: number; sx: number; sy: number; eye: number; reach: number }
// It turns this much to each side, and back; from a little above.
export const SWING = 0.42
export const PITCH = 0.16
export const POSES: Pose[] = [-1, 0, 1].map((k) => ({ yaw: k * SWING, pitch: PITCH }))

const seen = (p: Point, pose: Pose, eye: number, out: { x: number; y: number; z: number; k: number }) => {
  const cy = Math.cos(pose.yaw)
  const sy = Math.sin(pose.yaw)
  const back = p.z * cy - p.x * sy
  const cp = Math.cos(pose.pitch)
  const sp = Math.sin(pose.pitch)
  out.z = back * cp + p.y * sp
  out.k = eye / Math.max(eye * 0.2, eye + out.z)
  out.x = (p.x * cy + p.z * sy) * out.k
  out.y = (p.y * cp - back * sp) * out.k
}

export function fitOf(stars: readonly Star[], width: number, height: number): Fit {
  const reach = Math.max(1, ...stars.map((s) => Math.hypot(s.x, s.y, s.z) + s.r))
  const eye = reach * 3
  let hx = 1
  let hy = 1
  const out = { x: 0, y: 0, z: 0, k: 1 }
  for (const pose of POSES)
    for (const s of stars) {
      seen(s, pose, eye, out)
      hx = Math.max(hx, Math.abs(out.x) + s.r * out.k)
      hy = Math.max(hy, Math.abs(out.y) + s.r * out.k)
    }
  const room = 0.95
  const scale = Math.min((width * room) / (2 * hx), (height * room) / (2 * hy))
  return {
    scale,
    sx: Math.min(1.5, (width * room) / (2 * hx * scale)),
    sy: Math.min(1.5, (height * room) / (2 * hy * scale)),
    eye,
    reach,
  }
}

// The stars as they are seen from a pose, in a frame of this size.
export function project(
  stars: readonly Pick<Star, 'x' | 'y' | 'z' | 'r' | 'core'>[],
  pose: Pose,
  fit: Fit,
  width: number,
  height: number,
): Spot[] {
  const out = { x: 0, y: 0, z: 0, k: 1 }
  return stars.map((s) => {
    seen(s, pose, fit.eye, out)
    const scale = fit.scale * out.k
    return {
      x: width / 2 + out.x * fit.scale * fit.sx,
      y: height / 2 + out.y * fit.scale * fit.sy,
      r: s.r * scale,
      core: s.core * scale,
      near: Math.min(1, Math.max(0, 0.5 - out.z / (1.3 * fit.reach))),
      scale,
    }
  })
}

// The names of the largest areas, each where no other name is from any of the poses given. `first`, the one pointed at,
// always has its name.
const NAMES = 5
export const NAME_H = 22
export function namesOf(
  poses: readonly (readonly Spot[])[],
  areas: readonly Pick<Area, 'area' | 'title'>[],
  width: number,
  height: number,
  first: number | null = null,
): Name[] {
  const wanted = Math.min(NAMES, Math.max(2, Math.round(width / 130)))
  // As wide as the sheet lets a name be (home.css).
  const widest = width >= 900 ? 280 : 190
  const order = areas.map((_, i) => i)
  if (first !== null) order.unshift(...order.splice(first, 1))
  const taken = poses.map((): { x: number; y: number; w: number }[] => [])
  const out: Name[] = []
  for (const i of order) {
    if (out.length >= wanted) break
    const a = areas[i]
    if (!a || poses.some((p) => !p[i])) continue
    const w = Math.min(widest, (a.title ?? a.area).length * 7.6 + 18)
    const over = poses.some((p) => bottomOf(p[i] as Spot) + NAME_H > height)
    const boxes = poses.map((p) => ({ ...placeOf(p[i] as Spot, over, w, width), w }))
    const free = boxes.every((b, k) =>
      taken[k]?.every((o) => Math.abs(o.x - b.x) >= (o.w + b.w) / 2 || Math.abs(o.y - b.y) >= NAME_H),
    )
    if (!free) continue
    boxes.forEach((b, k) => {
      taken[k]?.push(b)
    })
    out.push({ star: i, over })
  }
  return out
}
const bottomOf = (s: Spot) => s.y + s.core + 5
// The middle of a name `w` wide, kept inside the frame.
export const placeOf = (s: Spot, over: boolean, w: number, width: number): { x: number; y: number } => ({
  x: Math.min(width - w / 2 - 6, Math.max(w / 2 + 6, s.x)),
  y: over ? s.y - s.core - 5 - NAME_H / 2 : bottomOf(s) + NAME_H / 2,
})

// The star under a point (of two, the one in front), or the nearest within reach of it.
export function nearest(spots: readonly Spot[], x: number, y: number): number | null {
  let best: number | null = null
  let least = 10
  let front = -1
  spots.forEach((s, i) => {
    const d = Math.max(0, Math.hypot(s.x - x, s.y - y) - s.r)
    if (d > least || (d === least && s.near <= front)) return
    least = d
    front = s.near
    best = i
  })
  return best
}

// How many lights travel its threads at a time: the more it is used, the more; one at least when it is used at all.
export const lightsOf = (uses: number): number =>
  uses <= 0 ? 0 : Math.min(18, Math.round(1 + Math.sqrt(uses) / 3.6))

// A brain with nothing in it yet: the paths its first pages will take, each tilted its own way.
export function newborn(slug: string): { r: number; tilt: number; lean: number; at: number }[] {
  const random = randomOf(seedOf(slug))
  return [0.34, 0.6, 0.88].map((r) => ({
    r: r + random() * 0.08,
    tilt: 0.3 + random() * 0.35,
    lean: (random() - 0.5) * 0.9,
    at: random() * 2 * Math.PI,
  }))
}
