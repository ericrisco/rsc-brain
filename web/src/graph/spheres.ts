// The cloud's nodes as lights (spec rsc-brain-graph-3d): in the dark, a luminous core in a coloured glow that adds up
// where nodes meet; in the light, clear coloured glass over a soft shadow of its own colour. Each look a node can have
// (its colour, how far it is, how dimmed) is painted once on a sheet and stamped from there, so a thousand of them cost a
// thousand stamps. Distance takes light and size away, never the hue.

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
// The room around a body, in radii; and how far its glow (or its shadow) reaches.
const ROOM = 1.12
export const GLOW = 3
const GLOW_PX = 96

export type Skin = { colours: Rgb[]; ground: Rgb; contrast: boolean }

export class Spheres {
  private sheets: { sheet: Sheet; ctx: Ctx; cells: Map<number, number> }[] = []
  private skin: Skin = { colours: [], ground: [0, 0, 0], contrast: false }
  private key = ''
  private glows = new Map<number, Sheet>()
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
    this.glows.clear()
  }

  // What was painted is gone: it is painted again when it is needed.
  forget(): void {
    this.sheets = []
    this.glows.clear()
  }

  // The light around a node (in a light theme, the soft shadow of its colour): painted under the bodies, over what is
  // further away. `alpha`: how strong.
  glow(ctx: Ctx, slot: number, alpha: number, x: number, y: number, r: number): void {
    let sheet = this.glows.get(slot)
    if (!sheet) {
      sheet = this.make(GLOW_PX * 2, GLOW_PX * 2)
      const g = sheet.getContext('2d') as Ctx
      const c = this.skin.colours[slot] ?? [136, 136, 136]
      const dark = isDark(this.skin.ground)
      const fall = g.createRadialGradient(GLOW_PX, GLOW_PX, 0, GLOW_PX, GLOW_PX, GLOW_PX)
      const stops: [number, number][] = dark
        ? [
            [0, 0.5],
            [0.3, 0.36],
            [0.42, 0.16],
            [0.62, 0.055],
            [0.82, 0.018],
            [1, 0],
          ]
        : [
            [0, 0.4],
            [0.3, 0.32],
            [0.5, 0.11],
            [0.72, 0.03],
            [1, 0],
          ]
      for (const [at, a] of stops) fall.addColorStop(at, css(c, a))
      g.fillStyle = fall
      g.fillRect(0, 0, GLOW_PX * 2, GLOW_PX * 2)
      this.glows.set(slot, sheet)
    }
    const w = r * GLOW
    ctx.globalAlpha = alpha
    ctx.drawImage(sheet as CanvasImageSource, x - w, y - w, 2 * w, 2 * w)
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

// How much of its light a node keeps at a distance and a dimming. In high contrast the furthest still reads at 3:1.
export const strength = (depth: number, dim: number, contrast: boolean) =>
  (contrast ? 0.8 + 0.2 * depth : 0.62 + 0.38 * Math.min(1, depth / 0.7) ** 1.2) * (0.13 + 0.87 * dim)

const scaled = (c: Rgb, k: number): Rgb => [c[0] * k, c[1] * k, c[2] * k]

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
  const disc = (fill: string | CanvasGradient) => {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.arc(x, y, r, 0, 2 * Math.PI)
    ctx.fill()
  }
  ctx.save()
  if (contrast) {
    // High contrast: a plain disc with an edge, black on light and white on dark, and a little light so that it is still
    // round.
    const body = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, 0, x, y, r)
    body.addColorStop(0, css(seen(mix(colour, WHITE, 0.3))))
    body.addColorStop(0.6, css(seen(colour)))
    body.addColorStop(1, css(seen(scaled(colour, 0.8))))
    disc(body)
    ctx.lineWidth = Math.max(1, r * 0.09)
    ctx.strokeStyle = css(mix(ground, dark ? WHITE : [0, 0, 0], 0.35 + 0.65 * dim))
    ctx.beginPath()
    ctx.arc(x, y, r - ctx.lineWidth / 2, 0, 2 * Math.PI)
    ctx.stroke()
    ctx.restore()
    return
  }
  if (dark) {
    // Light from within: a core almost white, its colour around it, deeper toward the edge, and a crisp bright rim.
    const body = ctx.createRadialGradient(x - r * 0.1, y - r * 0.14, 0, x, y, r)
    body.addColorStop(0, css(seen(mix(colour, WHITE, 0.86))))
    body.addColorStop(0.2, css(seen(mix(colour, WHITE, 0.58))))
    body.addColorStop(0.5, css(seen(mix(colour, WHITE, 0.1))))
    body.addColorStop(0.8, css(seen(scaled(colour, 0.84))))
    body.addColorStop(1, css(seen(scaled(colour, 0.68))))
    disc(body)
  } else {
    // Glass: clear at the top where the light enters, its colour full and deeper below, and a thin light at the bottom.
    const body = ctx.createLinearGradient(x - r * 0.4, y - r, x + r * 0.4, y + r)
    body.addColorStop(0, css(seen(mix(colour, WHITE, 0.22))))
    body.addColorStop(0.36, css(seen(colour)))
    body.addColorStop(0.74, css(seen(scaled(colour, 0.86))))
    body.addColorStop(1, css(seen(colour)))
    disc(body)
    const caught = ctx.createRadialGradient(x + r * 0.2, y + r * 0.98, 0, x + r * 0.2, y + r * 0.98, r * 0.6)
    caught.addColorStop(0, css(WHITE, 0.42 * s))
    caught.addColorStop(1, css(WHITE, 0))
    disc(caught)
    const lens = ctx.createRadialGradient(x - r * 0.2, y - r * 0.52, 0, x - r * 0.2, y - r * 0.52, r * 0.62)
    lens.addColorStop(0, css(WHITE, 0.72 * s))
    lens.addColorStop(0.45, css(WHITE, 0.26 * s))
    lens.addColorStop(1, css(WHITE, 0))
    disc(lens)
  }
  // The rim: one thin line, brighter where the light falls.
  const line = Math.max(0.7, r * 0.045)
  const rim = ctx.createLinearGradient(x - r * 0.6, y - r, x + r * 0.6, y + r)
  const bright = dark ? mix(colour, WHITE, 0.72) : scaled(colour, 0.82)
  rim.addColorStop(0, css(seen(bright), dark ? 0.95 : 0.85))
  rim.addColorStop(0.55, css(seen(dark ? colour : bright), dark ? 0.55 : 0.6))
  rim.addColorStop(1, css(seen(dark ? mix(colour, WHITE, 0.4) : bright), dark ? 0.75 : 0.85))
  ctx.lineWidth = line
  ctx.strokeStyle = rim
  ctx.beginPath()
  ctx.arc(x, y, r - line / 2, 0, 2 * Math.PI)
  ctx.stroke()
  ctx.restore()
}

// The space the cloud floats in: a little lighter in the middle, falling away to the edges. Half as many points as the
// canvas and a grain of one shade, so that no bands show. Null where there are no pixels to write.
export function backdrop(make: MakeSheet, w: number, h: number, ground: Rgb): Sheet | null {
  const W = Math.max(1, Math.round(w / 2))
  const H = Math.max(1, Math.round(h / 2))
  const sheet = make(W, H)
  const ctx = sheet.getContext('2d') as Ctx
  const img = ctx?.createImageData?.(W, H)
  if (!img?.data) return null
  const dark = isDark(ground)
  const middle: Rgb = dark ? [21, 29, 50] : [255, 255, 255]
  const edge: Rgb = dark ? [6, 8, 14] : [240, 244, 250]
  let seed = 48291
  const { data } = img
  for (let y = 0, k = 0; y < H; y++)
    for (let x = 0; x < W; x++, k += 4) {
      const d = Math.min(1, Math.hypot((x / W - 0.5) / 0.62, (y / H - 0.52) / 0.66))
      const t = d * d * (3 - 2 * d)
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
      const grain = seed / 0x7fffffff
      for (let c = 0; c < 3; c++)
        data[k + c] = Math.floor(
          (middle[c] as number) + ((edge[c] as number) - (middle[c] as number)) * t + grain,
        )
      data[k + 3] = 255
    }
  ctx.putImageData(img, 0, 0)
  return sheet
}
