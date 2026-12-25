// What a portrait is painted with (spec home-brains): bodies and the light around them, painted once on small sheets and
// stamped from there. In the dark, a luminous core whose glow adds up with those near it; in the light, clear coloured
// glass over a soft shadow of its colour; with more contrast, plain discs with an edge, on either ground. Distance takes light away, never
// the hue: the colours are those of the state of a page everywhere.
import type { State } from '../lib/portrait.ts'

export type Rgb = [number, number, number]
function rgbOf(colour: string): Rgb {
  const hex = /^#([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(colour.trim())?.[1]
  if (!hex) return [136, 136, 136]
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as Rgb
}
export const mix = (a: Rgb, b: Rgb, t: number): Rgb => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
]
export const css = (c: Rgb, alpha = 1) =>
  `rgba(${Math.round(c[0])}, ${Math.round(c[1])}, ${Math.round(c[2])}, ${alpha})`
export const WHITE: Rgb = [255, 255, 255]
export const BLACK: Rgb = [0, 0, 0]

export type Look = 'dark' | 'light' | 'contrast' | 'contrast-dark'
const DEPTHS = 7
// The radii the bodies are painted at, in device pixels.
const SIZES = [7, 18, 56]
const GLOW = 64
const ROOM = 1.1

type Ctx = CanvasRenderingContext2D
function sheet(w: number, h: number): { canvas: HTMLCanvasElement; ctx: Ctx } {
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  return { canvas, ctx: canvas.getContext('2d') as Ctx }
}

export class Lights {
  readonly look: Look
  readonly contrast: boolean
  readonly ground: Rgb
  readonly text: Rgb
  readonly colours: Record<State, Rgb>
  private readonly bodies = new Map<string, HTMLCanvasElement>()
  private readonly glows = new Map<string, HTMLCanvasElement>()
  private readonly spaces = new Map<string, HTMLCanvasElement>()

  constructor(look: Look, token: (name: string) => string) {
    this.look = look
    this.contrast = look === 'contrast' || look === 'contrast-dark'
    this.ground = rgbOf(token('--ground'))
    this.text = rgbOf(token('--text'))
    // In high contrast a state is never a pale one.
    const contrast = this.contrast
    this.colours = {
      current: rgbOf(token('--viz-1')),
      stale: rgbOf(token(contrast ? '--viz-2' : '--viz-stale')),
      old: rgbOf(token(contrast ? '--text' : '--viz-old')),
    }
  }

  // A body of radius r (canvas units, `px` device pixels to one), `near` from 0 to 1.
  body(ctx: Ctx, state: State, near: number, x: number, y: number, r: number, px: number): void {
    const k = r * px > 20 ? 2 : r * px > 8 ? 1 : 0
    const depth = Math.round(near * (DEPTHS - 1))
    const key = `${state}${depth}/${k}`
    let s = this.bodies.get(key)
    if (!s) {
      s = this.paint(this.colours[state], depth / (DEPTHS - 1), SIZES[k] as number, state === 'old')
      this.bodies.set(key, s)
    }
    const w = r * ROOM
    ctx.drawImage(s, x - w, y - w, 2 * w, 2 * w)
  }

  // The light around a body, out to `r`; in the light theme, its shadow.
  glow(ctx: Ctx, of: State | 'white', x: number, y: number, r: number): void {
    let s = this.glows.get(of)
    if (!s) {
      const { canvas, ctx: g } = sheet(GLOW * 2, GLOW * 2)
      const c = of === 'white' ? WHITE : this.colours[of]
      const fall = g.createRadialGradient(GLOW, GLOW, 0, GLOW, GLOW, GLOW)
      const stops = [
        [0, 0.62],
        [0.18, 0.42],
        [0.36, 0.19],
        [0.58, 0.066],
        [0.8, 0.017],
        [1, 0],
      ] as const
      for (const [at, a] of stops) fall.addColorStop(at, css(c, a))
      g.fillStyle = fall
      g.fillRect(0, 0, GLOW * 2, GLOW * 2)
      s = canvas
      this.glows.set(of, s)
    }
    ctx.drawImage(s, x - r, y - r, 2 * r, 2 * r)
  }

  // The space they float in: a little lighter in the middle. A grain of one shade, so that no bands show.
  space(w: number, h: number): HTMLCanvasElement {
    const W = Math.max(1, Math.round(w / 2))
    const H = Math.max(1, Math.round(h / 2))
    const key = `${W}x${H}`
    const made = this.spaces.get(key)
    if (made) return made
    // Sizes change as a window is dragged: the old ones go.
    if (this.spaces.size > 6) this.spaces.clear()
    const { canvas, ctx } = sheet(W, H)
    const { look, contrast, ground } = this
    const middle: Rgb = contrast ? ground : look === 'dark' ? [24, 27, 30] : WHITE
    const edge: Rgb = contrast ? ground : look === 'dark' ? [7, 8, 9] : [236, 241, 245]
    const img = ctx.createImageData(W, H)
    let seed = 48291
    for (let y = 0, k = 0; y < H; y++)
      for (let x = 0; x < W; x++, k += 4) {
        const d = Math.min(1, Math.hypot((x / W - 0.5) / 0.6, (y / H - 0.5) / 0.68))
        const t = d * d * (3 - 2 * d)
        seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
        const grain = seed / 0x7fffffff
        for (let c = 0; c < 3; c++)
          img.data[k + c] = Math.floor(
            (middle[c] as number) + ((edge[c] as number) - (middle[c] as number)) * t + grain,
          )
        img.data[k + 3] = 255
      }
    ctx.putImageData(img, 0, 0)
    this.spaces.set(key, canvas)
    return canvas
  }

  private paint(colour: Rgb, near: number, r: number, quiet: boolean): HTMLCanvasElement {
    const half = Math.ceil(r * ROOM)
    const { canvas, ctx } = sheet(half * 2, half * 2)
    const m = r * ROOM
    ctx.scale(half / m, half / m)
    const { look, contrast, ground, text } = this
    const s = contrast ? 0.72 + 0.28 * near : look === 'dark' ? 0.5 + 0.5 * near : 0.42 + 0.58 * near
    const at = (c: Rgb) => css(mix(ground, c, s))
    const disc = (fill: CanvasGradient) => {
      ctx.fillStyle = fill
      ctx.beginPath()
      ctx.arc(m, m, r, 0, 2 * Math.PI)
      ctx.fill()
    }
    const edge = (style: string | CanvasGradient, width: number) => {
      ctx.lineWidth = width
      ctx.strokeStyle = style
      ctx.beginPath()
      ctx.arc(m, m, r - width / 2, 0, 2 * Math.PI)
      ctx.stroke()
    }
    if (contrast) {
      const body = ctx.createRadialGradient(m - r * 0.3, m - r * 0.35, 0, m, m, r)
      body.addColorStop(0, at(mix(colour, WHITE, 0.32)))
      body.addColorStop(0.65, at(colour))
      body.addColorStop(1, at(mix(colour, BLACK, 0.2)))
      disc(body)
      edge(css(text), Math.max(1, r * 0.09))
      return canvas
    }
    if (look === 'dark') {
      // Light from within: almost white at the core, its colour around it, deeper at the edge.
      const lit = quiet ? 0.55 : 0.9
      const body = ctx.createRadialGradient(m, m, 0, m, m, r)
      body.addColorStop(0, at(mix(colour, WHITE, lit)))
      body.addColorStop(0.16, at(mix(colour, WHITE, lit * 0.72)))
      body.addColorStop(0.42, at(mix(colour, WHITE, 0.2)))
      body.addColorStop(0.78, at(mix(colour, BLACK, 0.12)))
      body.addColorStop(1, at(mix(colour, BLACK, 0.42)))
      disc(body)
    } else {
      // Glass: clear where the light enters, full and deeper below, and the light it lets through at the bottom.
      const body = ctx.createLinearGradient(m - r * 0.4, m - r, m + r * 0.4, m + r)
      body.addColorStop(0, at(mix(colour, WHITE, 0.34)))
      body.addColorStop(0.4, at(colour))
      body.addColorStop(0.78, at(mix(colour, BLACK, 0.16)))
      body.addColorStop(1, at(mix(colour, WHITE, 0.08)))
      disc(body)
      const shines = [
        [0.18, 0.96, 0.66, 0.5],
        [-0.22, -0.5, 0.62, 0.85],
      ] as const
      for (const [x, y, wide, a] of shines) {
        const shine = ctx.createRadialGradient(m + r * x, m + r * y, 0, m + r * x, m + r * y, r * wide)
        shine.addColorStop(0, css(WHITE, a * s))
        shine.addColorStop(0.5, css(WHITE, a * 0.3 * s))
        shine.addColorStop(1, css(WHITE, 0))
        disc(shine)
      }
    }
    // The rim: one thin line, brighter where the light falls.
    const rim = ctx.createLinearGradient(m - r * 0.6, m - r, m + r * 0.6, m + r)
    const bright = look === 'dark' ? mix(colour, WHITE, 0.7) : mix(colour, BLACK, 0.2)
    rim.addColorStop(0, css(mix(ground, bright, s), 0.9))
    rim.addColorStop(0.55, css(mix(ground, colour, s), 0.5))
    rim.addColorStop(1, css(mix(ground, bright, s), 0.7))
    edge(rim, Math.max(0.8, r * 0.05))
    return canvas
  }
}
