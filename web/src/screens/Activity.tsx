// Activity, a live picture (spec B6 «Activity: en vivo», CA6b, CA8; spec activity-live). Who: any member. Job: see at a
// glance whether something happens in this brain, who does it and on what; then go into any stretch of the last 24
// hours, any agent, any area. Done when: the person sees what they wait for (in under 2 seconds), or reads the page
// still, with pause. Who sees what follows pack rule 7, decided by the server (the sums, the stream and its replay);
// the screen only says the rule. What is chosen is in the address, so a link shows the same.
import { useMemo, useState } from 'preact/hooks'
import { filterEvents, hideForgotten, waitingLabel } from '../lib/activity.ts'
import {
  type Cut,
  countsBy,
  cutOf,
  instantOf,
  isPulseKind,
  type Pulse as PulseData,
  QUARTER_MS,
  quietFor,
  type View,
  view,
  working,
} from '../lib/pulse.ts'
import type { LiveEvent, Stream } from '../live/stream.ts'
import { useStream } from '../live/useStream.ts'
import { me } from '../session.ts'
import { T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { Icon } from '../ui/icons.tsx'
import { ErrorState, Skeleton } from '../ui/states.tsx'
import { useEvents, useLastDay, usePulse } from './activity/data.ts'
import { Feed } from './activity/Feed.tsx'
import { Flow } from './activity/Flow.tsx'
import { Sessions } from './activity/Sessions.tsx'
import { Timeline } from './activity/Timeline.tsx'
import { clock, dayName, doerWhole, placeName, stretch } from './activity/words.ts'
import { useBrain, useFilters } from './wiki/common.tsx'

export { QUIET_MS } from './activity/Sessions.tsx'

// The events the list holds: enough for a stretch of a busy day to have its detail.
const KEEP_HERE = 5_000
const CHOICES = ['who', 'area', 'kind', 'client', 'ref', 'from', 'to'] as const

function Notices({ s }: { s: Stream }) {
  const a = T.activity
  return (
    <>
      {s.state.value === 'reconnecting' ? (
        <div class="alert warn act-notice" role="status">
          <span class="kind">{T.kind.warning}</span>
          <span>{a.reconnecting}</span>
          <span>
            <Button onClick={() => s.retryNow()}>{a.retryNow}</Button>
          </span>
        </div>
      ) : null}
      {s.closed.value ? (
        <div class="alert act-notice" role="alert">
          <span class="kind">{a.closedTitle}</span>
          <span>{s.closed.value}</span>
          <span>
            <Button onClick={() => s.retry()}>{a.reconnect}</Button>
          </span>
        </div>
      ) : null}
      {s.gap.value ? (
        <div class="alert warn act-notice" role="status">
          <span class="kind">{a.gapTitle}</span>
          <span>{s.gap.value}</span>
          <span class="muted">{a.gapLead}</span>
        </div>
      ) : null}
    </>
  )
}

// One line: is something happening now, and how much; or for how long nothing has.
function Now({ p, v, newest }: { p: PulseData; v: View; newest: string | undefined }) {
  const t = T.activity.pulse
  const at = working(v, v.now, p.recent.minutes)
  const agents = at.filter((d) => d.agent).length
  const looks = p.recent.reads + p.recent.searches
  const changes = p.recent.writes + p.recent.wiki
  if (at.length) {
    const who = [
      agents ? t.agents(agents) : '',
      at.length - agents ? t.people(at.length - agents) : '',
    ].filter(Boolean)
    const did = [looks ? t.lookups(looks) : '', changes ? t.changes(changes) : ''].filter(Boolean)
    return (
      <p class="act-now-line on">
        <span class="act-heart" aria-hidden="true" />
        <span>
          <strong>{who.length > 1 ? t.both(who[0] as string, who[1] as string) : who[0]}</strong>
          {did.length ? (
            <>
              {' · '}
              {t.inLast(
                did.length > 1 ? t.both(did[0] as string, did[1] as string) : (did[0] as string),
                p.recent.minutes,
              )}
            </>
          ) : null}
        </span>
      </p>
    )
  }
  // A session or a proposal counts too: they are in the list, not in the drawing.
  const last = [p.lastAt, newest]
    .filter((x): x is string => Boolean(x))
    .sort((a, b) => Date.parse(a) - Date.parse(b))
    .at(-1)
  const quiet = last ? quietFor(last, v.now) : null
  return (
    <p class="act-now-line">
      <span class="act-heart" aria-hidden="true" />
      <strong>{quiet ? (p.own ? t.quietSeen : t.quiet)[quiet.unit](quiet.n) : t.never}</strong>
    </p>
  )
}

// What is chosen, each with its way out: the drawing, the columns and the list say the same.
function Chosen({
  v,
  cut,
  set,
}: {
  v: View
  cut: Cut
  set: (c: Partial<Record<(typeof CHOICES)[number], string>>) => void
}) {
  const t = T.activity.pulse
  const doer = v.doers.find((d) => d.key === cut.who)
  const place = v.places.find((p) => p.key === cut.area)
  const chips: { key: string; words: string; off: Parameters<typeof set>[0] }[] = []
  if (cut.who) chips.push({ key: 'who', words: doer ? doerWhole(doer) : cut.who, off: { who: '' } })
  if (cut.area) chips.push({ key: 'area', words: place ? placeName(place) : cut.area, off: { area: '' } })
  if (cut.kind) chips.push({ key: 'kind', words: T.activity.kinds[cut.kind] ?? cut.kind, off: { kind: '' } })
  if (cut.client) chips.push({ key: 'client', words: cut.client, off: { client: '' } })
  if (cut.from !== null && cut.to !== null)
    chips.push({
      key: 'time',
      words: stretch(v.since + cut.from * QUARTER_MS, v.since + cut.to * QUARTER_MS, v.now),
      off: { from: '', to: '' },
    })
  if (!chips.length) return null
  return (
    <section class="act-chosen" aria-label={t.chosen}>
      {chips.map((c) => (
        <button
          key={c.key}
          type="button"
          class="act-chip"
          aria-label={t.letGo(c.words)}
          onClick={() => set(c.off)}
        >
          {c.words}
          <Icon name="close" size={14} />
        </button>
      ))}
      <button
        type="button"
        class="read-more"
        onClick={() => set({ who: '', area: '', kind: '', client: '', ref: '', from: '', to: '' })}
      >
        {t.everything}
      </button>
    </section>
  )
}

function Live({
  slug,
  s,
  curator,
  factoryUrl,
}: {
  slug: string
  s: Stream
  curator: boolean
  factoryUrl: string | null
}) {
  const a = T.activity
  const t = a.pulse
  const pulse = usePulse(slug, s)
  const lastDay = useLastDay(slug, pulse.data)
  const { events, waiting } = useEvents(s)
  const f = useFilters(CHOICES)
  // While a stretch is being dragged it is only here; let go, it is in the address.
  const [dragged, setDragged] = useState<{ from: number; to: number } | null | undefined>(undefined)
  const all: LiveEvent[] = useMemo(() => hideForgotten(events, curator), [events, curator])
  const now = pulse.data
  const drawn = lastDay ? lastDay.data : now
  const nowView = useMemo(() => (now ? view(now) : null), [now])
  const v = useMemo(() => (drawn?.cells.length ? view(drawn) : null), [drawn])
  const { who, area, kind, client, ref, from, to } = f.values
  const cut = useMemo(() => {
    if (!v) return null
    const c = cutOf(v, { who, area, kind, client, from, to })
    return dragged === undefined ? c : { ...c, from: dragged?.from ?? null, to: dragged?.to ?? null }
  }, [v, who, area, kind, client, from, to, dragged])

  const set = (c: Partial<Record<(typeof CHOICES)[number], string>>) => {
    setDragged(undefined)
    f.set(c)
  }
  const paused = s.paused.value
  const state = s.state.value
  const filters = {
    client,
    kind,
    ref,
    who,
    area,
    from: v && cut && cut.from !== null ? v.since + cut.from * QUARTER_MS : null,
    to: v && cut && cut.to !== null ? v.since + cut.to * QUARTER_MS : null,
  }
  // A page that is gone, or a change by a proposal, is in an area for the drawing and in none for its line in the list.
  const unsaid = useMemo(() => {
    if (!v || !cut?.area || ref || all.length >= KEEP_HERE) return 0
    const n = countsBy(v, cut)
    const drawn = isPulseKind(cut.kind)
      ? n[cut.kind]
      : cut.kind
        ? 0
        : n.reads + n.searches + n.writes + n.wiki
    return Math.max(0, drawn - filterEvents(all, filters).length)
  }, [v, cut, all, ref])
  const waits = waitingLabel(waiting, filters, s.overflow.value, KEEP_HERE)
  // The badge says what the page does: paused wins over a live stream (it still listens, the page holds).
  const badge = paused && state === 'live' ? 'paused' : state
  const filtered = f.active || dragged !== undefined
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape lets go of the chosen stretch wherever the keyboard is on the page; its button does the same
    <div
      class="act-page"
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented || !(e.target instanceof Element)) return
        if (e.target.matches('input, select, textarea') || !cut || cut.from === null) return
        e.preventDefault()
        set({ from: '', to: '' })
      }}
    >
      <div class="act-top">
        {now && nowView ? (
          <Now p={now} v={nowView} newest={events[0]?.at} />
        ) : (
          <p class="act-now-line">{pulse.error ? null : <span class="act-wait" />}</p>
        )}
        <p class={`live-state ${badge}`} role="status">
          <span class="dot" aria-hidden="true" />
          {a.state[badge] ?? badge}
        </p>
        <Button onClick={() => (paused ? s.resume() : s.pause())}>
          {paused ? (waits !== '0' ? a.resumeWith(waits) : a.resume) : a.pause}
        </Button>
      </div>
      <Notices s={s} />
      {paused ? <p class="paused-note muted">{waits !== '0' ? a.newWaiting(waits) : a.pausedNote}</p> : null}
      {now && pulse.error ? (
        <div class="alert warn act-notice" role="status">
          <span class="kind">{T.kind.warning}</span>
          <span>{t.old(clock(Date.parse(now.now)))}</span>
          <span>
            <Button onClick={pulse.retry}>{T.states.tryAgain}</Button>
          </span>
        </div>
      ) : null}
      {!now ? (
        pulse.error ? (
          <ErrorState error={pulse.error} onRetry={pulse.retry} focus={false} />
        ) : (
          <Skeleton rows={6} />
        )
      ) : now.cells.length === 0 && (all.length > 0 || lastDay) ? (
        <p class="act-still">{all.length > 0 ? t.onlyList : t.nothingNow}</p>
      ) : null}
      {lastDay && !lastDay.data ? (
        lastDay.error ? (
          <ErrorState error={lastDay.error} onRetry={lastDay.retry} focus={false} />
        ) : (
          <Skeleton rows={6} />
        )
      ) : null}
      {v && cut ? (
        <>
          <Timeline
            v={v}
            cut={cut}
            title={lastDay ? t.lastDay(dayName(v.since)) : t.day}
            live={!lastDay}
            show={setDragged}
            choose={(c) =>
              set(c ? { from: instantOf(v, c.from), to: instantOf(v, c.to) } : { from: '', to: '' })
            }
            chooseKind={(k) => set({ kind: k })}
          />
          <Chosen v={v} cut={cut} set={set} />
          <Flow
            v={v}
            cut={cut}
            live={!lastDay}
            recent={now?.recent.minutes ?? 5}
            choose={set}
            clear={() => {
              setDragged(undefined)
              f.clear()
            }}
          />
        </>
      ) : null}
      <Sessions slug={slug} factoryUrl={factoryUrl} />
      {lastDay && all.length === 0 && !waiting.length && state === 'live' ? (
        <p class="muted">{t.listIsNow}</p>
      ) : (
        <Feed
          slug={slug}
          s={s}
          all={all}
          waiting={waiting}
          factoryUrl={factoryUrl}
          filters={filters}
          filtered={filtered}
          set={(k, x) => set({ [k]: x })}
          clear={() => {
            setDragged(undefined)
            f.clear()
          }}
          unsaid={unsaid}
          keep={KEEP_HERE}
        />
      )}
    </div>
  )
}

export function Activity({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  const s = useStream(brain ? slug : null, KEEP_HERE)
  if (!brain) return gate
  const a = T.activity
  const curator = brain.role === 'curator'
  return (
    <>
      <div class="title-row start">
        <h1 class="title">{a.title}</h1>
      </div>
      <p class="lead screen-lead">
        {a.lead} {curator ? a.leadCurator : a.leadRule}
      </p>
      {s ? (
        <Live
          key={slug}
          slug={slug}
          s={s}
          curator={curator}
          factoryUrl={me().data.value?.installation.factoryUrl ?? null}
        />
      ) : (
        <Skeleton rows={6} />
      )}
    </>
  )
}
