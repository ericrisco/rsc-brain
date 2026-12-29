// The log of a wiki (spec B6 «Wiki › Log», B2 «Registro»; T020). Who: any member. Job: see what changed in
// the wiki, when and by whom. Done when: the person found the change and opened its page. Newest first, by
// pages of 50 («Show more»); filtered on the server by kind of change and by page, the filters in the
// address. A line whose change can be undone leads to it (spec rsc-brain-trust-valid-keys, C5): undoing, whole or by
// parts, is done there.

import { useEffect, useRef, useState } from 'preact/hooks'
import type { ApiError } from '../../api/client.ts'
import { api } from '../../api/index.ts'
import { writtenTitle } from '../../lib/activity.ts'
import { useOnChange } from '../../lib/follow.ts'
import { rememberRows, rowsBefore } from '../../lib/place.ts'
import { bySleep, type LogItem, type SleepTold } from '../../lib/sleep.ts'
import { online } from '../../session.ts'
import { localizeMessage, T } from '../../text.ts'
import { Button } from '../../ui/Button.tsx'
import { Guard } from '../../ui/Guard.tsx'
import { Empty, ErrorState, Skeleton } from '../../ui/states.tsx'
import { changeHref } from '../review/data.ts'
import { SleepCard } from '../sleep/Card.tsx'
import { pageHref, useBrain, useFilters, WikiHead } from './common.tsx'
import type { Listing, LogLine } from './data.ts'

const KINDS = ['proposal', 'write', 'direct', 'revert', 'purge'] as const

// A change to more pages than this says how many: a list of addresses tells nobody what changed.
const PAGES_NAMED = 2

const titleOf = (l: LogLine) => (l.kind === 'write' && writtenTitle(l.summary)) || localizeMessage(l.summary)

// The lines by the day they were written, in the person's own time zone, in the order they came. Those of a Sleep are together,
// on the day of the last of them.
type Item = LogItem<LogLine>
function byDay(items: Item[]): [string, Item[]][] {
  const days = new Map<string, Item[]>()
  for (const x of items) {
    const day = T.date('line' in x ? x.line.at : x.at)
    days.set(day, [...(days.get(day) ?? []), x])
  }
  return [...days]
}
type LogAnswer = Listing<LogLine> & { sleeps?: Record<string, SleepTold> }

// One change: when, what, why, who and which pages, and the way to undo it.
function Line({ slug, l }: { slug: string; l: LogLine }) {
  const w = T.wiki
  return (
    <li>
      <time class="log-time" dateTime={l.at}>
        {T.time(l.at)}
      </time>
      <div>
        <p class="list-title">
          {titleOf(l)}
          {l.maintenance ? <span class="tag">{w.cleanup}</span> : null}
        </p>
        {l.reason ? <p class="why">{w.why(l.reason)}</p> : null}
        <p class="meta">
          {l.kind === 'write' && l.keyName ? w.byKey(l.actorName, l.keyName) : w.by(l.actorName)}
          {l.pages.length ? ' · ' : null}
          {l.pages.length > PAGES_NAMED
            ? w.pages(l.pages.length)
            : l.pages.map((p, i) => (
                <span key={p}>
                  {i ? ', ' : null}
                  <a class="mono" href={pageHref(slug, p)}>
                    {p}
                  </a>
                </span>
              ))}
          {l.undoable && l.change ? (
            <>
              {' · '}
              <a href={changeHref(slug, l.change)} aria-label={w.undoOf(titleOf(l))}>
                {w.undo}
              </a>
            </>
          ) : null}
        </p>
      </div>
    </li>
  )
}

export function WikiLog({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  const f = useFilters(['kind', 'page'] as const)
  const [pageText, setPageText] = useState(f.values.page)
  const [lines, setLines] = useState<LogLine[] | null>(null)
  const [sleeps, setSleeps] = useState<Record<string, SleepTold>>({})
  const [total, setTotal] = useState(0)
  const [next, setNext] = useState<string | null>(null)
  const [error, setError] = useState<ApiError | null>(null)
  const [more, setMore] = useState(false)
  const [tries, setTries] = useState(0)
  // What undoing a Sleep did: the button that was pressed may be gone, so the keyboard goes here.
  const [said, setSaid] = useState<{ text: string } | null>(null)
  const status = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (said) status.current?.focus()
  }, [said])
  // Which question the lines answer: a «Show more» that comes back after the filters changed is dropped.
  const asked = useRef(0)
  const ask = (cursor?: string, limit = 50) =>
    api.call<LogAnswer>('wikiLog', {
      path: { slug },
      query: { kind: f.values.kind || undefined, page: f.values.page || undefined, cursor, limit },
    })
  useEffect(() => {
    if (!brain) return
    let live = true
    asked.current += 1
    setError(null)
    // New filters: what is shown no longer answers them; the skeleton shows until the new lines come.
    setLines(null)
    // Back from a change, as many lines as there were.
    ask(undefined, Math.min(200, Math.max(50, rowsBefore()))).then(
      (r) => {
        if (!live) return
        setLines(r.items)
        setSleeps(r.sleeps ?? {})
        setTotal(r.total)
        setNext(r.next)
      },
      (e: ApiError) => live && setError(e),
    )
    return () => {
      live = false
    }
  }, [brain?.slug, f.values.kind, f.values.page, tries])
  useEffect(() => {
    if (lines) rememberRows(lines.length)
  }, [lines])
  useOnChange(f.values.page, () => setPageText(f.values.page))
  if (!brain) return gate
  const w = T.wiki
  const loadMore = async () => {
    if (!next) return
    const mine = asked.current
    setMore(true)
    try {
      const r = await ask(next)
      if (mine !== asked.current) return
      setLines((now) => [...(now ?? []), ...r.items])
      setSleeps((now) => ({ ...now, ...r.sleeps }))
      setNext(r.next)
      setTotal(r.total)
    } catch (e) {
      if (mine === asked.current) setError(e as ApiError)
    } finally {
      setMore(false)
    }
  }
  // The same lines once more, in their place, after something of them was undone.
  const again = async () => {
    asked.current += 1
    const mine = asked.current
    try {
      const r = await ask(undefined, Math.min(200, Math.max(50, lines?.length ?? 0)))
      if (mine !== asked.current) return
      setLines(r.items)
      setSleeps(r.sleeps ?? {})
      setTotal(r.total)
      setNext(r.next)
    } catch {
      // What is on screen stays; it is asked again on coming back.
    }
  }
  return (
    <>
      <WikiHead title={w.logTitle} lead={w.logLead}>
        {lines ? <span class="tag">{w.lines(total)}</span> : null}
      </WikiHead>
      <search aria-label={w.filters}>
        <form
          class="filters"
          onSubmit={(e) => {
            e.preventDefault()
            f.set({ page: pageText.trim() })
          }}
        >
          <div class="field">
            <label for="log-kind">{w.kind}</label>
            <select
              id="log-kind"
              value={f.values.kind}
              onChange={(e) => f.set({ kind: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{w.anyKind}</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {w.logKinds[k]}
                </option>
              ))}
            </select>
          </div>
          <div class="field grow">
            <label for="log-page">{w.page}</label>
            <input
              id="log-page"
              type="search"
              class="mono"
              value={pageText}
              aria-describedby="log-page-hint"
              onInput={(e) => setPageText((e.currentTarget as HTMLInputElement).value)}
            />
            <span id="log-page-hint" class="hint">
              {w.pageHint}
            </span>
          </div>
          <p class="actions">
            <Button type="submit">{w.apply}</Button>
          </p>
        </form>
      </search>
      <p class="said ok" role="status" tabIndex={-1} ref={status}>
        {said?.text}
      </p>
      {error && !lines ? (
        <ErrorState error={error} onRetry={() => setTries(tries + 1)} />
      ) : !lines ? (
        <Skeleton rows={4} />
      ) : lines.length === 0 && Object.keys(sleeps).length === 0 ? (
        f.active ? (
          <Empty title={w.noLogTitle} filtered onClear={f.clear} />
        ) : (
          <Empty title={w.noLogTitle}>
            <p>{w.noLogLead}</p>
          </Empty>
        )
      ) : (
        <>
          {byDay(bySleep(lines, sleeps)).map(([day, some]) => (
            <section key={day} class="card pad log-day">
              <h2 class="sec-title">{day}</h2>
              <ul class="log" aria-label={`${w.changesList}, ${day}`}>
                {some.map((x) => (
                  <Guard
                    key={'line' in x ? x.line.id : x.sleep.id}
                    instead={
                      <li>
                        <p class="muted">{w.cardNotShown}</p>
                      </li>
                    }
                  >
                    {'line' in x ? (
                      <Line slug={slug} l={x.line} />
                    ) : (
                      <SleepCard
                        slug={slug}
                        sleep={x.sleep}
                        time={x.at}
                        here={x.lines.filter((l) => l.own).length}
                        lines={x.lines.length}
                        onSaid={(text) => {
                          setSaid({ text })
                          void again()
                        }}
                      >
                        {x.lines.map((l) => (
                          <Line key={l.id} slug={slug} l={l} />
                        ))}
                      </SleepCard>
                    )}
                  </Guard>
                ))}
              </ul>
            </section>
          ))}
          {error ? <ErrorState error={error} onRetry={() => void loadMore()} focus={false} /> : null}
          {next ? (
            <p class="actions">
              <Button
                pending={more}
                pendingLabel={w.loadingMore}
                blocked={online.value ? null : w.moreOffline}
                onClick={() => void loadMore()}
              >
                {w.more}
              </Button>
            </p>
          ) : null}
        </>
      )}
    </>
  )
}
