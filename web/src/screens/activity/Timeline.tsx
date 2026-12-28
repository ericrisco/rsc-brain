// The day in columns of a quarter of an hour (spec activity-live): what each kind was, the running quarter growing at the
// right. Dragged over, it chooses a stretch, and the rest of the page goes by it: from inside, the stretch moves; from an
// edge, it stretches; a click on it lets it go. The keyboard does the same.
import { useRef, useState } from 'preact/hooks'
import { labelled, ticks } from '../../lib/charts.ts'
import {
  type Counts,
  type Cut,
  columnsOf,
  countsBy,
  type Stretch as Hours,
  PULSE_KINDS,
  QUARTER_MS,
  slotOf,
  sum4,
  type View,
} from '../../lib/pulse.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { ChartCard, compact, useWidth } from '../../ui/charts.tsx'
import { clock, saidOf, shortDay } from './words.ts'

const AXIS = 26
const TOP = 10
const EDGE = 8

// The kinds, with how many of each: the legend of the page, and the way to see only one.
export function Kinds({ v, cut, choose }: { v: View; cut: Cut; choose: (kind: string) => void }) {
  const n = countsBy(v, cut)
  return (
    <fieldset class="act-kinds" aria-label={T.activity.kind}>
      {PULSE_KINDS.map((k) => (
        <button
          key={k}
          type="button"
          class="act-kind"
          aria-pressed={cut.kind === k ? 'true' : 'false'}
          onClick={() => choose(cut.kind === k ? '' : k)}
        >
          <span class={`swatch viz-${slotOf(k)}`} aria-hidden="true" />
          {T.activity.pulse.kinds[k]} <strong>{formatNumber(n[k])}</strong>
        </button>
      ))}
    </fieldset>
  )
}

const asCounts = (c: readonly number[]): Counts => ({
  reads: c[0] ?? 0,
  searches: c[1] ?? 0,
  writes: c[2] ?? 0,
  wiki: c[3] ?? 0,
})

type Stretch = Hours | null

export function Timeline({
  v,
  cut,
  title,
  live,
  show,
  choose,
  chooseKind,
}: {
  v: View
  cut: Cut
  title: string
  // The day is the running one: its last quarter is now.
  live: boolean
  // While it is dragged, and when it is let go.
  // `undefined`: it was let go of half way, and what was chosen before stands.
  show: (s: Stretch | undefined) => void
  // `more`: the same choice, stretched one more step with the keyboard.
  choose: (s: Stretch, more?: boolean) => void
  chooseKind: (kind: string) => void
}) {
  const t = T.activity.pulse
  const { box, width } = useWidth<HTMLElement>()
  // The quarter under the pointer or the keyboard, and the one a stretch is held from, by the instant they begin: the day
  // moves on under them.
  const [mark, setMark] = useState<number | null>(null)
  const [said, setSaid] = useState('')
  const [dragging, setDragging] = useState(false)
  const drag = useRef<{
    mode: 'new' | 'move'
    pressed: number
    anchor: number
    was: Stretch
    now: Stretch
    moved: boolean
  } | null>(null)
  const anchor = useRef<number | null>(null)
  const columns = columnsOf(v, cut)
  const n = v.quarters
  const height = width < 560 ? 150 : width > 1700 ? 220 : 190
  const marks = ticks(Math.max(0, ...columns.map((c) => sum4([c]))), 3)
  const top = marks.at(-1) as number
  const left = 12 + 8 * Math.max(...marks.map((m) => compact(m).length))
  const inner = Math.max(1, width - left)
  const plot = height - AXIS - TOP
  const slot = inner / n
  const thick = Math.max(1.5, Math.min(26, slot * 0.74))
  const x = (q: number) => left + slot * q
  const h = (c: number) => (c / top) * plot
  const startOf = (q: number) => v.since + q * QUARTER_MS
  const chosen = cut.from === null || cut.to === null ? null : { from: cut.from, to: cut.to }
  const hours: Stretch = chosen && { from: startOf(chosen.from), to: startOf(chosen.to) }
  const under = mark === null ? -1 : Math.round((mark - v.since) / QUARTER_MS)
  const at = under >= 0 && under < n ? under : null

  // The hours that get their words: every whole hour that fits, at even hours of the clock.
  const whole: number[] = []
  for (let q = 0; q < n; q++) if (new Date(startOf(q)).getMinutes() === 0) whole.push(q)
  const every = [1, 2, 3, 4, 6, 12].find((e) => (inner / (n / 4)) * e >= 58) ?? 12
  const named = whole.filter((q) => new Date(startOf(q)).getHours() % every === 0)
  // Where the clocks change, two hours in a row may fall on the same word: only what fits.
  const fits = labelled(named.length, inner, 50)

  const quarterAt = (e: PointerEvent) => {
    const r = (box.current as HTMLElement).getBoundingClientRect()
    return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left - left) / slot)))
  }
  const pixels = (e: PointerEvent) => e.clientX - (box.current as HTMLElement).getBoundingClientRect().left
  const down = (e: PointerEvent) => {
    if (e.button !== 0) return
    const pressed = startOf(quarterAt(e))
    const px = pixels(e)
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const held = { pressed, was: hours, now: hours, moved: false }
    if (chosen && hours) {
      const [a, b] = [x(chosen.from), x(chosen.to)]
      // An edge: the other one stays.
      if (Math.abs(px - a) <= EDGE) drag.current = { ...held, mode: 'new', anchor: hours.to - QUARTER_MS }
      else if (Math.abs(px - b) <= EDGE) drag.current = { ...held, mode: 'new', anchor: hours.from }
      else if (px > a && px < b) drag.current = { ...held, mode: 'move', anchor: pressed }
    }
    drag.current ??= { ...held, mode: 'new', anchor: pressed, now: null }
    setMark(pressed)
  }
  const move = (e: PointerEvent) => {
    const here = startOf(quarterAt(e))
    setMark(here)
    const d = drag.current
    if (!d || (!d.moved && here === d.pressed)) return
    d.moved = true
    setDragging(true)
    if (d.mode === 'move' && d.was) {
      const long = d.was.to - d.was.from
      const from = Math.max(v.since, Math.min(v.until - long, d.was.from + here - d.anchor))
      d.now = { from, to: from + long }
    } else d.now = { from: Math.min(d.anchor, here), to: Math.max(d.anchor, here) + QUARTER_MS }
    show(d.now)
  }
  const up = () => {
    const d = drag.current
    drag.current = null
    setDragging(false)
    if (!d) return
    if (d.moved) choose(d.now)
    // A click: on what is chosen, it lets it go; elsewhere, it chooses the hour around it.
    else if (d.was) choose(null)
    else {
      const from = Math.max(v.since, d.anchor - new Date(d.anchor).getMinutes() * 60_000)
      choose({ from, to: Math.min(v.until, from + 4 * QUARTER_MS) })
    }
  }
  const cancel = () => {
    if (drag.current?.moved) show(undefined)
    drag.current = null
    setDragging(false)
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && drag.current) {
      e.preventDefault()
      return cancel()
    }
    const go = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    const to = go
      ? Math.max(0, Math.min(n - 1, (at ?? (go < 0 ? n : -1)) + go))
      : e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? n - 1
          : null
    if (to !== null) {
      const here = startOf(to)
      if (e.shiftKey) {
        const more = anchor.current !== null
        anchor.current ??= at === null ? here : startOf(at)
        choose(
          { from: Math.min(anchor.current, here), to: Math.max(anchor.current, here) + QUARTER_MS },
          more,
        )
      } else anchor.current = null
      setMark(here)
      // Said because it was asked for, once: not again when its numbers change by themselves.
      setSaid(`${wordsOf(to)}: ${saidOf(asCounts(columns[to] ?? [])) || t.events(0)}`)
    } else if (e.key === 'Enter' && at !== null) choose({ from: startOf(at), to: startOf(at + 1) })
    else return
    e.preventDefault()
  }

  const wordsOf = (q: number) => `${shortDay(startOf(q))}, ${clock(startOf(q))}–${clock(startOf(q + 1))}`
  const point = at === null ? undefined : columns[at]
  const total = sum4(columns)
  const rows = columns.flatMap((c, q) => (sum4([c]) ? [[wordsOf(q), ...c]] : []))
  return (
    <ChartCard
      title={title}
      about={v.own ? t.dragOwn : t.drag}
      class="act-day"
      legend={<Kinds v={v} cut={cut} choose={chooseKind} />}
      table={{ head: [t.when, ...PULSE_KINDS.map((k) => t.kinds[k])], rows }}
    >
      <section
        ref={box}
        class={`chart act-timeline${dragging ? ' dragging' : ''}`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the day quarter by quarter and choose a stretch; the table says the same
        tabIndex={0}
        aria-label={`${title}: ${t.events(total)}. ${t.dayKeys}`}
        style={{ height: `${height}px` }}
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={cancel}
        onPointerLeave={() => {
          if (!drag.current) setMark(null)
        }}
        onBlur={() => {
          setMark(null)
          setSaid('')
          anchor.current = null
        }}
        onKeyDown={onKeyDown}
      >
        {width ? (
          <svg width={width} height={height} aria-hidden="true">
            {marks.map((m) => (
              <g key={m}>
                <line
                  class={m ? 'grid' : 'base'}
                  x1={left}
                  x2={width}
                  y1={TOP + plot - h(m)}
                  y2={TOP + plot - h(m)}
                />
                <text class="tick" x={left - 8} y={TOP + plot - h(m)} dy="0.32em" text-anchor="end">
                  {compact(m)}
                </text>
              </g>
            ))}
            {live ? <rect class="act-now" x={x(n - 1)} y={TOP} width={slot} height={plot} rx={3} /> : null}
            {at !== null && !dragging ? (
              <rect class="band" x={x(at)} y={TOP} width={slot} height={plot} rx={3} />
            ) : null}
            {columns.map((c, q) => {
              let below = 0
              const off = chosen !== null && (q < chosen.from || q >= chosen.to)
              return (
                <g key={startOf(q)} class={off ? 'act-off' : undefined}>
                  {c.map((value, i) => {
                    const bottom = h(below)
                    below += value
                    // A line of the card between two kinds, where there is room for it.
                    const tall = Math.max(value ? 1.5 : 0, h(value) - (bottom > 0 && h(value) > 4 ? 1.5 : 0))
                    return (
                      <rect
                        key={PULSE_KINDS[i]}
                        class={`fill viz-${i + 1}`}
                        x={x(q) + (slot - thick) / 2}
                        width={thick}
                        rx={Math.min(2, thick / 3)}
                        style={{ y: `${TOP + plot - h(below)}px`, height: `${tall}px` }}
                      />
                    )
                  })}
                </g>
              )
            })}
            {chosen ? (
              <g class="act-stretch">
                <rect
                  class="act-frame"
                  x={x(chosen.from)}
                  y={TOP - 6}
                  width={slot * (chosen.to - chosen.from)}
                  height={plot + 6}
                  rx={5}
                />
                {[chosen.from, chosen.to].map((q) => (
                  <rect
                    key={q}
                    class="act-grip"
                    x={x(q) - 2.5}
                    y={TOP + plot / 2 - 14}
                    width={5}
                    height={28}
                    rx={2.5}
                  />
                ))}
              </g>
            ) : null}
            {named.map((q, i) =>
              fits.has(i) && (!live || x(n) - x(q) > 64) ? (
                <text key={q} class="tick" x={x(q)} y={height - 5} text-anchor="middle">
                  {clock(startOf(q))}
                </text>
              ) : null,
            )}
            {live ? (
              <text class="tick act-now-word" x={width} y={height - 5} text-anchor="end">
                {t.now}
              </text>
            ) : null}
          </svg>
        ) : null}
        {point && at !== null && !dragging ? (
          <div
            class="chart-tip"
            style={x(at) > width / 2 ? { right: `${width - x(at) + 12}px` } : { left: `${x(at + 1) + 12}px` }}
            aria-hidden="true"
          >
            <p>{wordsOf(at)}</p>
            <ul>
              {PULSE_KINDS.map((k, i) => (
                <li key={k}>
                  <span class={`key viz-${i + 1}`} />
                  <strong>{formatNumber(point[i] ?? 0)}</strong> {t.kinds[k]}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>
      <p class="sr-only" role="status">
        {said}
      </p>
    </ChartCard>
  )
}
