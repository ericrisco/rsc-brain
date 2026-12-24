// A sphere made of the six faces of a cube, its seams joined, so a surface drawn over it is closed. The order of
// its points is always the same for one size: the file of the brain's folds holds one number per point.
export type Sphere = { dirs: Float32Array; index: Uint32Array; count: number }

// `step` skips points when joining them: the same points, fewer triangles, for a slow machine.
export function triangles(n: number, step = 1): Uint32Array {
  return build(n, step).index
}

export const cubeSphere = (n: number): Sphere => build(n, 1)

function build(n: number, step: number): Sphere {
  const s = step * 2
  const index: number[] = []
  const dirs: number[] = []
  const seen = new Map<number, number>()
  const at = (x: number, y: number, z: number): number => {
    const key = (x + n) * 16_000_000 + (y + n) * 4000 + (z + n)
    const old = seen.get(key)
    if (old !== undefined) return old
    // The tangent spreads the points evenly over the sphere instead of crowding the corners.
    const a = Math.tan((x / n) * (Math.PI / 4))
    const b = Math.tan((y / n) * (Math.PI / 4))
    const c = Math.tan((z / n) * (Math.PI / 4))
    const l = Math.hypot(a, b, c)
    const id = dirs.length / 3
    dirs.push(a / l, b / l, c / l)
    seen.set(key, id)
    return id
  }
  const faces: ((u: number, v: number) => number)[] = [
    (u, v) => at(n, u, v),
    (u, v) => at(-n, v, u),
    (u, v) => at(v, n, u),
    (u, v) => at(u, -n, v),
    (u, v) => at(u, v, n),
    (u, v) => at(v, u, -n),
  ]
  for (const f of faces) for (let i = 0; i <= n; i++) for (let j = 0; j <= n; j++) f(i * 2 - n, j * 2 - n)
  for (const f of faces)
    for (let i = 0; i < n; i += step)
      for (let j = 0; j < n; j += step) {
        const u = i * 2 - n
        const v = j * 2 - n
        const a = f(u, v)
        const b = f(u + s, v)
        const c = f(u + s, v + s)
        const d = f(u, v + s)
        index.push(a, b, c, a, c, d)
      }
  return { dirs: Float32Array.from(dirs), index: Uint32Array.from(index), count: dirs.length / 3 }
}
