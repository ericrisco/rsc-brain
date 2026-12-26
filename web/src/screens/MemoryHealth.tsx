// Memory use (spec learning-memory E, plan §11.4.3; T029; usability T2). Who: the curators of a brain. Job: see whether what the
// brain shows its agents gets used, what misled them and what needs a look, and act on it. Done when: the curator has
// read the figures and, for each item that misled, opened where it is corrected, edited or forgotten. List first: the
// key figures, then the lists, then the weekly series as a chart with its table, then the cuts as tables. Figures of
// later versions say so instead of showing a number. The same answer as the API (CA-E2).
import { useState } from 'preact/hooks'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { clip } from '../lib/clip.ts'
import { type Candidates, notAllOf, usefulness } from '../lib/memory.ts'
import { online } from '../session.ts'
import { T } from '../text.ts'
import { Dash } from '../ui/Dash.tsx'
import { SectionHead } from '../ui/Section.tsx'
import { viewState } from '../ui/state.ts'
import { Empty, ErrorState, Skeleton } from '../ui/states.tsx'
import { HealthNav, useBrain } from './wiki/common.tsx'

type Cut = { key: string; used: number; shown: number; rate: number | null }
type Week = {
  week: string
  used: number
  shown: number
  rate: number | null
  declared: number
  undeclared: number
  facts: number
}
type Rated = {
  kind: 'entry' | 'page'
  id: string
  title: string
  for: string
  against: string
  address?: string
}
export type MemoryHealth = {
  window: { from: string; to: string; weeks: number }
  usage: { rate: number | null; used: number; shown: number; byType: Cut[]; byVia: Cut[]; byOrigin: Cut[] }
  sessions: { declared: number; undeclared: number }
  weeks: Week[]
  moved: { entries: number; pages: number }
  mostUsed: Rated[]
  mostUseful: (Rated & { usefulness: number })[]
  misleading: {
    kind: 'entry' | 'page'
    id: string
    title: string
    address?: string
    note: string
    at: string
    links: { correct: string; edit: string; forget: string }
    by: { name: string; session: string }
    state: 'open' | 'corrected' | 'forgotten'
  }[]
  expiringSoon: { id: string; title: string; type: string; lapsesAt: string }[]
  candidates: Candidates
  sleep: null
  availableFrom: { sleep: string }
  silence: { lastFactAt: string | null; alert: boolean }
}

export const WEEK_CHOICES = [4, 12, 26, 52] as const

export const memoryResource = (slug: string, weeks: number) =>
  resource<MemoryHealth>(`brain:${slug}:memory:${weeks}`, () =>
    api.call<MemoryHealth>('memoryHealth', { path: { slug }, query: { weeks } }),
  )

// A rate as a whole percentage; none when nothing was shown.
export const percent = (r: number | null) => (r === null ? null : `${Math.round(r * 100)}%`)
const day = (d: string) => T.date(`${d}T00:00:00Z`)
const short = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })

// The weeks shown: from the first one with anything in it (the window chosen still bounds them).
export function shownWeeks(weeks: Week[]): Week[] {
  const first = weeks.findIndex((w) => w.shown || w.declared || w.undeclared || w.facts)
  return first <= 0 ? weeks : weeks.slice(first)
}

// Where the rate went: from the first week with a rate to the last one, in words.
export function trend(weeks: Week[]): string | null {
  const rated = weeks.filter((w) => w.rate !== null)
  if (rated.length < 2) return null
  const a = rated[0] as Week
  const b = rated.at(-1) as Week
  const span = Math.round((Date.parse(b.week) - Date.parse(a.week)) / (7 * 86_400_000)) + 1
  const [pa, pb] = [percent(a.rate) as string, percent(b.rate) as string]
  if (pa === pb) return T.memory.trendSteady(pb, span)
  return (b.rate ?? 0) > (a.rate ?? 0) ? T.memory.trendUp(pa, pb, span) : T.memory.trendDown(pa, pb, span)
}

// Least used first; what was never shown at the end.
export const byRate = (rows: Cut[]) =>
  [...rows].sort((x, y) => (x.rate ?? 2) - (y.rate ?? 2) || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0))

const entryHref = (slug: string, id: string) =>
  `/b/${encodeURIComponent(slug)}/journal/entries/${encodeURIComponent(id)}`
const itemHref = (slug: string, x: { kind: 'entry' | 'page'; id: string; address?: string }) =>
  x.kind === 'page' && x.address ? `/b/${encodeURIComponent(slug)}/pages/${x.address}` : entryHref(slug, x.id)

function Rate({ r }: { r: number | null }) {
  const p = percent(r)
  return p ? p : <Dash />
}

function CutTable({
  title,
  head,
  rows,
  label,
}: {
  title: string
  head: string
  rows: Cut[]
  label: (k: string) => string
}) {
  const m = T.memory
  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a table wider than a phone scrolls sideways inside its frame; the keyboard must be able to scroll it too */}
      <section class="table-scroll memory-cut" tabIndex={0} aria-label={m.tableOf(title)}>
        <table class="data-table" aria-label={title}>
          <thead>
            <tr>
              <th scope="col">{head}</th>
              <th scope="col" class="num">
                {m.cols.used}
              </th>
              <th scope="col" class="num">
                {m.cols.rate}
              </th>
            </tr>
          </thead>
          <tbody>
            {byRate(rows).map((c) => (
              <tr key={c.key}>
                <th scope="row">{label(c.key)}</th>
                <td class="num">{m.usedOf(c.used, c.shown)}</td>
                <td class="num">
                  <Rate r={c.rate} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  )
}

// The weekly rate as bars, each with its % above and its week below; every figure is in the table after it.
function Chart({ weeks }: { weeks: Week[] }) {
  const w = 40
  const gap = 12
  const h = 96
  const top = 16
  const bottom = 18
  const width = weeks.length * (w + gap)
  return (
    <figure class="memory-chart">
      <svg
        role="img"
        aria-label={T.memory.seriesChart}
        viewBox={`0 0 ${width} ${top + h + bottom}`}
        style={{ maxWidth: `${width}px` }}
      >
        <line x1="0" y1={top + h + 1} x2={width} y2={top + h + 1} class="memory-axis" />
        {weeks.map((x, i) => {
          const bar = x.rate === null ? 0 : Math.max(1, x.rate * h)
          const cx = i * (w + gap) + w / 2
          return (
            <g key={x.week}>
              {x.rate === null ? null : (
                <>
                  <rect x={i * (w + gap)} y={top + h - bar} width={w} height={bar} class="memory-bar" />
                  <text x={cx} y={top + h - bar - 4} class="memory-label" text-anchor="middle">
                    {percent(x.rate)}
                  </text>
                </>
              )}
              <text x={cx} y={top + h + bottom - 2} class="memory-label" text-anchor="middle">
                {short(x.week)}
              </text>
            </g>
          )
        })}
      </svg>
    </figure>
  )
}

export function MemoryHealthScreen({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  const [weeks, setWeeks] = useState<number>(12)
  const r = memoryResource(slug, weeks)
  useFresh(r)
  if (!brain) return gate
  const m = T.memory
  const data = r.data.value
  const state = viewState({
    loading: r.loading.value,
    data,
    error: r.error.value,
    online: online.value,
    isEmpty: (d) =>
      d.usage.shown === 0 && d.sessions.declared + d.sessions.undeclared === 0 && d.mostUsed.length === 0,
  })
  return (
    <>
      <div class="title-row start">
        <h1 class="title">{m.title}</h1>
      </div>
      <p class="lead">{m.lead}</p>
      <HealthNav brain={brain} at="memory" />
      <div class="memory-controls">
        <label class="field-inline">
          <span>{m.weeks}</span>{' '}
          <select
            value={String(weeks)}
            onChange={(e) => setWeeks(Number((e.target as HTMLSelectElement).value))}
          >
            {WEEK_CHOICES.map((n) => (
              <option key={n} value={String(n)}>
                {m.weeksOption(n)}
              </option>
            ))}
          </select>
        </label>
        {data ? (
          <span class="muted small">{m.window(day(data.window.from), day(data.window.to))}</span>
        ) : null}
      </div>
      {state === 'loading' ? (
        <Skeleton rows={4} />
      ) : state === 'error' || state === 'offline' || state === 'forbidden' ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : null
      ) : state === 'empty' && data ? (
        <>
          <Empty title={m.emptyTitle}>
            <p>{m.emptyLead}</p>
            <p>
              <a class="button secondary" href="/connect">
                {m.connect}
              </a>
            </p>
          </Empty>
          <Later />
        </>
      ) : data ? (
        <Ready slug={slug} data={data} />
      ) : null}
    </>
  )
}

function Later() {
  const m = T.memory
  return (
    <section class="memory-section" aria-labelledby="memory-later">
      <SectionHead id="memory-later" title={m.later} />
      <ul class="tiles memory-later">
        {([[m.sleep, m.sleepAbout]] as const).map(([label, about]) => (
          <li key={label}>
            <span class="tile">
              <span class="tile-label">{label}</span>
              <span class="small">{about}</span>
              <span class="muted small">{m.arrives}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

// A link that reads as a small button: 32 px high (44 on touch screens).
function Act({ href, label, title }: { href: string; label: string; title: string }) {
  return (
    <a class="memory-act" href={href} aria-label={`${label}: ${title}`}>
      {label}
    </a>
  )
}

function Ready({ slug, data }: { slug: string; data: MemoryHealth }) {
  const m = T.memory
  const u = data.usage
  const weeks = shownWeeks(data.weeks)
  const t = trend(data.weeks)
  const sessions = `/b/${encodeURIComponent(slug)}/journal`
  const back = `from=memory`
  const more = notAllOf(data.candidates)
  return (
    <>
      {data.silence.alert ? (
        <div class="alert warn" role="note">
          <span class="kind">{T.kind.warning}</span>
          <span>
            {data.silence.lastFactAt ? m.silenceSince(T.dateTime(data.silence.lastFactAt)) : m.silenceWeek}
          </span>
          <span>
            <a href={sessions}>{m.seeSessions}</a> · <a href="/connect">{m.howAgents}</a>
          </span>
        </div>
      ) : null}
      <section class="card pad memory-section" aria-labelledby="memory-figures">
        <SectionHead
          id="memory-figures"
          title={m.figures}
          about={m.figuresAbout}
          meta={data.silence.lastFactAt ? m.lastFact(T.dateTime(data.silence.lastFactAt)) : m.noFact}
        />
        <ul class="tiles">
          <li>
            <span class="tile">
              <strong class="tile-n">{percent(u.rate) ?? <Dash />}</strong>
              <span class="tile-label">{m.rate}</span>
              <span class="muted small">{u.rate === null ? m.noRate : m.rateOf(u.used, u.shown)}</span>
              {t ? <span class="small">{t}</span> : null}
            </span>
          </li>
          <li>
            <span class="tile">
              <strong class="tile-n">{data.sessions.undeclared}</strong>
              <span class="tile-label">{m.undeclared}</span>
              <span class="muted small">{m.undeclaredWhy}</span>
              <span class="small">
                <a href={sessions}>{m.seeSessions}</a> · <a href="/connect">{m.howAgents}</a>
              </span>
              <span class="muted small">{m.declared(data.sessions.declared)}</span>
            </span>
          </li>
          <li>
            <span class="tile">
              <strong class="tile-n">{data.moved.entries + data.moved.pages}</strong>
              <span class="tile-label">{m.moved}</span>
              <span class="muted small">{m.movedOf(data.moved.entries, data.moved.pages)}</span>
            </span>
          </li>
        </ul>
      </section>

      <section class="memory-section" aria-labelledby="memory-misleading">
        <SectionHead
          id="memory-misleading"
          title={m.misleading}
          about={m.misleadingAbout}
          meta={String(data.misleading.length)}
        />
        {data.misleading.length === 0 ? (
          <p class="muted">{m.noMisleading}</p>
        ) : (
          <ul class="list">
            {data.misleading.map((x) => {
              const note = encodeURIComponent(x.note)
              return (
                <li key={`${x.id}-${x.at}`} data-state={x.state}>
                  <p class="list-title">
                    <a href={`${itemHref(slug, x)}#evidence`} {...clip(x.title)}>
                      {x.title}
                    </a>{' '}
                    {x.state === 'corrected' ? (
                      <span class="tag ok">{m.corrected}</span>
                    ) : x.state === 'forgotten' ? (
                      <span class="tag">{m.forgotten}</span>
                    ) : null}
                  </p>
                  <p>{x.note}</p>
                  <p class="meta">{m.markedBy(x.by.name, T.dateTime(x.at))}</p>
                  {x.state === 'open' ? (
                    <p class="memory-acts">
                      <Act
                        href={`${x.links.correct}&note=${note}&${back}`}
                        label={m.correct}
                        title={x.title}
                      />
                      {x.kind === 'entry' ? (
                        <>
                          <Act href={`${x.links.edit}?edit=1&${back}`} label={m.edit} title={x.title} />
                          <Act
                            href={`${x.links.forget}?forget=1&why=${note}&${back}`}
                            label={m.forget}
                            title={x.title}
                          />
                        </>
                      ) : (
                        <Act href={x.links.edit} label={m.edit} title={x.title} />
                      )}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-candidates">
        <SectionHead
          id="memory-candidates"
          title={m.candidates}
          about={m.candidatesAbout}
          meta={String(data.candidates.count)}
        />
        {data.candidates.items.length === 0 ? (
          <p class="muted">{m.noCandidates}</p>
        ) : (
          <>
            <p>{m.candidatesHow}</p>
            {more ? <p class="muted">{more}</p> : null}
            <ol class="list">
              {data.candidates.items.map((x) => (
                <li key={x.id}>
                  <p class="list-title">
                    <a href={entryHref(slug, x.id)} {...clip(x.title)}>
                      {x.title}
                    </a>
                  </p>
                  <p class="meta">
                    {x.type} · {usefulness(x.usefulness)} · {m.usedIn(x.sessions)}
                  </p>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-useful">
        <SectionHead
          id="memory-useful"
          title={m.mostUseful}
          about={m.mostUsefulAbout}
          meta={String(data.mostUseful.length)}
        />
        {data.mostUseful.length === 0 ? (
          <p class="muted">{m.noMostUseful}</p>
        ) : (
          <ol class="list">
            {data.mostUseful.map((x) => (
              <li key={x.id}>
                <p class="list-title">
                  <a href={itemHref(slug, x)} {...clip(x.title)}>
                    {x.title}
                  </a>
                </p>
                <p class="meta">
                  {usefulness(x.usefulness)} · <a href={`${itemHref(slug, x)}#evidence`}>{m.howRated}</a>
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-most">
        <SectionHead
          id="memory-most"
          title={m.mostUsed}
          about={m.mostUsedAbout}
          meta={String(data.mostUsed.length)}
        />
        {data.mostUsed.length === 0 ? (
          <p class="muted">{m.noMostUsed}</p>
        ) : (
          <ol class="list">
            {data.mostUsed.map((x) => (
              <li key={x.id}>
                <p class="list-title">
                  <a href={itemHref(slug, x)} {...clip(x.title)}>
                    {x.title}
                  </a>
                </p>
                <p class="meta">
                  <span class="mono">{m.forAgainst(x.for, x.against)}</span> ·{' '}
                  <a href={`${itemHref(slug, x)}#evidence`}>{m.howRated}</a>
                </p>
              </li>
            ))}
          </ol>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-expiring">
        <SectionHead
          id="memory-expiring"
          title={m.expiring}
          about={m.expiringAbout}
          meta={String(data.expiringSoon.length)}
        />
        {data.expiringSoon.length === 0 ? (
          <p class="muted">{m.noExpiring}</p>
        ) : (
          <ul class="list">
            {data.expiringSoon.map((x) => {
              const days = Math.max(1, Math.ceil((Date.parse(x.lapsesAt) - Date.now()) / 86_400_000))
              return (
                <li key={x.id}>
                  <p class="list-title">
                    <a href={entryHref(slug, x.id)}>{x.title}</a>
                  </p>
                  <p class="meta">
                    {x.type} · {m.lapses(T.date(x.lapsesAt), days)} ·{' '}
                    <a href={`${entryHref(slug, x.id)}?dates=1`} aria-label={`${m.extend}: ${x.title}`}>
                      {m.extend}
                    </a>
                  </p>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-series">
        <SectionHead id="memory-series" title={m.series} about={m.seriesAbout} />
        <Chart weeks={weeks} />
        {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a table wider than a phone scrolls sideways inside its frame; the keyboard must be able to scroll it too */}
        <section class="table-scroll" tabIndex={0} aria-label={m.tableOf(m.series)}>
          <table class="data-table" aria-label={m.series}>
            <thead>
              <tr>
                <th scope="col">{m.cols.week}</th>
                {(['used', 'shown', 'rate', 'declared', 'undeclared', 'facts'] as const).map((k) => (
                  <th key={k} scope="col" class="num">
                    {m.cols[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {weeks.map((x) => (
                <tr key={x.week}>
                  <th scope="row">{day(x.week)}</th>
                  <td class="num">{x.used}</td>
                  <td class="num">{x.shown}</td>
                  <td class="num">
                    <Rate r={x.rate} />
                  </td>
                  <td class="num">{x.declared}</td>
                  <td class="num">{x.undeclared}</td>
                  <td class="num">{x.facts}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </section>

      <section class="memory-section" aria-labelledby="memory-cuts">
        <SectionHead id="memory-cuts" title={m.cuts} about={m.cutsAbout} />
        <div class="memory-cuts">
          <CutTable title={m.byType} head={m.cols.type} rows={u.byType} label={(k) => k} />
          <CutTable title={m.byVia} head={m.cols.via} rows={u.byVia} label={(k) => m.via[k] ?? k} />
          <CutTable
            title={m.byOrigin}
            head={m.cols.origin}
            rows={u.byOrigin}
            label={(k) => m.origin[k] ?? k}
          />
        </div>
      </section>

      <Later />
    </>
  )
}
