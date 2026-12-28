// The sessions open now (spec activity-live), only when there are: a card each, with who, what they do, since when, and a
// beat while they work. Those with nothing written for a while are apart, and still.
import { useRef } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { ago, clientLabel } from '../../lib/brains.ts'
import { sessionWhat } from '../../lib/journal.ts'
import { T } from '../../text.ts'
import { ErrorState } from '../../ui/states.tsx'
import { sessionHref, sessionsHref } from '../journal/common.tsx'
import { type SessionView, sessionsResource } from '../journal/data.ts'
import { Ref } from './Ref.tsx'
import { clock } from './words.ts'

const SESSIONS_SHOWN = 20
// An open session with nothing written for this long is quiet, not active.
export const QUIET_MS = 30 * 60_000

function Beat() {
  return (
    <svg class="act-beat" viewBox="0 0 64 24" width="64" height="24" aria-hidden="true">
      <path class="flat" d="M0 12H18L22 5L28 20L33 2L38 15L41 12H64" />
      <path class="run" d="M0 12H18L22 5L28 20L33 2L38 15L41 12H64" pathLength="100" />
    </svg>
  )
}

function Cards({
  slug,
  items,
  factoryUrl,
  quiet,
}: {
  slug: string
  items: SessionView[]
  factoryUrl: string | null
  quiet: boolean
}) {
  const a = T.activity
  return (
    <ul class="act-cards">
      {items.slice(0, SESSIONS_SHOWN).map((s) => (
        <li key={s.id} class={`act-card${quiet ? ' quiet' : ''}`}>
          <p class="act-card-who">
            <strong>{clientLabel(s.client) ?? s.author.name}</strong>
            {s.client ? <span class="muted">{s.author.name}</span> : null}
            {quiet ? null : <Beat />}
          </p>
          <p class="list-title">
            <a href={sessionHref(slug, s.id)}>{sessionWhat(s).title}</a>
          </p>
          <p class="meta wrap">
            {quiet
              ? a.quietSince(clock(Date.parse(s.lastActivityAt)))
              : [a.opened(ago(s.openedAt) ?? ''), a.lastSeen(ago(s.lastActivityAt) ?? '')].join(' · ')}
            {s.ref ? (
              <>
                {' · '}
                <Ref value={s.ref} factoryUrl={factoryUrl} byService={s.viaService} />
              </>
            ) : null}
          </p>
        </li>
      ))}
    </ul>
  )
}

export function Sessions({
  slug,
  factoryUrl,
  paused,
}: {
  slug: string
  factoryUrl: string | null
  // Held as it was, as the rest of the page.
  paused: boolean
}) {
  const a = T.activity
  // Agents' and services' sessions, filtered by the server (so a page and its total count only those);
  // the web's own edits show in the feed, not here.
  const r = sessionsResource(slug, { status: 'open', agents: '1' })
  useFresh(r)
  const held = useRef(r.data.value)
  const fresh = r.data.value
  if (!paused || !held.current) held.current = fresh
  const list = held.current
  const now = Date.now()
  const quiet = (s: SessionView) => now - Date.parse(s.lastActivityAt) > QUIET_MS
  const open = list?.items ?? []
  const active = open.filter((s) => !quiet(s))
  const idle = open.filter(quiet)
  const failed = !list && r.error.value
  if (!open.length && !failed) return null
  return (
    <div class="act-sessions">
      {active.length || failed ? (
        <section aria-labelledby="act-sessions-title">
          <h2 id="act-sessions-title" class="section-title">
            {a.sessionsTitle}
            {list ? <span class="count">{active.length}</span> : null}
          </h2>
          {failed ? (
            <ErrorState error={failed} onRetry={() => void r.reload()} focus={false} />
          ) : (
            <Cards slug={slug} items={active} factoryUrl={factoryUrl} quiet={false} />
          )}
        </section>
      ) : null}
      {idle.length ? (
        <section aria-labelledby="act-quiet-title">
          <h2 id="act-quiet-title" class="section-title">
            {a.quietTitle}
            <span class="count">{idle.length}</span>
          </h2>
          <Cards slug={slug} items={idle} factoryUrl={factoryUrl} quiet />
        </section>
      ) : null}
      {list && list.total > SESSIONS_SHOWN ? (
        <p class="muted small">
          <a href={`${sessionsHref(slug)}?status=open`}>{T.journal.title}</a>
        </p>
      ) : null}
    </div>
  )
}
