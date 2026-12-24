// What the scene needs of the page itself: the colours in use, and a plain canvas to draw on.
import { type Palette, palette, type Rgb } from './colours.ts'
import type { Dots } from './network.ts'
import { marks } from './still.ts'

export function readPalette(): Palette {
  const root = document.documentElement
  const style = getComputedStyle(root)
  return palette(root.dataset.theme, (n) => style.getPropertyValue(n))
}

// The brain as one picture, for a browser without WebGL.
export function drawStill(
  c: CanvasRenderingContext2D,
  width: number,
  height: number,
  d: Dots,
  p: Palette,
  clear = 0,
): void {
  const css = (v: Rgb) => `rgb(${v.map((x) => Math.round(x * 255)).join(' ')})`
  // The same glow the moving scene has behind it, painted here: the sheet holds none.
  const glow = c.createRadialGradient(width / 2, height * 0.47, 0, width / 2, height * 0.47, height * 0.62)
  const middle = p.ground.map((v, i) => v + ((p.accent[i] as number) - v) * 0.15) as Rgb
  glow.addColorStop(0, css(p.look === 'contrast' ? p.ground : middle))
  glow.addColorStop(1, css(p.ground))
  c.fillStyle = glow
  c.fillRect(0, 0, width, height)
  const cold = p.look === 'contrast' ? p.ink : p.accent
  for (const m of marks(d, width, height, clear)) {
    const [r, g, b] = cold.map((v, i) => Math.round((v + ((p.hot[i] as number) - v) * m.warm) * 255)) as Rgb
    c.fillStyle = `rgb(${r} ${g} ${b} / ${Math.min(1, m.light + m.warm * 0.8).toFixed(2)})`
    c.beginPath()
    c.arc(m.x, m.y, Math.max(0.6, m.size), 0, Math.PI * 2)
    c.fill()
  }
}
