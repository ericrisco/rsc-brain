// The pages of a wiki that answer what is asked, with the areas they are in at the left and the page looked at beside them
// (spec rsc-brain-wiki-library, D3): the list stays alive while a page is looked at. The arrows move the page looked at,
// Enter opens it, Escape closes it. In a narrow place one of the three shows at a time.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { api } from '../../api/index.ts'
import { usePages } from '../../api/pages.ts'
import { ago } from '../../lib/brains.ts'
import { clip } from '../../lib/clip.ts'
import { inSight } from '../../lib/invisible.ts'
import {
  type Asked,
  exploring,
  nameOfPart,
  pagesAsked,
  pieces,
  readAsked,
  SORTS,
  sortOf,
} from '../../lib/library.ts'
import { cameBack } from '../../lib/place.ts'
import { PAGE_STATUSES, PAGE_TYPES } from '../../lib/wiki.ts'
import { useFollowed } from '../../live/library.ts'
import { formatNumber } from '../../locale.ts'
import { searchFor, searchOpen } from '../../shell/keys.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { ErrorState, Skeleton } from '../../ui/states.tsx'
import { More } from '../journal/Lists.tsx'
import { pageHref, StatusTag } from './common.tsx'
import {
  askCounts,
  askRows,
  dropList,
  type Listing,
  listedResource,
  type PageFacets,
  type PageRow,
  spreadOf,
} from './data.ts'
import { areaName, typeName, typesName } from './Front.tsx'
import { type Finder, type Go, isOver } from './Library.tsx'
import { Peek } from './Peek.tsx'

const PER = 50
// Where the keyboard starts in the list: its one stop, or what there is to do when it has no rows.
const START = '.lib-row[tabindex="0"], .lib-list .state button'
// How far under the top of the sheet the sides stay: the height of the bar that finds.
const STUCK = 76
type Answer = Listing<PageRow>

// The words found in a title are marked in it.
function Marked({ text, words }: { text: string; words: string }) {
  return <>{pieces(text, words).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : p.text))}</>
}

function Row({
  slug,
  p,
  words,
  area,
  looked,
  start,
  tab,
  onLook,
}: {
  slug: string
  p: PageRow
  words: string
  // The area it is in, when the list is of more than one.
  area: string | null
  looked: boolean
  // Where the keyboard goes when the screen is come back to (lib/screen.ts).
  start: boolean
  tab: boolean
  onLook: () => void
}) {
  const l = T.library
  const title = inSight(p.title)
  return (
    <li>
      <a
        class="lib-row"
        href={pageHref(slug, p.address)}
        data-address={p.address}
        aria-current={looked ? 'true' : undefined}
        data-start={start ? '' : undefined}
        tabIndex={tab ? 0 : -1}
        onClick={(e) => {
          // A click looks at it; on the one looked at, it opens. Enter, and what a screen reader presses, open it always.
          if (looked || e.detail === 0 || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
          e.preventDefault()
          e.stopPropagation()
          onLook()
        }}
      >
        <i class={`dot t-${p.type}`} aria-hidden="true" />
        <span class="lib-title">
          <span {...clip(title)}>
            <Marked text={title} words={words} />
          </span>
          {p.status === 'current' ? null : <StatusTag status={p.status} />}
        </span>
        {p.summary ? <span class="lib-summary">{inSight(p.summary)}</span> : null}
        <span class="lib-facts">
          {area ? <span class="where">{area}</span> : null}
          <span>{typeName(p.type)}</span>
          <span>{ago(p.updatedAt) ?? T.date(p.updatedAt)}</span>
          {p.in ? <span title={l.linksIn(p.in)}>{l.links(p.in)}</span> : null}
        </span>
      </a>
    </li>
  )
}

// A filter that is put and taken off: its word, how many pages it would leave, and, when it is on, the sign that takes it.
function Chip({
  on,
  label,
  n,
  dot,
  class: also = '',
  onClick,
}: {
  on: boolean
  label: string
  n?: number | undefined
  dot?: string
  class?: string
  onClick: () => void
}) {
  return (
    <button type="button" class={`lib-chip ${also}`} aria-pressed={on ? 'true' : 'false'} onClick={onClick}>
      {dot ? <i class={`dot ${dot}`} aria-hidden="true" /> : null}
      <span>{label}</span>
      {n === undefined ? null : <span class="n">{formatNumber(n)}</span>}
      {on ? <Icon name="close" size={14} /> : null}
    </button>
  )
}

function Filters({ v, go, facets }: { v: Asked; go: Go; facets: PageFacets | undefined }) {
  const l = T.library
  const w = T.wiki
  const [open, setOpen] = useState(false)
  // The last filter taken off leaves the whole list, and not the front page.
  const put = (k: 'type' | 'status' | 'tag', x: string) => {
    const next = { ...v, [k]: v[k] === x ? '' : x }
    go({ [k]: next[k], ...(exploring({ ...next, peek: '' }) ? {} : { sort: 'title' }) }, { push: true })
  }
  // A filter that goes with the keyboard on it (a tag is chosen in a box and taken off with a button; one that no page has
  // any more) leaves it to what took its place, or to the first one there is to see.
  const box = useRef<HTMLDivElement>(null)
  const held = box.current?.contains(document.activeElement) ? document.activeElement : null
  const tagged = Boolean(held?.closest('.lib-tag, .lib-tag-on'))
  useLayoutEffect(() => {
    if (!held || held.isConnected || (document.activeElement && document.activeElement !== document.body))
      return
    const to =
      (tagged && box.current?.querySelector<HTMLElement>('.lib-tag-on, .lib-tag select')) ||
      // The button that unfolds them is only on a narrow screen.
      [...(box.current?.querySelectorAll<HTMLElement>('button, select') ?? [])].find((e) => e.offsetParent)
    to?.focus()
  })
  const types = PAGE_TYPES.filter((t) => facets?.types[t] || v.type === t)
  // A page is current unless something says otherwise: that is no filter to offer.
  const statuses = PAGE_STATUSES.filter((s) => (s !== 'current' && facets?.statuses[s]) || v.status === s)
  const tags = facets?.tags ?? []
  const on = [v.type, v.status, v.tag].filter(Boolean).length
  const words = Boolean(v.q.trim())
  return (
    <div ref={box} class="lib-filters" data-open={open ? '' : undefined}>
      <button
        type="button"
        class="button secondary lib-filters-toggle"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls="lib-chips"
        onClick={() => setOpen(!open)}
      >
        <Icon name="filter" size={16} />
        {l.filters}
        {on ? <span class="tag">{formatNumber(on)}</span> : null}
      </button>
      {/* biome-ignore lint/a11y/useSemanticElements: buttons that filter as they are pressed, not a form to send */}
      <div id="lib-chips" class="lib-chips" role="group" aria-label={l.filters}>
        {types.map((t) => (
          <Chip
            key={t}
            on={v.type === t}
            label={facets?.types[t] === 1 ? typeName(t) : typesName(t)}
            n={facets?.types[t] ?? 0}
            dot={`t-${t}`}
            onClick={() => put('type', t)}
          />
        ))}
        {types.length && statuses.length ? <span class="split" aria-hidden="true" /> : null}
        {statuses.map((s) => (
          <Chip
            key={s}
            on={v.status === s}
            label={w.statuses[s] ?? s}
            n={facets?.statuses[s] ?? 0}
            onClick={() => put('status', s)}
          />
        ))}
        {v.tag ? (
          <>
            <span class="split" aria-hidden="true" />
            <Chip
              on
              class="lib-tag-on"
              label={`${w.tag}: ${inSight(v.tag)}`}
              onClick={() => put('tag', v.tag)}
            />
          </>
        ) : null}
      </div>
      <div class="lib-picks">
        {tags.length && !v.tag ? (
          <span class="lib-pick lib-tag">
            <select
              aria-label={w.tag}
              value=""
              onChange={(e) => {
                const x = (e.currentTarget as HTMLSelectElement).value
                if (x) put('tag', x)
              }}
            >
              <option value="">{w.tag}</option>
              {tags.map((t) => (
                <option key={t.tag} value={t.tag}>
                  {inSight(t.tag)} ({formatNumber(t.count)})
                </option>
              ))}
            </select>
          </span>
        ) : null}
        <span class="lib-pick lib-sort">
          <Icon name="sort" size={16} />
          <select
            aria-label={l.sort}
            value={sortOf(v)}
            onChange={(e) => go({ sort: (e.currentTarget as HTMLSelectElement).value }, { push: true })}
          >
            {SORTS.filter((s) => s !== 'best' || words).map((s) => (
              <option key={s} value={s}>
                {l.sorts[s]}
              </option>
            ))}
          </select>
        </span>
      </div>
    </div>
  )
}

function AreaNav({
  v,
  go,
  facets,
  onPick,
}: {
  v: Asked
  go: Go
  facets: PageFacets | undefined
  onPick: () => void
}) {
  const l = T.library
  const box = useRef<HTMLElement>(null)
  // The areas change places as they are counted, and one that moves lets go of the keyboard.
  const on = document.activeElement
  const held = on instanceof HTMLElement && box.current?.contains(on) ? on : null
  useLayoutEffect(() => {
    if (!held || (document.activeElement && document.activeElement !== document.body)) return
    const to = held.isConnected ? held : box.current?.querySelector<HTMLElement>('[aria-current]')
    to?.focus({ preventScroll: true })
  })
  // An area is a top part of the addresses; an old address may name one deeper, which is inside it.
  const at = v.area.split('/')[0]
  // The one chosen is there with none too, by the name it had.
  const names = useRef(new Map<string, string | null>())
  for (const a of facets?.areas ?? []) names.current.set(a.area, a.title)
  const areas = facets?.areas ?? []
  const shown =
    facets && at && !areas.some((a) => a.area === at)
      ? [...areas, { area: at, title: names.current.get(at) ?? null, count: 0 }]
      : areas
  const total = (facets?.areas ?? []).reduce((n, a) => n + a.count, facets?.loose ?? 0)
  const pick = (area: string, loose = false) => {
    const some = area || loose
    go(
      { area, loose: loose ? '1' : '', peek: '', ...(some ? {} : { sort: v.sort || sortOf(v) }) },
      { push: true },
    )
    onPick()
  }
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('[aria-current]')
    const nav = box.current
    if (
      el &&
      nav &&
      (el.offsetTop < nav.scrollTop || el.offsetTop + el.offsetHeight > nav.scrollTop + nav.clientHeight)
    )
      nav.scrollTop = el.offsetTop - nav.clientHeight / 3
  }, [v.area, Boolean(facets)])
  return (
    <nav ref={box} class="lib-areas-nav" aria-label={T.wiki.areasTitle}>
      <ul>
        <li>
          <button
            type="button"
            aria-current={!v.area && !v.loose ? 'true' : undefined}
            onClick={() => pick('')}
          >
            <span class="name">{l.allPages}</span>
            {facets && !facets.areasLeft ? <span class="n">{formatNumber(total)}</span> : null}
          </button>
        </li>
        {shown.map((a) => (
          <li key={a.area}>
            <button
              type="button"
              aria-current={at === a.area ? 'true' : undefined}
              title={areaName(a).length > 40 ? areaName(a) : undefined}
              onClick={() => pick(a.area)}
            >
              <span class="name">{areaName(a)}</span>
              <span class="n">{formatNumber(a.count)}</span>
            </button>
          </li>
        ))}
        {facets?.loose || v.loose ? (
          <li>
            <button type="button" aria-current={v.loose ? 'true' : undefined} onClick={() => pick('', true)}>
              <span class="name">{l.loose}</span>
              <span class="n">{formatNumber(facets?.loose ?? 0)}</span>
            </button>
          </li>
        ) : null}
      </ul>
      {facets?.areasLeft ? (
        <p class="meta">
          {l.areasLeft(facets.areasLeft)}. {l.findArea}
        </p>
      ) : null}
    </nav>
  )
}

function Nothing({ v, go }: { v: Asked; go: Go }) {
  const l = T.library
  const q = v.q.trim()
  const narrowed = Boolean(v.area || v.loose || v.type || v.status || v.tag)
  return (
    <div class="state lib-nothing" data-state="filtered-empty">
      <h2>{T.states.filteredEmpty}</h2>
      <p>{q && !narrowed ? l.noneWith(inSight(q)) : l.noneHere}</p>
      <p class="actions wrap">
        {narrowed ? (
          <button
            type="button"
            class="button secondary"
            onClick={() =>
              go(
                { area: '', loose: '', type: '', status: '', tag: '', ...(q ? {} : { sort: 'title' }) },
                { push: true },
              )
            }
          >
            {l.clear}
          </button>
        ) : (
          <button type="button" class="button secondary" onClick={() => go({ q: '' }, { push: true })}>
            {T.states.clearFilters}
          </button>
        )}
        {q ? (
          <button
            type="button"
            class="button quiet"
            onClick={() => {
              searchFor.value = q
              searchOpen.value = true
            }}
          >
            {l.inText}
          </button>
        ) : null}
      </p>
    </div>
  )
}

// The area of a page, by its name; a page at the top is in none.
function placeOf(address: string, titles: Map<string, string>): string | null {
  const part = address.split('/')[0] as string
  return part === address ? null : (titles.get(part) ?? nameOfPart(part))
}

const rowOf = (address: string) =>
  document.querySelector<HTMLElement>(`.lib-row[data-address="${CSS.escape(address)}"]`)

export function Explorer({
  slug,
  v,
  go: goNow,
  finder,
  keys,
}: {
  slug: string
  v: Asked
  go: Go
  finder: { current: Finder }
  keys: { current: (e: KeyboardEvent) => void }
}) {
  const l = T.library
  const { peek, ...rest } = v
  const query = useMemo(() => pagesAsked(v, PER), [JSON.stringify(rest)])
  const r = listedResource(slug, query)
  useFresh(r)
  const first = r.data.value as Answer | undefined
  const p = usePages<PageRow>(
    first,
    (cursor) =>
      api.call<Listing<PageRow>>('wikiPages', {
        path: { slug },
        query: { ...Object.fromEntries(Object.entries(query).filter(([k]) => k !== 'facets')), cursor },
      }),
    (x) => x.address,
  )
  useFollowed('rows', r, () => askRows(r), p.items.length)
  useFollowed('counts', r, () => askCounts(r))
  const spread = spreadOf(r).value
  // While the answer to other words comes, the one before stays, dimmed: the screen does not blink at every letter.
  const last = useRef<{ items: PageRow[]; answer: Answer; facets: PageFacets | undefined } | null>(null)
  if (first) last.current = { items: p.items, answer: first, facets: spread }
  const items = first ? p.items : (last.current?.items ?? [])
  const answer = first ?? last.current?.answer
  const stale = !first && Boolean(answer)
  // What was typed on the way to these words is given up, and not kept: each search has its turn on the server.
  useEffect(
    () => () => {
      if (query.q) dropList(r)
    },
    [r.key],
  )
  // Another order moves the row with the keyboard on it, which lets go of it, and another list may have none of the rows there
  // were: the keyboard that was in the list stays in it.
  const held = document.activeElement?.closest<HTMLElement>('.lib-list *') ?? null
  // It was in the list, and there is nothing in it to be on until an answer comes.
  const owed = useRef(false)
  useLayoutEffect(() => {
    const nowhere = !document.activeElement || document.activeElement === document.body
    if (!nowhere) owed.current = false
    if (!nowhere || !(held || owed.current)) return
    const to = held?.isConnected ? held : panes.current?.querySelector<HTMLElement>(START)
    owed.current = !to
    to?.focus({ preventScroll: true })
  })
  const panes = useRef<HTMLDivElement>(null)
  const [zone, setZone] = useState<'list' | 'areas'>('list')
  const facets = first ? spread : last.current?.facets

  // The page looked at: a step in the history when it opens, the same step as the arrows move it, and closing it takes
  // the step back when it is the one that opened it.
  const byArrow = useRef(false)
  // The one looked at now, before the screen is drawn again: several keys may come at once.
  const looked = useRef(peek)
  looked.current = peek
  // A step on its way back: what is done meanwhile waits for it, and no key takes a second one.
  const closing = useRef<{ after?: () => void } | null>(null)
  useEffect(() => {
    const back = () => {
      const c = closing.current
      closing.current = null
      c?.after?.()
    }
    // A link pressed meanwhile would be undone by that step; a click that looks at a row waits by itself.
    const press = (e: MouseEvent) => {
      const a = (e.target as Element | null)?.closest<HTMLElement>('a[href]')
      const c = closing.current
      if (
        !a ||
        !c ||
        (e.detail && a.matches('.lib-row')) ||
        e.button ||
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey
      )
        return
      e.preventDefault()
      e.stopPropagation()
      const before = c.after
      c.after = () => {
        before?.()
        a.click()
      }
    }
    window.addEventListener('popstate', back)
    document.addEventListener('click', press, true)
    return () => {
      window.removeEventListener('popstate', back)
      document.removeEventListener('click', press, true)
    }
  }, [])
  // What is done before that step is back is done after it, in its order.
  const later = (what: () => void): boolean => {
    const c = closing.current
    if (!c) return false
    const before = c.after
    c.after = () => {
      before?.()
      what()
    }
    return true
  }
  const go: Go = (next, o) => {
    if (!later(() => goNow(next, o))) goNow(next, o)
  }
  const look = (address: string) => {
    if (later(() => look(address))) return
    // Words typed and not asked for yet are asked for first, as the pause would: the page opens over their list.
    const q = finder.current.take()
    if (q !== null) go({ q, peek: '' })
    if (address === looked.current && q === null) return
    const over = !looked.current || q !== null
    looked.current = address
    go({ peek: address }, { push: over, over })
  }
  const close = () => {
    const back = looked.current
    // One Escape takes one step back; another is for what was opened after it, if anything was.
    if (closing.current?.after && later(close)) return
    if (!back || closing.current) return
    if (isOver()) {
      closing.current = {}
      history.back()
    } else {
      // The list of everything is still the list: with nothing asked, the address would be the front page's.
      const { peek: _, ...left } = readAsked(Object.fromEntries(new URLSearchParams(location.search)))
      looked.current = ''
      go({ peek: '', ...(exploring({ ...left, peek: '' }) ? {} : { sort: 'title' }) })
    }
    // Its row takes the keyboard when the panel goes with it; whoever is on a row already, or moved on meanwhile, keeps it.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const el = document.activeElement
        if (el && el !== document.body && !el.matches('h1') && !el.closest('.lib-peek')) return
        // It may be of a list that was there before: then the one the keyboard would start at.
        const to = rowOf(back) ?? panes.current?.querySelector<HTMLElement>(START)
        to?.focus()
      }),
    )
  }

  const moveTo = (i: number) => {
    const x = items[i]
    if (!x) return
    byArrow.current = true
    look(x.address)
    const el = rowOf(x.address)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'nearest' })
  }
  const at = items.findIndex((x) => x.address === peek)
  const step = (by: 1 | -1, from: number) => {
    if (stale || !first) {
      finder.current.wants = 0
      return
    }
    if (by < 0 && from <= 0) {
      finder.current.input.current?.focus()
      return
    }
    if (from + by >= items.length) {
      if (p.nextPage) {
        finder.current.wants = from + 1
        void p.load()
      }
      return
    }
    moveTo(from + by)
  }
  useLayoutEffect(() => {
    const want = finder.current.wants
    if (want === null || !first || (want > 0 && want >= items.length)) return
    finder.current.wants = null
    // Whoever went on to something else meanwhile keeps the keyboard.
    const el = document.activeElement
    if (el === finder.current.input.current || el?.classList.contains('lib-row')) moveTo(want)
  }, [first, items.length])
  const now = useRef({ step, close, at, peek, items })
  now.current = { step, close, at, peek, items }
  keys.current = (e) => {
    if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (finder.current.flush()) {
        finder.current.wants = 0
        return
      }
      // From the box, the first one, or the one looked at when the list already shows one.
      if (at >= 0 && !stale) moveTo(at)
      else step(1, -1)
    } else if (e.key === 'Escape' && peek) {
      e.preventDefault()
      close()
    }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      if (document.querySelector('dialog[open]')) return
      const n = now.current
      const el = e.target as HTMLElement | null
      if (e.key === 'Escape') {
        if (n.peek && !el?.closest('.rail, .popover')) {
          e.preventDefault()
          n.close()
        }
        return
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
      const row = el?.closest<HTMLElement>('.lib-row')
      // With the keyboard nowhere (the page was just read, or a click left it so), the arrows go on from the page looked at.
      const nowhere = !el || el === document.body || el.id === 'main' || el.matches('h1')
      if (!row && !(nowhere && n.peek)) return
      e.preventDefault()
      const from = row ? n.items.findIndex((x) => x.address === row.dataset.address) : n.at
      n.step(e.key === 'ArrowDown' ? 1 : -1, from)
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  // Back from the page that was opened: the keyboard is on its row, and the arrows go on.
  const [came] = useState(() => cameBack() && Boolean(peek))
  const returned = useRef(came)
  // An address that says which page is looked at: its row is in sight.
  const sent = useRef(!came && Boolean(peek))
  useEffect(() => {
    if (!sent.current || at < 0) return
    sent.current = false
    rowOf(peek)?.scrollIntoView({ block: 'nearest' })
  }, [at])
  useEffect(() => {
    if (!returned.current || at < 0) return
    returned.current = false
    const el = document.activeElement
    if (!el || el === document.body || el.matches('h1')) rowOf(peek)?.focus({ preventScroll: true })
  }, [at])

  // What is at the sides of the list reaches down to the edge of the window, wherever the list is scrolled to.
  useLayoutEffect(() => {
    const el = panes.current
    const main = document.getElementById('main')
    if (!el || !main) return
    const measure = () => {
      const top = Math.max(el.getBoundingClientRect().top, main.getBoundingClientRect().top + STUCK)
      el.style.setProperty('--side-h', `${Math.max(240, innerHeight - top - 32)}px`)
    }
    measure()
    main.addEventListener('scroll', measure, { passive: true })
    window.addEventListener('resize', measure)
    const o = new ResizeObserver(measure)
    o.observe(main)
    const bar = el.previousElementSibling
    if (bar) o.observe(bar)
    return () => {
      main.removeEventListener('scroll', measure)
      window.removeEventListener('resize', measure)
      o.disconnect()
    }
  }, [])

  const area = facets?.areas.find((a) => a.area === v.area.split('/')[0])
  const place = v.loose ? l.loose : v.area ? areaName(area ?? { area: v.area, title: null }) : null
  const titles = useMemo(() => new Map((facets?.areas ?? []).map((a) => [a.area, areaName(a)])), [facets])
  // One stop for Tab in the list: the page looked at, or the first one; the arrows go through the rest.
  const stop = Math.max(at, 0)
  const row = at >= 0 ? items[at] : undefined
  return (
    <>
      <Filters v={v} go={go} facets={facets} />
      <div ref={panes} class="lib-panes" data-zone={peek ? 'peek' : zone} data-peek={peek ? '' : undefined}>
        <AreaNav v={v} go={go} facets={facets} onPick={() => setZone('list')} />
        <section class="lib-list" aria-label={l.results} data-stale={stale ? '' : undefined}>
          <header class="lib-list-head">
            <h2 class="sec-title">
              {answer ? T.wiki.pages(answer.total) : ' '}
              {place ? <span class="muted"> {l.inPlace(place)}</span> : null}
            </h2>
            <p class="sr-only" role="status">
              {answer && !stale ? `${T.wiki.pages(answer.total)} ${place ? l.inPlace(place) : ''}` : null}
            </p>
            <button type="button" class="button secondary lib-areas-toggle" onClick={() => setZone('areas')}>
              <Icon name="layers" size={16} />
              {l.chooseArea}
            </button>
            {items.length ? (
              <p class="lib-keys keyboard-only">
                <kbd>↑</kbd> <kbd>↓</kbd> {l.keys} <kbd>{l.enter}</kbd> {l.keyOpen}
              </p>
            ) : null}
          </header>
          {r.error.value && !first ? (
            <ErrorState error={r.error.value} onRetry={() => void r.reload()} focus={false} />
          ) : !answer ? (
            <Skeleton rows={6} />
          ) : !items.length ? (
            <Nothing v={v} go={go} />
          ) : (
            <>
              <ul class="lib-rows">
                {items.map((x, i) => (
                  <Row
                    key={x.address}
                    slug={slug}
                    p={x}
                    words={v.q}
                    area={v.area || v.loose ? null : placeOf(x.address, titles)}
                    looked={x.address === peek}
                    start={came && x.address === peek}
                    tab={i === stop}
                    onLook={() => {
                      byArrow.current = false
                      look(x.address)
                    }}
                  />
                ))}
              </ul>
              {first ? <More p={p} /> : null}
            </>
          )}
        </section>
        {peek ? <Peek slug={slug} address={peek} row={row} wait={byArrow} onClose={close} /> : null}
      </div>
    </>
  )
}
