// What a brain holds, how much it is used and what it needs, drawn (spec overview-charts). Who: any member. Job: know in
// five seconds how this brain is doing, and go to what matters. One period rules them all; it is in the address, so a
// link shows the same. A part with nothing to show says so in a line, never an empty chart.
import { useEffect, useRef } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { resource } from '../../api/resource.ts'
import { clientLabel } from '../../lib/brains.ts'
import { type Charts, change, RANGES, rangeOf, shadeOf, stepLabel, sum, uses } from '../../lib/charts.ts'
import { pageHref } from '../../lib/markdown.ts'
import { formatNumber, locale } from '../../locale.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import {
  ChartCard,
  type Column,
  compact,
  Legend,
  OverTime,
  type Part,
  PartsBar,
  Spark,
  share,
  type Tile,
  TileMap,
} from '../../ui/charts.tsx'
import { Icon } from '../../ui/icons.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import type { Stats } from '../Home.tsx'
import { conflictsHref, sessionsHref } from '../journal/common.tsx'
import { memoryResource, percent } from '../MemoryHealth.tsx'
import { inboxHref } from '../proposals/data.ts'
import { reviewHref } from '../review/data.ts'
import { useFilters } from '../wiki/common.tsx'

const lang = () => (locale.value === 'es' ? 'es-ES' : 'en-GB')
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone

const chartsResource = (slug: string, days: number) =>
  resource<Charts>(`brain:${slug}:charts:${days}`, () =>
    api.call<Charts>('charts', { path: { slug }, query: { days, tz: zone } }),
  )

export function Range({ days, choose }: { days: number; choose: (days: number) => void }) {
  const o = T.overview
  return (
    <fieldset class="range" aria-label={o.range}>
      {RANGES.map((d) => (
        <button key={d} type="button" aria-pressed={d === days ? 'true' : 'false'} onClick={() => choose(d)}>
          {o.ranges[d]}
        </button>
      ))}
    </fieldset>
  )
}

export function useRange() {
  const f = useFilters(['days'] as const)
  const days = rangeOf(f.values.days)
  return { days, choose: (d: number) => f.set({ days: d === 7 ? '' : String(d) }) }
}

// The charts, asked for again when something happened in the brain (the overview says so by its cursor), at most twice a
// minute: a busy brain has events every second, and these are sums over days.
const AGAIN_MS = 30_000
function useCharts(slug: string, days: number, cursor: string | undefined) {
  const r = chartsResource(slug, days)
  useFresh(r)
  const last = useRef<{ slug: string; data: Charts } | null>(null)
  const asked = useRef(Date.now())
  const first = useRef(cursor)
  useEffect(() => {
    if (cursor === undefined || cursor === first.current) return
    first.current ??= cursor
    const t = setTimeout(
      () => {
        asked.current = Date.now()
        void r.reload()
      },
      Math.max(0, asked.current + AGAIN_MS - Date.now()),
    )
    return () => clearTimeout(t)
  }, [cursor, r.key])
  // Another period is asked for as it is made: the wait starts again from there.
  useEffect(() => {
    asked.current = Date.now()
    first.current = cursor
  }, [r.key])
  const now = r.data.value
  const failed = r.error.value
  const connected = online.value
  // What failed for lack of a connection comes when it is back.
  useEffect(() => {
    if (connected && failed && !now) void r.reload()
  }, [connected])
  if (now) last.current = { slug, data: now }
  // While another period comes, the one before stays, dimmed: the page does not jump.
  const data = now ?? (last.current?.slug === slug ? last.current.data : undefined)
  return { data, stale: !now && data !== undefined, error: failed, retry: () => void r.reload() }
}

type Kpi = {
  key: string
  n: number
  label: string
  href: string
  more?: { strong?: string; text?: string } | undefined
  spark?: number[]
  waits?: boolean
}

function KpiTile({ k }: { k: Kpi }) {
  return (
    <li>
      <a class={`kpi ${k.waits ? 'waits' : ''}`} href={k.href}>
        <strong class="kpi-n">{formatNumber(k.n)}</strong> {k.spark ? <Spark values={k.spark} /> : <span />}
        <span class="kpi-label">{k.label}</span>{' '}
        {k.more?.strong || k.more?.text ? (
          <span class="kpi-more">
            {k.more.strong ? <strong>{k.more.strong}</strong> : null} {k.more.text}
          </span>
        ) : null}
      </a>
    </li>
  )
}

const signed = (per: number) => `${per > 0 ? '+' : ''}${formatNumber(per)} %`

function Numbers({
  slug,
  stats,
  curator,
  charts,
}: {
  slug: string
  stats: Stats
  curator: boolean
  charts: Charts | undefined
}) {
  const o = T.overview
  const base = `/b/${encodeURIComponent(slug)}`
  const p = charts?.points ?? []
  const when = charts ? (o.inRange[charts.days] as string) : ''
  const versus = (now: number, before: number | undefined): Kpi['more'] => {
    const d = change(now, before)
    if (d === null) return { text: when }
    return d === 0 ? { text: o.same } : { text: o.versus(signed(d)) }
  }
  const grown = (of: 'pages' | 'entries') => charts?.added[of] ?? 0
  const more = (n: number): Kpi['more'] =>
    n > 0 ? { strong: o.added(formatNumber(n)), text: when } : { text: '' }
  const used = sum(p, uses)
  const changed = sum(p, (x) => x.changes)
  const [, conflicts] = o.conflicts(stats.conflicts)
  const [, pending] = o.pending(stats.pendingProposals)
  const [, later] = o.awaitingReview(stats.pendingReview ?? 0)
  // What waits for the person has its own row, above the figures.
  const waiting: (Kpi | null)[] = [
    stats.pendingProposals
      ? {
          key: 'pending',
          n: stats.pendingProposals,
          label: pending,
          href: inboxHref(slug),
          waits: true,
          more: { text: o.pendingHint },
        }
      : null,
    curator && stats.pendingReview
      ? {
          key: 'later',
          n: stats.pendingReview,
          label: later,
          href: reviewHref(slug),
          more: { text: o.awaitingReviewHint },
        }
      : null,
    stats.conflicts
      ? { key: 'conflicts', n: stats.conflicts, label: conflicts, href: conflictsHref(slug), waits: true }
      : null,
  ]
  const figures: (Kpi | null)[] = [
    {
      key: 'pages',
      n: stats.pages,
      label: o.tile.pages(stats.pages),
      href: `${base}/wiki`,
      spark: p.map((x) => x.pages),
      more: more(grown('pages')),
    },
    // Unknown until the charts come: never a nought that is not one.
    charts
      ? {
          key: 'uses',
          n: used,
          label: charts.own ? o.tile.ownUses(used) : o.tile.uses(used),
          href: `${base}/activity`,
          spark: p.map(uses),
          more: versus(used, charts?.before?.uses),
        }
      : null,
    charts
      ? {
          key: 'changes',
          n: changed,
          label: o.tile.changes(changed),
          href: `${base}/wiki/log`,
          spark: p.map((x) => x.changes),
          more: versus(changed, charts?.before?.changes),
        }
      : null,
    charts?.links
      ? {
          key: 'links',
          n: charts.links,
          label: o.tile.links(charts.links),
          href: `${base}/wiki/graph`,
          more: {
            text: o.perPage(
              formatNumber(charts.links / Math.max(1, stats.pages), { maximumFractionDigits: 1 }),
            ),
          },
        }
      : null,
    stats.entries
      ? {
          key: 'entries',
          n: stats.entries,
          label: o.tile.entries(stats.entries),
          href: stats.uncompiled ? `${sessionsHref(slug)}?uncompiled=1` : `${base}/journal`,
          spark: p.map((x) => x.entries),
          more: stats.uncompiled
            ? { strong: formatNumber(stats.uncompiled), text: o.uncompiled(stats.uncompiled)[1] }
            : more(grown('entries')),
        }
      : null,
  ]
  return (
    <section aria-labelledby="numbers-title">
      <h2 id="numbers-title" class="sr-only">
        {o.numbers}
      </h2>
      {[waiting, figures].map((row, i) =>
        row.some(Boolean) ? (
          <ul class="kpis" key={i === 0 ? 'waiting' : 'figures'}>
            {row.map((k) => (k ? <KpiTile key={k.key} k={k} /> : null))}
          </ul>
        ) : null,
      )}
    </section>
  )
}

const useSeries = (): Column[] => [
  { key: 'reads', label: T.overview.reads, slot: 1 },
  { key: 'searches', label: T.overview.searches, slot: 2 },
  { key: 'contexts', label: T.overview.contexts, slot: 3 },
]

// How well what agents are shown serves them: one line, only when there is something to say (D3).
function MemoryLine({ slug }: { slug: string }) {
  const m = T.memory
  const d = memoryResource(slug, 4).data.value
  if (!d) return null
  const misled = d.misleading.filter((x) => x.state === 'open').length
  if (d.usage.rate === null && !misled) return null
  return (
    <>
      {d.usage.rate === null ? null : `${m.overviewRate(percent(d.usage.rate) as string)}. `}
      {misled ? `${m.overviewMisled(misled)}. ` : null}
      <a href={`/b/${encodeURIComponent(slug)}/memory`}>{T.overview.openMemory}</a>
    </>
  )
}

function UseChart({ c, slug, curator }: { c: Charts; slug: string; curator: boolean }) {
  const o = T.overview
  const series = useSeries()
  const total = sum(c.points, uses)
  const when = o.inRange[c.days] as string
  const say = (at: string, long: boolean) => stepLabel(at, c.step, lang(), long)
  return (
    <ChartCard
      class="w8"
      title={o.useTitle}
      about={c.own ? o.useOwn : o.useAbout}
      table={{
        head: [o.dayCol, ...series.map((s) => s.label)],
        rows: total ? c.points.map((p) => [say(p.at, true), p.reads, p.searches, p.contexts]).reverse() : [],
      }}
      legend={
        total ? (
          <Legend
            items={series.map((s) => ({
              label: s.label,
              mark: `viz-${s.slot}`,
              value: compact(sum(c.points, (p) => p[s.key as 'reads'])),
            }))}
          />
        ) : null
      }
      note={curator ? <MemoryLine slug={slug} /> : null}
    >
      {total ? (
        <OverTime
          points={c.points}
          series={series}
          value={(p, k) => p[k as 'reads']}
          words={(p, long) => say(p.at, long)}
          label={o.useSays(total, when)}
          height={280}
        />
      ) : (
        <div class="quiet-empty">
          <p>{c.own ? o.noOwnUse : o.noUse}</p>
          <p class="muted">{o.noUseHow}</p>
        </div>
      )}
    </ChartCard>
  )
}

function KeysCard({ c }: { c: Charts }) {
  const o = T.overview
  const most = Math.max(1, ...c.keys.map(uses))
  const series = useSeries()
  const nameOf = (k: Charts['keys'][number]) =>
    k.name === 'web' ? o.webName : k.name === 'key' ? o.someKey : (clientLabel(k.name) ?? o.someKey)
  return (
    <ChartCard
      class="w4"
      title={o.keysTitle}
      about={c.own ? o.useOwn : o.keysAbout}
      table={{
        head: [o.keyCol, o.ownerCol, ...series.map((s) => s.label)],
        rows: c.keys.map((k) => [nameOf(k), k.who, k.reads, k.searches, k.contexts]),
      }}
      note={c.keysLeft.keys ? `${o.otherKeys(c.keysLeft.keys)} · ${formatNumber(c.keysLeft.uses)}` : null}
    >
      {c.keys.length ? (
        <ol class="ranking">
          {c.keys.map((k) => (
            <li key={`${k.name}:${k.who}`}>
              <span class="name" title={`${nameOf(k)} · ${k.who}`}>
                {nameOf(k)} <span class="muted small">{k.who}</span>
              </span>
              <span class="n">{formatNumber(uses(k))}</span>
              <span class="meter">
                <span style={{ display: 'block', width: `${(uses(k) / most) * 100}%` }}>
                  <PartsBar
                    parts={series.map((s) => ({
                      label: s.label,
                      n: k[s.key as 'reads'],
                      mark: `viz-${s.slot}`,
                    }))}
                  />
                </span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p class="quiet-empty">{c.own ? o.noOwnUse : o.noUse}</p>
      )}
    </ChartCard>
  )
}

function MapCard({ c, slug }: { c: Charts; slug: string }) {
  const o = T.overview
  const tiles: Tile[] = c.areas.map((a) => {
    const part = share(a.current, a.count)
    return {
      key: a.area,
      name: a.title ?? a.area,
      n: a.count,
      shade: shadeOf(a.current, a.count),
      words: o.mapWords(a.count, part),
      // An area with a page of its own opens it; else, its pages in the list.
      href: a.title
        ? pageHref(slug, a.area)
        : `/b/${encodeURIComponent(slug)}/wiki?area=${encodeURIComponent(a.area)}`,
    }
  })
  const all = c.areas.length + c.areasLeft.areas
  return (
    <ChartCard
      class="w8"
      title={o.mapTitle}
      about={o.mapAbout(all)}
      table={{
        head: [o.areaCol, o.pagesCol, o.currentCol],
        rows: c.areas.map((a) => [a.title ?? a.area, a.count, share(a.current, a.count)]),
      }}
      legend={
        <p class="shade-scale">
          <span>{o.mapFrom}</span>
          <span aria-hidden="true">
            {[0, 1, 2, 3, 4].map((s) => (
              <i key={s} class={`shade-${s}`} />
            ))}
          </span>
          <span>{o.mapTo}</span>
        </p>
      }
    >
      <TileMap
        tiles={tiles}
        label={o.mapTitle}
        height={c.areas.length > 12 ? 460 : 300}
        note={(shown) => {
          const hidden = c.areas.slice(shown)
          const left = hidden.length + c.areasLeft.areas
          return left
            ? `${o.mapHow} ${o.mapRest(left, c.areasLeft.pages + sum(hidden, (a) => a.count))}`
            : o.mapHow
        }}
      />
    </ChartCard>
  )
}

function StateCard({ c }: { c: Charts }) {
  const o = T.overview
  const partsOf = (t: { current: number; stale: number; superseded: number }): Part[] => [
    { label: o.current, n: t.current, mark: 'state-current' },
    { label: o.stale, n: t.stale, mark: 'state-stale' },
    { label: o.superseded, n: t.superseded, mark: 'state-superseded' },
  ]
  const whole = {
    current: sum(c.types, (t) => t.current),
    stale: sum(c.types, (t) => t.stale),
    superseded: sum(c.types, (t) => t.superseded),
  }
  const all = partsOf(whole)
  return (
    <ChartCard
      class="w4"
      title={o.stateTitle}
      table={{
        head: [o.typeCol, o.current, o.stale, o.superseded],
        rows: c.types.map((t) => [o.types[t.type] ?? t.type, t.current, t.stale, t.superseded]),
      }}
    >
      <PartsBar parts={all} tall />
      <div style={{ marginTop: '12px' }}>
        <Legend
          items={all
            .filter((p) => p.n)
            .map((p) => ({ label: p.label, mark: p.mark, value: formatNumber(p.n) }))}
        />
      </div>
      <ul class="state-types">
        {c.types.map((t) => (
          <li key={t.type}>
            <span>{o.types[t.type] ?? t.type}</span>
            <span class="n">{formatNumber(t.current + t.stale + t.superseded)}</span>
            <PartsBar parts={partsOf(t)} />
          </li>
        ))}
      </ul>
    </ChartCard>
  )
}

function ReadCard({ c, slug }: { c: Charts; slug: string }) {
  const o = T.overview
  const most = Math.max(1, ...c.read.map((p) => p.reads))
  return (
    <ChartCard
      class="w6"
      title={o.readTitle}
      about={c.own ? o.useOwn : o.readAbout}
      table={{ head: [o.pageCol, o.timesCol], rows: c.read.map((p) => [p.title, p.reads]) }}
    >
      {c.read.length ? (
        <ol class="ranking">
          {c.read.map((p) => (
            <li key={p.address}>
              <a class="name" href={pageHref(slug, p.address)} title={p.title}>
                {p.title}
              </a>
              <span class="n">
                {formatNumber(p.reads)}
                <span class="sr-only"> {o.reads.toLowerCase()}</span>
              </span>
              <span class="meter">
                <span class="parts-bar" style={{ width: `${(p.reads / most) * 100}%` }}>
                  <span class="viz-1" />
                </span>
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p class="quiet-empty">{c.own ? o.noOwnRead : o.noRead}</p>
      )}
    </ChartCard>
  )
}

function GrowthCard({ c }: { c: Charts }) {
  const o = T.overview
  const say = (at: string, long: boolean) => stepLabel(at, c.step, lang(), long)
  return (
    <ChartCard
      class="w6"
      title={o.growthTitle}
      table={{
        head: [o.dayCol, o.pagesCol],
        rows: c.points.map((p) => [say(p.at, true), p.pages]).reverse(),
      }}
    >
      <OverTime
        area
        points={c.points}
        series={[{ key: 'pages', label: o.pagesCol, slot: 1 }]}
        value={(p) => p.pages}
        words={(p, long) => say(p.at, long)}
        label={o.growthSays(c.points.at(-1)?.pages ?? 0)}
        height={380}
      />
    </ChartCard>
  )
}

const HEALTH_ORDER = [
  'broken',
  'conflicts',
  'orphans',
  'stale',
  'unavailableSources',
  'long',
  'similarTitles',
]

function HealthCard({ slug, health }: { slug: string; health: Record<string, number> }) {
  const o = T.overview
  const found = HEALTH_ORDER.filter((k) => (health[k] ?? 0) > 0)
  const base = `/b/${encodeURIComponent(slug)}/health`
  return (
    <section class="card pad chart-card" aria-labelledby="health-title">
      <header class="chart-head">
        <div class="chart-title">
          <h2 id="health-title" class="sec-title">
            {o.healthTitle}
          </h2>
          <p class="sec-about">{o.healthMeta(found.length)}</p>
        </div>
      </header>
      {found.length === 0 ? (
        <p class="quiet-empty">{o.healthy}</p>
      ) : (
        <ul class="health-list">
          {found.map((k) => {
            const n = health[k] ?? 0
            const words = o.health[k]?.(n) ?? k
            return (
              <li key={k}>
                <a href={`${base}#health-${k}`}>
                  <strong>{formatNumber(n)}</strong> <span>{words.replace(/^[\d.,\s]+/, '')}</span>
                  <Icon name="chevron" size={16} class="icon" />
                </a>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

export function Board({
  slug,
  days,
  cursor,
  curator,
  stats,
  health,
}: {
  slug: string
  days: number
  cursor: string | undefined
  curator: boolean
  stats: Stats
  health: Record<string, number>
}) {
  const charts = useCharts(slug, days, cursor)
  const c = charts.data
  const pages = c !== undefined && c.types.length > 0
  return (
    <>
      <Numbers slug={slug} stats={stats} curator={curator} charts={c} />
      {charts.stale && charts.error ? (
        <ErrorState error={charts.error} onRetry={charts.retry} focus={false} />
      ) : null}
      <div class="board" data-stale={charts.stale ? '' : undefined}>
        {!c ? (
          charts.error ? (
            <ErrorState error={charts.error} onRetry={charts.retry} focus={false} />
          ) : (
            <Skeleton rows={6} />
          )
        ) : (
          <>
            <UseChart c={c} slug={slug} curator={curator} />
            {pages ? <StateCard c={c} /> : <KeysCard c={c} />}
            {pages ? <MapCard c={c} slug={slug} /> : null}
          </>
        )}
        <div class="board-side w4">
          {c && pages ? <KeysCard c={c} /> : null}
          <HealthCard slug={slug} health={health} />
        </div>
        {c ? <ReadCard c={c} slug={slug} /> : null}
        {c && pages ? <GrowthCard c={c} /> : null}
      </div>
    </>
  )
}
