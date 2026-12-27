// Who touches what (spec activity-live): at the left, each person and agent; at the right, the areas of the wiki and the
// journal; between them, ribbons as thick as what was done, in the colour of its kind. What happens now runs along its
// ribbon as a light. Choosing an end, or a ribbon, leaves the rest of the page with only that; the others stay here in
// the background, to go to them. On a narrow screen, the same as bars, one list for each side.
import type { ComponentChildren } from 'preact'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { sum } from '../../lib/charts.ts'
import {
  type Counts,
  type Cut,
  type Drawn,
  type Folded,
  fold,
  layout,
  type Node,
  PULSE_KINDS,
  REST,
  type Ribbon,
  ribbonsOf,
  rises,
  slotOf,
  type View,
  working,
} from '../../lib/pulse.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { ChartCard, useWidth } from '../../ui/charts.tsx'
import { Icon } from '../../ui/icons.tsx'
import { sky, still } from './comets.ts'
import { More } from './More.tsx'
import { doerName, doerWhole, placeName, saidOf } from './words.ts'

const NARROW = 760
const BAR = 8
const SLOT = 52
const GAP = 14

type Side = 'who' | 'where'
// What is under the pointer or the keyboard: an end, or one ribbon.
type Look = { side: Side; key: string } | { ribbon: string } | null
type Tip = {
  x: number
  y: number
  over?: boolean
  title: string
  rows: { slot: number; n: number; label: string }[]
}

const countsOf = (ribbons: readonly Ribbon[]): Counts => {
  const out: Counts = { reads: 0, searches: 0, writes: 0, wiki: 0 }
  for (const r of ribbons) out[r.kind] += r.n
  return out
}

function pathOf(r: Drawn, w: number): string {
  const m = w / 2
  const [a, b, c, d] = [r.y0, r.y1, r.y1 + r.h, r.y0 + r.h].map((n) => n.toFixed(2))
  return `M0 ${a}C${m} ${a} ${m} ${b} ${w} ${b}L${w} ${c}C${m} ${c} ${m} ${d} 0 ${d}Z`
}

function rowsOf(ribbons: readonly Ribbon[]): Tip['rows'] {
  const n = countsOf(ribbons)
  const t = T.activity.pulse
  const rows: Tip['rows'] = PULSE_KINDS.filter((k) => n[k]).map((k) => ({
    slot: slotOf(k),
    n: n[k],
    label: t.kinds[k],
  }))
  const reads = ribbons.filter((r) => r.kind === 'reads')
  const pages = sum(reads, (r) => r.pages)
  // A copy is one time and many pages: both numbers.
  if (pages > n.reads) rows.push({ slot: 0, n: pages, label: t.pagesRead })
  return rows
}

export function Flow({
  slug,
  v,
  cut,
  live,
  recent,
  choose,
  clear,
}: {
  slug: string
  v: View
  cut: Cut
  // The running day: something of the last `recent` minutes is at work now.
  live: boolean
  recent: number
  choose: (c: { who?: string; area?: string }) => void
  clear: () => void
}) {
  const t = T.activity.pulse
  const { box, width } = useWidth<HTMLDivElement>()
  const narrow = width > 0 && width < NARROW
  // The list of everyone, or of every area: the drawing has room for the busiest.
  const [every, setEvery] = useState<Side | null>(null)
  // The ends keep their places while the day goes on; a choice, or a new end, sorts them again.
  // What was chosen, by its values: each answer of the server makes a new cut that says the same.
  const choice = JSON.stringify(cut)
  const order = useRef<{ choice: string; keys: string[] }>({ choice, keys: [] })
  const f = useMemo(() => {
    const out = fold(v, ribbonsOf(v, cut), {
      who: narrow ? 6 : 7,
      where: narrow ? 8 : 9,
      keep: [cut.who, cut.area],
      order: order.current.choice === choice ? order.current.keys : [],
    })
    order.current = { choice, keys: [...out.who, ...out.where].map((n) => n.key) }
    return out
  }, [v, cut, narrow])
  const at = new Set(live ? working(v, v.now, recent).map((d) => d.key) : [])
  const names = new Map<string, string>()
  for (const n of f.who) names.set(`who:${n.key}`, doerWhole(n.doer))
  for (const n of f.where) names.set(`where:${n.key}`, placeName(n.place))
  const total = sum(f.ribbons, (r) => r.n)

  const pairs = new Map<string, Ribbon[]>()
  for (const r of f.ribbons) {
    const k = `${names.get(`who:${r.who}`)} → ${names.get(`where:${r.where}`)}`
    pairs.set(k, [...(pairs.get(k) ?? []), r])
  }
  const rows = [...pairs]
    .sort(([, a], [, b]) => sum(b, (r) => r.n) - sum(a, (r) => r.n))
    .map(([k, list]) => [k, ...PULSE_KINDS.map((x) => countsOf(list)[x]), sum(list, (r) => r.pages)])
  return (
    <ChartCard
      title={t.flow}
      about={t.flowLead}
      class="act-flow"
      table={{ head: [t.whoWhere, ...PULSE_KINDS.map((k) => t.kinds[k]), t.pagesRead], rows }}
    >
      <div ref={box} class="act-stage">
        {total === 0 ? (
          <div class="act-none">
            <p>{t.noMatch}</p>
            <button type="button" class="button secondary" onClick={clear}>
              {t.everything}
            </button>
          </div>
        ) : !width ? null : narrow ? (
          <Bars v={v} f={f} cut={cut} at={at} choose={choose} every={setEvery} />
        ) : (
          <Drawing
            v={v}
            f={f}
            cut={cut}
            at={at}
            width={width}
            names={names}
            choose={choose}
            every={setEvery}
          />
        )}
      </div>
      <More slug={slug} side={every} v={v} cut={cut} choose={choose} onClose={() => setEvery(null)} />
    </ChartCard>
  )
}

// What a new answer brought, once it is on screen.
function useRises(v: View, f: Folded, light: (new_: Ribbon[]) => void) {
  const before = useRef(v)
  useLayoutEffect(() => {
    const was = before.current
    before.current = v
    if (was === v || still()) return
    const who = new Set(f.who.map((n) => n.key))
    const where = new Set(f.where.map((n) => n.key))
    const joined = new Map<string, Ribbon>()
    for (const r of rises(was, v)) {
      const x = { ...r, who: who.has(r.who) ? r.who : REST, where: where.has(r.where) ? r.where : REST }
      const key = `${x.who}\n${x.where}\n${x.kind}`
      const known = joined.get(key)
      if (known) known.n += x.n
      else joined.set(key, { ...x, key })
    }
    if (joined.size) light([...joined.values()])
  }, [v])
}

const beat = (el: Element | null | undefined) =>
  el?.animate(
    [
      { transform: 'scale(1)', offset: 0 },
      { transform: 'scale(1.045)', offset: 0.25 },
      { transform: 'scale(1)', offset: 1 },
    ],
    { duration: 520, easing: 'ease-out' },
  )

function Avatar({ agent, rest, on }: { agent: boolean; rest: boolean; on: boolean }) {
  return (
    <span class={`act-avatar${on ? ' on' : ''}`} aria-hidden="true">
      <Icon name={rest ? 'people' : agent ? 'connect' : 'user'} size={18} />
    </span>
  )
}

// What the colours of an end say, for who does not see them, after the words that are in sight.
function Said({ counts, at }: { counts: Counts; at: boolean }) {
  const t = T.activity.pulse
  return (
    <span class="sr-only">
      {at ? `, ${t.atWork}` : ''}: {saidOf(counts) || t.events(0)}
    </span>
  )
}

const PLACE_ICON = {
  area: 'wiki',
  journal: 'journal',
  several: 'layers',
  gone: 'close',
  rest: 'list',
} as const

function Drawing({
  v,
  f,
  cut,
  at,
  width,
  names,
  choose,
  every,
}: {
  v: View
  f: Folded
  cut: Cut
  at: Set<string>
  width: number
  names: Map<string, string>
  choose: (c: { who?: string; area?: string }) => void
  every: (side: Side) => void
}) {
  const t = T.activity.pulse
  const [look, setLook] = useState<Look>(null)
  const [tip, setTip] = useState<Tip | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const lights = useRef<ReturnType<typeof sky> | null>(null)
  useEffect(() => {
    const s = canvas.current ? sky(canvas.current) : null
    lights.current = s
    return () => s?.stop()
  }, [])
  const ends = Math.max(f.who.length, f.where.length)
  const height = Math.max(280, Math.min(680, ends * (SLOT + GAP) + (width > 1500 ? 60 : 0)))
  const left = Math.round(Math.max(210, Math.min(330, width * 0.2)))
  const right = Math.round(Math.max(240, Math.min(420, width * 0.25)))
  const wide = width - left - right
  const d = useMemo(() => layout(f, { height, slot: SLOT, gap: GAP }), [f, height])

  // What is chosen is lit, and so is what is looked at; the rest steps back, but shows itself when looked at.
  const some = Boolean(cut.who || cut.area)
  const chosen = (r: Ribbon) => (!cut.who || r.who === cut.who) && (!cut.area || r.where === cut.area)
  const looked = (r: Ribbon) =>
    !look || ('ribbon' in look ? r.key === look.ribbon : r[look.side] === look.key)
  const ribbonLook = (r: Ribbon) =>
    !looked(r) ? ' back' : chosen(r) ? (look || some ? ' on' : '') : look ? ' peek' : ' off'
  const end = (side: Side, key: string) =>
    f.ribbons.filter(
      (r) =>
        r[side] === key &&
        (side === 'who' ? !cut.area || r.where === cut.area : !cut.who || r.who === cut.who),
    )
  const on = new Set(d.ribbons.filter((r) => (look ? looked(r) : chosen(r))).map((r) => r.key))
  const lit = (side: Side, key: string) => d.ribbons.some((r) => r[side] === key && on.has(r.key))

  useRises(v, f, (list) => {
    const find = (side: Side, key: string) =>
      [...(root.current?.querySelectorAll<HTMLElement>(`[data-side="${side}"]`) ?? [])].find(
        (x) => x.dataset.key === key,
      )
    lights.current?.launch(
      list.flatMap((r) => {
        const x = d.ribbons.find((o) => o.key === r.key)
        if (!x || !chosen(x)) return []
        beat(find('who', r.who))
        return [
          {
            x: wide,
            y0: x.y0 + x.h / 2,
            y1: x.y1 + x.h / 2,
            n: r.n,
            slot: slotOf(r.kind),
            land: () => {
              beat(find('where', r.where))
              const bar = root.current?.querySelector(
                `[data-bar="${slotOf(r.kind)}"][data-at="${d.where.findIndex((n) => n.key === r.where)}"]`,
              )
              bar?.animate([{ filter: 'brightness(1.9)' }, { filter: 'brightness(1)' }], 700)
            },
          },
        ]
      }),
    )
  })

  const lookAt = (side: Side, n: Node) => {
    const key = n.key
    setLook({ side, key })
    setTip({
      x: side === 'who' ? left + 18 : width - right - 18,
      // Under its ribbons, or over them at the foot of the drawing: it never hides what it is about.
      ...(n.y + n.h + 140 < height ? { y: n.y + n.h + 4 } : { y: n.y - 4, over: true }),
      title: names.get(`${side}:${key}`) ?? '',
      rows: rowsOf(end(side, key)),
    })
  }
  const away = () => {
    setLook(null)
    setTip(null)
  }
  const overRibbon = (r: Drawn, e: PointerEvent) => {
    const b = (root.current as HTMLElement).getBoundingClientRect()
    setLook({ ribbon: r.key })
    setTip({
      x: e.clientX - b.left,
      y: Math.min(e.clientY - b.top + 14, height - 110),
      title: `${names.get(`who:${r.who}`)} → ${names.get(`where:${r.where}`)}`,
      rows: rowsOf([r]),
    })
  }
  const nodes = (side: Side, list: Node[], inside: (key: string, n: number) => ComponentChildren) => (
    <ul class={`act-ends at-${side}`} aria-label={side === 'who' ? t.who : t.where}>
      {list.map((n) => {
        const mine = end(side, n.key)
        const counts = countsOf(mine)
        const picked = (side === 'who' ? cut.who : cut.area) === n.key
        const all = sum(mine, (r) => r.n)
        const body = (
          <>
            {inside(n.key, all)}
            <Said counts={counts} at={side === 'who' && at.has(n.key)} />
          </>
        )
        const shared = {
          'data-side': side,
          'data-key': n.key,
          class: `act-end${lit(side, n.key) ? '' : ' off'}`,
          onPointerEnter: () => lookAt(side, n),
          onPointerLeave: away,
        }
        return (
          <li key={n.key} style={{ top: `${n.y}px`, height: `${n.h}px` }}>
            {n.key === REST ? (
              <button type="button" {...shared} aria-haspopup="dialog" onClick={() => every(side)}>
                {body}
              </button>
            ) : (
              <button
                type="button"
                {...shared}
                aria-pressed={picked ? 'true' : 'false'}
                onFocus={(e) => {
                  if ((e.currentTarget as HTMLElement).matches(':focus-visible')) lookAt(side, n)
                }}
                onBlur={away}
                onClick={() =>
                  choose(side === 'who' ? { who: picked ? '' : n.key } : { area: picked ? '' : n.key })
                }
              >
                {body}
              </button>
            )}
          </li>
        )
      })}
    </ul>
  )
  return (
    <div
      ref={root}
      class="act-drawing"
      style={{ height: `${height}px`, gridTemplateColumns: `${left}px 1fr ${right}px` }}
    >
      {nodes('who', d.who, (key, n) => {
        const x = f.who.find((w) => w.key === key)
        if (!x) return null
        return (
          <>
            <Avatar agent={x.doer.agent} rest={key === REST} on={at.has(key)} />
            <span class="act-name">
              <span class="name">{doerName(x.doer)}</span>
              {x.doer.client ? <span class="client">{x.doer.client}</span> : null}
            </span>
            <span class="n">{formatNumber(n)}</span>
          </>
        )
      })}
      <div class="act-river">
        <svg width={wide} height={height} aria-hidden="true">
          <g class="act-ribbons">
            {[...d.ribbons]
              .sort((a, b) => b.h - a.h)
              .map((r) => (
                // biome-ignore lint/a11y/noStaticElementInteractions: a faster way for the pointer; its two ends are the buttons
                <g
                  key={r.key}
                  class={`act-ribbon${ribbonLook(r)}`}
                  onPointerMove={(e) => overRibbon(r, e)}
                  onPointerLeave={away}
                  onClick={() =>
                    choose({
                      ...(r.who === REST ? {} : { who: r.who }),
                      ...(r.where === REST ? {} : { area: r.where }),
                    })
                  }
                >
                  <path class={`ink viz-${slotOf(r.kind)}`} d={pathOf(r, wide)} />
                  <path class="hit" d={pathOf(r, wide)} />
                </g>
              ))}
          </g>
          {(
            [
              [d.who, 0, 'who'],
              [d.where, wide - BAR, 'where'],
            ] as const
          ).map(([list, x, side]) =>
            list.map((n, i) => (
              <g key={`${side}:${n.key}`}>
                {n.parts.map((p) => (
                  <rect
                    key={p.key}
                    class={`fill viz-${slotOf(p.kind)}${on.has(p.key) ? '' : ' off'}`}
                    data-bar={side === 'where' ? slotOf(p.kind) : undefined}
                    data-at={i}
                    x={x}
                    width={BAR}
                    y={p.y}
                    height={p.h}
                    rx={Math.min(2, p.h / 2)}
                  />
                ))}
              </g>
            )),
          )}
        </svg>
        {/* biome-ignore lint/a11y/noAriaHiddenOnFocusable: a canvas takes no focus; the light only repeats what the numbers say */}
        <canvas ref={canvas} class="act-sky" aria-hidden="true" />
      </div>
      {nodes('where', d.where, (key, n) => {
        const x = f.where.find((w) => w.key === key)
        if (!x) return null
        return (
          <>
            <span class="act-name">
              <span class="name">{placeName(x.place)}</span>
            </span>
            <span class="n">{formatNumber(n)}</span>
            <Icon name={PLACE_ICON[x.place.kind]} size={18} />
          </>
        )
      })}
      {tip ? (
        <div
          class="chart-tip act-tip"
          style={{
            top: `${tip.y}px`,
            ...(tip.over ? { transform: 'translateY(-100%)' } : {}),
            ...(tip.x > width / 2 ? { right: `${width - tip.x + 14}px` } : { left: `${tip.x + 14}px` }),
          }}
          aria-hidden="true"
        >
          <p>{tip.title}</p>
          <ul>
            {tip.rows.map((r) => (
              <li key={r.label}>
                <span class={`key viz-${r.slot}`} />
                <strong>{formatNumber(r.n)}</strong> {r.label}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function Bars({
  v,
  f,
  cut,
  at,
  choose,
  every,
}: {
  v: View
  f: Folded
  cut: Cut
  at: Set<string>
  choose: (c: { who?: string; area?: string }) => void
  every: (side: Side) => void
}) {
  const t = T.activity.pulse
  const root = useRef<HTMLDivElement>(null)
  useRises(v, f, (list) => {
    for (const r of list)
      for (const [side, key] of [
        ['who', r.who],
        ['where', r.where],
      ])
        for (const el of root.current?.querySelectorAll<HTMLElement>(`[data-side="${side}"]`) ?? [])
          if (el.dataset.key === key) beat(el)
  })
  const side = (s: Side, list: { key: string; name: string; client: string | null; on: boolean }[]) => {
    const mine = (key: string) =>
      f.ribbons.filter(
        (r) =>
          r[s] === key && (s === 'who' ? !cut.area || r.where === cut.area : !cut.who || r.who === cut.who),
      )
    const most = Math.max(1, ...list.map((n) => sum(mine(n.key), (r) => r.n)))
    return (
      <section class="act-bars" aria-label={s === 'who' ? t.who : t.where}>
        <h3>{s === 'who' ? t.who : t.where}</h3>
        <ul>
          {list.map((n) => {
            const counts = countsOf(mine(n.key))
            const all = sum(PULSE_KINDS, (k) => counts[k])
            const picked = (s === 'who' ? cut.who : cut.area) === n.key
            const off = (s === 'who' ? cut.who : cut.area) !== '' && !picked
            const inside = (
              <>
                <span class="act-name">
                  {n.on ? <span class="act-on" /> : null}
                  <span class="name">{n.name}</span>
                  {n.client ? <span class="client">{n.client}</span> : null}
                </span>
                <span class="n">{formatNumber(all)}</span>
                <span class="track" aria-hidden="true">
                  <span class="parts-bar" style={{ width: `${(all / most) * 100}%` }}>
                    {PULSE_KINDS.filter((k) => counts[k]).map((k) => (
                      <span key={k} class={`viz-${slotOf(k)}`} style={{ flexGrow: counts[k] }} />
                    ))}
                  </span>
                </span>
                <Said counts={counts} at={n.on} />
              </>
            )
            const shared = { 'data-side': s, 'data-key': n.key, class: `act-row${off ? ' off' : ''}` }
            return (
              <li key={n.key}>
                {n.key === REST ? (
                  <button type="button" {...shared} aria-haspopup="dialog" onClick={() => every(s)}>
                    {inside}
                  </button>
                ) : (
                  <button
                    type="button"
                    {...shared}
                    aria-pressed={picked ? 'true' : 'false'}
                    onClick={() =>
                      choose(s === 'who' ? { who: picked ? '' : n.key } : { area: picked ? '' : n.key })
                    }
                  >
                    {inside}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      </section>
    )
  }
  return (
    <div ref={root} class="act-narrow">
      {side(
        'who',
        f.who.map((n) => ({ key: n.key, name: doerName(n.doer), client: n.doer.client, on: at.has(n.key) })),
      )}
      {side(
        'where',
        f.where.map((n) => ({ key: n.key, name: placeName(n.place), client: null, on: false })),
      )}
    </div>
  )
}
