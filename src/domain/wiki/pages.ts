// Reading the wiki (spec B2): a page by its address (old addresses redirect), its links both ways, its
// sources and history; the map, the decisions and the log, which are worked out when read so they
// never fall behind. Any member of the brain reads all of it.
import { AppError, invalid } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { zoneOf } from '../charts.ts'
import { type Ctx, inBrain, personInWeb } from '../context.ts'
import { installation } from '../installation.ts'
import { type Lifetimes, lifetimesOf, notLapsed } from '../lapse.ts'
import { decode, encode, PAGE, type Page as PageOf } from '../listing.ts'
import { type SleepTold, tellSleeps } from '../sleep-told.ts'
import { asEachFound, mayWithChanges } from './changes.ts'
import { guardedInUndo } from './corrected.ts'
import { checkFilters } from './graph.ts'
import { marksInUndo } from './marks-in-undo.ts'
import { isAddress, type LinkKind, type PageStatus, type PageType, type Source } from './model.ts'

export const pageNotFound = (address: string) =>
  new AppError(
    404,
    'page_not_found',
    `There is no page at "${address}" in this brain.`,
    'Check the address in the map (GET /v1/brains/:slug/wiki/map), or propose the page.',
  )

// Every page is seen as it is (spec rsc-brain-trust-valid-keys, D3). The answers still say so, always the same, for the
// clients that read these two.
export const SEEN = { unreviewed: false, reviewedByAgent: false } as const

export type WikiPage = {
  id: string
  brainId: string
  address: string
  type: PageType
  title: string
  summary: string
  body: string
  tags: string[]
  status: PageStatus
  supersededBy: string | null
  revision: number
  createdAt: string
  updatedAt: string
  // Only a person in the web or a key with the wiki write permission writes it (spec learning-memory A3).
  protected: boolean
  unreviewed: false
  reviewedByAgent: false
}

export const pageOf = (r: Row): WikiPage => ({
  id: String(r.id),
  brainId: String(r.brain_id),
  address: String(r.address),
  type: r.type as PageType,
  title: String(r.title),
  summary: String(r.summary),
  body: String(r.body),
  tags: (r.tags as string[]) ?? [],
  status: r.status as PageStatus,
  supersededBy: r.superseded_by == null ? null : String(r.superseded_by),
  revision: Number(r.revision),
  createdAt: (r.created_at as Date).toISOString(),
  updatedAt: (r.updated_at as Date).toISOString(),
  protected: Boolean(r.protected),
  ...SEEN,
})

// The page an address leads to, through any address it ever had.
export async function resolve(db: Db, brainId: string, address: string): Promise<Row | undefined> {
  return db.one(
    `SELECT p.* FROM page_addresses a JOIN pages p ON p.id = a.page_id
      WHERE a.brain_id = $1 AND a.address = $2`,
    [brainId, address],
  )
}

export type LinkView = {
  kind: LinkKind | 'mentions'
  address: string
  pageId: string | null
  title: string | null
  state: 'ok' | 'broken' | 'stale' | 'retired' | 'superseded'
}

const stateOf = (status: unknown): LinkView['state'] =>
  status == null
    ? 'broken'
    : status === 'retired' || status === 'superseded' || status === 'stale'
      ? status
      : 'ok'

export async function linksOf(db: Db, page: { id: string; brainId: string }) {
  const out = await db.query(
    // One row per kind and page: a body that mentions a page by its current and an old address names it
    // once; a page that mentions itself is not its own link.
    `SELECT * FROM (
       SELECT DISTINCT ON (l.kind, coalesce(p.id, l.to_address))
              l.kind, coalesce(p.address, l.to_address) AS address, p.id, p.title, p.status
         FROM page_links l
         LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
         LEFT JOIN pages p ON p.id = coalesce(l.to_page, a.page_id)
        WHERE l.from_page = $1 AND p.id IS DISTINCT FROM $1
        ORDER BY l.kind, coalesce(p.id, l.to_address)
     ) x ORDER BY kind, address`,
    [page.id],
  )
  const inbound = await db.query(
    `SELECT DISTINCT l.kind, p.address, p.id, p.title, p.status
       FROM page_links l JOIN pages p ON p.id = l.from_page
      WHERE l.from_page <> $1 AND (l.to_page = $1
             OR (l.to_page IS NULL AND l.brain_id = $2
                 AND l.to_address IN (SELECT address FROM page_addresses WHERE page_id = $1)))
      ORDER BY l.kind, p.address`,
    [page.id, page.brainId],
  )
  const view = (r: Row): LinkView => ({
    kind: r.kind as LinkView['kind'],
    address: String(r.address),
    pageId: r.id == null ? null : String(r.id),
    title: r.title == null ? null : String(r.title),
    state: stateOf(r.status),
  })
  return { out: out.map(view), in: inbound.map(view) }
}

export type SourceView =
  | { entryId: string; title: string | null; state: 'active' | 'forgotten' | 'purged' }
  | { url: string; title: string | null }

export async function sourcesOf(db: Db, pageId: string): Promise<SourceView[]> {
  const rows = await db.query(
    `SELECT s.entry_id, s.url, s.title AS url_title, e.title, e.state
       FROM page_sources s LEFT JOIN entries e ON e.id = s.entry_id
      WHERE s.page_id = $1 ORDER BY s.entry_id NULLS LAST, s.url`,
    [pageId],
  )
  return rows.map((r) =>
    r.entry_id != null
      ? {
          entryId: String(r.entry_id),
          // A forgotten or purged source keeps its place but not its words.
          title: r.state === 'active' ? String(r.title) : null,
          state: r.state as 'active' | 'forgotten' | 'purged',
        }
      : { url: String(r.url), title: r.url_title == null ? null : String(r.url_title) },
  )
}

export async function currentSources(db: Db, pageId: string): Promise<Source[]> {
  const rows = await db.query('SELECT entry_id, url, title FROM page_sources WHERE page_id = $1', [pageId])
  return rows.map((r) =>
    r.entry_id != null
      ? { entryId: String(r.entry_id) }
      : r.title == null
        ? { url: String(r.url) }
        : { url: String(r.url), title: String(r.title) },
  )
}

// The references a correction written in the web uses for these pages: "page:<address>" for every address
// each has had (the current one and those it moved from).
export async function pageRefs(db: Db, brainId: string, pageIds: string[]): Promise<string[]> {
  if (pageIds.length === 0) return []
  const rows = await db.query<{ address: string }>(
    `SELECT address FROM page_addresses WHERE brain_id = $1 AND page_id = ANY($2)
      UNION SELECT address FROM pages WHERE brain_id = $1 AND id = ANY($2)`,
    [brainId, pageIds],
  )
  return rows.map((r) => `page:${r.address}`)
}

// The corrections in force about a page, newest first («Something wrong here?»): written in the web about
// it under any of its addresses, not forgotten, superseded or expired.
export type PageCorrection = {
  id: string
  title: string
  appliesTo: string | null
  author: { id: string; name: string }
  createdAt: string
}

async function correctionsOf(ctx: Ctx, page: { id: string; brainId: string }): Promise<PageCorrection[]> {
  const rows = await ctx.db.query(
    `SELECT e.id, e.title, e.applies_to, e.created_at, a.id AS a_id, a.name AS a_name
       FROM entries e JOIN accounts a ON a.id = e.author_id
      WHERE e.brain_id = $1 AND e.type = 'correction' AND e.state = 'active' AND e.superseded_by IS NULL
        AND ${notLapsed('e', '$2')} AND e.refs && $3::text[]
      ORDER BY e.created_at DESC, e.id LIMIT 20`,
    [page.brainId, ctx.clock(), await pageRefs(ctx.db, page.brainId, [page.id])],
  )
  return rows.map((r) => ({
    id: String(r.id),
    title: String(r.title),
    appliesTo: r.applies_to == null ? null : String(r.applies_to),
    author: { id: String(r.a_id), name: String(r.a_name) },
    createdAt: (r.created_at as Date).toISOString(),
  }))
}

export type PageReading = {
  page: WikiPage
  // Where people open it: what a page made out of it cites. Absent before the installation has an address.
  url?: string
  redirectedFrom?: string
  notice?: string
  // `inLeft`: how many links to it did not fit in the answer (http/bounds.ts).
  links: { out: LinkView[]; in: LinkView[]; inLeft?: number }
  sources: SourceView[]
  // Who saved the revision the page is at (an edit that meets a newer revision names them).
  lastChange: { revision: number; authorId: string; authorName: string; at: string } | null
  corrections: PageCorrection[]
}

async function lastChangeOf(db: Db, pageId: string, revision: number): Promise<PageReading['lastChange']> {
  const r = await db.one(
    `SELECT r.revision, r.author_id, a.name, r.created_at FROM page_revisions r
       LEFT JOIN accounts a ON a.id = r.author_id WHERE r.page_id = $1 AND r.revision = $2`,
    [pageId, revision],
  )
  return r
    ? {
        revision: Number(r.revision),
        authorId: String(r.author_id),
        authorName: r.name == null ? '' : String(r.name),
        at: (r.created_at as Date).toISOString(),
      }
    : null
}

export async function getPage(ctx: Ctx, slug: string, address: string): Promise<PageReading> {
  const { brain } = await inBrain(ctx, { slug })
  const row = await resolve(ctx.db, brain.id, address)
  if (!row) throw pageNotFound(address)
  const page = pageOf(row)
  const out: PageReading = {
    page,
    links: await linksOf(ctx.db, page),
    sources: await sourcesOf(ctx.db, page.id),
    lastChange: await lastChangeOf(ctx.db, page.id, page.revision),
    corrections: await correctionsOf(ctx, page),
  }
  const base = (await installation(ctx.db)).publicUrl
  if (base) out.url = `${base}/b/${brain.slug}/pages/${page.address}`
  if (page.address !== address) out.redirectedFrom = address
  if (page.status === 'retired') out.notice = 'retired: this page is kept for its history only.'
  if (page.status === 'superseded' && page.supersededBy) {
    const s = await ctx.db.one('SELECT address FROM pages WHERE id = $1', [page.supersededBy])
    out.notice = `superseded by "${s?.address ?? '?'}".`
  }
  return out
}

export type RevisionSummary = {
  revision: number
  address: string
  title: string
  status: PageStatus
  kind: 'proposal' | 'direct' | 'revert' | 'purge' | 'write'
  change: RevisionChange
  restoredFrom: number | null
  reason: string | null
  authorId: string
  // Who made it, by name, for a person reading the history (spec B6 «Wiki › Page»).
  authorName: string
  proposalId: string | null
  corrected: boolean
  baseReviewed: boolean
  purged: { by: string; at: string; reason: string } | null
  createdAt: string
}

// What kind of change made a revision, from the revision before it (spec B6 «Wiki › Page», review of
// PR19): one operation leaves one revision, so a new address is a move, a new status a status change,
// other typed links a link or an unlink, and anything else an edit.
export type RevisionChange = 'created' | 'edited' | 'linked' | 'status' | 'moved' | 'restored'

function changeOf(r: Row): RevisionChange {
  if (r.kind === 'revert') return 'restored'
  if (r.prev_revision == null) return 'created'
  if (r.address !== r.prev_address) return 'moved'
  if (r.status !== r.prev_status) return 'status'
  if (JSON.stringify(r.links ?? []) !== JSON.stringify(r.prev_links ?? [])) return 'linked'
  return 'edited'
}

const revisionSummary = (r: Row): RevisionSummary => ({
  revision: Number(r.revision),
  address: String(r.address),
  title: r.purged_at ? '[purged]' : String(r.title),
  status: r.status as PageStatus,
  kind: r.kind as RevisionSummary['kind'],
  change: changeOf(r),
  restoredFrom:
    r.kind === 'revert' ? Number(/back to revision (\d+)/.exec(String(r.note ?? ''))?.[1]) || null : null,
  // The curator's reason for a change by hand or a restore; the operation's for a proposal.
  reason: r.purged_at || r.why == null ? null : String(r.why),
  authorId: String(r.author_id),
  authorName: r.author_name == null ? '' : String(r.author_name),
  proposalId: r.proposal_id == null ? null : String(r.proposal_id),
  corrected: Boolean(r.corrected),
  baseReviewed: Boolean(r.base_reviewed),
  purged: r.purged_at
    ? { by: String(r.purged_by), at: (r.purged_at as Date).toISOString(), reason: String(r.purged_reason) }
    : null,
  createdAt: (r.created_at as Date).toISOString(),
})

// Every revision of a page with its author's name, its reason and the revision before it (to say what
// kind of change it was).
const REVISIONS = `SELECT r.*, a.name AS author_name, coalesce(r.reason, o.op ->> 'reason') AS why,
         lag(r.revision) OVER w AS prev_revision, lag(r.address) OVER w AS prev_address,
         lag(r.status) OVER w AS prev_status, lag(r.links) OVER w AS prev_links
    FROM page_revisions r
    LEFT JOIN accounts a ON a.id = r.author_id
    LEFT JOIN proposal_ops o ON o.proposal_id = r.proposal_id AND o.idx = r.op_index
   WHERE r.page_id = $1
  WINDOW w AS (ORDER BY r.revision)`

export async function pageHistory(ctx: Ctx, slug: string, address: string): Promise<RevisionSummary[]> {
  const { page } = await getPage(ctx, slug, address)
  return historyOf(ctx.db, page.id)
}

export async function historyOf(db: Db, pageId: string): Promise<RevisionSummary[]> {
  const rows = await db.query(`${REVISIONS} ORDER BY r.revision`, [pageId])
  return rows.map(revisionSummary)
}

export type FullRevision = RevisionSummary & {
  type: PageType
  summary: string
  body: string
  tags: string[]
  sources: Source[]
  links: { kind: LinkKind; to: string }[]
}

export const fullRevision = (r: Row): FullRevision => ({
  ...revisionSummary(r),
  type: r.type as PageType,
  summary: r.purged_at ? '' : String(r.summary),
  body: r.purged_at ? '' : String(r.body),
  tags: r.purged_at ? [] : ((r.tags as string[]) ?? []),
  sources: r.purged_at ? [] : ((r.sources as Source[]) ?? []),
  links: r.purged_at ? [] : ((r.links as FullRevision['links']) ?? []),
})

export async function pageRevision(
  ctx: Ctx,
  slug: string,
  address: string,
  n: number,
): Promise<FullRevision> {
  const { page } = await getPage(ctx, slug, address)
  const r = await ctx.db.one(`SELECT * FROM (${REVISIONS}) x WHERE x.revision = $2`, [page.id, n])
  if (!r) {
    throw new AppError(
      404,
      'revision_not_found',
      `Page "${page.address}" has no revision ${n}.`,
      'See its history.',
    )
  }
  return fullRevision(r)
}

export type MapGroup = {
  type: PageType
  area: string
  pages: { address: string; title: string; summary: string; tags: string[]; status: PageStatus }[]
}

// The map: every current page, grouped by type and by the first part of its address, with its summary
// (B2). `all`: every page whatever its status, each saying it (the web's map, which filters by status).
export async function wikiMap(
  ctx: Ctx,
  slug: string,
  o: { all?: boolean } = {},
): Promise<{ intro: string; groups: MapGroup[]; count: number }> {
  const { brain } = await inBrain(ctx, { slug })
  const s = await settingsOf(ctx.db, brain.id)
  const rows = await ctx.db.query(
    `SELECT address, type, title, summary, tags, status FROM pages
      WHERE brain_id = $1 AND ($2 OR status = 'current')
      ORDER BY type, split_part(address, '/', 1), address, id`,
    [brain.id, Boolean(o.all)],
  )
  const groups: MapGroup[] = []
  for (const r of rows) {
    const area = String(r.address).split('/')[0] as string
    let g = groups.at(-1)
    if (!g || g.type !== r.type || g.area !== area) {
      g = { type: r.type as PageType, area, pages: [] }
      groups.push(g)
    }
    g.pages.push({
      address: String(r.address),
      title: String(r.title),
      summary: String(r.summary),
      tags: (r.tags as string[]) ?? [],
      status: r.status as PageStatus,
    })
  }
  return { intro: s.mapIntro, groups, count: rows.length }
}

// Past this many pages the web's map comes by areas: an answer with every page of a wiki of 15 800 took eighty requests
// and forty seconds to read (spec web-decidir-brain-factory, B2).
export const MAP_WHOLE = 1500

export type MapArea = {
  area: string
  // The page at the address of the area itself says what it is about, when there is one.
  title: string | null
  count: number
  types: PageType[]
  byType: Partial<Record<PageType, number>>
  unreviewed: 0 // for the clients that read it
  updatedAt: string
}
export type MapAreas = {
  intro: string
  count: number
  areas: MapArea[]
  // Pages that changed since the day began where the person is.
  changedToday: number
  byType: Partial<Record<PageType, number>>
  // Of the largest alone: how many areas are not in the answer, and their pages.
  areasLeft?: { areas: number; pages: number }
  // When some are left: the 14 of all of them that changed last.
  recent?: MapArea[]
  // The pages at the top with nothing under them: no areas of one page.
  loose?: { count: number; byType: Partial<Record<PageType, number>>; updatedAt: string | null }
}

// An area is a first part of the addresses with some page under it, whatever its status; what is at the top with nothing under
// it is in none. This says it for every answer that speaks of areas: the map, how a list spreads, and the list of the pages
// with none.
const UNDER = (address: string) => `position('/' in ${address}) > 0`
const IN_AREA = (address: string) =>
  `(${UNDER(address)} OR ${address} IN (
      SELECT split_part(c.address, '/', 1) FROM pages c WHERE c.brain_id = $1 AND ${UNDER('c.address')}))`

// How many areas «top» gives.
export const TOP_AREAS = 200

// The areas of a wiki (the first part of its addresses) with how many pages each holds and of which types. Without `show`,
// the last to change first, or null when the wiki is small enough to come whole; with it, whatever its size, the largest
// first: the first ones («top») or every one of them («all»).
export async function wikiAreas(
  ctx: Ctx,
  slug: string,
  o: { whole?: number; show?: 'top' | 'all'; tz?: string | undefined } = {},
): Promise<MapAreas | null> {
  const tz = zoneOf(o.tz, ctx.tz ?? 'UTC')
  const { brain } = await inBrain(ctx, { slug })
  const s = await settingsOf(ctx.db, brain.id)
  if (!o.show) {
    const n = await ctx.db.one<{ n: number }>('SELECT count(*)::int AS n FROM pages WHERE brain_id = $1', [
      brain.id,
    ])
    if ((n?.n ?? 0) <= (o.whole ?? MAP_WHOLE)) return null
  }
  const rows = await ctx.db.query(
    `SELECT split_part(address, '/', 1) AS area, type, count(*)::int AS count,
            max(title) FILTER (WHERE position('/' in address) = 0) AS title,
            max(updated_at) AS updated_at, bool_or(${UNDER('address')}) AS under,
            count(*) FILTER (WHERE updated_at >= date_trunc('day', $2::timestamptz, $3))::int AS today
       FROM pages WHERE brain_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    [brain.id, ctx.clock(), tz],
  )
  const byType: MapAreas['byType'] = {}
  const found = new Map<string, MapArea>()
  const areaful = new Set<string>()
  let changedToday = 0
  for (const r of rows) {
    const type = r.type as PageType
    const n = Number(r.count)
    const at = (r.updated_at as Date).toISOString()
    byType[type] = (byType[type] ?? 0) + n
    changedToday += Number(r.today)
    const a: MapArea = found.get(String(r.area)) ?? {
      area: String(r.area),
      title: null,
      count: 0,
      types: [],
      byType: {},
      unreviewed: 0,
      updatedAt: at,
    }
    if (r.under) areaful.add(a.area)
    a.count += n
    a.types.push(type)
    a.byType[type] = n
    if (r.title != null) a.title = String(r.title)
    if (at > a.updatedAt) a.updatedAt = at
    found.set(a.area, a)
  }
  const every = [...found.values()]
  const count = every.reduce((n, a) => n + a.count, 0)
  const whole = { intro: s.mapIntro, count, changedToday, byType }
  const byName = (x: MapArea, y: MapArea) => (x.area < y.area ? -1 : 1)
  if (!o.show)
    return {
      ...whole,
      areas: every.sort((x, y) =>
        x.updatedAt === y.updatedAt ? byName(x, y) : x.updatedAt < y.updatedAt ? 1 : -1,
      ),
    }
  const single = (a: MapArea) => !areaful.has(a.area)
  const loose = { count: 0, byType: {} as MapAreas['byType'], updatedAt: null as string | null }
  for (const a of every.filter(single)) {
    const type = a.types[0] as PageType
    loose.count += 1
    loose.byType[type] = (loose.byType[type] ?? 0) + 1
    if (!loose.updatedAt || a.updatedAt > loose.updatedAt) loose.updatedAt = a.updatedAt
  }
  const areas = every.filter((a) => !single(a)).sort((x, y) => y.count - x.count || byName(x, y))
  const left = o.show === 'top' ? areas.slice(TOP_AREAS) : []
  const byChange = (x: MapArea, y: MapArea) =>
    x.updatedAt === y.updatedAt ? byName(x, y) : x.updatedAt < y.updatedAt ? 1 : -1
  return {
    ...whole,
    areas: left.length ? areas.slice(0, TOP_AREAS) : areas,
    areasLeft: { areas: left.length, pages: left.reduce((n, a) => n + a.count, 0) },
    ...(left.length ? { recent: [...areas].sort(byChange).slice(0, 14) } : {}),
    loose,
  }
}

// The decisions, newest first, with their state (retired ones are left out).
export async function wikiDecisions(ctx: Ctx, slug: string) {
  const { brain } = await inBrain(ctx, { slug })
  const rows = await ctx.db.query(
    `SELECT address, title, summary, status, created_at, updated_at FROM pages
      WHERE brain_id = $1 AND type = 'decision' AND status <> 'retired' ORDER BY created_at DESC, id DESC`,
    [brain.id],
  )
  return rows.map((r) => ({
    address: String(r.address),
    title: String(r.title),
    summary: String(r.summary),
    status: r.status as PageStatus,
    createdAt: (r.created_at as Date).toISOString(),
    updatedAt: (r.updated_at as Date).toISOString(),
  }))
}

export type LogLine = {
  id: string
  at: string
  actorId: string
  actorName: string
  kind: LogKind
  proposalId: string | null
  summary: string
  // Why: the curator's for a change by hand, the proposal's for an approval.
  reason: string | null
  pages: string[]
  // The first of them that are still there, each with its title and its address now.
  named: { address: string; title: string }[]
  // Written directly by a key with the permission (kind 'write', spec v0.6): the key, by its name then.
  keyName: string | null
  // A maintenance pass (spec v0.6 «Limpieza diaria»).
  maintenance: boolean
  // The change it wrote, or the one it undid, for who may read the changes; and whether whoever asks can undo it now: it
  // is this line's own, something of it is still applied, and its text before was not purged. For a key, no page it still
  // applies to is one a person's correction points at, and no mark of a person goes: that undo is refused (undo.ts).
  change: string | null
  undoable: boolean
  // It is the line of that change itself, and not that of its undo by hand, which has the same change.
  own: boolean
  // The Sleep whose change this is, or undoes in the web; for the curators.
  sleep: string | null
}

export const LOG_KINDS = ['proposal', 'direct', 'revert', 'purge', 'write', 'undo', 'protect'] as const
export type LogKind = (typeof LOG_KINDS)[number]

// Of the undos among these changes, what the parts that are left of each would put back (asEachFound).
async function inUndos(db: Db, brainId: string, ids: string[], applied: Row[]): Promise<void> {
  const rows = await db.query(
    `SELECT x.change_id, x.part, x.page_id, x.state, x.addresses_before, x.addresses_added, c.log_id, c.sleep_id
       FROM wiki_change_parts x JOIN wiki_changes c ON c.id = x.change_id JOIN wiki_log l ON l.id = c.log_id AND l.kind = 'undo'
      WHERE x.change_id = ANY($1)`,
    [ids],
  )
  if (rows.length === 0) return
  const going = (r: Row) => r.state === 'applied'
  await asEachFound(
    db,
    brainId,
    [...new Set(rows.map((r) => r.change_id))].map((id) => {
      const its = rows.filter((r) => r.change_id === id)
      return {
        change: its[0] as Row,
        rows: its,
        going: new Set(its.filter(going).map((r) => Number(r.part))),
      }
    }),
  )
  const found = new Map(rows.map((r) => [`${r.change_id} ${r.page_id}`, r.addresses_before]))
  for (const r of applied)
    if (found.has(`${r.change_id} ${r.page_id}`))
      r.addresses_before = found.get(`${r.change_id} ${r.page_id}`)
}

// The changes of these lines that a key does not undo, because of a person's correction or of what a person marked. None for
// a person in the web.
async function forPersonOnly(ctx: Ctx, brainId: string, lines: Row[]): Promise<Set<string>> {
  const ids = lines.filter((r) => r.undoable === true).map((r) => String(r.change_id))
  if (ids.length === 0 || personInWeb(ctx)) return new Set()
  const rows = await ctx.db.query(
    // The links into its page are read only where the change moved some: a page can have thousands.
    `SELECT change_id, page_id, created, revision_before, addresses_before, superseded_by_before,
              CASE WHEN links_in_before <> links_in_after THEN links_in_before END AS links_in_before,
              CASE WHEN links_in_before <> links_in_after THEN links_in_after END AS links_in_after
         FROM wiki_change_parts WHERE change_id = ANY($1) AND state = 'applied'`,
    [ids],
  )
  await inUndos(ctx.db, brainId, ids, rows)
  // All the pages of a change, undone or not, read once for it and only when it moved links.
  const moved = [...new Set(rows.filter((r) => r.links_in_after != null).map((r) => String(r.change_id)))]
  const pagesOf = new Map<string, Set<string>>(moved.map((id) => [id, new Set()]))
  if (moved.length > 0)
    for (const r of await ctx.db.query(
      'SELECT change_id, page_id FROM wiki_change_parts WHERE change_id = ANY($1)',
      [moved],
    ))
      pagesOf.get(String(r.change_id))?.add(String(r.page_id))
  const parts = rows.map((row) => ({
    change: String(row.change_id),
    pageId: String(row.page_id),
    row,
    changePages: pagesOf.get(String(row.change_id)) ?? new Set<string>(),
  }))
  const { correctedParts, outside } = await guardedInUndo(ctx, brainId, parts)
  const byChange = new Map(ids.map((id) => [id, parts.filter((p) => p.change === id)]))
  const marks = await marksInUndo(ctx, brainId, [...byChange.values()])
  return new Set([
    ...parts.filter((p) => correctedParts.has(p) || outside.get(p)?.length).map((p) => p.change),
    ...[...marks.keys()].flatMap((undo) => undo[0]?.change ?? []),
  ])
}

// How many pages a line of the log names by their title.
const LOG_NAMED = 3

// The pages at these addresses, whatever address each is found by, as they are now.
async function titlesAt(db: Db, brainId: string, addresses: string[]) {
  const rows = await db.query(
    `SELECT a.address AS asked, p.address, p.title FROM page_addresses a JOIN pages p ON p.id = a.page_id
      WHERE a.brain_id = $1 AND a.address = ANY($2)`,
    [brainId, addresses],
  )
  return new Map(rows.map((r) => [String(r.asked), { address: String(r.address), title: String(r.title) }]))
}

// The cleanups that no line of the log names, for they changed no page, as one that only returned proposals, and the Sleeps
// with the permission of a person that did the same: by when they ended, or were opened while they go on, among the lines of a page of the log. Each is in one page and in no other: from its cursor
// (`from`, null in the first) to its last line (`to`, null in the last), in the order of the lines.
async function cleanupsWithNoLine(
  db: Db,
  brainId: string,
  from: { at: string | Date; id: string } | null,
  to: { at: Date; id: string } | null,
): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT s.id FROM sleeps s
      WHERE s.brain_id = $1 AND (s.kind = 'cleanup' OR EXISTS (SELECT 1 FROM cleanup_permits p WHERE p.sleep_id = s.id))
        AND ($2::timestamptz IS NULL OR (coalesce(s.ended_at, s.opened_at), s.id) < ($2, $3))
        AND ($4::timestamptz IS NULL OR (coalesce(s.ended_at, s.opened_at), s.id) >= ($4, $5))
        AND NOT EXISTS (SELECT 1 FROM wiki_changes c JOIN wiki_log l ON l.change_id = c.id WHERE c.sleep_id = s.id)
      ORDER BY coalesce(s.ended_at, s.opened_at) DESC, s.id DESC`,
    [brainId, from?.at ?? null, from?.id ?? '', to?.at ?? null, to?.id ?? ''],
  )
  return rows.map((r) => r.id)
}

// The log, newest first; by kind of change and by a page it touched, when asked.
export async function wikiLog(
  ctx: Ctx,
  slug: string,
  o: { cursor?: string; limit?: number; kind?: string; page?: string } = {},
): Promise<PageOf<LogLine> & { sleeps: Record<string, SleepTold> }> {
  if (o.kind !== undefined && !(LOG_KINDS as readonly string[]).includes(o.kind))
    throw invalid(`"kind" is one of: ${LOG_KINDS.join(', ')}.`, 'Fix "kind".')
  const { brain, role } = await inBrain(ctx, { slug })
  const may = await mayWithChanges(ctx, brain, role)
  const c = decode(o.cursor)
  const limit = o.limit ?? PAGE.default
  const only = `($2::text IS NULL OR l.kind = $2) AND ($3::text IS NULL OR $3 = ANY(l.pages))`
  const rows = await ctx.db.query(
    `SELECT l.*, a.name AS actor_name, coalesce(l.reason, pr.reason) AS why,
            (SELECT c.sleep_id FROM wiki_changes c WHERE c.id = l.change_id) AS sleep_id,
            (SELECT c.log_id = l.id FROM wiki_changes c WHERE c.id = l.change_id) AS own,
            EXISTS (SELECT 1 FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id AND x.state = 'applied'
                      LEFT JOIN page_revisions b ON b.page_id = x.page_id AND b.revision = x.revision_before
                     WHERE c.id = l.change_id AND c.log_id = l.id
                       AND (x.created OR (b.page_id IS NOT NULL AND b.purged_at IS NULL))) AS undoable
       FROM wiki_log l LEFT JOIN accounts a ON a.id = l.actor_id LEFT JOIN proposals pr ON pr.id = l.proposal_id
      WHERE l.brain_id = $1 AND ${only}
        AND ($4::timestamptz IS NULL OR (l.at, l.id) < ($4, $5))
      ORDER BY l.at DESC, l.id DESC LIMIT $6`,
    [brain.id, o.kind ?? null, o.page ?? null, c?.at ?? null, c?.id ?? '', limit + 1],
  )
  const total = await ctx.db.one<{ n: number }>(
    `SELECT count(*)::int AS n FROM wiki_log l WHERE l.brain_id = $1 AND ${only}`,
    [brain.id, o.kind ?? null, o.page ?? null],
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const next = rows.length > limit && last ? { at: last.at as Date, id: String(last.id) } : null
  const told =
    role === 'curator'
      ? await tellSleeps(ctx, brain, role, [
          ...new Set(page.flatMap((r) => (r.sleep_id == null ? [] : [String(r.sleep_id)]))),
          ...(o.kind === undefined && o.page === undefined
            ? await cleanupsWithNoLine(ctx.db, brain.id, c, next)
            : []),
        ])
      : new Map<string, SleepTold>()
  const forPerson = may.undo ? await forPersonOnly(ctx, brain.id, page) : new Set<string>()
  // A few more than it names: some may be gone.
  const firstOf = (r: Row) => ((r.pages as string[]) ?? []).slice(0, LOG_NAMED * 4)
  const titles = await titlesAt(ctx.db, brain.id, [...new Set(page.flatMap(firstOf))])
  return {
    items: page.map((r) => ({
      id: String(r.id),
      at: (r.at as Date).toISOString(),
      actorId: String(r.actor_id),
      actorName: r.actor_name == null ? '' : String(r.actor_name),
      kind: r.kind as LogLine['kind'],
      proposalId: r.proposal_id == null ? null : String(r.proposal_id),
      summary: String(r.summary),
      reason: r.why == null || r.kind === 'purge' ? null : String(r.why),
      pages: (r.pages as string[]) ?? [],
      named: firstOf(r)
        .flatMap((a) => titles.get(a) ?? [])
        .filter((x, i, all) => all.findIndex((y) => y.address === x.address) === i)
        .slice(0, LOG_NAMED),
      keyName: r.key_name == null ? null : String(r.key_name),
      maintenance: Boolean(r.maintenance),
      change: may.read && r.change_id != null ? String(r.change_id) : null,
      undoable: may.undo && r.undoable === true && !forPerson.has(String(r.change_id)),
      own: may.read && r.own === true,
      sleep: told.has(String(r.sleep_id)) ? String(r.sleep_id) : null,
    })),
    sleeps: Object.fromEntries(told),
    total: total?.n ?? 0,
    next: next && encode(next.at, next.id),
  }
}

export type WikiSettings = {
  guide: string
  customGuide: boolean
  mapIntro: string
  usageNote: string
  meaningExcluded: boolean
  staleDays: number
  longChars: number
  maintenanceEvery: number
  approvalsSince: number
  // How long each type of entry lasts without use, in days (null: never), as in force (spec learning-memory B2).
  entryLifetimes: Lifetimes
  // Sleep (spec rsc-brain-sleep): whether it is offered and said to be due, every how many hours at most, and how many
  // entries that wait to be compiled make it due.
  sleepEnabled: boolean
  sleepHours: number
  sleepEntries: number
  // Whether a curator's agent may clean what is blocked when they say so (spec rsc-brain-cleanup-with-permission).
  cleanupEnabled: boolean
  // Always «auto», for the clients that read it: what an agent changes applies at once (spec rsc-brain-trust-valid-keys, D8).
  writeMode: 'auto'
}

export const DEFAULT_GUIDE = `How to compile this brain's journal into its wiki.

- One page per topic, entity, decision, guide or agent. Short pages; split rather than grow.
- Every new page cites the journal entries it comes from. Never write what no entry says.
- Link before you repeat: mention other pages with [[address]] and add typed links (related,
  depends-on, contradicts, supersedes, part-of, example-of) where they hold.
- One decision per "decision" page: context, what was decided, alternatives, consequences, status.
- Corrections from people win over what agents wrote. Fold them into the pages they correct.
- When entries add nothing new, list them as "collected" so they leave the uncompiled list.
- Prefer editing an existing page over creating a near-duplicate; propose a merge when two overlap.
- Say why in every operation's reason. A curator reads it before approving.`

export async function settingsOf(db: Db, brainId: string): Promise<WikiSettings> {
  const r = await db.one('SELECT * FROM wiki_settings WHERE brain_id = $1', [brainId])
  return {
    guide: r?.guide == null ? DEFAULT_GUIDE : String(r.guide),
    customGuide: r?.guide != null,
    mapIntro: r ? String(r.map_intro) : '',
    usageNote: r ? String(r.usage_note) : '',
    meaningExcluded: Boolean(r?.meaning_excluded),
    staleDays: r ? Number(r.stale_days) : 90,
    longChars: r ? Number(r.long_chars) : 20_000,
    maintenanceEvery: r ? Number(r.maintenance_every) : 20,
    approvalsSince: r ? Number(r.approvals_since) : 0,
    entryLifetimes: lifetimesOf(r?.entry_lifetimes),
    sleepEnabled: r ? Boolean(r.sleep_enabled) : true,
    sleepHours: r ? Number(r.sleep_hours) : 24,
    sleepEntries: r ? Number(r.sleep_entries) : 20,
    cleanupEnabled: r ? Boolean(r.cleanup_enabled) : true,
    writeMode: 'auto',
  }
}

export type PageListItem = {
  address: string
  title: string
  summary: string
  type: PageType
  status: PageStatus
  tags: string[]
  in: number
  out: number
  updatedAt: string
  unreviewed: false
  reviewedByAgent: false
}

// A row of the list for an agent: what says which page it is.
export type PageRow = Pick<PageListItem, 'address' | 'title' | 'type' | 'status' | 'tags' | 'summary'>
// How the pages that match spread, each part counted as if it were not chosen itself: what else there is to choose.
export type PageFacets = {
  areas: { area: string; title: string | null; count: number }[]
  // Areas that do not fit in the list.
  areasLeft: number
  // Those in no area.
  loose: number
  types: Partial<Record<PageType, number>>
  statuses: Partial<Record<PageStatus, number>>
  tags: { tag: string; count: number }[]
}
export type PageListQuery = {
  q?: string
  // Each word of `q`, in any order and in the summary too; without it, `q` as it is in the title or the address.
  words?: boolean
  facets?: boolean
  prefix?: string
  // Only the pages at the level of `prefix` with no deeper part, as the graph gathers them; «all»: only those in no area.
  loose?: boolean | 'all'
  type?: string
  status?: string
  tag?: string
  linkKind?: string
  sort?: string
  cursor?: string
  limit?: number
}

// How long the short rows of one answer may be together, written as JSON: well under what a tool may answer, with every
// quote in them escaped twice. What does not fit comes in the next part.
const SHORT_CHARS = 40_000
// The words looked for in a title or an address, alike whatever the case, the accents and the apostrophe, «l·l» or «ll».
const FOLDED = (x: string) =>
  `lower(brain_unaccent(replace(replace(replace(${x}, 'ŀ', 'l·'), 'l·l', 'll'), 'L·L', 'LL')))`

// The columns the list sorts by ("-" before one: the other way), each with its tie broken by address.
const SORTS = {
  address: 'p.address COLLATE "C"',
  // As a person reads them: «Ámbito» with the a.
  title: 'lower(brain_unaccent(p.title)) COLLATE "C"',
  type: 'p.type',
  status: 'p.status',
  in: 'in_n',
  out: 'out_n',
  updatedAt: 'p.updated_at',
} as const
export const PAGE_SORTS = Object.keys(SORTS) as (keyof typeof SORTS)[]

// The cursor of the list: in address order, the last address given (the next page starts after it); in
// any other order, how many came before ("#" and the number: no address starts with "#").
const cursorOf = (address: string) => Buffer.from(address, 'utf8').toString('base64url')
function cursorFrom(cursor: string): { after: string } | { offset: number } {
  const a = Buffer.from(cursor, 'base64url').toString('utf8')
  if (/^#\d{1,7}$/.test(a)) return { offset: Number(a.slice(1)) }
  if (!isAddress(a)) throw invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
  return { after: a }
}
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

// The pages of a wiki by pages, with how many pages link in and out (spec B6 «Graph», plan §3.5 G9): the list
// beside the graph and the `[[` autocomplete of the editor. Every status unless `status` (one or more) says
// otherwise; the other filters are the graph's (a link kind: pages with a link of that kind, either way). The
// counts are the graph's too: links between pages that exist and are not retired, worked out once for the
// brain (never once a row). In address order unless `sort` says otherwise.
export async function listPages(
  ctx: Ctx,
  slug: string,
  o: PageListQuery = {},
): Promise<PageOf<PageListItem> & { facets?: PageFacets }> {
  const { rows, total, nextAfter, facets } = await pageRows(ctx, slug, o, true)
  const items = rows.map(
    (r): PageListItem => ({
      address: String(r.address),
      title: String(r.title),
      summary: String(r.summary),
      type: r.type as PageType,
      status: r.status as PageStatus,
      tags: (r.tags as string[]) ?? [],
      in: Number(r.in_n),
      out: Number(r.out_n),
      updatedAt: (r.updated_at as Date).toISOString(),
      ...SEEN,
    }),
  )
  return { items, total, next: nextAfter(items.length), ...(facets ? { facets } : {}) }
}

// The same list in short rows, for an agent that lists or counts (spec rsc-brain-search-at-scale, CA9). Rows that would
// not fit in one answer go in the next part.
export async function listShort(ctx: Ctx, slug: string, o: PageListQuery = {}): Promise<PageOf<PageRow>> {
  const { rows, total, nextAfter } = await pageRows(ctx, slug, o, false)
  const items: PageRow[] = []
  let chars = 0
  for (const r of rows) {
    const row: PageRow = {
      address: String(r.address),
      title: String(r.title),
      type: r.type as PageType,
      status: r.status as PageStatus,
      tags: (r.tags as string[]) ?? [],
      summary: String(r.summary),
    }
    chars += JSON.stringify(row).length
    if (items.length > 0 && chars > SHORT_CHARS) break
    items.push(row)
  }
  return { items, total, next: nextAfter(items.length) }
}

const MOST_WORDS = 8
const wordsOf = (o: PageListQuery): string[] => {
  // Words are trimmed, as the graph trims them; only spaces is no filter.
  const q = o.q?.trim()
  if (!q) return []
  return o.words ? [...new Set(q.split(/\s+/))].slice(0, MOST_WORDS) : [q]
}

// What the filters ask of a page `p`, in three parts: where it is, which kind it is, and the rest.
function asked(o: PageListQuery, p: (v: unknown) => string) {
  const rest: string[] = []
  for (const word of wordsOf(o)) {
    const w = FOLDED(`${p(word)}::text`)
    rest.push(
      `(strpos(p.address, ${w}) > 0 OR strpos(${FOLDED(o.words ? "p.title || ' ' || p.summary" : 'p.title')}, ${w}) > 0)`,
    )
  }
  if (o.tag !== undefined) rest.push(`${p(o.tag)} = ANY(p.tags)`)
  if (o.linkKind !== undefined) {
    // A semi-join on the set of pages with such a link (a hash, not a scan of the links for every page).
    const k = p(o.linkKind)
    rest.push(
      `p.id IN (SELECT from_page FROM l WHERE kind = ${k} UNION SELECT to_id FROM l WHERE kind = ${k})`,
    )
  }
  const place: string[] = []
  if (o.prefix !== undefined)
    place.push(`(p.address = ${p(o.prefix)} OR p.address LIKE ${p(`${likeText(o.prefix)}/%`)})`)
  if (o.loose === 'all') place.push(`NOT ${IN_AREA('p.address')}`)
  else if (o.loose) {
    // The page at the prefix itself, or one part below it with no page that is not retired under it; every
    // address with a page under it (each part of each address but the last) is worked out once, hashed.
    const deeper = o.prefix === undefined ? '%/%' : `${likeText(o.prefix)}/%/%`
    const self = o.prefix === undefined ? 'false' : `p.address = ${p(o.prefix)}`
    place.push(
      `(${self} OR (p.address NOT LIKE ${p(deeper)} AND p.address NOT IN (
         SELECT array_to_string((string_to_array(c.address, '/'))[1:k], '/')
           FROM pages c, generate_series(1, cardinality(string_to_array(c.address, '/')) - 1) k
          WHERE c.brain_id = $1 AND c.status <> 'retired')))`,
    )
  }
  const kind: string[] = []
  if (o.type !== undefined) kind.push(`p.type = ${p(o.type)}`)
  if (o.status !== undefined) kind.push(`p.status = ANY(${p(o.status.split(','))}::text[])`)
  return { rest, place, kind }
}

// The numbers of the values a query is given, each used at least once.
function numbered(first: unknown): { params: unknown[]; p: (v: unknown) => string } {
  const params = [first]
  return {
    params,
    p: (v) => {
      params.push(v)
      return `$${params.length}`
    },
  }
}

const FACET_AREAS = 100
const FACET_TAGS = 40

// The matches are looked for once, for the total and all the facets.
async function facetsOf(
  db: Db,
  brainId: string,
  o: PageListQuery,
  between: string,
): Promise<{ facets: PageFacets; total: number }> {
  const { type, status, tag, ...rest } = o
  const { params, p } = numbered(brainId)
  const ask = asked(rest, p)
  const tagged = tag === undefined ? 'true' : `${p(tag)} = ANY(p.tags)`
  const typed = type === undefined ? 'true' : `m.type = ${p(type)}`
  const stated = status === undefined ? 'true' : `m.status = ANY(${p(status.split(','))}::text[])`
  const rows = await db.query(
    `${o.linkKind === undefined ? 'WITH' : `${between},`} m AS MATERIALIZED (
       SELECT CASE WHEN ${IN_AREA('p.address')} THEN split_part(p.address, '/', 1) END AS area, p.type, p.status, p.tags, ${tagged} AS tagged,
              ${ask.place.length ? ask.place.join(' AND ') : 'true'} AS here
         FROM pages p WHERE ${['p.brain_id = $1', ...ask.rest].join(' AND ')})
     SELECT NULL AS tag, m.area, m.type, m.status, m.here, ${typed} AS typed, ${stated} AS stated, count(*)::int AS n
       FROM m WHERE m.tagged GROUP BY 2, 3, 4, 5, 6, 7
     UNION ALL
     (SELECT x.tag, NULL, NULL, NULL, NULL, NULL, NULL, count(*)::int FROM m, unnest(m.tags) AS x(tag)
       WHERE m.here AND ${typed} AND ${stated} GROUP BY 1 ORDER BY 8 DESC, 1 LIMIT ${FACET_TAGS})`,
    params,
  )
  const of = {
    area: new Map<string, number>(),
    type: new Map<string, number>(),
    status: new Map<string, number>(),
  }
  const add = (m: Map<string, number>, k: unknown, n: number) => m.set(String(k), (m.get(String(k)) ?? 0) + n)
  let total = 0
  let loose = 0
  for (const r of rows) {
    if (r.tag !== null) continue
    const n = Number(r.n)
    if (r.typed && r.stated) {
      if (r.area === null) loose += n
      else add(of.area, r.area, n)
    }
    if (r.here && r.stated) add(of.type, r.type, n)
    if (r.here && r.typed) add(of.status, r.status, n)
    if (r.here && r.typed && r.stated) total += n
  }
  const every = [...of.area].sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1))
  // The one that is open is always there.
  const open = o.prefix?.split('/')[0]
  const areas = every.filter(([a], i) => i < FACET_AREAS || a === open)
  const titles = new Map(
    (
      await db.query('SELECT address, title FROM pages WHERE brain_id = $1 AND address = ANY($2)', [
        brainId,
        areas.map(([a]) => a),
      ])
    ).map((r) => [String(r.address), String(r.title)]),
  )
  const facets: PageFacets = {
    areas: areas.map(([area, count]) => ({ area, title: titles.get(area) ?? null, count })),
    areasLeft: every.length - areas.length,
    loose,
    types: Object.fromEntries(of.type),
    statuses: Object.fromEntries(of.status),
    tags: rows.filter((r) => r.tag !== null).map((r) => ({ tag: String(r.tag), count: Number(r.n) })),
  }
  return { facets, total }
}

// How well a title answers the words looked for: it is them, it starts with them, a word of it does, it has them.
function matchOf(o: PageListQuery, p: (v: unknown) => string): string {
  const q = o.q?.trim().replace(/\s+/g, ' ')
  if (!q) return '0'
  const t = FOLDED('p.title')
  const w = FOLDED(`${p(q)}::text`)
  return `CASE WHEN ${t} = ${w} THEN 0
               WHEN starts_with(${t}, ${w}) THEN CASE WHEN substr(${t}, length(${w}) + 1, 1) ~ '[[:alnum:]]' THEN 2 ELSE 1 END
               WHEN strpos(' ' || ${t}, ' ' || ${w}) > 0 THEN 3
               WHEN strpos(${t}, ${w}) > 0 THEN 4 ELSE 5 END`
}

type Linked = { id: string; out_n: number; in_n: number }

// How many pages link to each of these and how many each links to, as the graph draws them. `hubs`: the ones most linked to,
// tens of thousands of links each; there the retired ones are looked for once, and not one by one.
async function linksAt(
  db: Db,
  brainId: string,
  rows: readonly Row[],
  hubs = false,
): Promise<Map<string, Linked>> {
  const inForce = hubs
    ? `WHERE l.from_page NOT IN (SELECT id FROM pages WHERE brain_id = $1 AND status = 'retired') AND`
    : `JOIN pages f ON f.id = l.from_page AND f.status <> 'retired' WHERE`
  const found = await db.query<Linked>(
    `WITH x AS (SELECT unnest($2::text[]) AS id)
     SELECT x.id,
            (SELECT count(DISTINCT t.id)::int
               FROM page_links l
               LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
               JOIN pages t ON t.id = coalesce(l.to_page, a.page_id) AND t.status <> 'retired'
              WHERE l.from_page = p.id AND l.brain_id = $1 AND t.id <> p.id) AS out_n,
            (SELECT count(*)::int
               FROM (SELECT l.from_page FROM page_links l WHERE l.to_page = p.id AND l.brain_id = $1
                     UNION
                     SELECT l.from_page FROM page_addresses a
                       JOIN page_links l ON l.brain_id = a.brain_id AND l.to_address = a.address AND l.to_page IS NULL
                      WHERE a.page_id = p.id AND a.brain_id = $1) l
               ${inForce} l.from_page <> p.id) AS in_n
       FROM x JOIN pages p ON p.id = x.id AND p.status <> 'retired'`,
    [brainId, rows.map((r) => r.id)],
  )
  return new Map(found.map((x) => [x.id, x]))
}

function countInto(rows: Row[], of: Map<string, Linked>): void {
  for (const r of rows) {
    r.out_n = of.get(String(r.id))?.out_n ?? 0
    r.in_n = of.get(String(r.id))?.in_n ?? 0
  }
}

const MOST_COUNTED = 3000

// The first `want` pages in the order of how many link to them, without telling every pair of the brain apart (over a
// second in a wiki of 77 000 pages): the links written to each page are at least the pages that link to it, so only those
// with the most written are counted, and more of them when they do not settle it (many pages with as few). Null when not even
// those do: then all are.
async function mostLinked(
  db: Db,
  params: unknown[],
  filtered: string,
  want: number,
  some = want + 6,
): Promise<Row[] | null> {
  const rows = await db.query(
    `WITH n AS MATERIALIZED (
       SELECT x.id, sum(x.n)::int AS n FROM (
         SELECT to_page AS id, count(*) AS n FROM page_links WHERE brain_id = $1 AND to_page IS NOT NULL GROUP BY 1
         UNION ALL
         SELECT a.page_id, m.n FROM page_addresses a
           JOIN (SELECT to_address, count(*) AS n FROM page_links
                  WHERE brain_id = $1 AND to_address IS NOT NULL GROUP BY 1) m ON m.to_address = a.address
          WHERE a.brain_id = $1) x GROUP BY 1)
     SELECT p.id, p.address, p.title, p.type, p.status, p.tags, p.updated_at, p.summary, coalesce(n.n, 0) AS written
       FROM pages p LEFT JOIN n ON n.id = p.id WHERE ${filtered}
      ORDER BY written DESC, p.address COLLATE "C" LIMIT ${some + 1}`,
    params,
  )
  const left = rows.length > some ? Number(rows.pop()?.written) : -1
  countInto(rows, await linksAt(db, String(params[0]), rows, true))
  rows.sort((x, y) => Number(y.in_n) - Number(x.in_n) || (String(x.address) < String(y.address) ? -1 : 1))
  // Those left out have at most as many as the first of them was written. As many of them as the ones given is no doubt when
  // these come before by their address, which they do when they have all that was written to them: most of all, none.
  const settled = (r: Row) => Number(r.in_n) > left || (Number(r.in_n) === left && Number(r.written) === left)
  if (left < 0 || (rows.length >= want && rows.slice(0, want).every(settled))) return rows.slice(0, want)
  const more = some < want + 60 ? want + 60 : MOST_COUNTED
  return some < MOST_COUNTED ? mostLinked(db, params, filtered, want, more) : null
}

// The rows of a part of the list, how many there are in all, and the cursor after the first `n` of them. `links`: with
// how many pages link in and out, or only to filter or sort by it.
async function pageRows(
  ctx: Ctx,
  slug: string,
  o: PageListQuery,
  links: boolean,
): Promise<{ rows: Row[]; total: number; nextAfter: (n: number) => string | null; facets?: PageFacets }> {
  checkFilters(o)
  const desc = o.sort?.startsWith('-') ?? false
  // With no words there is no match to be the best: the order of always.
  const best = o.sort === 'best' && wordsOf(o).length > 0
  const column = (
    o.sort === undefined || (o.sort === 'best' && !best)
      ? 'address'
      : best
        ? 'title'
        : o.sort.replace(/^-/, '')
  ) as keyof typeof SORTS
  if (!(PAGE_SORTS as string[]).includes(column))
    throw invalid(
      `"sort" is one of: ${PAGE_SORTS.join(', ')}, with "-" before it for the other way, or best.`,
      'Fix "sort".',
    )
  const { brain } = await inBrain(ctx, { slug })
  const limit = o.limit ?? PAGE.default
  const { params, p } = numbered(brain.id)
  const parts = asked(o, p)
  const filtered = ['p.brain_id = $1', ...parts.rest, ...parts.place, ...parts.kind].join(' AND ')
  // Every link of the brain between two pages that exist and are not retired (a mention through any address
  // the page it leads to ever had), once per kind: what the graph draws.
  const between = `WITH l AS MATERIALIZED (
      SELECT DISTINCT l.from_page, t.id AS to_id, l.kind
        FROM page_links l
        JOIN pages f ON f.id = l.from_page AND f.status <> 'retired'
        LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
        JOIN pages t ON t.id = coalesce(l.to_page, a.page_id) AND t.status <> 'retired'
       WHERE l.brain_id = $1 AND t.id <> l.from_page)`
  // Every link of the brain is read only when it says which pages are given, or in which order. To show how many each one
  // has, those of the pages given are enough: in a wiki of 77 000 pages, a hundredth of the time.
  const linked = o.linkKind !== undefined || column === 'in' || column === 'out'
  const c = o.cursor === undefined ? null : cursorFrom(o.cursor)
  if (c && column === 'address' && !desc && !('after' in c))
    throw invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
  if (c && (column !== 'address' || desc) && !('offset' in c))
    throw invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
  const every = [...params]
  const countOf = async () => {
    const n = await ctx.db.one<{ n: number }>(
      `${o.linkKind === undefined ? '' : between} SELECT count(*)::int AS n FROM pages p WHERE ${filtered}`,
      every,
    )
    return { total: n?.n ?? 0 }
  }
  // How many match, first, and then the rows: a request holds one connection and not two.
  const counted: { total: number; facets?: PageFacets } =
    o.facets && links ? await facetsOf(ctx.db, brain.id, o, between) : await countOf()
  const keyset = c && 'after' in c ? ` AND p.address COLLATE "C" > ${p(c.after)}` : ''
  const offset = c && 'offset' in c ? c.offset : 0
  // Past the last one there is nothing, whatever the order: no link is counted to find it out.
  if (offset > 0 && offset >= counted.total) return { rows: [], nextAfter: () => null, ...counted }
  const dir = desc ? 'DESC' : 'ASC'
  const order =
    column === 'address'
      ? `p.address COLLATE "C" ${dir}`
      : `${best ? `${matchOf(o, p)}, length(p.title), ` : ''}${SORTS[column]} ${dir}, p.address COLLATE "C"`
  const few =
    column === 'in' && desc && o.linkKind === undefined && offset + limit < MOST_COUNTED
      ? await mostLinked(ctx.db, params, filtered, offset + limit + 1)
      : null
  const rows =
    few?.slice(offset) ??
    (await ctx.db.query(
      `${
        linked
          ? `${between},
     o AS (SELECT from_page AS id, count(DISTINCT to_id)::int AS n FROM l GROUP BY from_page),
     i AS (SELECT to_id AS id, count(DISTINCT from_page)::int AS n FROM l GROUP BY to_id)`
          : 'WITH o AS (SELECT NULL::text AS id, 0 AS n WHERE false), i AS (SELECT * FROM o)'
      }
     SELECT p.id, p.address, p.title, p.type, p.status, p.tags, p.updated_at, p.summary,
            coalesce(o.n, 0) AS out_n, coalesce(i.n, 0) AS in_n
       FROM pages p LEFT JOIN o ON o.id = p.id LEFT JOIN i ON i.id = p.id
      WHERE ${filtered}${keyset}
      ORDER BY ${order} LIMIT ${p(limit + 1)} OFFSET ${p(offset)}`,
      params,
    ))
  if (links && !linked && rows.length > 0) countInto(rows, await linksAt(ctx.db, brain.id, rows))
  // `n` rows given, and where the next part starts when there are more.
  const nextAfter = (n: number) => {
    const last = rows[n - 1]
    if (rows.length <= n || !last) return null
    return column === 'address' && !desc ? cursorOf(String(last.address)) : cursorOf(`#${offset + n}`)
  }
  return {
    rows: rows.slice(0, limit),
    nextAfter,
    ...counted,
  }
}
