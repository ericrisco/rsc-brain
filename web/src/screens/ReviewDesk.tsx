import { useEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { api } from '../api/index.ts'
import { ago } from '../lib/brains.ts'
import { brainTone, matches, waiting } from '../lib/directory.ts'
import { T } from '../text.ts'
import { Icon } from '../ui/icons.tsx'
import { type BrainRow, brainsResource } from './Home.tsx'
import { type InboxPage, inboxHref, PAGE_SIZE, proposalHref } from './proposals/data.ts'
import { type ChangePage, changeHref, reviewHref } from './review/data.ts'

type Job = { slug: string; status: 'pending' | 'partially_applied' | 'pending_review'; cursor?: string }
type Row = {
  slug: string
  title: string
  author: string
  count: number
  at: string
  href: string
  kind: 'proposals' | 'applied'
}
function jobs(brains: BrainRow[]) {
  const tasks: Job[] = []
  for (const b of brains) {
    if (!waiting(b)) continue
    const { slug, stats } = b
    if (stats.pendingProposals) tasks.push({ slug, status: 'pending' }, { slug, status: 'partially_applied' })
    if (stats.pendingReview) tasks.push({ slug, status: 'pending_review' })
  }
  return tasks
}
async function read({ slug, status, cursor }: Job) {
  const path = { slug },
    query = { limit: PAGE_SIZE, cursor }
  if (status === 'pending_review') {
    const d = await api.call<ChangePage>('changes', { path, query: { ...query, state: status } })
    return {
      next: d.next,
      rows: d.items.map(
        (x): Row => ({
          slug,
          title: x.title,
          author: x.actor.name,
          count: x.parts,
          at: x.at,
          href: changeHref(slug, x.id),
          kind: 'applied',
        }),
      ),
    }
  }
  const d = await api.call<InboxPage>('proposals', { path, query: { ...query, status, order: 'oldest' } })
  return {
    next: d.next,
    rows: d.items.map(
      (x): Row => ({
        slug,
        title: x.title,
        author: x.agent || x.authorName,
        count: x.opCount,
        at: x.createdAt,
        href: proposalHref(slug, x.id),
        kind: 'proposals',
      }),
    ),
  }
}
// Each request uses the existing scoped endpoints. Keep concurrency independent of membership count.
// Load a page per source, never fetch a proposal body or open a journal entry just for the list.
export function ReviewDesk() {
  const { path, route } = useLocation(),
    w = T.desk
  const resource = brainsResource(),
    data = resource.data.value
  const [rows, setRows] = useState<Row[]>([]),
    [failed, errors] = useState<Job[]>([]),
    [more, setMore] = useState<Job[]>([])
  const [busy, loading] = useState(true),
    [batch, setBatch] = useState<Job[] | null>(null)
  const [term, search] = useState(''),
    [kind, select] = useState('all'),
    [slug, filter] = useState(''),
    [reverse, flip] = useState(false),
    [showFilters, setShowFilters] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const autoSelected = useRef(false)
  const brains = data?.brains.filter((b) => b.role === 'curator' && b.status !== 'archived') ?? []
  const names = new Map(brains.map((b) => [b.slug, b.name]))
  // Polling the directory returns a new object every time. Reload the desk only when
  // membership, counts or activity change; otherwise keep the loaded pages and scroll.
  const [refresh, forceRefresh] = useState(0)
  const source = data
    ? JSON.stringify([
        refresh,
        brains.map((b) => [b.slug, b.stats.pendingProposals, b.stats.pendingReview, b.stats.lastActivityAt]),
      ])
    : ''
  const [batchSource, setSource] = useState('')
  useEffect(() => {
    const snapshot = resource.data.peek()
    if (!source || !snapshot) return
    const append = batch && batchSource === source
    const tasks = append ? [...batch] : jobs(snapshot.brains)
    let stopped = false
    const collected: Row[] = [],
      broken: Job[] = [],
      next: Job[] = []
    loading(true)
    async function worker() {
      while (!stopped) {
        const job = tasks.shift()
        if (!job) return
        try {
          const result = await read(job)
          collected.push(...result.rows)
          if (result.next && result.next !== job.cursor) next.push({ ...job, cursor: result.next })
        } catch {
          broken.push(job)
        }
      }
    }
    void Promise.all(Array.from({ length: 4 }, worker)).then(() => {
      if (stopped) return
      setRows((prev) => [
        ...new Map([...(append ? prev : []), ...collected].map((x) => [x.href, x])).values(),
      ])
      errors((previous) => (append ? [...previous, ...broken] : broken))
      setMore(next)
      loading(false)
    })
    return () => {
      stopped = true
    }
  }, [resource, batch, source, batchSource])
  useEffect(() => {
    const selected = box.current?.querySelector('[aria-current="page"]')
    selected?.scrollIntoView({ block: 'nearest' })
  }, [path, rows])
  const available = rows.filter(
    (x) => names.has(x.slug) && (!slug || slug === x.slug) && matches(`${x.title} ${x.author}`, term),
  )
  const list = available
    .filter((x) => kind === 'all' || x.kind === kind)
    .sort((a, b) => (Date.parse(a.at) - Date.parse(b.at)) * (reverse ? -1 : 1))
  const detail = path !== '/review'
  const current = rows.find((x) => x.href === path)
  const currentIndex = list.findIndex((x) => x.href === path)
  useEffect(() => {
    if (autoSelected.current || busy || !data || path !== '/review' || !list.length) return
    autoSelected.current = true
    if (window.matchMedia('(min-width: 1101px)').matches) route(`${list[0]?.href}?desk=1`, true)
  }, [busy, data, path, list.length])
  const problem = failed.length > 0 || resource.error.value
  return (
    <>
      <div class="queue-pane" ref={box} data-detail={detail ? 'yes' : 'no'}>
        <div class="queue-head">
          <div class="title-row">
            <h1 class="title">{w.title}</h1>
            <span class="queue-count">
              {brains.reduce((sum, b) => sum + waiting(b), 0)} {w.pendingLabel}
            </span>
            <button
              type="button"
              class="button quiet"
              disabled={resource.loading.value}
              onClick={async () => {
                await resource.reload()
                forceRefresh((n) => n + 1)
              }}
              aria-label={w.reload}
              title={w.reload}
            >
              ↻
            </button>
          </div>
          <div class="queue-controls">
            <select
              class="input"
              value={slug}
              aria-label={w.brains}
              onChange={(e) => filter(e.currentTarget.value)}
            >
              <option value="">{w.brains}</option>
              {brains.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {b.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              class="button secondary queue-filter-button"
              aria-expanded={showFilters}
              onClick={() => setShowFilters(!showFilters)}
            >
              <Icon name="filter" size={16} />
              {w.filters}
            </button>
          </div>
          {showFilters || term ? (
            <input
              type="search"
              class="input"
              value={term}
              placeholder={w.search}
              aria-label={w.search}
              onInput={(e) => search(e.currentTarget.value)}
            />
          ) : null}
          <div class="desk-tabs">
            {(['all', 'proposals', 'applied'] as const).map((k) => (
              <button type="button" key={k} aria-pressed={kind === k} onClick={() => select(k)}>
                {w[k]} {available.filter((x) => k === 'all' || x.kind === k).length}
              </button>
            ))}
          </div>
          <button class="linkish" type="button" onClick={() => flip(!reverse)}>
            {reverse ? w.newest : w.oldest} ↕
          </button>
        </div>
        {problem ? (
          <div class="alert warn" role="alert">
            {w.error}
            {failed.map((j) => (
              <p key={j.slug + j.status}>
                <a href={j.status === 'pending_review' ? reviewHref(j.slug) : inboxHref(j.slug, j.status)}>
                  {names.get(j.slug)} ·{' '}
                  {j.status === 'pending_review' ? w.applied : T.proposals.statusWord[j.status]}
                </a>
              </p>
            ))}
          </div>
        ) : null}
        {busy && !resource.error.value ? (
          <p class="queue-msg" role="status">
            {w.load}
          </p>
        ) : null}
        {!busy && !problem && !list.length && !more.length ? (
          <p class="queue-msg" role="status">
            {w.empty}
          </p>
        ) : null}
        <ul
          class="queue-rows"
          aria-label={w.title}
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.metaKey || !['j', 'k', 'ArrowUp', 'ArrowDown'].includes(e.key))
              return
            const links = Array.from(e.currentTarget.querySelectorAll('a'))
            const idx = links.indexOf(e.target as HTMLAnchorElement)
            e.preventDefault()
            e.stopPropagation()
            links[idx + (['j', 'ArrowDown'].includes(e.key) ? 1 : -1)]?.focus()
          }}
        >
          {list.map((x) => (
            <li key={x.href}>
              <a href={`${x.href}?desk=1`} aria-current={path === x.href ? 'page' : undefined}>
                <span class="queue-context">
                  <span class="brain-mark" data-brain-tone={brainTone(x.slug)}>
                    {names.get(x.slug)?.slice(0, 2).toUpperCase()}
                  </span>
                  {names.get(x.slug)}
                  <time dateTime={x.at}>{ago(x.at)}</time>
                </span>
                <strong>{x.title}</strong>
                <span>
                  {w[x.kind]} · {w.changes}: {x.count} · {x.author}
                </span>
              </a>
            </li>
          ))}
        </ul>
        {more.length ? (
          <button
            type="button"
            class="button secondary"
            disabled={busy}
            onClick={() => {
              setSource(source)
              setBatch(more)
            }}
          >
            {T.desk.more}
          </button>
        ) : null}
      </div>
      {detail ? (
        <div class="queue-return">
          <a class="queue-back" href="/review">
            ← {w.back}
          </a>
          <span class="queue-breadcrumb">
            {current ? (
              <>
                <span class="brain-mark" data-brain-tone={brainTone(current.slug)}>
                  {names.get(current.slug)?.slice(0, 2).toUpperCase()}
                </span>{' '}
                <a href={`/b/${encodeURIComponent(current.slug)}`}>{names.get(current.slug)}</a>{' '}
                <span class="muted">/ {current.kind === 'proposals' ? w.proposals : w.applied}</span>
              </>
            ) : null}
          </span>
          {currentIndex >= 0 ? (
            <nav class="queue-navigation" aria-label={w.title}>
              <span>
                {currentIndex + 1} / {list.length}
              </span>
              {currentIndex > 0 ? (
                <a aria-label={w.previous} href={`${list[currentIndex - 1]?.href}?desk=1`}>
                  ‹
                </a>
              ) : (
                <span aria-hidden="true">‹</span>
              )}
              {currentIndex + 1 < list.length ? (
                <a aria-label={w.next} href={`${list[currentIndex + 1]?.href}?desk=1`}>
                  ›
                </a>
              ) : (
                <span aria-hidden="true">›</span>
              )}
            </nav>
          ) : null}
        </div>
      ) : null}
    </>
  )
}
