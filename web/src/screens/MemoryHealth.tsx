// Memory health (spec learning-memory E, plan §11.4.3; T029). Who: the curators of a brain. Job: see whether what the
// brain shows its agents gets used, what misled them and what needs a look, and act on it. Done when: the curator has
// read the figures and, for each item that misled, opened where it is corrected, edited or forgotten. List first: the
// key figures, then the lists, then the weekly series as a chart with its table, then the cuts as tables. Figures of
// later versions say so instead of showing a number. The same answer as the API (CA-E2).
import { useState } from 'preact/hooks'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { online } from '../session.ts'
import { T } from '../text.ts'
import { Dash } from '../ui/Dash.tsx'
import { SectionHead } from '../ui/Section.tsx'
import { viewState } from '../ui/state.ts'
import { Empty, ErrorState, Skeleton } from '../ui/states.tsx'
import { reviewHref } from './review/data.ts'
import { useBrain } from './wiki/common.tsx'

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
export type MemoryHealth = {
  window: { from: string; to: string; weeks: number }
  usage: { rate: number | null; used: number; shown: number; byType: Cut[]; byVia: Cut[]; byOrigin: Cut[] }
  sessions: { declared: number; undeclared: number }
  weeks: Week[]
  moved: { entries: number; pages: number }
  mostUsed: { kind: 'entry' | 'page'; id: string; title: string; for: string; against: string }[]
  misleading: {
    kind: 'entry' | 'page'
    id: string
    title: string
    note: string
    at: string
    links: { correct: string; edit: string; forget: string }
  }[]
  expiringSoon: { id: string; title: string; type: string; lapsesAt: string }[]
  awaitingReview: number
  candidates: null
  sleep: null
  availableFrom: { candidates: string; sleep: string }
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

function Rate({ r }: { r: number | null }) {
  const p = percent(r)
  return p ? p : <Dash />
}

function CutTable({ title, rows, label }: { title: string; rows: Cut[]; label: (k: string) => string }) {
  const m = T.memory
  return (
    <>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a table wider than a phone scrolls sideways inside its frame; the keyboard must be able to scroll it too */}
      <section class="table-scroll memory-cut" tabIndex={0} aria-label={m.tableOf(title)}>
        <table class="data-table" aria-label={title}>
          <caption class="memory-caption">{title}</caption>
          <thead>
            <tr>
              <th scope="col">{m.cols.key}</th>
              <th scope="col" class="num">
                {m.cols.used}
              </th>
              <th scope="col" class="num">
                {m.cols.shown}
              </th>
              <th scope="col" class="num">
                {m.cols.rate}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((c) => (
              <tr key={c.key}>
                <th scope="row">{label(c.key)}</th>
                <td class="num">{c.used}</td>
                <td class="num">{c.shown}</td>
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

// The weekly rate as bars: decoration for the eye, named as a whole; every figure is in the table after it.
function Chart({ weeks }: { weeks: Week[] }) {
  const w = 24
  const gap = 8
  const h = 96
  const width = weeks.length * (w + gap)
  return (
    <figure class="memory-chart">
      <svg
        role="img"
        aria-label={T.memory.seriesChart}
        viewBox={`0 0 ${width} ${h + 2}`}
        preserveAspectRatio="none"
      >
        <line x1="0" y1={h + 1} x2={width} y2={h + 1} class="memory-axis" />
        {weeks.map((x, i) =>
          x.rate === null ? null : (
            <rect
              key={x.week}
              x={i * (w + gap)}
              y={h - Math.max(1, x.rate * h)}
              width={w}
              height={Math.max(1, x.rate * h)}
              class="memory-bar"
            />
          ),
        )}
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
      <p class="lead screen-lead">{m.lead}</p>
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
          </Empty>
          <Later data={data} />
        </>
      ) : data ? (
        <Ready slug={slug} data={data} />
      ) : null}
    </>
  )
}

function Later({ data }: { data: MemoryHealth }) {
  const m = T.memory
  return (
    <section class="memory-section" aria-labelledby="memory-later">
      <SectionHead id="memory-later" title={m.later} />
      <ul class="tiles memory-later">
        {(
          [
            [m.candidates, data.candidates],
            [m.sleep, data.sleep],
          ] as const
        ).map(([label]) => (
          <li key={label}>
            <span class="tile">
              <span class="tile-label">{label}</span>
              <span class="muted">{m.arrives}</span>
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Ready({ slug, data }: { slug: string; data: MemoryHealth }) {
  const m = T.memory
  const u = data.usage
  return (
    <>
      {data.silence.alert ? (
        <div class="alert warn" role="note">
          <span class="kind">{T.kind.warning}</span>
          <span>{m.silenceAlert}</span>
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
            </span>
          </li>
          <li>
            <span class="tile">
              <strong class="tile-n">{data.sessions.undeclared}</strong>
              <span class="tile-label">{m.undeclared}</span>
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
          <li>
            <a class="tile" href={reviewHref(slug)}>
              <strong class="tile-n">{data.awaitingReview}</strong>
              <span class="tile-label">{m.waiting}</span>
            </a>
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
            {data.misleading.map((x) => (
              <li key={`${x.id}-${x.at}`}>
                <p class="list-title">{x.title}</p>
                <p>{x.note}</p>
                <p class="meta">
                  {m.markedOn(T.dateTime(x.at))} ·{' '}
                  <a href={x.links.correct} aria-label={`${m.correct}: ${x.title}`}>
                    {m.correct}
                  </a>{' '}
                  ·{' '}
                  <a href={x.links.edit} aria-label={`${m.edit}: ${x.title}`}>
                    {m.edit}
                  </a>{' '}
                  ·{' '}
                  <a href={x.links.forget} aria-label={`${m.forget}: ${x.title}`}>
                    {m.forget}
                  </a>
                </p>
              </li>
            ))}
          </ul>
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
                  <a
                    href={
                      x.kind === 'entry'
                        ? `/b/${encodeURIComponent(slug)}/journal/entries/${x.id}`
                        : `/b/${encodeURIComponent(slug)}/pages/${x.id}`
                    }
                  >
                    {x.title}
                  </a>
                </p>
                <p class="meta mono">{m.forAgainst(x.for, x.against)}</p>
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
            {data.expiringSoon.map((x) => (
              <li key={x.id}>
                <p class="list-title">
                  <a href={`/b/${encodeURIComponent(slug)}/journal/entries/${x.id}`}>{x.title}</a>
                </p>
                <p class="meta">
                  {x.type} · {m.lapses(T.dateTime(x.lapsesAt))}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section class="memory-section" aria-labelledby="memory-series">
        <SectionHead id="memory-series" title={m.series} about={m.seriesAbout} />
        <Chart weeks={data.weeks} />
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
              {data.weeks.map((x) => (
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
        <SectionHead id="memory-cuts" title={m.cuts} />
        <div class="memory-cuts">
          <CutTable title={m.byType} rows={u.byType} label={(k) => k} />
          <CutTable title={m.byVia} rows={u.byVia} label={(k) => m.via[k] ?? k} />
          <CutTable title={m.byOrigin} rows={u.byOrigin} label={(k) => m.origin[k] ?? k} />
        </div>
      </section>

      <Later data={data} />
    </>
  )
}
