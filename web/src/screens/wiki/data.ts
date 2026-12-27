// What the wiki screens read (spec B2 through v1), as shared resources: a change to the wiki (an edit, the
// live feed's wiki.changed) reloads everything under `brain:<slug>:wiki`.
import { type Signal, signal } from '@preact/signals'
import { api } from '../../api/index.ts'
import { forget, invalidate, type Resource, resource } from '../../api/resource.ts'
import type { Answer } from '../../graph/model.ts'
import type { MentionState } from '../../lib/markdown.ts'
import type { Source } from '../../lib/wiki.ts'

export type WikiPage = {
  id: string
  address: string
  type: string
  title: string
  summary: string
  body: string
  tags: string[]
  status: string
  supersededBy: string | null
  // Spec learning-memory A3 (older servers do not send it).
  protected?: boolean
  revision: number
  createdAt: string
  updatedAt: string
}
export type LinkView = {
  kind: string
  address: string
  pageId: string | null
  title: string | null
  state: MentionState
}
export type LastChange = { revision: number; authorId: string; authorName: string; at: string }
export type SourceView =
  | { entryId: string; title: string | null; state: 'active' | 'forgotten' | 'purged' }
  | { url: string; title: string | null }
export type PageCorrection = {
  id: string
  title: string
  appliesTo: string | null
  author: { id: string; name: string }
  createdAt: string
}
export type Reading = {
  page: WikiPage
  redirectedFrom?: string
  notice?: string
  links: { out: LinkView[]; in: LinkView[]; inLeft?: number }
  sources: SourceView[]
  lastChange?: LastChange | null
  // The corrections in force about it («Something wrong here?»).
  corrections?: PageCorrection[]
  // Its revisions, read with the page (one read of the page per visit, not two).
  history?: RevisionSummary[]
}
export type RevisionSummary = {
  revision: number
  address: string
  title: string
  status: string
  kind: string
  change?: string
  restoredFrom?: number | null
  reason?: string | null
  authorId: string
  authorName: string
  createdAt: string
}
export type FullRevision = RevisionSummary & {
  type: string
  summary: string
  body: string
  tags: string[]
  sources: Source[]
  links: { kind: string; to: string }[]
}
export type Decision = {
  address: string
  title: string
  summary: string
  status: string
  createdAt: string
  updatedAt: string
}
export type LogLine = {
  id: string
  at: string
  actorId: string
  actorName: string
  kind: string
  proposalId: string | null
  summary: string
  reason?: string | null
  pages: string[]
  // The first of them that are still there, as they are now.
  named?: { address: string; title: string }[]
  // Written directly by a key with the permission (kind "write", v0.6): the key's name; and a cleanup.
  keyName?: string | null
  maintenance?: boolean
  // The change it tells of, for whoever may read it, and whether they can undo it now (older servers do not say it).
  change?: string | null
  undoable?: boolean
  // The Sleep it is of, for the curators; and whether it is the line of that change itself, and not of its undo by hand.
  sleep?: string | null
  own?: boolean
}
export type Listing<T> = { items: T[]; next: string | null; total: number }
export type TrailLine = {
  id: number
  at: string
  kind: string
  account: { id: string; name: string }
  credential: { kind: string; name: string }
}
export type Entry = {
  id: string
  type: string
  title: string
  content: string
  tags: string[]
  state: string
  createdAt: string
}
export type Changed = {
  revised: { pageId: string; address: string; revision: number }[]
  page: Reading | null
}

const key = (slug: string, rest: string) => `brain:${slug}:wiki:${rest}`

// What a wiki holds, by its areas (the first part of each address), the largest first: the 200 largest and how much is
// left, whatever its size (spec rsc-brain-wiki-library).
export type MapArea = {
  area: string
  title: string | null
  count: number
  types: string[]
  byType: Record<string, number>
  updatedAt: string
}
export type TopAreas = {
  intro: string
  count: number
  changedToday: number
  byType: Record<string, number>
  areas: MapArea[]
  areasLeft: { areas: number; pages: number }
  // When some are left: the ones of all of them that changed last.
  recent?: MapArea[]
  loose: { count: number; byType: Record<string, number>; updatedAt: string | null }
}
// Apart from the rest of the wiki: the library asks for each part again at its own pace (live/library.ts), and not for all of
// them at every change.
const shelf = (slug: string, rest: string) => `brain:${slug}:library:${rest}`
// Today is the person's own.
const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
export const topAreasResource = (slug: string) =>
  resource(shelf(slug, 'areas'), () =>
    api.call<TopAreas>('wikiMap', { path: { slug }, query: { areas: 'top', tz: zone } }),
  )
export const allAreasResource = (slug: string) =>
  resource(shelf(slug, 'areas:all'), () =>
    api.call<TopAreas>('wikiMap', { path: { slug }, query: { areas: 'all', tz: zone } }),
  )

const FEW = 6
const LATEST = 8
export const latestResource = (slug: string) =>
  resource(shelf(slug, 'latest'), () =>
    api.call<Listing<LogLine>>('wikiLog', { path: { slug }, query: { limit: LATEST } }),
  )
export const linkedResource = (slug: string) =>
  resource(shelf(slug, 'linked'), () =>
    api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: { sort: '-in', limit: FEW } }),
  )
// What changed last of the pages themselves, for a wiki whose log does not tell it.
export const changedResource = (slug: string) =>
  resource(shelf(slug, 'changed'), () =>
    api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: { sort: '-updatedAt', limit: LATEST } }),
  )
// Every page of a wiki small enough to show them all (lib/library.ts, WHOLE).
export const everyPageResource = (slug: string) =>
  resource(shelf(slug, 'every'), () =>
    api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: { sort: 'title', limit: 200 } }),
  )
export const samplePagesResource = (slug: string) =>
  resource(shelf(slug, 'sample'), () =>
    api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: { sort: 'title', limit: 8 } }),
  )

// The first part of a list of the pages, and how it spreads. They come together the first time; after it each is asked for at
// its own pace (live/library.ts), so what it spreads into is kept apart from the rows, with an order of its own: neither puts
// back what the other brought, whichever answers last. A list nobody waits for any more is given up.
type Listed = Listing<PageRow> & { facets?: PageFacets }
type Spread = { now: Signal<PageFacets | undefined>; asked: number; came: number }
type Shelved = { slug: string; query: Record<string, string>; spread: Spread }
const shelved = new WeakMap<Resource<unknown>, Shelved>()
const lightly = new Set<string>()
const asking = new Map<string, Set<AbortController>>()

const askPart = async (k: string, slug: string, query: Record<string, string>): Promise<Listed> => {
  const stop = new AbortController()
  const all = asking.get(k) ?? new Set()
  asking.set(k, all.add(stop))
  try {
    return await api.call<Listed>('wikiPages', { path: { slug }, query, signal: stop.signal })
  } finally {
    all.delete(stop)
    if (!all.size) asking.delete(k)
  }
}
// Asks with the counts, and keeps them unless some asked for later came before.
const askSpread = async (k: string, { slug, query, spread }: Shelved, limit?: string): Promise<Listed> => {
  const mine = ++spread.asked
  const a = await askPart(k, slug, limit ? { ...query, limit } : query)
  if (mine > spread.came) {
    spread.came = mine
    spread.now.value = a.facets
  }
  return a
}

export const listedResource = (slug: string, query: Record<string, string>): Resource<Listed> => {
  const k = shelf(slug, `list:${new URLSearchParams(query).toString()}`)
  const its: Shelved = { slug, query, spread: { now: signal(undefined), asked: 0, came: 0 } }
  const r = resource<Listed>(k, () => {
    const { facets: _, ...rows } = query
    return lightly.delete(k) ? askPart(k, slug, rows) : askSpread(k, its)
  })
  if (!shelved.has(r)) shelved.set(r, its)
  return r
}
export const spreadOf = (r: Resource<unknown>): Signal<PageFacets | undefined> =>
  (shelved.get(r) as Shelved).spread.now
// Each says whether it was answered.
export const askRows = async (r: Resource<unknown>): Promise<boolean> => {
  // Only its rows, when how it spreads is known.
  if (r.data.peek() !== undefined && spreadOf(r).peek()) lightly.add(r.key)
  await r.reload()
  return !r.error.value
}
export const askCounts = (r: Resource<unknown>): Promise<boolean> =>
  askSpread(r.key, shelved.get(r) as Shelved, '1').then(
    () => true,
    () => false,
  )
export const dropList = (r: Resource<unknown>): void => {
  for (const stop of asking.get(r.key) ?? []) stop.abort()
  forget(r.key)
}
// When a page changed last, without reading it (reading is said in «Who read this»); null when it is not at that address.
export const changedAt = async (slug: string, address: string): Promise<string | null> => {
  const a = await api.call<Listing<PageRow>>('wikiPages', {
    path: { slug },
    query: { prefix: address, limit: 1 },
  })
  return a.items[0]?.address === address ? a.items[0].updatedAt : null
}

// The page with its history: one request, so one visit is one read in «Who read this».
export const pageResource = (slug: string, address: string) =>
  resource(key(slug, `page:${address}`), () =>
    api.call<Reading>('page', { path: { slug, address }, query: { include: 'history' } }),
  )

// The page as a change left it, at once (its history follows when the page is read again).
export function pageChanged(slug: string, reading: Reading): void {
  const r = pageResource(slug, reading.page.address)
  // An answer to a change that left some links out: the ones on screen stay until the page is read again.
  const left = reading.links.inLeft ? r.data.value?.links.in : undefined
  if (left) reading = { ...reading, links: { ...reading.links, in: left } }
  r.data.value = { ...reading, history: r.data.value?.history ?? [] }
}

export const compareResource = (slug: string, address: string, a: number, b: number) =>
  resource(key(slug, `compare:${address}:${a},${b}`), () =>
    api.call<{ a: FullRevision; b: FullRevision }>('page', {
      path: { slug, address },
      query: { compare: `${a},${b}` },
    }),
  )

export const readersResource = (slug: string, address: string) =>
  resource(key(slug, `readers:${address}`), () =>
    api.call<{ items: TrailLine[]; older?: { reads: number; contexts: number; searches: number } }>('trail', {
      path: { slug },
      query: { page: address, limit: 50 },
    }),
  )

export const decisionsResource = (slug: string) =>
  resource(key(slug, 'decisions'), () =>
    api.call<{ decisions: Decision[] }>('wikiDecisions', { path: { slug } }),
  )

export const entryResource = (id: string) =>
  resource(`entry:${id}`, () => api.call<{ entry: Entry }>('entry', { path: { id } }))

// After a change by hand: everything of this wiki is asked again.
export const wikiChanged = (slug: string) => {
  invalidate(`brain:${slug}:wiki`)
  invalidate(`brain:${slug}:overview`)
}

// The graph, whole or one group (G10); with filters, the counts of a graph drawn by groups.
// `loose`: the pages gathered at the level of `group` (the top without one).
export const graphResource = (
  slug: string,
  group: string,
  filters: Record<string, string> = {},
  loose = false,
  // How many to ask for of what comes in part (the server's own number without it).
  most?: number,
) => {
  const f = Object.fromEntries(Object.entries(filters).filter(([, v]) => v))
  return resource(
    key(slug, `graph:${group}:${loose ? 'loose:' : ''}${most ? `most${most}:` : ''}${JSON.stringify(f)}`),
    () =>
      api.call<Answer>('wikiGraph', {
        path: { slug },
        query: {
          prefix: group || undefined,
          ...(loose ? { loose: '1' } : {}),
          ...(most ? { most: String(most) } : {}),
          ...f,
        },
      }),
  )
}

// A page as the inspector of the graph shows it: summary and links (no history).
export const peekResource = (slug: string, address: string) =>
  resource(key(slug, `peek:${address}`), () => api.call<Reading>('page', { path: { slug, address } }))

export type PageRow = {
  address: string
  title: string
  summary: string
  type: string
  status: string
  tags: string[]
  in: number
  out: number
  updatedAt: string
}

// How the pages that match spread: what else there is to choose.
export type PageFacets = {
  areas: { area: string; title: string | null; count: number }[]
  areasLeft: number
  // Those in no area.
  loose: number
  types: Record<string, number>
  statuses: Record<string, number>
  tags: { tag: string; count: number }[]
}

// The full list beside the graph (G9), by pages, filtered and sorted.
export const pagesResource = (slug: string, query: Record<string, string>) => {
  const q = Object.fromEntries(Object.entries(query).filter(([, v]) => v))
  return resource(key(slug, `pages:${JSON.stringify(q)}`), () =>
    api.call<Listing<PageRow>>('wikiPages', { path: { slug }, query: q }),
  )
}
