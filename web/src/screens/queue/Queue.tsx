// What waits in all the brains I curate (spec rsc-brain-one-queue). Who: whoever curates some; anyone else is told whom to
// ask. Job: see what needs my decision, wherever it is, what has waited longest first, and take one after another. Done
// when: the list is empty, and it says when the last one was decided. Each one opens in its own screen and leads to the
// next; the filter is in the address, so it is there on coming back. Only what waits is here.
import { useMemo, useRef } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { usePages } from '../../api/pages.ts'
import type { Resource } from '../../api/resource.ts'
import { ago, toReview } from '../../lib/brains.ts'
import { inSight } from '../../lib/invisible.ts'
import { filterOf, QUEUE, type QueueFilter, queuedHref, REASONS } from '../../lib/queue.ts'
import { NO_ACCESS, useQueueFeed } from '../../live/queue.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { SectionHead } from '../../ui/Section.tsx'
import { Empty, ErrorState, Skeleton } from '../../ui/states.tsx'
import { brainsResource } from '../Home.tsx'
import { More } from '../journal/Lists.tsx'
import { proposer } from '../proposals/Inbox.tsx'
import { useFilters, WikiHead } from '../wiki/common.tsx'
import { askQueue, type QueueItem, type QueuePage, queueResource } from './data.ts'

export function Queue() {
  const r = brainsResource()
  const brains = r.data.value?.brains
  const w = T.queue
  if (!brains)
    return (
      <>
        <WikiHead title={w.title} lead={w.lead} />
        {r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : (
          <Skeleton rows={4} />
        )}
      </>
    )
  // Nobody here decides: it is not asked for, and it is said what this is.
  if (!brains.some((b) => b.role === 'curator'))
    return (
      <>
        <WikiHead title={w.title} />
        <Empty title={w.notYoursTitle}>
          <p>{w.notYoursLead}</p>
          <p>
            <a href="/">{T.states.goHome}</a>
          </p>
        </Empty>
      </>
    )
  return (
    <List
      brains={r}
      counted={toReview(brains).count}
      nameOf={(slug) => brains.find((b) => b.slug === slug)?.name}
    />
  )
}

function Line({ p, f }: { p: QueueItem; f: QueueFilter }) {
  const w = T.proposals
  return (
    <li>
      <p class="list-title">
        <a href={queuedHref(p, f)}>
          <bdi>{inSight(p.title)}</bdi>
        </a>
        {p.reasons.map((x) => (
          <span key={x} class="tag">
            {T.queue.why[x] ?? x}
          </span>
        ))}
        {p.old ? (
          <span class="tag warn" title={w.oldTitle}>
            {w.old}
          </span>
        ) : null}
      </p>
      <p class="meta">
        <strong>
          <bdi>{inSight(p.brain.name)}</bdi>
        </strong>
        {` · ${[w.from(proposer(p)), T.queue.parts(p.waiting)].join(' · ')} · `}
        <time dateTime={p.createdAt} title={T.dateTime(p.createdAt)}>
          {w.sent(ago(p.createdAt) ?? '')}
        </time>
      </p>
    </li>
  )
}

function List({
  brains,
  counted,
  nameOf,
}: {
  brains: Resource<unknown>
  counted: number
  nameOf: (slug: string) => string | undefined
}) {
  const w = T.queue
  const filters = useFilters(['brain', 'reason'] as const)
  const f = filterOf(filters.values)
  const r = queueResource(f)
  useFresh(r)
  const d = r.data.value
  const { behind, also } = useQueueFeed(r, brains, counted)
  const error = r.error.value
  // Whoever stopped curating the brain picked, or curates none any more, sees nothing of before.
  const lost = error && NO_ACCESS.has(error.status)
  // The filters stay as they were while the list of a new one comes.
  const last = useRef<QueuePage | undefined>(undefined)
  if (lost) last.current = undefined
  else if (d) last.current = d
  const first = useMemo(() => d, [d])
  const p = usePages<QueueItem>(
    first,
    (cursor) => askQueue(f, { cursor }).then(also),
    (x) => x.id,
  )
  const on = Boolean(f.brain || f.reason)
  const clear = () => filters.set({ brain: '', reason: '' })
  return (
    <>
      <WikiHead title={w.title} lead={w.lead} />
      {last.current && (on || last.current.total > 0) ? (
        <Pick page={last.current} f={f} nameOf={nameOf} set={filters.set} />
      ) : null}
      {behind && !lost && p.first && online.value ? (
        <div class="alert warn" role="status">
          <span class="kind">{T.kind.warning}</span>
          <span>{w.behind}</span>
          <p class="actions">
            <Button onClick={() => void r.reload()}>{T.states.tryAgain}</Button>
          </p>
        </div>
      ) : null}
      {lost && error.status === 404 && f.brain ? (
        <Empty title={w.noneTitle} filtered onClear={clear}>
          <p>{w.brainGone}</p>
        </Empty>
      ) : error && (lost || !p.first) ? (
        <ErrorState error={error} onRetry={() => void r.reload()} />
      ) : !p.first ? (
        <Skeleton rows={4} />
      ) : !d || p.items.length === 0 ? (
        on ? (
          <Empty title={w.noneTitle} filtered onClear={clear} />
        ) : (
          <Empty title={w.noneTitle}>
            <p>{d?.lastDecisionAt ? w.since(T.dateTime(d.lastDecisionAt)) : w.never}</p>
            <p class="muted">{w.noneLead}</p>
            <p>
              <a href="/">{T.states.goHome}</a>
            </p>
          </Empty>
        )
      ) : (
        <section class="card pad" aria-labelledby="queue-title">
          <SectionHead id="queue-title" title={w.waiting} meta={T.proposals.count(p.first.total)} />
          <ul class="list queue-list" aria-label={w.list}>
            {p.items.map((x) => (
              <Line key={x.id} p={x} f={f} />
            ))}
          </ul>
          <More p={p} />
        </section>
      )}
      <p class="sr-only" role="status">
        {p.first && !lost ? T.proposals.count(p.first.total) : ''}
      </p>
    </>
  )
}

// Each filter says how many each choice would leave with the other one as it is.
function Pick({
  page,
  f,
  nameOf,
  set,
}: {
  page: QueuePage
  f: QueueFilter
  nameOf: (slug: string) => string | undefined
  set: (next: Partial<QueueFilter>) => void
}) {
  const w = T.queue
  const pick = (k: keyof QueueFilter) => (e: Event) =>
    set({ [k]: (e.currentTarget as HTMLSelectElement).value })
  const brains = page.brains.some((b) => b.slug === f.brain)
    ? page.brains
    : f.brain && nameOf(f.brain)
      ? [...page.brains, { slug: f.brain, name: nameOf(f.brain) as string, count: 0 }]
      : page.brains
  const count = (x: string) => page.reasons.find((y) => y.reason === x)?.count ?? 0
  return (
    <search aria-label={w.filters}>
      <form class="filters" action={QUEUE} onSubmit={(e) => e.preventDefault()}>
        <div class="field">
          <label for="queue-brain">{w.brain}</label>
          <select id="queue-brain" value={f.brain} onChange={pick('brain')}>
            <option value="">{w.anyBrain}</option>
            {brains.map((b) => (
              <option key={b.slug} value={b.slug}>
                {w.choice(inSight(b.name), b.count)}
              </option>
            ))}
          </select>
        </div>
        <div class="field">
          <label for="queue-reason">{w.reason}</label>
          <select id="queue-reason" value={f.reason} onChange={pick('reason')}>
            <option value="">{w.anyReason}</option>
            {REASONS.filter((x) => count(x) > 0 || x === f.reason).map((x) => (
              <option key={x} value={x}>
                {w.choice(w.why[x] as string, count(x))}
              </option>
            ))}
          </select>
        </div>
      </form>
    </search>
  )
}
