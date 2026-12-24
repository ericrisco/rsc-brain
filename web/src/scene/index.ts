// The brain at the door: a canvas put into a place of the page, and what the page can tell it. It loads after the
// form, on the screens before a session only (shell/DoorScene.tsx imports it when it is time). It is decoration:
// whatever goes wrong here, the page keeps its plain ground and the form keeps working.
import { Activity } from './activity.ts'
import { decode, surface } from './anatomy.ts'
import folds from './brain.bin?url'
import type { Palette } from './colours.ts'
import { Drawing } from './draw.ts'
import { network, scatter } from './network.ts'
import { byProcessor, density, Pace, TIERS } from './pace.ts'
import { drawStill, readPalette } from './page.ts'
import { clearance } from './view.ts'

export type Scene = {
  canvas: HTMLCanvasElement
  // 'moving' can be stopped and started; 'still' is one picture (no WebGL, or the person asks for less motion).
  kind: 'webgl' | 'still'
  play(on: boolean): void
  // Starts a wave (the person writes their email). Nothing else on the form reaches the scene.
  spark(): void
  close(): void
}

const DOTS = 32_000
const HUBS = 120
// The moment of the still picture: waves on their way and a good side to the eye.
const STILL_AT = 9.4

const pause = () => new Promise<void>((r) => setTimeout(r))

// `stopped`: the machine is too slow for it to move, and from now on it is a still picture.
export async function openScene(host: HTMLElement, moving: boolean, stopped: () => void): Promise<Scene> {
  const answer = await fetch(folds)
  if (!answer.ok) throw new Error('the brain did not load')
  const data = decode(new Uint8Array(await answer.arrayBuffer()))
  // In steps, so a key pressed on the form meanwhile is answered between two of them.
  await pause()
  const body = surface(data)
  await pause()
  const dots = scatter(body, DOTS)
  await pause()
  const net = network({ ...dots, count: 6000 }, HUBS)
  await pause()

  const canvas = document.createElement('canvas')
  canvas.className = 'door-canvas'
  let colours: Palette = readPalette()
  // Without a graphics card the browser would draw it with the processor, a picture a second, and the form would
  // answer late: it says no to that, and gets one still picture instead.
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true,
  })
  const box = () => ({ width: Math.max(1, host.clientWidth), height: Math.max(1, host.clientHeight) })

  if (!gl) return plain()
  const name = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER
  if (byProcessor(String(gl.getParameter(name)))) {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return plain()
  }
  let drawing: Drawing
  try {
    drawing = new Drawing(gl, body, dots, net)
  } catch {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
    return plain()
  }

  // One picture, painted on a plain canvas.
  function plain(): Scene {
    const flat = document.createElement('canvas')
    flat.className = 'door-canvas'
    const paint = () => {
      const { width, height } = box()
      const k = density(TIERS[2] as (typeof TIERS)[number], devicePixelRatio, width, height)
      flat.width = Math.round(width * k)
      flat.height = Math.round(height * k)
      const c = flat.getContext('2d')
      if (c) drawStill(c, flat.width, flat.height, body, dots, readPalette(), clearance(width, height))
    }
    host.append(flat)
    paint()
    const stop = watch(paint)
    return {
      canvas: flat,
      kind: 'still',
      play() {},
      spark() {},
      close() {
        stop()
        flat.remove()
      },
    }
  }

  // The size of the place, and the mode of the page.
  function watch(changed: () => void): () => void {
    const size = new ResizeObserver(changed)
    size.observe(host)
    const mode = new MutationObserver(changed)
    mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      size.disconnect()
      mode.disconnect()
    }
  }

  const activity = new Activity(net)
  const pace = new Pace()
  // Its own clock: it stands still while the scene does.
  let time = 0
  for (; time < STILL_AT; time += 1 / 30) activity.step(time)
  let on = moving
  let still = false
  let closed = false
  let frame = 0
  let last = 0
  let drawn = 0
  const lean = { x: 0, y: 0 }
  const want = { x: 0, y: 0, on: 0 }
  const pointer = { x: 0, y: 0, on: 0 }

  function fit(): void {
    const { width, height } = box()
    const tier = TIERS[pace.tier] as (typeof TIERS)[number]
    const k = density(tier, devicePixelRatio, width, height)
    const w = Math.max(2, Math.round(width * k))
    const h = Math.max(2, Math.round(height * k))
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w
      canvas.height = h
    }
    drawing.size(w, h, tier)
    canvas.dataset.tier = String(pace.tier)
  }
  function paint(): void {
    if (closed || gl?.isContextLost()) return
    fit()
    drawing.draw({ time, lean, pointer, clear: clearance(box().width, box().height) }, activity, colours)
  }
  function tick(now: number): void {
    frame = 0
    if (closed || !on || document.hidden) return
    frame = requestAnimationFrame(tick)
    const tier = TIERS[pace.tier] as (typeof TIERS)[number]
    if (now - drawn < tier.every) return
    const took = now - last
    last = now
    drawn = now
    if (took > 0) pace.took(took)
    if (pace.stopped) {
      on = false
      still = true
      stopped()
      return
    }
    // After a pause, or on a slow machine, the time goes on in small steps.
    const dt = Math.min(0.1, Math.max(0, took / 1000))
    time += dt
    activity.step(time)
    const ease = 1 - Math.exp(-dt * 3.2)
    lean.x += (want.x - lean.x) * ease
    lean.y += (want.y - lean.y) * ease
    pointer.on += (want.on - pointer.on) * ease
    paint()
  }
  function run(): void {
    if (!frame && on && !closed && !document.hidden) {
      last = performance.now()
      frame = requestAnimationFrame(tick)
    }
  }
  const moved = (e: PointerEvent) => {
    if (e.pointerType === 'touch') return
    const r = canvas.getBoundingClientRect()
    want.x = Math.max(-1, Math.min(1, ((e.clientX - r.left) / r.width) * 2 - 1))
    want.y = Math.max(-1, Math.min(1, ((e.clientY - r.top) / r.height) * 2 - 1))
    const inside = e.clientX < r.right && e.clientX >= r.left && e.clientY < r.bottom && e.clientY >= r.top
    want.on = inside ? 1 : 0
    if (inside) {
      pointer.x = want.x
      pointer.y = -want.y
    }
  }
  const away = () => {
    want.x = want.y = want.on = 0
  }
  const shown = () => run()
  const lost = (e: Event) => {
    // The graphics went away (a driver that restarts): the plain ground stays, without a hole.
    e.preventDefault()
    on = false
    canvas.remove()
  }
  addEventListener('pointermove', moved, { passive: true })
  document.documentElement.addEventListener('pointerleave', away)
  document.addEventListener('visibilitychange', shown)
  canvas.addEventListener('webglcontextlost', lost)

  host.append(canvas)
  const stop = watch(() => {
    colours = readPalette()
    paint()
  })
  paint()
  run()
  return {
    canvas,
    kind: 'webgl',
    play(next) {
      on = next && !still
      if (on) run()
      else if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
    },
    spark() {
      if (!on || closed) return
      if (activity.spark(time, 0.9) >= 0)
        canvas.dataset.sparks = String(Number(canvas.dataset.sparks ?? 0) + 1)
    },
    close() {
      if (closed) return
      closed = true
      if (frame) cancelAnimationFrame(frame)
      stop()
      removeEventListener('pointermove', moved)
      document.documentElement.removeEventListener('pointerleave', away)
      document.removeEventListener('visibilitychange', shown)
      canvas.removeEventListener('webglcontextlost', lost)
      drawing.close()
      canvas.remove()
    },
  }
}
