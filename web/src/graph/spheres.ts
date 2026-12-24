// The cloud's nodes as lit spheres (spec rsc-brain-graph-3d). Each look a sphere can have (its colour, how far it is,
// how dimmed) is painted once on a sheet and stamped from there, so a thousand of them cost a thousand stamps. The light
// comes from above at the left; far spheres lose colour and edge into the ground, as things do in air.

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D
export type Sheet = HTMLCanvasElement | OffscreenCanvas
export type MakeSheet = (w: number, h: number) => Sheet

export type Rgb = [number, number, number]
export function rgbOf(colour: string): Rgb {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour.trim())?.[1]
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
    return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as Rgb
  }
  const nums = /^rgba?\(([^)]+)\)$/
    .exec(colour.trim())?.[1]
    ?.split(/[\s,/]+/)
    .map(Number)
  return nums && nums.length >= 3 && nums.slice(0, 3).every(Number.isFinite)
    ? (nums.slice(0, 3) as Rgb)
    : [136, 136, 136]
}
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
export const css = (c: Rgb, alpha = 1) =>
  `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${alpha})`
export const isDark = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] < 110

const WHITE: Rgb = [255, 255, 255]
// How many steps of distance and of dimming there are.
export const DEPTHS = 12
export const DIMS = 6
// The sheets: the radius a sphere is painted at (device px) and how many to a side. A stamp is never much smaller than
// what it was painted at, so nothing shimmers as it turns.
const SIZES = [
  { r: 5, side: 24 },
  { r: 11, side: 20 },
  { r: 24, side: 16 },
  { r: 52, side: 12 },
  { r: 104, side: 8 },
] as const
// The room around a sphere for its glow or its shadow, in radii.
const ROOM = 1.5

export type Skin = { colours: Rgb[]; ground: Rgb; contrast: boolean }

export class Spheres {
  private sheets: { sheet: Sheet; ctx: Ctx; cells: Map<number, number> }[] = []
  private skin: Skin = { colours: [], ground: [0, 0, 0], contrast: false }
  private key = ''
  private readonly make: MakeSheet
  constructor(make: MakeSheet) {
    this.make = make
  }

  setSkin(skin: Skin): void {
    const key = JSON.stringify(skin)
    if (key === this.key) return
    this.key = key
    this.skin = skin
    this.sheets = []
  }

  // `depth`: 0 (far) … 1 (near); `dim`: 0 (gone) … 1 (as it is). `px`: device pixels to a canvas unit.
  stamp(
    ctx: Ctx,
    slot: number,
    depth: number,
    dim: number,
    x: number,
    y: number,
    r: number,
    px: number,
  ): void {
    let k = 0
    while (k < SIZES.length - 1 && (SIZES[k] as { r: number }).r < r * px * 0.9) k++
    const size = SIZES[k] as (typeof SIZES)[number]
    const cell = Math.ceil(2 * size.r * ROOM) + 2
    let s = this.sheets[k]
    if (!s) {
      const sheet = this.make(cell * size.side, cell * size.side)
      s = { sheet, ctx: sheet.getContext('2d') as Ctx, cells: new Map() }
      this.sheets[k] = s
    }
    const d = Math.round(Math.min(1, Math.max(0, depth)) * (DEPTHS - 1))
    const m = Math.round(Math.min(1, Math.max(0, dim)) * (DIMS - 1))
    const key = (slot * DEPTHS + d) * DIMS + m
    let at = s.cells.get(key)
    if (at === undefined) {
      if (s.cells.size >= size.side * size.side) {
        s.cells.clear()
        s.ctx.clearRect(0, 0, cell * size.side, cell * size.side)
      }
      at = s.cells.size
      s.cells.set(key, at)
      paintSphere(
        s.ctx,
        this.skin,
        this.skin.colours[slot] ?? [136, 136, 136],
        d / (DEPTHS - 1),
        m / (DIMS - 1),
        ((at % size.side) + 0.5) * cell,
        (Math.floor(at / size.side) + 0.5) * cell,
        size.r,
      )
    }
    const w = (cell / size.r) * r
    ctx.drawImage(
      s.sheet as CanvasImageSource,
      (at % size.side) * cell,
      Math.floor(at / size.side) * cell,
      cell,
      cell,
      x - w / 2,
      y - w / 2,
      w,
      w,
    )
  }
}

// How much of its colour a sphere keeps at a distance and a dimming.
export const strength = (depth: number, dim: number, contrast: boolean) =>
  (contrast ? 0.7 + 0.3 * depth : 0.36 + 0.64 * Math.min(1, depth / 0.72) ** 1.3) * (0.14 + 0.86 * dim)

function paintSphere(
  ctx: Ctx,
  skin: Skin,
  colour: Rgb,
  depth: number,
  dim: number,
  x: number,
  y: number,
  r: number,
): void {
  const { ground, contrast } = skin
  const dark = isDark(ground)
  const s = strength(depth, dim, contrast)
  const seen = (c: Rgb) => mix(ground, c, s)
  // What its unlit side falls to: near black in the dark, a deep tone of its own colour in the light.
  const night: Rgb = dark ? [8, 10, 16] : mix(colour, [16, 20, 44], 0.62)
  const day = mix(colour, WHITE, dark ? 0.62 : 0.7)
  ctx.save()
  if (!contrast) {
    // A soft glow in the dark, a soft shadow in the light: what lifts it off the ground.
    const off = dark ? 0 : r * 0.2
    const halo = ctx.createRadialGradient(x, y + off, r * 0.72, x, y + off, r * (ROOM - 0.2))
    const tone: Rgb = dark ? colour : [30, 38, 66]
    halo.addColorStop(0, css(tone, (dark ? 0.3 : 0.24) * s))
    halo.addColorStop(0.45, css(tone, (dark ? 0.12 : 0.1) * s))
    halo.addColorStop(1, css(tone, 0))
    ctx.fillStyle = halo
    ctx.beginPath()
    ctx.arc(x, y + off, r * (ROOM - 0.2), 0, 2 * Math.PI)
    ctx.fill()
  }
  const lx = x - r * 0.34
  const ly = y - r * 0.4
  const body = ctx.createRadialGradient(lx, ly, 0, x - r * 0.12, y - r * 0.14, r * 1.17)
  body.addColorStop(0, css(seen(mix(colour, day, 0.9))))
  body.addColorStop(0.22, css(seen(mix(colour, day, 0.42))))
  body.addColorStop(0.52, css(seen(colour)))
  body.addColorStop(0.82, css(seen(mix(colour, night, contrast ? 0.2 : 0.42))))
  body.addColorStop(1, css(seen(mix(colour, night, contrast ? 0.35 : 0.62))))
  // The far ones have no hard edge.
  const blur = contrast ? 0 : 0.34 * (1 - depth) ** 1.5
  const rim = r * (1 + blur * 0.25)
  ctx.fillStyle = body
  ctx.beginPath()
  ctx.arc(x, y, rim, 0, 2 * Math.PI)
  ctx.fill()
  if (blur > 0.04) {
    const edge = ctx.createRadialGradient(x, y, r * (1 - blur), x, y, rim)
    edge.addColorStop(0, css(ground, 0))
    edge.addColorStop(1, css(ground, 1))
    ctx.fillStyle = edge
    ctx.beginPath()
    ctx.arc(x, y, rim + 0.6, 0, 2 * Math.PI)
    ctx.fill()
  }
  // The light that comes back from below at the right, and the spark at the top left.
  if (!contrast && depth > 0.25) {
    const back = ctx.createRadialGradient(x - r * 0.22, y - r * 0.26, r * 0.86, x, y, r * 1.02)
    back.addColorStop(0, css(day, 0))
    back.addColorStop(0.75, css(day, 0.1 * s))
    back.addColorStop(1, css(day, 0.34 * s * depth))
    ctx.fillStyle = back
    ctx.beginPath()
    ctx.arc(x, y, r, 0, 2 * Math.PI)
    ctx.fill()
    const spark = ctx.createRadialGradient(
      x - r * 0.38,
      y - r * 0.45,
      0,
      x - r * 0.38,
      y - r * 0.45,
      r * 0.34,
    )
    spark.addColorStop(0, css(WHITE, 0.55 * s * depth))
    spark.addColorStop(1, css(WHITE, 0))
    ctx.fillStyle = spark
    ctx.beginPath()
    ctx.arc(x - r * 0.38, y - r * 0.45, r * 0.34, 0, 2 * Math.PI)
    ctx.fill()
  }
  if (contrast) {
    ctx.lineWidth = Math.max(1, r * 0.09)
    ctx.strokeStyle = css(mix(ground, [0, 0, 0], 0.35 + 0.65 * dim))
    ctx.beginPath()
    ctx.arc(x, y, r - ctx.lineWidth / 2, 0, 2 * Math.PI)
    ctx.stroke()
  }
  ctx.restore()
}
