// The portrait of a brain (spec home-brains): a constellation of its largest areas, free of the DOM. Each area is a star
// with its pages around it, as many as it has (a share of them in a large wiki), in the colours of their state; the
// lines are the links between areas. Where each star falls comes from the name of the brain and of the area, so a brain
// always looks like itself, and never like another.
export type Area = { area: string; title: string | null; count: number; current: number; stale: number }
export type Between = { a: number; b: number; links: number }
export type State = 'current' | 'stale' | 'old'
export type Star = {
  x: number
  y: number
  // All it takes, its pages included, and its core alone.
  r: number
  core: number
  // The state most of its pages are in.
  state: State
  pages: { x: number; y: number; state: State }[]
}
export type Line = { path: string; weight: number }
// Where a name goes: under its star, or over it near the bottom edge.
export type Name = { star: number; x: number; y: number; over: boolean }
// `dot`: how big a page is drawn.
export type Portrait = { stars: Star[]; lines: Line[]; dot: number }

export const PORTRAIT_W = 800
export const PORTRAIT_H = 400
// How many pages are drawn at most, in all.
const PAGES_DRAWN = 760
const GAP = 7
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
  // Pages sit as far apart as they need to be told apart: a little closer the more there are.
  const all = drawn.reduce((n, d) => n + d, 0)
  const step = 9 - 3.4 * Math.min(1, all / PAGES_DRAWN)
  const biggest = Math.max(1, ...drawn)
  // How much of the frame it takes: a small wiki is a small cluster, with the night around it.
  const room = Math.min(1, 0.4 + 0.15 * Math.log10(Math.max(1, total)))
  const spots = areas.map((a, i) => {
    const n = drawn[i] as number
    // Next to the largest, a small one looks smaller than its share: they are told apart at a glance.
    const weight = Math.sqrt(n) * (0.62 + 0.55 * (n / biggest))
    const core = 3 + Math.min(12, weight)
    const random = randomOf(seedOf(`${slug}/${a.area}`))
    // Around the middle, in an oval, the largest nearer to it.
    const angle = random() * 2 * Math.PI
    const far = (0.12 + 0.88 * Math.sqrt((i + 0.5) / areas.length)) * (areas.length === 1 ? 0 : 1)
    return {
      core,
      r: core + 5 + step * weight,
      x: PORTRAIT_W / 2 + Math.cos(angle) * far * PORTRAIT_W * 0.46 * room,
      y: PORTRAIT_H / 2 + Math.sin(angle) * far * PORTRAIT_H * 0.44 * room,
      turn: random() * 2 * Math.PI,
    }
  })
  // Too much to fit: everything a little smaller; a few pages: a little larger, never as much as to fill it.
  const filled = spots.reduce((n, s) => n + (s.r + GAP / 2) ** 2 * Math.PI, 0)
  const most = Math.max(0, ...spots.map((s) => s.r))
  const grown = Math.min(2.4, Math.sqrt((PORTRAIT_W * PORTRAIT_H * 0.2) / filled))
  const scale = Math.min(
    Math.max(1, grown),
    Math.sqrt((PORTRAIT_W * PORTRAIT_H * 0.58) / filled),
    (PORTRAIT_H / 2 - 14) / most,
  )
  for (const s of spots) {
    s.r *= scale
    s.core *= Math.max(0.75, scale)
  }

  type Spot = (typeof spots)[0]
  const inside = (s: Spot) => {
    s.x = Math.min(PORTRAIT_W - s.r - 4, Math.max(s.r + 4, s.x))
    s.y = Math.min(PORTRAIT_H - s.r - 4, Math.max(s.r + 4, s.y))
  }
  const apart = (gap: number) => {
    let moved = false
    for (let i = 0; i < spots.length; i++)
      for (let j = i + 1; j < spots.length; j++) {
        const [p, q] = [spots[i], spots[j]] as [Spot, Spot]
        const dx = q.x - p.x || 0.01
        const dy = q.y - p.y || 0.01
        const d = Math.hypot(dx, dy)
        const over = p.r + q.r + gap - d
        if (over <= 0) continue
        moved = true
        // The smaller one gives way more.
        const part = q.r / (p.r + q.r)
        p.x -= (dx / d) * over * part * 0.6
        p.y -= (dy / d) * over * part * 0.6
        q.x += (dx / d) * over * (1 - part) * 0.6
        q.y += (dy / d) * over * (1 - part) * 0.6
      }
    return moved
  }
  for (let round = 0; round < 160; round++) {
    // Areas with links draw near each other, the more the stronger.
    const pull = 0.03 * (1 - round / 160)
    for (const l of between) {
      const [p, q] = [spots[l.a], spots[l.b]] as [Spot, Spot]
      const dx = q.x - p.x
      const dy = q.y - p.y
      const d = Math.hypot(dx, dy) || 1
      const want = (d - p.r - q.r - 26) / d
      if (want <= 0) continue
      const f = want * pull * Math.min(1, 0.3 + Math.log2(1 + l.links) / 8)
      p.x += dx * f
      p.y += dy * f
      q.x -= dx * f
      q.y -= dy * f
    }
    apart(GAP)
    for (const s of spots) inside(s)
  }
  for (let round = 0; round < 400 && apart(1); round++) for (const s of spots) inside(s)

  spread(spots, 'x', PORTRAIT_W, room)
  spread(spots, 'y', PORTRAIT_H, room)

  const stars = spots.map((s, i): Star => {
    const a = areas[i] as Area
    const n = drawn[i] as number
    const current = Math.round((a.current / a.count) * n)
    const stale = Math.min(n - current, Math.round((a.stale / a.count) * n))
    return {
      x: s.x,
      y: s.y,
      r: s.r,
      core: s.core,
      state: stateOf(a),
      pages: Array.from({ length: n }, (_, k) => {
        const from = s.core + 4
        const d = from + (s.r - 2 - from) * Math.sqrt((k + 0.7) / n)
        const t = s.turn + k * TURN
        return {
          x: s.x + Math.cos(t) * d,
          y: s.y + Math.sin(t) * d,
          // What is up to date nearest the core; what was left behind, at the rim.
          state: k < current ? 'current' : k < current + stale ? 'stale' : 'old',
        }
      }),
    }
  })
  return { stars, lines: linesOf(slug, stars, between), dot: 1.7 * Math.max(1, Math.sqrt(scale)) }
}

// Centres the stars along one side of the frame and draws them apart until they take `room` of it, never closer.
function spread(spots: { x: number; y: number; r: number }[], side: 'x' | 'y', size: number, room: number) {
  const low = spots.reduce((a, b) => (b[side] - b.r < a[side] - a.r ? b : a), spots[0] as (typeof spots)[0])
  const high = spots.reduce((a, b) => (b[side] + b.r > a[side] + a.r ? b : a), spots[0] as (typeof spots)[0])
  if (!low || !high) return
  const from = low[side]
  const across = high[side] - from
  const wide = size * room - 16 - low.r - high.r
  const by = across > 0 ? Math.min(1 + 0.7 * room ** 4, Math.max(1, wide / across)) : 1
  const start = (size - (across * by + low.r + high.r)) / 2 + low.r
  for (const s of spots) s[side] = start + (s[side] - from) * by
  // A wide star between two narrow ones may now reach over the edge.
  for (const s of spots) s[side] = Math.min(size - s.r - 4, Math.max(s.r + 4, s[side]))
}

// The links, from core to core, each a little bent.
function linesOf(slug: string, stars: readonly Star[], between: readonly Between[]): Line[] {
  const most = Math.max(1, ...between.map((l) => l.links))
  return between.map((l) => {
    const [p, q] = [stars[l.a], stars[l.b]] as [Star, Star]
    const bend = (randomOf(seedOf(`${slug}:${l.a}:${l.b}`))() - 0.5) * 0.36
    const mx = (p.x + q.x) / 2 - (q.y - p.y) * bend
    const my = (p.y + q.y) / 2 + (q.x - p.x) * bend
    return {
      path: `M${f(p.x)} ${f(p.y)}Q${f(mx)} ${f(my)} ${f(q.x)} ${f(q.y)}`,
      weight: Math.log2(1 + l.links) / Math.log2(1 + most),
    }
  })
}
const f = (n: number) => n.toFixed(1)

// The names of the largest areas, each where no other name is, for a portrait drawn `width` px wide: the words keep
// their size whatever that of the portrait. `first`, the one pointed at, always has its name.
const NAMES = 5
const NAME_H = 24
export function namesOf(
  stars: readonly Star[],
  areas: readonly Pick<Area, 'area' | 'title'>[],
  width: number,
  first: number | null = null,
): Name[] {
  const px = PORTRAIT_W / Math.max(1, width)
  const h = NAME_H * px
  // As wide as the sheet lets a name be (home.css).
  const widest = width >= 900 ? 280 : 190
  const out: (Name & { w: number; mid: number })[] = []
  const order = stars.map((_, i) => i)
  if (first !== null) order.unshift(...order.splice(first, 1))
  const wanted = Math.min(NAMES, Math.max(2, Math.round(width / 130)))
  for (const i of order) {
    if (out.length >= wanted) break
    const s = stars[i] as Star
    const a = areas[i] as Area
    const w = (Math.min(widest, (a.title ?? a.area).length * 7.6 + 18) + 6) * px
    const x = Math.min(PORTRAIT_W - w / 2, Math.max(w / 2, s.x))
    const over = s.y + s.core + 5 + h > PORTRAIT_H
    const y = over ? s.y - s.core - 5 : s.y + s.core + 5
    const mid = over ? y - h / 2 : y + h / 2
    if (out.every((o) => Math.abs(o.x - x) >= (o.w + w) / 2 || Math.abs(o.mid - mid) >= h * 1.1))
      out.push({ star: i, x, y, over, w, mid })
  }
  return out.map(({ w: _w, mid: _m, ...n }) => n)
}

// The star under a point, or the nearest within reach of it.
export function nearest(stars: readonly Star[], x: number, y: number): number | null {
  let best: number | null = null
  let least = 14
  stars.forEach((s, i) => {
    const d = Math.hypot(s.x - x, s.y - y) - s.r
    if (d < least) {
      least = d
      best = i
    }
  })
  return best
}

// Dots of one size as a single path, so hundreds of them are one thing to draw.
export const dots = (at: readonly { x: number; y: number }[], r: number): string =>
  at.map((p) => `M${f(p.x - r)} ${f(p.y)}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join('')

// A brain with nothing in it yet: a core and the paths its first pages will take.
export function newborn(slug: string): { orbits: number[]; seeds: { x: number; y: number }[] } {
  const random = randomOf(seedOf(slug))
  const orbits = [42, 78, 118].map((r) => r + random() * 16)
  return {
    orbits,
    seeds: orbits.map((r) => {
      const t = random() * 2 * Math.PI
      return { x: PORTRAIT_W / 2 + Math.cos(t) * r, y: PORTRAIT_H / 2 + Math.sin(t) * r }
    }),
  }
}
