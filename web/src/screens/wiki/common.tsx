// What the wiki screens share: the brain they are in (and the person's role there), the status and type
// of a page in words, the filters kept in the address (they survive a reload, DESIGN.md «Layout»), and a
// region that announces what an action did.
import type { ComponentChildren } from 'preact'
import { useLocation } from 'preact-iso'
import { pageHref } from '../../lib/markdown.ts'
import { formatNumber } from '../../locale.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { viewState, writeBlocked } from '../../ui/state.ts'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { type BrainOne, brainResource } from '../Brain.tsx'
import { brainsResource } from '../Home.tsx'

export { pageHref }
export const mapHref = (slug: string) => `/b/${encodeURIComponent(slug)}/wiki`
export const decisionsHref = (slug: string) => `${mapHref(slug)}/decisions`
export const logHref = (slug: string) => `${mapHref(slug)}/log`

// The brain a wiki screen is in; until it is known, its loading or refusal is the screen.
export function useBrain(slug: string): { brain: BrainOne | undefined; gate: ComponentChildren | null } {
  const r = brainResource(slug)
  const brain = r.data.value?.brain
  const state = viewState({
    loading: r.loading.value,
    data: r.data.value,
    error: r.error.value,
    online: online.value,
  })
  if (brain) return { brain, gate: null }
  if (state === 'loading' || !r.error.value) return { brain, gate: <Skeleton rows={3} /> }
  return { brain, gate: <ErrorState error={r.error.value} onRetry={() => void r.reload()} /> }
}

export const isCurator = (b: BrainOne | undefined) => b?.role === 'curator' && b.status !== 'archived'

// Why a change cannot be sent now (offline, or one already on its way), or null.
export const blockedNow = (pending: boolean) => writeBlocked({ online: online.value, pending })

export function StatusTag({ status }: { status: string }) {
  const word = T.wiki.statuses[status] ?? status
  // Current is the sound state (a check), stale and superseded want a look (a sign), retired is simply off.
  const tone = status === 'current' ? ' ok' : status === 'retired' ? '' : ' warn'
  return <span class={`tag status-${status}${tone}`}>{word}</span>
}

// A change no person saw left the page as it is («Review later»): a sign and the word, wherever pages are listed. When
// an agent reviewed it, that and never «Unreviewed»; `agent`, on the page itself, says which (spec
// rsc-brain-agent-review). Nothing for a page a person reviewed.
export function ReviewTag({
  page,
  agent,
}: {
  page: { unreviewed?: boolean; reviewedByAgent?: boolean }
  agent?: string | undefined
}) {
  if (!page.unreviewed) return null
  return page.reviewedByAgent ? (
    <span class="tag" title={T.wiki.byAgentTitle} data-mark="reviewed-by-agent">
      {agent ? T.wiki.byAgentNamed(agent) : T.wiki.byAgent}
    </span>
  ) : (
    <span class="tag warn" title={T.wiki.unreviewedTitle} data-mark="unreviewed">
      {T.wiki.unreviewed}
    </span>
  )
}

export function TypeTag({ type }: { type: string }) {
  return <span class="tag">{T.wiki.types[type] ?? type}</span>
}

// The filters of a screen, read from and written to its address: replacing the history entry, or, for a move
// the person may want to undo with Back (another group, a page in focus), adding one (`push`).
export function useFilters<K extends string>(keys: readonly K[]) {
  const { path, query, route } = useLocation()
  const values = Object.fromEntries(keys.map((k) => [k, query[k] ?? ''])) as Record<K, string>
  const set = (next: Partial<Record<K, string>>, o: { push?: boolean } = {}) => {
    const q = new URLSearchParams()
    for (const [k, v] of Object.entries({ ...query, ...next }) as [string, string][]) if (v) q.set(k, v)
    const qs = q.toString()
    route(qs ? `${path}?${qs}` : path, !o.push)
  }
  const active = keys.some((k) => values[k])
  const clear = () => set(Object.fromEntries(keys.map((k) => [k, ''])) as Partial<Record<K, string>>)
  return { values, set, active, clear }
}

// What the last action did, said to a screen reader too.
export function Said({ text, tone = 'ok' }: { text: string | null; tone?: 'ok' | 'error' }) {
  return (
    <p class={`said ${tone}`} role={tone === 'ok' ? 'status' : 'alert'}>
      {text}
    </p>
  )
}

// The tabs of an entry of the side bar that holds several screens (spec web-decidir-brain-factory, B5). The one shown is
// marked; a count is how much waits there.
export type Tab = { href: string; label: string; here: boolean; count?: number }
export function Tabs({ label, items }: { label: string; items: Tab[] }) {
  if (items.length < 2) return null
  return (
    <nav class="tabs" aria-label={label}>
      {items.map((i) => (
        <a key={i.href} href={i.href} aria-current={i.here ? 'page' : undefined}>
          {i.label}
          {i.count ? (
            <>
              {' '}
              <span class="tag tab-count">{formatNumber(i.count)}</span>
            </>
          ) : null}
        </a>
      ))}
    </nav>
  )
}

// «To review»: what is not in the wiki yet, and what already is and nobody looked at. The second is the curators'.
export function ReviewNav({ brain, at }: { brain: BrainOne | undefined; at: 'proposals' | 'changes' }) {
  if (!brain) return null
  const base = `/b/${encodeURIComponent(brain.slug)}`
  // The live numbers of the brains, as the side bar shows them; the brain's own until they come.
  const stats = brainsResource().data.value?.brains.find((b) => b.slug === brain.slug)?.stats ?? brain.stats
  const s = T.shell
  return (
    <Tabs
      label={s.review}
      items={[
        {
          href: `${base}/proposals`,
          label: s.proposals,
          here: at === 'proposals',
          count: stats?.pendingProposals ?? 0,
        },
        ...(brain.role === 'curator' || at === 'changes'
          ? [
              {
                href: `${base}/review-later`,
                label: s.reviewLater,
                here: at === 'changes',
                count: stats?.pendingReview ?? 0,
              },
            ]
          : []),
      ]}
    />
  )
}

export function WikiNav({ slug, at }: { slug: string; at: 'pages' | 'decisions' | 'graph' | 'log' }) {
  const s = T.shell
  return (
    <Tabs
      label={s.wiki}
      items={[
        { href: mapHref(slug), label: s.pages, here: at === 'pages' },
        { href: decisionsHref(slug), label: s.decisions, here: at === 'decisions' },
        { href: `${mapHref(slug)}/graph`, label: s.graph, here: at === 'graph' },
        { href: logHref(slug), label: s.log, here: at === 'log' },
      ]}
    />
  )
}

// Memory use is for curators (spec learning-memory E3); anyone else has the health of the wiki alone.
export function HealthNav({ brain, at }: { brain: BrainOne | undefined; at: 'wiki' | 'memory' }) {
  if (brain?.role !== 'curator') return null
  const base = `/b/${encodeURIComponent(brain.slug)}`
  const s = T.shell
  return (
    <Tabs
      label={s.health}
      items={[
        { href: `${base}/health`, label: s.wiki, here: at === 'wiki' },
        { href: `${base}/memory`, label: s.memory, here: at === 'memory' },
      ]}
    />
  )
}

export function WikiHead({
  title,
  lead,
  children,
}: {
  title: string
  lead?: ComponentChildren
  children?: ComponentChildren
}) {
  return (
    <>
      <div class="title-row start">
        <h1 class="title">{title}</h1>
        {children}
      </div>
      {lead ? <p class="lead">{lead}</p> : null}
    </>
  )
}
