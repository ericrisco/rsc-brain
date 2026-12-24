// The body of the brain painted by the processor, once, for a machine without a graphics card: the same view and
// the same light as the moving scene. Pure: it writes the colours of a picture, and how much of each pixel it is.
import { PART, type Surface } from './anatomy.ts'
import type { Palette, Rgb } from './colours.ts'
import { matrices } from './view.ts'

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
const clamp = (v: number) => Math.min(1, Math.max(0, v))
const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a))
  return t * t * (3 - 2 * t)
}

// The colour of a point from its fold, its light and how much it faces the eye.
export function tone(p: Palette, fold: number, light: number, facing: number): Rgb {
  const rim = (1 - clamp(facing)) ** 2.6
  if (p.look === 'contrast') return mix(p.ink, p.ground, smooth(0.16, 0.5, fold) * smooth(0.16, 0.42, facing))
  if (p.look === 'light') {
    const lit = (0.5 + 0.5 * light) ** 2
    const crown = mix(mix(p.ground, p.accent, 0.5), mix(p.ground, [1, 1, 1], 0.7), clamp(0.12 + 0.95 * lit))
    const deep = mix(mix(p.ink, p.accent, 0.8), crown, 0.3)
    return mix(mix(deep, crown, smooth(0, 0.95, fold)), mix(p.ground, p.accent, 0.62), rim * 0.62)
  }
  const hollow = smooth(0.02, 0.85, fold)
  const c = mix(
    mix(p.ground, p.accent, 0.05),
    mix(p.ground, p.accent, 0.42),
    hollow * (0.16 + 0.84 * Math.max(0, light)),
  )
  return mix(c, p.accent, clamp(rim * (0.2 + 0.6 * hollow)))
}

export function shade(
  s: Surface,
  width: number,
  height: number,
  p: Palette,
  clear = 0,
  time = 9.4,
): Uint8ClampedArray<ArrayBuffer> {
  const { view, projection } = matrices(width / height, time, { x: 0, y: 0 }, clear)
  const v = (i: number) => view[i] as number
  const count = s.height.length
  // Across, down, depth, light and facing of each point.
  const at = new Float32Array(count * 5)
  for (let i = 0; i < count; i++) {
    const [x, y, z] = [s.position[i * 3], s.position[i * 3 + 1], s.position[i * 3 + 2]] as [
      number,
      number,
      number,
    ]
    const [a, b, c] = [s.normal[i * 3], s.normal[i * 3 + 1], s.normal[i * 3 + 2]] as [number, number, number]
    const ex = v(0) * x + v(4) * y + v(8) * z + v(12)
    const ey = v(1) * x + v(5) * y + v(9) * z + v(13)
    const ez = v(2) * x + v(6) * y + v(10) * z + v(14)
    const nx = v(0) * a + v(4) * b + v(8) * c
    const ny = v(1) * a + v(5) * b + v(9) * c
    const nz = v(2) * a + v(6) * b + v(10) * c
    at[i * 5] = (((projection[0] as number) * ex) / -ez / 2 + 0.5) * width
    at[i * 5 + 1] =
      (0.5 - ((projection[5] as number) * ey) / -ez / 2 + (projection[9] as number) / 2) * height
    at[i * 5 + 2] = ez
    at[i * 5 + 3] = nx * -0.433 + ny * 0.75 + nz * 0.5
    at[i * 5 + 4] = -(nx * ex + ny * ey + nz * ez) / Math.hypot(ex, ey, ez)
  }
  const out = new Uint8ClampedArray(width * height * 4)
  const depth = new Float32Array(width * height).fill(Number.NEGATIVE_INFINITY)
  const q = (i: number, k: number) => at[i * 5 + k] as number
  for (let t = 0; t < s.index.length; t += 3) {
    const [a, b, c] = [s.index[t], s.index[t + 1], s.index[t + 2]] as [number, number, number]
    const [ax, ay, bx, by, cx, cy] = [q(a, 0), q(a, 1), q(b, 0), q(b, 1), q(c, 0), q(c, 1)]
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    // Turned away from the eye.
    if (area >= 0) continue
    const stem = s.part[a] === PART.stem
    const bottom = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)))
    const right = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)))
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= bottom; y++)
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= right; x++) {
        const u = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area
        const w = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area
        const r = 1 - u - w
        if (u < 0 || w < 0 || r < 0) continue
        const z = u * q(a, 2) + w * q(b, 2) + r * q(c, 2)
        const k = y * width + x
        if (z <= (depth[k] as number)) continue
        depth[k] = z
        const of = (values: Float32Array) =>
          u * (values[a] as number) + w * (values[b] as number) + r * (values[c] as number)
        const colour = tone(
          p,
          of(s.height),
          u * q(a, 3) + w * q(b, 3) + r * q(c, 3),
          u * q(a, 4) + w * q(b, 4) + r * q(c, 4),
        )
        for (let n = 0; n < 3; n++) out[k * 4 + n] = (colour[n] as number) * 255
        const low =
          u * (s.position[a * 3 + 1] as number) +
          w * (s.position[b * 3 + 1] as number) +
          r * (s.position[c * 3 + 1] as number)
        // The end of the stem melts away.
        out[k * 4 + 3] = 255 * (stem ? smooth(-80, -50, low) : 1)
      }
  }
  return out
}
