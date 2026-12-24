// The brain as one picture made of points, for a browser without WebGL and for the pages the server draws without
// scripts: lit from above, and hidden where the body is in front of them. Pure.
import type { Dots } from './network.ts'
import { matrices } from './view.ts'

export type Mark = { x: number; y: number; size: number; light: number; warm: number }

// Where each point falls on a picture of this shape, how bright it is, and how much of a wave it carries. The far
// side is left out: it is behind the body.
export function marks(d: Dots, width: number, height: number, clear = 0, time = 9.4): Mark[] {
  const { view, projection, focal } = matrices(width / height, time, { x: 0, y: 0 }, clear)
  const v = (i: number) => view[i] as number
  const out: (Mark & { depth: number })[] = []
  // The nearest depth in each cell of a grid stands for the body.
  const cell = Math.max(3, height / 110)
  const front = new Map<number, number>()
  const key = (x: number, y: number) => Math.floor(x / cell) * 10_000 + Math.floor(y / cell)
  for (let i = 0; i < d.count; i++) {
    const p = (k: number) => d.position[i * 3 + k] as number
    const n = (k: number) => d.normal[i * 3 + k] as number
    const [x, y, z] = [p(0), p(1), p(2)]
    const nx = v(0) * n(0) + v(4) * n(1) + v(8) * n(2)
    const ny = v(1) * n(0) + v(5) * n(1) + v(9) * n(2)
    const nz = v(2) * n(0) + v(6) * n(1) + v(10) * n(2)
    if (nz < 0.04) continue
    const ex = v(0) * x + v(4) * y + v(8) * z + v(12)
    const ey = v(1) * x + v(5) * y + v(9) * z + v(13)
    const ez = v(2) * x + v(6) * y + v(10) * z + v(14)
    const px = (((projection[0] as number) * ex) / -ez / 2 + 0.5) * width
    const py = (0.5 - ((projection[5] as number) * ey) / -ez / 2 + (projection[9] as number) / 2) * height
    const light = Math.max(0, nx * -0.45 + ny * 0.78 + nz * 0.52)
    const crown = d.look[i * 4 + 3] as number
    // Two places lit, fading out from their middle; and the end of the stem, melting away.
    const spot = (a: number, b: number, c: number, r: number) =>
      Math.exp(-((x - a) ** 2 + (y - b) ** 2 + (z - c) ** 2) / (r * r))
    const fade = Math.min(1, Math.max(0, (y + 80) / 28))
    out.push({
      x: px,
      y: py,
      size: (((d.look[i * 4] as number) * 0.9 * focal * height) / 2 / -ez) * 0.62,
      light: (0.12 + 0.88 * light) * (0.06 + 0.94 * crown ** 1.6) * fade,
      warm: Math.min(1, spot(-42, 38, 34, 15) + 0.9 * spot(-46, 18, -48, 13)),
      depth: ez,
    })
    const k = key(px, py)
    front.set(k, Math.max(front.get(k) ?? Number.NEGATIVE_INFINITY, ez))
  }
  return out.filter((m) => m.depth > (front.get(key(m.x, m.y)) as number) - 14)
}

// The same picture as an SVG drawing, for a page with no script: its points in a few strengths, one path each, so
// it is small. The page's own style gives the colours: .cold and .warm.
// `lines`: its furrows, as one more path (scripts/brain/lines.ts).
export function stillSvg(d: Dots, width: number, height: number, lines = ''): string {
  const paths = new Map<string, number[]>()
  for (const m of marks(d, width, height)) {
    const warm = m.warm > 0.4
    const strength = Math.ceil(Math.min(1, m.light + m.warm * 0.8) * 6)
    if (strength < 1) continue
    const key = `${warm ? 'warm' : 'cold'} ${strength} ${m.size > 2.2 ? 5 : m.size > 1.2 ? 3 : 2}`
    const list = paths.get(key)
    const at = [Math.round(m.x), Math.round(m.y)]
    if (list) list.push(...at)
    else paths.set(key, at)
  }
  const drawn = [...paths].sort().map(([key, at]) => {
    const [name, strength, size] = key.split(' ')
    let path = `M${at[0]} ${at[1]}h0`
    for (let i = 2; i < at.length; i += 2) {
      const y = (at[i + 1] as number) - (at[i - 1] as number)
      path += `m${(at[i] as number) - (at[i - 2] as number)}${y < 0 ? '' : ' '}${y}h0`
    }
    return `<path class="${name}" stroke-width="${size}" opacity="${(Number(strength) / 6).toFixed(2)}" d="${path}"/>`
  })
  return `<svg viewBox="0 0 ${width} ${height}" aria-hidden="true" focusable="false"><path class="cold" stroke-width="1.4" opacity="0.8" d="${lines}"/>${drawn.join('')}</svg>`
}
