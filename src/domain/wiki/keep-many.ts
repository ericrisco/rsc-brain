// Keeping many changes at once (spec web-decidir-brain-factory, B1c): a curator who looked at a long list keeps the ones
// they chose, or everything that waited when they opened it, in one gesture instead of hundreds. It is a person's, in
// the web: a key keeps one change at a time, with what it read and why (keep.ts). Each change ends as if it had been kept
// alone. What was decided meanwhile (kept, undone, purged with its brain) is left as it is and neither counts nor fails.
import { AppError, invalid } from '../../core/errors.ts'
import { allow, type Ctx, inBrain, ok, personInWeb } from '../context.ts'
import { AWAITING, markAgentReviewed } from './agent-reviews.ts'
import { inTurn } from './turn.ts'

// What one request keeps at most: more goes in several, each saying how many are left.
export const KEEP_MANY = 500

// `ids`: these. `until`: everything still waiting that was made up to this moment, the oldest first (what arrived after
// the person opened the list is not kept unseen); with `since`, only what was made from then on, as the list was narrowed.
export type KeepManyInput = { ids?: string[]; until?: string; since?: string }
export type KeptMany = { kept: number; left: number }

export async function keepChanges(ctx: Ctx, slug: string, input: KeepManyInput): Promise<KeptMany> {
  if (!personInWeb(ctx))
    throw new AppError(
      403,
      'web_only',
      'Keeping several changes at once happens in the web.',
      'With a key, keep them one by one: read each change and send its fingerprint and a reason.',
    )
  const { ids, until, since } = input
  if ((ids === undefined) === (until === undefined))
    throw invalid('Say which changes to keep.', 'Send either "ids" or "until".')
  if (ids && (ids.length === 0 || ids.length > KEEP_MANY))
    throw invalid(`"ids" has 1 to ${KEEP_MANY} changes.`, 'Send them in several requests.')
  return ctx.db.tx(async (db) => {
    const c = { ...ctx, db }
    const { brain } = await inTurn(c, async (lock) => {
      const at = await inBrain(c, { slug }, lock ? 'share' : null)
      await allow(c, 'wiki.decide', { role: at.role, brainStatus: at.brain.status }, at.brain.id)
      return at
    })
    // A person keeps over an agent's review too, but only what they chose: «everything waiting» is what nobody reviewed.
    const states = ids ? [...AWAITING, 'kept_by_agent'] : [...AWAITING]
    const rows = await db.query<{ id: string }>(
      `SELECT id FROM wiki_changes
        WHERE brain_id = $1 AND state = ANY($2)
          AND ($3::text[] IS NULL OR id = ANY($3)) AND ($4::timestamptz IS NULL OR created_at <= $4)
          AND ($5::timestamptz IS NULL OR created_at >= $5)
        ORDER BY created_at, id LIMIT $6 FOR UPDATE`,
      [brain.id, states, ids ?? null, until ?? null, since ?? null, KEEP_MANY],
    )
    const kept = rows.map((r) => String(r.id))
    if (kept.length > 0) {
      await db.query(
        `UPDATE pages p SET reviewed_revision = greatest(p.reviewed_revision, x.revision)
           FROM (SELECT page_id, max(revision_after) AS revision FROM wiki_change_parts
                  WHERE change_id = ANY($1) AND state = 'applied' GROUP BY page_id) x
          WHERE p.id = x.page_id`,
        [kept],
      )
      await db.query(
        "UPDATE wiki_changes SET state = 'kept', decided_by = $2, decided_at = $3 WHERE id = ANY($1)",
        [kept, ctx.who.accountId, ctx.clock()],
      )
      await markAgentReviewed(db, kept)
      await ok(c, 'wiki.keep', brain.id, undefined, `${kept.length} changes at once`)
    }
    const left = until
      ? await db.one<{ n: number }>(
          `SELECT count(*)::int AS n FROM wiki_changes
            WHERE brain_id = $1 AND state = ANY($2) AND created_at <= $3
              AND ($4::timestamptz IS NULL OR created_at >= $4)`,
          [brain.id, states, until, since ?? null],
        )
      : null
    return { kept: kept.length, left: left?.n ?? 0 }
  })
}
