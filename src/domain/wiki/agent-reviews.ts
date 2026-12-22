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

// Works out again what agents reviewed of the pages a change touched, once it is kept (by an agent or by a person).
// A page counts up to the last revision an agent kept with nothing still awaiting under it: a change that waits keeps
// the page unreviewed, so an agent cannot cover its own change by keeping somebody else's on top of it.
export async function markAgentReviewed(db: Db, changeId: string): Promise<void> {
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
          WHERE t.change_id = $1 AND x.revision_after > q.reviewed_revision
            AND NOT EXISTS (
              SELECT 1 FROM wiki_change_parts y JOIN wiki_changes w ON w.id = y.change_id
               WHERE y.page_id = q.id AND y.state = 'applied' AND w.state = ANY($2)
                 AND y.revision_after > q.reviewed_revision AND y.revision_after < x.revision_after)
          ORDER BY x.page_id, x.revision_after DESC) v
      WHERE p.id = v.page_id AND v.revision_after >= p.agent_reviewed_revision`,
    [changeId, [...AWAITING]],
  )
}

// The accounts behind a change: whoever applied it, whoever wrote its proposal, and the person either of their keys
// acted for (a service runs jobs for people). A decision with corrections is applied by who corrects. An undo puts words
// back: whoever is behind the revision it put back counts too, through as many undos as there were (not the proposal it
// undid, which its revisions name).
export async function accountsBehind(db: Db, changeId: string): Promise<Set<string>> {
  const rows = await db.query<{ id: string | null }>(
    `WITH RECURSIVE words AS (
       SELECT page_id, revision_after AS revision FROM wiki_change_parts WHERE change_id = $1
       UNION
       SELECT o.page_id, o.revision_before FROM words
         JOIN wiki_change_parts o ON o.page_id = words.page_id AND o.undo_revision = words.revision
        WHERE o.revision_before IS NOT NULL),
     made AS (
       SELECT actor_id, credential_id, proposal_id FROM wiki_changes WHERE id = $1
       UNION
       SELECT r.author_id, r.credential_id, CASE WHEN r.kind <> 'undo' THEN r.proposal_id END
         FROM words JOIN page_revisions r ON r.page_id = words.page_id AND r.revision = words.revision)
     SELECT DISTINCT unnest(ARRAY[m.actor_id, p.author_id, k.on_behalf_id, pk.on_behalf_id]) AS id
       FROM made m LEFT JOIN proposals p ON p.id = m.proposal_id
       LEFT JOIN credentials k ON k.id = m.credential_id
       LEFT JOIN credentials pk ON pk.id = p.credential_id`,
    [changeId],
  )
  return new Set(rows.flatMap((r) => (r.id === null ? [] : [r.id])))
}
