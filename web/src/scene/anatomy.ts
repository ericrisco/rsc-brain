// The brain of the door as a surface: the two hemispheres from the file of the folds (brain.bin, written by
// scripts/brain/build.ts), and the cerebellum and the stem drawn here, from formulas. Millimetres: x to the
// person's left-hand side of the brain, y up, z to the front. Pure: no page, no WebGL.
import { cubeSphere, triangles } from './sphere.ts'

export const CENTRE = [30, 8, 0] as const
export const STRETCH = [34, 52, 84] as const

// What each point of the surface belongs to.
export const PART = { cortex: 0, cerebellum: 1, stem: 2 } as const

export type Folds = { n: number; radius: Float32Array; height: Float32Array; carve: Float32Array }
export type Surface = {
  position: Float32Array
  normal: Float32Array
  // How high a fold stands at the point: 0 at the bottom of a furrow, 1 on a crown.
  height: Float32Array
  part: Float32Array
  index: Uint32Array
  // The same surface with a quarter of the triangles, for a slow machine.
  coarse: Uint32Array
}

const MAGIC = 0x42524e31
const count = (n: number) => 6 * n * n + 2

// The file: a mark, the size of the sphere, then the three measures of each point, one after the other. The
// distances are kept as the step from the one before: small numbers, which travel compressed.
export function encode(f: Folds): Uint8Array<ArrayBuffer> {
  const c = count(f.n)
  const out = new Uint8Array(8 + c * 4)
  const v = new DataView(out.buffer)
  v.setUint32(0, MAGIC)
  v.setUint32(4, f.n)
  let last = 0
  for (let i = 0; i < c; i++) {
    const r = Math.round((f.radius[i] as number) * 16384)
    const step = (r - last) & 0xffff
    out[8 + i] = step >> 8
    out[8 + c + i] = step & 0xff
    last = r
    out[8 + c * 2 + i] = Math.round((f.height[i] as number) * 255)
    out[8 + c * 3 + i] = Math.round((f.carve[i] as number) * 255)
  }
  return out
}

export function decode(bytes: Uint8Array): Folds {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.byteLength < 8 || v.getUint32(0) !== MAGIC) throw new Error('not the file of the folds')
  const n = v.getUint32(4)
  const c = count(n)
  if (bytes.byteLength !== 8 + c * 4) throw new Error('the file of the folds is cut')
  const radius = new Float32Array(c)
  const height = new Float32Array(c)
  const carve = new Float32Array(c)
  let last = 0
  for (let i = 0; i < c; i++) {
    last = (last + (((bytes[8 + i] as number) << 8) | (bytes[8 + c + i] as number))) & 0xffff
    radius[i] = last / 16384
    height[i] = (bytes[8 + c * 2 + i] as number) / 255
    carve[i] = (bytes[8 + c * 3 + i] as number) / 255
  }
  return { n, radius, height, carve }
}

const smooth = (a: number, b: number, v: number) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

type Piece = {
  position: Float32Array
  height: Float32Array
  index: Uint32Array
  coarse: Uint32Array
  part: number
}

// One hemisphere, the folds pressed into it.
function hemisphere(f: Folds): Piece {
  const { dirs, index, count: c } = cubeSphere(f.n)
  const position = new Float32Array(c * 3)
  for (let i = 0; i < c * 3; i++) {
    const axis = (i % 3) as 0 | 1 | 2
    position[i] = CENTRE[axis] + (dirs[i] as number) * STRETCH[axis] * (f.radius[(i / 3) | 0] as number)
  }
  const out = normals(position, index)
  for (let i = 0; i < c; i++) {
    // Next to the great fissure the furrows are shallow: the top of the brain keeps its round outline.
    const x = position[i * 3] as number
    const deep =
      (4.4 * (1 - (f.height[i] as number)) + 7.6 * (f.carve[i] as number)) * (0.45 + 0.55 * smooth(3, 14, x))
    for (let k = i * 3; k < i * 3 + 3; k++) position[k] = (position[k] as number) - (out[k] as number) * deep
    position[i * 3] = Math.max(0.7, position[i * 3] as number)
  }
  const height = Float32Array.from(f.height, (h, i) => h * (1 - 0.8 * (f.carve[i] as number)))
  return { position, height, index, coarse: triangles(f.n, 2), part: PART.cortex }
}

// One half of the cerebellum: a flattened ball under the back of the brain, scored with fine leaves that fan
// out from its front.
function cerebellum(n: number): Piece {
  const { dirs, index, count: c } = cubeSphere(n)
  const position = new Float32Array(c * 3)
  const height = new Float32Array(c)
  for (let i = 0; i < c; i++) {
    const dx = dirs[i * 3] as number
    const dy = dirs[i * 3 + 1] as number
    const dz = dirs[i * 3 + 2] as number
    const x = 21 + dx * 27
    const y = -37 + dy * 18
    const z = -47 + dz * 25
    // The leaves bend, and some run into the next one, so it does not look combed.
    const bend =
      0.8 * Math.sin(x * 0.13 + 1) + 0.55 * Math.sin(z * 0.23 + x * 0.11) + 0.4 * Math.sin(y * 0.4 + x * 0.21)
    const fan = Math.atan2(y + 33, -(z + 2)) * 23 + bend
    const leaf = Math.abs(Math.sin(fan * Math.PI * 0.5))
    const h = 1 - (1 - leaf) ** 2.2
    // The two halves meet in the middle over a low ridge.
    const middle = smooth(0, 9, Math.abs(x))
    const deep = (1.3 * (1 - h) + 2.5 * (1 - middle)) / 24
    position[i * 3] = Math.max(0, 21 + dx * 27 * (1 - deep))
    position[i * 3 + 1] = -37 + dy * 18 * (1 - deep)
    position[i * 3 + 2] = -47 + dz * 25 * (1 - deep)
    height[i] = h
  }
  return { position, height, index, coarse: triangles(n, 2), part: PART.cerebellum }
}

// The stem: down from the middle, swollen where the pons is, then narrowing towards the cord.
function stem(around: number, down: number): Piece {
  const position: number[] = []
  const height: number[] = []
  const index: number[] = []
  for (let j = 0; j <= down; j++) {
    const t = j / down
    const y = -10 - t * 76
    const pons = Math.exp(-(((t - 0.45) / 0.13) ** 2))
    const olive = Math.exp(-(((t - 0.68) / 0.08) ** 2))
    const end = 1 - smooth(0.93, 1, t)
    const r = (9.5 - 3.6 * t + 4.8 * pons + 1.2 * olive) * (0.25 + 0.75 * Math.sqrt(end))
    const z = -9 - 10 * t - 5 * t * t + 4.5 * pons
    for (let i = 0; i < around; i++) {
      const a = (i / around) * Math.PI * 2
      const groove = 0.55 * Math.exp(-(((Math.cos(a / 2) ** 2 - 1) / 0.02) ** 2))
      position.push(Math.sin(a) * r * 1.12, y, z + Math.cos(a) * (r - groove))
      height.push(0.62 + 0.2 * Math.cos(t * 60) * pons)
      if (j < down) {
        const k = (i + 1) % around
        const p = j * around + i
        const q = j * around + k
        index.push(p, p + around, q, q, p + around, q + around)
      }
    }
  }
  return {
    position: Float32Array.from(position),
    height: Float32Array.from(height),
    index: Uint32Array.from(index),
    coarse: Uint32Array.from(index),
    part: PART.stem,
  }
}

const mirrored = (p: Piece): Piece => {
  const position = Float32Array.from(p.position)
  for (let i = 0; i < position.length; i += 3) position[i] = -(position[i] as number)
  const turned = (from: Uint32Array) => {
    const index = Uint32Array.from(from)
    for (let i = 0; i < index.length; i += 3) {
      const a = index[i + 1] as number
      index[i + 1] = index[i + 2] as number
      index[i + 2] = a
    }
    return index
  }
  return { ...p, position, index: turned(p.index), coarse: turned(p.coarse) }
}

export function normals(position: Float32Array, index: Uint32Array): Float32Array {
  const out = new Float32Array(position.length)
  const p = (i: number) => position[i] as number
  for (let t = 0; t < index.length; t += 3) {
    const a = (index[t] as number) * 3
    const b = (index[t + 1] as number) * 3
    const c = (index[t + 2] as number) * 3
    const ux = p(b) - p(a)
    const uy = p(b + 1) - p(a + 1)
    const uz = p(b + 2) - p(a + 2)
    const vx = p(c) - p(a)
    const vy = p(c + 1) - p(a + 1)
    const vz = p(c + 2) - p(a + 2)
    const x = uy * vz - uz * vy
    const y = uz * vx - ux * vz
    const z = ux * vy - uy * vx
    for (const k of [a, b, c]) {
      out[k] = (out[k] as number) + x
      out[k + 1] = (out[k + 1] as number) + y
      out[k + 2] = (out[k + 2] as number) + z
    }
  }
  for (let i = 0; i < out.length; i += 3) {
    const l = Math.hypot(out[i] as number, out[i + 1] as number, out[i + 2] as number) || 1
    out[i] = (out[i] as number) / l
    out[i + 1] = (out[i + 1] as number) / l
    out[i + 2] = (out[i + 2] as number) / l
  }
  return out
}

// The whole brain, one surface.
export function surface(f: Folds): Surface {
  const half = hemisphere(f)
  const little = cerebellum(64)
  const pieces = [half, mirrored(half), little, mirrored(little), stem(48, 60)]
  const points = pieces.reduce((s, p) => s + p.height.length, 0)
  const position = new Float32Array(points * 3)
  const normal = new Float32Array(points * 3)
  const height = new Float32Array(points)
  const part = new Float32Array(points)
  const join = (which: 'index' | 'coarse') => {
    const out = new Uint32Array(pieces.reduce((s, p) => s + p[which].length, 0))
    let at = 0
    let corner = 0
    for (const p of pieces) {
      for (let i = 0; i < p[which].length; i++) out[corner + i] = (p[which][i] as number) + at
      at += p.height.length
      corner += p[which].length
    }
    return out
  }
  let at = 0
  for (const p of pieces) {
    position.set(p.position, at * 3)
    normal.set(normals(p.position, p.index), at * 3)
    height.set(p.height, at)
    part.fill(p.part, at, at + p.height.length)
    at += p.height.length
  }
  return { position, normal, height, part, index: join('index'), coarse: join('coarse') }
}
