// The chain of undos (spec rsc-brain-agent-review). A change can be undone, that undo undone, and so on. The undo of a
// change, when a key made it, is a change of its own: the one whose part left the page at the revision its undo made
// (wiki_change_parts.undo_revision). Everything of a chain comes from the proposal at its root, and names it: the log,
// the activity and the revisions. So a purge of the proposal reaches them all.
import type { Db } from '../../db/db.ts'

// The proposal a change comes from, through however many undos; null for one written directly.
export async function rootProposal(db: Db, changeId: string): Promise<string | null> {
  const r = await db.one<{ id: string }>(
    `WITH RECURSIVE up AS (
       SELECT c.id, coalesce(c.proposal_id, l.proposal_id) AS proposal
         FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id WHERE c.id = $1
       UNION
       SELECT c.id, coalesce(c.proposal_id, l.proposal_id)
         FROM up JOIN wiki_change_parts y ON y.change_id = up.id
         JOIN wiki_change_parts x ON x.page_id = y.page_id AND x.undo_revision = y.revision_after
         JOIN wiki_changes c ON c.id = x.change_id JOIN wiki_log l ON l.id = c.log_id
        WHERE up.proposal IS NULL)
     SELECT proposal AS id FROM up WHERE proposal IS NOT NULL LIMIT 1`,
    [changeId],
  )
  return r?.id ?? null
}

// The changes that come from a proposal: what applied it, the undos of that, the undos of those, and so on.
export async function changesOfProposal(db: Db, id: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `WITH RECURSIVE s AS (
       SELECT c.id FROM wiki_changes c JOIN wiki_log l ON l.id = c.log_id
        WHERE c.proposal_id = $1 OR l.proposal_id = $1
       UNION
       SELECT u.change_id FROM s JOIN wiki_change_parts x ON x.change_id = s.id
         JOIN wiki_change_parts u ON u.page_id = x.page_id AND u.revision_after = x.undo_revision)
     SELECT id FROM s ORDER BY id`,
    [id],
  )
  return rows.map((r) => r.id)
}

// The changes of a proposal that its undos name in the notes of their revisions. In a brain that was imported there are
// no changes, and this is all that says which they were. Only for what is looked up inside this brain: the same ids may
// be those of the brain it came from, when it is here too.
export async function changesInNotes(db: Db, id: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT DISTINCT substring(note FROM '^undo of change (chg_[0-9a-f]{12})$') AS id
       FROM page_revisions WHERE proposal_id = $1 AND kind = 'undo'`,
    [id],
  )
  return rows.flatMap((r) => (r.id === null ? [] : [r.id]))
}

// The lines of the log of those changes: each one's own and those of its undos, also one made in the web, which is no
// change of its own.
export async function logOfProposal(db: Db, id: string, changes: string[]): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT id FROM wiki_log WHERE proposal_id = $1 OR change_id = ANY($2)
     UNION SELECT unnest(ARRAY[log_id, undo_log_id]) FROM wiki_changes WHERE id = ANY($2)`,
    [id, changes],
  )
  return rows.flatMap((r) => (r.id === null ? [] : [r.id]))
}
