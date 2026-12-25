// The front page of a wiki (spec rsc-brain-wiki-library): in a sentence, what it holds and what changed today; its areas,
// drawn; and under them what changed last and the pages most others lead to. Each part comes by itself, and says so when
// it cannot.
import { useMemo, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { useFresh } from '../../api/fresh.ts'
import type { Resource } from '../../api/resource.ts'
import { ago, clientLabel } from '../../lib/brains.ts'
import { clip } from '../../lib/clip.ts'
import { inSight } from '../../lib/invisible.ts'
import { alike, type Drawn, drawnAreas, nameOfPart, sideFor, squaresOf } from '../../lib/library.ts'
import { PAGE_TYPES } from '../../lib/wiki.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { type Part, PartsBar, useWidth } from '../../ui/charts.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { changeHref } from '../review/data.ts'
import { logHref, mapHref, pageHref, StatusTag } from './common.tsx'
import {
  allAreasResource,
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

// The room an area has for its squares, under its name and over its figures.
const PAD = 14
// How tall the drawing is: a few areas, the least that gives all of them room and their squares the best size.
function sized(map: TopAreas, width: number) {
  const even = alike(map.areas)
  const some = even ? map.areas.slice(0, 12) : map.areas
  const narrow = width < 560
  const few = some.length <= 9
  const heights = !few
    ? [narrow ? 420 : even ? 300 : 430]
    : narrow
      ? [340, 400, 460, 520]
      : [220, 260, 300, 340]
  const tries = heights.map((height) => {
    const drawn = drawnAreas(some, width, height).map((b) => ({ b, at: layout(b) }))
    return { height, drawn, ...sideFor(drawn.map(({ b, at }) => ({ ...at.room, count: b.of.count }))) }
  })
  const whole = tries.filter((t) => t.drawn.length === some.length)
  const among = few && whole.length ? whole : tries.slice(-1)
  return among.reduce((best, t) => (t.side > best.side ? t : best))
}
type Box = Drawn<MapArea>
function layout(b: Box) {
  const w = b.w - 4
  const h = b.h - 4
  const big = w > 230 && h > 170
  const small = w < 130 || h < 96
  const line = big ? 28 : small ? 18 : 24
  const pad = small ? 10 : PAD
  // Its name takes the lines it needs, by about how wide a letter is, up to three, and leaves room for its squares.
  const letters = (w - 2 * pad) / (big ? 11 : small ? 7.4 : 8.8)
  const foot = pad + 18 + (small ? 2 : 8)
  const over = small ? 4 : 10
  const most = Math.max(1, Math.min(3, Math.floor((h - pad - over - foot - 20) / line)))
  const lines = Math.min(most, Math.max(1, Math.ceil(areaName(b.of).length / Math.max(1, letters - 1.5))))
  const top = pad + lines * line + over
  return { big, small, pad, lines, line, top, room: { w: w - 2 * pad, h: h - top - foot } }
}

// The areas as a map: the size of each is how many pages it has; its squares, of which types they are.
function Drawing({ slug, map, onList }: { slug: string; map: TopAreas; onList: () => void }) {
  const l = T.library
  const { box, width } = useWidth<HTMLDivElement>()
  const all = map.areas.length + map.areasLeft.areas
  const { height, drawn, side, each } = useMemo(() => sized(map, width), [map, width])
  return (
    <div ref={box} class="lib-drawing">
      <ul style={{ height: `${height}px` }} aria-label={l.byArea}>
        {drawn.map(({ b, at }) => {
          const a = b.of
          const name = areaName(a)
          const when = ago(a.updatedAt) ?? T.date(a.updatedAt)
          const parts = partsOf(a.byType)
          const squares = squaresOf(typesOf(a.byType), at.room, side)
          return (
            <li
              key={a.area}
              style={{ left: `${b.x}px`, top: `${b.y}px`, width: `${b.w}px`, height: `${b.h}px` }}
              data-size={at.big ? 'big' : at.small ? 'small' : undefined}
            >
              <a
                href={listHref(slug, { area: a.area })}
                style={{ padding: `${at.pad - 4}px ${at.pad}px ${at.pad - 2}px` }}
                title={`${name}\n${parts.map((p) => `${formatNumber(p.n)} ${p.label.toLowerCase()}`).join(' · ')}\n${l.changed(when)}`}
              >
                <span class="name" style={{ '-webkit-line-clamp': String(at.lines) }}>
                  {name}
                </span>
                <svg width={at.room.w} height={Math.max(0, at.room.h)} aria-hidden="true">
                  {typesOf(a.byType).map(([t]) => (
                    <path
                      key={t}
                      class={`t-${t}`}
                      d={squares
                        .filter((x) => x.of === t)
                        .map((x) => `M${x.x} ${x.y}h${side}v${side}h${-side}z`)
                        .join('')}
                    />
                  ))}
                </svg>
                <span class="facts">
                  <span>{at.small ? formatNumber(a.count) : T.wiki.pages(a.count)}</span>
                  {b.w >= 270 && !at.small ? <span class="when">{when}</span> : null}
                </span>
                <span class="sr-only">
                  , {parts.map((p) => `${formatNumber(p.n)} ${p.label.toLowerCase()}`).join(', ')}
                </span>
              </a>
            </li>
          )
        })}
      </ul>
      <p class="lib-foot">
        <span>{each ? l.eachSquare : l.squares}</span>
        {map.loose.count ? (
          <a href={listHref(slug, { loose: '1' })}>
            {l.loose}: {formatNumber(map.loose.count)}
          </a>
        ) : null}
        {drawn.length < all ? (
          <span>
            {l.largest(drawn.length, all)}{' '}
            <button type="button" class="linkish" onClick={onList}>
              {l.seeAreas(all)}
            </button>
          </span>
        ) : null}
      </p>
    </div>
  )
}

const ROWS = 100

// The same as a list, for who reads better than looks, and the way to every area when there are more than fit drawn.
function AreaTable({ slug, map }: { slug: string; map: TopAreas }) {
  const l = T.library
  const [shown, setShown] = useState(ROWS)
  const rest = map.areasLeft.areas > 0 ? allAreasResource(slug) : undefined
  const areas = rest?.data.value?.areas ?? map.areas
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

function Areas({ slug, map }: { slug: string; map: TopAreas }) {
  const l = T.library
  // In the address, so a reload and «Back» show the same.
  const { query, route } = useLocation()
  const as = query.view === 'list' ? 'list' : 'map'
  const setAs = (x: 'map' | 'list') =>
    x !== as && route(x === 'list' ? listHref(slug, { view: 'list' }) : mapHref(slug))
  return (
    <section class="lib-section" aria-labelledby="lib-areas">
      <header class="lib-section-head">
        <h2 id="lib-areas" class="sec-title">
          {l.byArea}
        </h2>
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
        <fieldset class="range lib-as" aria-label={l.byArea}>
          {(['map', 'list'] as const).map((x) => (
            <button key={x} type="button" aria-pressed={as === x ? 'true' : 'false'} onClick={() => setAs(x)}>
              {x === 'map' ? l.drawing : l.list}
            </button>
          ))}
        </fieldset>
      </header>
      {as === 'map' ? (
        <Drawing slug={slug} map={map} onList={() => setAs('list')} />
      ) : (
        <AreaTable slug={slug} map={map} />
      )}
    </section>
  )
}

// A wiki of one area, or of loose pages, has nothing to draw: its pages are what there is to see.
function Sample({ slug, map }: { slug: string; map: TopAreas }) {
  const r = samplePagesResource(slug)
  useFresh(r)
  return (
    <section class="lib-section" aria-labelledby="lib-sample">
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
  const named = line.named ?? []
  const first = named[0]
  const more = line.pages.length - 1
  const client = line.kind === 'write' ? clientLabel(line.keyName) : null
  const rest = first ? T.home.andMore(more) : null
  return (
    <li>
      <time dateTime={line.at}>{ago(line.at) ?? T.date(line.at)}</time>
      <p>
        <strong>{inSight(line.actorName) || T.wiki.someone}</strong>{' '}
        {client ? <span class="muted">{T.activity.by(inSight(client))} </span> : null}
        {l.did[line.kind] ?? l.did.write}{' '}
        {first ? (
          <a class="what" href={pageHref(slug, first.address)} {...clip(inSight(first.title))}>
            {inSight(first.title)}
          </a>
        ) : (
          <span class="muted">{l.goneNow}</span>
        )}
        {rest && more > 0 ? (
          <>
            {' '}
            {line.change ? (
              <a href={changeHref(slug, line.change)}>{rest}</a>
            ) : (
              <span class="muted">{rest}</span>
            )}
          </>
        ) : null}
      </p>
    </li>
  )
}

function Latest({ slug }: { slug: string }) {
  const l = T.library
  const r = latestResource(slug)
  useFresh(r)
  return (
    <section class="lib-section lib-latest" aria-labelledby="lib-latest">
      <header class="lib-section-head">
        <h2 id="lib-latest" class="sec-title">
          {l.latest}
        </h2>
        <a href={logHref(slug)}>{l.wholeLog}</a>
      </header>
      <Coming r={r} rows={4}>
        {(d) =>
          d.items.length ? (
            <ol>
              {d.items.map((x) => (
                <LatestLine key={x.id} slug={slug} line={x} />
              ))}
            </ol>
          ) : (
            <p class="muted">{l.noChanges}</p>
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
  return (
    <>
      {!map ? (
        <Skeleton rows={4} />
      ) : map.areas.length > 1 ? (
        <Areas slug={slug} map={map} />
      ) : (
        <Sample slug={slug} map={map} />
      )}
      <div class="lib-two">
        <Latest slug={slug} />
        <Linked slug={slug} />
      </div>
    </>
  )
}
