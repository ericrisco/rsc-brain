// The charts of the web, drawn by hand as SVG (spec overview-charts): stacked columns and an area over time, a sparkline,
// a bar in parts and the map of areas. Each is read three ways: at a glance, point by point (with the pointer or the
// arrow keys, said to a screen reader), and as a table, a click away. Colour never stands alone: the legend, the words
// of the point and the table say the same.
import type { ComponentChildren } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { labelled, sparkPath, squarify, ticks } from '../lib/charts.ts'
import { formatNumber } from '../locale.ts'
import { T } from '../text.ts'
import { Icon } from './icons.tsx'

// How wide the chart may be, in CSS pixels: drawn at that size, so words and lines keep theirs at any width.
export function useWidth<E extends HTMLElement>() {
  const box = useRef<E>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    setWidth(el.clientWidth)
    const o = new ResizeObserver(() => setWidth(el.clientWidth))
    o.observe(el)
    return () => o.disconnect()
  }, [])
  return { box, width }
}

export type Column = { key: string; label: string; slot: 1 | 2 | 3 }

// A card with a chart: its title, what it is about, the legend, and the button that turns it into a table.
export function ChartCard({
  title,
  about,
  legend,
  table,
  children,
  class: cls,
  note,
}: {
  title: string
  about?: ComponentChildren
  legend?: ComponentChildren
  table?: { head: string[]; rows: (string | number)[][] }
  children: ComponentChildren
  class?: string
  note?: ComponentChildren
}) {
  const id = useId()
  const [asTable, setAsTable] = useState(false)
  const t = T.charts
  return (
    <section class={`card pad chart-card ${cls ?? ''}`} aria-labelledby={id}>
      <header class="chart-head">
        <div class="chart-title">
          <h2 id={id} class="sec-title">
            {title}
          </h2>
          {about ? <p class="sec-about">{about}</p> : null}
        </div>
        {table?.rows.length ? (
          <button
            type="button"
            class="chart-table-toggle"
            aria-pressed={asTable ? 'true' : 'false'}
            aria-label={t.asTable(title)}
            title={t.table}
            onClick={() => setAsTable(!asTable)}
          >
            <Icon name={asTable ? 'memory' : 'table'} size={16} />
          </button>
        ) : null}
      </header>
      {asTable && table ? (
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a long table scrolls inside its frame; the keyboard must be able to scroll it too
        <section class="table-scroll chart-table" tabIndex={0} aria-label={t.tableOf(title)}>
          <table class="data-table">
            <thead>
              <tr>
                {table.head.map((h, i) => (
                  <th key={h} scope="col" class={i ? 'num' : undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((r) => (
                <tr key={String(r[0])}>
                  <th scope="row">{r[0]}</th>
                  {r.slice(1).map((c, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: the columns of a row never move
                    <td key={i} class="num">
                      {typeof c === 'number' ? formatNumber(c) : c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <>
          {legend}
          {children}
        </>
      )}
      {note ? <p class="meta chart-note">{note}</p> : null}
    </section>
  )
}

export function Legend({ items }: { items: { label: string; mark: string; value?: string }[] }) {
  return (
    <ul class="chart-legend">
      {items.map((i) => (
        <li key={i.label}>
          <span class={`swatch ${i.mark}`} aria-hidden="true" />
          {i.label}
          {i.value ? <strong>{i.value}</strong> : null}
        </li>
      ))}
    </ul>
  )
}

const AXIS = 24
const ROOM = 18

// What both charts over time share: the point under the pointer or the arrow keys, its words, and where they go.
function useScan(n: number) {
  const [at, setAt] = useState<number | null>(null)
  useEffect(() => {
    if (at !== null && at >= n) setAt(null)
  }, [at, n])
  const onKeyDown = (e: KeyboardEvent) => {
    const go = { ArrowLeft: -1, ArrowRight: 1 }[e.key]
    if (go) setAt((a) => Math.min(n - 1, Math.max(0, (a ?? (go < 0 ? n : -1)) + go)))
    else if (e.key === 'Home') setAt(0)
    else if (e.key === 'End') setAt(n - 1)
    else if (e.key === 'Escape' && at !== null) setAt(null)
    else return
    e.preventDefault()
  }
  return { at, setAt, onKeyDown }
}

function Tip({ x, width, title, rows }: { x: number; width: number; title: string; rows: TipRow[] }) {
  // On the side with room, clear of the pointer.
  const right = x > width / 2
  return (
    <div
      class="chart-tip"
      style={right ? { right: `${width - x + 12}px` } : { left: `${x + 12}px` }}
      aria-hidden="true"
    >
      <p>{title}</p>
      <ul>
        {rows.map((r) => (
          <li key={r.label}>
            <span class={`key ${r.mark}`} />
            <strong>{r.value}</strong> {r.label}
          </li>
        ))}
      </ul>
    </div>
  )
}
type TipRow = { label: string; value: string; mark: string }

// Values over time, in stacked columns (one or more series) or as an area (one).
export function OverTime<P extends { at: string }>({
  points,
  series,
  value,
  words,
  label,
  height = 240,
  area = false,
}: {
  points: P[]
  series: Column[]
  value: (p: P, key: string) => number
  // The words of a point, short for the axis and long for its reading.
  words: (p: P, long: boolean) => string
  // What the whole chart says, for who does not see it.
  label: string
  height?: number
  area?: boolean
}) {
  const { box, width } = useWidth<HTMLElement>()
  const { at, setAt, onKeyDown } = useScan(points.length)
  const total = (p: P) => series.reduce((n, s) => n + value(p, s.key), 0)
  const marks = ticks(Math.max(0, ...points.map(total)))
  const top = marks.at(-1) as number
  // Room at the left for the widest number of the axis.
  const left = 12 + 8 * Math.max(...marks.map((m) => compact(m).length))
  const inner = Math.max(1, width - left)
  const plot = height - AXIS - 8
  const y = (v: number) => 8 + plot - (v / top) * plot
  const slot = inner / points.length
  const x = (i: number) => left + slot * (i + 0.5)
  const thick = Math.max(2, Math.min(32, slot * 0.66))
  const named = labelled(points.length, inner, 64)
  const rowsAt = (p: P): TipRow[] =>
    series.map((s) => ({ label: s.label, value: formatNumber(value(p, s.key)), mark: `viz-${s.slot}` }))
  const point = at === null ? undefined : points[at]
  const find = (e: PointerEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect()
    const i = Math.floor((e.clientX - r.left - left) / slot)
    setAt(i < 0 || i >= points.length ? null : i)
  }
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(total(p)).toFixed(1)}`).join('')
  return (
    <>
      <section
        ref={box}
        class="chart"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys read the chart point by point; the table says the same
        tabIndex={0}
        aria-label={`${label} ${T.charts.arrows}`}
        style={{ height: `${height}px` }}
        onPointerMove={find}
        onPointerDown={find}
        onPointerLeave={() => setAt(null)}
        onBlur={() => setAt(null)}
        onKeyDown={onKeyDown}
      >
        {width ? (
          <svg width={width} height={height} aria-hidden="true">
            {marks.map((m) => (
              <g key={m}>
                <line class={m ? 'grid' : 'base'} x1={left} x2={width} y1={y(m)} y2={y(m)} />
                <text class="tick" x={left - 8} y={y(m)} dy="0.32em" text-anchor="end">
                  {compact(m)}
                </text>
              </g>
            ))}
            {at !== null && !area ? (
              <rect class="band" x={x(at) - slot / 2} y={8} width={slot} height={plot} rx={4} />
            ) : null}
            {area ? (
              <>
                <path
                  class="wash viz-1"
                  d={`${line}L${x(points.length - 1).toFixed(1)} ${y(0)}L${x(0).toFixed(1)} ${y(0)}Z`}
                />
                <path class="stroke viz-1" d={line} />
                {at !== null ? <line class="cross" x1={x(at)} x2={x(at)} y1={8} y2={8 + plot} /> : null}
                <circle
                  class="dot viz-1"
                  cx={x(at ?? points.length - 1)}
                  cy={y(total(points[at ?? points.length - 1] as P))}
                  r={5}
                />
              </>
            ) : (
              points.map((p, i) => (
                <Stack
                  key={p.at}
                  x={x(i) - thick / 2}
                  width={thick}
                  y={y}
                  parts={series.map((s) => ({ slot: s.slot, n: value(p, s.key) }))}
                />
              ))
            )}
            {points.map((p, i) =>
              named.has(i) ? (
                <text
                  key={p.at}
                  class="tick"
                  x={Math.min(x(i), width - 2)}
                  y={height - 4}
                  text-anchor={i === points.length - 1 && slot < 56 ? 'end' : 'middle'}
                >
                  {words(p, false)}
                </text>
              ) : null,
            )}
          </svg>
        ) : null}
        {point && at !== null ? (
          <Tip x={x(at)} width={width} title={words(point, true)} rows={rowsAt(point)} />
        ) : null}
      </section>
      <p class="sr-only" role="status">
        {point
          ? `${words(point, true)}: ${rowsAt(point)
              .map((r) => `${r.value} ${r.label.toLowerCase()}`)
              .join(', ')}`
          : ''}
      </p>
    </>
  )
}

export const compact = (n: number) =>
  n < 10_000 ? formatNumber(n) : formatNumber(n, { notation: 'compact', maximumFractionDigits: 1 })

// A column in parts, 2 px of the card between them; only its top end is round.
function Stack({
  x,
  width,
  y,
  parts,
}: {
  x: number
  width: number
  y: (v: number) => number
  parts: { slot: number; n: number }[]
}) {
  const drawn = parts.filter((p) => p.n > 0)
  let below = 0
  return (
    <g>
      {drawn.map((p, i) => {
        const bottom = y(below) - (i ? 2 : 0)
        below += p.n
        const h = Math.max(1, bottom - y(below))
        const up = bottom - h
        const r = i === drawn.length - 1 ? Math.min(4, width / 2, h) : 0
        return (
          <path
            key={p.slot}
            class={`fill viz-${p.slot}`}
            d={`M${x} ${bottom}V${up + r}Q${x} ${up} ${x + r} ${up}H${x + width - r}Q${x + width} ${up} ${x + width} ${up + r}V${bottom}Z`}
          />
        )
      })}
    </g>
  )
}

// The shape of a number over time, beside it: no axis, no words; the number and its difference say the size.
export function Spark({ values }: { values: number[] }) {
  if (values.length < 2 || values.every((v) => v === values[0])) return null
  return (
    <svg class="spark" viewBox="-2 -3 124 36" preserveAspectRatio="none" aria-hidden="true">
      <path class="wash viz-1" d={`${sparkPath(values, 120, 30)}L120 33L0 33Z`} />
      <path class="stroke viz-1" d={sparkPath(values, 120, 30)} vector-effect="non-scaling-stroke" />
    </svg>
  )
}

export type Part = { label: string; n: number; mark: string }

// One whole in parts. Tall, each part says its share where it fits; thin, the words beside it do.
export function PartsBar({ parts, tall = false }: { parts: Part[]; tall?: boolean }) {
  const whole = parts.reduce((n, p) => n + p.n, 0)
  if (!whole) return null
  return (
    <div
      class={`parts-bar ${tall ? 'tall' : ''}`}
      role="img"
      aria-label={parts
        .filter((p) => p.n)
        .map((p) => `${p.label}: ${formatNumber(p.n)} (${share(p.n, whole)})`)
        .join(', ')}
    >
      {parts
        .filter((p) => p.n)
        .map((p) => (
          <span
            key={p.label}
            class={p.mark}
            style={{ flexGrow: p.n }}
            title={`${p.label}: ${formatNumber(p.n)}`}
          >
            {tall && p.n / whole >= 0.12 ? share(p.n, whole) : null}
          </span>
        ))}
    </div>
  )
}

export const share = (n: number, whole: number) =>
  n > 0 && n / whole < 0.01
    ? `< ${percent(0.01)}`
    : // Never «100%» with some left out.
      percent(!whole ? 0 : n < whole ? Math.min(0.99, n / whole) : 1)
const percent = (v: number) => formatNumber(v, { style: 'percent', maximumFractionDigits: 0 })

export type Tile = { key: string; href: string; name: string; n: number; shade: number; words: string }

// The map: a link per area, as big as its pages. The names go in where there is room for them; the rest say theirs
// under the pointer, with the keyboard and in the table.
// Fewer areas on a narrow screen, so most have room for their name; `note` says how many were left out.
const TILE_ROOM = 9500
export function TileMap({
  tiles,
  label,
  note,
  height = 340,
}: {
  tiles: Tile[]
  label: string
  note: (shown: number) => string
  height?: number
}) {
  const { box, width } = useWidth<HTMLDivElement>()
  const fit = Math.max(12, Math.floor((width * height) / TILE_ROOM))
  const shown = tiles.slice(0, fit)
  const boxes = squarify(
    shown.map((t) => t.n),
    width,
    height,
  )
  return (
    <div ref={box}>
      <ul class="tile-map" aria-label={label} style={{ height: `${height}px` }}>
        {boxes.map((b, i) => {
          const t = shown[i] as Tile
          const lines = Math.floor((b.h - 16 - 20) / 20)
          // The name goes in where there is room to read it.
          const named = b.w >= 84 && (lines >= 2 || (lines === 1 && b.w >= 130))
          return (
            <li
              key={t.key}
              style={{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }}
            >
              <a class={`shade-${t.shade}`} href={t.href} title={`${t.name}\n${t.words}`}>
                <span
                  class={named ? 'tile-name' : 'sr-only'}
                  {...(named ? { style: { '-webkit-line-clamp': String(Math.min(6, lines)) } } : {})}
                >
                  {t.name}
                </span>
                {named || (b.w >= 44 && b.h >= 28) ? (
                  <span class="tile-count" aria-hidden="true">
                    {formatNumber(t.n)}
                  </span>
                ) : null}
                <span class="sr-only">: {t.words}</span>
              </a>
            </li>
          )
        })}
      </ul>
      <p class="meta chart-note">{note(shown.length)}</p>
    </div>
  )
}
