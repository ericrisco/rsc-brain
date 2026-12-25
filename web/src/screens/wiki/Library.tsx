// The pages of a wiki, as a library (spec rsc-brain-wiki-library). Who: any member. Job: find a page and know it is the
// one, or see in seconds what the wiki knows, what weighs most in it and what moves. Done when: the page is open, or
// looked at beside the list. One screen for a wiki of one page and for one of thousands: the front page, and, with
// anything looked for or chosen, the list (Explorer.tsx). The box that finds is the same one in both, so typing goes on.
// Everything asked is in the address: it survives a reload, «Back» and being sent to someone.
import type { ComponentChildren, RefObject } from 'preact'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useLocation } from 'preact-iso'
import { useFresh } from '../../api/fresh.ts'
import { ASKED, type Asked, exploring, readAsked } from '../../lib/library.ts'
import { useFollowed, useLibraryLive } from '../../live/library.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { Empty, ErrorState } from '../../ui/states.tsx'
import type { BrainOne } from '../Brain.tsx'
import { mapHref, useBrain } from './common.tsx'
import { topAreasResource } from './data.ts'
import { Explorer } from './Explorer.tsx'
import { Front, FrontHead } from './Front.tsx'
import { newPageHref, newPageWay } from './NewPage.tsx'

const PAUSE = 150

// The address, read and written. `push`: a step «Back» undoes (a filter, an area); without it, the words as they are
// typed and the page looked at as the arrows move. `over`: the step opens a page over the list that is the step under it.
export type Go = (next: Partial<Asked>, o?: { push?: boolean; over?: boolean }) => void
// Whether this step of the history opened the page looked at over its list: it is kept in the step itself, so it is right
// however one came to it.
export const isOver = (): boolean => Boolean((history.state as { over?: unknown } | null)?.over)
function useAsked(slug: string): { v: Asked; go: Go } {
  const { query, route } = useLocation()
  const v = readAsked(query)
  const go: Go = (next, o = {}) => {
    // From the address as it is now, and not as it was when this was drawn: two moves at once are both there.
    const now = { ...readAsked(Object.fromEntries(new URLSearchParams(location.search))), ...next }
    const q = new URLSearchParams()
    for (const k of ASKED) if (now[k]) q.set(k, now[k])
    const qs = q.toString()
    const over = Boolean(now.peek) && (o.over || (!o.push && isOver()))
    route(qs ? `${mapHref(slug)}?${qs}` : mapHref(slug), !o.push)
    if (over) history.replaceState({ over: true }, '')
  }
  return { v, go }
}

export type Finder = {
  input: RefObject<HTMLInputElement>
  // Asks for what is typed now, without waiting for the pause; whether there was anything to ask.
  flush: () => boolean
  // The words typed and not asked for yet, for who goes on before the pause: they are asked for with what that one does.
  take: () => string | null
  // The row an arrow leads to, asked for before it came: gone to when it does.
  wants: number | null
}

function Find({
  v,
  go,
  finder,
  onKeyDown,
}: {
  v: Asked
  go: Go
  finder: { current: Finder }
  onKeyDown: (e: KeyboardEvent) => void
}) {
  const l = T.library
  // The words wait for a pause, so each letter is not a question to the server.
  const [words, setWords] = useState(v.q)
  // The same, for who needs them before the box is drawn again.
  const typed = useRef(v.q)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const now = useRef({ v, go })
  now.current = { v, go }
  // The words this box asked for last: any others in the address came from elsewhere (Back, a link).
  const sent = useRef(v.q)
  const ask = (q: string) => {
    clearTimeout(timer.current)
    if (q.trim() === now.current.v.q) return false
    sent.current = q.trim()
    // The first letters leave the front page, and «Back» leads to it.
    now.current.go({ q: q.trim(), peek: '' }, { push: !exploring(now.current.v) })
    return true
  }
  const type = (q: string) => {
    setWords(q)
    typed.current = q
    clearTimeout(timer.current)
    timer.current = setTimeout(() => ask(q), PAUSE)
  }
  useLayoutEffect(() => {
    if (v.q === sent.current) return
    clearTimeout(timer.current)
    sent.current = v.q
    typed.current = v.q
    setWords(v.q)
  }, [v.q])
  useEffect(() => () => clearTimeout(timer.current), [])
  finder.current.flush = () => ask(typed.current)
  finder.current.take = () => {
    clearTimeout(timer.current)
    const q = typed.current.trim()
    if (q === now.current.v.q) return null
    sent.current = q
    return q
  }
  return (
    <search>
      <form
        class="lib-find"
        onSubmit={(e) => {
          e.preventDefault()
          ask(typed.current)
        }}
      >
        <Icon name="search" size={22} />
        <label class="sr-only" for="lib-q">
          {l.find}
        </label>
        <input
          ref={finder.current.input}
          id="lib-q"
          type="search"
          data-find=""
          value={words}
          autocomplete="off"
          spellcheck={false}
          maxLength={200}
          placeholder={l.findHint}
          aria-keyshortcuts="/"
          onInput={(e) => type((e.currentTarget as HTMLInputElement).value)}
          onKeyDown={onKeyDown}
        />
        <span class="keyboard-only" aria-hidden="true">
          <kbd>/</kbd>
        </span>
      </form>
    </search>
  )
}

function NewPage({ slug, brain }: { slug: string; brain: BrainOne }) {
  return newPageWay(brain) ? (
    <a class="button secondary new-page-link" href={newPageHref(slug)} title={T.wiki.newPage}>
      <Icon name="plus" size={16} />
      <span>{T.wiki.newPage}</span>
    </a>
  ) : null
}

function EmptyWiki({ slug, brain }: { slug: string; brain: BrainOne }) {
  const w = T.wiki
  return (
    <Empty title={w.emptyTitle}>
      <p>{w.emptyLead}</p>
      {newPageWay(brain) ? (
        <a class="button primary" href={newPageHref(slug)}>
          {w.newPage}
        </a>
      ) : (
        <p class="meta">{w.emptyReader}</p>
      )}
    </Empty>
  )
}

export function WikiLibrary({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  const { v, go } = useAsked(slug)
  const asked = exploring(v)
  const input = useRef<HTMLInputElement>(null)
  const finder = useRef<Finder>({ input, flush: () => false, take: () => null, wants: null })
  // What the arrows do from the box belongs to the list, when there is one.
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  if (!brain) return gate
  return (
    <Screen
      slug={slug}
      brain={brain}
      v={v}
      go={go}
      asked={asked}
      find={<Find v={v} go={go} finder={finder} onKeyDown={(e) => keys.current(e)} />}
      finder={finder}
      keys={keys}
    />
  )
}

function Screen({
  slug,
  brain,
  v,
  go,
  asked,
  find,
  finder,
  keys,
}: {
  slug: string
  brain: BrainOne
  v: Asked
  go: Go
  asked: boolean
  find: ComponentChildren
  finder: { current: Finder }
  keys: { current: (e: KeyboardEvent) => void }
}) {
  const r = topAreasResource(slug)
  useFresh(r)
  useFollowed('counts', r)
  useLibraryLive(slug, r.data.value?.count)
  const map = r.data.value
  const l = T.library
  // Back on the front page by a way that went with the list: the keyboard starts at its top, as on any screen.
  const heading = useRef<HTMLHeadingElement>(null)
  const was = useRef(asked)
  useLayoutEffect(() => {
    const left = was.current && !asked
    was.current = asked
    if (left && (!document.activeElement || document.activeElement === document.body))
      heading.current?.focus({ preventScroll: true })
  }, [asked])
  // From the front page, words and an arrow: the first page they find.
  if (!asked)
    keys.current = (e) => {
      if (e.key !== 'ArrowDown' || !finder.current.flush()) return
      e.preventDefault()
      finder.current.wants = 0
    }
  const title = (
    <h1 ref={heading} class="sr-only title" tabIndex={-1}>
      {T.shell.pages}
    </h1>
  )
  if (map?.count === 0 && !asked)
    return (
      <div class="lib">
        {title}
        <EmptyWiki slug={slug} brain={brain} />
      </div>
    )
  if (!map && r.error.value && !asked)
    return (
      <div class="lib">
        {title}
        <ErrorState error={r.error.value} onRetry={() => void r.reload()} />
      </div>
    )
  return (
    <div class="lib" data-view={asked ? 'list' : 'front'}>
      {title}
      {/* The bar is the same element in both: whoever is typing goes on typing. */}
      {asked ? null : <FrontHead key="head" slug={slug} map={map} />}
      <div key="bar" class="lib-bar">
        {asked ? (
          <a class="button quiet lib-back" href={mapHref(slug)} aria-label={l.front} title={l.front}>
            <Icon name="right" size={18} />
          </a>
        ) : null}
        {find}
        <NewPage slug={slug} brain={brain} />
      </div>
      {asked ? (
        <Explorer key="list" slug={slug} v={v} go={go} finder={finder} keys={keys} />
      ) : (
        <Front key="front" slug={slug} map={map} />
      )}
    </div>
  )
}
