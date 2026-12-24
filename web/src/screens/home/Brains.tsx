// The brains of the first screen (spec home-brains): the greeting with what waits and how today goes, a card per brain
// with its portrait, the latest in all of them, and the totals. What waits is said first and leads to it.
import { useEffect, useRef, useState } from 'preact/hooks'
import { describeEvent } from '../../lib/activity.ts'
import { ago, homeTotals } from '../../lib/brains.ts'
import {
  brightnessOf,
  type HomeBrain,
  type HomeData,
  type Latest,
  named,
  newsOf,
  orderOf,
  RUN_SHOWN,
  SEARCH_FROM,
  usedIn,
} from '../../lib/home.ts'
import { type Name, namesOf, nearest, PORTRAIT_H, PORTRAIT_W } from '../../lib/portrait.ts'
import { formatNumber } from '../../locale.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Spark } from '../../ui/charts.tsx'
import { Icon } from '../../ui/icons.tsx'
import { Portrait, usePortrait } from '../../ui/Portrait.tsx'
import type { BrainRow } from '../Home.tsx'

const base = (slug: string) => `/b/${encodeURIComponent(slug)}`

export function Greeting({
  name,
  brains,
  homes,
}: {
  name: string
  brains: BrainRow[] | undefined
  homes: HomeBrain[] | undefined
}) {
  const n = brains?.length ? newsOf(brains, homes) : null
  return (
    <div class="greeting">
      {/* The name of the screen, for the tab and for a screen reader; to the eye, the greeting and the bar say it. */}
      <h1 class="sr-only title">{T.home.title}</h1>
      <p>
        <span class="hello">{T.home.hello(name.split(/\s+/)[0] ?? name)}</span>{' '}
        {n?.waits ? (
          <>
            <a href={n.waits.href}>{n.waits.text}</a> <span>{n.waits.where}</span>{' '}
          </>
        ) : null}
        {n?.used ? <span>{n.used}</span> : null} {n?.calm ? <span>{n.calm}</span> : null}
      </p>
    </div>
  )
}

const NOTHING = { names: [] as Name[], near: null as number | null }

function Card({
  b,
  home,
  failed,
  pinned,
  onPin,
  alone,
}: {
  b: BrainRow
  home: HomeBrain | undefined
  failed: boolean
  pinned: boolean
  onPin: (() => void) | null
  // The only one: with the room it has, its names are always there.
  alone: boolean
}) {
  const h = T.home
  const sky = useRef<HTMLDivElement>(null)
  const portrait = usePortrait(home)
  const [look, setLook] = useState(NOTHING)
  const rest = () => {
    const width = sky.current?.clientWidth ?? 0
    setLook(
      alone && portrait && home && width >= 600
        ? { near: null, names: namesOf(portrait.stars, home.areas, width) }
        : NOTHING,
    )
  }
  useEffect(rest, [portrait, alone])
  const see = (near: number | null) => {
    if (!portrait || !home || !sky.current) return
    if (look.names.length && look.near === near) return
    setLook({ near, names: namesOf(portrait.stars, home.areas, sky.current.clientWidth, near) })
  }
  const point = (e: PointerEvent) => {
    if (!portrait || !sky.current || e.pointerType === 'touch') return
    const r = sky.current.getBoundingClientRect()
    see(
      nearest(
        portrait.stars,
        ((e.clientX - r.left) / r.width) * PORTRAIT_W,
        ((e.clientY - r.top) / r.height) * PORTRAIT_H,
      ),
    )
  }
  const curator = b.role === 'curator'
  const archived = b.status === 'archived'
  const proposals = b.stats.pendingProposals
  const changes = curator && !archived ? (b.stats.pendingReview ?? 0) : 0
  const when = ago(b.stats.lastActivityAt)
  const used = home ? usedIn(home) : null
  const empty = b.stats.pages + b.stats.entries === 0
  return (
    <li
      class={archived ? 'brain archived' : 'brain'}
      onPointerMove={point}
      onPointerLeave={rest}
      onFocusIn={() => see(look.near)}
      onFocusOut={rest}
    >
      <Portrait
        box={sky}
        home={home}
        portrait={portrait}
        bright={home ? (archived ? 0 : brightnessOf(home)) : 1}
        {...look}
      >
        {curator && !archived && (proposals || changes) ? (
          <p class="waits">
            {proposals ? (
              <a class="review-link" href={`${base(b.slug)}/proposals`}>
                {h.toReview(proposals)}
              </a>
            ) : null}
            {changes ? (
              <a class="review-link later" href={`${base(b.slug)}/review-later`}>
                {h.awaitingReview(changes)}
              </a>
            ) : null}
          </p>
        ) : null}
      </Portrait>
      <div class="brain-body">
        <div class="brain-head">
          <h2>
            <a class="name" href={base(b.slug)}>
              {b.name}
            </a>
          </h2>
          {onPin ? (
            <button
              type="button"
              class="pin"
              aria-pressed={pinned ? 'true' : 'false'}
              aria-label={h.pin(b.name)}
              title={h.pin(b.name)}
              onClick={onPin}
            >
              <Icon name="pin" size={18} />
            </button>
          ) : null}
        </div>
        <p class="purpose">
          {b.purpose || <span class="muted">{empty ? h.newborn : T.brain.noPurpose}</span>}
        </p>
        <ul class="figures">
          <li>
            <strong>{formatNumber(b.stats.pages)}</strong> <span>{h.pages(b.stats.pages)}</span>
          </li>
          <li>
            <strong>{formatNumber(b.stats.entries)}</strong> <span>{h.entries(b.stats.entries)}</span>
          </li>
          {failed ? null : (
            <li class="use" title={home?.own ? h.onlyYours : undefined}>
              {home && used !== null ? (
                <>
                  <strong>{formatNumber(used)}</strong>{' '}
                  <span>{home.own ? h.yourQueries(used) : h.queries(used)}</span>
                  <Spark values={home.week.map((d) => d.uses)} />
                </>
              ) : (
                <span class="coming" aria-hidden="true" />
              )}
            </li>
          )}
        </ul>
        <p class="meta foot">
          <span>{when ? h.lastActivity(when) : h.noActivity}</span>
          {!curator && proposals ? <span>{h.waiting(proposals)}</span> : null}
          <span>{T.invite.role[b.role] ?? b.role}</span>
          {archived ? <span class="tag">{h.archived}</span> : null}
        </p>
      </div>
    </li>
  )
}

function LatestList({ latest, brains }: { latest: Latest[]; brains: BrainRow[] }) {
  const h = T.home
  const nameOf = new Map(brains.map((b) => [b.slug, b.name]))
  return (
    <section class="home-latest" data-n={Math.min(2, brains.length)} aria-labelledby="latest-title">
      <h2 id="latest-title" class="sec-title">
        {h.latest}
      </h2>
      {latest.length === 0 ? (
        <p class="muted">{h.latestEmpty}</p>
      ) : (
        <ol>
          {latest.map((l) => {
            const d = describeEvent({
              id: '',
              at: l.at,
              brain: l.brain,
              kind: l.kind,
              who: l.who === null ? null : { id: '', name: l.who },
              key: null,
              target: l.label === null ? null : { id: null, label: l.label },
              query: null,
              client: l.client,
              sessionRef: null,
              onBehalf: l.onBehalf === null ? null : { id: '', name: l.onBehalf },
              summaryEntryId: null,
            })
            return (
              <li key={`${l.brain}:${l.at}:${l.kind}`}>
                <time dateTime={l.at}>{ago(l.at)}</time>
                {brains.length > 1 ? <span class="where">{nameOf.get(l.brain) ?? l.brain}</span> : null}
                <p>
                  <strong>{d.who}</strong>{' '}
                  {d.client ? <span class="muted">{T.activity.by(d.client)} </span> : null}
                  {d.forWhom ? <span class="muted">{T.activity.forWhom(d.forWhom)} </span> : null}
                  {d.did} {d.what ? <span class="what">{d.what}</span> : null}{' '}
                  {l.times > 1 ? (
                    <span class="muted">{l.times >= RUN_SHOWN ? h.andMany : h.andMore(l.times - 1)}</span>
                  ) : null}
                </p>
              </li>
            )
          })}
        </ol>
      )}
    </section>
  )
}

export function Brains({
  brains,
  home,
  failed,
  onRetry,
  pins,
  onPin,
}: {
  brains: BrainRow[]
  home: HomeData | undefined
  failed: boolean
  onRetry: () => void
  pins: string[]
  onPin: (slug: string) => void
}) {
  const h = T.home
  const [q, setQ] = useState('')
  const { active, archived } = orderOf(brains, pins)
  const looked = active.length >= SEARCH_FROM
  const shown = looked ? active.filter((b) => named(b.name, q)) : active
  const of = new Map(home?.brains.map((b) => [b.slug, b]))
  const totals = homeTotals(brains)
  const cards = (list: BrainRow[], canPin: boolean) =>
    list.map((b) => (
      <Card
        key={b.slug}
        b={b}
        home={of.get(b.slug)}
        failed={failed}
        pinned={pins.includes(b.slug)}
        onPin={canPin ? () => onPin(b.slug) : null}
        alone={brains.length === 1}
      />
    ))
  return (
    <>
      {failed ? (
        <p class="home-failed" role="alert">
          {h.portraitsError} <Button onClick={onRetry}>{T.states.tryAgain}</Button>
        </p>
      ) : null}
      {looked ? (
        <div class="home-find">
          <Icon name="search" size={18} />
          <input
            type="search"
            aria-label={h.find}
            placeholder={h.find}
            value={q}
            onInput={(e) => setQ(e.currentTarget.value)}
          />
        </div>
      ) : null}
      {shown.length ? (
        <ul class="cards" data-n={Math.min(4, shown.length)} aria-label={h.title}>
          {cards(shown, active.length > 1)}
        </ul>
      ) : active.length ? (
        <div class="home-none" role="status">
          <p>{h.noneNamed(q)}</p>
          <Button onClick={() => setQ('')}>{h.showAll}</Button>
        </div>
      ) : null}
      {archived.length ? (
        <details class="home-archived">
          <summary>{h.archivedCount(archived.length)}</summary>
          <ul class="cards" data-n={4}>
            {cards(archived, false)}
          </ul>
        </details>
      ) : null}
      {home ? <LatestList latest={home.latest} brains={brains} /> : null}
      <p class="home-totals meta">
        <span class="sr-only">{h.totals}: </span>
        {[
          h.totalBrains(totals.brains),
          `${formatNumber(totals.pages)} ${h.pages(totals.pages)}`,
          `${formatNumber(totals.entries)} ${h.entries(totals.entries)}`,
        ].join(' · ')}
      </p>
    </>
  )
}
