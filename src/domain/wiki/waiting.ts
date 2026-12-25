// What waits for a decision in all the brains a person curates, in one list (spec rsc-brain-one-queue): the oldest first,
// by pages, by brain and by the reason it waits. Which brains those are is part of each query, worked out from the
// membership and from what the key reaches at that moment: whoever stops curating one stops seeing it in the next
// request, and nothing says that any other brain exists. Administering the installation gives nothing here. Only what
// waits is listed: what was applied is in the log of each wiki.
import { curates } from '../../auth/principal.ts'
import { brainNotFound, denied, invalid } from '../../core/errors.ts'
import type { Row } from '../../db/db.ts'
import type { Ctx } from '../context.ts'
import { decode, encode, PAGE } from '../listing.ts'
import type { HoldReason } from './parts.ts'
import { type InboxItem, inboxItemOf, PROPOSAL_KEY_NAME } from './proposals.ts'

// A proposal that waits: whole, or the parts left when the rest applied at once. The one definition: the numbers of each
// brain (overview.ts) count the same.
export const WAITS = "('pending', 'partially_applied')"

// Why a proposal waits, as it is listed and filtered. A part that only needs another one that waits has no reason of its own.
export const QUEUE_REASONS = ['protected', 'correction', 'marked', 'ask_first'] as const
export type QueueReason = (typeof QUEUE_REASONS)[number]
// A new reason to wait has to be listed here too: this does not compile without it.
type Unlisted = Exclude<HoldReason, QueueReason | 'depends'>
const everyReason: [Unlisted] extends [never] ? true : never = true
void everyReason

// A part sent before the reasons were kept waited because everything did.
const REASON = "coalesce(o.hold_reason, 'ask_first')"

// The brains the caller curates now: $1 the account, $2 whether the key reaches them all, $3 those it reaches otherwise.
// With the role that `curates` leaves to the key, it is the rule of roleIn (auth/principal.ts), for all the brains at once.
const MINE = `mine AS (
  SELECT b.id, b.slug, b.name, b.status FROM memberships m
         JOIN accounts a ON a.id = m.account_id AND a.status = 'active'
         JOIN brains b ON b.id = m.brain_id
   WHERE m.account_id = $1 AND m.role = 'curator' AND ($2 OR m.brain_id = ANY($3::text[])))`

const refusal = () =>
  denied(
    'With this session or key you curate no brain, so nothing waits for your decision.',
    'Ask a curator of a brain for the curator role. A key also needs read + write permission, and to reach the brain; the proposals of a brain you only read are in GET /v1/brains/{slug}/proposals.',
  )

function scopeOf(ctx: Ctx): [string, boolean, string[]] {
  const scope = curates(ctx.who)
  if (!scope) throw refusal()
  return [ctx.who.accountId, scope.all, scope.brainIds]
}

export type QueueItem = InboxItem & {
  brain: { slug: string; name: string }
  // Why it waits; none when all its parts left only need another one.
  reasons: QueueReason[]
  // How many of its parts wait (the others applied at once).
  waiting: number
}
export type Queue = {
  items: QueueItem[]
  total: number
  next: string | null
  // What the filters can pick, with how many each would leave given the other one.
  brains: Array<{ slug: string; name: string; count: number }>
  reasons: Array<{ reason: QueueReason; count: number }>
  // When nothing waits anywhere: when the last one was decided.
  lastDecisionAt: string | null
  // Changes when what waits changes, whatever the filter: the live feed says the same one.
  mark: string
}

const markOf = (count: number, sum: bigint) => (count === 0 ? '0' : `${count}.${sum}`)
// Each proposal with how many of its parts wait: one that applied some more is another thing to look at.
const PARTS = `(SELECT count(*) FROM proposal_ops o WHERE o.proposal_id = p.id AND o.status = 'pending')`
const sumOf = (id: string, parts: string) =>
  `coalesce(sum(hashtextextended(${id} || ':' || ${parts}, 0)::numeric), 0)::text`

type Asked = { brain?: string; reason?: QueueReason; cursor?: string; after?: string; limit?: number }

// The numbers, the mark and the rows are of one moment, though they are read one after another.
export function waitingFor(ctx: Ctx, o: Asked = {}): Promise<Queue> {
  return ctx.db.tx(async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY')
    return waitingNow({ ...ctx, db }, o)
  })
}

async function waitingNow(ctx: Ctx, o: Asked): Promise<Queue> {
  const who = scopeOf(ctx)
  if (o.after !== undefined && o.cursor !== undefined)
    throw invalid(
      '"after" and "cursor" do not go together.',
      'Use "after" for what follows a proposal, "cursor" for the next page of the list.',
    )
  const c = decode(o.cursor)
  const limit = o.limit ?? PAGE.default
  // How many wait in each brain, by the reasons they wait for: every number of the answer comes from here.
  const groups = await ctx.db.query(
    `WITH ${MINE}, waiting AS (
       SELECT p.id, p.brain_id,
              ops.reasons, ops.parts
         FROM mine JOIN proposals p ON p.brain_id = mine.id
              CROSS JOIN LATERAL (
                SELECT coalesce(array_agg(DISTINCT ${REASON}), '{}') AS reasons, count(*) AS parts FROM proposal_ops o
                 WHERE o.proposal_id = p.id AND o.status = 'pending') ops
        WHERE mine.status = 'active' AND p.status IN ${WAITS})
     SELECT mine.slug, mine.name, w.reasons, count(w.id)::int AS n, ${sumOf('w.id', 'w.parts')} AS sum
       FROM mine LEFT JOIN waiting w ON w.brain_id = mine.id
      GROUP BY mine.slug, mine.name, w.reasons ORDER BY lower(mine.name), mine.slug`,
    who,
  )
  if (!groups.length) throw refusal()
  if (o.brain !== undefined && !groups.some((g) => g.slug === o.brain)) throw brainNotFound()
  const has = (g: Row, r: HoldReason) => ((g.reasons as string[] | null) ?? []).includes(r)
  const byBrain = new Map<string, { slug: string; name: string; count: number }>()
  const byReason = new Map<QueueReason, number>()
  let total = 0
  let whole = 0
  let sum = 0n
  for (const g of groups) {
    const count = Number(g.n)
    const inBrain = o.brain === undefined || g.slug === o.brain
    const forReason = o.reason === undefined || has(g, o.reason)
    whole += count
    sum += BigInt(String(g.sum))
    if (inBrain && forReason) total += count
    if (forReason && count > 0) {
      const slug = String(g.slug)
      byBrain.set(slug, { slug, name: String(g.name), count: (byBrain.get(slug)?.count ?? 0) + count })
    }
    if (inBrain) for (const r of QUEUE_REASONS) if (has(g, r)) byReason.set(r, (byReason.get(r) ?? 0) + count)
  }
  // The page first, by the least there is to read; what each one says, only for those of the page. What follows a
  // proposal: those after it, then those before; one that is not in a brain of the caller's has no place in the list, like
  // one that does not exist, and all of it follows.
  const rows = await ctx.db.query(
    `WITH ${MINE}, at AS (
       SELECT x.created_at, x.id FROM proposals x JOIN mine ON mine.id = x.brain_id WHERE x.id = $8::text
     ), page AS (
       SELECT p.id, p.created_at, mine.slug, mine.name,
              coalesce((p.created_at, p.id) < (SELECT at.created_at, at.id FROM at), false) AS earlier
         FROM mine JOIN proposals p ON p.brain_id = mine.id
        WHERE mine.status = 'active' AND p.status IN ${WAITS}
          AND ($4::text IS NULL OR mine.slug = $4)
          AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM proposal_ops o
                WHERE o.proposal_id = p.id AND o.status = 'pending' AND ${REASON} = $5))
          AND ($6::timestamptz IS NULL OR (p.created_at, p.id) > ($6, $7))
          AND p.id IS DISTINCT FROM $8::text
        ORDER BY earlier, p.created_at, p.id LIMIT $9)
     SELECT p.*, ${PROPOSAL_KEY_NAME}, page.slug AS brain_slug, page.name AS brain_name, a.name AS author_name,
            NULL AS decider_name, ops.n AS op_count, ops.waiting, ops.reasons
       FROM page JOIN proposals p ON p.id = page.id JOIN accounts a ON a.id = p.author_id
            CROSS JOIN LATERAL (
              SELECT count(*)::int AS n, count(*) FILTER (WHERE o.status = 'pending')::int AS waiting,
                     coalesce(array_agg(DISTINCT ${REASON}) FILTER (WHERE o.status = 'pending'), '{}') AS reasons
                FROM proposal_ops o WHERE o.proposal_id = p.id) ops
      ORDER BY page.earlier, p.created_at, p.id`,
    [...who, o.brain ?? null, o.reason ?? null, c?.at ?? null, c?.id ?? '', o.after ?? null, limit + 1],
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const now = ctx.clock()
  return {
    items: page.map((r) => ({
      ...inboxItemOf(r, now),
      brain: { slug: String(r.brain_slug), name: String(r.brain_name) },
      reasons: QUEUE_REASONS.filter((x) => (r.reasons as string[]).includes(x)),
      waiting: Number(r.waiting),
    })),
    total,
    next:
      rows.length > limit && last && o.after === undefined
        ? encode(last.created_at as Date, String(last.id))
        : null,
    brains: [...byBrain.values()],
    reasons: QUEUE_REASONS.flatMap((reason) => {
      const count = byReason.get(reason)
      return count ? [{ reason, count }] : []
    }),
    lastDecisionAt: whole === 0 ? await lastDecision(ctx, who) : null,
    mark: markOf(whole, sum),
  }
}

async function lastDecision(ctx: Ctx, who: [string, boolean, string[]]): Promise<string | null> {
  const row = await ctx.db.one<{ at: Date | null }>(
    `WITH ${MINE} SELECT max(p.decided_at) AS at FROM mine JOIN proposals p ON p.brain_id = mine.id
      WHERE mine.status = 'active'`,
    who,
  )
  return row?.at?.toISOString() ?? null
}

// The number and the mark of the list alone, for its live feed; refuses who curates no brain (now), as the list does.
export async function waitingMark(ctx: Ctx): Promise<{ total: number; mark: string }> {
  const row = await ctx.db.one<{ brains: number; n: number; sum: string }>(
    `WITH ${MINE} SELECT count(mine.id)::int AS brains, count(p.id)::int AS n, ${sumOf('p.id', PARTS)} AS sum
       FROM mine LEFT JOIN proposals p ON p.brain_id = mine.id AND mine.status = 'active' AND p.status IN ${WAITS}`,
    scopeOf(ctx),
  )
  if (!row?.brains) throw refusal()
  return { total: row.n, mark: markOf(row.n, BigInt(row.sum)) }
}

// Refuses who curates no brain, as the list does.
export async function followsQueue(ctx: Ctx): Promise<void> {
  const row = await ctx.db.one(`WITH ${MINE} SELECT 1 AS any FROM mine LIMIT 1`, scopeOf(ctx))
  if (!row) throw refusal()
}
