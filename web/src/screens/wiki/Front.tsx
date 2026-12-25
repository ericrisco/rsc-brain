// The front page of a wiki (spec rsc-brain-wiki-library): in a sentence, what it holds and what changed today; what changed
// last; its areas, as its size asks for (lib/library.ts, shapeOf); and the pages most others lead to. Each part comes by
// itself, and says so when it cannot.
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { useFresh } from '../../api/fresh.ts'
import type { Resource } from '../../api/resource.ts'
import { ago, clientLabel } from '../../lib/brains.ts'
import { clip } from '../../lib/clip.ts'
import { inSight } from '../../lib/invisible.ts'
import { holds, logTells, nameOfPart, type Shape, shapeOf, shownOf } from '../../lib/library.ts'
import { PAGE_TYPES } from '../../lib/wiki.ts'
import { useFollowed } from '../../live/library.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { type Part, PartsBar } from '../../ui/charts.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { changeHref } from '../review/data.ts'
import { logHref, mapHref, pageHref, StatusTag } from './common.tsx'
import {
  allAreasResource,
  changedResource,
  everyPageResource,
  type LogLine,
  latestResource,
  linkedResource,
  type MapArea,
  type PageRow,
  samplePagesResource,
  type TopAreas,
} from './data.ts'

export const listHref = (slug: string, q: Record<string, string>) =>
  `${mapHref(slug)}?${new URLSearchParams(q).toString()}`
// «Overview» alone is a section of the side bar, and in Spanish another word.
export const typeName = (t: string) => (t === 'overview' ? T.library.overviewPage : (T.wiki.types[t] ?? t))
export const typesName = (t: string) => T.wiki.typesPlural[t] ?? t

// How many pages there are of each type, in words and in the colour of each, the most first.
type ByType = Record<string, number>
const typesOf = (by: ByType): [string, number][] =>
  PAGE_TYPES.map((t): [string, number] => [t, by[t] ?? 0])
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
const partsOf = (by: ByType): Part[] =>
  typesOf(by).map(([t, n]) => ({ label: n === 1 ? typeName(t) : typesName(t), n, mark: `t-${t}` }))

const INTRO = 220

function Intro({ text }: { text: string }) {
  const l = T.library
  const [all, setAll] = useState(false)
  if (!text.trim()) return null
  const long = text.length > INTRO
  return (
    <p class="lib-intro" data-folded={long && !all ? '' : undefined}>
      <span>{inSight(text)}</span>{' '}
      {long ? (
        <button
          type="button"
          class="linkish"
          aria-expanded={all ? 'true' : 'false'}
          onClick={() => setAll(!all)}
        >
          {all ? l.lessIntro : l.moreIntro}
        </button>
      ) : null}
    </p>
  )
}

export function FrontHead({ slug, map }: { slug: string; map: TopAreas | undefined }) {
  const l = T.library
  if (!map) return <div class="lib-head" data-awaits="" aria-hidden="true" />
  const areas = map.areas.length + map.areasLeft.areas
  return (
    <div class="lib-head">
      <p class="lib-says">
        <span>{l.pagesIn(map.count, areas)}</span>{' '}
        {map.changedToday ? (
          <a href={listHref(slug, { sort: '-updatedAt' })}>{l.changedToday(map.changedToday)}</a>
        ) : (
          <span class="muted">{l.noneToday}</span>
        )}
      </p>
      <Intro text={map.intro} />
    </div>
  )
}

export const areaName = (a: Pick<MapArea, 'title' | 'area'>) => inSight(a.title ?? nameOfPart(a.area))

const since = (at: string) => ago(at) ?? T.date(at)

// ── A small wiki: its pages, each under its area ──

function Group({
  slug,
  name,
  open,
  count,
  updatedAt,
  pages,
  most,
}: {
  slug: string
  name: string
  // What the list asks for to show it.
  open: Record<string, string>
  count: number
  updatedAt: string | null
  pages: PageRow[]
  most: number
}) {
  const l = T.library
  // The page an area is named after is its heading, with its dot like the rest: the dots are as many as the count says.
  const head = pages.find((p) => p.address === open.area)
  const under = pages.filter((p) => p !== head)
  const shown = shownOf(under, most)
  return (
    <li>
      <h3>
        {head ? <i class={`dot t-${head.type}`} aria-hidden="true" /> : null}
        <a href={listHref(slug, head ? { ...open, peek: head.address } : open)} {...clip(name)}>
          {name}
          <span class="sr-only">, {head ? l.headPage : l.headArea}</span>
        </a>
        <span class="n">{formatNumber(count)}</span>
        {updatedAt ? <span class="when">{since(updatedAt)}</span> : null}
      </h3>
      <ul>
        {shown.map((p) => (
          <li key={p.address}>
            <i class={`dot t-${p.type}`} aria-hidden="true" />
            <a href={listHref(slug, { ...open, peek: p.address })} {...clip(inSight(p.title))}>
              {inSight(p.title)}
            </a>
            {p.status === 'current' ? null : <StatusTag status={p.status} />}
          </li>
        ))}
        {under.length > shown.length ? (
          <li class="more">
            <a href={listHref(slug, open)}>{T.home.andMore(under.length - shown.length)}</a>
          </li>
        ) : null}
      </ul>
    </li>
  )
}

function Contents({ slug, map }: { slug: string; map: TopAreas }) {
  const r = everyPageResource(slug)
  useFresh(r)
  useFollowed('counts', r)
  // With a few dozen pages, all of them; with more, the ones that matter most of each area.
  const most = map.count <= 60 ? 12 : 6
  return (
    <Coming r={r} rows={8}>
      {(d) => {
        const by = new Map<string, PageRow[]>()
        for (const p of d.items) {
          const a = p.address.split('/')[0] as string
          by.set(a, [...(by.get(a) ?? []), p])
        }
        const known = new Set(map.areas.map((a) => a.area))
        const loose = d.items.filter((p) => !known.has(p.address.split('/')[0] as string))
        return (
          <ul class="lib-contents" aria-label={T.library.byArea}>
            {map.areas.map((a) => (
              <Group
                key={a.area}
                slug={slug}
                name={areaName(a)}
                open={{ area: a.area }}
                count={a.count}
                updatedAt={a.updatedAt}
                pages={by.get(a.area) ?? []}
                most={most}
              />
            ))}
            {loose.length ? (
              <Group
                slug={slug}
                name={T.library.loose}
                open={{ loose: '1' }}
                count={map.loose.count}
                updatedAt={map.loose.updatedAt}
                pages={loose}
                most={most}
              />
            ) : null}
          </ul>
        )
      }}
    </Coming>
  )
}

// ── A large one: some of its areas, each with a bar of its types ──

const SOME = 14
// `largest`: the bar is as long as the area is big beside the largest one. `recent`: they are all about as big, so the bars
// are whole and say only the types.
function Some({ slug, map, shape }: { slug: string; map: TopAreas; shape: Shape }) {
  const areas =
    shape === 'largest'
      ? map.areas.slice(0, SOME)
      : (map.recent ??
        [...map.areas]
          .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
          .slice(0, SOME))
  const most = Math.max(1, ...areas.map((a) => a.count))
  return (
    <ul class="lib-some" data-shape={shape} aria-label={T.library.byArea}>
      {areas.map((a) => (
        <li key={a.area}>
          <p class="top">
            <a href={listHref(slug, { area: a.area })} title={areaName(a)}>
              {areaName(a)}
            </a>
            <span class="n">
              {formatNumber(a.count)}
              <span class="sr-only"> {T.library.count.toLowerCase()}</span>
            </span>
          </p>
          <div class="line">
            <div class="track">
              <div
                style={{ width: shape === 'largest' ? `${Math.max(3, (a.count / most) * 100)}%` : '100%' }}
              >
                <PartsBar parts={partsOf(a.byType)} />
              </div>
            </div>
            <time dateTime={a.updatedAt} title={T.library.changed(since(a.updatedAt))}>
              {since(a.updatedAt)}
            </time>
          </div>
        </li>
      ))}
    </ul>
  )
}

const ROWS = 100

// The same as a list, for who reads better than looks, and the way to every area when there are more than fit drawn.
function AreaTable({ slug, map, name }: { slug: string; map: TopAreas; name: string }) {
  const l = T.library
  const [shown, setShown] = useState(ROWS)
  const rest = map.areasLeft.areas > 0 ? allAreasResource(slug) : undefined
  useFollowed('counts', rest)
  const every = rest?.data.value?.areas ?? map.areas
  const areas = name ? every.filter((a) => holds(`${areaName(a)} ${a.area}`, name)) : every
  // What is looked for may be among the ones on their way.
  if (name && !areas.length && rest && !rest.data.value && !rest.error.value) return <Skeleton rows={4} />
  if (name && !areas.length && !rest?.error.value)
    return (
      <p class="lib-no-area" role="status">
        {l.noArea(inSight(name))}
      </p>
    )
  const most = Math.max(1, areas[0]?.count ?? 1)
  return (
    <>
      <table class="lib-areas">
        <thead>
          <tr>
            <th scope="col">{l.area}</th>
            <th scope="col" class="num">
              {l.count}
            </th>
            <th scope="col" class="bar">
              {l.typesOf}
            </th>
            <th scope="col" class="when">
              {l.lastChange}
            </th>
          </tr>
        </thead>
        <tbody>
          {areas.slice(0, shown).map((a) => (
            <tr key={a.area}>
              <th scope="row">
                <a href={listHref(slug, { area: a.area })} {...clip(areaName(a))}>
                  {areaName(a)}
                </a>
              </th>
              <td class="num">{formatNumber(a.count)}</td>
              <td class="bar">
                <span style={{ display: 'block', width: `${Math.max(4, (a.count / most) * 100)}%` }}>
                  <PartsBar parts={partsOf(a.byType)} />
                </span>
              </td>
              <td class="when">{ago(a.updatedAt) ?? T.date(a.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rest?.error.value ? (
        <ErrorState error={rest.error.value} onRetry={() => void rest.reload()} focus={false} />
      ) : null}
      {areas.length > shown ? (
        <button type="button" class="button quiet" onClick={() => setShown(shown + ROWS)}>
          {l.moreAreas(Math.min(ROWS, areas.length - shown))}
        </button>
      ) : null}
    </>
  )
}

// What finds an area by its name, when there are more than one sees at once. In the address, like the rest; it waits for a pause.
function AreaFinder({ name, onName }: { name: string; onName: (x: string) => void }) {
  const [words, setWords] = useState(name)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const sent = useRef(name)
  useLayoutEffect(() => {
    if (name === sent.current) return
    clearTimeout(timer.current)
    sent.current = name
    setWords(name)
  }, [name])
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <input
      class="lib-area-find"
      type="search"
      value={words}
      autocomplete="off"
      spellcheck={false}
      maxLength={200}
      aria-label={T.library.findAreaName}
      placeholder={T.library.findAreaName}
      onInput={(e) => {
        const x = (e.currentTarget as HTMLInputElement).value
        setWords(x)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => {
          sent.current = x.trim()
          onName(sent.current)
        }, 200)
      }}
    />
  )
}

function Areas({ slug, map, shape }: { slug: string; map: TopAreas; shape: Shape }) {
  const l = T.library
  // In the address, so a reload and «Back» show the same.
  const { query, route } = useLocation()
  const name = (query.name ?? '').trim()
  const list = query.view === 'list'
  const all = map.areas.length + map.areasLeft.areas
  const more = !list && all > SOME && shape !== 'pages'
  return (
    <section class="lib-section lib-by-area" aria-labelledby="lib-areas">
      <header class="lib-section-head">
        <h2 id="lib-areas" class="sec-title">
          {more ? (shape === 'largest' ? l.largestAreas : l.recentAreas) : l.byArea}
        </h2>
        {list ? (
          <a href={mapHref(slug)}>{l.toFront}</a>
        ) : more ? (
          <a href={listHref(slug, { view: 'list' })}>{l.seeAreas(all)}</a>
        ) : null}
        {list && all > SOME ? (
          <AreaFinder
            name={name}
            onName={(x) =>
              route(
                listHref(slug, { view: 'list', ...(x ? { name: x } : {}) }),
                // The first letters are a step «Back» undoes; the rest, the same step.
                Boolean(name),
              )
            }
          />
        ) : null}
        <ul class="lib-types" aria-label={l.typesOf}>
          {typesOf(map.byType).map(([t, n]) => (
            <li key={t}>
              <a href={listHref(slug, { type: t })}>
                <i class={`t-${t}`} aria-hidden="true" />
                {n === 1 ? typeName(t) : typesName(t)} <strong>{formatNumber(n)}</strong>
              </a>
            </li>
          ))}
        </ul>
      </header>
      {list ? (
        <AreaTable slug={slug} map={map} name={name} />
      ) : shape === 'pages' ? (
        <Contents slug={slug} map={map} />
      ) : (
        <Some slug={slug} map={map} shape={shape} />
      )}
      {map.loose.count && shape !== 'pages' ? (
        <p class="lib-foot">
          <a href={listHref(slug, { loose: '1' })}>
            {l.loose}: {formatNumber(map.loose.count)}
          </a>
        </p>
      ) : null}
    </section>
  )
}

// A wiki of one area, or of loose pages, has nothing to draw: its pages are what there is to see.
function Sample({ slug, map }: { slug: string; map: TopAreas }) {
  const r = samplePagesResource(slug)
  useFresh(r)
  useFollowed('rows', r)
  return (
    <section class="lib-section lib-by-area" aria-labelledby="lib-sample">
      <header class="lib-section-head">
        <h2 id="lib-sample" class="sec-title">
          {map.areas[0] && !map.loose.count ? areaName(map.areas[0]) : T.shell.pages}
        </h2>
      </header>
      <Coming r={r} rows={4}>
        {(d) => (
          <>
            <ul class="lib-sample">
              {d.items.map((p) => (
                <SampleRow key={p.address} slug={slug} p={p} />
              ))}
            </ul>
            {d.total > d.items.length ? (
              <a class="button secondary" href={listHref(slug, { sort: 'title' })}>
                {T.library.seePages(d.total)}
              </a>
            ) : null}
          </>
        )}
      </Coming>
    </section>
  )
}

function SampleRow({ slug, p }: { slug: string; p: PageRow }) {
  const title = inSight(p.title)
  return (
    <li>
      <i class={`dot t-${p.type}`} aria-hidden="true" />
      <div>
        <p class="lib-title">
          <a href={pageHref(slug, p.address)} {...clip(title)}>
            {title}
          </a>
          {p.status === 'current' ? null : <StatusTag status={p.status} />}
        </p>
        {p.summary ? <p class="lib-summary">{inSight(p.summary)}</p> : null}
      </div>
      <span class="meta">{typeName(p.type)}</span>
    </li>
  )
}

function Coming<D>({
  r,
  rows,
  children,
}: {
  r: Resource<D>
  rows: number
  children: (d: D) => preact.ComponentChildren
}) {
  const d = r.data.value
  if (d !== undefined) return <>{children(d)}</>
  if (r.error.value) return <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
  return <Skeleton rows={rows} />
}

function LatestLine({ slug, line }: { slug: string; line: LogLine }) {
  const l = T.library
  const first = line.named?.[0]
  const more = line.pages.length - 1
  const client = line.kind === 'write' ? clientLabel(line.keyName) : null
  const rest = first && more > 0 ? T.home.andMore(more) : null
  return (
    <li>
      <p class="who">
        <span>
          <strong>{inSight(line.actorName) || T.wiki.someone}</strong>{' '}
          {client ? `${T.activity.by(inSight(client))} ` : null}
          {l.did[line.kind] ?? l.did.write}
        </span>
        <time dateTime={line.at}>{since(line.at)}</time>
      </p>
      <p class="what">
        {first ? (
          <a href={pageHref(slug, first.address)} {...clip(inSight(first.title))}>
            {inSight(first.title)}
          </a>
        ) : (
          <span class="muted">{l.goneNow}</span>
        )}
        {rest ? (
          <>
            {' '}
            {line.change ? (
              <a class="muted" href={changeHref(slug, line.change)}>
                {rest}
              </a>
            ) : (
              <span class="muted">{rest}</span>
            )}
          </>
        ) : null}
      </p>
    </li>
  )
}

// The pages that changed last, for a wiki whose log does not say it: what they are is known, and who did it is not.
function LatestPages({ slug }: { slug: string }) {
  const r = changedResource(slug)
  useFresh(r)
  useFollowed('rows', r)
  return (
    <Coming r={r} rows={6}>
      {(d) => (
        <ol>
          {d.items.map((p) => (
            <li key={p.address}>
              <p class="who">
                <span>{typeName(p.type)}</span>
                <time dateTime={p.updatedAt}>{since(p.updatedAt)}</time>
              </p>
              <p class="what">
                <a href={pageHref(slug, p.address)} {...clip(inSight(p.title))}>
                  {inSight(p.title)}
                </a>
              </p>
            </li>
          ))}
        </ol>
      )}
    </Coming>
  )
}

function Latest({ slug, map }: { slug: string; map: TopAreas | undefined }) {
  const l = T.library
  const r = latestResource(slug)
  useFresh(r)
  useFollowed('rows', r)
  return (
    <section class="lib-section lib-latest" aria-labelledby="lib-latest">
      <header class="lib-section-head">
        <h2 id="lib-latest" class="sec-title">
          {l.latest}
        </h2>
        <a href={logHref(slug)}>{l.wholeLog}</a>
      </header>
      <Coming r={r} rows={6}>
        {(d) =>
          !map ? (
            <Skeleton rows={6} />
          ) : logTells(d.items[0]?.at, map.changedToday, new Date()) ? (
            <ol>
              {d.items.map((x) => (
                <LatestLine key={x.id} slug={slug} line={x} />
              ))}
            </ol>
          ) : (
            <LatestPages slug={slug} />
          )
        }
      </Coming>
    </section>
  )
}

function Linked({ slug }: { slug: string }) {
  const l = T.library
  const r = linkedResource(slug)
  useFresh(r)
  useFollowed('counts', r)
  const some = r.data.value?.items.filter((p) => p.in > 0)
  // No page leads to another: there is nothing to say.
  if (some && !some.length) return null
  return (
    <section class="lib-section lib-linked" aria-labelledby="lib-linked">
      <header class="lib-section-head">
        <h2 id="lib-linked" class="sec-title">
          {l.linked}
        </h2>
        <a href={listHref(slug, { sort: '-in' })}>{l.allPages}</a>
      </header>
      <Coming r={r} rows={4}>
        {() => {
          const most = some?.[0]?.in ?? 1
          return (
            <ol>
              {(some ?? []).map((p) => {
                const title = inSight(p.title)
                return (
                  <li key={p.address}>
                    <a href={pageHref(slug, p.address)} title={title}>
                      {title}
                    </a>
                    <span class="n">
                      {formatNumber(p.in)}
                      <span class="sr-only"> {l.linksIn(p.in)}</span>
                    </span>
                    <span class="meter" aria-hidden="true">
                      <i class={`t-${p.type}`} style={{ width: `${(p.in / most) * 100}%` }} />
                    </span>
                  </li>
                )
              })}
            </ol>
          )
        }}
      </Coming>
    </section>
  )
}

export function Front({ slug, map }: { slug: string; map: TopAreas | undefined }) {
  const shape = map ? shapeOf(map.count, map.areas, map.areasLeft.areas) : undefined
  return (
    <div class="lib-front" data-shape={shape}>
      <Latest slug={slug} map={map} />
      {!map || !shape ? (
        <section class="lib-section lib-by-area">
          <Skeleton rows={6} />
        </section>
      ) : map.areas.length > 1 ? (
        <Areas slug={slug} map={map} shape={shape} />
      ) : (
        <Sample slug={slug} map={map} />
      )}
      <Linked slug={slug} />
    </div>
  )
}
