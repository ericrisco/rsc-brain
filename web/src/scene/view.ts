// Where the eye is. Pure: the matrices of a picture, from its size, the time and where the pointer leans it.
export type Lean = { x: number; y: number }

// Seen from the side and a little from the front, looking towards the form: the view that says «brain» at once.
// It turns slowly from there and back, and never as far as a view that is hard to read.
const SIDE = Math.PI / 2 - 0.44
const SWING = 0.42
const ROUND = 64
export const FOV = 0.44

export function yaw(time: number, lean = 0): number {
  return SIDE + SWING * Math.sin((time / ROUND) * Math.PI * 2) + lean * 0.16
}

// The distance at which the whole brain fits the picture, whatever its shape.
// `clear` is the part of the height, at the top, that is left free (the name and the language, on a phone).
export function distance(aspect: number, clear = 0): number {
  const half = Math.tan(FOV / 2)
  return Math.max(92 / (0.92 * half * aspect), 66 / (0.76 * half * (1 - clear)))
}

export function matrices(aspect: number, time: number, lean: Lean, clear = 0) {
  const y = yaw(time, lean.x)
  const p = 0.13 + 0.03 * Math.sin(time * 0.11) + lean.y * 0.12
  const cy = Math.cos(y)
  const sy = Math.sin(y)
  const cp = Math.cos(p)
  const sp = Math.sin(p)
  const d = distance(aspect, clear)
  // The middle of the brain, which it turns round.
  const [mx, my, mz] = [0, -4, -2]
  const rows = [
    [cy, 0, sy],
    [sy * sp, cp, -cy * sp],
    [-sy * cp, sp, cy * cp],
  ] as const
  const view = new Float32Array(16)
  rows.forEach((r, i) => {
    view[i] = r[0]
    view[4 + i] = r[1]
    view[8 + i] = r[2]
    view[12 + i] = -(r[0] * mx + r[1] * my + r[2] * mz) - (i === 2 ? d : 0)
  })
  view[15] = 1
  const f = 1 / Math.tan(FOV / 2)
  const near = Math.max(10, d - 160)
  const far = d + 160
  const projection = new Float32Array(16)
  projection[0] = f / aspect
  projection[5] = f
  // Raised a little: the words are under it.
  projection[9] = clear - 0.04
  projection[10] = (far + near) / (near - far)
  projection[11] = -1
  projection[14] = (2 * far * near) / (near - far)
  return { view, projection, distance: d, focal: f }
}

// The name and the language lie over the picture, and a long name crosses the whole of it: the brain goes under
// them, not behind. A tall picture has room to spare; the lower it is, the greater the part they take.
export const clearance = (height: number) => {
  const bar = height < 400 ? 54 : 70
  return Math.min(0.45, Math.max(0, bar / height - 0.05))
}
