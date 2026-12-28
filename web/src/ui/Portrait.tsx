// The portrait of a brain (spec home-brains): a canvas that ui/sky.ts paints. It is decoration: all it says is in words
// on its card. The names of its areas are words of the page over it, which follow their stars.
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef } from 'preact/hooks'
import type { HomeBrain } from '../lib/home.ts'
import { mode } from '../lib/mode.ts'
import { layout, type Name, type Portrait as Shape } from '../lib/portrait.ts'
import { T } from '../text.ts'
import { type Shown, Sky } from './sky.ts'

// The same areas and links are the same portrait: asked for again every half minute, it is not made again.
export function usePortrait(h: HomeBrain | undefined): Shape | null {
  const key = h?.areas.length ? JSON.stringify([h.slug, h.areas, h.between]) : ''
  return useMemo(() => (h && key ? layout(h.slug, h.areas, h.between) : null), [key])
}

function useSky(sky: RefObject<Sky>, shown: Shown | null, onSize?: () => void) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const sized = useRef(onSize)
  sized.current = onSize
  useLayoutEffect(() => {
    if (!canvas.current) return
    const s = new Sky(canvas.current, () => sized.current?.())
    sky.current = s
    return () => {
      s.stop()
      sky.current = null
    }
  }, [])
  // The mode of the web may change while it is on screen.
  const look = mode.value
  useLayoutEffect(() => sky.current?.dress(look), [look])
  useLayoutEffect(() => {
    if (shown) sky.current?.show(shown)
  }, [shown?.slug, shown?.portrait, shown?.uses, shown?.bright])
  return canvas
}

export function Newborn({ slug }: { slug: string }) {
  const sky = useRef<Sky>(null)
  const canvas = useSky(sky, { slug, portrait: null, uses: 0, bright: 1 })
  return <canvas ref={canvas} />
}

export function Portrait({
  sky,
  home,
  portrait,
  uses,
  bright,
  names,
  near,
  onSize,
  children,
}: {
  sky: RefObject<Sky>
  // Undefined while it is on its way.
  home: HomeBrain | undefined
  portrait: Shape | null
  uses: number
  bright: number
  names: Name[]
  near: number | null
  onSize: () => void
  children?: ComponentChildren
}) {
  const canvas = useSky(sky, home ? { slug: home.slug, portrait, uses, bright } : null, onSize)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const els = [...(box.current?.children ?? [])] as HTMLElement[]
    sky.current?.point(near)
    sky.current?.setNames(names.flatMap((name, i) => (els[i] ? [{ el: els[i], name }] : [])))
  }, [names, near])
  return (
    <div class="portrait">
      <div class="sky" aria-hidden="true">
        <canvas ref={canvas} />
        <div class="names" ref={box}>
          {names.map((n) => {
            const a = home?.areas[n.star]
            return a ? (
              <span key={a.area} class={n.star === near ? 'near' : undefined}>
                <b>{a.title ?? a.area}</b>
                {n.star === near ? <i>{T.home.areaPages(a.count)}</i> : null}
              </span>
            ) : null
          })}
        </div>
      </div>
      {children}
    </div>
  )
}
