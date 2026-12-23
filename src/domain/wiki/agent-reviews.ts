// What a key reviewed (spec rsc-brain-agent-review; constitution P5): kept apart from what a person saw, so one is
// never taken for the other. A page «unreviewed» is one no person has seen at its revision (pages.reviewed_revision);
// it is «reviewed by an agent» when, besides, an agent a curator trusted kept everything that awaited on it
// (pages.agent_reviewed_revision), with which key, whose, why and when.
import type { Db, Row } from '../../db/db.ts'
import type { ChangeState } from './changes.ts'

// The states still awaiting review: a change partly undone waits until it is kept or wholly undone (usability T1, B2).
export const AWAITING: readonly ChangeState[] = ['pending_review', 'partly_undone']

// A page no person saw at its revision, and an agent did.
export const isReviewedByAgent = (row: Row): boolean =>
  row.reviewed_revision != null &&
  Number(row.revision) > Number(row.reviewed_revision) &&
  Number(row.agent_reviewed_revision ?? 0) >= Number(row.revision)

// SQL of the same, for a page alias.
export const reviewedByAgentSql = (p: string) =>
  `(${p}.revision > ${p}.reviewed_revision AND ${p}.agent_reviewed_revision >= ${p}.revision)`

// What an agent is called: a service is the agent itself; a person's key is the agent it was made for, by the key's name.
export const agentNameSql = (account: string, key: string) =>
  `CASE WHEN ${account}.kind = 'service' THEN ${account}.name ELSE ${key} END`

// Works out again what agents reviewed of the pages a change (or several) touched, once it is kept (by an agent or by a person).
// A page counts up to the last revision an agent kept with nothing still awaiting under it: a change that waits keeps
// the page unreviewed, so an agent cannot cover its own change by keeping somebody else's on top of it.
export async function markAgentReviewed(db: Db, changes: string | string[]): Promise<void> {
  await db.query(
    `UPDATE pages p SET agent_reviewed_revision = v.revision_after, agent_reviewed_by = v.agent_reviewed_by,
            agent_reviewed_key = v.agent_reviewed_key, agent_reviewed_reason = v.agent_reviewed_reason,
            agent_reviewed_at = v.agent_reviewed_at
       FROM (
         SELECT DISTINCT ON (x.page_id) x.page_id, x.revision_after, c.agent_reviewed_by, c.agent_reviewed_key,
                c.agent_reviewed_reason, c.agent_reviewed_at
           FROM wiki_change_parts t
           JOIN pages q ON q.id = t.page_id
           JOIN wiki_change_parts x ON x.page_id = q.id AND x.state = 'applied'
           JOIN wiki_changes c ON c.id = x.change_id AND c.state = 'kept_by_agent'
          WHERE t.change_id = ANY($1) AND x.revision_after > q.reviewed_revision
            AND NOT EXISTS (
              SELECT 1 FROM wiki_change_parts y JOIN wiki_changes w ON w.id = y.change_id
               WHERE y.page_id = q.id AND y.state = 'applied' AND w.state = ANY($2)
                 AND y.revision_after > q.reviewed_revision AND y.revision_after < x.revision_after)
          ORDER BY x.page_id, x.revision_after DESC) v
      WHERE p.id = v.page_id AND v.revision_after >= p.agent_reviewed_revision`,
    [Array.isArray(changes) ? changes : [changes], [...AWAITING]],
  )
}

// After an undo: a change partly undone waits again, and an agent's review does not stand on a change that waits. The
// pages it left take the last review that still stands, or none. What a person saw stays seen: the one who undoes in
// part has the change in front of them.
export async function reviewsStandAgain(db: Db, changeId: string): Promise<void> {
  await db.query(
    `UPDATE pages p SET agent_reviewed_revision = 0, agent_reviewed_by = NULL, agent_reviewed_key = NULL,
            agent_reviewed_reason = NULL, agent_reviewed_at = NULL
      WHERE p.id IN (SELECT page_id FROM wiki_change_parts WHERE change_id = $1)
        AND EXISTS (
          SELECT 1 FROM wiki_change_parts y JOIN wiki_changes w ON w.id = y.change_id
           WHERE y.page_id = p.id AND y.state = 'applied' AND w.state = ANY($2)
             AND y.revision_after > p.reviewed_revision AND y.revision_after <= p.agent_reviewed_revision)`,
    [changeId, [...AWAITING]],
  )
  await markAgentReviewed(db, changeId)
}

// A person reviewed the page up to this revision: they kept the change that left it, or wrote it in the web as a
// curator (which records no change).
const personReviewed = (page: string, revision: string) =>
  `(EXISTS (SELECT 1 FROM pages g WHERE g.id = ${page} AND g.reviewed_revision >= ${revision})
    AND (EXISTS (SELECT 1 FROM wiki_change_parts k JOIN wiki_changes h ON h.id = k.change_id
                  WHERE k.page_id = ${page} AND k.revision_after = ${revision} AND k.state = 'applied' AND h.state = 'kept')
      OR NOT EXISTS (SELECT 1 FROM wiki_change_parts k WHERE k.page_id = ${page}
                      AND ${revision} > coalesce(k.revision_before, 0) AND ${revision} <= k.revision_after)))`

// The accounts behind a change: whoever applied it (and corrected it, when it was decided with corrections) and whoever
// wrote its proposal. When it puts an earlier revision back, with an undo, a revert or whatever else (what a revision
// restores is written with it: apply.ts), the words are not theirs: whoever wrote that revision counts too, and every
// one under it back to the last a person reviewed, through as many times as they were put back. The person a service
// ran a job for is not its author: the service is.
export async function accountsBehind(db: Db, changeId: string): Promise<Set<string>> {
  const rows = await db.query<{ id: string | null }>(
    `WITH RECURSIVE words AS (
       SELECT r.page_id, r.restores AS revision
         FROM wiki_change_parts x JOIN page_revisions r ON r.page_id = x.page_id
          AND r.revision > coalesce(x.revision_before, 0) AND r.revision <= x.revision_after
        WHERE x.change_id = $1 AND r.restores IS NOT NULL
       UNION
       SELECT w.page_id, n.revision
         FROM words w JOIN page_revisions r ON r.page_id = w.page_id AND r.revision = w.revision
         CROSS JOIN LATERAL (
           SELECT r.restores AS revision WHERE r.restores IS NOT NULL
           UNION ALL
           SELECT r.revision - 1 WHERE r.revision > 1 AND NOT ${personReviewed('r.page_id', 'r.revision')}
             AND NOT ${personReviewed('r.page_id', '(r.revision - 1)')}) n),
     made AS (
       SELECT actor_id, proposal_id FROM wiki_changes WHERE id = $1
       UNION
       -- An undo names the proposal it undid, which is not where its words come from.
       SELECT r.author_id, CASE WHEN r.kind <> 'undo' THEN r.proposal_id END
         FROM words w JOIN page_revisions r ON r.page_id = w.page_id AND r.revision = w.revision)
     SELECT DISTINCT unnest(ARRAY[m.actor_id, p.author_id]) AS id
       FROM made m LEFT JOIN proposals p ON p.id = m.proposal_id`,
    [changeId],
  )
  return new Set(rows.flatMap((r) => (r.id === null ? [] : [r.id])))
}
