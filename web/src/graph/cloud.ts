// The graph as a cloud in three dimensions (spec rsc-brain-graph-3d): what turns, where the camera goes, and the
// painting. It runs in the graph's worker over an OffscreenCanvas; without one, on the page. The page says what the
// person does (State, and the camera's orders); each picture painted says where every node is, so the page finds what is
// under the pointer in the very picture the person sees.
//
// At rest it turns slowly. Touched, it stops, and turns again a few seconds after. A node picked is flown to the middle
// and to the front; it, its neighbours and their links light up, the rest dims, and small lights travel its links. With
// reduced motion nothing of that moves: every change is drawn once, at its end.
import {
  type Area,
  between,
  type Camera,
  clampPitch,
  ease,
  easeOut,
  frontYaw,
  PALEST,
  PITCH0,
  project,
  reachOf,
  roomFor,
  round,
  YAW0,
} from './camera.ts'
import type { Drawn, Scene, State } from './render.ts'
import {
  backdrop,
  type Ctx,
  css,
  isDark,
  type MakeSheet,
  mix,
  type Rgb,
  rgbOf,
  type Sheet,
  Spheres,
} from './spheres.ts'

// How long nothing is touched before it turns by itself again.
export const REST_MS = 4000
// The cloud opens in this long, and the camera flies to a node, or back, in this long.
export const OPEN_MS = 800
const FLY_MS = 720
// How fast it turns, in radians a second: once round in about 80 seconds.
const SPEED = 0.078
// A pixel of drag, in radians.
const DRAG = 0.0055
// How strong what is behind stays: behind a node picked, and behind the one under the pointer.
const BEHIND = { picked: 0.2, hover: 0.5 }
// The slabs of depth the picture is painted in, far to near.
const SLABS = 6
const DUST = 150
const PULSES = 24
const PULSE_MS = 2600
// At rest, how many lights travel the links at most, one for this many links, and how long one takes.
const WANDER = { most: 9, each: 9, ms: 5200 }
// Up to this many links each is painted with a gradient of its own; more go in batches, half in each end's colour.
const THREADS = 700
// Names are bigger in a big window, smaller on a phone.
const nameSize = (st: State) => {
  const small = Math.min(st.width, st.height)
  return small > 1000 ? 17 : small < 560 ? 12.5 : 14
}
// How wide a line of a name is, at most, for each pixel of its letters.
const NAME_WIDE = 18
// After the last move of a drag, how long the picture still counts as moving.
const DRAGGED_MS = 120

export type Order =
  | { op: 'turn'; dx: number; dy: number }
  // Let go while turning, with the speed it had (px a second).
  | { op: 'throw'; vx: number; vy: number }
  | { op: 'zoom'; k: number; x: number; y: number }
  | { op: 'pan'; dx: number; dy: number }
  // Bring item i into sight when it is not.
  | { op: 'see'; i: number }

export type CloudDrawn = Drawn & {
  // Per item: where it is drawn, its radius (0: not drawn), and how near it is (0 far … 1 near).
  at: Float32Array
  settled: boolean
  moving: boolean
  yaw: number
  spinning: boolean
  pulses: number
  // For a test: the names written, and the pictures painted in the last second.
  names?: { i: number; x: number; y: number; w: number; h: number }[]
  fps?: number
}

type Name = { sheet: Sheet; w: number; h: number }

const same = (a: ArrayLike<number> | null | undefined, b: ArrayLike<number> | null | undefined) => {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}
const clamp01 = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

export class Cloud {
  private readonly make: MakeSheet
  private readonly spheres: Spheres
  private scene: Scene | null = null
  private st: State | null = null
  // Where the layout puts them; where they are going (the layout, or the shells of focus); where each comes from.
  private layout: Float32Array | null = null
  private to: Float32Array | null = null
  private from = new Float32Array(0)
  private fresh = new Uint8Array(0)
  private xyz = new Float32Array(0)
  private openedAt = 0
  private opened = false
  private everOpened = false
  // What was drawn before a new scene, by its own indices.
  private last: Float32Array | null = null
  private cam: Camera = { yaw: YAW0, pitch: PITCH0, scale: 1, ox: 0, oy: 0, tx: 0, ty: 0, tz: 0 }
  private placed = false
  private eye = 1000
  // The radius of the cloud, and the scale at which it all fits.
  private reach = 1
  private fitScale = 1
  private bulk = 1
  private flight: { from: Camera; to: Camera; eye0: number; eye1: number; at: number; ms: number } | null =
    null
  // The camera is on the node picked; where it was before.
  private follow = false
  private before: { cam: Camera; auto: boolean } | null = null
  private motion = { reduced: false, seen: true, spin: true }
  private held = false
  private touched = Number.NEGATIVE_INFINITY
  private speed = 0
  private toss = { x: 0, y: 0 }
  private turnedAt = Number.NEGATIVE_INFINITY
  // The last picture said it was moving only because of a drag just made: one more says it is still.
  private dragged = false
  private clock = 0
  private started = false
  private arrived = 0
  // Per item, eased: how lit it is, and how much of its name shows. `hush`: how far the rest has stepped back.
  private lit = new Float32Array(0)
  private shown = new Float32Array(0)
  // Per item: the place where its name was last written (placeOf).
  private side = new Uint8Array(0)
  private hush = 0
  private behind: number = BEHIND.picked
  private fading = false
  // The links drawn at rest, when there are too many to say anything.
  private spine: Uint8Array | null = null
  private names = new Map<number, Name>()
  private namesKey = ''
  private space: Sheet | null = null
  private spaceKey = ''
  private readonly dust = new Float32Array(4 * DUST)
  private readonly times: number[] = []

  // Called when the browser has thrown away what was painted on the sheets kept: another picture is needed.
  onLost: () => void = () => {}

  constructor(make: MakeSheet) {
    this.make = (w, h) => {
      const sheet = make(w, h)
      sheet.addEventListener?.('contextrestored', () => this.forget())
      return sheet
    }
    this.spheres = new Spheres(this.make)
    // The same dust every time.
    for (let i = 0; i < DUST; i++) {
      const y = 1 - (2 * (i + 0.5)) / DUST
      const flat = Math.sqrt(1 - y * y)
      const a = i * 2.39996
      const far = 1.25 + ((i * 0.618034) % 1) * 1.5
      this.dust.set(
        [flat * Math.cos(a) * far, y * far * 0.8, flat * Math.sin(a) * far, (i * 0.381966) % 1],
        4 * i,
      )
    }
  }

  // The sheets are painted again in the next picture.
  forget(): void {
    this.spheres.forget()
    this.names.clear()
    this.spaceKey = ''
    this.onLost()
  }

  // ── What the page says ──────────────────────────────────────────────────

  setScene(s: Scene): void {
    this.last = this.scene && this.opened ? this.xyz.slice() : null
    this.scene = s
    this.layout = null
    this.to = null
    this.opened = false
    this.everOpened = false
    this.lit = new Float32Array(s.n).fill(1)
    this.shown = new Float32Array(s.n)
    this.side = new Uint8Array(s.n)
    this.names.clear()
    this.follow = false
    this.before = null
    this.spine = spineOf(s)
  }

  // The layout is worked out.
  setPositions(xyz: Float32Array, now: number): void {
    this.layout = xyz
    this.aim(now)
  }

  setMotion(m: { reduced: boolean; seen: boolean; spin: boolean }): void {
    this.motion = m
    if (m.reduced) {
      this.speed = 0
      this.toss = { x: 0, y: 0 }
      if (this.flight) {
        this.cam = this.flight.to
        this.eye = this.flight.eye1
        this.flight = null
      }
    }
  }

  // The person is at it: the turn stops. `held`: and stays so until told otherwise.
  touch(held: boolean, now: number): void {
    this.held = held
    this.touched = now
  }

  setState(next: State, now: number): void {
    const was = this.st
    this.st = next
    const sc = this.scene
    if (!sc) return
    if (!same(was?.shells, next.shells) || (next.shells && !this.to)) this.aim(now)
    if (!this.to) return
    if (!this.placed) {
      this.measure()
      this.place(now)
      return
    }
    const picked = (s: State | null) =>
      s && s.selected >= 0 && s.selected < sc.n && s.nodes[s.selected] ? s.selected : -1
    const on = picked(next)
    const old = this.follow || this.before ? picked(was) : -1
    if (!was) return
    const nodes = !same(was.nodes, next.nodes)
    if (nodes) this.measure()
    if (on !== old && on >= 0) {
      if (!this.before) this.before = { cam: this.flight?.to ?? this.cam, auto: was.autoFit }
      this.follow = true
      this.touched = now
      this.fly(this.close(on), now)
    } else if (on < 0 && old >= 0) {
      const back = this.before
      const follow = this.follow
      this.before = null
      this.follow = false
      this.touched = now
      if (follow && back)
        this.fly(
          back.auto || next.autoFit || nodes
            ? this.whole()
            : { ...back.cam, yaw: this.cam.yaw, pitch: this.cam.pitch },
          now,
        )
    } else if (was.fitSeq !== next.fitSeq) {
      this.follow = false
      this.fly(this.whole(this.tilt()), now)
    } else if (nodes || !this.sameRoom(was, next)) {
      if (this.follow && on >= 0) this.fly({ ...this.close(on), yaw: (this.flight?.to ?? this.cam).yaw }, now)
      else if (next.autoFit) this.fly(this.whole(), now)
    }
  }

  camera(o: Order, now: number): void {
    if (!this.placed) return
    this.touched = now
    if (o.op === 'see') {
      this.see(o.i, now)
      return
    }
    if (o.op === 'throw') {
      if (!this.motion.reduced) this.toss = { x: o.vx, y: o.vy }
      return
    }
    if (o.op === 'turn') {
      // A drag takes the turning over; the flight goes on to its place.
      if (this.flight) {
        this.flight.from = { ...this.flight.from, yaw: this.flight.from.yaw - o.dx * DRAG }
        this.flight.to = { ...this.flight.to, yaw: this.flight.to.yaw - o.dx * DRAG }
        return
      }
      this.speed = 0
      this.toss = { x: 0, y: 0 }
      this.turnedAt = now
      this.cam = {
        ...this.cam,
        yaw: this.cam.yaw - o.dx * DRAG,
        pitch: clampPitch(this.cam.pitch + o.dy * DRAG),
      }
      return
    }
    this.follow = false
    // In flight too: both its ends move alike, so that the picture goes on from where it is and the eye still gets to
    // its place (left half way, the nodes behind it would be lost).
    const f = this.flight
    const goal = (f?.to ?? this.cam).scale
    const k =
      o.op === 'pan' ? 1 : Math.min(this.fitScale * 14, Math.max(this.fitScale * 0.35, goal * o.k)) / goal
    const moved = (c: Camera): Camera =>
      o.op === 'pan'
        ? { ...c, ox: c.ox + o.dx, oy: c.oy + o.dy }
        : { ...c, scale: c.scale * k, ox: o.x - (o.x - c.ox) * k, oy: o.y - (o.y - c.oy) * k }
    this.cam = moved(this.cam)
    if (f) this.flight = { ...f, from: moved(f.from), to: moved(f.to) }
  }

  // ── What moves ──────────────────────────────────────────────────────────

  private turning(now: number): boolean {
    const m = this.motion
    return (
      m.spin &&
      !m.reduced &&
      m.seen &&
      this.opened &&
      !this.flight &&
      !this.held &&
      now - this.touched >= REST_MS
    )
  }

  // More pictures follow this one.
  animating(now: number): boolean {
    if (!this.motion.seen || !this.to || !this.st) return false
    if (!this.opened || this.flight || this.fading) return true
    if (this.motion.reduced) return false
    return (
      this.speed > 0 ||
      this.toss.x !== 0 ||
      this.toss.y !== 0 ||
      this.turning(now) ||
      this.lights().length > 0
    )
  }

  // When there is something to paint again, if it is waiting to: the end of a drag, or turning by itself.
  wakeAt(): number | null {
    const m = this.motion
    if (!m.seen || !this.to) return null
    if (this.dragged) return this.turnedAt + DRAGGED_MS
    if (!m.spin || m.reduced || this.held) return null
    return Number.isFinite(this.touched) ? this.touched + REST_MS : null
  }

  // Where the nodes are bound for has changed: they go there from where they are.
  private aim(now: number): void {
    const sc = this.scene
    if (!sc) return
    const shells = this.st?.shells
    const to = shells && shells.length === 3 * sc.n ? shells : this.layout
    if (!to || to.length !== 3 * sc.n) return
    const n = sc.n
    const from = new Float32Array(3 * n)
    const fresh = new Uint8Array(n).fill(1)
    const old = this.to ? this.xyz : this.last
    for (let i = 0; i < n; i++) {
      const j = this.to ? i : (sc.from?.[i] ?? -1)
      const known = old !== null && j >= 0 && 3 * j + 2 < old.length
      if (known) fresh[i] = 0
      for (let a = 0; a < 3; a++)
        from[3 * i + a] = known ? (old[3 * j + a] as number) : 0.12 * (to[3 * i + a] as number)
    }
    this.last = null
    this.to = to
    this.from = from
    this.fresh = fresh
    this.xyz = from.slice()
    this.openedAt = now
    this.opened = false
    this.started = false
    this.measure()
    this.place(now)
  }

  // The camera's first place, once there is a canvas to draw on, or its way to the new one.
  private place(now: number): void {
    const st = this.st
    if (!st || st.width === 0 || st.height === 0) return
    const goal = this.whole(this.placed ? undefined : this.tilt())
    if (!this.placed) {
      this.placed = true
      this.cam = { ...goal, yaw: YAW0 - (this.motion.reduced ? 0 : 0.7) }
      this.eye = this.eyeFor()
      this.fly({ ...goal, yaw: YAW0 }, now, OPEN_MS)
    } else this.fly(goal, now, OPEN_MS)
    if (st.selected >= 0 && st.nodes[st.selected]) {
      this.before = { cam: goal, auto: true }
      this.follow = true
      this.fly(this.close(st.selected), now, OPEN_MS)
    }
  }

  // The size of what is drawn: how far the eye stands, and what fits.
  private measure(): void {
    const sc = this.scene
    const to = this.to
    if (!sc || !to) return
    let far = 1
    for (let i = 0; i < sc.n; i++)
      if (this.uses(i))
        far = Math.max(
          far,
          Math.hypot(to[3 * i] as number, to[3 * i + 1] as number, to[3 * i + 2] as number) + this.size(i),
        )
    this.reach = far
  }
  private uses(i: number): boolean {
    return !this.st || this.st.nodes[i] === 1
  }
  private size(i: number): number {
    return this.scene?.radius?.[i] ?? 5
  }
  private eyeFor(): number {
    return 2.7 * this.reach
  }

  private area(): Area {
    const st = this.st as State
    const h = Math.max(120, st.height - st.inset)
    return {
      x: 0,
      y: st.top,
      w: Math.max(80, st.width - st.right),
      h: h - st.top - st.bottom,
      blocks: st.blocks ?? [],
    }
  }
  private sameRoom(a: State, b: State): boolean {
    return (
      a.width === b.width &&
      a.height === b.height &&
      a.top === b.top &&
      a.right === b.right &&
      a.bottom === b.bottom &&
      a.inset === b.inset &&
      same(a.blocks, b.blocks)
    )
  }

  // How far from above it is seen: more in a tall window, where the cloud would leave half of it empty.
  private tilt(): number {
    const a = this.area()
    return PITCH0 + 0.45 * smooth(0.95, 1.5, a.h / a.w)
  }

  // The camera that shows it all.
  private whole(pitch = (this.flight?.to ?? this.cam).pitch): Camera {
    const sc = this.scene as Scene
    const st = this.st
    const to = this.to as Float32Array
    const yaw = (this.flight?.to ?? this.cam).yaw
    if (!st || st.width === 0) return { ...this.cam, yaw, pitch, tx: 0, ty: 0, tz: 0 }
    const radius = Float32Array.from({ length: sc.n }, (_, i) => this.size(i))
    const small = Math.min(st.width, st.height) < 560
    const room = roomFor(this.area(), reachOf(to, radius, st.nodes, this.eyeFor(), pitch), small ? 8 : 12)
    let big = 1
    for (let i = 0; i < sc.n; i++) if (st.nodes[i]) big = Math.max(big, radius[i] as number)
    // A handful of nodes is not blown up to fill the window; and in a big window the spheres stop growing before the
    // room between them does.
    const scale = Math.min(room.scale, (small ? 34 : 84) / big)
    this.fitScale = scale
    this.bulk = Math.min(1, 40 / (big * scale))
    return { yaw, pitch, scale, ox: room.x, oy: room.y, tx: 0, ty: 0, tz: 0 }
  }

  // The camera on one node: in the middle and in front, near enough for its neighbours to fill the picture.
  private close(i: number): Camera {
    const sc = this.scene as Scene
    const st = this.st as State
    const to = this.to as Float32Array
    const [x, y, z] = [to[3 * i], to[3 * i + 1], to[3 * i + 2]] as [number, number, number]
    this.whole()
    const now = this.flight?.to ?? this.cam
    const room = roomFor(this.area(), round(1), 24)
    let far = 0
    for (let e = 0; e < st.edges.length; e++) {
      if (!st.edges[e]) continue
      const a = sc.edges[2 * e] as number
      const b = sc.edges[2 * e + 1] as number
      const j = a === i ? b : b === i ? a : -1
      if (j < 0 || !st.nodes[j]) continue
      far = Math.max(
        far,
        Math.hypot((to[3 * j] as number) - x, (to[3 * j + 1] as number) - y, (to[3 * j + 2] as number) - z) +
          2 * this.size(j),
      )
    }
    const wide = far > 0 ? room.scale / (far * 1.1) : Number.POSITIVE_INFINITY
    const scale = Math.max(this.fitScale * 1.05, Math.min(wide, this.fitScale * 2.1))
    const off = Math.hypot(x, z)
    return {
      yaw: off > this.reach * 0.08 ? frontYaw(x, y, z) : now.yaw,
      pitch: Math.min(0.45, Math.max(-0.35, now.pitch)),
      scale,
      ox: room.x,
      oy: room.y,
      tx: x,
      ty: y,
      tz: z,
    }
  }

  private see(i: number, now: number): void {
    const to = this.to
    const st = this.st
    if (!to || !st || i < 0 || !st.nodes[i]) return
    const cam = this.flight?.to ?? this.cam
    const p = [to[3 * i], to[3 * i + 1], to[3 * i + 2]] as [number, number, number]
    const goal = { ...cam }
    const out = new Float32Array(3)
    const nearness = (c: Camera) => {
      const cy = Math.cos(c.yaw)
      const sy = Math.sin(c.yaw)
      const depth = p[1] * Math.sin(c.pitch) + (p[2] * cy - p[0] * sy) * Math.cos(c.pitch)
      return 0.5 - depth / (2 * this.reach)
    }
    // Behind the cloud its name could not be read: the cloud turns it to the front.
    if (nearness(cam) < 0.42) goal.yaw = frontYaw(p[0] - cam.tx, 0, p[2] - cam.tz)
    project(goal, this.eyeFor(), p[0], p[1], p[2], out)
    const a = this.area()
    const pad = Math.min(48, a.w / 6, a.h / 6)
    const [x, y] = [out[0], out[1]] as [number, number]
    let nx = Math.min(a.x + a.w - pad, Math.max(a.x + pad, x))
    let ny = Math.min(a.y + a.h - pad, Math.max(a.y + pad, y))
    for (let b = 0; b + 3 < a.blocks.length; b += 4) {
      const [bx, by, bw, bh] = a.blocks.slice(b, b + 4) as [number, number, number, number]
      if (nx > bx - 24 && nx < bx + bw + 24 && ny > by - 24 && ny < by + bh + 24) {
        const room = roomFor(a, round(1), 24)
        nx = room.x
        ny = room.y
        break
      }
    }
    goal.ox += nx - x
    goal.oy += ny - y
    if (goal.yaw === cam.yaw && goal.ox === cam.ox && goal.oy === cam.oy) return
    this.fly(goal, now, FLY_MS * 0.6)
  }

  private fly(to: Camera, now: number, ms = FLY_MS): void {
    this.toss = { x: 0, y: 0 }
    if (this.motion.reduced || !this.motion.seen) {
      this.cam = to
      this.eye = this.eyeFor()
      this.flight = null
      return
    }
    this.flight = { from: this.cam, to, eye0: this.eye, eye1: this.eyeFor(), at: now, ms }
  }

  // The node the picture is about: under the pointer, or else the one picked.
  private about(): number {
    const st = this.st
    const n = this.scene?.n ?? 0
    if (!st) return -1
    if (st.hover >= 0 && st.hover < n && st.nodes[st.hover]) return st.hover
    return st.selected >= 0 && st.selected < n && st.nodes[st.selected] ? st.selected : -1
  }

  // The links light travels.
  private lights(): number[] {
    const on = this.about()
    const st = this.st
    const sc = this.scene
    if (on < 0 || !st || !sc || this.motion.reduced || !this.motion.seen) return []
    const out: number[] = []
    for (let e = 0; e < st.edges.length && out.length < PULSES; e++)
      if (st.edges[e] && (sc.edges[2 * e] === on || sc.edges[2 * e + 1] === on)) out.push(e)
    return out
  }

  private advance(now: number): void {
    // The opening counts from its first picture: the time a busy machine takes to begin is not part of it.
    if (!this.started) {
      this.started = true
      const late = now - this.openedAt
      this.openedAt = now
      if (this.flight) this.flight.at += late
      this.clock = now
    }
    const dt = Math.min(60, Math.max(0, now - this.clock))
    this.clock = now
    const still = this.motion.reduced
    const to = this.to as Float32Array
    if (!this.opened) {
      const t = still ? 1 : clamp01((now - this.openedAt) / OPEN_MS)
      const k = easeOut(t)
      for (let a = 0; a < to.length; a++)
        this.xyz[a] = (this.from[a] as number) + ((to[a] as number) - (this.from[a] as number)) * k
      if (t >= 1) {
        this.xyz.set(to)
        this.opened = true
        this.everOpened = true
      }
    }
    if (this.flight) {
      const f = this.flight
      const t = clamp01((now - f.at) / f.ms)
      const k = ease(t)
      this.cam = between(f.from, f.to, k)
      this.eye = f.eye0 + (f.eye1 - f.eye0) * k
      if (t >= 1) {
        this.cam = f.to
        this.flight = null
      }
    }
    if (still) return
    const want = this.turning(now) ? SPEED * Math.min(1, this.fitScale / this.cam.scale) : 0
    this.speed += (want - this.speed) * (1 - Math.exp(-dt / (want ? 500 : 110)))
    if (!want && this.speed < 0.002) this.speed = 0
    this.cam = { ...this.cam, yaw: this.cam.yaw + (this.speed * dt) / 1000 }
    if (this.toss.x || this.toss.y) {
      this.cam = {
        ...this.cam,
        yaw: this.cam.yaw - (this.toss.x * DRAG * dt) / 1000,
        pitch: clampPitch(this.cam.pitch + (this.toss.y * DRAG * dt) / 1000),
      }
      const keep = Math.exp(-dt / 260)
      this.toss = { x: this.toss.x * keep, y: this.toss.y * keep }
      if (Math.hypot(this.toss.x, this.toss.y) < 12) this.toss = { x: 0, y: 0 }
    }
  }

  // ── The picture ─────────────────────────────────────────────────────────

  paint(ctx: Ctx, now: number): CloudDrawn | null {
    const sc = this.scene
    const st = this.st
    if (!sc || !st || !this.to || !this.placed || st.width === 0 || st.height === 0) return null
    const t0 = performance.now()
    this.advance(now)
    const { palette, dpr } = st
    const n = sc.n
    const ground = rgbOf(palette.ground)
    const contrast = palette.ring >= 4
    const colours = [...palette.com, palette.other, palette.lone].map(rgbOf)
    this.spheres.setSkin({ colours, ground, contrast })
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    ctx.clearRect(0, 0, st.width, st.height)
    const dark = isDark(ground)
    if (!contrast) {
      const key = `${st.width}|${st.height}|${palette.ground}`
      if (key !== this.spaceKey) {
        this.spaceKey = key
        this.space = backdrop(this.make, st.width, st.height, ground)
      }
      if (this.space) ctx.drawImage(this.space as CanvasImageSource, 0, 0, st.width, st.height)
    }

    // Where each is, how big and how near.
    const at = new Float32Array(4 * n)
    const cam = this.cam
    const out = new Float32Array(3)
    const zoom = this.bulk * this.fitScale * (cam.scale / this.fitScale) ** 0.75
    const cy = Math.cos(cam.yaw)
    const sy = Math.sin(cam.yaw)
    const cp = Math.cos(cam.pitch)
    const sp = Math.sin(cam.pitch)
    const near = (x: number, y: number, z: number) =>
      clamp01(0.5 - (y * sp + (z * cy - x * sy) * cp) / (2 * this.reach))
    const grown = this.opened ? 1 : easeOut(clamp01((now - this.openedAt) / OPEN_MS))
    const order: number[] = []
    for (let i = 0; i < n; i++) {
      if (!st.nodes[i]) continue
      const x = this.xyz[3 * i] as number
      const y = this.xyz[3 * i + 1] as number
      const z = this.xyz[3 * i + 2] as number
      project(cam, this.eye, x, y, z, out)
      const k = out[2] as number
      if (k === 0) continue
      const r =
        Math.max(sc.group[i] ? 3 : 1.7, this.size(i) * zoom * k) * (this.fresh[i] ? 0.25 + 0.75 * grown : 1)
      at[4 * i] = out[0] as number
      at[4 * i + 1] = out[1] as number
      at[4 * i + 2] = r
      at[4 * i + 3] = near(x, y, z)
      order.push(i)
    }
    const Q = (i: number) => at[4 * i + 3] as number
    order.sort((a, b) => Q(a) - Q(b) || a - b)

    // What the picture is about, eased in and out.
    const on = this.about()
    const about = new Uint8Array(n)
    if (on >= 0) {
      about[on] = 1
      for (let e = 0; e < st.edges.length; e++) {
        if (!st.edges[e]) continue
        const a = sc.edges[2 * e] as number
        const b = sc.edges[2 * e + 1] as number
        if (a === on) about[b] = 1
        if (b === on) about[a] = 1
      }
      this.behind = st.hover === on && st.hover >= 0 ? BEHIND.hover : BEHIND.picked
    }
    const step = this.motion.reduced ? 1 : 0.16
    this.fading = false
    const toward = (now2: number, goal: number) => {
      const next = now2 + (goal - now2) * step
      if (Math.abs(goal - next) < 0.02) return goal
      this.fading = true
      return next
    }
    this.hush = toward(this.hush, on >= 0 ? 1 : 0)
    for (const i of order) this.lit[i] = toward(this.lit[i] as number, on < 0 || about[i] ? 1 : this.behind)
    const reveal = this.opened ? 1 : smooth(0, 0.7, grown)

    if (!contrast) this.paintDust(ctx, st, dark, rgbOf(palette.text), grown)
    this.paintShells(ctx, sc, st, at)

    // Links and nodes by slabs of depth, so that what is in front covers what is behind.
    const lines = this.linesOf(sc, st, at, on)
    let next = 0
    // The node the picture is about, and those it links with, keep their light wherever they are.
    const nearness = (i: number) => ((on >= 0 && about[i]) || i === st.focus ? Math.max(Q(i), 0.8) : Q(i))
    const dimmed = (i: number) => (this.lit[i] as number) * (sc.superseded[i] ? 0.55 : 1) * reveal
    const glows = (from: number, to: number) => {
      ctx.globalCompositeOperation = dark ? 'lighter' : 'multiply'
      for (let k = from; k < to; k++) {
        const i = order[k] as number
        const slot = Math.min(sc.colour[i] as number, colours.length - 1)
        const r = at[4 * i + 2] as number
        const own = slot < palette.com.length ? 1 : 0.45
        this.spheres.glow(
          ctx,
          slot,
          own * (0.3 + 0.7 * nearness(i)) * dimmed(i) ** 1.6,
          at[4 * i] as number,
          (at[4 * i + 1] as number) + (dark ? 0 : r * 0.42),
          dark ? r : r * 0.86,
        )
      }
      ctx.globalAlpha = 1
      ctx.globalCompositeOperation = 'source-over'
    }
    // Shadows fall on the ground, never on another node: they would soil its colour. Light falls on what is behind.
    if (!dark && !contrast) glows(0, order.length)
    for (let s = 0; s < SLABS; s++) {
      let end = next
      while (end < order.length && (s === SLABS - 1 || Q(order[end] as number) < (s + 1) / SLABS)) end++
      if (dark && !contrast) glows(next, end)
      this.paintLines(ctx, sc, st, at, lines.quiet[s] as number[], colours, contrast, reveal)
      if (s === SLABS - 1) this.paintLit(ctx, sc, st, at, lines.lit, contrast)
      while (next < end) {
        const i = order[next++] as number
        const q = nearness(i)
        const dim = dimmed(i)
        this.spheres.stamp(
          ctx,
          Math.min(sc.colour[i] as number, colours.length - 1),
          q,
          dim,
          at[4 * i] as number,
          at[4 * i + 1] as number,
          at[4 * i + 2] as number,
          dpr,
        )
      }
    }
    const pulses =
      this.paintPulses(ctx, sc, at, now, rgbOf(palette.accent), dark) +
      (contrast ? 0 : this.paintWanderers(ctx, sc, at, now, lines.quiet, colours, dark))
    this.paintStrikes(ctx, sc, st, at, about, on)
    const names = this.paintNames(ctx, sc, st, at, about, on, contrast)
    const rings = this.paintRings(ctx, sc, st, at)

    if (!this.flight && this.opened) this.arrived = st.seq
    this.times.push(now)
    while (this.times.length && now - (this.times[0] as number) > 1000) this.times.shift()
    const spot = (i: number): [number, number] | null =>
      i >= 0 && i < n && (at[4 * i + 2] as number) > 0
        ? [Math.round(at[4 * i] as number), Math.round(at[4 * i + 1] as number)]
        : null
    this.dragged = now - this.turnedAt < DRAGGED_MS
    let lit = 0
    if (st.probe) for (const i of order) lit += on < 0 || about[i] ? 1 : 0
    return {
      view: { scale: cam.scale, tx: cam.ox, ty: cam.oy },
      active: spot(st.active),
      selected: spot(st.selected),
      ms: performance.now() - t0,
      seq: this.arrived,
      at,
      settled: this.everOpened,
      moving: !this.opened || this.flight !== null || this.toss.x !== 0 || this.toss.y !== 0 || this.dragged,
      yaw: cam.yaw,
      spinning: this.speed > 0,
      pulses,
      ...(st.probe
        ? {
            counts: { lit, dim: order.length - lit, lines: lines.count, named: names.length },
            rings,
            names,
            fps: this.times.length,
          }
        : {}),
    }
  }

  // Dust far behind the cloud: it moves less than the cloud does, which is what tells the depth.
  private paintDust(ctx: Ctx, st: State, dark: boolean, ink: Rgb, grown: number): void {
    const out = new Float32Array(3)
    const cam = {
      ...this.cam,
      scale: this.fitScale * (this.cam.scale / this.fitScale) ** 0.35,
      tx: 0,
      ty: 0,
      tz: 0,
    }
    const x0 = st.width / 2
    const y0 = st.height / 2
    // It follows the camera's moves from afar.
    cam.ox = x0 + (this.cam.ox - x0) * 0.35
    cam.oy = y0 + (this.cam.oy - y0) * 0.35
    const wide = Math.hypot(st.width, st.height) / 2 / (this.reach * cam.scale)
    const blocks = st.blocks ?? []
    ctx.fillStyle = css(ink)
    for (let i = 0; i < DUST; i++) {
      const k = this.reach * wide * 0.8
      const [x, y, z, w] = this.dust.subarray(4 * i, 4 * i + 4) as unknown as [number, number, number, number]
      const depth =
        y * k * Math.sin(cam.pitch) +
        (z * Math.cos(cam.yaw) - x * Math.sin(cam.yaw)) * k * Math.cos(cam.pitch)
      if (depth < 0) continue
      project(cam, this.eye * 1.6, x * k, y * k, z * k, out)
      const [px, py] = [out[0], out[1]] as [number, number]
      if (px < 0 || py < 0 || px > st.width || py > st.height) continue
      let under = false
      for (let b = 0; b + 3 < blocks.length && !under; b += 4)
        under =
          px > (blocks[b] as number) - 8 &&
          px < (blocks[b] as number) + (blocks[b + 2] as number) + 8 &&
          py > (blocks[b + 1] as number) - 8 &&
          py < (blocks[b + 1] as number) + (blocks[b + 3] as number) + 8
      if (under) continue
      const r = 0.6 + w * 0.9
      ctx.globalAlpha = (dark ? 0.26 + 0.5 * w : 0.1 + 0.2 * w) * smooth(0, this.reach * 0.5, depth) * grown
      ctx.beginPath()
      ctx.arc(px, py, r, 0, 2 * Math.PI)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  // In focus: the faint lines to the pages reached only through hidden ones.
  private paintShells(ctx: Ctx, _sc: Scene, st: State, at: Float32Array): void {
    if (!st.bridges?.length) return
    ctx.beginPath()
    for (let b = 0; b < st.bridges.length; b += 2) {
      const i = st.bridges[b] as number
      const j = st.bridges[b + 1] as number
      if (!at[4 * i + 2] || !at[4 * j + 2]) continue
      ctx.moveTo(at[4 * i] as number, at[4 * i + 1] as number)
      ctx.lineTo(at[4 * j] as number, at[4 * j + 1] as number)
    }
    ctx.setLineDash([3, 6])
    ctx.lineWidth = 1
    ctx.strokeStyle = st.palette.muted
    ctx.globalAlpha = 0.5
    ctx.stroke()
    ctx.setLineDash([])
    ctx.globalAlpha = 1
  }

  // Each link as a slight arc bowed away from the middle of the cloud, from the edge of one sphere to the edge of the
  // other, by slab: [edge, x0, y0, cx, cy, x1, y1, …].
  private linesOf(sc: Scene, st: State, at: Float32Array, on: number) {
    const quiet = Array.from({ length: SLABS }, (): number[] => [])
    const lit: number[] = []
    let count = 0
    const out = new Float32Array(3)
    for (let e = 0; e < st.edges.length; e++) {
      if (!st.edges[e]) continue
      const i = sc.edges[2 * e] as number
      const j = sc.edges[2 * e + 1] as number
      const ri = at[4 * i + 2] as number
      const rj = at[4 * j + 2] as number
      if (!ri || !rj || i === j) continue
      if (i === on || j === on) {
        lit.push(e)
        count += 1
        continue
      }
      if (this.spine && !this.spine[e]) continue
      const arc = this.arc(at, i, j, out)
      if (!arc) continue
      count += 1
      const q = ((at[4 * i + 3] as number) + (at[4 * j + 3] as number)) / 2
      const slab = Math.min(SLABS - 1, Math.floor(q * SLABS))
      quiet[slab]?.push(e, ...arc)
    }
    return { quiet, lit, count }
  }

  private arc(at: Float32Array, i: number, j: number, out: Float32Array): number[] | null {
    const p = this.xyz
    const bow = 0.58
    project(
      this.cam,
      this.eye,
      ((p[3 * i] as number) + (p[3 * j] as number)) * bow,
      ((p[3 * i + 1] as number) + (p[3 * j + 1] as number)) * bow,
      ((p[3 * i + 2] as number) + (p[3 * j + 2] as number)) * bow,
      out,
    )
    if (!out[2]) return null
    const [xi, yi, ri] = [at[4 * i], at[4 * i + 1], at[4 * i + 2]] as [number, number, number]
    const [xj, yj, rj] = [at[4 * j], at[4 * j + 1], at[4 * j + 2]] as [number, number, number]
    if (Math.hypot(xj - xi, yj - yi) < (ri + rj) * 0.85) return null
    // The bend, held in so that a link across the front never loops.
    const mx = (xi + xj) / 2
    const my = (yi + yj) / 2
    let bx = (out[0] as number) - mx
    let by = (out[1] as number) - my
    const l = Math.hypot(bx, by)
    const most = 0.22 * Math.hypot(xj - xi, yj - yi)
    if (l > most) {
      bx *= most / l
      by *= most / l
    }
    const cx = mx + bx
    const cy = my + by
    const di = Math.hypot(cx - xi, cy - yi) || 1
    const dj = Math.hypot(cx - xj, cy - yj) || 1
    return [
      xi + ((cx - xi) / di) * Math.min(di, ri * 0.94),
      yi + ((cy - yi) / di) * Math.min(di, ri * 0.94),
      cx,
      cy,
      xj + ((cx - xj) / dj) * Math.min(dj, rj * 0.94),
      yj + ((cy - yj) / dj) * Math.min(dj, rj * 0.94),
    ]
  }

  // Fine threads that go from the colour of one end to that of the other, and fade with the distance of each.
  private paintLines(
    ctx: Ctx,
    sc: Scene,
    st: State,
    at: Float32Array,
    arcs: number[],
    colours: Rgb[],
    contrast: boolean,
    reveal: number,
  ): void {
    if (!arcs.length) return
    const dark = isDark(rgbOf(st.palette.ground))
    const back = (1 - this.hush * (1 - (this.behind * 0.6 + 0.02))) * reveal
    const colour = (i: number): Rgb => {
      const c = colours[Math.min(sc.colour[i] as number, colours.length - 1)] as Rgb
      return dark ? mix(c, [255, 255, 255], 0.12) : c
    }
    const alpha = (i: number) =>
      (contrast ? 0.4 + 0.5 * (at[4 * i + 3] as number) : 0.24 + 0.62 * (at[4 * i + 3] as number)) *
      ((sc.colour[i] as number) < st.palette.com.length ? 1 : 0.75)
    const curve = (k: number) => {
      ctx.moveTo(arcs[k + 1] as number, arcs[k + 2] as number)
      ctx.quadraticCurveTo(
        arcs[k + 3] as number,
        arcs[k + 4] as number,
        arcs[k + 5] as number,
        arcs[k + 6] as number,
      )
    }
    ctx.lineCap = 'round'
    // The more threads, the fainter each: together they must not burn to white.
    const many = sc.edges.length / 2
    ctx.globalAlpha = back * (contrast ? 1 : Math.min(1, (160 / many) ** 0.45))
    if (dark && !contrast) ctx.globalCompositeOperation = 'lighter'
    if (contrast) {
      ctx.strokeStyle = st.palette.edge
      ctx.lineWidth = 1.2
      ctx.beginPath()
      for (let k = 0; k < arcs.length; k += 7) curve(k)
      ctx.stroke()
    } else if (sc.edges.length / 2 <= THREADS) {
      for (let k = 0; k < arcs.length; k += 7) {
        const e = arcs[k] as number
        const i = sc.edges[2 * e] as number
        const j = sc.edges[2 * e + 1] as number
        const thread = ctx.createLinearGradient(
          arcs[k + 1] as number,
          arcs[k + 2] as number,
          arcs[k + 5] as number,
          arcs[k + 6] as number,
        )
        thread.addColorStop(0, css(colour(i), alpha(i)))
        thread.addColorStop(1, css(colour(j), alpha(j)))
        ctx.strokeStyle = thread
        ctx.lineWidth = 0.8 + 0.9 * (((at[4 * i + 3] as number) + (at[4 * j + 3] as number)) / 2)
        ctx.beginPath()
        curve(k)
        ctx.stroke()
      }
    } else {
      // Half of each in the colour of its end, all of a colour at once.
      const halves = new Map<number, { path: number[]; i: number }>()
      for (let k = 0; k < arcs.length; k += 7) {
        const e = arcs[k] as number
        const [x0, y0, cx, cy, x1, y1] = arcs.slice(k + 1, k + 7) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ]
        const mx = (x0 + 2 * cx + x1) / 4
        const my = (y0 + 2 * cy + y1) / 4
        for (const [i, ax, ay] of [
          [sc.edges[2 * e] as number, x0, y0],
          [sc.edges[2 * e + 1] as number, x1, y1],
        ] as const) {
          const slot = sc.colour[i] as number
          let h = halves.get(slot)
          if (!h) {
            h = { path: [], i }
            halves.set(slot, h)
          }
          h.path.push(ax, ay, (ax + cx) / 2, (ay + cy) / 2, mx, my)
        }
      }
      ctx.lineWidth = 0.9
      for (const { path, i } of halves.values()) {
        ctx.strokeStyle = css(colour(i), alpha(i) * 0.7)
        ctx.beginPath()
        for (let k = 0; k < path.length; k += 6) {
          ctx.moveTo(path[k] as number, path[k + 1] as number)
          ctx.quadraticCurveTo(
            path[k + 2] as number,
            path[k + 3] as number,
            path[k + 4] as number,
            path[k + 5] as number,
          )
        }
        ctx.stroke()
      }
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
  }

  // While it turns by itself, a few points of light travel its links, one after another, never many at once. They come
  // and go with the turning: still, there are none.
  private paintWanderers(
    ctx: Ctx,
    sc: Scene,
    at: Float32Array,
    now: number,
    quiet: number[][],
    colours: Rgb[],
    dark: boolean,
  ): number {
    const calm = Math.min(1, this.speed / SPEED) * (1 - this.hush)
    if (this.motion.reduced || calm < 0.05) return 0
    const all: [number[], number][] = []
    for (const arcs of quiet) for (let k = 0; k < arcs.length; k += 7) all.push([arcs, k])
    if (!all.length) return 0
    // In the order of the links, so that a light stays on its own as the cloud turns.
    all.sort((a, b) => (a[0][a[1]] as number) - (b[0][b[1]] as number))
    const many = Math.min(WANDER.most, Math.ceil(all.length / WANDER.each))
    const m = sc.edges.length / 2
    let drawn = 0
    ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over'
    for (let p = 0; p < many; p++) {
      const clock = now / WANDER.ms + p / many
      const turn = Math.floor(clock)
      const t = ease(clock - turn)
      // Which link this one takes this time.
      const want = ((turn * 7 + p * 13 + 5) * 7919) % m
      const [arcs, k] = all.find(([a, b]) => (a[b] as number) >= want) ?? (all[0] as [number[], number])
      const e = arcs[k] as number
      const i = sc.edges[2 * e] as number
      const j = sc.edges[2 * e + 1] as number
      const u = 1 - t
      const x =
        u * u * (arcs[k + 1] as number) +
        2 * u * t * (arcs[k + 3] as number) +
        t * t * (arcs[k + 5] as number)
      const y =
        u * u * (arcs[k + 2] as number) +
        2 * u * t * (arcs[k + 4] as number) +
        t * t * (arcs[k + 6] as number)
      const q = (at[4 * i + 3] as number) * u + (at[4 * j + 3] as number) * t
      const slot = Math.min(sc.colour[t < 0.5 ? i : j] as number, colours.length - 1)
      const a = calm * Math.sin(Math.PI * (clock - turn)) * (0.35 + 0.65 * q)
      const r = 1.3 + 1.1 * q
      this.spheres.glow(ctx, slot, a, x, y, r * 2.1)
      ctx.globalAlpha = a
      ctx.fillStyle = dark ? '#ffffff' : css(colours[slot] as Rgb)
      ctx.beginPath()
      ctx.arc(x, y, r, 0, 2 * Math.PI)
      ctx.fill()
      drawn += 1
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.globalAlpha = 1
    return drawn
  }

  private paintLit(ctx: Ctx, sc: Scene, st: State, at: Float32Array, lit: number[], contrast: boolean): void {
    if (!lit.length) return
    const out = new Float32Array(3)
    ctx.beginPath()
    for (const e of lit) {
      const a = this.arc(at, sc.edges[2 * e] as number, sc.edges[2 * e + 1] as number, out)
      if (!a) continue
      ctx.moveTo(a[0] as number, a[1] as number)
      ctx.quadraticCurveTo(a[2] as number, a[3] as number, a[4] as number, a[5] as number)
    }
    ctx.lineCap = 'round'
    ctx.strokeStyle = st.palette.accent
    if (!contrast) {
      ctx.globalAlpha = 0.16 * this.hush
      ctx.lineWidth = 6
      ctx.stroke()
    }
    ctx.globalAlpha = 0.35 + 0.55 * this.hush
    ctx.lineWidth = contrast ? 2.4 : 1.7
    ctx.stroke()
    ctx.globalAlpha = 1
  }

  // Small lights along the links of the node the picture is about, the way the link goes.
  private paintPulses(
    ctx: Ctx,
    sc: Scene,
    at: Float32Array,
    now: number,
    accent: Rgb,
    dark: boolean,
  ): number {
    const lights = this.lights()
    if (!lights.length) return 0
    const out = new Float32Array(3)
    let drawn = 0
    const core = mix(accent, dark ? [255, 255, 255] : [0, 0, 0], 0.45)
    for (const e of lights) {
      const a = this.arc(at, sc.edges[2 * e] as number, sc.edges[2 * e + 1] as number, out) as
        | [number, number, number, number, number, number]
        | null
      if (!a) continue
      drawn += 1
      const phase = (now / PULSE_MS + e * 0.381966) % 1
      for (let tail = 0; tail < 5; tail++) {
        const t = phase - tail * 0.018
        if (t < 0) continue
        const u = 1 - t
        const x = u * u * a[0] + 2 * u * t * a[2] + t * t * a[4]
        const y = u * u * a[1] + 2 * u * t * a[3] + t * t * a[5]
        ctx.globalAlpha = 0.85 * this.hush * Math.sin(Math.PI * phase) * (1 - tail / 5) ** 1.5
        ctx.fillStyle = css(tail === 0 ? core : accent)
        ctx.beginPath()
        ctx.arc(x, y, 2.5 - tail * 0.35, 0, 2 * Math.PI)
        ctx.fill()
      }
    }
    ctx.globalAlpha = 1
    return drawn
  }

  // Superseded pages are struck through: not by their paleness alone.
  private paintStrikes(
    ctx: Ctx,
    sc: Scene,
    st: State,
    at: Float32Array,
    about: Uint8Array,
    on: number,
  ): void {
    for (let i = 0; i < sc.pages; i++) {
      const r = (at[4 * i + 2] as number) * 1.45
      if (!r || !sc.superseded[i] || (on >= 0 && !about[i])) continue
      ctx.beginPath()
      ctx.moveTo((at[4 * i] as number) - r, (at[4 * i + 1] as number) + r)
      ctx.lineTo((at[4 * i] as number) + r, (at[4 * i + 1] as number) - r)
      ctx.lineWidth = 1.4
      ctx.strokeStyle = st.palette.text
      ctx.globalAlpha = 0.25 + 0.55 * (at[4 * i + 3] as number)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }

  // The names: of what is in front and has room, the most important first; those already written keep their place, so
  // that names do not blink as the cloud turns. The node picked is always named, and its neighbours before the rest.
  private paintNames(
    ctx: Ctx,
    sc: Scene,
    st: State,
    at: Float32Array,
    about: Uint8Array,
    on: number,
    contrast: boolean,
  ): { i: number; x: number; y: number; w: number; h: number }[] {
    if (!sc.labelOf?.length || !sc.labelText) return []
    const size = nameSize(st)
    const key = `${size}|${st.dpr}|${st.palette.text}|${st.palette.ground}|${st.palette.font}`
    if (key !== this.namesKey || this.names.size > 260) {
      this.names.clear()
      this.namesKey = key
    }
    const total = sc.labelOf.length
    const wanted: { k: number; i: number; w: number }[] = []
    for (let k = 0; k < total; k++) {
      const i = sc.labelOf[k] as number
      if (!at[4 * i + 2]) continue
      // Its name is already beside it, in the page's own tooltip.
      if (i === st.tip) {
        this.shown[i] = 0
        continue
      }
      const q = at[4 * i + 3] as number
      const pinned = i === on || i === st.selected || i === st.focus
      const seen = this.shown[i] as number
      if (!pinned && on >= 0 && !about[i]) {
        this.shown[i] = 0
        continue
      }
      const least = on >= 0 ? 0.05 : seen > 0 ? 0.48 : 0.54
      if (!pinned && q < least) {
        this.shown[i] = 0
        continue
      }
      const grey = (sc.colour[i] as number) >= st.palette.com.length ? 0.4 : 0
      wanted.push({
        k,
        i,
        w: (pinned ? 10 : 0) + q * 0.9 + 0.8 * (1 - k / total) + (seen > 0 ? 0.45 : 0) - grey,
      })
    }
    wanted.sort((a, b) => b.w - a.w || a.k - b.k)
    // Few at rest: the nearest and the largest. Closer, more.
    const room = Math.max(4, Math.min(16, Math.round((st.width * st.height) / 105_000)))
    const zoomed = Math.min(4, this.cam.scale / this.fitScale)
    const cap = Math.round(room * Math.max(1, zoomed ** 1.5))
    const boxes: number[] = []
    const h0 = Math.max(120, st.height - st.inset)
    const out: { i: number; x: number; y: number; w: number; h: number }[] = []
    const calm = this.speed === 0 && !this.flight && this.opened
    const blocks = st.blocks ?? []
    const draw = (name: Name, left: number, top: number, alpha: number) => {
      ctx.globalAlpha = alpha
      ctx.drawImage(
        name.sheet as CanvasImageSource,
        calm ? Math.round(left * st.dpr) / st.dpr : left,
        calm ? Math.round(top * st.dpr) / st.dpr : top,
        name.w,
        name.h,
      )
    }
    // A name far from its node is tied to it by a thin line, from edge to edge.
    const tie = (i: number, name: Name, left: number, top: number, alpha: number) => {
      const [x, y, r] = [at[4 * i], at[4 * i + 1], at[4 * i + 2]] as [number, number, number]
      const tx = Math.min(left + name.w - 4, Math.max(left + 4, x))
      const ty = Math.min(top + name.h - 3, Math.max(top + 3, y))
      const l = Math.hypot(tx - x, ty - y) || 1
      ctx.beginPath()
      ctx.moveTo(x + ((tx - x) / l) * (r + 5), y + ((ty - y) / l) * (r + 5))
      ctx.lineTo(tx, ty)
      ctx.lineWidth = 1
      ctx.strokeStyle = st.palette.text
      ctx.globalAlpha = 0.6 * alpha
      ctx.stroke()
    }
    const kept = new Set<number>()
    let tries = 0
    for (const { k, i } of wanted) {
      if (out.length >= cap || tries++ > 4 * cap + 20) break
      const name = this.name(sc.labelText[k] as string, k, st)
      const pinned = i === on || i === st.selected || i === st.focus
      const q = at[4 * i + 3] as number
      // How many nodes, and how many names or panels, a name would lie over: only a clean place will do.
      const over = ([left, top]: [number, number]) => {
        const right = left + name.w
        const bottom = top + name.h
        const side = pinned ? st.right : 0
        if (left < 2 || right > st.width - side - 2 || top < 2 || bottom > h0 - 2)
          return Number.POSITIVE_INFINITY
        let n = 0
        for (let b = 0; b < boxes.length; b += 4)
          if (
            left < (boxes[b + 2] as number) + 8 &&
            right + 8 > (boxes[b] as number) &&
            top < (boxes[b + 3] as number) + 4 &&
            bottom + 4 > (boxes[b + 1] as number)
          )
            n += 100
        for (let b = 0; b < blocks.length; b += 4)
          if (
            left < (blocks[b] as number) + (blocks[b + 2] as number) &&
            right > (blocks[b] as number) &&
            top < (blocks[b + 1] as number) + (blocks[b + 3] as number) &&
            bottom > (blocks[b + 1] as number)
          )
            n += 100
        for (let j = 0; j < sc.n; j++) {
          const rj = at[4 * j + 2] as number
          if (!rj || j === i) continue
          const jx = at[4 * j] as number
          const jy = at[4 * j + 1] as number
          const dx = jx - Math.min(right, Math.max(left, jx))
          const dy = jy - Math.min(bottom, Math.max(top, jy))
          if (dx * dx + dy * dy < (rj + 1) * (rj + 1)) {
            // The name of the node picked must go somewhere: over a paled node before one it links with.
            n += on >= 0 && about[j] ? 20 : 1
            if (!pinned) return n
          }
        }
        return n
      }
      const last = this.side[i] as number
      let side: number | undefined
      const stays = (this.shown[i] as number) > 0 && (pinned || last < SIDES)
      if (stays && over(placeOf(last, at, i, name)) === 0) side = last
      else {
        // The name of the node picked always goes somewhere: further out when there is no room beside it.
        let least = pinned ? Number.POSITIVE_INFINITY : 1
        for (let s = 0; s < (pinned ? SIDES * OUT.length : SIDES); s++) {
          const n = over(placeOf(s, at, i, name))
          const cost = n + 3 * Math.floor(s / SIDES)
          if (cost >= least) continue
          least = cost
          side = s
          if (n === 0) break
        }
      }
      if (side === undefined && !pinned) continue
      let [left, top] = placeOf(side ?? 0, at, i, name)
      if (side === undefined) {
        // The name of the node picked is moved in, never left out.
        left = Math.min(st.width - st.right - name.w - 4, Math.max(4, left))
        top = Math.min(h0 - name.h - 4, Math.max(4, top))
      }
      // From one side to another it does not jump: it goes, and comes in there.
      if (side !== undefined && side !== last) this.shown[i] = 0
      this.side[i] = side ?? 0
      boxes.push(left, top, left + name.w, top + name.h)
      kept.add(i)
      out.push({ i, x: left, y: top, w: name.w, h: name.h })
      // It comes in softly, and pales a little with the distance: never so much that it cannot be read.
      const show = this.motion.reduced ? 1 : Math.min(1, (this.shown[i] as number) + 0.07)
      if (show < 1) this.fading = true
      this.shown[i] = Math.max(show, 0.01)
      if (side !== undefined && side >= SIDES) tie(i, name, left, top, show)
      draw(
        name,
        left,
        top,
        show * (pinned || on >= 0 || contrast ? 1 : PALEST + (1 - PALEST) * smooth(0.45, 0.8, q)),
      )
    }
    for (const { i } of wanted) if (!kept.has(i)) this.shown[i] = 0
    ctx.globalAlpha = 1
    return out
  }

  // A name painted once, on one line, with a halo of the ground around its letters.
  private name(text: string, k: number, st: State): Name {
    const known = this.names.get(k)
    if (known) return known
    const size = nameSize(st)
    const font = `500 ${size}px ${st.palette.font ?? 'sans-serif'}, sans-serif`
    const tool = this.make(1, 1).getContext('2d') as Ctx
    tool.font = font
    const line = shorten(text, (s) => tool.measureText(s).width, size * NAME_WIDE)
    const w = Math.ceil(tool.measureText(line).width) + 8
    const h = Math.round(size * 1.2) + 4
    const sheet = this.make(Math.ceil(w * st.dpr), Math.ceil(h * st.dpr))
    const ctx = sheet.getContext('2d') as Ctx
    ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0)
    ctx.font = font
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 3.5
    ctx.strokeStyle = st.palette.ground
    ctx.fillStyle = st.palette.text
    ctx.strokeText(line, w / 2, h / 2)
    ctx.fillText(line, w / 2, h / 2)
    const name = { sheet, w, h }
    this.names.set(k, name)
    return name
  }

  // Told apart by their shape, as on the flat picture: thin for the pointer, solid for the one picked, dashed and
  // further out for the keyboard.
  private paintRings(ctx: Ctx, sc: Scene, st: State, at: Float32Array) {
    const rings: { what: string; r: number; dashed: boolean; width: number }[] = []
    const { palette } = st
    const ring = (
      what: string,
      i: number,
      width: number,
      gap: number,
      colour: string,
      dash: number[] = [],
    ) => {
      if (i < 0 || i >= sc.n || !at[4 * i + 2]) return
      const r = (at[4 * i + 2] as number) + gap
      ctx.beginPath()
      ctx.arc(at[4 * i] as number, at[4 * i + 1] as number, r, 0, 2 * Math.PI)
      ctx.lineWidth = width
      ctx.strokeStyle = colour
      ctx.setLineDash(dash)
      ctx.stroke()
      ctx.setLineDash([])
      if (st.probe) rings.push({ what, r: Math.round(r * 10) / 10, dashed: dash.length > 0, width })
    }
    ring('hover', st.hover, 1.5, 3, palette.text)
    ring('focus', st.focus, 1.5, 5, palette.muted)
    ring('selected', st.selected, palette.ring, 4, palette.accent)
    // On the node picked, one ring is enough.
    if (st.active !== st.selected) ring('active', st.active, 2, 9, palette.accent, [4, 3])
    return rings
  }
}

// Where a name can go beside its node: under it, right, left, over it, and at its four corners; and the same, further
// and further out (px).
const SIDES = 8
const OUT = [0, 18, 38, 62, 90]
function placeOf(s: number, at: Float32Array, i: number, name: Name): [number, number] {
  const [x, y, r] = [at[4 * i], at[4 * i + 1], at[4 * i + 2]] as [number, number, number]
  const out = OUT[Math.floor(s / SIDES)] as number
  const side = s % SIDES
  if (side === 1) return [x + r + 5 + out, y - name.h / 2]
  if (side === 2) return [x - r - 5 - out - name.w, y - name.h / 2]
  if (side === 0) return [x - name.w / 2, y + r + 3 + out]
  if (side === 3) return [x - name.w / 2, y - r - 3 - out - name.h]
  const c = r * 0.72 + out * 0.72
  return [side % 2 ? x + c + 3 : x - c - 3 - name.w, side < 6 ? y + c : y - c - name.h]
}

// A date between commas («, of 21 February,»; «, del 21 de febrer,»; «, de 3 de octubre,»): what a long name loses first.
const DATED =
  /,\s+(?:del?|of|d[’']|de\s+l[’'])\s*\d{1,2}(?:[-/.]\d{1,2}[-/.]\d{2,4}|\s+(?:de\s+|d[’'])?\p{L}+(?:\s+(?:de\s+)?\d{4})?)\s*(?:,\s*|$)/iu

// A name on one line: whole when it fits; without its date when that is enough to tell it; else cut after a word that
// says something.
export function shorten(text: string, wide: (s: string) => number, most: number): string {
  const t = text.trim()
  if (wide(t) <= most) return t
  const plain = t
    .replace(DATED, ' · ')
    .replace(/( ·|\.)\s*$/u, '')
    .trim()
  if (wide(plain) <= most) return plain
  const words = plain.split(/\s+/)
  let line = ''
  for (const w of words) {
    if (wide(`${line} ${w}…`) > most) break
    line = line ? `${line} ${w}` : w
  }
  // One word alone says little: then part of the next.
  if (wide(line) < 0.5 * most) {
    let k = plain.length
    while (k > 1 && wide(`${plain.slice(0, k)}…`) > most) k--
    return `${plain.slice(0, k).replace(/[\s,.;:·]+$/u, '')}…`
  }
  // Never left hanging on a small word or a mark.
  const kept = line.split(' ')
  while (
    kept.length > 1 &&
    (/^\P{L}+$/u.test(kept.at(-1) as string) || /^[\p{Ll}’']{1,3}$/u.test(kept.at(-1) as string))
  )
    kept.pop()
  return `${kept.join(' ').replace(/[\s,.;:·]+$/u, '')}…`
}

// When there are more links than the eye can follow, the picture at rest keeps the strongest of each node; pointing at a
// node, or picking it, shows all of its own. Null: all are drawn.
function spineOf(s: Scene): Uint8Array | null {
  const m = s.edges.length / 2
  if (m <= 2.2 * s.n + 120) return null
  const order = Array.from({ length: m }, (_, e) => e)
  const load = (e: number) => s.links?.[e] ?? 1
  const busy = (e: number) =>
    Math.max(s.degree[s.edges[2 * e] as number] as number, s.degree[s.edges[2 * e + 1] as number] as number)
  order.sort((a, b) => load(b) - load(a) || busy(a) - busy(b) || a - b)
  const used = new Uint8Array(s.n)
  const keep = new Uint8Array(m)
  for (const e of order) {
    const i = s.edges[2 * e] as number
    const j = s.edges[2 * e + 1] as number
    if ((used[i] as number) >= 3 && (used[j] as number) >= 3) continue
    if (used[i] === 3 || used[j] === 3) if (Math.min(used[i] as number, used[j] as number) >= 1) continue
    keep[e] = 1
    used[i] = Math.min(3, (used[i] as number) + 1)
    used[j] = Math.min(3, (used[j] as number) + 1)
  }
  return keep
}
