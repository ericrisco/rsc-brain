// The health of a wiki (spec B6 «Health», B2 «Salud de la wiki»; T038; rsc-brain-health-for-agents). Who: any member;
// curators and contributors (through an agent) fix. Job: see what needs care and get it done. Done when: it is handed to
// an agent, opened where it is fixed, or said to be fine as it is; or the screen says «Nothing to fix». One kind of
// problem is open at a time, the first ten of it, and it is in the address (#health-long), so a link opens its own.
// A reader cannot fix: they are told which curators to tell. The checks run on the server each time it opens (no AI).
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../api/client.ts'
import { useFresh } from '../api/fresh.ts'
import { api } from '../api/index.ts'
import { resource } from '../api/resource.ts'
import { writtenTitle } from '../lib/activity.ts'
import {
  apart,
  askAgent,
  type Ended,
  HEALTH_SECTIONS,
  type Health,
  type Lists,
  laneOf,
  lanesOf,
  type Mark,
  markPages,
  type OpenId,
  openOf,
  type Piece,
  type Problem,
  type ProblemPage,
  problemsOf,
  type SectionId,
  totalProblems,
} from '../lib/health.ts'
import { pageHref, plainText } from '../lib/markdown.ts'
import { online } from '../session.ts'
import { localizeMessage, T } from '../text.ts'
import { Button } from '../ui/Button.tsx'
import { CopyButton } from '../ui/CopyButton.tsx'
import { Dialog } from '../ui/Dialog.tsx'
import { Icon, type IconName } from '../ui/icons.tsx'
import { viewState } from '../ui/state.ts'
import { ErrorState, FormAlert, Skeleton } from '../ui/states.tsx'
import { TextArea } from '../ui/TextArea.tsx'
import { curatorNames } from './journal/data.ts'
import { SleepForYou } from './sleep/ForYou.tsx'
import { blockedNow, HealthNav, logHref, useBrain } from './wiki/common.tsx'
import { pageResource } from './wiki/data.ts'

const FIRST = 10
const STEP = 50
// The most the server gives of one list at once.
const AT_ONCE = 200
// From here on the kinds are a column and the open one is beside them (health.css says the same).
const BESIDE = '(min-width: 1700px)'

const ICON: Record<OpenId, IconName> = {
  broken: 'unlink',
  conflicts: 'clash',
  orphans: 'alone',
  stale: 'log',
  unavailableSources: 'gone',
  long: 'long',
  similarTitles: 'twins',
  marked: 'check',
}

// Under the wiki's key: a change to the wiki (wiki.changed, from the live feed) asks for it again.
export const healthResource = (slug: string) =>
  resource<Health>(`brain:${slug}:wiki:health`, () =>
    api.call<Health>('wikiHealth', { path: { slug }, query: { limit: FIRST } }),
  )

// The rows of one list: the ten that came with the report, and as many more as the person asked for, asked again
// whenever the report is.
function useRows<R>(
  slug: string,
  kind: OpenId,
  data: Health,
  total: number,
  read: (h: Partial<Health>) => R[],
) {
  const [want, setWant] = useState(FIRST)
  const [rest, setRest] = useState<R[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  useEffect(() => {
    if (want <= FIRST) return
    let gone = false
    const load = async () => {
      const got: R[] = []
      const end = Math.min(want, total)
      // It gives fewer than asked when they do not fit in an answer.
      for (let offset = FIRST; offset < end; offset = FIRST + got.length) {
        const query = { kind, offset, limit: Math.min(AT_ONCE, end - offset) }
        const some = read(await api.call<Health>('wikiHealth', { path: { slug }, query }))
        if (some.length === 0) break
        got.push(...some)
      }
      if (!gone) setRest(got)
    }
    setLoading(true)
    setError(null)
    load()
      .catch((e: ApiError) => {
        if (!gone) setError(e)
      })
      .finally(() => {
        if (!gone) setLoading(false)
      })
    return () => {
      gone = true
    }
  }, [data, want])
  const rows = [...read(data), ...rest].slice(0, total)
  return { rows, loading, error, more: () => setWant(Math.max(want, rows.length) + STEP) }
}

function Compare({
  slug,
  pair,
  onClose,
}: {
  slug: string
  pair: [string, string] | null
  onClose: () => void
}) {
  return (
    <Dialog open={pair !== null} title={T.health.compareTitle} onClose={onClose} class="wide-dialog">
      {pair ? (
        <div class="compare-pages">
          {pair.map((address) => (
            <ComparePage key={address} slug={slug} address={address} />
          ))}
        </div>
      ) : null}
    </Dialog>
  )
}

// One of two pages side by side: title, address, summary and the start of its text.
function ComparePage({ slug, address }: { slug: string; address: string }) {
  const r = pageResource(slug, address)
  const p = r.data.value?.page
  if (!p)
    return r.error.value ? (
      <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
    ) : (
      <Skeleton rows={2} />
    )
  const text = plainText(p.body)
  return (
    <section class="compare-page" aria-labelledby={`cmp-${address}`}>
      <h3 id={`cmp-${address}`}>{p.title}</h3>
      <p class="mono meta">{p.address}</p>
      {p.summary ? <p>{p.summary}</p> : null}
      <p class="muted small">{text.length > 900 ? `${text.slice(0, 900)}…` : text}</p>
      <a href={pageHref(slug, p.address)}>{T.health.openPage}</a>
    </section>
  )
}

// A title in one line; the whole of it and its address on hover. `pieces`: what only this one of the two says, marked.
function Title({ page, pieces }: { page: ProblemPage; pieces?: Piece[] | undefined }) {
  return (
    <a class="hp-title" href={page.href} title={`${page.whole}\n${page.address}`}>
      {pieces ? pieces.map((x, i) => (x.changed ? <mark key={i}>{x.text}</mark> : x.text)) : page.title}
    </a>
  )
}

function Pages({
  pages,
  tell,
  more,
}: {
  pages: ProblemPage[]
  tell: boolean
  // What the problem is, after what the page belongs to.
  more?: ComponentChildren
}) {
  const [a, b] = pages as [ProblemPage, ProblemPage?]
  if (!b)
    return (
      <span class="hp-page">
        <Title page={a} />
        {a.under || more ? (
          <span class="hp-under">
            {a.under}
            {a.under && more ? ' · ' : null}
            {more}
          </span>
        ) : null}
      </span>
    )
  const [x, y] = tell ? apart(a.title, b.title) : []
  const [ux, uy] = tell ? apart(a.under ?? '', b.under ?? '') : []
  const together = a.under === b.under
  return (
    <>
      {[
        { page: a, title: x, under: ux },
        { page: b, title: y, under: uy },
      ].map(({ page, title, under }, i) => (
        <span class="hp-page" key={page.address}>
          <Title page={page} pieces={title} />
          {page.under && (!together || i === 1) ? (
            <span class="hp-under" title={page.under}>
              {under && !together
                ? under.map((p, j) => (p.changed ? <mark key={j}>{p.text}</mark> : p.text))
                : page.under}
            </span>
          ) : null}
        </span>
      ))}
    </>
  )
}

// How long the page is, over the longest here: up to the limit, and what goes past it.
function Length({ chars, limit, most }: { chars: number; limit: number; most: number }) {
  const part = (n: number) => (100 * Math.max(0, n)) / most
  return (
    <span class="hp-length">
      <span>{T.health.longText(chars)}</span>
      <span class="hp-bar" aria-hidden="true">
        <span style={{ width: `${part(limit)}%` }} />
        <b style={{ left: `${part(limit)}%`, width: `${part(chars - limit)}%` }} />
        <i style={{ left: `${part(limit)}%` }} />
      </span>
    </span>
  )
}

function Row({
  slug,
  p,
  limit,
  most,
  can,
  judge,
  onFine,
  onCompare,
}: {
  slug: string
  p: Problem
  limit: number
  most: number
  can: boolean
  judge: boolean
  onFine: () => void
  onCompare: (from: HTMLElement) => void
}) {
  const h = T.health
  const name = p.pages.map((x) => x.title).join(' · ')
  return (
    <li class="hp">
      <div class="hp-main">
        <Pages
          pages={p.pages}
          tell={p.kind === 'similarTitles'}
          more={
            p.text ? (
              <>
                {p.text}
                {p.more ? (
                  <>
                    {' · '}
                    <a href={p.more.href}>{p.more.label}</a>
                  </>
                ) : null}
              </>
            ) : null
          }
        />
        {p.waits ? (
          <span>
            <span class="tag" title={h.waitsWhy}>
              {h.waits}
            </span>
          </span>
        ) : null}
        {p.undone ? (
          <p class="muted hp-undone">
            {h.undone(p.undone.by, T.date(p.undone.at))}
            {p.undone.comment ? `: ${p.undone.comment}` : '.'}
          </p>
        ) : null}
      </div>
      {can ? (
        <div class="hp-acts">
          {judge ? (
            <button
              type="button"
              class="button quiet"
              aria-label={h.fineFor(name)}
              disabled={!online.value}
              onClick={onFine}
            >
              {h.fine}
            </button>
          ) : null}
          <CopyButton kind="quiet" text={askAgent(slug, p)} label={h.ask} name={h.askFor(name)} />
        </div>
      ) : null}
      {p.chars !== null ? <Length chars={p.chars} limit={limit} most={most} /> : null}
      {p.pages.length === 2 ? (
        <button
          type="button"
          class="button hp-compare"
          aria-label={h.compareOf(name)}
          onClick={(e) => onCompare(e.currentTarget as HTMLElement)}
        >
          {h.compare}
        </button>
      ) : null}
    </li>
  )
}

// The icon of a kind, in the colour of who fixes it: the same as in the bar of the summary.
const Tile = ({ id }: { id: OpenId }) => (
  <span class={`hk-tile ${id === 'marked' ? 'fine' : laneOf(id)}`}>
    <Icon name={ICON[id]} size={20} />
  </span>
)

// A kind: its card, and, when it is the open one, what is in it.
function Kind({
  id,
  name,
  about,
  count,
  open,
  onOpen,
  head,
  children,
}: {
  id: OpenId
  name: string
  about: string
  count: number
  open: boolean
  onOpen: () => void
  head: RefObject<HTMLDivElement> | null
  children: ComponentChildren
}) {
  return (
    <section class={`hk${open ? ' open' : ''} hk-${id}`} aria-labelledby={`hk-${id}`}>
      <div class="hk-head" id={`health-${id}`} ref={head}>
        <Tile id={id} />
        <h2>
          <button
            type="button"
            aria-expanded={open ? 'true' : 'false'}
            aria-describedby={`hk-${id}-about`}
            onClick={onOpen}
          >
            <span id={`hk-${id}`}>{name}</span>
          </button>
        </h2>
        <span class="hk-n">{T.health.count(count)}</span>
        <p id={`hk-${id}-about`}>{about}</p>
        <Icon name="down" size={18} class="hk-arrow" />
      </div>
      {open ? <div class="hk-body">{children}</div> : null}
    </section>
  )
}

function Foot({
  shown,
  total,
  loading,
  error,
  onMore,
}: {
  shown: number
  total: number
  loading: boolean
  error: ApiError | null
  onMore: () => void
}) {
  const h = T.health
  if (total <= FIRST) return null
  return (
    <div class="hk-foot">
      <span class="muted">{h.showing(shown, total)}</span>
      {shown < total ? (
        <Button pending={loading} pendingLabel={h.loadingMore} onClick={onMore}>
          {h.showMore(Math.min(STEP, total - shown))}
        </Button>
      ) : null}
      <FormAlert error={error} focus={false} />
    </div>
  )
}

// «Show more» takes the keyboard to the first row it brought; a row that went, to the one that took its place.
function useRowFocus(list: RefObject<HTMLUListElement>, count: number, next: { current: number | null }) {
  useEffect(() => {
    if (next.current === null) return
    const rows = list.current?.querySelectorAll<HTMLElement>('li') ?? []
    const row = rows[Math.min(next.current, rows.length - 1)]
    // More were asked for and have not come yet.
    if (next.current >= FIRST && rows.length <= next.current && count > rows.length) return
    next.current = null
    row?.querySelector<HTMLElement>('a')?.focus()
  })
}

function Problems({
  slug,
  kind,
  data,
  can,
  judge,
  next,
  onFine,
  onCompare,
}: {
  slug: string
  kind: SectionId
  data: Health
  can: boolean
  judge: boolean
  next: { current: number | null }
  onFine: (one: Problem | null, index: number) => void
  onCompare: (pair: [string, string], from: HTMLElement) => void
}) {
  const h = T.health
  const total = data.counts[kind]
  const { rows, loading, error, more } = useRows(slug, kind, data, total, (x) =>
    problemsOf(slug, kind, x as Partial<Lists>),
  )
  const list = useRef<HTMLUListElement>(null)
  useRowFocus(list, total, next)
  const most = Math.max(data.longChars, ...rows.map((p) => p.chars ?? 0))
  return (
    <>
      <div class="hk-bar">
        <p>
          {h.advice[kind]} {kind === 'long' ? h.limit(data.longChars) : null}
        </p>
        {can ? (
          <div class="actions">
            <CopyButton text={askAgent(slug, { kind, count: total })} label={h.askThese} />
            {judge && total > 1 ? (
              <button type="button" class="button" disabled={!online.value} onClick={() => onFine(null, 0)}>
                {h.fineAll(total)}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <ul class="hp-list" ref={list}>
        {rows.map((p, i) => (
          <Row
            key={p.key}
            slug={slug}
            p={p}
            limit={data.longChars}
            most={most}
            can={can}
            judge={judge}
            onFine={() => onFine(p, i)}
            onCompare={(from) => onCompare([p.pages[0]?.address ?? '', p.pages[1]?.address ?? ''], from)}
          />
        ))}
      </ul>
      <Foot
        shown={rows.length}
        total={total}
        loading={loading}
        error={error}
        onMore={() => {
          next.current = rows.length
          more()
        }}
      />
    </>
  )
}

function Marked({
  slug,
  data,
  judge,
  next,
  onUnmark,
  onUnmarkAll,
}: {
  slug: string
  data: Health
  judge: boolean
  next: { current: number | null }
  onUnmark: (m: Mark, index: number) => void
  onUnmarkAll: (kind: SectionId, count: number) => void
}) {
  const h = T.health
  const total = data.marked?.count ?? 0
  // Marked all at once, they are unmarked all at once.
  const many = HEALTH_SECTIONS.filter((k) => (data.marked?.counts[k] ?? 0) > 1)
  const { rows, loading, error, more } = useRows<Mark>(
    slug,
    'marked',
    data,
    total,
    (x) => x.marked?.items ?? [],
  )
  const list = useRef<HTMLUListElement>(null)
  useRowFocus(list, total, next)
  return (
    <>
      {judge && many.length ? (
        <div class="hk-bar">
          <div class="actions">
            {many.map((k) => (
              <button
                key={k}
                type="button"
                class="button"
                disabled={!online.value}
                onClick={() => onUnmarkAll(k, data.marked?.counts[k] ?? 0)}
              >
                {h.unmarkAll(data.marked?.counts[k] ?? 0, h.sections[k] ?? k)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <ul class="hp-list" ref={list}>
        {rows.map((m, i) => {
          const pages = markPages(slug, m)
          const when = T.date(m.at)
          return (
            <li class="hp" key={`${m.kind}|${m.address}|${m.other ?? ''}`}>
              <div class="hp-main">
                <Pages pages={pages} tell={m.kind === 'similarTitles'} />
                <span class="hp-why">
                  {m.reason ? `${m.reason} ` : null}
                  <span class="muted">
                    {h.sections[m.kind]} ·{' '}
                    {m.keyName ? h.markedByKey(m.by, m.keyName, when) : h.markedBy(m.by, when)}
                  </span>
                </span>
              </div>
              {judge ? (
                <button
                  type="button"
                  class="button hp-compare"
                  aria-label={h.unmarkFor(pages.map((p) => p.title).join(' · '))}
                  disabled={!online.value}
                  onClick={() => onUnmark(m, i)}
                >
                  {h.unmark}
                </button>
              ) : null}
            </li>
          )
        })}
      </ul>
      <Foot
        shown={rows.length}
        total={total}
        loading={loading}
        error={error}
        onMore={() => {
          next.current = rows.length
          more()
        }}
      />
    </>
  )
}

// The last marks that went, folded: what was fine, who said so and why, and who took it off.
function EndedMarks({ slug, items }: { slug: string; items: Ended[] }) {
  const h = T.health
  const who = (by: string | null, key: string | null) =>
    by === null ? h.nobody : key ? h.byKey(by, key) : by
  return (
    <details class="hs-ended">
      <summary>{h.endedTitle(items.length)}</summary>
      <ul>
        {items.map((m) => (
          <li key={`${m.kind}|${m.address}|${m.other ?? ''}|${m.endedAt}`}>
            <p>
              {markPages(slug, m).map((p, i) => (
                <span key={p.address}>
                  {i > 0 ? ' · ' : null}
                  <a href={p.href}>{p.title}</a>
                </span>
              ))}{' '}
              <span class="muted">({h.sections[m.kind]})</span>
            </p>
            {m.reason ? <p>{m.reason}</p> : null}
            <p class="muted">
              {h.endedMarked(who(m.by, m.keyName), T.dateTime(m.at))}{' '}
              {h.endedWhy[m.why]?.(who(m.endedBy, m.endedKey), T.dateTime(m.endedAt))}
            </p>
          </li>
        ))}
      </ul>
    </details>
  )
}

type Asked = { kind: SectionId; one: Problem | null; index: number; count: number }

// Why it is fine: written for the person, who changes it if it is not so. For a whole kind, how many they are.
function FineDialog({
  asked,
  onClose,
  onDo,
}: {
  asked: Asked | null
  onClose: () => void
  onDo: (asked: Asked, reason: string) => Promise<void>
}) {
  const h = T.health
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    if (!asked) return
    setReason(h.whyOf[asked.kind] ?? '')
    setMissing(false)
    setError(null)
    const field = form.current?.querySelector('textarea')
    field?.focus()
  }, [asked])
  const send = async () => {
    if (!asked || pending) return
    if (!reason.trim()) {
      setMissing(true)
      form.current?.querySelector('textarea')?.focus()
      return
    }
    setPending(true)
    setError(null)
    try {
      await onDo(asked, reason.trim())
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setPending(false)
    }
  }
  const blocked = blockedNow(false)
  return (
    <Dialog
      open={asked !== null}
      title={asked && !asked.one ? h.fineAllTitle(asked.count, h.sections[asked.kind] ?? '') : h.fineTitle}
      closeLabel={h.cancel}
      onClose={onClose}
    >
      {asked ? (
        <form
          class="fine-form"
          ref={form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault()
            void send()
          }}
        >
          {asked.one ? (
            <ul class="fine-pages">
              {asked.one.pages.map((p) => (
                <li key={p.address}>
                  <strong>{p.title}</strong>
                  {p.under ? <span class="muted">{p.under}</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          <p>
            {asked.one ? h.fineLead : h.fineAllLead(asked.count)} {h.fineFalls[asked.kind] ?? null}
          </p>
          <TextArea
            label={h.why}
            hint={h.whyHint}
            value={reason}
            maxLength={500}
            rows={2}
            problem={missing ? h.whyMissing : null}
            onValue={(v) => {
              setReason(v)
              setMissing(false)
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
              e.preventDefault()
              void send()
            }}
          />
          <FormAlert error={error} focus={false} />
          <div class="actions">
            <Button kind="primary" type="submit" pending={pending} pendingLabel={h.marking} blocked={blocked}>
              {asked.one ? h.fineDo : h.fineDoAll(asked.count)}
            </Button>
          </div>
        </form>
      ) : null}
    </Dialog>
  )
}

// How many things there are and who fixes them, when it was last cleaned, by whom and what changed; and the one main
// action. With nothing to fix, everything that was checked.
function Summary({ slug, data, total, can }: { slug: string; data: Health; total: number; can: boolean }) {
  const h = T.health
  const last = data.maintenance.last
  const looked = data.maintenance.looked
  const [n, words] = /^(\S+) (.*)$/.exec(h.found(total))?.slice(1) ?? ['', '']
  const lanes = can ? lanesOf(data) : []
  return (
    <section class="hs" aria-label={h.summary} {...(total === 0 ? { 'data-state': 'empty' } : {})}>
      <div class="hs-top">
        {total === 0 ? (
          <div class="hs-ok">
            <span class="hk-tile fine">
              <Icon name="check" size={32} />
            </span>
            <div>
              <h2>{h.emptyTitle}</h2>
              <p>{h.emptyLead}</p>
            </div>
          </div>
        ) : (
          <p class="hs-found">
            <strong>{n}</strong> {words}
          </p>
        )}
        {total === 0 ? null : can ? (
          <div class="hs-do">
            <CopyButton kind="primary" text={askAgent(slug, 'all')} label={h.askAll} />
            <span class="muted small">{h.askHow}</span>
          </div>
        ) : (
          <p class="muted hs-tell">{h.tellCuratorWho(curatorNames(slug))}</p>
        )}
      </div>
      {lanes.length ? (
        <div class="hs-who">
          <div class="hs-bar" aria-hidden="true">
            {lanes.flatMap((l) =>
              l.kinds.map((k) => (
                <span
                  key={`${l.lane}${k.kind}`}
                  class={l.lane}
                  style={{ flexGrow: k.count }}
                  title={`${h.sections[k.kind]}: ${h.count(k.count)}`}
                />
              )),
            )}
          </div>
          <ul class="hs-lanes">
            {lanes.map((l) => (
              <li key={l.lane} class={l.lane}>
                <strong>{h.count(l.count)}</strong> {h.lanes[l.lane]}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {total === 0 ? (
        <ul class="hs-checked" aria-label={h.checked}>
          {HEALTH_SECTIONS.map((id) => (
            <li key={id}>
              <Icon name={ICON[id]} size={20} />
              <span>{h.sections[id]}</span>
              <Icon name="check" size={18} class="hs-tick" />
            </li>
          ))}
        </ul>
      ) : null}
      {looked && total > 0 ? (
        <div class="hs-last">
          <Icon name="people" size={18} />
          <p>
            {h.looked(looked.left)} {h.lookedBy(looked.keyName ?? looked.by, T.dateTime(looked.at))}{' '}
            <span class="hs-note">{looked.note}</span>
          </p>
        </div>
      ) : null}
      <div class="hs-last">
        <Icon name="log" size={18} />
        <p>
          {last
            ? last.keyName
              ? h.lastCleanupKey(T.dateTime(last.at), last.by, last.keyName)
              : h.lastCleanup(T.dateTime(last.at), last.by)
            : h.never}
          {data.maintenance.pending ? ` ${h.cleanupWaits}` : null}
          {last ? (
            <>
              {' '}
              {writtenTitle(last.summary) || localizeMessage(last.summary)} ({h.changed(last.pageCount)}).{' '}
              <a href={logHref(slug)}>{h.seeLog}</a>
            </>
          ) : null}
        </p>
      </div>
    </section>
  )
}

// `index`: where in its list the row was, for the keyboard once the notice goes.
type Notice = { text: string; index: number; undo?: () => Promise<void> }

export function HealthScreen({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  const r = healthResource(slug)
  useFresh(r)
  const [chosen, setChosen] = useState<OpenId | 'none' | null>(() => openOf(location.hash))
  const [pair, setPair] = useState<[string, string] | null>(null)
  const [asked, setAsked] = useState<Asked | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const back = useRef<HTMLElement | null>(null)
  const next = useRef<number | null>(null)
  const head = useRef<HTMLDivElement>(null)
  // A link followed here, or back and forward, open their kind; the first time it is brought into view once it is there.
  const arrived = useRef(openOf(location.hash) === null)
  useEffect(() => {
    const follow = () => {
      const to = openOf(location.hash)
      if (to) setChosen(to)
    }
    addEventListener('hashchange', follow)
    return () => removeEventListener('hashchange', follow)
  }, [])
  const data = r.data.value
  const isThere = (id: OpenId) => (id === 'marked' ? data?.marked?.count : data?.counts[id])
  const first = HEALTH_SECTIONS.find(isThere) ?? null
  const open: OpenId | null = chosen === 'none' ? null : chosen && isThere(chosen) ? chosen : first
  useEffect(() => {
    if (arrived.current || !data) return
    arrived.current = true
    if (openOf(location.hash) === open) head.current?.scrollIntoView({ block: 'start' })
  }, [data])
  // The button pressed goes with its notice. With no row to go on with, the keyboard goes on with the kind that is open.
  const noticed = useRef(false)
  useEffect(() => {
    if (noticed.current && !notice && document.activeElement === document.body)
      head.current?.querySelector('button')?.focus({ preventScroll: true })
    noticed.current = notice !== null
  }, [notice])
  if (!brain) return gate
  const h = T.health
  const active = brain.status !== 'archived'
  // Asking an agent means a change to the wiki: contributors and curators of an active brain.
  const can = active && (brain.role === 'curator' || brain.role === 'contributor')
  // A curator says here that a problem is none; an agent does it with a key a curator let write to the wiki.
  const judge = active && brain.role === 'curator'
  const total = data ? totalProblems(data) : 0
  const state = viewState({
    loading: r.loading.value,
    data,
    error: r.error.value,
    online: online.value,
    isEmpty: () => false,
  })
  const choose = (id: OpenId) => {
    // Beside the kinds there is always one open; one under another, the open one closes.
    const to = id === open && !matchMedia(BESIDE).matches ? 'none' : id
    setChosen(to)
    const { pathname, search } = location
    history.replaceState(history.state, '', `${pathname}${search}${to === 'none' ? '' : `#health-${to}`}`)
  }
  const send = (body: Record<string, unknown>) =>
    // What they looked at goes with it: nothing written since is marked unseen.
    api.call<{ changed: number }>('healthOk', {
      path: { slug },
      body: { ...body, ...(data ? { checkedAt: data.checkedAt } : {}) },
    })
  const undoable = (kind: SectionId, item: Problem['item'], reason: string | null) => async () => {
    await send({ kind, items: [item], ok: reason !== null, ...(reason === null ? {} : { reason }) })
  }
  const fine = async (a: Asked, reason: string) => {
    // All at once is undone all at once, when none of the kind was marked before.
    const before = data?.marked?.counts[a.kind] ?? 0
    const what = a.one ? { items: [a.one.item] } : { all: true, count: a.count }
    try {
      const { changed } = await send({ kind: a.kind, ok: true, reason, ...what })
      setAsked(null)
      await r.reload()
      // Not before: until the list is the new one, that place is the row that goes.
      next.current = a.index
      setNotice({
        text: h.marked(changed),
        index: a.index,
        ...(a.one
          ? { undo: undoable(a.kind, a.one.item, null) }
          : before === 0
            ? {
                undo: async () => {
                  await send({ kind: a.kind, ok: false, all: true, count: changed })
                },
              }
            : {}),
      })
    } catch (e) {
      // The list moved on: what is there now shows behind the refusal.
      if ((e as ApiError).code === 'health_changed') void r.reload()
      throw e
    }
  }
  const act = async (f: () => Promise<Notice | null>, index: number | null = null) => {
    setError(null)
    try {
      const said = await f()
      await r.reload()
      next.current = index
      setNotice(said)
    } catch (e) {
      setNotice(null)
      setError(e as ApiError)
    }
  }
  const undo = (n: Notice) => async () => {
    await n.undo?.()
    return null
  }
  const unmark = (m: Mark, index: number) =>
    act(async () => {
      const item = { address: m.address, ...(m.other === null ? {} : { other: m.other }) }
      await send({ kind: m.kind, items: [item], ok: false })
      return { text: h.unmarked, index, ...(m.reason ? { undo: undoable(m.kind, item, m.reason) } : {}) }
    }, index)
  const unmarkAll = (kind: SectionId, count: number) =>
    act(async () => {
      const { changed } = await send({ kind, ok: false, all: true, count })
      return { text: h.unmarkedAll(changed), index: 0 }
    }, 0)
  const none = data ? HEALTH_SECTIONS.filter((id) => data.counts[id] === 0) : []
  const there = data ? HEALTH_SECTIONS.filter((id) => data.counts[id] > 0) : []
  return (
    <div class="health">
      <div class="title-row start">
        <h1 class="title">{h.title}</h1>
      </div>
      <p class="lead">{h.lead}</p>
      <HealthNav brain={brain} at="wiki" />
      <FormAlert error={error} focus={false} />
      {state === 'loading' ? (
        <Skeleton rows={4} />
      ) : state === 'error' || state === 'offline' || state === 'forbidden' ? (
        r.error.value ? (
          <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
        ) : null
      ) : data ? (
        <>
          <Summary slug={slug} data={data} total={total} can={can} />
          {judge ? <SleepForYou slug={slug} /> : null}
          <div class="hk-list" style={{ '--kinds': there.length + (none.length && total ? 1 : 0) + 1 }}>
            {there.map((id) => (
              <Kind
                key={id}
                id={id}
                name={h.sections[id] ?? id}
                about={h.explain[id] ?? ''}
                count={data.counts[id]}
                open={open === id}
                onOpen={() => choose(id)}
                head={open === id ? head : null}
              >
                <Problems
                  slug={slug}
                  kind={id}
                  data={data}
                  can={can}
                  judge={judge}
                  next={next}
                  onFine={(one, index) => setAsked({ kind: id, one, index, count: data.counts[id] })}
                  onCompare={(p, from) => {
                    back.current = from
                    setPair(p)
                  }}
                />
              </Kind>
            ))}
            {none.length && total ? (
              <p class="hk-none">
                <Icon name="check" size={18} />
                <span>{h.noProblems(none.map((id) => (h.sections[id] ?? id).toLowerCase()).join(', '))}</span>
              </p>
            ) : null}
            {data.marked?.count ? (
              <Kind
                id="marked"
                name={h.markedTitle}
                about={h.markedLead}
                count={data.marked.count}
                open={open === 'marked'}
                onOpen={() => choose('marked')}
                head={open === 'marked' ? head : null}
              >
                <Marked
                  slug={slug}
                  data={data}
                  judge={judge}
                  next={next}
                  onUnmark={(m, i) => void unmark(m, i)}
                  onUnmarkAll={(kind, count) => void unmarkAll(kind, count)}
                />
              </Kind>
            ) : null}
          </div>
          {data.ended?.length ? <EndedMarks slug={slug} items={data.ended} /> : null}
        </>
      ) : null}
      <div class={`health-said${notice ? ' on' : ''}`}>
        <span role="status">{notice?.text}</span>
        {notice?.undo ? (
          <button type="button" class="button quiet" onClick={() => void act(undo(notice), notice.index)}>
            {h.undo}
          </button>
        ) : null}
        {notice ? (
          <button
            type="button"
            class="button quiet"
            onClick={(e) => {
              // With the pointer the page stays where it is.
              if (e.detail === 0) next.current = notice.index
              setNotice(null)
            }}
          >
            {T.help.close}
          </button>
        ) : null}
      </div>
      <FineDialog asked={asked} onClose={() => setAsked(null)} onDo={fine} />
      <Compare
        slug={slug}
        pair={pair}
        onClose={() => {
          setPair(null)
          const b = back.current
          back.current = null
          if (b?.isConnected) b.focus()
        }}
      />
    </div>
  )
}
