// The camera of the graph's cloud (spec rsc-brain-graph-3d): it turns about a point (`tx`, `ty`, `tz`), drawn at
// (`ox`, `oy`) on the canvas, and sees in perspective from a fixed distance. `scale` is how many pixels a unit takes at
// that point: zooming is a longer lens, so whatever is under the pointer stays under it. No DOM here.

export type Camera = {
  yaw: number
  // How far above the cloud it looks from.
  pitch: number
  scale: number
  ox: number
  oy: number
  tx: number
  ty: number
  tz: number
}

export const YAW0 = 0.5
export const PITCH0 = 0.2
export const PITCH_MAX = 1.3
// How pale a name gets with the distance, at most: always readable.
export const PALEST = 0.74
// Nothing nearer the eye than this part of the distance is seen.
const NEAR = 0.14

// Where a point is drawn, and how much bigger than at the middle: [x, y, k]; k 0 when it is behind the eye.
export function project(c: Camera, eye: number, x: number, y: number, z: number, out: Float32Array): void {
  const dx = x - c.tx
  const dy = y - c.ty
  const dz = z - c.tz
  const cy = Math.cos(c.yaw)
  const sy = Math.sin(c.yaw)
  const cp = Math.cos(c.pitch)
  const sp = Math.sin(c.pitch)
  const x1 = dx * cy + dz * sy
  const z1 = dz * cy - dx * sy
  const y2 = dy * cp - z1 * sp
  const z2 = dy * sp + z1 * cp
  const from = eye + z2
  const k = from < eye * NEAR ? 0 : eye / from
  out[0] = c.ox + x1 * c.scale * k
  out[1] = c.oy + y2 * c.scale * k
  out[2] = k
}

// An angle by its short way round: −π … π.
export const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI))

// The turn that brings a point in front of the middle.
export const frontYaw = (x: number, _y: number, z: number) => Math.atan2(x, -z)

export const clampPitch = (p: number) => Math.min(PITCH_MAX, Math.max(-PITCH_MAX, p))

export const ease = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2)
export const easeOut = (t: number) => 1 - (1 - t) ** 3

export function between(a: Camera, b: Camera, t: number): Camera {
  const mix = (x: number, y: number) => x + (y - x) * t
  return {
    yaw: a.yaw + wrap(b.yaw - a.yaw) * t,
    pitch: mix(a.pitch, b.pitch),
    // Zoom goes by steps of the same proportion.
    scale: a.scale * (b.scale / a.scale) ** t,
    ox: mix(a.ox, b.ox),
    oy: mix(a.oy, b.oy),
    tx: mix(a.tx, b.tx),
    ty: mix(a.ty, b.ty),
    tz: mix(a.tz, b.tz),
  }
}

// The part of the canvas free for the picture, and the panels that lie over some of it: [x, y, w, h, …].
export type Area = { x: number; y: number; w: number; h: number; blocks: number[] }

// The outline of a shape, as how far it reaches from its middle in each of these directions, all around.
const WAYS = 32
const WAY = Array.from({ length: WAYS }, (_, w) => {
  const a = (w / WAYS) * 2 * Math.PI
  return [Math.cos(a), Math.sin(a)] as const
})
export type Outline = Float32Array
export const round = (r: number): Outline => new Float32Array(WAYS).fill(r)

// The outline, at scale 1, that the turning cloud never leaves, whatever its yaw.
export function reachOf(
  xyz: Float32Array,
  radius: ArrayLike<number>,
  use: Uint8Array,
  eye: number,
  pitch: number,
): Outline {
  const out = new Float32Array(3)
  const c: Camera = { yaw: 0, pitch, scale: 1, ox: 0, oy: 0, tx: 0, ty: 0, tz: 0 }
  const reach = round(1)
  const TURNS = 24
  for (let t = 0; t < TURNS; t++) {
    c.yaw = (t / TURNS) * 2 * Math.PI
    for (let i = 0; i < use.length; i++) {
      if (!use[i]) continue
      project(c, eye, xyz[3 * i] as number, xyz[3 * i + 1] as number, xyz[3 * i + 2] as number, out)
      const r = (radius[i] as number) * (out[2] as number)
      for (let w = 0; w < WAYS; w++) {
        const [ux, uy] = WAY[w] as readonly [number, number]
        const far = (out[0] as number) * ux + (out[1] as number) * uy + r
        if (far > (reach[w] as number)) reach[w] = far
      }
    }
  }
  // Between two of the turns looked at, a node may reach a little further.
  return reach.map((r) => r * 1.012)
}

// The biggest the outline can be drawn in the area clear of the panels: its scale and its middle. Between places as good,
// the one nearest the middle of the area.
export function roomFor(a: Area, reach: Outline, pad: number): { scale: number; x: number; y: number } {
  const x0 = a.x + pad
  const y0 = a.y + pad
  const x1 = Math.max(x0 + 40, a.x + a.w - pad)
  const y1 = Math.max(y0 + 40, a.y + a.h - pad)
  const mx = (x0 + x1) / 2
  const my = (y0 + y1) / 2
  const [right, down, left, up] = [0, 1, 2, 3].map((q) => reach[(q * WAYS) / 4] as number) as [
    number,
    number,
    number,
    number,
  ]
  // How near each panel comes along each direction.
  const walls: Float32Array[] = []
  for (let b = 0; b + 3 < a.blocks.length; b += 4) {
    const [bx, by, bw, bh] = a.blocks.slice(b, b + 4) as [number, number, number, number]
    const g = pad / 2
    walls.push(
      Float32Array.from(WAY, ([ux, uy]) =>
        Math.min(
          (bx - g) * ux + (by - g) * uy,
          (bx + bw + g) * ux + (by - g) * uy,
          (bx - g) * ux + (by + bh + g) * uy,
          (bx + bw + g) * ux + (by + bh + g) * uy,
        ),
      ),
    )
  }
  const size = (x: number, y: number) => {
    let s = Math.min((x - x0) / left, (x1 - x) / right, (y - y0) / up, (y1 - y) / down)
    for (const wall of walls) {
      // Clear of a panel when a straight line parts them: the direction that leaves the most room.
      let most = 0
      for (let w = 0; w < WAYS; w++) {
        const [ux, uy] = WAY[w] as readonly [number, number]
        most = Math.max(most, ((wall[w] as number) - x * ux - y * uy) / (reach[w] as number))
      }
      s = Math.min(s, most)
    }
    return s
  }
  const worth = (x: number, y: number) =>
    size(x, y) * (1 - 0.04 * Math.hypot((x - mx) / (x1 - x0), (y - my) / (y1 - y0)))
  let best = { x: mx, y: my, w: worth(mx, my) }
  const look = (x: number, y: number) => {
    const w = worth(x, y)
    if (w > best.w) best = { x, y, w }
  }
  for (let i = 1; i < 16; i++)
    for (let j = 1; j < 12; j++) look(x0 + ((x1 - x0) * i) / 16, y0 + ((y1 - y0) * j) / 12)
  for (let step = Math.max(x1 - x0, y1 - y0) / 16; step > 0.5; step /= 2)
    for (let turn = 0; turn < 4; turn++) {
      const { x, y } = best
      for (const [dx, dy] of [
        [step, 0],
        [-step, 0],
        [0, step],
        [0, -step],
      ] as const)
        look(x + dx, y + dy)
    }
  return { scale: Math.max(0.001, size(best.x, best.y)), x: best.x, y: best.y }
}
