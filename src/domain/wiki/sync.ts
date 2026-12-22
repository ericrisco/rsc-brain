// Keeping a copy of a wiki up to date, for a client that holds its pages as files. Two readings: the index, which
// says in one short answer whether anything changed since a stamp and, if so, where every page is; and many pages
// at once, so a first copy does not take a request per page. The stamp is worked out from the pages themselves
// (never from a clock), so a page that changes in any way changes it, and a purged page leaves it.
import { AppError, invalid } from '../../core/errors.ts'
import { type Ctx, inBrain } from '../context.ts'
import { track } from '../trail.ts'
import { isAddress, type PageStatus } from './model.ts'
import { pageOf, type WikiPage } from './pages.ts'

export const SYNC = { limit: 1000, maxLimit: 1500, addresses: 200, replyChars: 200_000 }

export type IndexItem = {
  id: string
  address: string
  revision: number
  status: PageStatus
  updatedAt: string
}
export type WikiIndex =
  | { stamp: string; count: number; unchanged: true }
  | { stamp: string; count: number; items: IndexItem[]; next: string | null }

export async function wikiIndex(
  ctx: Ctx,
  slug: string,
  o: { stamp?: string; cursor?: string; limit?: number } = {},
): Promise<WikiIndex> {
  const { brain } = await inBrain(ctx, { slug })
  if (o.cursor !== undefined && !isAddress(o.cursor))
    throw invalid('"cursor" is not one this index gave.', 'Use "next" unchanged.')
  const limit = o.limit ?? SYNC.limit
  // The stamp and the items in one statement, so they are of the same moment.
  const rows = await ctx.db.query(
    `WITH p AS MATERIALIZED (
       SELECT id, address, revision, status, updated_at, protected, reviewed_revision,
              -- Nothing while no agent reviewed it: a wiki no agent reviews keeps the stamp it had.
              nullif(agent_reviewed_revision, 0) AS agent_reviewed FROM pages WHERE brain_id = $1),
     s AS (
       SELECT count(*)::int AS n,
              encode(sha256(convert_to(coalesce(string_agg(
                -- A purge rewrites a page without a new revision, and a curator protects or reviews it without one, as an agent does.
                concat_ws(' ', id, address, revision, status, updated_at, protected, reviewed_revision, 'agent ' || agent_reviewed), E'\\n' ORDER BY id COLLATE "C"), ''), 'UTF8')), 'hex') AS stamp
         FROM p)
     SELECT s.n, s.stamp, x.* FROM s LEFT JOIN LATERAL (
       SELECT * FROM p WHERE $2::text IS NULL OR address COLLATE "C" > $2
        ORDER BY address COLLATE "C" LIMIT $3) x ON true
      ORDER BY x.address COLLATE "C"`,
    [brain.id, o.cursor ?? null, limit + 1],
  )
  const stamp = String(rows[0]?.stamp)
  const count = Number(rows[0]?.n)
  if (o.cursor === undefined && o.stamp === stamp) return { stamp, count, unchanged: true }
  // A later part belongs to the index its first part came from.
  if (o.cursor !== undefined && o.stamp !== stamp)
    throw new AppError(
      409,
      'index_changed',
      'The wiki changed while its index was being read.',
      'Ask for the index again from the beginning.',
    )
  const found = rows.filter((r) => r.id != null)
  const items = found.slice(0, limit).map((r) => ({
    id: String(r.id),
    address: String(r.address),
    revision: Number(r.revision),
    status: r.status as PageStatus,
    updatedAt: (r.updated_at as Date).toISOString(),
  }))
  return { stamp, count, items, next: found.length > limit ? (items.at(-1)?.address ?? null) : null }
}

export type SyncPage = Omit<WikiPage, 'brainId'>

// The pages at these addresses (or at any address they had), in the order asked. Whole pages only: those that do
// not fit in the answer come back in "rest", to ask again; the first one always fits.
export async function readPages(
  ctx: Ctx,
  slug: string,
  raw: unknown,
): Promise<{ pages: SyncPage[]; missing: string[]; rest: string[] }> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > SYNC.addresses || !raw.every(isAddress))
    throw invalid(
      `"addresses" is a list of 1 to ${SYNC.addresses} page addresses.`,
      'Send the addresses as the index gives them.',
    )
  const { brain } = await inBrain(ctx, { slug })
  const asked = [...new Set(raw as string[])]
  // Which ones fit is decided by their size, so no more is read than what is answered.
  const sizes = await ctx.db.query(
    `SELECT a.address AS asked, p.id, octet_length(p.body) AS size FROM page_addresses a JOIN pages p ON p.id = a.page_id
      WHERE a.brain_id = $1 AND a.address = ANY($2)`,
    [brain.id, asked],
  )
  const found = new Map(sizes.map((r) => [String(r.asked), { id: String(r.id), size: Number(r.size) }]))
  const fits: string[] = []
  let bytes = 0
  for (const a of asked) {
    const p = found.get(a)
    if (!p) continue
    bytes += p.size
    if (fits.length && bytes > SYNC.replyChars) break
    fits.push(p.id)
  }
  const rows = await ctx.db.query('SELECT * FROM pages WHERE brain_id = $1 AND id = ANY($2)', [
    brain.id,
    fits,
  ])
  const byId = new Map(rows.map((r) => [String(r.id), r]))
  const pages: SyncPage[] = []
  const missing: string[] = []
  const rest: string[] = []
  let chars = 0
  for (const a of asked) {
    const p = found.get(a)
    if (!p) {
      missing.push(a)
      continue
    }
    const row = byId.get(p.id)
    if (!row) {
      // Left out for its size; or purged in between, and then asking again says so.
      rest.push(a)
      continue
    }
    const { brainId: _, ...page } = pageOf(row)
    const size = rest.length ? 0 : JSON.stringify(page).length
    if (rest.length || (pages.length && chars + size > SYNC.replyChars)) {
      rest.push(a)
      continue
    }
    chars += size
    pages.push(page)
  }
  // Who read these pages joins the trail in one line («who read this page», spec B3).
  if (pages.length)
    await track(ctx.root ?? ctx.db, ctx, {
      brainId: brain.id,
      kind: 'read',
      resultIds: pages.map((p) => p.id),
      label: pages.length === 1 ? (pages[0]?.address ?? null) : `${pages.length} pages`,
    })
  return { pages, missing, rest }
}
