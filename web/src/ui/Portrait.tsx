// The portrait of a brain (spec home-brains), drawn as SVG from its areas (lib/portrait.ts). It is decoration: all it
// says is in words on its card. Its stars are spread over three drawings laid one on another, each a single thing for
// the browser to move, so it breathes without being drawn again; out of view it holds still, and with reduced motion
// it never moves.
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useMemo } from 'preact/hooks'
import type { HomeBrain } from '../lib/home.ts'
import {
  dots,
  layout,
  type Name,
  newborn,
  PORTRAIT_H,
  PORTRAIT_W,
  type Star,
  type State,
} from '../lib/portrait.ts'
import { T } from '../text.ts'

const LAYERS = [0, 1, 2]
const STATES: State[] = ['old', 'stale', 'current']
const VIEW = `0 0 ${PORTRAIT_W} ${PORTRAIT_H}`

export const usePortrait = (h: HomeBrain | undefined) =>
  useMemo(() => (h?.areas.length ? layout(h.slug, h.areas, h.between) : null), [h])

const spokes = (stars: readonly Star[], state: State) =>
  stars
    .flatMap((s) =>
      s.pages
        .filter((p) => p.state === state)
        .map((p) => `M${s.x.toFixed(1)} ${s.y.toFixed(1)}L${p.x.toFixed(1)} ${p.y.toFixed(1)}`),
    )
    .join('')

// Its stars and lines, drawn once: pointing at an area never draws them again.
function Sky({ p }: { p: NonNullable<ReturnType<typeof usePortrait>> }) {
  return useMemo(
    () => (
      <>
        <svg class="lines" viewBox={VIEW} aria-hidden="true">
          {p.lines.map((l) => (
            <path
              key={l.path}
              d={l.path}
              pathLength={1}
              style={{
                strokeWidth: `${(0.8 + l.weight * 1.6).toFixed(2)}px`,
                opacity: 0.35 + l.weight * 0.5,
              }}
            />
          ))}
        </svg>
        {LAYERS.map((n) => {
          const stars = p.stars.filter((_, i) => i % LAYERS.length === n)
          return (
            <svg key={n} class={`stars layer-${n}`} viewBox={VIEW} aria-hidden="true">
              {STATES.map((s) => (
                <g key={s} class={s}>
                  <path class="spokes" d={spokes(stars, s)} />
                  <path
                    class="pages"
                    d={dots(
                      stars.flatMap((x) => x.pages).filter((x) => x.state === s),
                      1.7,
                    )}
                  />
                </g>
              ))}
              {stars.map((s) => (
                <g key={`${s.x}:${s.y}`} class={s.state}>
                  <circle class="halo" cx={s.x} cy={s.y} r={s.core * 1.9} />
                  <circle class="core" cx={s.x} cy={s.y} r={s.core} />
                </g>
              ))}
            </svg>
          )
        })}
      </>
    ),
    [p],
  )
}

export function Newborn({ slug }: { slug: string }) {
  const n = useMemo(() => newborn(slug), [slug])
  return (
    <svg class="stars newborn" viewBox={VIEW} aria-hidden="true">
      {n.orbits.map((r) => (
        <circle key={r} class="orbit" cx={PORTRAIT_W / 2} cy={PORTRAIT_H / 2} r={r} />
      ))}
      <path class="seeds" d={dots(n.seeds, 3)} />
      <g class="current">
        <circle class="halo" cx={PORTRAIT_W / 2} cy={PORTRAIT_H / 2} r={19} />
        <circle class="core" cx={PORTRAIT_W / 2} cy={PORTRAIT_H / 2} r={9} />
      </g>
    </svg>
  )
}

// What is out of view does not move.
function useStillAway(box: RefObject<HTMLElement>) {
  useEffect(() => {
    const el = box.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const o = new IntersectionObserver((seen) => {
      el.toggleAttribute('data-away', !seen.at(-1)?.isIntersecting)
    })
    o.observe(el)
    return () => o.disconnect()
  }, [])
}

export function Portrait({
  box,
  home,
  portrait,
  bright,
  names,
  near,
  children,
}: {
  box: RefObject<HTMLDivElement>
  // Undefined while it is on its way.
  home: HomeBrain | undefined
  portrait: ReturnType<typeof usePortrait>
  bright: number
  names: Name[]
  near: number | null
  children?: ComponentChildren
}) {
  useStillAway(box)
  const pointed = near === null ? undefined : portrait?.stars[near]
  return (
    <div class="portrait" data-bright={bright}>
      <div class="sky" ref={box}>
        {portrait ? <Sky p={portrait} /> : home ? <Newborn slug={home.slug} /> : null}
        {portrait && home ? (
          <div class="names" aria-hidden="true">
            {pointed ? (
              <span
                class="ring"
                style={{
                  left: `${(pointed.x / PORTRAIT_W) * 100}%`,
                  top: `${(pointed.y / PORTRAIT_H) * 100}%`,
                  width: `${((pointed.r * 2 + 8) / PORTRAIT_W) * 100}%`,
                }}
              />
            ) : null}
            {names.map((n) => {
              const a = home.areas[n.star]
              if (!a) return null
              return (
                <span
                  key={a.area}
                  class={`${n.over ? 'over' : ''} ${n.star === near ? 'near' : ''}`}
                  style={{ left: `${(n.x / PORTRAIT_W) * 100}%`, top: `${(n.y / PORTRAIT_H) * 100}%` }}
                >
                  <b>{a.title ?? a.area}</b>
                  {n.star === near ? <i>{T.home.areaPages(a.count)}</i> : null}
                </span>
              )
            })}
          </div>
        ) : null}
      </div>
      {children}
    </div>
  )
}
