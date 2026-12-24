// Reading the wiki (spec B2): a page by its address (old addresses redirect), its links both ways, its
// sources and history; the map, the decisions and the log, which are worked out when read so they
// never fall behind. Any member of the brain reads all of it.
import { AppError, invalid } from '../../core/errors.ts'
import type { Db, Row } from '../../db/db.ts'
import { type Ctx, inBrain } from '../context.ts'
import { type Lifetimes, lifetimesOf, notLapsed } from '../lapse.ts'
import { decode, encode, PAGE, type Page as PageOf } from '../listing.ts'
import { agentNameSql, isReviewedByAgent, reviewedByAgentSql } from './agent-reviews.ts'
import { checkFilters } from './graph.ts'
import { isAddress, type LinkKind, type PageStatus, type PageType, type Source } from './model.ts'
import { hasPermission } from './writers.ts'

export const pageNotFound = (address: string) =>
  new AppError(
    404,
    'page_not_found',
    `There is no page at "${address}" in this brain.`,
    'Check the address in the map (GET /v1/brains/:slug/wiki/map), or propose the page.',
  )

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
  // A change no person saw left it at this revision (spec learning-memory A1, CA-A9).
  unreviewed: boolean
  // No person saw it, and an agent a curator trusted reviewed it (spec rsc-brain-agent-review): never a person's review.
  reviewedByAgent: boolean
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
  unreviewed: r.reviewed_revision != null && Number(r.revision) > Number(r.reviewed_revision),
  reviewedByAgent: isReviewedByAgent(r),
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
  redirectedFrom?: string
  notice?: string
  // `inLeft`: how many links to it did not fit in the answer (http/bounds.ts).
  links: { out: LinkView[]; in: LinkView[]; inLeft?: number }
  sources: SourceView[]
  // Who saved the revision the page is at (an edit that meets a newer revision names them).
  lastChange: { revision: number; authorId: string; authorName: string; at: string } | null
  corrections: PageCorrection[]
  // The latest change still awaiting review that touched it, for «Review it» (usability T1, B1); null otherwise.
  reviewChange?: string | null
  // The agent's review the page stands on while no person has seen it: what the agent is called, which key, whose, why
  // (null once purged) and when; and the change it kept, for who may open «Review later». Null otherwise.
  agentReview: {
    agent: string
    keyName: string
    owner: { id: string; name: string }
    reason: string | null
    at: string
    change: string | null
  } | null
}

async function agentReviewOf(db: Db, row: Row, mayOpen: boolean): Promise<PageReading['agentReview']> {
  if (!isReviewedByAgent(row)) return null
  const owner = await db.one<{ name: string; agent: string }>(
    `SELECT a.name, ${agentNameSql('a', '$2::text')} AS agent FROM accounts a WHERE a.id = $1`,
    [row.agent_reviewed_by, row.agent_reviewed_key],
  )
  const change = mayOpen
    ? await db.one<{ id: string }>(
        `SELECT c.id FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id
          WHERE x.page_id = $1 AND x.revision_after = $2 AND c.agent_reviewed_at IS NOT NULL LIMIT 1`,
        [row.id, row.agent_reviewed_revision],
      )
    : undefined
  return {
    agent: owner?.agent ?? '',
    keyName: String(row.agent_reviewed_key),
    owner: { id: String(row.agent_reviewed_by), name: owner?.name ?? '' },
    reason: row.agent_reviewed_reason == null ? null : String(row.agent_reviewed_reason),
    at: (row.agent_reviewed_at as Date).toISOString(),
    change: change?.id ?? null,
  }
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

async function mayReview(ctx: Ctx, brain: { id: string }, role: string): Promise<boolean> {
  if (role === 'curator') return true
  return ctx.who.credential.kind !== 'web' && (await hasPermission(ctx.db, brain.id, ctx.who.credential))
}

export async function getPage(ctx: Ctx, slug: string, address: string): Promise<PageReading> {
  const { brain, role } = await inBrain(ctx, { slug })
  const row = await resolve(ctx.db, brain.id, address)
  if (!row) throw pageNotFound(address)
  const page = pageOf(row)
  const mayOpen = page.unreviewed && (await mayReview(ctx, brain, role))
  const out: PageReading = {
    page,
    links: await linksOf(ctx.db, page),
    sources: await sourcesOf(ctx.db, page.id),
    lastChange: await lastChangeOf(ctx.db, page.id, page.revision),
    corrections: await correctionsOf(ctx, page),
    // Only for who may open «Review later»: a curator, or a key a curator let write to the wiki (closing review R4).
    reviewChange: mayOpen
      ? ((
          await ctx.db.one<{ id: string }>(
            `SELECT c.id FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id
              WHERE x.page_id = $1 AND x.state = 'applied' AND c.state IN ('pending_review', 'partly_undone')
              ORDER BY c.created_at DESC, c.id DESC LIMIT 1`,
            [page.id],
          )
        )?.id ?? null)
      : null,
    agentReview: await agentReviewOf(ctx.db, row, mayOpen),
  }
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
    `SELECT address, type, title, summary, tags, status,
            coalesce(revision > reviewed_revision, false) AS unreviewed,
            ${reviewedByAgentSql('pages')} AS by_agent FROM pages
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
      ...(r.unreviewed === true ? { unreviewed: true } : {}),
      ...(r.by_agent === true ? { reviewedByAgent: true } : {}),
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
  unreviewed: number
  updatedAt: string
}
export type MapAreas = { intro: string; count: number; areas: MapArea[] }

// The areas of a wiki (the first part of its addresses) with how many pages each holds, the last to change first; or null
// when the wiki is small enough to come whole.
export async function wikiAreas(
  ctx: Ctx,
  slug: string,
  o: { whole?: number } = {},
): Promise<MapAreas | null> {
  const { brain } = await inBrain(ctx, { slug })
  const s = await settingsOf(ctx.db, brain.id)
  const n = await ctx.db.one<{ n: number }>('SELECT count(*)::int AS n FROM pages WHERE brain_id = $1', [
    brain.id,
  ])
  const count = n?.n ?? 0
  if (count <= (o.whole ?? MAP_WHOLE)) return null
  const rows = await ctx.db.query(
    `SELECT split_part(address, '/', 1) AS area, count(*)::int AS count,
            max(title) FILTER (WHERE position('/' in address) = 0) AS title,
            array_agg(DISTINCT type ORDER BY type) AS types,
            (count(*) FILTER (WHERE revision > reviewed_revision AND NOT ${reviewedByAgentSql('pages')}))::int
              AS unreviewed,
            max(updated_at) AS updated_at
       FROM pages WHERE brain_id = $1 GROUP BY 1 ORDER BY max(updated_at) DESC, 1`,
    [brain.id],
  )
  return {
    intro: s.mapIntro,
    count,
    areas: rows.map((r) => ({
      area: String(r.area),
      title: r.title == null ? null : String(r.title),
      count: Number(r.count),
      types: r.types as PageType[],
      unreviewed: Number(r.unreviewed),
      updatedAt: (r.updated_at as Date).toISOString(),
    })),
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
  // Written directly by a key with the permission (kind 'write', spec v0.6): the key, by its name then.
  keyName: string | null
  // A maintenance pass (spec v0.6 «Limpieza diaria»).
  maintenance: boolean
}

export const LOG_KINDS = ['proposal', 'direct', 'revert', 'purge', 'write', 'undo', 'protect'] as const
export type LogKind = (typeof LOG_KINDS)[number]

// The log, newest first; by kind of change and by a page it touched, when asked.
export async function wikiLog(
  ctx: Ctx,
  slug: string,
  o: { cursor?: string; limit?: number; kind?: string; page?: string } = {},
): Promise<PageOf<LogLine>> {
  if (o.kind !== undefined && !(LOG_KINDS as readonly string[]).includes(o.kind))
    throw invalid(`"kind" is one of: ${LOG_KINDS.join(', ')}.`, 'Fix "kind".')
  const { brain } = await inBrain(ctx, { slug })
  const c = decode(o.cursor)
  const limit = o.limit ?? PAGE.default
  const only = `($2::text IS NULL OR l.kind = $2) AND ($3::text IS NULL OR $3 = ANY(l.pages))`
  const rows = await ctx.db.query(
    `SELECT l.*, a.name AS actor_name, coalesce(l.reason, pr.reason) AS why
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
      keyName: r.key_name == null ? null : String(r.key_name),
      maintenance: Boolean(r.maintenance),
    })),
    total: total?.n ?? 0,
    next: rows.length > limit && last ? encode(last.at as Date, String(last.id)) : null,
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
  // Agents' changes apply at once («auto») or wait for a curator («ask_first», v0.7.15) (spec learning-memory A4).
  writeMode: WriteMode
}

export const WRITE_MODES = ['auto', 'ask_first'] as const
export type WriteMode = (typeof WRITE_MODES)[number]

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
    writeMode: r?.write_mode === 'ask_first' ? 'ask_first' : 'auto',
  }
}

export type PageListItem = {
  address: string
  title: string
  type: PageType
  status: PageStatus
  tags: string[]
  in: number
  out: number
  updatedAt: string
  // A change no person saw left it at this revision (usability T1, B1).
  unreviewed: boolean
  // And an agent reviewed it (spec rsc-brain-agent-review).
  reviewedByAgent: boolean
}

// A row of the list for an agent: what says which page it is.
export type PageRow = Pick<PageListItem, 'address' | 'title' | 'type' | 'status' | 'tags'> & {
  summary: string
}
export type PageListQuery = {
  q?: string
  // Only the pages a change no person saw left as they are.
  // `true`: no person has seen the page as it is; 'nobody': nor has an agent reviewed it.
  unreviewed?: boolean | 'nobody'
  prefix?: string
  // Only the pages at the level of `prefix` with no deeper part, as the graph gathers them.
  loose?: boolean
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
  title: 'p.title COLLATE "C"',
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
): Promise<PageOf<PageListItem>> {
  const { rows, total, nextAfter } = await pageRows(ctx, slug, o, true)
  const items = rows.map(
    (r): PageListItem => ({
      address: String(r.address),
      title: String(r.title),
      type: r.type as PageType,
      status: r.status as PageStatus,
      tags: (r.tags as string[]) ?? [],
      in: Number(r.in_n),
      out: Number(r.out_n),
      updatedAt: (r.updated_at as Date).toISOString(),
      unreviewed: r.unreviewed === true,
      reviewedByAgent: r.by_agent === true,
    }),
  )
  return { items, total, next: nextAfter(items.length) }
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

// The rows of a part of the list, how many there are in all, and the cursor after the first `n` of them. `links`: with
// how many pages link in and out, or only to filter or sort by it.
async function pageRows(
  ctx: Ctx,
  slug: string,
  o: PageListQuery,
  links: boolean,
): Promise<{ rows: Row[]; total: number; nextAfter: (n: number) => string | null }> {
  checkFilters(o)
  const desc = o.sort?.startsWith('-') ?? false
  const column = (o.sort === undefined ? 'address' : o.sort.replace(/^-/, '')) as keyof typeof SORTS
  if (!(PAGE_SORTS as string[]).includes(column))
    throw invalid(
      `"sort" is one of: ${PAGE_SORTS.join(', ')}, with "-" before it for the other way.`,
      'Fix "sort".',
    )
  const { brain } = await inBrain(ctx, { slug })
  const limit = o.limit ?? PAGE.default
  const params: unknown[] = [brain.id]
  const p = (v: unknown) => {
    params.push(v)
    return `$${params.length}`
  }
  const where = ['p.brain_id = $1']
  // Words are trimmed, as the graph trims them; only spaces is no filter.
  const words = o.q?.trim()
  if (words) {
    const w = FOLDED(`${p(words)}::text`)
    where.push(`(strpos(p.address, ${w}) > 0 OR strpos(${FOLDED('p.title')}, ${w}) > 0)`)
  }
  if (o.prefix !== undefined)
    where.push(`(p.address = ${p(o.prefix)} OR p.address LIKE ${p(`${likeText(o.prefix)}/%`)})`)
  if (o.loose) {
    // The page at the prefix itself, or one part below it with no page that is not retired under it; every
    // address with a page under it (each part of each address but the last) is worked out once, hashed.
    const deeper = o.prefix === undefined ? '%/%' : `${likeText(o.prefix)}/%/%`
    const self = o.prefix === undefined ? 'false' : `p.address = ${p(o.prefix)}`
    where.push(
      `(${self} OR (p.address NOT LIKE ${p(deeper)} AND p.address NOT IN (
         SELECT array_to_string((string_to_array(c.address, '/'))[1:k], '/')
           FROM pages c, generate_series(1, cardinality(string_to_array(c.address, '/')) - 1) k
          WHERE c.brain_id = $1 AND c.status <> 'retired')))`,
    )
  }
  if (o.type !== undefined) where.push(`p.type = ${p(o.type)}`)
  if (o.status !== undefined) where.push(`p.status = ANY(${p(o.status.split(','))}::text[])`)
  if (o.tag !== undefined) where.push(`${p(o.tag)} = ANY(p.tags)`)
  if (o.unreviewed) where.push('p.revision > p.reviewed_revision')
  if (o.unreviewed === 'nobody') where.push(`NOT ${reviewedByAgentSql('p')}`)
  if (o.linkKind !== undefined) {
    // A semi-join on the set of pages with such a link (a hash, not a scan of the links for every page).
    const k = p(o.linkKind)
    where.push(
      `p.id IN (SELECT from_page FROM l WHERE kind = ${k} UNION SELECT to_id FROM l WHERE kind = ${k})`,
    )
  }
  const filtered = where.join(' AND ')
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
  const total = await ctx.db.one<{ n: number }>(
    `${o.linkKind === undefined ? '' : between} SELECT count(*)::int AS n FROM pages p WHERE ${filtered}`,
    [...params],
  )
  const c = o.cursor === undefined ? null : cursorFrom(o.cursor)
  if (c && column === 'address' && !desc && !('after' in c))
    throw invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
  if (c && (column !== 'address' || desc) && !('offset' in c))
    throw invalid('"cursor" is not one this list gave.', 'Use "next" unchanged.')
  const keyset = c && 'after' in c ? ` AND p.address COLLATE "C" > ${p(c.after)}` : ''
  const offset = c && 'offset' in c ? c.offset : 0
  const dir = desc ? 'DESC' : 'ASC'
  const order =
    column === 'address' ? `p.address COLLATE "C" ${dir}` : `${SORTS[column]} ${dir}, p.address COLLATE "C"`
  const rows = await ctx.db.query(
    `${
      linked
        ? `${between},
     o AS (SELECT from_page AS id, count(DISTINCT to_id)::int AS n FROM l GROUP BY from_page),
     i AS (SELECT to_id AS id, count(DISTINCT from_page)::int AS n FROM l GROUP BY to_id)`
        : 'WITH o AS (SELECT NULL::text AS id, 0 AS n WHERE false), i AS (SELECT * FROM o)'
    }
     SELECT p.id, p.address, p.title, p.type, p.status, p.tags, p.updated_at, p.summary,
            coalesce(p.revision > p.reviewed_revision, false) AS unreviewed,
            ${reviewedByAgentSql('p')} AS by_agent,
            coalesce(o.n, 0) AS out_n, coalesce(i.n, 0) AS in_n
       FROM pages p LEFT JOIN o ON o.id = p.id LEFT JOIN i ON i.id = p.id
      WHERE ${filtered}${keyset}
      ORDER BY ${order} LIMIT ${p(limit + 1)} OFFSET ${p(offset)}`,
    params,
  )
  if (links && !linked && rows.length > 0) {
    const of = new Map(
      (
        await ctx.db.query<{ id: string; out_n: number; in_n: number }>(
          `WITH x AS (SELECT unnest($2::text[]) AS id)
           SELECT x.id,
                  (SELECT count(DISTINCT t.id)::int
                     FROM page_links l
                     LEFT JOIN page_addresses a ON l.to_page IS NULL AND a.brain_id = l.brain_id AND a.address = l.to_address
                     JOIN pages t ON t.id = coalesce(l.to_page, a.page_id) AND t.status <> 'retired'
                    WHERE l.from_page = p.id AND l.brain_id = $1 AND t.id <> p.id) AS out_n,
                  (SELECT count(DISTINCT f.id)::int
                     FROM (SELECT l.from_page FROM page_links l WHERE l.to_page = p.id AND l.brain_id = $1
                           UNION
                           SELECT l.from_page FROM page_addresses a
                             JOIN page_links l ON l.brain_id = a.brain_id AND l.to_address = a.address AND l.to_page IS NULL
                            WHERE a.page_id = p.id AND a.brain_id = $1) l
                     JOIN pages f ON f.id = l.from_page AND f.status <> 'retired'
                    WHERE f.id <> p.id) AS in_n
             FROM x JOIN pages p ON p.id = x.id AND p.status <> 'retired'`,
          [brain.id, rows.map((r) => r.id)],
        )
      ).map((x) => [x.id, x]),
    )
    for (const r of rows) {
      r.out_n = of.get(String(r.id))?.out_n ?? 0
      r.in_n = of.get(String(r.id))?.in_n ?? 0
    }
  }
  // `n` rows given, and where the next part starts when there are more.
  const nextAfter = (n: number) => {
    const last = rows[n - 1]
    if (rows.length <= n || !last) return null
    return column === 'address' && !desc ? cursorOf(String(last.address)) : cursorOf(`#${offset + n}`)
  }
  return { rows: rows.slice(0, limit), total: total?.n ?? 0, nextAfter }
}
