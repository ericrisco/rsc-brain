// Paints the portraits of the first screen on their canvases (spec home-brains; lib/portrait.ts says where everything
// is, lib/pace.ts how often). One clock for all of them: only those in view are painted, and never more in a frame than
// a frame has time for.
// A portrait turns slowly to one side and back; points of light travel its threads, the more the brain is used the more
// of them; the pointer stops the turn and moves the eye a little. New data moves what is there to its new place. With
// reduced motion each change is painted once, at its end.
import { due, next, type Pace, START } from '../lib/pace.ts'
import {
  type Fit,
  fitOf,
  lightsOf,
  NAME_H,
  type Name,
  newborn,
  PAGE_R,
  PITCH,
  POSES,
  type Portrait,
  type Pose,
  placeOf,
  project,
  randomOf,
  type Spot,
  type Star,
  type State,
  SWING,
  seedOf,
} from '../lib/portrait.ts'
import { css, Lights, type Look, mix, WHITE } from './lights.ts'

type Ctx = CanvasRenderingContext2D
type At = { x: number; y: number }
// A thread as it is drawn: from p to q, bowed through m.
type Arc = { p: Spot; q: Spot; m: At; a: number; b: number; weight: number }

const OPEN_MS = 800
const MOVE_MS = 900
// Once to each side and back.
const SWING_MS = 46_000
const TRAVEL_MS = 2600
// What a frame may spend painting: the rest of it is the page's.
const BUDGET_MS = 9
const STATES: State[] = ['old', 'stale', 'current']

const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const easeOut = (t: number) => 1 - (1 - t) ** 3
const easeBoth = (t: number) => t * t * (3 - 2 * t)

// The sheets of a look are shared by every portrait on the page.
let lights: Lights | null = null
function lightsFor(look: Look): Lights {
  if (lights?.look !== look) {
    const style = getComputedStyle(document.documentElement)
    lights = new Lights(look, (name) => style.getPropertyValue(name))
  }
  return lights
}

const reduce = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
const painters = new Set<Sky>()
let asked = 0
let pace: Pace = START
function tick(now: number) {
  asked = 0
  calmed()
  const was = pace.level
  pace = next(pace, now)
  // With fewer pixels, or with all of them again.
  if ((was === 2) !== (pace.level === 2)) for (const p of painters) p.measure()
  // The one painted longest ago goes first: where a frame has no time for all, the next one goes on.
  const list = [...painters].filter((p) => p.wants() && p.due(now)).sort((a, b) => a.last - b.last)
  const from = performance.now()
  for (const p of list) {
    p.paint(now)
    if (performance.now() - from > BUDGET_MS) break
  }
  if ([...painters].some((p) => p.wants())) ask()
}
function ask() {
  if (!asked) asked = requestAnimationFrame(tick)
}
// Whether movement was unwanted when last looked at: a browser asked at every frame may not tell of the change.
let calm = reduce?.matches === true
function calmed() {
  if ((reduce?.matches === true) === calm) return
  calm = !calm
  for (const p of painters) p.again()
}
reduce?.addEventListener('change', calmed)

export type Shown = { slug: string; portrait: Portrait | null; uses: number; bright: number }

export class Sky {
  private readonly canvas: HTMLCanvasElement
  private readonly onSize: () => void
  private readonly ctx: Ctx | null
  private readonly watch: IntersectionObserver
  private readonly size: ResizeObserver
  private look: Look = 'dark'
  private shown: Shown | null = null
  private stars: Star[] = []
  private from = new Map<string, Star>()
  private since = Number.NEGATIVE_INFINITY
  private opened = Number.NEGATIVE_INFINITY
  private fit: Fit = { scale: 1, sx: 1, sy: 1, eye: 1, reach: 1 }
  private lastFit: Fit | null = null
  private width = 0
  private height = 0
  private px = 1
  private inView = true
  private dirty = true
  // When it was last painted.
  last = 0
  // The turn, as time gone by; it slows to a stop while the pointer is on it.
  private phase = 0
  private pace = 1
  private held = false
  private eye = { x: 0, y: 0, zoom: 0 }
  private aim = { x: 0, y: 0 }
  private mark: number | null = null
  private names: { el: HTMLElement; name: Name; w: number }[] = []
  // Where each star is on the canvas, as last painted.
  spots: Spot[] = []

  constructor(canvas: HTMLCanvasElement, onSize: () => void) {
    this.canvas = canvas
    this.onSize = onSize
    this.ctx = canvas.getContext('2d', { alpha: false })
    this.watch = new IntersectionObserver((seen) => {
      this.inView = seen.at(-1)?.isIntersecting ?? true
      this.tell()
      ask()
    })
    this.watch.observe(canvas)
    canvas.addEventListener('contextrestored', this.restored)
    this.size = new ResizeObserver(() => this.measure())
    this.size.observe(canvas)
    painters.add(this)
    this.measure()
  }

  stop(): void {
    painters.delete(this)
    // With none on the page nobody would hear that the sheets were lost: the next portraits make their own.
    if (!painters.size) lights = null
    this.canvas.removeEventListener('contextrestored', this.restored)
    this.watch.disconnect()
    this.size.disconnect()
  }

  // The browser lost what was painted (its graphics process ended) and gives an empty canvas back. The sheets went with
  // it, so they are painted again too.
  private readonly restored = (): void => {
    lights = null
    this.again()
  }

  // What it shows. The first time it opens; after that, what is there moves to its new place.
  show(next: Shown): void {
    const now = performance.now()
    const first = this.shown === null
    const moved = this.shown?.portrait !== next.portrait
    if (first) {
      this.phase = (seedOf(next.slug) % 1000) / 1000
      this.opened = now
    } else if (moved) {
      this.from = new Map(this.starsAt(now).map((s) => [s.key, s]))
      this.lastFit = this.fitAt(now)
      this.since = now
    }
    this.shown = next
    if (first || moved) {
      this.stars = next.portrait?.stars ?? []
      this.refit()
    }
    this.again()
  }

  dress(look: Look): void {
    this.look = look
    this.again()
  }
  hold(on: boolean): void {
    this.held = on
    if (!on) this.aim = { x: 0, y: 0 }
    this.again()
  }
  // Where the pointer is, from -1 to 1 each way.
  lookAt(x: number, y: number): void {
    this.aim = { x, y }
    this.again()
  }
  point(star: number | null): void {
    this.mark = star
    this.again()
  }
  setNames(names: { el: HTMLElement; name: Name }[]): void {
    this.names = names.map((n) => ({ ...n, w: n.el.offsetWidth }))
    this.placeNames()
    this.again()
  }

  // Its stars as seen from each end of its turn and the middle: what a name must keep clear of.
  poses(): Spot[][] {
    return POSES.map((p) => project(this.stars, p, this.fit, this.width, this.height))
  }
  get frame(): { width: number; height: number } {
    return { width: this.width, height: this.height }
  }

  again(): void {
    this.dirty = true
    this.tell()
    ask()
  }
  wants(): boolean {
    return this.inView && this.width > 0 && this.shown !== null && (this.dirty || !this.still)
  }

  // While it opens, moves to its new place or is pointed at it takes every frame; when it only turns, half of them.
  due(now: number): boolean {
    const lively =
      this.dirty ||
      this.held ||
      this.eye.zoom > 0.01 ||
      now - this.opened < OPEN_MS ||
      now - this.since < MOVE_MS
    return due(this.last, now, pace.level, lively)
  }

  private get still(): boolean {
    return reduce?.matches === true
  }
  // Whether it moves by itself, said on the element: what a test, or whoever looks for what keeps a page busy, reads.
  private tell(): void {
    this.canvas.toggleAttribute('data-moving', this.inView && !this.still && this.shown !== null)
  }

  measure(): void {
    const w = this.canvas.clientWidth
    const h = this.canvas.clientHeight
    const px = pace.level === 2 ? 1 : Math.min(2, window.devicePixelRatio || 1)
    if (w === this.width && h === this.height && px === this.px) return
    this.width = w
    this.height = h
    this.px = px
    this.canvas.width = Math.round(w * px)
    this.canvas.height = Math.round(h * px)
    this.lastFit = null
    this.refit()
    // A canvas that changes size is blank until it is painted: now, not in the next frame.
    this.dirty = true
    if (this.wants()) this.paint(performance.now())
    this.onSize()
    this.again()
  }
  private refit(): void {
    if (this.width && this.stars.length) this.fit = fitOf(this.stars, this.width, this.height)
  }

  private moved(now: number): number {
    return this.still ? 1 : easeBoth(clamp01((now - this.since) / MOVE_MS))
  }
  private fitAt(now: number): Fit {
    const t = this.moved(now)
    const a = this.lastFit
    if (t >= 1 || !a) return this.fit
    const at = (k: keyof Fit) => a[k] + (this.fit[k] - a[k]) * t
    return { scale: at('scale'), sx: at('sx'), sy: at('sy'), eye: at('eye'), reach: at('reach') }
  }
  // The stars between where they were and where they go; a new one grows in its place.
  private starsAt(now: number): Star[] {
    const t = this.moved(now)
    if (t >= 1) return this.stars
    return this.stars.map((s) => {
      const a = this.from.get(s.key)
      if (!a)
        return {
          ...s,
          core: s.core * t,
          r: s.r * t,
          pages: s.pages.map((p) => ({ ...p, x: p.x * t, y: p.y * t, z: p.z * t })),
        }
      const mid = (k: 'x' | 'y' | 'z' | 'r' | 'core') => a[k] + (s[k] - a[k]) * t
      return { ...s, x: mid('x'), y: mid('y'), z: mid('z'), r: mid('r'), core: mid('core') }
    })
  }

  paint(now: number): void {
    const { ctx, shown, width, height, still } = this
    if (!ctx || !shown || !width) return
    this.dirty = false
    const dt = Math.min(64, Math.max(0, now - this.last))
    this.last = now
    const ease = (a: number, b: number, ms: number) => (still ? b : a + (b - a) * (1 - Math.exp(-dt / ms)))
    this.pace = ease(this.pace, this.held ? 0 : 1, 260)
    this.eye = {
      x: ease(this.eye.x, still ? 0 : this.aim.x, 220),
      y: ease(this.eye.y, still ? 0 : this.aim.y, 220),
      zoom: ease(this.eye.zoom, this.held && !still ? 1 : 0, 240),
    }
    if (!still) this.phase += (dt / SWING_MS) * this.pace
    const round = this.phase * 2 * Math.PI
    const pose: Pose = {
      yaw: (still ? 0 : Math.sin(round) * SWING) + this.eye.x * 0.14,
      pitch: PITCH + (still ? 0 : Math.sin(round * 1.7) * 0.05) - this.eye.y * 0.1,
    }
    const grown = still ? 1 : easeOut(clamp01((now - this.opened) / OPEN_MS))
    const l = lightsFor(this.look)

    ctx.setTransform(this.px, 0, 0, this.px, 0, 0)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'
    ctx.drawImage(l.space(width, height), 0, 0, width, height)
    const zoom = (0.55 + 0.45 * grown) * (1 + 0.05 * this.eye.zoom)
    const ox = (width / 2) * (1 - zoom)
    const oy = (height / 2) * (1 - zoom)
    ctx.translate(ox, oy)
    ctx.scale(zoom, zoom)
    if (shown.portrait) this.paintStars(ctx, l, shown, pose, now, grown)
    else this.paintNewborn(ctx, l, shown.slug, now, grown)
    this.spots = this.spots.map((s) => ({
      ...s,
      x: s.x * zoom + ox,
      y: s.y * zoom + oy,
      r: s.r * zoom,
      core: s.core * zoom,
    }))
    this.placeNames()
    this.canvas.toggleAttribute('data-painted', true)
  }

  private placeNames(): void {
    for (const { el, name, w } of this.names) {
      const s = this.spots[name.star]
      if (!s) continue
      const p = placeOf(s, name.over, w, this.width)
      el.style.transform = `translate(${(p.x - w / 2).toFixed(1)}px, ${(p.y - NAME_H / 2).toFixed(1)}px)`
    }
  }

  private paintStars(ctx: Ctx, l: Lights, shown: Shown, pose: Pose, now: number, grown: number): void {
    const { width, height } = this
    const stars = this.starsAt(now)
    const spots = project(stars, pose, this.fitAt(now), width, height)
    this.spots = spots
    const dark = l.look === 'dark'
    const contrast = l.look === 'contrast'
    // Asleep, only its shape is left; the more it is used, the brighter it burns.
    const light = ([0.4, 0.74, 0.9, 1][shown.bright] ?? 1) * grown
    const add = dark ? 'lighter' : 'source-over'

    // The threads, bowed a little away from the middle.
    const arcs = (shown.portrait?.threads ?? []).map((t): Arc => {
      const p = spots[t.a] as Spot
      const q = spots[t.b] as Spot
      const x = (p.x + q.x) / 2
      const y = (p.y + q.y) / 2
      const off = Math.hypot(x - width / 2, y - height / 2) || 1
      const bow = (0.16 * Math.hypot(q.x - p.x, q.y - p.y)) / off
      return { ...t, p, q, m: { x: x + (x - width / 2) * bow, y: y + (y - height / 2) * bow } }
    })
    ctx.globalCompositeOperation = add
    for (const { p, q, m, a, b, weight } of arcs) {
      const depth = (p.near + q.near) / 2
      const colour = mix(l.colours[(stars[a] as Star).state], l.colours[(stars[b] as Star).state], 0.5)
      ctx.strokeStyle = css(dark ? mix(colour, WHITE, 0.2) : colour)
      ctx.globalAlpha = Math.min(
        1,
        (0.24 + 0.46 * weight) * (0.35 + 0.65 * depth) * light * (contrast ? 1.5 : 1),
      )
      ctx.lineWidth = (0.6 + 0.9 * weight) * (0.7 + 0.6 * depth)
      ctx.beginPath()
      ctx.moveTo(p.x, p.y)
      ctx.quadraticCurveTo(m.x, m.y, q.x, q.y)
      ctx.stroke()
    }

    // The lights on their way, and what they wake where they arrive.
    const wake = new Float32Array(stars.length)
    const sparks = this.still ? [] : this.sparks(now, shown, stars, spots, pose, arcs, wake)

    const travel = () => {
      ctx.globalCompositeOperation = add
      for (const s of sparks) {
        ctx.globalAlpha = s.alpha
        l.glow(ctx, 'current', s.x, s.y, s.r * 4)
        if (dark) l.glow(ctx, 'white', s.x, s.y, s.r * 2)
        else l.body(ctx, 'current', 1, s.x, s.y, s.r, this.px)
      }
      ctx.globalCompositeOperation = 'source-over'
    }
    // In the light they pass behind the glass; in the dark they shine through it.
    if (!dark) travel()

    const order = spots.map((_, i) => i).sort((a, b) => (spots[a] as Spot).near - (spots[b] as Spot).near)
    const cy = Math.cos(pose.yaw)
    const sy = Math.sin(pose.yaw)
    const cp = Math.cos(pose.pitch)
    const sp = Math.sin(pose.pitch)
    for (const i of order) {
      const s = stars[i] as Star
      const at = spots[i] as Spot
      const strong = (0.3 + 0.7 * at.near) * light
      const quiet = s.state === 'old' ? 0.4 : 1
      ctx.globalCompositeOperation = add
      if (dark) {
        // The light its pages give together.
        ctx.globalAlpha = 0.3 * strong * quiet
        l.glow(ctx, s.state, at.x, at.y, at.r * 1.7)
      }
      // Each page as it is seen from here, on a thread of its own.
      const pages = s.pages.map((p) => {
        const back = p.z * cy - p.x * sy
        return {
          x: at.x + (p.x * cy + p.z * sy) * at.scale,
          y: at.y + (p.y * cp - back * sp) * at.scale,
          front: 0.5 - (back * cp + p.y * sp) / (2 * s.r),
          state: p.state,
        }
      })
      ctx.lineWidth = 0.5 + 0.3 * at.near
      ctx.globalAlpha = (dark ? 0.3 : contrast ? 0.6 : 0.36) * strong
      for (const state of STATES) {
        const of = pages.filter((p) => p.state === state)
        if (!of.length) continue
        ctx.beginPath()
        for (const p of of) {
          ctx.moveTo(at.x, at.y)
          ctx.lineTo(p.x, p.y)
        }
        ctx.strokeStyle = css(l.colours[state])
        ctx.stroke()
      }
      const page = (p: (typeof pages)[0]) => {
        const depth = clamp01(at.near * 0.7 + p.front * 0.4)
        const r = Math.max(0.75, PAGE_R * at.scale) * (0.72 + 0.56 * p.front)
        if (dark) {
          ctx.globalCompositeOperation = 'lighter'
          ctx.globalAlpha = (0.2 + 0.6 * depth) * light * (p.state === 'old' ? 0.5 : 1)
          l.glow(ctx, p.state, p.x, p.y, r * 3.4)
          ctx.globalCompositeOperation = 'source-over'
        }
        ctx.globalAlpha = dark ? 0.3 + 0.7 * light : 0.45 + 0.55 * light
        l.body(ctx, p.state, depth, p.x, p.y, r, this.px)
      }
      ctx.globalCompositeOperation = 'source-over'
      for (const p of pages) if (p.front < 0.5) page(p)
      const woken = wake[i] as number
      if (dark) {
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = clamp01((0.85 * strong + 0.5 * woken) * quiet)
        l.glow(ctx, s.state, at.x, at.y, at.core * (3.8 + 0.9 * woken))
        ctx.globalCompositeOperation = 'source-over'
      } else if (!contrast) {
        ctx.globalAlpha = clamp01(0.7 * strong * quiet + 0.3 * woken)
        l.glow(ctx, s.state, at.x, at.y + at.core * 0.5, at.core * 1.9)
      }
      ctx.globalAlpha = dark ? 0.25 + 0.75 * light : 0.4 + 0.6 * light
      l.body(ctx, s.state, at.near, at.x, at.y, at.core, this.px)
      if (dark) {
        // Its light spills over its own edge: a lamp, not a painted ball.
        ctx.globalCompositeOperation = 'lighter'
        ctx.globalAlpha = clamp01((0.55 + 0.45 * woken) * strong * quiet)
        l.glow(ctx, s.state, at.x, at.y, at.core * 1.7)
        ctx.globalAlpha = clamp01((0.6 + 0.4 * woken) * strong * quiet)
        l.glow(ctx, 'white', at.x, at.y, at.core * 0.8)
        ctx.globalCompositeOperation = 'source-over'
      }
      for (const p of pages) if (p.front >= 0.5) page(p)
    }

    if (dark) travel()
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    const on = this.mark === null ? undefined : spots[this.mark]
    if (on) {
      ctx.strokeStyle = css(l.text)
      ctx.lineWidth = 1.5
      ctx.beginPath()
      ctx.arc(on.x, on.y, on.r + 4, 0, 2 * Math.PI)
      ctx.stroke()
    }
  }

  // The lights that travel, each with a short tail: along the threads or, in a brain whose areas have no links, from a
  // page to the heart of its area.
  private sparks(
    now: number,
    shown: Shown,
    stars: Star[],
    spots: Spot[],
    pose: Pose,
    arcs: Arc[],
    wake: Float32Array,
  ): (At & { r: number; alpha: number })[] {
    const out: (At & { r: number; alpha: number })[] = []
    const many = lightsOf(shown.uses)
    for (let i = 0; i < many; i++) {
      const time = (now - this.opened - OPEN_MS) / TRAVEL_MS + i / many
      // The first ones set out one after another.
      if (time < i / many) continue
      const trip = Math.floor(time)
      const along = time - trip
      const random = randomOf(seedOf(`${shown.slug}:${i}:${trip}`))
      const way = this.wayOf(random, stars, spots, pose, arcs)
      if (!way) continue
      wake[way.goal] = Math.max(wake[way.goal] as number, along > 0.84 ? (along - 0.84) / 0.16 : 0)
      const r = (1.5 + 1.5 * way.near) * Math.min(1.5, Math.max(0.8, this.height / 300))
      const seen = Math.min(1, along / 0.1, (1 - along) / 0.08) * (0.45 + 0.55 * way.near)
      for (let k = 0; k < 5; k++) {
        const t = easeBoth(along) - k * 0.016
        if (t < 0) break
        out.push({ ...way.path(t), r: r * (1 - k * 0.15), alpha: clamp01(seen * (1 - k * 0.21)) })
      }
    }
    return out
  }
  private wayOf(
    random: () => number,
    stars: Star[],
    spots: Spot[],
    pose: Pose,
    arcs: Arc[],
  ): { path: (t: number) => At; near: number; goal: number } | null {
    const arc = arcs[Math.floor(random() * arcs.length)]
    if (arc) {
      const { p, q, m } = arc
      const back = random() < 0.5
      return {
        path: (along) => {
          const t = back ? 1 - along : along
          const u = 1 - t
          return {
            x: u * u * p.x + 2 * u * t * m.x + t * t * q.x,
            y: u * u * p.y + 2 * u * t * m.y + t * t * q.y,
          }
        },
        near: (p.near + q.near) / 2,
        goal: back ? arc.a : arc.b,
      }
    }
    const goal = Math.floor(random() * stars.length)
    const s = stars[goal]
    const at = spots[goal]
    const page = s?.pages[Math.floor(random() * s.pages.length)]
    if (!at || !page) return null
    const back = page.z * Math.cos(pose.yaw) - page.x * Math.sin(pose.yaw)
    const x = (page.x * Math.cos(pose.yaw) + page.z * Math.sin(pose.yaw)) * at.scale
    const y = (page.y * Math.cos(pose.pitch) - back * Math.sin(pose.pitch)) * at.scale
    return { path: (t) => ({ x: at.x + x * (1 - t), y: at.y + y * (1 - t) }), near: at.near, goal }
  }

  // Nothing in it yet: a small heart that beats, and its first pages on their way around it.
  private paintNewborn(ctx: Ctx, l: Lights, slug: string, now: number, grown: number): void {
    const { width, height, still } = this
    this.spots = []
    const dark = l.look === 'dark'
    const contrast = l.look === 'contrast'
    const unit = Math.min(width * 0.36, height * 0.5)
    const beat = still ? 0.5 : 0.5 + 0.5 * Math.sin(now / 1100)
    const x0 = width / 2
    const y0 = height / 2
    const orbits = newborn(slug)
    const seeds = orbits.map((o, i) => {
      const t = o.at + (still ? 0 : (now / 1000) * (0.34 - i * 0.08))
      const x = Math.cos(t) * o.r * unit * 1.25
      const y = Math.sin(t) * o.r * unit * o.tilt
      return {
        x: x0 + x * Math.cos(o.lean) - y * Math.sin(o.lean),
        y: y0 + x * Math.sin(o.lean) + y * Math.cos(o.lean),
        front: 0.5 + 0.5 * Math.sin(t),
      }
    })
    ctx.lineCap = 'round'
    ctx.setLineDash([1, 7])
    ctx.strokeStyle = css(l.colours.current)
    ctx.lineWidth = 1.6
    ctx.globalAlpha = (contrast ? 1 : 0.5) * grown
    for (const o of orbits) {
      ctx.beginPath()
      ctx.ellipse(x0, y0, o.r * unit * 1.25, o.r * unit * o.tilt, o.lean, 0, 2 * Math.PI)
      ctx.stroke()
    }
    ctx.setLineDash([])
    const light = (x: number, y: number, r: number, alpha: number) => {
      if (contrast) return
      ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
      ctx.globalAlpha = alpha * grown
      l.glow(ctx, 'current', x, y, r)
      ctx.globalCompositeOperation = 'source-over'
    }
    const seed = (p: (typeof seeds)[0]) => {
      if (dark) light(p.x, p.y, unit * 0.13, 0.3 + 0.6 * p.front)
      ctx.globalAlpha = grown
      l.body(ctx, 'current', 0.3 + 0.7 * p.front, p.x, p.y, unit * (0.024 + 0.014 * p.front), this.px)
    }
    for (const p of seeds) if (p.front < 0.5) seed(p)
    if (dark) light(x0, y0, unit * (0.62 + 0.08 * beat), 0.55 + 0.35 * beat)
    else light(x0, y0 + unit * 0.05, unit * 0.24, 0.6)
    ctx.globalAlpha = grown
    l.body(ctx, 'current', 1, x0, y0, unit * (0.12 + 0.008 * beat), this.px)
    for (const p of seeds) if (p.front >= 0.5) seed(p)
    ctx.globalAlpha = 1
  }
}
