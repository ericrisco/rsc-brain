// The detail, event by event (spec B6 «Activity: en vivo», spec activity-live): what one person did in a row is one line
// that opens. It goes by what was chosen above, and by its own filters. New lines never interrupt a screen reader.
import { useRef, useState } from 'preact/hooks'
import {
  type ActivityFilters,
  clientsOf,
  copiedPages,
  describeEvent,
  type FeedRow,
  filterEvents,
  groupEvents,
  KINDS,
  type Rows,
  sayRow,
} from '../../lib/activity.ts'
import { ago } from '../../lib/brains.ts'
import { isAddress, pageHref } from '../../lib/markdown.ts'
import type { LiveEvent, Stream } from '../../live/stream.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Icon, type IconName } from '../../ui/icons.tsx'
import { Empty, Skeleton } from '../../ui/states.tsx'
import { entryHref } from '../journal/common.tsx'
import { proposalHref } from '../proposals/data.ts'
import { Ref } from './Ref.tsx'
import { clock } from './words.ts'

const PAGE = 50

// Where an event leads: the entry, the proposal or the page it names.
function hrefOf(slug: string, e: LiveEvent): string | null {
  const id = e.target?.id ?? ''
  if (e.kind.startsWith('entry.') && id.startsWith('ent_') && e.target?.label !== 'forgotten')
    return entryHref(slug, id)
  if (e.kind.startsWith('proposal.') && id.startsWith('prp_')) return proposalHref(slug, id)
  if (e.kind === 'read' && e.target?.label && isAddress(e.target.label)) return pageHref(slug, e.target.label)
  return null
}

const ICONS: Record<string, IconName> = {
  reads: 'wiki',
  searches: 'search',
  writes: 'journal',
  wiki: 'pencil',
  sessions: 'activity',
  proposals: 'proposals',
}

function Refs({ e, factoryUrl }: { e: LiveEvent; factoryUrl: string | null }) {
  return (
    <>
      {e.key?.ref ? (
        <>
          {' · '}
          <Ref value={e.key.ref} factoryUrl={factoryUrl} byService={e.key.service} />
        </>
      ) : null}
      {e.sessionRef && e.sessionRef !== e.key?.ref ? (
        <>
          {' · '}
          <Ref value={e.sessionRef} factoryUrl={factoryUrl} byService={e.key?.service} />
        </>
      ) : null}
    </>
  )
}

const When = ({ at }: { at: string }) => (
  <time dateTime={at} title={at ? T.dateTime(at) : undefined}>
    {ago(at) ?? ''}
  </time>
)

function What({ slug, e, what }: { slug: string; e: LiveEvent | null; what: string }) {
  const href = e ? hrefOf(slug, e) : null
  return href ? (
    <a class="act-what" href={href}>
      {what}
    </a>
  ) : (
    <span class="act-what">{what}</span>
  )
}

const EACH = 100
function Line({ slug, r, factoryUrl }: { slug: string; r: FeedRow; factoryUrl: string | null }) {
  const a = T.activity
  const { e, events } = r
  const [open, setOpen] = useState(false)
  const d = describeEvent(e)
  const said = sayRow(r)
  // The same thing, done once or many times, leads to it.
  const only = events.every((x) => x.target?.id === e.target?.id)
  const id = `act-row-${e.id}`
  return (
    <li class="act-item" data-kind={d.kind}>
      <span class={`act-icon k-${d.kind}`} aria-hidden="true">
        <Icon name={copiedPages(e) !== null ? 'copy' : (ICONS[d.kind] ?? 'activity')} size={18} />
      </span>
      <div class="act-said">
        <p class="act-line">
          <strong>{d.who}</strong> {d.client ? <span class="muted">{a.by(d.client)} </span> : null}
          {d.forWhom ? <span class="muted">{a.forWhom(d.forWhom)} </span> : null}
          {said.did}
          {said.what ? (
            <>
              {' '}
              <What slug={slug} e={only ? e : null} what={said.what} />
            </>
          ) : null}
          {said.times > 1 ? <span class="tag act-count">{a.times(said.times)}</span> : null}
        </p>
        <p class="meta wrap">
          {a.kinds[d.kind] ?? e.kind}
          <Refs e={e} factoryUrl={factoryUrl} />
        </p>
        {events.length > 1 ? (
          <>
            <button
              type="button"
              class="read-more act-open"
              aria-expanded={open ? 'true' : 'false'}
              aria-controls={open ? id : undefined}
              onClick={() => setOpen(!open)}
            >
              {open ? a.hideEach : a.seeEach(events.length)}
            </button>
            {open ? (
              <ul id={id} class="act-each">
                {events.slice(0, EACH).map((x) => {
                  const one = describeEvent(x)
                  return (
                    <li key={x.id}>
                      <span>
                        {one.did} {one.what ? <What slug={slug} e={x} what={one.what} /> : null}
                      </span>
                      <time class="act-when" dateTime={x.at} title={x.at ? T.dateTime(x.at) : undefined}>
                        {clock(Date.parse(x.at))}
                      </time>
                    </li>
                  )
                })}
                {events.length > EACH ? (
                  <li class="muted">{a.pulse.moreDoers(events.length - EACH)}</li>
                ) : null}
              </ul>
            ) : null}
          </>
        ) : null}
      </div>
      <p class="act-when">
        <When at={e.at} />
      </p>
    </li>
  )
}

export function Feed({
  slug,
  s,
  all,
  waiting,
  factoryUrl,
  filters: f,
  filtered,
  set,
  clear,
  unsaid,
  keep,
}: {
  slug: string
  s: Stream
  // What the list holds, newest first, and what waits while it is paused.
  all: LiveEvent[]
  waiting: LiveEvent[]
  factoryUrl: string | null
  filters: ActivityFilters
  filtered: boolean
  set: (k: 'client' | 'kind' | 'ref', v: string) => void
  clear: () => void
  // How many more the drawing counts in the area chosen, whose line in the list does not say where it was.
  unsaid: number
  keep: number
}) {
  const a = T.activity
  const [limit, setLimit] = useState(PAGE)
  // The rows stay the same ones while the list lives; other filters, other rows.
  const by = JSON.stringify([f.client, f.kind, f.ref, f.who, f.area])
  const known = useRef<{ by: string; rows: Rows }>({ by, rows: new Map() })
  if (known.current.by !== by || known.current.rows.size > keep * 4) known.current = { by, rows: new Map() }
  const rows = groupEvents(filterEvents(all, f), known.current.rows)
  const nActive = [f.client, f.kind, f.ref].filter(Boolean).length
  const clients = clientsOf([...waiting, ...all])
  const state = s.state.value
  const onSet = (k: 'client' | 'kind' | 'ref') => (e: Event) => {
    set(k, (e.currentTarget as HTMLInputElement | HTMLSelectElement).value)
    setLimit(PAGE)
  }
  return (
    <section class="act-feed card pad" aria-labelledby="act-feed-title">
      <div class="section-head">
        <h2 id="act-feed-title" class="sec-title">
          {a.feedTitle}
        </h2>
      </div>
      <details class="filter-box act-filters">
        <summary>
          {a.filters}
          {nActive ? <span class="tag">{nActive}</span> : null}
        </summary>
        <search aria-label={a.filters}>
          <form class="filters" onSubmit={(e) => e.preventDefault()}>
            <div class="field">
              <label for="act-client">{a.client}</label>
              <select id="act-client" value={f.client} onChange={onSet('client')}>
                <option value="">{a.anyClient}</option>
                {[...new Set([...clients, ...(f.client ? [f.client] : [])])].map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div class="field">
              <label for="act-kind">{a.kind}</label>
              <select id="act-kind" value={f.kind} onChange={onSet('kind')}>
                <option value="">{a.anyKind}</option>
                {KINDS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {a.kinds[k.id]}
                  </option>
                ))}
              </select>
            </div>
            <div class="field grow">
              <label for="act-ref">{a.ref}</label>
              <input
                id="act-ref"
                type="search"
                value={f.ref}
                autocomplete="off"
                aria-describedby="act-ref-hint"
                onInput={onSet('ref')}
              />
              <span id="act-ref-hint" class="hint">
                {a.refHint}
              </span>
            </div>
          </form>
        </search>
      </details>
      {all.length === 0 && (state === 'connecting' || state === 'reconnecting') && !waiting.length ? (
        <Skeleton rows={3} />
      ) : all.length === 0 && !waiting.length ? (
        <Empty title={a.emptyTitle}>
          <p>{a.emptyLead}</p>
        </Empty>
      ) : rows.length === 0 && filtered ? (
        <>
          <Empty title={a.filteredEmpty} filtered onClear={clear} />
          {all.length >= keep ? <p class="muted small">{a.tooMuch(keep)}</p> : null}
        </>
      ) : (
        <>
          <ul class="list act-list" aria-label={a.feedTitle}>
            {rows.slice(0, limit).map((r) => (
              <Line key={r.key} slug={slug} r={r} factoryUrl={factoryUrl} />
            ))}
          </ul>
          {rows.length > limit ? (
            <Button onClick={() => setLimit(limit + PAGE)}>
              {a.showMore(Math.min(PAGE, rows.length - limit))}
            </Button>
          ) : all.length >= keep ? (
            <p class="muted small">{a.tooMuch(keep)}</p>
          ) : null}
        </>
      )}
      {unsaid > 0 ? <p class="muted act-unsaid">{a.pulse.unsaid(unsaid)}</p> : null}
    </section>
  )
}
