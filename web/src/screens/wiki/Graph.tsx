// The graph of a wiki (spec B6 «Graph», plan §3.4; T032–T034). Who: any member. Job: see how the wiki's
// pages hang together and reach one of them. Done when: the person opened the page they were after, or saw
// what links to it. A canvas draws a node a page (shape by type, size by links) and a line a link (dash by
// kind); the layout is worked out, and the picture painted, in a Web Worker. Filters, focus at one or two
// hops and the inspector work the same in the list, which is never optional: everything the canvas does, the
// list does by keyboard. Above 2 000 pages the graph comes by groups, opened one by one (again by groups when
// a group is that big); the list stays whole, by pages.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import { useFresh } from '../../api/fresh.ts'
import { Cloud, type Order } from '../../graph/cloud.ts'
import { COLOURS, type Communities, communitiesOf, shortName } from '../../graph/communities.ts'
import { grow } from '../../graph/layout.ts'
import { shells } from '../../graph/layout3d.ts'
import {
  AMOUNT,
  type Answer,
  amountOf,
  countKey,
  type Direction,
  type Filters,
  focusView,
  groupTitle,
  hit,
  hubs,
  type Item,
  keepInView,
  keyOf,
  LARGEST,
  linksOf,
  type Model,
  modelOf,
  partOf,
  pickAt,
  placeOf,
  radial,
  roles,
  step,
  type View,
  visibility,
} from '../../graph/model.ts'
import type { CloudMessage, DrawnMessage, FromWorker, ToWorker } from '../../graph/protocol.ts'
import { NODE_R, type Palette, Renderer, type Scene, type State } from '../../graph/render.ts'
import { LONG_TITLE, short } from '../../lib/clip.ts'
import { graphDepth, graphSpin, setGraphDepth, setGraphSpin } from '../../lib/graphView.ts'
import { landing } from '../../lib/landing.ts'
import { isField } from '../../lib/screen.ts'
import { PAGE_STATUSES, PAGE_TYPES } from '../../lib/wiki.ts'
import { online } from '../../session.ts'
import { T } from '../../text.ts'
import { Icon } from '../../ui/icons.tsx'
import { viewState } from '../../ui/state.ts'
import { Empty, ErrorState, Skeleton } from '../../ui/states.tsx'
import { AmountControl, CanvasSkeleton, CommunitiesPanel, hiddenKey, KINDS } from './CanvasChrome.tsx'
import { useBrain, useFilters, WikiHead, WikiNav } from './common.tsx'
import { graphResource, pagesResource } from './data.ts'
import { GraphList } from './GraphList.tsx'
import { groupName, Inspector, type Target } from './Inspector.tsx'

export { groupName, KINDS, type Target }

export const graphHref = (slug: string) => `/b/${encodeURIComponent(slug)}/wiki/graph`
const SEED = 48291
const HUBS = 12
// The statuses the graph draws: the list shows the same by default.
export const DRAWN = 'current,stale,superseded'

const targetOf = (key: string): Target | null =>
  key.startsWith('p:')
    ? { kind: 'page', address: key.slice(2) }
    : key.startsWith('g:')
      ? { kind: 'group', prefix: key.slice(2) }
      : null
const areaOf = (address: string) => address.split('/', 1)[0] as string

export function WikiGraph({ slug }: { slug: string }) {
  const { brain, gate } = useBrain(slug)
  if (!brain) return gate
  return <GraphScreen slug={slug} />
}

const KEYS = [
  'view',
  'q',
  'type',
  'status',
  'tag',
  'linkKind',
  'group',
  'loose',
  'focus',
  'hops',
  'sort',
  'inspect',
  'n',
] as const

// Only values the graph and the list both understand: anything else in the address is left out of both.
function cleanFilters(v: Record<(typeof KEYS)[number], string>): Filters {
  const statuses = v.status.split(',').filter((x) => (PAGE_STATUSES as readonly string[]).includes(x))
  return {
    q: v.q.slice(0, 200),
    type: (PAGE_TYPES as readonly string[]).includes(v.type) ? v.type : '',
    status: statuses.join(','),
    tag: v.tag.slice(0, 200),
    linkKind: KINDS.includes(v.linkKind) ? v.linkKind : '',
  }
}

// How long typing in the tag filter rests before it applies.
const TAG_PAUSE_MS = 400

// The room left between what is drawn and the controls over the picture.
const BAND_GAP = 8

const coarse = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

const groupsIn = (m: Model | null) => m?.items.filter((it) => it.kind === 'group' && !it.loose).length ?? 0

function GraphScreen({ slug }: { slug: string }) {
  const g = T.graph
  const w = T.wiki
  const f = useFilters(KEYS)
  const v = f.values
  const group = v.group
  const filters = cleanFilters(v)
  const filtering = Boolean(filters.q || filters.type || filters.status || filters.tag || filters.linkKind)
  const loose = v.loose === '1'
  const all = graphResource(slug, group, {}, loose)
  useFresh(all)
  // What the server sent only a part of is looked in there: a filter over the part would miss the rest.
  const part = (all.data.value?.left ?? 0) > 0
  // The page in focus is looked for in what is there without the filters, as in a wiki sent whole.
  const r =
    part && filtering && !v.focus ? graphResource(slug, group, filters as Record<string, string>, loose) : all
  const sent = r.data.value
  const list = v.view === 'list'
  // The server's answer under the filters: by groups, how many pages each group has; in one group (or the
  // gathered pages), which pages have a link of the kind asked for (links out of a group carry no kind here).
  const counted =
    sent && filtering && (sent.mode === 'groups' || (filters.linkKind && (group || loose || part)))
      ? graphResource(slug, group, filters as Record<string, string>, loose)
      : null
  const answer = counted?.data.value
  const counts = useMemo(
    () =>
      sent?.mode === 'groups' && answer
        ? new Map(answer.groups.map((x) => [countKey(x), x.count]))
        : undefined,
    [sent?.mode, answer],
  )
  const countedTypes = useMemo(
    () =>
      sent?.mode === 'groups' && answer
        ? new Map(answer.groups.map((x) => [countKey(x), x.types]))
        : undefined,
    [sent?.mode, answer],
  )
  const linked = useMemo(
    () => (filters.linkKind && answer ? new Set(answer.nodes.map((n) => n[0])) : undefined),
    [filters.linkKind, answer],
  )
  // How many nodes are drawn (spec rsc-brain-graph-3d, D2): the person's number, or the usual one, of what the filters
  // leave. In focus, and in the list, there is no number: a page's neighbours are all drawn, and the list has them all.
  const filterKey = [filters.q, filters.type, filters.status, filters.tag, filters.linkKind].join('|')
  const things = (a: Answer | undefined) => {
    if (!a) return { whole: null, seen: null, here: 0 }
    const whole = modelOf(a)
    const seen = visibility(whole, filters, counts, linked).nodes
    let here = 0
    for (let i = 0; i < seen.length; i++) {
      const it = whole.items[i] as Item
      if (seen[i] && (a.mode === 'groups' ? it.kind === 'group' && !it.loose : it.kind === 'page')) here += 1
    }
    return { whole, seen, here }
  }
  const first = useMemo(() => things(sent), [sent, counts, linked, filterKey])
  const total = first.here + (sent?.left ?? 0)
  const asked = amountOf(v.n, { total, usual: sent?.mode === 'groups' ? LARGEST : first.here })
  // More than the server sends by itself: it is asked for more, and what was sent is drawn meanwhile.
  const extra =
    sent && !list && !v.focus && sent.left > 0 && asked.n > first.here
      ? graphResource(
          slug,
          group,
          part && filtering ? (filters as Record<string, string>) : {},
          loose,
          AMOUNT.max,
        )
      : null
  const more = extra?.data.value
  const data = more ?? sent
  const all2 = useMemo(() => (more ? things(more) : first), [more, first, counts, linked, filterKey])
  const whole = all2.whole
  // Not even asking does everything fit in an answer: what fits is the most there is to choose.
  const amount = more ? amountOf(v.n, { total: Math.min(total, all2.here), usual: LARGEST }) : asked
  const unfiltered = useMemo(() => (all.data.value ? modelOf(all.data.value) : null), [all.data.value])
  const some = !list && !v.focus
  const model = useMemo(() => {
    if (!data || !whole || !some || !all2.seen) return whole
    const a = partOf(data, amount.n, all2.seen, (x) => counts?.get(countKey(x)) ?? x.count)
    return a === data ? whole : modelOf(a)
  }, [data, whole, some, all2, amount.n])
  // Which pages have a link of the kind asked for, also when the other end is not among those drawn.
  const matching = useMemo(
    () =>
      filters.linkKind && whole && model !== whole && all2.seen
        ? new Set(whole.items.flatMap((it, i) => (it.kind === 'page' && all2.seen?.[i] ? [it.address] : [])))
        : linked,
    [linked, whole, model, all2],
  )
  // The pages gathered at a level are no group of their own in what is said.
  const groupsDrawn = useMemo(() => groupsIn(model), [model])
  const every = some ? total : groupsIn(whole) + (data?.left ?? 0)
  const left = every - groupsDrawn
  const hops: 1 | 2 = v.hops === '2' ? 2 : 1
  const opener = useRef<HTMLElement | null>(null)
  // Where the keyboard goes once the screen has drawn what an action changed (lib/landing.ts): never left
  // waiting, and never taking the keyboard back after a key or click of the person's own.
  const [landed] = useState(() => landing(document, '#graph-focus, #graph-place'))
  useEffect(() => () => landed.dispose(), [])
  const want = landed.want
  // 3D or flat is another canvas, with tools of its own: the keyboard stays on the button pressed.
  const setDepth = (d: '3d' | 'flat') => {
    want('.graph-depth [aria-pressed="true"]')
    setGraphDepth(d)
  }
  // Where to go back to when focus is left: the row button that set it, or the page on the canvas.
  const focusFrom = useRef<{ address: string; row: boolean } | null>(null)
  const [startKey, setStartKey] = useState<string | null>(null)

  // A page to focus on lives in a group: in a wiki drawn by groups, or in part, its group (or the gathered pages) opens.
  const away = useMemo(
    () => (unfiltered && v.focus ? placeOf(unfiltered, v.focus) : null),
    [unfiltered, v.focus],
  )
  useEffect(() => {
    if (away) f.set({ group: away.group, loose: away.loose ? '1' : '' })
  }, [away])

  const vis = useMemo(() => {
    if (!model) return null
    const base = visibility(model, filters, counts, matching)
    const at = v.focus ? model.index.get(keyOf({ kind: 'page', address: v.focus })) : undefined
    if (at === undefined) return { ...base, focus: -1, focused: null }
    const focused = focusView(model, base, at, hops)
    return { ...focused, focus: at, focused }
  }, [
    model,
    counts,
    matching,
    filters.q,
    filters.type,
    filters.status,
    filters.tag,
    filters.linkKind,
    v.focus,
    hops,
  ])

  const state = viewState({ loading: r.loading.value, data, error: r.error.value, online: online.value })
  const selected = v.inspect
  const selectedIndex = selected && model ? (model.index.get(selected) ?? -1) : -1
  const focusItem = vis && vis.focus >= 0 ? model?.items[vis.focus] : undefined
  const tags = useMemo(
    () =>
      model ? [...new Set(model.items.flatMap((it) => (it.kind === 'page' ? it.tags : [])))].sort() : [],
    [model],
  )
  const byGroups = model?.mode === 'groups'
  const pagesHere = byGroups && answer ? answer.total : (model?.total ?? 0)
  const emptyWiki = model !== null && model.total === 0 && !group && !loose && !filtering
  // The list says how many pages it has: the header says the same (Retired ones too, when asked for).
  const listQuery = {
    ...filters,
    status: filters.status || DRAWN,
    prefix: group,
    ...(loose ? { loose: '1' } : {}),
    sort: v.sort,
  }
  const listed =
    list && !v.focus && model ? pagesResource(slug, { ...listQuery, cursor: '', limit: '50' }) : null
  // The links drawn (each line stands for one or more), for the strip over the canvas.
  const linksDrawn = useMemo(() => {
    if (!model || !vis) return 0
    let n = 0
    for (let e = 0; e < vis.edges.length; e++) if (vis.edges[e]) n += model.count[e] ?? 1
    return n
  }, [model, vis])
  // The communities of the pages (v0.5.0): the canvas colours by them, and the panel over it hides them.
  const communities = useMemo(
    () =>
      model
        ? communitiesOf(model, (it) =>
            it.kind === 'page' ? it.title : it.loose ? g.otherPages(it.prefix) : groupTitle(it),
          )
        : null,
    [model],
  )
  // The rows of the panel unticked (CanvasChrome hiddenKey); a new set of items starts with all shown.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => setHidden(new Set()), [model])
  // What the canvas draws: what the filters leave, less the communities unticked, and the lines between them.
  const drawn = useMemo(() => {
    if (!vis || !communities || !hidden.size) return vis
    const nodes = vis.nodes.slice()
    let shown = 0
    for (let i = 0; i < nodes.length; i++) {
      if (nodes[i] && hidden.has(hiddenKey(communities, i))) nodes[i] = 0
      shown += nodes[i] as number
    }
    const edges = vis.edges.slice()
    for (let e = 0; e < edges.length; e++)
      if (edges[e] && (!nodes[model?.edges[2 * e] as number] || !nodes[model?.edges[2 * e + 1] as number]))
        edges[e] = 0
    return { ...vis, nodes, edges, shown }
  }, [vis, communities, hidden])
  const listTotal = listed?.data.value?.total
  // A page to focus on that is still inside a group (by groups) is on its way: the group opens next.
  const seeking = away !== null
  const loading =
    r.loading.value || Boolean(counted?.loading.value) || Boolean(listed?.loading.value) || seeking
  useLayoutEffect(() => landed.land(loading))

  const select = (key: string | null) => {
    if (key !== null && document.activeElement instanceof HTMLElement && !selected)
      opener.current = document.activeElement
    f.set({ inspect: key ?? '' })
  }
  // Over the canvas the inspector is a panel that folds away (plan D9): open while something is picked, or
  // when the person unfolds it to see what it offers.
  const [pinned, setPinned] = useState(false)
  const close = () => {
    setPinned(false)
    if (!selected) return
    f.set({ inspect: '' })
    opener.current?.focus()
    opener.current = null
  }
  // The inspector closes with Escape wherever the keyboard is, except in a field (Escape is the field's). Set
  // up before the browser paints the inspector, so an Escape pressed as soon as it shows is heard.
  useLayoutEffect(() => {
    if (!selected && !pinned) return
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isField(e.target as Element)) return
      e.preventDefault()
      close()
    }
    document.addEventListener('keydown', esc)
    return () => document.removeEventListener('keydown', esc)
  }, [selected, pinned])

  const focusOn = (address: string, h: 1 | 2, from?: { row: boolean }) => {
    if (from) focusFrom.current = { address, row: from.row }
    want('#graph-focus')
    // The group the page is drawn in: drawn by groups, the group it is in opens in the same step (or the
    // pages gathered at this level); outside the group open, its own area.
    let sub = group
    let gathered = loose
    const at = unfiltered && placeOf(unfiltered, address)
    if (group && address !== group && !address.startsWith(`${group}/`)) {
      sub = areaOf(address)
      gathered = false
    } else if (at) {
      sub = at.group
      gathered = at.loose
    }
    // A first focus, or one that moves to another group, is a step Back undoes.
    const moves = sub !== group || gathered !== loose
    f.set(
      {
        focus: address,
        hops: h === 2 ? '2' : '',
        group: sub,
        loose: gathered ? '1' : '',
        ...(moves ? { n: '' } : {}),
      },
      { push: !v.focus || moves },
    )
  }
  const leaveFocus = () => {
    const back = focusFrom.current
    focusFrom.current = null
    if (back?.row) want(`[data-focus-for="${CSS.escape(back.address)}"]`)
    else {
      setStartKey(v.focus ? `p:${v.focus}` : null)
      want(list ? '#graph-place' : 'canvas.graph-canvas')
    }
    // A step of its own, so Back goes into the focus again (replacing it left Back with nothing to show).
    f.set({ focus: '', hops: '' }, { push: true })
  }
  // `asLoose`: the pages gathered at that level, not the group of that name.
  const openGroup = (prefix: string, asLoose = false) => {
    want('#graph-place')
    // The number was of this picture: the group opens with its own.
    f.set({ group: prefix, loose: asLoose ? '1' : '', focus: '', inspect: '', n: '' }, { push: true })
  }
  const clearFilters = () => {
    want('#graph-q')
    f.set({ q: '', type: '', status: '', tag: '', linkKind: '' })
  }
  // The tag is matched whole, so it goes to the address (and the server) after a pause in typing, or at
  // once when picked from the list or left: «q4» typed never asks for «q» first.
  const [tagTyped, setTagTyped] = useState(v.tag)
  const sentTag = useRef(v.tag)
  const sendTag = (raw: string) => {
    const tag = raw.trim()
    sentTag.current = tag
    if (tag !== v.tag) f.set({ tag })
  }
  useEffect(() => {
    // Changed from elsewhere (Clear filters, Back): the box shows it.
    if (v.tag !== sentTag.current) {
      sentTag.current = v.tag
      setTagTyped(v.tag)
    }
  }, [v.tag])
  useEffect(() => {
    if (tagTyped.trim() === sentTag.current) return
    const t = setTimeout(() => sendTag(tagTyped), TAG_PAUSE_MS)
    return () => clearTimeout(t)
  }, [tagTyped])
  const setView = (to: 'graph' | 'list') => f.set({ view: to === 'list' ? 'list' : '' })

  const trail = group ? group.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/')) : []
  const focusPages = vis && vis.focus >= 0 ? vis.pages : 0
  const place =
    focusItem?.kind === 'page'
      ? g.focusPlace(short(focusItem.title), hops, focusPages)
      : loose
        ? g.otherPages(group)
        : group
          ? g.inGroup(group)
          : byGroups
            ? g.allGroups
            : g.allPages
  // The filters on, said in the summary so they show while folded.
  const chips = [
    filters.q ? g.chip(g.words, `“${filters.q}”`) : '',
    filters.type ? g.chip(w.type, w.types[filters.type] ?? filters.type) : '',
    filters.status
      ? g.chip(
          w.status,
          filters.status
            .split(',')
            .map((x) => w.statuses[x] ?? x)
            .join(', '),
        )
      : '',
    filters.linkKind ? g.chip(g.linkKind, g.linkKindNames[filters.linkKind] ?? filters.linkKind) : '',
    filters.tag ? g.chip(w.tag, filters.tag) : '',
  ].filter(Boolean)
  // The screen's controls: the same pieces over the canvas and above the list.
  const viewsToggle = (
    <fieldset class="toggle graph-views">
      <legend class="sr-only">{g.views}</legend>
      <button
        type="button"
        class="button quiet"
        aria-pressed={list ? 'false' : 'true'}
        onClick={() => setView('graph')}
      >
        {g.graphView}
      </button>
      <button
        type="button"
        class="button quiet"
        aria-pressed={list ? 'true' : 'false'}
        onClick={() => setView('list')}
      >
        {g.listView}
      </button>
    </fieldset>
  )
  const trailNav =
    group || loose ? (
      <nav class="graph-trail" aria-label={g.groupTrail}>
        <button type="button" class="button quiet" onClick={() => openGroup('')}>
          {g.allGroups}
        </button>
        {trail.map((p) => (
          <span key={p} class="trail-step">
            <span aria-hidden="true">›</span>{' '}
            {p === group && !loose ? (
              <span class="mono" aria-current="location">
                {p.split('/').at(-1)}
              </span>
            ) : (
              <button type="button" class="button quiet mono" onClick={() => openGroup(p)}>
                {p.split('/').at(-1)}
              </button>
            )}
          </span>
        ))}
        {loose ? (
          <span class="trail-step">
            <span aria-hidden="true">›</span> <span aria-current="location">{g.otherPages('')}</span>
          </span>
        ) : null}
      </nav>
    ) : null
  const filtersBox = emptyWiki ? null : (
    <details class="graph-filters">
      <summary>{g.filtersSummary(chips)}</summary>
      <search aria-label={g.filterSearch}>
        <form class="filters" onSubmit={(e) => e.preventDefault()}>
          <div class="field grow">
            <label for="graph-q">{g.words}</label>
            <input
              id="graph-q"
              type="search"
              value={v.q}
              aria-describedby="graph-q-hint"
              onInput={(e) => f.set({ q: (e.currentTarget as HTMLInputElement).value })}
            />
            <span id="graph-q-hint" class="hint">
              {g.wordsHint}
            </span>
          </div>
          <div class="field">
            <label for="graph-type">{w.type}</label>
            <select
              id="graph-type"
              value={filters.type}
              onChange={(e) => f.set({ type: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{w.anyType}</option>
              {PAGE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {w.types[t]}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label for="graph-status">{w.status}</label>
            <select
              id="graph-status"
              value={filters.status}
              onChange={(e) => f.set({ status: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{w.anyStatus}</option>
              {PAGE_STATUSES.map((t) => (
                <option key={t} value={t}>
                  {w.statuses[t]}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label for="graph-kind">{g.linkKind}</label>
            <select
              id="graph-kind"
              value={filters.linkKind}
              onChange={(e) => f.set({ linkKind: (e.currentTarget as HTMLSelectElement).value })}
            >
              <option value="">{g.anyLinkKind}</option>
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {g.linkKindNames[k]}
                </option>
              ))}
            </select>
          </div>
          <div class="field">
            <label for="graph-tag">{w.tag}</label>
            {/* One control everywhere: typed, with the tags the drawn pages carry offered. */}
            <input
              id="graph-tag"
              type="text"
              list="graph-tags"
              value={tagTyped}
              aria-describedby="graph-tag-hint"
              onInput={(e) => setTagTyped((e.currentTarget as HTMLInputElement).value)}
              onChange={(e) => sendTag((e.currentTarget as HTMLInputElement).value)}
            />
            <datalist id="graph-tags">
              {tags.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
            <span id="graph-tag-hint" class="hint">
              {g.tagHint}
            </span>
          </div>
          {filtering ? (
            <div class="actions">
              <button type="button" class="button quiet" onClick={clearFilters}>
                {T.states.clearFilters}
              </button>
            </div>
          ) : null}
        </form>
      </search>
    </details>
  )
  const focusBar =
    focusItem?.kind === 'page' ? (
      <section id="graph-focus" class="graph-focus" tabIndex={-1} aria-label={g.focusBar}>
        <p>
          {g.focusOn('')}
          <strong title={focusItem.title}>{short(focusItem.title)}</strong>
        </p>
        {vis?.focused?.hiddenVia.size ? (
          <p class="meta">
            {[...vis.focused.hiddenVia]
              .map((i) => {
                const it = model?.items[i]
                return g.viaHidden(it?.kind === 'page' ? short(it.title) : it ? groupTitle(it) : '')
              })
              .join('; ')}
          </p>
        ) : null}
        <fieldset class="toggle">
          <legend class="sr-only">{g.hops}</legend>
          {([1, 2] as const).map((h) => (
            <button
              key={h}
              type="button"
              class="button quiet"
              aria-pressed={hops === h ? 'true' : 'false'}
              onClick={() => focusOn(focusItem.address, h)}
            >
              {h === 1 ? g.oneHop : g.twoHops}
            </button>
          ))}
        </fieldset>
        <button type="button" class="button quiet" onClick={leaveFocus}>
          {g.leaveFocus}
        </button>
      </section>
    ) : null
  const placeRow =
    model && !emptyWiki ? (
      <div class="graph-place-row">
        <h2 id="graph-place" class="graph-place" tabIndex={-1}>
          {place}
        </h2>
        {focusItem ? null : (
          <span class="tag">
            {byGroups
              ? g.groupsCount(
                  vis?.pages ?? pagesHere,
                  model.items.filter((it, i) => it.kind === 'group' && !it.loose && vis?.nodes[i]).length,
                )
              : list && listTotal !== undefined
                ? g.count(listTotal, listTotal)
                : g.count(vis?.pages ?? 0, model.pages)}
          </span>
        )}
      </div>
    ) : null
  const notes = (
    <>
      {some && model && !emptyWiki && total > AMOUNT.min && model.mode !== 'too-big' ? (
        <AmountControl
          amount={amount}
          total={total}
          byGroups={byGroups}
          onSet={(n) => f.set({ n: String(n) })}
        />
      ) : null}
      {byGroups && !list && !focusItem && model?.items.length ? (
        <p class={`graph-note${left > 0 ? '' : ' why'}`}>
          {left > 0
            ? `${g.largest(groupsDrawn, every)} ${g.leftOut(left)}`
            : group
              ? g.nested(group, model?.total ?? 0)
              : g.huge(model?.total ?? 0)}{' '}
          {left > 0 ? (
            <button type="button" class="linkish" onClick={() => setView('list')}>
              {data?.left ? g.openList : g.seeAllGroups}
            </button>
          ) : null}
        </p>
      ) : null}
      {byGroups && list && !focusItem && data?.left ? (
        <p class="graph-note">{g.largestListed(groupsDrawn, every)}</p>
      ) : null}
      {!byGroups && some && model && model.pages < total ? (
        <p class="graph-note">
          {g.mostLinked(model.pages, total)} {g.leftOut(total - model.pages)}{' '}
          <button type="button" class="linkish" onClick={() => setView('list')}>
            {g.openList}
          </button>
        </p>
      ) : null}
      {loose && !focusItem ? <p class="graph-note">{g.otherPagesNote(group, model?.total ?? 0)}</p> : null}
    </>
  )
  const target = selected ? targetOf(selected) : null
  const head = list ? (
    <>
      <WikiHead title={g.title} lead={g.lead} />
      <WikiNav slug={slug} at="graph" />
      <div class="graph-bar">
        <div class="graph-center in-page">
          {viewsToggle}
          {filtersBox}
        </div>
        {trailNav}
      </div>
      {focusBar}
      {placeRow}
      {notes}
    </>
  ) : (
    // Over the canvas: its name and where you are at the top left; Graph | List and the filters at the top in
    // the middle (plan canvas-ui B.2); the communities at the right (v0.5.0).
    <>
      {/* The strip along the top of the canvas: its name and what it is about, and how much it holds;
          Graph | List, the filters and the inspector's switch sit in it. */}
      <div class="graph-strip sec-head">
        <h1 class="title sec-title sr-only">{g.title}</h1>
        <WikiNav slug={slug} at="graph" />
        {vis && model ? <span class="sec-meta">{g.stripMeta(vis.pages, linksDrawn)}</span> : null}
      </div>
      <div class="graph-left">
        <div class="graph-over">
          {placeRow}
          {trailNav}
          {notes}
          {focusBar}
        </div>
      </div>
      <div class="graph-center">
        {viewsToggle}
        {filtersBox}
      </div>
      {vis && model && communities && model.mode !== 'too-big' && model.items.length ? (
        <CommunitiesPanel
          communities={communities}
          nodes={vis.nodes}
          hidden={hidden}
          onChange={setHidden}
          folded={Boolean(target) || pinned}
        />
      ) : null}
      {emptyWiki ? null : (
        <button
          type="button"
          class="tool inspector-toggle"
          aria-expanded={selected || pinned ? 'true' : 'false'}
          aria-controls="graph-inspector"
          onClick={() => (selected || pinned ? close() : setPinned(true))}
        >
          <Icon name="inspector" />
          <span>{g.inspector}</span>
        </button>
      )}
    </>
  )

  const inspector = (
    <Inspector
      slug={slug}
      model={model}
      target={target}
      open={list || Boolean(target) || pinned}
      inGraph={!list}
      onClose={close}
      onFocus={(a, h) => focusOn(a, h, { row: false })}
      onShow={(key) => f.set({ inspect: key })}
      onOpenGroup={openGroup}
      onGroupList={(prefix, asLoose) => {
        want('#graph-place')
        f.set({ view: 'list', group: prefix, loose: asLoose ? '1' : '', focus: '' }, { push: true })
      }}
    />
  )

  let body: preact.ComponentChildren
  if (state === 'loading')
    body = list ? (
      <div class="graph-box loading">
        <Skeleton rows={6} />
      </div>
    ) : (
      <CanvasSkeleton />
    )
  else if (state === 'error' || state === 'offline' || state === 'forbidden')
    body = r.error.value ? <ErrorState error={r.error.value} onRetry={() => void r.reload()} /> : null
  else if (!model) body = null
  else if (list)
    body = (
      <GraphList
        slug={slug}
        model={model}
        filters={filters}
        visible={vis?.nodes ?? null}
        counts={counts}
        countedTypes={countedTypes}
        query={listQuery}
        emptyWiki={emptyWiki}
        focus={vis?.focused ? { index: vis.focus, ...vis.focused } : null}
        setSort={(sort) => f.set({ sort })}
        onInspect={(t) => select(keyOf(t))}
        onFocus={(a, h) => focusOn(a, h, { row: true })}
        onOpenGroup={openGroup}
        onClear={clearFilters}
        selected={selected || null}
      />
    )
  else if (model.mode === 'too-big')
    body = (
      <Empty title={g.tooBigTitle}>
        <p>{g.tooBigLead(model.total)}</p>
        <button type="button" class="button" onClick={() => setView('list')}>
          {g.openList}
        </button>
      </Empty>
    )
  else if (filtering && model.items.length === 0)
    body = <Empty title={g.emptyTitle} filtered onClear={clearFilters} />
  else if (model.items.length === 0)
    body = (
      <Empty title={g.emptyTitle}>
        <p>{g.emptyLead}</p>
        <button type="button" class="button" onClick={() => setView('list')}>
          {g.openList}
        </button>
      </Empty>
    )
  else if (vis && vis.shown === 0) body = <Empty title={g.emptyTitle} filtered onClear={clearFilters} />
  else if (vis && drawn && communities)
    body = (
      <GraphCanvas
        key={graphDepth.value}
        deep={graphDepth.value === '3d'}
        onDepth={setDepth}
        model={model}
        communities={communities}
        nodes={drawn.nodes}
        edges={drawn.edges}
        shown={drawn.shown}
        focus={vis.focus}
        hood={vis.focused?.hood ?? null}
        bridges={vis.focused?.bridges ?? null}
        via={vis.focused?.via ?? null}
        counts={counts}
        focusSaid={focusItem?.kind === 'page' ? place : ''}
        selected={selectedIndex}
        startKey={startKey}
        onSelect={(i) => {
          const it = model.items[i]
          if (it) select(keyOf(it))
        }}
        panel={Boolean(target) || pinned}
        refit={`${group}|${loose}|${v.focus}|${hops}|${filters.q}|${filters.type}|${filters.status}|${filters.tag}|${filters.linkKind}|${counts ? 'c' : ''}|${amount.n}|${[...hidden].join()}`}
      />
    )

  const layout = (
    <div class={`graph-layout${target ? ' open' : ''}`}>
      <div class="graph-main">{body}</div>
      {emptyWiki ? null : inspector}
    </div>
  )
  // The list is a page; the graph is a canvas that fills the screen, its controls over it (plan D4).
  if (list)
    return (
      <>
        {head}
        {layout}
      </>
    )
  return (
    <div class={`graph-screen${graphDepth.value === '3d' ? ' deep' : ''}`}>
      {head}
      {layout}
    </div>
  )
}

function palette(deep: boolean): Palette {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string) => css.getPropertyValue(name).trim() || '#888'
  return {
    text: v('--text'),
    muted: v('--muted'),
    accent: v('--accent'),
    // What the cloud fades into with the distance is the well it is drawn on.
    ground: v(deep ? '--graph-space' : '--ground'),
    edge: v('--edge'),
    // One hue per community (tokens.css, each mode its own set); the small ones share the neutral grey and the
    // pages without links a lighter one.
    com: Array.from({ length: COLOURS }, (_, k) => v(`--graph-c${k}`)),
    font: css.getPropertyValue('--font-sans').trim() || 'sans-serif',
    other: v(deep ? '--graph-quiet' : '--graph-node'),
    lone: v(deep ? '--graph-quiet' : '--graph-lone'),
    ring: Number.parseFloat(v('--graph-ring')) || 2.5,
  }
}

// A test drives this browser: the canvas says more about its picture, and the page lets the test read where
// each item is drawn (window.__graph).
const probe = typeof navigator !== 'undefined' && navigator.webdriver === true

const narrow = () => typeof matchMedia === 'function' && matchMedia('(max-width: 1099px)').matches

// The inspector's panel over the right of a wide canvas: clamp(320px, 22vw, 420px) in app.css. On a narrow
// screen it is a sheet at the bottom instead (State.inset).
const panelWidth = (open: boolean) =>
  open && !narrow() ? Math.min(420, Math.max(320, 0.22 * window.innerWidth)) : 0

const reducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

const ARROWS: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
}

// How far a press must move before it is a drag, in px.
const DRAG_FROM = 4

// How big each item's sphere is: a page by its links, a group by its pages against the biggest one drawn.
// Those of a small community, or of none, are smaller: the coloured ones lead.
function radiusOf(model: Model, colour: Uint8Array): Float32Array {
  const most = Math.max(1, ...model.items.map((it) => (it.kind === 'group' ? it.count : 0)))
  const size = model.mode === 'groups' ? 22 : 9
  return Float32Array.from(model.items, (it, i) => {
    const r =
      it.kind === 'group' ? 7 + size * Math.sqrt(it.count / most) : 4.2 * grow(model.degree[i] as number)
    return (colour[i] as number) >= COLOURS ? 0.66 * r : r
  })
}

// `before`: the picture there was, so that what stays goes from where it was (the cloud).
function sceneOf(model: Model, colour: Uint8Array, deep: boolean, before: Model | null): Scene {
  return {
    n: model.items.length,
    pages: model.pages,
    byGroups: model.mode === 'groups',
    group: new Uint8Array(model.items.map((it) => (it.kind === 'group' ? 1 : 0))),
    superseded: new Uint8Array(
      model.items.map((it) => (it.kind === 'page' && it.status === 'superseded' ? 1 : 0)),
    ),
    count: new Uint32Array(model.items.map((it) => (it.kind === 'group' ? it.count : 0))),
    degree: model.degree,
    edges: model.edges,
    colour,
    ...namesOf(model, deep),
    ...(deep
      ? {
          radius: radiusOf(model, colour),
          links: model.count,
          from: Int32Array.from(model.items, (it) => before?.index.get(keyOf(it)) ?? -1),
        }
      : {}),
  }
}

// The names the picture may write: the largest groups and the most linked pages first, at most 400.
function namesOf(model: Model, deep: boolean): { labelOf: Uint32Array; labelText: string[] } {
  const order: number[] = []
  // A group has a name whatever its links: without it, it is only a circle. The largest ones first.
  const weight = (i: number) => {
    const it = model.items[i] as Item
    return it.kind === 'group' ? it.count : (model.degree[i] as number)
  }
  for (let i = 0; i < model.items.length; i++)
    if (deep || model.items[i]?.kind === 'group' || (model.degree[i] as number) > 0) order.push(i)
  order.sort((a, b) => weight(b) - weight(a) || a - b)
  const top = order.slice(0, 400)
  return {
    labelOf: Uint32Array.from(top),
    labelText: top.map((i) => {
      const it = model.items[i] as Item
      // The cloud writes a name on one line, and cuts it itself.
      if (deep)
        return it.kind === 'page' ? it.title : it.loose ? T.graph.otherPages(it.prefix) : groupTitle(it)
      return shortName(
        it.kind === 'page' ? it.title : it.loose ? T.graph.otherPages(it.prefix) : groupName(it),
      )
    }),
  }
}

function GraphCanvas({
  deep,
  onDepth,
  model,
  communities,
  nodes,
  edges,
  shown,
  focus,
  hood,
  bridges,
  via,
  counts,
  focusSaid,
  selected,
  startKey,
  onSelect,
  panel,
  refit,
}: {
  // In three dimensions (cloud.ts), or flat (render.ts). Never changes in the life of a canvas.
  deep: boolean
  onDepth: (d: '3d' | 'flat') => void
  model: Model
  communities: Communities
  // What is drawn: the filters' and the communities shown.
  nodes: Uint8Array
  edges: Uint8Array
  shown: number
  focus: number
  hood: Map<number, number> | null
  bridges: [number, number][] | null
  // In focus: the neighbour each two-hop item is reached through.
  via: Map<number, number> | null
  counts: Map<string, number> | undefined
  // What the live region says when focus changes ("" out of focus).
  focusSaid: string
  selected: number
  startKey: string | null
  onSelect: (i: number) => void
  // The inspector's panel is open over the right of the canvas: Fit leaves it free.
  panel: boolean
  // Changes when what is drawn changes: the view fits it again.
  refit: string
}) {
  const g = T.graph
  const canvas = useRef<HTMLCanvasElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const tipBox = useRef<HTMLDivElement>(null)
  const worker = useRef<Worker | null>(null)
  // Without OffscreenCanvas the page paints, with the same painter.
  const local = useRef<{ renderer: Renderer; cloud: Cloud; ctx: CanvasRenderingContext2D } | null>(null)
  // The cloud: where each item was drawn in the picture on screen, [x, y, radius, nearness, …].
  const spots = useRef<Float32Array | null>(null)
  const layoutId = useRef(0)
  // Where each item is in the layout, as the worker last told it.
  const positions = useRef<Float32Array | null>(null)
  // What the pointer or the keys asked before any position was known: done once one is (review R3, R4).
  const later = useRef<(() => void)[]>([])
  const [ready, setReady] = useState(false)
  const [active, setActiveState] = useState(-1)
  // Where the keyboard is, also kept at once: a key pressed before the screen draws again (a fast typist,
  // a busy machine) walks on from there, not from where the last drawing left it.
  const activeNow = useRef(-1)
  const setActive = (i: number) => {
    activeNow.current = i
    setActiveState(i)
  }
  const [said, setSaid] = useState('')
  // The help for the keys and gestures: a button in the tools opens it; it never lies over the drawing unasked.
  const [keysOpen, setKeysOpen] = useState(false)
  useLayoutEffect(() => {
    if (!keysOpen) return
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Only the help closes: the inspector's own handler (on document) never hears this Escape.
      e.stopPropagation()
      setKeysOpen(false)
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [keysOpen])
  const anySuperseded = useMemo(
    () => model.items.some((it) => it.kind === 'page' && it.status === 'superseded'),
    [model],
  )
  // The item the tooltip names: under the pointer, or under the keyboard while the canvas has it.
  const [tip, setTip] = useState(-1)
  const tipNow = useRef(-1)
  const view = useRef<View>({ scale: 1, tx: 0, ty: 0 })
  // Whether the person lets the cloud turn, and whether the system asks for less motion (then nothing turns).
  const spin = graphSpin.value
  const [calm, setCalm] = useState(reducedMotion)
  // Asked for the whole picture (Fit, or what is drawn changed), and the panels that lie over it.
  const fitSeq = useRef(0)
  const blocks = useRef<number[]>([])
  // The keyboard is walking the cloud: it does not turn under it.
  const keys = useRef(false)
  // Once the person pans, zooms or drags a page, the view stays theirs until what is drawn changes.
  const auto = useRef(true)
  const hover = useRef(-1)
  const size = useRef({ w: 0, h: 0 })
  const frame = useRef(0)
  const draws = useRef(0)
  const painted = useRef(0)
  const seq = useRef(0)
  const frames = useRef(0)
  const frameMs = useRef(0)
  const settled = useRef(false)
  const marked = useRef({ ready: false, settled: false })
  const dpr = useRef(typeof window === 'undefined' ? 1 : window.devicePixelRatio || 1)
  // How much of the canvas a phone's inspector covers: the picture fits in the rest.
  const inset = useRef(0)
  // The controls over the picture: the bands they cover, from the canvas's edges (read from observers, never
  // asked for in the middle of a task, CA6).
  const tools = useRef<HTMLDivElement>(null)
  const band = useRef({ top: 0, bottom: 0, left: 0, right: 0 })
  // Measures the controls over the canvas again (they move when the panel opens).
  const measureBands = useRef<() => void>(() => {})
  // Whether any of the canvas is in sight: out of it nothing moves (review R7).
  const inSight = useRef(true)
  const role = useMemo(() => roles(model), [model])
  const hubList = useMemo(() => hubs(model, nodes, HUBS), [model, nodes])
  // In focus, the rings: a copy the pointer may move pages in.
  const rings = useMemo(
    () => (!deep && hood && focus >= 0 ? radial(model, hood, model.items.length) : null),
    [model, hood, focus],
  )
  const around = useMemo(
    () =>
      deep && hood && focus >= 0
        ? shells(model.items.length, hood, (i) => via?.get(i), radiusOf(model, communities.colour))
        : null,
    [model, hood, focus, via],
  )
  const hop = useMemo(() => {
    if (!hood) return null
    const h = new Int8Array(model.items.length).fill(-1)
    for (const [i, d] of hood) h[i] = d
    return h
  }, [model, hood])
  const bridgePairs = useMemo(() => (bridges?.length ? new Uint32Array(bridges.flat()) : null), [bridges])
  const latest = useRef({
    nodes,
    edges,
    focus,
    selected,
    active,
    rings,
    hop,
    hubList,
    bridgePairs,
    panel,
    around,
  })
  latest.current = { nodes, edges, focus, selected, active, rings, hop, hubList, bridgePairs, panel, around }
  // Where every item is, in the plane the arrow keys walk: the layout's, or, for the cloud, the picture on screen.
  const shownXY = () => {
    if (!deep) return latest.current.rings ?? positions.current
    const at = spots.current
    if (!at) return null
    const xy = new Float32Array(at.length / 2)
    for (let i = 0; i < xy.length / 2; i++) {
      xy[2 * i] = at[4 * i] as number
      xy[2 * i + 1] = at[4 * i + 1] as number
    }
    return xy
  }
  const known = () => (deep ? spots.current : (latest.current.rings ?? positions.current)) !== null

  const post = (m: ToWorker, transfer: Transferable[] = []) => {
    const l = local.current
    if (l && deep) {
      const now = performance.now()
      if (m.type === 'scene') l.cloud.setScene(m.scene)
      else if (m.type === 'state') {
        l.renderer.state = m.state
        l.cloud.setState(m.state, now)
      } else if (m.type === 'motion') l.cloud.setMotion(m)
      else if (m.type === 'touch') l.cloud.touch(m.held, now)
      else if (m.type === 'camera') l.cloud.camera(m.order, now)
      if (m.type !== 'layout') return paintHere()
    } else if (l) {
      if (m.type === 'scene') l.renderer.setScene(m.scene)
      else if (m.type === 'state') {
        l.renderer.state = m.state
        paintHere()
      }
      if (m.type === 'scene' || m.type === 'state') return
    }
    worker.current?.postMessage(m, transfer)
  }
  // Where an item is drawn on the canvas now, or null.
  const onScreen = (i: number): [number, number] | null => {
    if (deep) {
      const at = spots.current
      return at && i >= 0 && at[4 * i + 2] ? [at[4 * i] as number, at[4 * i + 1] as number] : null
    }
    const x = shownXY()
    if (!x || i < 0 || x.length <= 2 * i + 1) return null
    const v = view.current
    return [(x[2 * i] as number) * v.scale + v.tx, (x[2 * i + 1] as number) * v.scale + v.ty]
  }
  // The tooltip follows its item as the picture moves.
  const placeTip = () => {
    const el = tipBox.current
    const at = onScreen(tipNow.current)
    if (!el) return
    if (!at) {
      el.style.visibility = 'hidden'
      return
    }
    const w = size.current.w - (deep ? panelWidth(latest.current.panel) : 0)
    // Right of the item, or left of it near the right edge.
    const right = at[0] < w - 300
    const away = 14 + (deep ? Math.max(0, (spots.current?.[4 * tipNow.current + 2] ?? 0) - 2) : 0)
    el.style.visibility = 'visible'
    el.style.transform = right
      ? `translate(${Math.round(at[0] + away)}px, ${Math.round(at[1] - 18)}px)`
      : `translate(calc(${Math.round(at[0] - away)}px - 100%), ${Math.round(at[1] - 18)}px)`
  }
  const showTip = (i: number) => {
    if (tipNow.current === i) return
    tipNow.current = i
    setTip(i)
    // The cloud leaves out the name the page is showing.
    if (deep) sendState()
  }
  useLayoutEffect(placeTip, [tip])

  const drawn = (d: DrawnMessage | CloudMessage) => {
    const c = canvas.current
    // A picture of an older layout (a group left a moment ago) says nothing about this one.
    if (d.id !== layoutId.current) return
    view.current = d.view
    if (d.type === 'cloud') {
      spots.current = d.at
      setReady(true)
      if (c && !marked.current.settled) c.dataset.frames = String(++frames.current)
      if (c && probe) {
        c.dataset.yaw = d.yaw.toFixed(4)
        c.dataset.spinning = String(d.spinning)
        c.dataset.pulses = String(d.pulses)
        c.dataset.fps = String(d.fps ?? 0)
      }
    }
    if (later.current.length && known()) {
      const jobs = later.current
      later.current = []
      for (const job of jobs) job()
    }
    draws.current += 1
    placeTip()
    // The painter's time for this layout, up to its settled picture (CA5 reads it: CDP cannot slow a worker).
    if (!marked.current.settled) painted.current += d.ms
    if (!c) return
    c.dataset.draws = String(draws.current)
    // The last state sent and the one this picture shows: equal once the picture is up to date.
    c.dataset.drawnSeq = String(d.seq)
    c.dataset.scale = d.view.scale.toFixed(4)
    c.dataset.moving = String(d.moving)
    // The painting time of a picture while the layout moves, averaged over the last few (the timing test reads it).
    if (d.moving) {
      frameMs.current = frameMs.current ? 0.8 * frameMs.current + 0.2 * d.ms : d.ms
      c.dataset.frameMs = frameMs.current.toFixed(3)
    }
    if (d.counts) {
      c.dataset.counts = `${d.counts.lit},${d.counts.dim},${d.counts.lines}`
      c.dataset.named = `${d.counts.named ?? 0}`
    }
    if (d.active) c.dataset.active = `${d.active[0]},${d.active[1]}`
    else delete c.dataset.active
    if (d.selected) c.dataset.selected = `${d.selected[0]},${d.selected[1]}`
    else delete c.dataset.selected
    if (d.rings)
      c.dataset.rings = d.rings
        .map((r) => `${r.what}:${r.dashed ? 'dashed' : 'solid'}:${r.r}:${r.width}`)
        .join(' ')
    // Where the page's own copy of the positions puts the keyboard's page: the pointer works on it (review R2).
    const here = probe ? onScreen(latest.current.active) : null
    if (here) c.dataset.activeHere = `${Math.round(here[0])},${Math.round(here[1])}`
    else delete c.dataset.activeHere
    if (!marked.current.ready) {
      marked.current.ready = true
      performance.mark('graph:ready')
    }
    if (d.settled && !marked.current.settled) {
      marked.current.settled = true
      c.dataset.paintMs = painted.current.toFixed(1)
      performance.mark('graph:settled')
      c.dataset.settled = 'true'
    }
  }
  const wake = useRef<ReturnType<typeof setTimeout>>()
  const paintHere = () => {
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      const l = local.current
      const c = canvas.current
      const st = l?.renderer.state
      if (!l || !c || !st) return
      c.width = Math.round(st.width * st.dpr)
      c.height = Math.round(st.height * st.dpr)
      if (deep) {
        const now = performance.now()
        const d = l.cloud.paint(l.ctx, now)
        if (d) drawn({ ...d, type: 'cloud', id: layoutId.current })
        clearTimeout(wake.current)
        const at = l.cloud.wakeAt()
        if (l.cloud.animating(now)) paintHere()
        else if (at !== null && at > now) wake.current = setTimeout(paintHere, at - now + 1)
        return
      }
      const d = l.renderer.paint(l.ctx)
      if (d)
        drawn({
          ...d,
          type: 'drawn',
          id: layoutId.current,
          settled: settled.current,
          moving: !settled.current || moving.current,
        })
    })
  }
  // The layout is moving now (the page paints itself: it learns so from the positions).
  const moving = useRef(false)
  const motion = () =>
    post({
      type: 'motion',
      reduced: reducedMotion(),
      seen: document.visibilityState !== 'hidden' && inSight.current,
      spin: graphSpin.value,
    })
  // The person is at the cloud: it stops turning, and starts again a few seconds after. Moves of the pointer say so a
  // few times a second, not each time.
  const told = useRef({ at: 0, held: false })
  const touch = (always = false) => {
    if (!deep) return
    const held = fingers.current.size > 0 || hover.current >= 0 || keys.current
    const now = performance.now()
    if (!always && held === told.current.held && now - told.current.at < 250) return
    told.current = { at: now, held }
    post({ type: 'touch', held })
  }
  const order = (o: Order) => post({ type: 'camera', order: o })
  const sendState = () => {
    const s = latest.current
    seq.current += 1
    if (canvas.current) canvas.current.dataset.sentSeq = String(seq.current)
    const { w, h } = size.current
    const state: State = {
      width: w,
      height: h,
      dpr: dpr.current,
      palette: palette(deep),
      nodes: s.nodes,
      edges: s.edges,
      fit: s.nodes,
      autoFit: auto.current,
      view: view.current,
      active: s.active,
      selected: s.selected,
      focus: s.focus,
      hover: hover.current,
      hop: s.hop,
      xy: s.rings,
      bridges: s.bridgePairs,
      inset: inset.current,
      top: band.current.top,
      // The cloud keeps clear of each panel by itself (`blocks`): only the inspector takes a side whole.
      right: deep ? panelWidth(s.panel) : Math.max(band.current.right, panelWidth(s.panel)),
      bottom: band.current.bottom,
      left: band.current.left,
      ...(deep
        ? { shells: s.around, blocks: blocks.current, fitSeq: fitSeq.current, tip: tipNow.current }
        : {}),
      seq: seq.current,
      probe,
    }
    post({ type: 'state', state })
  }

  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const wk = new Worker(new URL('../../graph/worker.ts', import.meta.url), { type: 'module' })
    worker.current = wk
    wk.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data
      if (m.type === 'drawn' || m.type === 'cloud') return drawn(m)
      if (m.id !== layoutId.current) return
      if (deep) {
        if (m.ms !== undefined) c.dataset.layoutMs = String(Math.max(1, Math.round(m.ms)))
        const l = local.current
        if (l) {
          l.cloud.setPositions(m.xy, performance.now())
          paintHere()
        }
        return
      }
      frames.current += 1
      c.dataset.frames = String(frames.current)
      positions.current = m.xy
      moving.current = !m.done
      if (m.done && !settled.current) {
        settled.current = true
        if (m.ms !== undefined) c.dataset.layoutMs = String(Math.round(m.ms))
      }
      setReady(true)
      const l = local.current
      if (l) {
        l.renderer.layout = m.xy
        paintHere()
      }
    }
    // The canvas goes to the worker when the browser allows it; the page then never paints.
    if (typeof c.transferControlToOffscreen === 'function') {
      const off = c.transferControlToOffscreen()
      wk.postMessage({ type: 'canvas', canvas: off } satisfies ToWorker, [off])
    } else {
      const ctx = c.getContext('2d')
      const sheet = (w: number, h: number) =>
        Object.assign(document.createElement('canvas'), { width: w, height: h })
      if (ctx) {
        const l = { renderer: new Renderer(), cloud: new Cloud(sheet), ctx }
        local.current = l
        // As in the worker: what the browser threw away is painted again.
        l.cloud.onLost = () => paintHere()
        c.addEventListener('contextrestored', () => (deep ? l.cloud.forget() : paintHere()))
      }
    }
    motion()
    return () => {
      wk.terminate()
      cancelAnimationFrame(frame.current)
      clearTimeout(wake.current)
    }
  }, [])

  // A new scene and layout for each new set of items.
  const modelBefore = useRef<Model | null>(null)
  useEffect(() => {
    layoutId.current += 1
    positions.current = null
    spots.current = null
    later.current = []
    settled.current = false
    frames.current = 0
    marked.current.settled = false
    painted.current = 0
    auto.current = true
    drag.current = null
    setReady(false)
    setActive(-1)
    showTip(-1)
    const c = canvas.current
    if (c) {
      delete c.dataset.settled
      c.dataset.frames = '0'
    }
    post({ type: 'scene', scene: sceneOf(model, communities.colour, deep, modelBefore.current), deep })
    modelBefore.current = model
    post({
      type: 'layout',
      id: layoutId.current,
      n: model.items.length,
      edges: model.edges.slice(),
      weights: model.weights.slice(),
      role,
      seed: SEED,
      ...(deep
        ? { cloud: { radius: radiusOf(model, communities.colour), cluster: communities.of.slice() } }
        : {}),
    })
    sendState()
  }, [model])
  // The tab hidden or the canvas out of sight: nothing moves; seen again: it moves as before.
  useEffect(() => {
    const seen = () => {
      setCalm(reducedMotion())
      motion()
      sendState()
    }
    document.addEventListener('visibilitychange', seen)
    const sight =
      typeof IntersectionObserver === 'undefined' || !canvas.current
        ? null
        : new IntersectionObserver((entries) => {
            const now = entries.some((e) => e.isIntersecting)
            if (now === inSight.current) return
            inSight.current = now
            motion()
          })
    if (sight && canvas.current) sight.observe(canvas.current)
    // Less motion asked by the system, or another theme: the next picture follows at once (review R11).
    const less = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)')
    less?.addEventListener('change', seen)
    const themed = typeof MutationObserver === 'undefined' ? null : new MutationObserver(seen)
    themed?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'class'] })
    return () => {
      document.removeEventListener('visibilitychange', seen)
      sight?.disconnect()
      less?.removeEventListener('change', seen)
      themed?.disconnect()
    }
  }, [])

  // The size of the box, and a new picture when it changes. Read from the observer only: it reports after the
  // browser's own layout, so asking for the size never forces a layout in the middle of a task (CA6).
  useEffect(() => {
    const el = box.current
    if (!el) return
    const measure = (entries: ResizeObserverEntry[]) => {
      const rect = entries[entries.length - 1]?.contentRect
      if (!rect || (rect.width === size.current.w && rect.height === size.current.h)) return
      size.current = { w: rect.width, h: rect.height }
      sendState()
    }
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    // The bands kept free: under the controls over the top of the picture, over those at its bottom (the
    // zoom tools; on a narrow screen Graph | List too), and left of the communities panel.
    const t = tools.current
    const screen = el.closest('.graph-screen')
    const controls = [
      t,
      ...['.graph-strip', '.graph-over', '.graph-center'].map(
        (q) => screen?.querySelector<HTMLElement>(q) ?? null,
      ),
    ]
    const side = screen?.querySelector<HTMLElement>('.graph-communities') ?? null
    const bands = () => {
      const r = el.getBoundingClientRect()
      let top = 0
      let bottom = 0
      if (deep) {
        // The cloud is round: the panels at the corners take their corners, not a band of the picture. The strip along
        // the top takes its band.
        const strip = screen?.querySelector('.graph-strip')?.getBoundingClientRect()
        const over: number[] = []
        for (const x of [...controls, side]) {
          const b = x?.getBoundingClientRect()
          if (!b?.height || !b.width || x?.matches('.graph-strip')) continue
          // The communities opened on a narrow screen lie over the picture for as long as they are open.
          if (x === side && narrow() && b.height > 64) continue
          over.push(
            Math.round(b.left - r.left),
            Math.round(b.top - r.top),
            Math.round(b.width),
            Math.round(b.height),
          )
        }
        const now = {
          top: strip ? Math.max(0, Math.ceil(strip.bottom - r.top)) : 0,
          bottom: 0,
          left: 0,
          right: 0,
        }
        if (now.top === band.current.top && over.join() === blocks.current.join()) return
        band.current = now
        blocks.current = over
        sendState()
        return
      }
      for (const x of controls) {
        const b = x?.getBoundingClientRect()
        if (!b?.height) continue
        if (b.top + b.bottom < r.top + r.bottom) top = Math.max(top, Math.ceil(b.bottom - r.top) + BAND_GAP)
        else bottom = Math.max(bottom, Math.ceil(r.bottom - b.top) + BAND_GAP)
      }
      // The communities panel at the right: open on a wide screen, a column the picture is fitted left of;
      // folded, its head is one more control along the top (or, narrow, along the bottom). Opened on a narrow
      // screen it lies over the picture for as long as the person keeps it open.
      let right = 0
      const sb = side?.getBoundingClientRect()
      if (sb?.width && r.right - sb.right < r.width * 0.5) {
        const above = sb.top + sb.bottom < r.top + r.bottom
        // Folded because the inspector opened: the column stays reserved, so opening it moves nothing.
        if (sb.height > 64 || screen?.querySelector('.graph-inspector[data-open]')) {
          if (!narrow()) right = Math.ceil(r.right - sb.left) + BAND_GAP
        } else if (above) top = Math.max(top, Math.ceil(sb.bottom - r.top) + BAND_GAP)
        else bottom = Math.max(bottom, Math.ceil(r.bottom - sb.top) + BAND_GAP)
      }
      const now = { top, bottom, left: 0, right }
      const was = band.current
      if (
        now.top === was.top &&
        now.bottom === was.bottom &&
        now.left === was.left &&
        now.right === was.right
      )
        return
      band.current = now
      sendState()
    }
    measureBands.current = bands
    const tro = new ResizeObserver(bands)
    // The box too: a new size of the window moves the controls at its bottom.
    for (const x of [el, ...controls, side]) if (x) tro.observe(x)
    return () => {
      ro.disconnect()
      tro.disconnect()
    }
  }, [])

  // The pixel ratio changes when the window moves to another screen or the page is zoomed: paint sharp again.
  useEffect(() => {
    let mq: MediaQueryList | null = null
    const watch = () => {
      dpr.current = window.devicePixelRatio || 1
      mq?.removeEventListener('change', changed)
      mq = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${dpr.current}dppx)`) : null
      mq?.addEventListener('change', changed)
    }
    const changed = () => {
      watch()
      sendState()
    }
    watch()
    return () => mq?.removeEventListener('change', changed)
  }, [])

  // The live region says where focus is now, never a page from before.
  useEffect(() => {
    setSaid(focusSaid)
    if (focusSaid) setActive(-1)
  }, [focusSaid])

  // On a narrow screen the inspector rises from the bottom over the picture: the picture fits above it (and
  // follows the sheet as it grows), and a page picked under it is moved above it.
  useLayoutEffect(() => {
    const sheet = selected >= 0 && narrow() ? document.querySelector('.graph-inspector:not(.empty)') : null
    const c = canvas.current
    if (!sheet || !c) {
      if (inset.current) {
        inset.current = 0
        sendState()
      }
      return
    }
    const place = () => {
      const top = sheet.getBoundingClientRect().top
      const rect = c.getBoundingClientRect()
      inset.current = Math.max(0, Math.min(rect.height, rect.bottom - top))
      const at = onScreen(selected)
      if (!deep && !auto.current && at) {
        const [sx, sy] = at
        const v = view.current
        const bottom = rect.height - inset.current
        if (sy < 24 || sy > bottom - 24 || sx < 24 || sx > rect.width - 24)
          view.current = { ...v, tx: v.tx + (rect.width / 2 - sx), ty: v.ty + (bottom / 2 - sy) }
      }
      sendState()
    }
    place()
    const ro = new ResizeObserver(place)
    ro.observe(sheet)
    return () => ro.disconnect()
  }, [selected, focus, ready])

  useEffect(() => {
    auto.current = true
    fitSeq.current += 1
  }, [refit])
  // Opening or folding the panel never moves a settled picture (D9): the view stays as it is drawn; Fit then
  // fits it in what the panel leaves.
  const panelOnce = useRef(panel)
  // The cloud's camera goes to what is picked, and comes back when it is let go: only a panel opened on its own finds the
  // picture where it was. Said before the browser lays the panel out: its new size sends a state of its own.
  const pickedOnce = useRef(selected)
  useLayoutEffect(() => {
    if (!deep) return
    const toggled = panelOnce.current !== panel
    panelOnce.current = panel
    const picking = selected >= 0 || pickedOnce.current >= 0
    pickedOnce.current = selected
    if (!toggled) return
    if (!picking) auto.current = false
    requestAnimationFrame(() => measureBands.current())
    sendState()
  }, [panel, selected])
  useEffect(() => {
    if (deep) return
    const toggled = panelOnce.current !== panel
    panelOnce.current = panel
    if (toggled && settled.current) auto.current = false
    // The communities panel moves with the inspector: the band it covers moves too.
    if (toggled) requestAnimationFrame(() => measureBands.current())
    // A page picked is brought into the part the panel leaves, whether or not Fit was on (review A4).
    const moved = panel && bringIntoView(latest.current.selected, true)
    if (toggled || moved) sendState()
  }, [panel, selected])
  useEffect(sendState, [nodes, edges, focus, selected, active, refit, rings, around, hop, bridgePairs])
  useEffect(motion, [spin])
  // A hidden item is not named.
  useEffect(() => {
    if (tipNow.current >= 0 && !nodes[tipNow.current]) showTip(-1)
  }, [nodes])

  // For a test driving the browser: where each item is drawn, what it is and whether it is shown.
  useEffect(() => {
    if (!probe) return
    const w = window as unknown as { __graph?: unknown }
    w.__graph = {
      items: () =>
        model.items.map((it, i) => {
          const at = onScreen(i)
          return {
            key: keyOf(it),
            x: at?.[0] ?? Number.NaN,
            y: at?.[1] ?? Number.NaN,
            role: role[i],
            community: communities.of[i],
            colour: communities.colour[i],
            shown: latest.current.nodes[i] === 1,
            r: spots.current?.[4 * i + 2],
            near3d: spots.current?.[4 * i + 3],
            near: linksOf(model, i).map((l) => l.index),
          }
        }),
    }
    return () => {
      delete w.__graph
    }
  }, [model, communities, role])

  // The wheel zooms around the pointer; it must be able to stop the page from scrolling.
  useEffect(() => {
    const c = canvas.current
    if (!c) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const rect = c.getBoundingClientRect()
      zoom(Math.exp(-e.deltaY * 0.002), e.clientX - rect.left, e.clientY - rect.top)
    }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  const zoom = (k: number, cx = size.current.w / 2, cy = size.current.h / 2) => {
    if (deep) {
      auto.current = false
      touch(true)
      order({ op: 'zoom', k, x: cx, y: cy })
      sendState()
      return
    }
    const v = view.current
    const scale = Math.min(12, Math.max(0.02, v.scale * k))
    const real = scale / v.scale
    view.current = { scale, tx: cx - (cx - v.tx) * real, ty: cy - (cy - v.ty) * real }
    auto.current = false
    sendState()
  }
  const fitAll = () => {
    auto.current = true
    fitSeq.current += 1
    sendState()
  }
  const toWorld = (sx: number, sy: number) => {
    const v = view.current
    return [(sx - v.tx) / v.scale, (sy - v.ty) / v.scale] as const
  }
  // How near the pointer must be to pick an item: a little more than a dot (or, by groups, a group's box).
  const reach = () => (model.mode === 'groups' ? 30 : NODE_R * 2 + 6) / view.current.scale
  const describe = (i: number) => {
    const it = model.items[i]
    if (!it) return ''
    return it.kind === 'group'
      ? g.onGroup(groupName(it), counts?.get(countKey(it)) ?? it.count)
      : g.onPage(
          it.title,
          T.wiki.types[it.type] ?? it.type,
          T.wiki.statuses[it.status] ?? it.status,
          linksOf(model, i).length,
        )
  }
  const moveTo = (i: number) => {
    setActive(i)
    setSaid(describe(i))
    if (hover.current < 0) showTip(i)
    if (bringIntoView(i, true)) sendState()
  }
  // Keeps item i in the part of the canvas the panels and the controls leave (review A1, R2-4): when it sticks
  // out, the view moves by that much only. `always`: even while Fit is on.
  const bringIntoView = (i: number, always: boolean) => {
    if (deep) {
      order({ op: 'see', i })
      return false
    }
    const at = onScreen(i)
    if (!at || (!always && auto.current)) return false
    const { w, h } = size.current
    const move = keepInView({
      sx: at[0],
      sy: at[1],
      hw: 16,
      hh: 16,
      left: 0,
      top: band.current.top,
      right: w - Math.max(band.current.right, panelWidth(latest.current.panel)),
      bottom: h - Math.max(band.current.bottom, inset.current),
    })
    if (!move) return false
    const v = view.current
    view.current = { ...v, tx: v.tx + move.dx, ty: v.ty + move.dy }
    auto.current = false
    return true
  }
  // Where the keyboard starts: what is selected, the page in focus, where it was, or the biggest hub.
  const start = () => {
    const s = latest.current
    if (s.selected >= 0 && s.nodes[s.selected]) return s.selected
    if (s.focus >= 0) return s.focus
    const back = startKey ? (model.index.get(startKey) ?? -1) : -1
    if (back >= 0 && s.nodes[back]) return back
    if (s.hubList.length) return s.hubList[0] as number
    const x = shownXY()
    if (!x) return -1
    const [cx, cy] = deep
      ? [size.current.w / 2, size.current.h / 2]
      : toWorld(size.current.w / 2, size.current.h / 2)
    return hit(x, s.nodes, cx, cy, Number.POSITIVE_INFINITY)
  }

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Shift') {
      keys.current = true
      touch(true)
    }
    const x = shownXY()
    if (!x) {
      if (ARROWS[e.key] || e.key === 'Enter' || e.key === ' ' || e.key === 'Home') {
        e.preventDefault()
        later.current.push(() => onKey(e))
      }
      return
    }
    const now = activeNow.current
    const here = now >= 0 && nodes[now] ? now : -1
    const dir = ARROWS[e.key]
    if (dir) {
      e.preventDefault()
      moveTo(here >= 0 ? step(model, x, nodes, here, dir) : start())
      return
    }
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      // Only what is drawn opens: a page hidden by a filter meanwhile is not the one under the keyboard.
      const i = here >= 0 ? here : start()
      if (i >= 0 && nodes[i]) {
        setActive(i)
        onSelect(i)
        setSaid(g.inspectorOpen)
      }
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      const first = nodes.indexOf(1)
      if (first >= 0) moveTo(first)
      return
    }
    if (e.key === '+' || e.key === '=') zoom(1.25)
    else if (e.key === '-') zoom(0.8)
    else if (e.key === '0') fitAll()
  }

  // A press on a page and a move drags that page: it follows the pointer and its neighbours follow it (in
  // focus, only it moves); let go, the layout takes it back. A press elsewhere and a move moves the picture.
  // A press and release without a move picks the page under it. Two fingers move and pinch the picture.
  const fingers = useRef(new Map<number, { x: number; y: number }>())
  const pinch = useRef<{ d: number; x: number; y: number; view: View } | null>(null)
  const twoFingers = () => {
    const [a, b] = [...fingers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]
    return { d: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
  }
  const drag = useRef<{
    x: number
    y: number
    tx: number
    ty: number
    // The item held (−1: the picture), and where the pointer took it from its middle.
    item: number
    dx: number
    dy: number
    moved: boolean
  } | null>(null)
  const onCanvas = (e: PointerEvent) => {
    const rect = (canvas.current as HTMLCanvasElement).getBoundingClientRect()
    return [e.clientX - rect.left, e.clientY - rect.top] as const
  }
  const itemAt = (sx: number, sy: number) => {
    // In the picture on screen, the sphere under the pointer that is in front of the others.
    if (deep) return spots.current ? pickAt(spots.current, sx, sy, coarse() ? 14 : 6) : -1
    const x = shownXY()
    if (!x) return -1
    const [wx, wy] = toWorld(sx, sy)
    return hit(x, latest.current.nodes, wx, wy, reach())
  }
  // The cloud: one finger (or the button held) turns it, two fingers move and zoom it, and a press without a move picks
  // what was under it when it came down: the cloud may have turned since.
  const turn = useRef<{ x: number; y: number; vx: number; vy: number; at: number } | null>(null)
  const cloudDown = (e: PointerEvent, fx: number, fy: number) => {
    keys.current = false
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    if (fingers.current.size === 2) {
      pinch.current = { ...twoFingers(), view: view.current }
      if (drag.current) drag.current.moved = true
    } else {
      drag.current = { x: fx, y: fy, tx: 0, ty: 0, item: itemAt(fx, fy), dx: 0, dy: 0, moved: false }
      turn.current = { x: fx, y: fy, vx: 0, vy: 0, at: performance.now() }
    }
    touch(true)
  }
  const cloudMove = (e: PointerEvent, fx: number, fy: number) => {
    const p = pinch.current
    if (p && fingers.current.size >= 2) {
      const now = twoFingers()
      auto.current = false
      order({ op: 'pan', dx: now.x - p.x, dy: now.y - p.y })
      order({ op: 'zoom', k: now.d / p.d, x: now.x, y: now.y })
      pinch.current = { ...now, view: view.current }
      sendState()
      return
    }
    const d = drag.current
    const t = turn.current
    if (!d || !t) {
      // Only passing over it.
      const i = itemAt(fx, fy)
      if (i !== hover.current) {
        point(i)
        sendState()
      }
      touch()
      return
    }
    if (!d.moved && Math.hypot(fx - d.x, fy - d.y) < DRAG_FROM) return
    if (!d.moved) {
      d.moved = true
      if (hover.current >= 0) point(-1)
      if (canvas.current) canvas.current.dataset.turning = ''
    }
    const now = performance.now()
    const dx = fx - t.x
    const dy = fy - t.y
    const dt = Math.max(1, now - t.at)
    turn.current = {
      x: fx,
      y: fy,
      vx: 0.6 * t.vx + (0.4 * 1000 * dx) / dt,
      vy: 0.6 * t.vy + (0.4 * 1000 * dy) / dt,
      at: now,
    }
    if (e.shiftKey) {
      auto.current = false
      order({ op: 'pan', dx, dy })
    } else order({ op: 'turn', dx, dy })
    sendState()
  }
  // `lost`: the browser took the pointer away; nothing was picked.
  const cloudUp = (e: PointerEvent, lost = false) => {
    fingers.current.delete(e.pointerId)
    if (canvas.current) delete canvas.current.dataset.turning
    if (pinch.current) {
      if (fingers.current.size < 2) pinch.current = null
      drag.current = null
      touch(true)
      return
    }
    const d = drag.current
    const t = turn.current
    drag.current = null
    turn.current = null
    if (d && !lost && !d.moved) {
      const [sx, sy] = [d.x, d.y]
      if (!known()) later.current.push(() => pick(itemAt(sx, sy)))
      else pick(d.item)
      // The node goes to the middle, named there: it is no longer the one under the pointer.
      if (d.item >= 0) point(-1)
    } else if (d?.moved && t && !lost && !e.shiftKey && performance.now() - t.at < 60)
      order({ op: 'throw', vx: t.vx, vy: t.vy })
    touch(true)
  }
  const pick = (i: number) => {
    if (i < 0 || !latest.current.nodes[i]) return
    setActive(i)
    onSelect(i)
  }
  // The keyboard is on the canvas: the node it is on is named. The cloud names a node picked with the pointer itself.
  const walking = () => document.activeElement === canvas.current && (!deep || keys.current)
  // Item i is under the pointer (−1: none): its name shows, or the keyboard's.
  const point = (i: number) => {
    hover.current = i
    const c = canvas.current
    if (c) {
      if (i >= 0) c.dataset.hover = ''
      else delete c.dataset.hover
    }
    showTip(i >= 0 ? i : walking() ? activeNow.current : -1)
  }
  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || !canvas.current) return
    const [fx, fy] = onCanvas(e)
    fingers.current.set(e.pointerId, { x: fx, y: fy })
    if (deep) return cloudDown(e, fx, fy)
    if (fingers.current.size === 2) {
      // A page held goes back to the layout: two fingers move the picture.
      if (drag.current && drag.current.item >= 0 && drag.current.moved) letGo()
      pinch.current = { ...twoFingers(), view: view.current }
      if (drag.current) drag.current.moved = true
      return
    }
    const item = itemAt(fx, fy)
    const at = item >= 0 ? onScreen(item) : null
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      tx: view.current.tx,
      ty: view.current.ty,
      item,
      dx: at ? fx - at[0] : 0,
      dy: at ? fy - at[1] : 0,
      moved: false,
    }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const letGo = () => {
    const d = drag.current
    if (!d || d.item < 0 || !d.moved || latest.current.rings) return
    post({ type: 'hold', id: layoutId.current, i: -1, x: 0, y: 0 })
  }
  const onPointerMove = (e: PointerEvent) => {
    if (fingers.current.has(e.pointerId) && canvas.current) {
      const [fx, fy] = onCanvas(e)
      fingers.current.set(e.pointerId, { x: fx, y: fy })
    }
    if (deep) {
      if (canvas.current) cloudMove(e, ...onCanvas(e))
      return
    }
    const p = pinch.current
    if (p && fingers.current.size >= 2) {
      const now = twoFingers()
      const scale = Math.min(12, Math.max(0.02, (p.view.scale * now.d) / p.d))
      // The spot under the fingers' middle when they came down stays under their middle now.
      const wx = (p.x - p.view.tx) / p.view.scale
      const wy = (p.y - p.view.ty) / p.view.scale
      view.current = { scale, tx: now.x - wx * scale, ty: now.y - wy * scale }
      auto.current = false
      sendState()
      return
    }
    const d = drag.current
    if (d) {
      const dx = e.clientX - d.x
      const dy = e.clientY - d.y
      if (!d.moved && Math.hypot(dx, dy) < DRAG_FROM) return
      if (!d.moved) {
        // From here the view is the person's: the painter stops fitting it as the layout moves.
        d.moved = true
        auto.current = false
        sendState()
      }
      if (d.item < 0) {
        view.current = { ...view.current, tx: d.tx + dx, ty: d.ty + dy }
        sendState()
        return
      }
      const [sx, sy] = onCanvas(e)
      const [wx, wy] = toWorld(sx - d.dx, sy - d.dy)
      const r = latest.current.rings
      if (r) {
        // In focus the rings are still: only the page held moves.
        r[2 * d.item] = wx
        r[2 * d.item + 1] = wy
        sendState()
      } else {
        // The page's own copy moves at once, so the tooltip and the keys follow before the next positions.
        const x = positions.current
        if (x && x.length > 2 * d.item + 1) {
          x[2 * d.item] = wx
          x[2 * d.item + 1] = wy
        }
        post({ type: 'hold', id: layoutId.current, i: d.item, x: wx, y: wy })
        // An unchanged state still asks the worker for a frame where it paints itself.
        if (local.current) sendState()
      }
      if (hover.current !== d.item) {
        hover.current = d.item
        sendState()
      }
      showTip(d.item)
      placeTip()
      return
    }
    const [sx, sy] = onCanvas(e)
    const i = itemAt(sx, sy)
    if (i !== hover.current) {
      point(i)
      sendState()
    }
  }
  const onPointerUp = (e: PointerEvent) => {
    if (deep) return cloudUp(e)
    fingers.current.delete(e.pointerId)
    if (pinch.current) {
      if (fingers.current.size < 2) pinch.current = null
      drag.current = null
      return
    }
    const d = drag.current
    drag.current = null
    if (!d || !canvas.current) return
    if (d.moved) {
      if (d.item >= 0) {
        drag.current = d
        letGo()
        drag.current = null
      }
      return
    }
    const [sx, sy] = onCanvas(e)
    if (!known()) later.current.push(() => pick(itemAt(sx, sy)))
    else pick(itemAt(sx, sy))
  }
  const tipItem = tip >= 0 ? model.items[tip] : undefined
  const help = deep ? (coarse() ? g.cloudTouchHelp : g.cloudHelp) : coarse() ? g.touchHelp : g.canvasHelp

  return (
    <section class="graph-section" aria-label={g.graphView}>
      <div class="graph-stage">
        <div class={`graph-box${deep ? ' deep' : ''}`} ref={box} data-scroll-x>
          <div class="graph-tools" ref={tools}>
            <fieldset class="toggle graph-depth">
              <legend class="sr-only">{g.depth}</legend>
              {(['3d', 'flat'] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  class="button quiet"
                  aria-pressed={graphDepth.value === d ? 'true' : 'false'}
                  onClick={() => onDepth(d)}
                >
                  {d === '3d' ? g.depth3d : g.depthFlat}
                </button>
              ))}
            </fieldset>
            {deep && !calm ? (
              <button
                type="button"
                class="tool"
                onClick={() => setGraphSpin(!spin)}
                aria-label={spin ? g.spinStop : g.spinStart}
                title={spin ? g.spinStop : g.spinStart}
              >
                <Icon name={spin ? 'pause' : 'play'} />
              </button>
            ) : null}
            <button
              type="button"
              class="tool"
              onClick={fitAll}
              aria-label={g.fitAll}
              title={`${g.fitAll} (0)`}
              aria-keyshortcuts="0"
            >
              <Icon name="fit" />
            </button>
            <button
              type="button"
              class="tool"
              onClick={() => zoom(1.25)}
              aria-label={g.zoomIn}
              title={`${g.zoomIn} (+)`}
              aria-keyshortcuts="+"
            >
              <Icon name="zoomIn" />
            </button>
            <button
              type="button"
              class="tool"
              onClick={() => zoom(0.8)}
              aria-label={g.zoomOut}
              title={`${g.zoomOut} (−)`}
              aria-keyshortcuts="-"
            >
              <Icon name="zoomOut" />
            </button>
            <button
              type="button"
              class="tool"
              onClick={() => setKeysOpen((o) => !o)}
              aria-label={g.keysHelp}
              title={g.keysHelp}
              aria-expanded={keysOpen ? 'true' : 'false'}
              aria-controls="graph-keys"
            >
              <Icon name="help" />
            </button>
            {anySuperseded ? (
              <span class="graph-mark">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <circle cx="7" cy="7" r="5" fill="currentColor" opacity="0.45" />
                  <path d="M2 12L12 2" stroke="currentColor" stroke-width="1.5" />
                </svg>
                {g.legendSuperseded}
              </span>
            ) : null}
          </div>
          <p id="graph-keys" class="graph-keys" hidden={!keysOpen}>
            {help}
          </p>
          {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: "application" makes a screen reader hand the arrow keys to the canvas, which walks the graph with them */}
          <canvas
            ref={canvas}
            class="graph-canvas"
            tabIndex={0}
            role="application"
            aria-roledescription={g.canvasRole}
            aria-label={g.canvasLabel(shown)}
            aria-describedby="graph-help"
            data-items={shown}
            onKeyDown={onKey}
            onFocus={(e) => {
              // Reached by the keyboard, not by a click.
              keys.current = (e.currentTarget as HTMLElement).matches(':focus-visible')
              touch(true)
              const begin = () => {
                if (activeNow.current >= 0) {
                  if (hover.current < 0) showTip(activeNow.current)
                  return
                }
                const i = start()
                if (i >= 0) {
                  setActive(i)
                  setSaid(describe(i))
                  if (hover.current < 0) showTip(i)
                }
              }
              if (known() || latest.current.hubList.length) begin()
              else later.current.push(begin)
            }}
            onBlur={() => {
              keys.current = false
              touch(true)
              if (hover.current < 0) showTip(-1)
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={(e) => {
              if (deep) return cloudUp(e, true)
              fingers.current.delete(e.pointerId)
              pinch.current = null
              letGo()
              drag.current = null
            }}
            onPointerLeave={() => {
              if (drag.current) return
              if (hover.current >= 0) {
                hover.current = -1
                const c = canvas.current
                if (c) delete c.dataset.hover
                showTip(walking() ? activeNow.current : -1)
                sendState()
              }
              touch(true)
            }}
          />
          {/* The name of the item under the pointer (or the keyboard), near it: the words the canvas leaves out.
              The live region says the same to a screen reader. */}
          <div
            class="graph-tip"
            ref={tipBox}
            aria-hidden="true"
            hidden={!tipItem}
            data-key={tipItem ? keyOf(tipItem) : undefined}
          >
            {tipItem?.kind === 'page' ? (
              <>
                <span class="tip-title">{short(tipItem.title, LONG_TITLE)}</span>
                <span class="tip-sub">{tipItem.address}</span>
              </>
            ) : tipItem?.kind === 'group' ? (
              <>
                <span class="tip-title">
                  {groupName(tipItem, counts?.get(countKey(tipItem)) ?? tipItem.count)}
                </span>
                <span class="tip-sub">{g.groupPages(counts?.get(countKey(tipItem)) ?? tipItem.count)}</span>
              </>
            ) : null}
          </div>
          {ready ? null : <CanvasSkeleton wait />}
        </div>
      </div>
      <p id="graph-help" class="sr-only">
        {help}
      </p>
      <p class="sr-only" aria-live="polite">
        {said}
      </p>
    </section>
  )
}
