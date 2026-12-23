// A wiki too big to list whole (spec web-decidir-brain-factory, B2). Who: any member. Job: find the page they want among
// thousands. Done when: they open it. The areas come first, the one written last at the top, each with how many pages it
// holds and how many nobody has reviewed; an area opens as a list that grows by pages, and the filters search the whole
// wiki on the server. What is open or filtered lives in the address, so it can be sent and «back» works.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { ago } from '../../lib/brains.ts'
import { clip } from '../../lib/clip.ts'
import { PAGE_STATUSES, PAGE_TYPES } from '../../lib/wiki.ts'
import { T } from '../../text.ts'
import { Empty, ErrorState, Skeleton } from '../../ui/states.tsx'
import { More, usePages } from '../journal/Lists.tsx'
import { mapHref, pageHref, ReviewTag, StatusTag, useFilters } from './common.tsx'
import { type Listing, type MapArea, type MapAreas, type PageRow, pagesResource } from './data.ts'

const PER = 50
// How many areas show at first.
const AREAS = 40

function Pages({
  slug,
  query,
  onClear,
}: {
  slug: string
  query: Record<string, string>
  onClear: () => void
}) {
  const w = T.wiki
  const key = JSON.stringify(query)
  const asked = useMemo(() => ({ ...query, limit: String(PER) }), [key])
  const r = pagesResource(slug, asked)
  useFresh(r)
  const p = usePages<PageRow>(
    r.data.value,
    (cursor) => api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: { ...asked, cursor } }),
    (x) => x.address,
  )
  if (!p.first)
    return r.error.value ? (
      <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
    ) : (
      <Skeleton rows={6} />
    )
  if (!p.items.length) return <Empty title={w.emptyTitle} filtered onClear={onClear} />
  return (
    <section class="card pad" aria-label={w.pages(p.first.total)}>
      <p class="meta" role="status">
        {w.pages(p.first.total)}
      </p>
      <ul class="list flat-pages">
        {p.items.map((x) => (
          <li key={x.address}>
            <p class="list-title">
              <a href={pageHref(slug, x.address)} {...clip(x.title)}>
                {x.title}
              </a>
              {x.status !== 'current' ? (
                <>
                  {' '}
                  <StatusTag status={x.status} />
                </>
              ) : null}
              {x.unreviewed ? (
                <>
                  {' '}
                  <ReviewTag page={x} />
                </>
              ) : null}
            </p>
            <p class="meta">
              <span class="mono">{x.address}</span> · {w.types[x.type] ?? x.type} ·{' '}
              {ago(x.updatedAt) ?? T.date(x.updatedAt)}
            </p>
          </li>
        ))}
      </ul>
      <More p={p} />
    </section>
  )
}

function AreaList({ areas, open }: { areas: MapArea[]; open: (area: string) => string }) {
  const w = T.wiki
  const [all, setAll] = useState(false)
  const shown = all ? areas : areas.slice(0, AREAS)
  return (
    <section class="card pad" aria-labelledby="areas-title">
      <div class="title-row">
        <h2 id="areas-title" class="sec-title">
          {w.areasTitle}
        </h2>
        <span class="meta">{w.areasOrder}</span>
      </div>
      <ul class="list area-list">
        {shown.map((a) => (
          <li key={a.area}>
            <a class="area-row" href={open(a.area)}>
              <span class="area-name">
                <span class="area-title">{a.title ?? a.area}</span>
                {a.title && a.title !== a.area ? <span class="meta mono">{a.area}</span> : null}
              </span>
              <span class="area-facts">
                {a.unreviewed ? <span class="tag warn">{w.areaUnreviewed(a.unreviewed)}</span> : null}
                <span>{w.pages(a.count)}</span>
                <span class="meta">{ago(a.updatedAt) ?? T.date(a.updatedAt)}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
      {areas.length > AREAS ? (
        <button
          type="button"
          class="button quiet"
          aria-expanded={all ? 'true' : 'false'}
          onClick={() => setAll(!all)}
        >
          {all ? w.showFewer : w.showAllAreas(areas.length)}
        </button>
      ) : null}
    </section>
  )
}

export function BigMap({ slug, data }: { slug: string; data: MapAreas }) {
  const w = T.wiki
  const f = useFilters(['q', 'status', 'type', 'tag', 'unreviewed', 'area'] as const)
  const v = f.values
  const { area, ...rest } = v
  const listing = f.active
  const at = data.areas.find((a) => a.area === area)
  // The same pages the figure of an area counts: those neither a person nor an agent has reviewed.
  const query = { ...rest, unreviewed: v.unreviewed ? 'nobody' : '', ...(area ? { prefix: area } : {}) }
  const types = PAGE_TYPES.filter((t) => data.areas.some((a) => a.types.includes(t)))
  // The words wait for a pause, so each letter is not a question to the server.
  const [words, setWords] = useState(v.q)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const now = useRef(f)
  now.current = f
  // The words this box asked for last: any others in the address came from elsewhere (Back, a link).
  const sent = useRef(v.q)
  const ask = (q: string) => {
    clearTimeout(timer.current)
    sent.current = q.trim()
    now.current.set({ q: q.trim() })
  }
  const type = (q: string) => {
    setWords(q)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => ask(q), 250)
  }
  useEffect(() => {
    if (v.q === sent.current) return
    clearTimeout(timer.current)
    sent.current = v.q
    setWords(v.q)
  }, [v.q])
  // Words still waiting to be asked for belong to the list they were typed on. Before the next list is painted, so
  // nothing typed on it is lost.
  useLayoutEffect(() => () => clearTimeout(timer.current), [area])
  const clear = () => {
    clearTimeout(timer.current)
    sent.current = ''
    setWords('')
    f.clear()
  }
  return (
    <>
      <search aria-label={w.filters}>
        <form
          class="filters"
          onSubmit={(e) => {
            e.preventDefault()
            ask(words)
          }}
        >
          <div class="field grow">
            <label for="map-q">{w.filterText}</label>
            <input
              id="map-q"
              type="search"
              value={words}
              aria-describedby="map-q-hint"
              onInput={(e) => type((e.currentTarget as HTMLInputElement).value)}
            />
            <span id="map-q-hint" class="hint">
              {area ? w.filterInArea(at?.title ?? area) : w.filterWhole}
            </span>
          </div>
          <div class="field">
            <label for="map-status">{w.status}</label>
            <select
              id="map-status"
              value={v.status}
              onChange={(e) => f.set({ status: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{w.anyStatus}</option>
              {PAGE_STATUSES.map((t) => (
                <option key={t} value={t}>
                  {w.statuses[t]}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label for="map-type">{w.type}</label>
            <select
              id="map-type"
              value={v.type}
              onChange={(e) => f.set({ type: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{w.anyType}</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {w.types[t] ?? t}
                </option>
              ))}
            </select>
          </div>
          {data.areas.some((a) => a.unreviewed) || v.unreviewed ? (
            <div class="pick map-unreviewed">
              <input
                id="map-unreviewed"
                type="checkbox"
                checked={v.unreviewed === '1'}
                onChange={(e) =>
                  f.set({ unreviewed: (e.currentTarget as HTMLInputElement).checked ? '1' : '' })
                }
              />
              <label for="map-unreviewed">{w.unreviewedOnly}</label>
            </div>
          ) : null}
        </form>
      </search>
      {listing ? (
        <>
          <div class="title-row area-open">
            <h2 class="sec-title">{area ? (at?.title ?? area) : w.foundPages}</h2>
            <a href={mapHref(slug)} onClick={() => clearTimeout(timer.current)}>
              {w.allAreas}
            </a>
          </div>
          <Pages key={JSON.stringify(query)} slug={slug} query={query} onClear={clear} />
        </>
      ) : (
        <AreaList areas={data.areas} open={(a) => `${mapHref(slug)}?area=${encodeURIComponent(a)}`} />
      )}
    </>
  )
}
