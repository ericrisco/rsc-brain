// The brain at the door: a canvas put into a place of the page, and what the page can tell it. It loads after the
// form, on the screens before a session only (shell/DoorScene.tsx imports it when it is time). It is decoration:
// whatever goes wrong here, the page keeps its plain ground and the form keeps working.
import { Activity } from './activity.ts'
import folds from './brain.bin?url'
import { Drawing } from './draw.ts'
import { byProcessor, changes, density, Pace, TIERS } from './pace.ts'
import { drawStill, readPalette } from './page.ts'
import type { Answer, Ask, Brain, Painting } from './prepare.ts'
import { clearance } from './view.ts'

export type Scene = {
  // 'webgl' can be stopped and started; 'still' is one picture: no graphics card, or one that went away.
  readonly kind: 'webgl' | 'still'
  play(on: boolean): void
  // Starts a wave (the person writes their email). Nothing else on the form reaches the scene.
  spark(): void
  close(): void
}

// The moment of the still picture: waves on their way and a good side to the eye.
const STILL_AT = 9.4
// A window being dragged wider asks for one painting at the end, not for one at each step.
const REST = 150

// A worker that has not answered by now never will.
const PATIENCE = 30_000

type Without<T, K extends string> = T extends unknown ? Omit<T, K> : never

// The worker, asked one thing at a time or several: each answer finds its question.
function helper() {
  const worker = new Worker(new URL('./prepare.ts', import.meta.url), { type: 'module' })
  const waiting = new Map<number, { yes: (v: Brain | Painting) => void; no: (e: Error) => void }>()
  let next = 0
  let over: Error | null = null
  const end = (why: string) => {
    if (over) return
    over = new Error(why)
    worker.terminate()
    for (const w of waiting.values()) w.no(over)
    waiting.clear()
  }
  worker.onmessage = ({ data }: MessageEvent<Answer>) => {
    const w = waiting.get(data.id)
    waiting.delete(data.id)
    if (data.ok) w?.yes(data.value)
    else w?.no(new Error(data.why))
  }
  worker.onerror = (e) => {
    e.preventDefault()
    end('the worker of the brain did not start')
  }
  return {
    ask<T extends Brain | Painting>(q: Without<Ask, 'id'>, move: Transferable[] = []): Promise<T> {
      const id = next++
      const answered = new Promise<T>((yes, no) => {
        if (over) return no(over)
        waiting.set(id, { yes: yes as (v: Brain | Painting) => void, no })
        worker.postMessage({ ...q, id }, move)
      })
      const late = setTimeout(() => end('the worker of the brain does not answer'), PATIENCE)
      return answered.finally(() => clearTimeout(late))
    },
    end: () => end('the scene is closed'),
  }
}

// `stopped`: it cannot move here (the machine is too slow, or its graphics went away), and from now on it is a
// still picture. `left`: the person went elsewhere, maybe before it was ready.
export async function openScene(
  host: HTMLElement,
  moving: boolean,
  stopped: () => void,
  left: AbortSignal,
): Promise<Scene> {
  const answer = await fetch(folds, { signal: left })
  if (!answer.ok) throw new Error('the brain did not load')
  const bytes = await answer.arrayBuffer()
  left.throwIfAborted()
  const work = helper()
  left.addEventListener('abort', work.end, { once: true })
  try {
    const brain = await work.ask<Brain>({ ask: 'brain', bytes }, [bytes])
    return await show(host, moving, stopped, brain, work)
  } catch (e) {
    work.end()
    throw e
  }
}

async function show(
  host: HTMLElement,
  moving: boolean,
  stopped: () => void,
  brain: Brain,
  work: ReturnType<typeof helper>,
): Promise<Scene> {
  const box = () => ({ width: host.clientWidth, height: host.clientHeight })

  // The size of the place, and the mode of the page: `changed` is called once they are different from what was
  // there when the watch began, and at rest for `rest` ms.
  function watch(changed: () => void, rest: number): () => void {
    const fresh = changes()
    const now = () =>
      fresh({ ...box(), device: devicePixelRatio, theme: document.documentElement.dataset.theme })
    now()
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (now()) changed()
      }, rest)
    }
    const size = new ResizeObserver(look)
    size.observe(host)
    const mode = new MutationObserver(look)
    mode.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => {
      clearTimeout(timer)
      size.disconnect()
      mode.disconnect()
    }
  }

  // One picture, painted on a plain canvas; what comes back takes it away.
  async function plain(): Promise<() => void> {
    const flat = document.createElement('canvas')
    flat.className = 'door-canvas'
    let gone = false
    let turn = 0
    const paint = async () => {
      const mine = ++turn
      const { width, height } = box()
      if (width < 1 || height < 1) return
      const k = density(TIERS[2] as (typeof TIERS)[number], devicePixelRatio, width, height)
      const w = Math.max(1, Math.round(width * k))
      const h = Math.max(1, Math.round(height * k))
      const colours = readPalette()
      const painting = await work.ask<Painting>({
        ask: 'still',
        width: w,
        height: h,
        colours,
        clear: clearance(height),
      })
      if (gone || mine !== turn) return
      flat.width = w
      flat.height = h
      const c = flat.getContext('2d')
      if (c) drawStill(c, w, h, painting, colours)
      flat.dataset.paints = String(Number(flat.dataset.paints ?? 0) + 1)
      if (!flat.isConnected) host.append(flat)
    }
    // The last picture stays when a new one cannot be made.
    const stop = watch(() => void paint().catch(() => {}), REST)
    try {
      await paint()
    } catch (e) {
      stop()
      throw e
    }
    return () => {
      gone = true
      stop()
      flat.remove()
    }
  }

  const canvas = document.createElement('canvas')
  canvas.className = 'door-canvas'
  // Without a graphics card the browser would draw it with the processor, a picture a second, and the form would
  // answer late: it says no to that, and gets one still picture instead.
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'high-performance',
    failIfMajorPerformanceCaveat: true,
  })
  const drawing = gl ? begin(gl) : null
  if (!gl || !drawing) {
    const remove = await plain()
    return {
      kind: 'still',
      play() {},
      spark() {},
      close() {
        remove()
        work.end()
      },
    }
  }

  function begin(gl: WebGL2RenderingContext): Drawing | null {
    const name = gl.getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER
    try {
      if (!byProcessor(String(gl.getParameter(name)))) return new Drawing(gl, brain)
    } catch {
      // A card that cannot draw it: the still picture.
    }
    if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context')?.loseContext()
    return null
  }

  const art = drawing
  let colours = readPalette()
  const activity = new Activity(brain.net)
  const pace = new Pace()
  // Its own clock: it stands still while the scene does.
  let time = 0
  for (; time < STILL_AT; time += 1 / 30) activity.step(time)
  let on = moving
  let still = false
  let closed = false
  // Its graphics went away: nothing of it may be used again.
  let dead = false
  let removeStill = () => {}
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
    art.size(w, h, tier)
    canvas.dataset.tier = String(pace.tier)
  }
  function paint(): void {
    const { width, height } = box()
    // A short window leaves it no place.
    if (closed || dead || width < 1 || height < 1) return
    fit()
    art.draw({ time, lean, pointer, clear: clearance(height) }, activity, colours)
  }
  function tick(now: number): void {
    frame = 0
    if (closed || dead || !on || document.hidden || !placed()) return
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
  const placed = () => host.clientWidth > 0 && host.clientHeight > 0
  function run(): void {
    if (placed() && !frame && on && !closed && !dead && !document.hidden) {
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
  // The graphics went away (a driver that starts again, a tab with too many scenes): the still picture takes its
  // place, and the page is told, so it offers no button that does nothing. They are not asked back.
  const lost = () => {
    if (closed || dead) return
    dead = still = true
    on = false
    if (frame) cancelAnimationFrame(frame)
    frame = 0
    unlisten()
    // At once: a canvas without its graphics is a white hole. The plain ground shows until the picture is ready.
    canvas.remove()
    stopped()
    plain().then(
      (remove) => {
        removeStill = remove
        if (closed) remove()
      },
      // Not even that: the plain ground stays.
      () => {},
    )
  }
  // A window made too short takes its place away, and it rests; with its place back, it goes on.
  const place = new ResizeObserver(() => run())
  place.observe(host)
  const unlisten = () => {
    stop()
    place.disconnect()
    removeEventListener('pointermove', moved)
    document.documentElement.removeEventListener('pointerleave', away)
    document.removeEventListener('visibilitychange', shown)
    canvas.removeEventListener('webglcontextlost', lost)
  }
  addEventListener('pointermove', moved, { passive: true })
  document.documentElement.addEventListener('pointerleave', away)
  document.addEventListener('visibilitychange', shown)
  canvas.addEventListener('webglcontextlost', lost)

  host.append(canvas)
  const stop = watch(() => {
    colours = readPalette()
    paint()
  }, 0)
  paint()
  run()
  return {
    get kind(): Scene['kind'] {
      return still ? 'still' : 'webgl'
    },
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
      unlisten()
      removeStill()
      work.end()
      art.close()
      canvas.remove()
    },
  }
}
