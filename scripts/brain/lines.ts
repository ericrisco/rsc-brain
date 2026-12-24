// The furrows and the outline of the brain as lines on a picture, for the drawing of the pages without scripts:
// where the folds cross one height, and where the surface turns away from the eye, but only what is in front.
import type { Surface } from '../../web/src/scene/anatomy.ts'
import { matrices } from '../../web/src/scene/view.ts'

type Point = [number, number]

export function outlines(s: Surface, width: number, height: number, time = 9.4): Point[][] {
  const { view, projection } = matrices(width / height, time, { x: 0, y: 0 })
  const v = (i: number) => view[i] as number
  const count = s.height.length
  const at = new Float32Array(count * 3)
  const facing = new Float32Array(count)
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
    at[i * 3] = (((projection[0] as number) * ex) / -ez / 2 + 0.5) * width
    at[i * 3 + 1] =
      (0.5 - ((projection[5] as number) * ey) / -ez / 2 + (projection[9] as number) / 2) * height
    at[i * 3 + 2] = ez
    const l = Math.hypot(ex, ey, ez)
    facing[i] =
      -(
        (v(0) * a + v(4) * b + v(8) * c) * ex +
        (v(1) * a + v(5) * b + v(9) * c) * ey +
        (v(2) * a + v(6) * b + v(10) * c) * ez
      ) / l
  }
  // What is nearest at each pixel.
  const depth = new Float32Array(width * height).fill(Number.NEGATIVE_INFINITY)
  const p = (i: number, k: number) => at[i * 3 + k] as number
  for (let t = 0; t < s.index.length; t += 3) {
    const [a, b, c] = [s.index[t], s.index[t + 1], s.index[t + 2]] as [number, number, number]
    const [ax, ay, bx, by, cx, cy] = [p(a, 0), p(a, 1), p(b, 0), p(b, 1), p(c, 0), p(c, 1)]
    const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay)
    if (Math.abs(area) < 1e-6) continue
    for (
      let y = Math.max(0, Math.floor(Math.min(ay, by, cy)));
      y <= Math.min(height - 1, Math.max(ay, by, cy));
      y++
    )
      for (
        let x = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
        x <= Math.min(width - 1, Math.max(ax, bx, cx));
        x++
      ) {
        const u = ((bx - x) * (cy - y) - (cx - x) * (by - y)) / area
        const w = ((cx - x) * (ay - y) - (ax - x) * (cy - y)) / area
        if (u < -0.01 || w < -0.01 || u + w > 1.01) continue
        const z = u * p(a, 2) + w * p(b, 2) + (1 - u - w) * p(c, 2)
        if (z > (depth[y * width + x] as number)) depth[y * width + x] = z
      }
  }
  // The crossings of each triangle, named by the edge they are on, so neighbours share their ends.
  const next = new Map<string, string[]>()
  const where = new Map<string, Point>()
  const crossing = (values: Float32Array, level: number, kind: string, fit: (i: number) => boolean) => {
    for (let t = 0; t < s.index.length; t += 3) {
      const corner = [s.index[t], s.index[t + 1], s.index[t + 2]] as [number, number, number]
      const found: string[] = []
      for (let k = 0; k < 3; k++) {
        const i = corner[k] as number
        const j = corner[(k + 1) % 3] as number
        const a = values[i] as number
        const b = values[j] as number
        if (a < level === b < level || !fit(i)) continue
        const f = (level - a) / (b - a)
        const x = p(i, 0) + (p(j, 0) - p(i, 0)) * f
        const y = p(i, 1) + (p(j, 1) - p(i, 1)) * f
        const z = p(i, 2) + (p(j, 2) - p(i, 2)) * f
        const px = Math.min(width - 1, Math.max(0, Math.round(x)))
        const py = Math.min(height - 1, Math.max(0, Math.round(y)))
        if (z < (depth[py * width + px] as number) - 2.4) continue
        const name = `${kind}${Math.min(i, j)}-${Math.max(i, j)}`
        where.set(name, [x, y])
        found.push(name)
      }
      if (found.length !== 2) continue
      const [a, b] = found as [string, string]
      next.set(a, [...(next.get(a) ?? []), b])
      next.set(b, [...(next.get(b) ?? []), a])
    }
  }
  crossing(s.height, 0.42, 'f', (i) => (facing[i] as number) > 0.12 && s.part[i] !== 2)
  crossing(facing, 0, 'o', (i) => (s.position[i * 3 + 1] as number) > -62)

  const used = new Set<string>()
  const lines: Point[][] = []
  const walk = (from: string) => {
    const line: Point[] = []
    let here: string | undefined = from
    while (here && !used.has(here)) {
      used.add(here)
      line.push(where.get(here) as Point)
      here = next.get(here)?.find((n) => !used.has(n))
    }
    return line
  }
  const ends = [...next].filter(([, n]) => n.length === 1).map(([k]) => k)
  for (const k of [...ends, ...next.keys()]) {
    if (used.has(k)) continue
    const line = walk(k)
    const first = line[0] as Point
    const last = line.at(-1) as Point
    if (line.length > 8 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 4) line.push(first)
    let long = 0
    for (let i = 1; i < line.length; i++)
      long += Math.hypot(
        (line[i] as Point)[0] - (line[i - 1] as Point)[0],
        (line[i] as Point)[1] - (line[i - 1] as Point)[1],
      )
    if (long > 26) lines.push(thin(line, 0.7))
  }
  return lines
}

// Takes out the points a straight line passes by closer than `slack`.
function thin(line: Point[], slack: number): Point[] {
  if (line.length < 3) return line
  const a = line[0] as Point
  const b = line.at(-1) as Point
  const l = Math.hypot(b[0] - a[0], b[1] - a[1])
  let far = 0
  let place = 0
  for (let i = 1; i < line.length - 1; i++) {
    const q = line[i] as Point
    const d =
      l < 0.5
        ? Math.hypot(q[0] - a[0], q[1] - a[1])
        : Math.abs((b[0] - a[0]) * (a[1] - q[1]) - (a[0] - q[0]) * (b[1] - a[1])) / l
    if (d > far) {
      far = d
      place = i
    }
  }
  if (far <= slack) return [a, b]
  return [...thin(line.slice(0, place + 1), slack).slice(0, -1), ...thin(line.slice(place), slack)]
}

export function linePath(lines: Point[][]): string {
  let path = ''
  for (const line of lines) {
    let [x, y] = (line[0] as Point).map(Math.round) as Point
    path += `M${x} ${y}l`
    path += line
      .slice(1)
      .map((q) => {
        const [nx, ny] = q.map(Math.round) as Point
        const step = `${nx - x}${ny - y < 0 ? '' : ' '}${ny - y}`
        ;[x, y] = [nx, ny]
        return step
      })
      .join(' ')
  }
  return path
}
