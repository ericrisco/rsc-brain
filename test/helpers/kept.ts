// A change that a key kept, as versions before v0.16 stored it: nothing keeps a change any more, and what was kept stays
// as history (who, with which key, why and when), on the change, on its pages and in the activity.
import { rootProposal } from '../../src/domain/wiki/chain.ts'
import type { World } from './world.ts'

export async function keptBefore(
  w: World,
  change: string,
  by: { id: string; name: string; key: string },
  reason: string,
): Promise<void> {
  const at = w.clock()
  const c = await w.db.one(
    `UPDATE wiki_changes c SET state = 'kept_by_agent', decided_by = $2, decided_at = $3, agent_reviewed_by = $2,
            agent_reviewed_key = $4, agent_reviewed_reason = $5, agent_reviewed_at = $3
       FROM wiki_log l LEFT JOIN proposals p ON p.id = l.proposal_id
      WHERE c.id = $1 AND l.id = c.log_id
      RETURNING c.brain_id, CASE WHEN c.proposal_id IS NULL THEN l.summary ELSE p.title END AS title`,
    [change, by.id, at, by.key, reason],
  )
  await w.db.query(
    `UPDATE pages p SET agent_reviewed_revision = x.revision_after, agent_reviewed_by = $2, agent_reviewed_key = $3,
            agent_reviewed_reason = $4, agent_reviewed_at = $5
       FROM wiki_change_parts x WHERE x.change_id = $1 AND x.state = 'applied' AND p.id = x.page_id`,
    [change, by.id, by.key, reason, at],
  )
  await w.db.query(
    `INSERT INTO events (brain_id, at, kind, account_id, credential_id, target_id, label)
     VALUES ($1, $2, 'wiki.changed', $3, 'crd_gone', $4, $5)`,
    [
      c?.brain_id,
      at,
      by.id,
      await rootProposal(w.db, change),
      `Kept by ${by.name} with the key ${JSON.stringify(by.key)}: ${c?.title}`.slice(0, 200),
    ],
  )
}
