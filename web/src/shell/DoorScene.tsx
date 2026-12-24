// The left side of the doors: the place of the living brain, a sentence, and the button that stops it. The scene
// comes in a file of its own, asked for once the form is there and the browser has nothing better to do; until
// then, and if it never comes, the place shows its plain ground (styles/app.css), with the same size.
import { signal } from '@preact/signals'
import { useEffect, useRef } from 'preact/hooks'
import { moves, paused, setPaused, wakes } from '../lib/doorScene.ts'
import type { Scene } from '../scene/index.ts'
import { T } from '../text.ts'
import { Icon } from '../ui/icons.tsx'

const lessMotion = signal(false)
const kind = signal<Scene['kind'] | null>(null)

// One scene for all the doors: it goes from one to the next without starting again, and its graphics are given
// back shortly after the last one is left.
let place: HTMLDivElement | null = null
let scene: Scene | null = null
let asked = false
// Ends what is under way when the person leaves.
let left = new AbortController()
let leaving: ReturnType<typeof setTimeout> | undefined
const GRACE = 400

const idle = (then: () => void) =>
  typeof requestIdleCallback === 'function'
    ? requestIdleCallback(then, { timeout: 1500 })
    : setTimeout(then, 200)

function enter(host: HTMLElement): void {
  clearTimeout(leaving)
  if (!place) {
    place = document.createElement('div')
    place.className = 'door-place'
  }
  host.append(place)
  if (asked) return
  asked = true
  const mine = place
  // A window too short and narrow gives it no place (styles/app.css): nothing is loaded until it does.
  const look = new ResizeObserver(() => {
    if (mine.clientWidth < 1 || mine.clientHeight < 1) return
    look.disconnect()
    idle(() => void open(mine))
  })
  look.observe(mine)
  left.signal.addEventListener('abort', () => look.disconnect())
}

async function open(mine: HTMLDivElement): Promise<void> {
  if (place !== mine) return
  const { signal: gone } = left
  try {
    const { openScene } = await import('../scene/index.ts')
    const opened = await openScene(
      mine,
      moves(paused.value, lessMotion.value),
      () => {
        kind.value = 'still'
      },
      gone,
    )
    // The person left meanwhile.
    if (place !== mine) return opened.close()
    scene = opened
    scene.play(moves(paused.value, lessMotion.value))
    kind.value = opened.kind
  } catch {
    // Decoration that did not load: the plain ground stays.
  }
}

function leave(): void {
  clearTimeout(leaving)
  leaving = setTimeout(() => {
    left.abort()
    left = new AbortController()
    scene?.close()
    place?.remove()
    scene = null
    place = null
    asked = false
    kind.value = null
  }, GRACE)
}

export function DoorScene() {
  const host = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const media = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
    const follow = () => {
      lessMotion.value = media?.matches === true
    }
    const typed = (e: Event) => {
      if (wakes(e.target as HTMLInputElement | null)) scene?.spark()
    }
    follow()
    media?.addEventListener('change', follow)
    document.addEventListener('input', typed)
    if (host.current) enter(host.current)
    return () => {
      media?.removeEventListener('change', follow)
      document.removeEventListener('input', typed)
      leave()
    }
  }, [])
  const on = moves(paused.value, lessMotion.value)
  useEffect(() => scene?.play(on), [on])
  return (
    <aside class="door-stage" aria-label={T.door.about}>
      <div class="door-scene" ref={host} aria-hidden="true" />
      <p class="door-words">{T.door.words}</p>
      {kind.value === 'webgl' && !lessMotion.value ? (
        <button type="button" class="door-pause" onClick={() => setPaused(!paused.value)}>
          <Icon name={paused.value ? 'play' : 'pause'} size={18} />
          <span class="sr-only">{paused.value ? T.door.play : T.door.pause}</span>
        </button>
      ) : null}
    </aside>
  )
}
