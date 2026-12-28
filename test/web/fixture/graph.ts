// The graph and the full list of pages in the fixture API (spec B6 «Graph», plan §3.5 G9 and G10): one shape
// for the hand-made wiki and the seeded wikis of 300 and 5 000 pages, answered as the server answers. The
// graph is worked out by the server's own graphView, so the fixture cannot draw a different graph.
import { GRAPH_KINDS, GRAPH_MOST, graphView } from '../../../src/domain/wiki/graph.ts'
import { MAX_REPLY_CHARS } from '../../../src/http/bounds.ts'
import type { generate } from '../../../web/test/data/generate.ts'

const AT = '2026-10-29T10:00:00.000Z'

export type DataPage = {
  address: string
  title: string
  type: string
  status: string
  tags: string[]
  summary: string
  updatedAt: string
}
// `to` may name no page (a mention of an address that does not exist): it counts as a link out, never drawn.
export type DataLink = { from: string; to: string; kind: string }
export type GraphData = { pages: DataPage[]; links: DataLink[] }

type Q = URLSearchParams
type Answer = { status: number; body: unknown }
const err = (status: number, code: string, message: string, howToProceed: string): Answer => ({
  status,
  body: { error: { code, message, howToProceed } },
})
const invalid = (message: string, how: string) => err(400, 'invalid_request', message, how)

// The seeded wiki, with dates spread over a month so "updated" sorts.
export function seededData(g: ReturnType<typeof generate>): GraphData {
  return {
    pages: g.pages.map((p, i) => ({
      ...p,
      updatedAt: new Date(Date.UTC(2026, 9, 1) + (i % 28) * 86_400_000 + i * 1000).toISOString(),
    })),
    links: g.links.map(([from, to, kind]) => ({ from, to, kind })),
  }
}

// A lumpy wiki: 1 941 pages in eng/backend, 60 loose notes in eng, 100 loose pages at the top, 5 in sales, and
// a chain of related links through each part (the shape that once turned single pages into one-page groups).
export function lumpyData(): GraphData {
  const page = (address: string, i: number): DataPage => ({
    address,
    title: `${address.split('/').at(-1)} page`,
    type: i % 7 === 0 ? 'decision' : 'topic',
    status: 'current',
    tags: i % 3 === 0 ? ['core'] : [],
    summary: `About ${address}.`,
    updatedAt: new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString(),
  })
  const pages = [
    ...Array.from({ length: 1941 }, (_, i) => page(`eng/backend/s-${i}`, i)),
    ...Array.from({ length: 60 }, (_, i) => page(`eng/note-${i}`, i)),
    ...Array.from({ length: 100 }, (_, i) => page(`readme-${i}`, i)),
    ...Array.from({ length: 5 }, (_, i) => page(`sales/deal-${i}`, i)),
  ]
  const links = pages
    .slice(1)
    .map((p, i) => ({ from: (pages[i] as DataPage).address, to: p.address, kind: 'related' }))
  return { pages, links }
}

// The law of a country (spec rsc-brain-graph-3d, C3): 2 352 laws, each with its articles, and each citing one or two
// earlier ones. Drawn by groups, of which only a part is sent.
export const LAWS = 2352
// `guides`: with one guide in each of the largest laws and four in laws of five pages, so with only the guides the largest
// are others.
export function lawsData(laws = LAWS, guides = false): GraphData {
  const at = new Date(Date.UTC(2026, 9, 1)).toISOString()
  const pages: DataPage[] = []
  const links: DataLink[] = []
  for (let i = 0; i < laws; i++) {
    const law = `law-${i + 1}`
    const arts = 1 + ((i * 37) % 11)
    const some = !guides ? 0 : arts === 11 ? 1 : arts === 4 ? 4 : 0
    const page = (address: string, title: string, type = 'topic') =>
      pages.push({
        address,
        title,
        type,
        status: 'current',
        tags: [],
        summary: title,
        updatedAt: at,
      })
    page(law, `Law ${i + 1} on matter ${1 + (i % 40)}`)
    for (let k = 1; k <= arts; k++)
      page(`${law}/art-${k}`, `Article ${k} of law ${i + 1}`, k <= some ? 'guide' : 'topic')
    if (i > 0) links.push({ from: law, to: `law-${1 + Math.floor(i / 4)}`, kind: 'related' })
    if (i % 5 === 4) links.push({ from: `${law}/art-1`, to: `law-${i - 3}`, kind: 'mentions' })
  }
  return { pages, links }
}

// A brain just started: two pages, one link, one long title (canvas-ui: Fit makes them read as tiles).
export function smallData(): GraphData {
  const at = new Date(Date.UTC(2026, 9, 1)).toISOString()
  return {
    pages: [
      {
        address: 'hiring/cv-screenings',
        title: 'Payroll clerk CV screenings',
        type: 'topic',
        status: 'current',
        tags: [],
        summary: 'How the CVs for the payroll clerk are screened.',
        updatedAt: at,
      },
      {
        address: 'hiring/duplicate-candidates',
        title: 'Duplicate candidates in the Payroll clerk CV screenings',
        type: 'guide',
        status: 'current',
        tags: [],
        summary: 'What to do when a candidate applies twice.',
        updatedAt: at,
      },
    ],
    links: [{ from: 'hiring/duplicate-candidates', to: 'hiring/cv-screenings', kind: 'mentions' }],
  }
}

// Pages without any link (v0.5.0: they sit on a ring around the linked ones).
export function looseData(n: number): GraphData {
  const at = new Date(Date.UTC(2026, 9, 2)).toISOString()
  return {
    pages: Array.from({ length: n }, (_, k) => ({
      address: `loose/note-${k + 1}`,
      title: `Loose note ${k + 1}`,
      type: 'source',
      status: 'current',
      tags: [],
      summary: 'A note nothing links to yet.',
      updatedAt: at,
    })),
    links: [],
  }
}

export const merge = (a: GraphData, b: GraphData): GraphData => ({
  pages: [...a.pages, ...b.pages],
  links: [...a.links, ...b.links],
})

// How many pages link into each page and how many each links to: only between pages that exist and are not
// retired, as the graph draws them (and as the server counts).
function counts(d: GraphData) {
  const drawn = new Set(d.pages.filter((p) => p.status !== 'retired').map((p) => p.address))
  const into = new Map<string, Set<string>>()
  const out = new Map<string, Set<string>>()
  for (const l of d.links) {
    if (l.from === l.to || !drawn.has(l.from) || !drawn.has(l.to)) continue
    if (!out.has(l.from)) out.set(l.from, new Set())
    out.get(l.from)?.add(l.to)
    if (!into.has(l.to)) into.set(l.to, new Set())
    into.get(l.to)?.add(l.from)
  }
  return { into, out }
}

// The filters of the list and the graph, refused the same way as the server refuses them.
function badFilters(q: Q): Answer | null {
  const type = q.get('type')
  const status = q.get('status')
  const linkKind = q.get('linkKind')
  if (type && !PAGE_TYPES.includes(type))
    return invalid(`"type" is one of: ${PAGE_TYPES.join(', ')}.`, 'Fix "type".')
  if (status && !status.split(',').every((x) => PAGE_STATUSES.includes(x)))
    return invalid(
      `"status" is one or more of: ${PAGE_STATUSES.join(', ')}, separated by commas.`,
      'Fix "status".',
    )
  if (linkKind && !(GRAPH_KINDS as readonly string[]).includes(linkKind))
    return invalid(`"linkKind" is one of: ${GRAPH_KINDS.join(', ')}.`, 'Fix "linkKind".')
  return null
}

const SORTS = ['address', 'title', 'type', 'status', 'in', 'out', 'updatedAt'] as const
const PAGE_TYPES = ['topic', 'entity', 'decision', 'guide', 'agent', 'source', 'overview']
const PAGE_STATUSES = ['current', 'stale', 'superseded', 'retired']
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url')

// As the server looks for words: with no accent and no case (domain/wiki/pages.ts, FOLDED).
const folded = (x: string) => x.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()

// A wiki by its areas, the largest first, as the server answers it (wikiAreas with «show»).
export function topAreasOf(d: GraphData, intro: string, all: boolean) {
  const midnight = new Date()
  midnight.setUTCHours(0, 0, 0, 0)
  const by = new Map<string, DataPage[]>()
  for (const p of d.pages) {
    const a = p.address.split('/')[0] as string
    const some = by.get(a)
    if (some) some.push(p)
    else by.set(a, [p])
  }
  const types = (pages: DataPage[]) => {
    const n: Record<string, number> = {}
    for (const p of pages) n[p.type] = (n[p.type] ?? 0) + 1
    return n
  }
  const last = (pages: DataPage[]) =>
    pages
      .map((p) => p.updatedAt)
      .sort()
      .at(-1) ?? null
  const single = ([area, pages]: [string, DataPage[]]) => pages.length === 1 && pages[0]?.address === area
  const loose = [...by].filter(single).flatMap(([, pages]) => pages)
  const areas = [...by]
    .filter((x) => !single(x))
    .map(([area, pages]) => ({
      area,
      title: pages.find((p) => p.address === area)?.title ?? null,
      count: pages.length,
      types: Object.keys(types(pages)).sort(),
      byType: types(pages),
      unreviewed: 0,
      updatedAt: last(pages),
    }))
    .sort((a, b) => b.count - a.count || (a.area < b.area ? -1 : 1))
  const left = all ? [] : areas.slice(200)
  return {
    intro,
    count: d.pages.length,
    changedToday: d.pages.filter((p) => p.updatedAt >= midnight.toISOString()).length,
    byType: types(d.pages),
    areas: all ? areas : areas.slice(0, 200),
    areasLeft: { areas: left.length, pages: left.reduce((n, a) => n + a.count, 0) },
    ...(left.length
      ? {
          recent: [...areas]
            .sort((a, b) => ((a.updatedAt ?? '') < (b.updatedAt ?? '') ? 1 : -1))
            .slice(0, 14),
        }
      : {}),
    loose: { count: loose.length, byType: types(loose), updatedAt: last(loose) },
  }
}

// An area is a first part of the addresses with some page under it, whatever its status (domain/wiki/pages.ts, IN_AREA).
function areaful(d: GraphData): (address: string) => boolean {
  const with_ = new Set(d.pages.filter((p) => p.address.includes('/')).map((p) => p.address.split('/')[0]))
  return (a) => with_.has(a.split('/')[0])
}

function facetsOf(d: GraphData, base: DataPage[], here: (p: DataPage) => boolean, q: Q) {
  const typed = (p: DataPage) => !q.get('type') || p.type === q.get('type')
  const stated = (p: DataPage) =>
    !q.get('status') || (q.get('status') as string).split(',').includes(p.status)
  const tagged = (p: DataPage) => !q.get('tag') || p.tags.includes(q.get('tag') as string)
  const count = (keys: string[]) => {
    const n = new Map<string, number>()
    for (const k of keys) n.set(k, (n.get(k) ?? 0) + 1)
    return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  }
  const inArea = areaful(d)
  const areas = count(
    base
      .filter((p) => tagged(p) && typed(p) && stated(p) && inArea(p.address))
      .map((p) => p.address.split('/')[0] as string),
  )
  const open = q.get('prefix')?.split('/')[0]
  const shown = areas.filter(([a], i) => i < 100 || a === open)
  const titles = new Map(d.pages.filter((p) => !p.address.includes('/')).map((p) => [p.address, p.title]))
  return {
    areas: shown.map(([area, n]) => ({ area, title: titles.get(area) ?? null, count: n })),
    areasLeft: areas.length - shown.length,
    loose: base.filter((p) => tagged(p) && typed(p) && stated(p) && !inArea(p.address)).length,
    types: Object.fromEntries(
      count(base.filter((p) => tagged(p) && here(p) && stated(p)).map((p) => p.type)),
    ),
    statuses: Object.fromEntries(
      count(base.filter((p) => tagged(p) && here(p) && typed(p)).map((p) => p.status)),
    ),
    tags: count(base.filter((p) => here(p) && typed(p) && stated(p)).flatMap((p) => p.tags))
      .slice(0, 40)
      .map(([tag, n]) => ({ tag, count: n })),
  }
}

// G9: by pages, filtered and sorted as the server does (an address order goes by the last address; any
// other order by how many came before).
export function listPagesOf(d: GraphData, q: Q): Answer {
  const type = q.get('type')
  const status = q.get('status')
  const linkKind = q.get('linkKind')
  const sort = q.get('sort') ?? 'address'
  const best = sort === 'best' && Boolean((q.get('q') ?? '').trim())
  const column = (
    best ? 'title' : sort === 'best' ? 'address' : sort.replace(/^-/, '')
  ) as (typeof SORTS)[number]
  if (type && !PAGE_TYPES.includes(type))
    return invalid(`"type" is one of: ${PAGE_TYPES.join(', ')}.`, 'Fix "type".')
  const bad = badFilters(q)
  if (bad) return bad
  if (!SORTS.includes(column))
    return invalid(
      `"sort" is one of: ${SORTS.join(', ')}, with "-" before it for the other way, or best.`,
      'Fix "sort".',
    )
  const limit = Number(q.get('limit') ?? 50)
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    return invalid('"limit" must be between 1 and 200.', 'Ask for at most 200 per page.')
  const { into, out } = counts(d)
  const drawn = new Set(d.pages.filter((p) => p.status !== 'retired').map((p) => p.address))
  const kinded = new Set<string>()
  if (linkKind)
    for (const l of d.links)
      if (l.kind === linkKind && l.from !== l.to && drawn.has(l.from) && drawn.has(l.to)) {
        kinded.add(l.from)
        kinded.add(l.to)
      }
  const words = folded((q.get('q') ?? '').trim())
  // With «words», each of them, in the summary too.
  const each = q.get('words') === '1'
  const wanted = each ? words.split(/\s+/).filter(Boolean) : words ? [words] : []
  const found = (p: DataPage) =>
    wanted.every(
      (x) => p.address.includes(x) || folded(each ? `${p.title} ${p.summary}` : p.title).includes(x),
    )
  const prefix = q.get('prefix')
  const tag = q.get('tag')
  const loose = q.get('loose')
  if (loose !== null && loose !== '1' && loose !== 'all')
    return invalid('"loose" is "1", "all" or left out.', 'Send loose=1 or loose=all.')
  const inArea = areaful(d)
  // Addresses with a page that is not retired under them: not loose.
  const parents = new Set(
    drawn.size
      ? [...drawn].flatMap((a) =>
          a
            .split('/')
            .slice(0, -1)
            .map((_, k, parts) => parts.slice(0, k + 1).join('/')),
        )
      : [],
  )
  const depth = prefix ? prefix.split('/').length : 0
  const isLoose = (a: string) => a === prefix || (a.split('/').length === depth + 1 && !parents.has(a))
  const base = d.pages.filter((p) => found(p) && (!linkKind || kinded.has(p.address)))
  const here = (p: DataPage) =>
    (!prefix || p.address === prefix || p.address.startsWith(`${prefix}/`)) &&
    (!loose || (loose === 'all' ? !inArea(p.address) : isLoose(p.address)))
  const rows = base
    .filter(
      (p) =>
        (!type || p.type === type) &&
        (!status || status.split(',').includes(p.status)) &&
        (!tag || p.tags.includes(tag)) &&
        here(p),
    )
    .map((p) => ({
      address: p.address,
      title: p.title,
      summary: p.summary,
      type: p.type,
      status: p.status,
      tags: p.tags,
      in: into.get(p.address)?.size ?? 0,
      out: out.get(p.address)?.size ?? 0,
      updatedAt: p.updatedAt,
      // Kept for older clients: always false.
      unreviewed: false,
      reviewedByAgent: false,
    }))
  const desc = sort.startsWith('-')
  const cmp = (a: string | number, b: string | number) => (a < b ? -1 : a > b ? 1 : 0)
  const match = (title: string) => {
    const t = folded(title)
    if (t === words) return 0
    if (t.startsWith(words)) return /[a-z0-9]/.test(t.charAt(words.length)) ? 2 : 1
    return ` ${t}`.includes(` ${words}`) ? 3 : t.includes(words) ? 4 : 5
  }
  const value = (x: (typeof rows)[number]) => (column === 'title' ? folded(x.title) : x[column])
  rows.sort(
    (a, b) =>
      (best && words ? match(a.title) - match(b.title) || a.title.length - b.title.length : 0) ||
      (desc ? -1 : 1) * cmp(value(a), value(b)) ||
      (column === 'address' ? 0 : cmp(a.address, b.address)),
  )
  const raw = q.get('cursor') ? Buffer.from(q.get('cursor') as string, 'base64url').toString() : null
  const byAddress = column === 'address' && !desc
  let from = 0
  if (raw !== null) {
    if (byAddress === raw.startsWith('#'))
      return invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
    from = byAddress ? rows.findIndex((r) => r.address > raw) : Number(raw.slice(1))
    if (from < 0) from = rows.length
  }
  const items = rows.slice(from, from + limit)
  const more = rows.length > from + limit
  return {
    status: 200,
    body: {
      items,
      next: !more ? null : byAddress ? b64(items.at(-1)?.address ?? '') : b64(`#${from + limit}`),
      total: rows.length,
      ...(q.get('facets') === '1' ? { facets: facetsOf(d, base, here, q) } : {}),
    },
  }
}

// G10, by the server's own rules.
export function graphOf(d: GraphData, q: Q): Answer {
  for (const k of q.keys())
    if (!['prefix', 'loose', 'most', 'q', 'type', 'status', 'tag', 'linkKind'].includes(k))
      return invalid(
        `"${k}" is not a parameter of the graph.`,
        'Use prefix, loose, most, q, type, status, tag or linkKind.',
      )
  const loose = q.get('loose')
  if (loose !== null && loose !== '1')
    return invalid('"loose" is "1" or left out.', 'Send loose=1 to open the pages gathered at a level.')
  const most = q.get('most')
  if (most !== null && !(/^\d+$/.test(most) && Number(most) >= 1 && Number(most) <= GRAPH_MOST))
    return invalid(`"most" must be a whole number from 1 to ${GRAPH_MOST}.`, 'Fix "most".')
  const prefix = q.get('prefix')
  if (prefix !== null && !/^[a-z0-9]+(-[a-z0-9]+)*(\/[a-z0-9]+(-[a-z0-9]+)*)*$/.test(prefix))
    return invalid(
      '"prefix" is the start of an address: one or more parts of lowercase letters, digits and dashes, split by "/".',
      'Fix "prefix".',
    )
  const bad = badFilters(q)
  if (bad) return bad
  const filters = Object.fromEntries(
    (['q', 'type', 'status', 'tag', 'linkKind'] as const).flatMap((k) =>
      q.get(k) ? [[k, q.get(k) as string]] : [],
    ),
  )
  return {
    status: 200,
    body: graphView(d.pages, d.links, {
      maxChars: MAX_REPLY_CHARS,
      filters,
      ...(prefix === null ? {} : { prefix }),
      ...(loose ? { loose: true } : {}),
      ...(most ? { most: Number(most) } : {}),
    }),
  }
}

// A seeded page read as the server reads one: its links both ways, no sources, one revision.
export function seededReading(d: GraphData, address: string): Answer | null {
  const p = d.pages.find((x) => x.address === address)
  if (!p) return null
  const byAddress = new Map(d.pages.map((x) => [x.address, x]))
  const state = (s: string | undefined) =>
    s === undefined ? 'broken' : s === 'retired' || s === 'superseded' || s === 'stale' ? s : 'ok'
  const view = (kind: string, other: string) => {
    const o = byAddress.get(other)
    return {
      kind,
      address: other,
      pageId: o ? `pg_${o.address.replace(/[^a-z0-9]/g, '_')}` : null,
      title: o?.title ?? null,
      state: state(o?.status),
    }
  }
  const id = `pg_${p.address.replace(/[^a-z0-9]/g, '_')}`
  return {
    status: 200,
    body: {
      page: {
        id,
        brainId: 'brn_growth',
        address: p.address,
        type: p.type,
        title: p.title,
        summary: p.summary,
        body: `${p.summary}\n`,
        tags: p.tags,
        status: p.status,
        supersededBy: null,
        revision: 1,
        createdAt: AT,
        updatedAt: p.updatedAt,
      },
      ...(p.status === 'retired' ? { notice: 'retired: this page is kept for its history only.' } : {}),
      lastChange: { revision: 1, authorId: 'acc_eric', authorName: 'Eric', at: p.updatedAt },
      corrections: [],
      links: {
        out: d.links.filter((l) => l.from === p.address && l.to !== p.address).map((l) => view(l.kind, l.to)),
        in: d.links
          .filter((l) => l.to === p.address && l.from !== p.address)
          .map((l) => view(l.kind, l.from)),
      },
      sources: [],
    },
  }
}
