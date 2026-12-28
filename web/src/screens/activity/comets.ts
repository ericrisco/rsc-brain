// The light of what has just happened (spec activity-live): a point runs along its ribbon, from who did it to where, and
// the end it reaches beats once. Drawn on a canvas over the ribbons, only while there is something to draw. Several at
// once on one ribbon are one light, larger, with how many. With reduced motion there is none.
export type Flight = { x: number; y0: number; y1: number; n: number; slot: number; land: () => void }

const FLIGHT_MS = 1_250
const APART_MS = 110
// As many as can be followed; what is over it is in the numbers.
export const MOST = 14
const TAIL = 24
const STEP = 0.01

export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)
// The middle line of a ribbon: the same curve as its edges (pathOf in Flow.tsx).
const point = (f: Flight, t: number) => {
  const u = 1 - t
  const bend = 3 * u * u * t * 0.5 + 3 * u * t * t * 0.5 + t * t * t
  return { x: f.x * bend, y: f.y0 * (u * u * u + 3 * u * u * t) + f.y1 * (3 * u * t * t + t * t * t) }
}

export function sky(canvas: HTMLCanvasElement) {
  let flying: (Flight & { start: number; landed: boolean })[] = []
  let frame = 0
  const size = { w: 0, h: 0 }
  const fit = () => {
    const ratio = Math.min(2, devicePixelRatio || 1)
    size.w = canvas.clientWidth
    size.h = canvas.clientHeight
    canvas.width = Math.round(size.w * ratio)
    canvas.height = Math.round(size.h * ratio)
    canvas.getContext('2d')?.setTransform(ratio, 0, 0, ratio, 0, 0)
  }
  // A canvas given back after the browser lost it has forgotten its scale.
  canvas.addEventListener('contextrestored', () => {
    size.w = 0
  })
  const draw = (now: number) => {
    const g = canvas.getContext('2d')
    if (!g) return
    if (canvas.clientWidth !== size.w || canvas.clientHeight !== size.h) fit()
    const style = getComputedStyle(canvas)
    const core = style.getPropertyValue('--comet-core').trim() || '#fff'
    const ink = style.getPropertyValue('--text').trim() || '#fff'
    g.clearRect(0, 0, size.w, size.h)
    for (const f of flying) {
      const t = (now - f.start) / FLIGHT_MS
      if (t < 0) continue
      if (t >= 1) {
        if (!f.landed) {
          f.landed = true
          f.land()
        }
        continue
      }
      const colour = style.getPropertyValue(`--viz-${f.slot}`).trim()
      const r = 4 + Math.min(4, Math.log2(1 + f.n) * 0.9)
      const fade = Math.min(1, t * 8, (1 - t) * 8)
      // The tail, from its faint end to the light.
      g.strokeStyle = colour
      for (let i = TAIL; i >= 1; i--) {
        const from = t - i * STEP
        if (from + STEP <= 0) continue
        const a = point(f, ease(Math.max(0, from)))
        const b = point(f, ease(from + STEP))
        const near = 1 - (i - 1) / TAIL
        g.globalAlpha = fade * near * 0.8
        g.lineWidth = r * 2 * (0.25 + 0.75 * near)
        g.beginPath()
        g.moveTo(a.x, a.y)
        g.lineTo(b.x, b.y)
        g.stroke()
      }
      const p = point(f, ease(t))
      // Around it, a pale disc of its colour: flat, as everything here.
      g.globalAlpha = fade * 0.25
      g.fillStyle = colour
      g.beginPath()
      g.arc(p.x, p.y, r * 2.4, 0, Math.PI * 2)
      g.fill()
      g.globalAlpha = fade
      g.fillStyle = colour
      g.beginPath()
      g.arc(p.x, p.y, r + 1, 0, Math.PI * 2)
      g.fill()
      g.fillStyle = core
      g.beginPath()
      g.arc(p.x, p.y, r * 0.6, 0, Math.PI * 2)
      g.fill()
      if (f.n > 1) {
        g.fillStyle = ink
        g.font = `600 14px ${style.fontFamily}`
        g.textAlign = 'center'
        g.fillText(`+${f.n}`, p.x, p.y - r - 9)
      }
    }
    flying = flying.filter((f) => !f.landed)
    if (flying.length) frame = requestAnimationFrame(draw)
    else {
      frame = 0
      g.clearRect(0, 0, size.w, size.h)
    }
  }
  return {
    launch(list: Flight[]) {
      const now = performance.now()
      const most = [...list].sort((a, b) => b.n - a.n).slice(0, MOST)
      flying.push(...most.map((f, i) => ({ ...f, start: now + i * APART_MS, landed: false })))
      if (!frame && flying.length) frame = requestAnimationFrame(draw)
    },
    stop() {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
      flying = []
    },
  }
}
