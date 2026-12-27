// The sources of what was undone (spec rsc-brain-memory-candidates, CA-A28; migration 0060). Whoever undid it, they do not
// come back to compile on their own, or an agent would write the same page again and a person undo it, for ever. Each is
// marked when the change is undone. Two things lift a mark, and no other: the undo that left it is undone, or a curator
// in the web makes that page, or one at its address, cite the source again. candidates.ts says how they earn their place
// anew: it reads only `entries.undone_at`, the last of the marks of an entry, so no list pays for how many there are.
import type { Db } from '../db/db.ts'

// The pages a change wrote, and the revision each was at, null when it was not in force.
export type Before = { pageId: string; revision: number | null }[]

const cites = (sources: string, entry: string) =>
  `${sources} @> jsonb_build_array(jsonb_build_object('entryId', ${entry}))`

// The entries that parts of a change ($1, $2) had added as sources of their pages, with the part and its page (SQL). What a
// page of the change cited before it (a merge, a page split in two) was not added by it.
export const addedBy = `(SELECT s.id, x.part, x.page_id
    FROM wiki_change_parts x CROSS JOIN LATERAL jsonb_array_elements_text(x.sources_added) s(id)
   WHERE x.change_id = $1 AND x.part = ANY($2::int[])
     AND NOT EXISTS (SELECT 1 FROM wiki_change_parts y
                       JOIN page_revisions r ON r.page_id = y.page_id AND r.revision = y.revision_before
                      WHERE y.change_id = x.change_id AND y.status_before IN ('current', 'stale')
                        AND ${cites('r.sources', 's.id')}))`

// The sources, by page, that the pages written (`pages` and `revisions`, from `before`) cite now, in force, and did not (SQL, as
// `s`). Worked out first, and by itself: they are few. Going the other way, from all that was ever undone in the brain to the
// pages that cite it, each change of a Sleep took its undo longer than the one before: a minute for a hundred.
export const citedAgain = (pages: string, revisions: string) => `(WITH again AS MATERIALIZED (
         SELECT s.page_id, s.entry_id FROM unnest(${pages}::text[], ${revisions}::int[]) AS b(page, rev)
           JOIN pages p ON p.id = b.page AND p.status IN ('current', 'stale')
           JOIN page_sources s ON s.page_id = p.id AND s.entry_id IS NOT NULL
          WHERE NOT EXISTS (SELECT 1 FROM page_revisions r WHERE r.page_id = b.page AND r.revision = b.rev
                               AND ${cites('r.sources', 's.entry_id')})) SELECT * FROM again) s`
// Whether the page of one of them is that of an undone part x, or has its address (SQL).
export const samePlace = `(x.page_id = s.page_id
        OR EXISTS (SELECT 1 FROM page_addresses a WHERE a.page_id = s.page_id AND a.address = x.address_after))`
export const beforeParams = (before: Before) => [before.map((b) => b.pageId), before.map((b) => b.revision)]

type Mark = { entry_id: string; change_id: string; part: number }

// The marks that the pages written lift, by the hand of a curator: those of every change undone there that had added the
// source, each whole, as it is the source that is brought back, whichever of its pages does it.
export const marksByHand = (db: Db, before: Before): Promise<Mark[]> =>
  db.query<Mark>(
    `SELECT m.entry_id, m.change_id, m.part FROM undone_sources m JOIN (
       SELECT DISTINCT s.entry_id, x.change_id FROM ${citedAgain('$1', '$2')}
         JOIN undone_sources v ON v.entry_id = s.entry_id
         JOIN wiki_change_parts x ON x.change_id = v.change_id AND x.part = v.part AND ${samePlace}) g
         ON g.entry_id = m.entry_id AND g.change_id = m.change_id`,
    beforeParams(before),
  )

// Those that the undo of an undo lifts: the ones the undo `undoId` left, and no other: what a person undid stays so,
// whatever a key does.
export const marksOfUndo = (db: Db, undoId: string, before: Before): Promise<Mark[]> =>
  db.query<Mark>(
    `SELECT m.entry_id, m.change_id, m.part FROM wiki_change_parts y
       JOIN wiki_change_parts x ON x.page_id = y.page_id AND x.undo_revision = y.revision_after
       JOIN undone_sources m ON m.change_id = x.change_id AND m.part = x.part
      WHERE y.change_id = $1 AND m.entry_id IN (SELECT s.entry_id FROM ${citedAgain('$2', '$3')})`,
    [undoId, ...beforeParams(before)],
  )

// Both write on the entries, which the caller has locked (evidence.ts, lockItems), all it touches at once and in order.
export async function lift(db: Db, marks: Mark[]): Promise<void> {
  if (marks.length === 0) return
  await db.query(
    `DELETE FROM undone_sources u USING unnest($1::text[], $2::text[], $3::int[]) AS m(entry, change, part)
      WHERE u.entry_id = m.entry AND u.change_id = m.change AND u.part = m.part`,
    [marks.map((m) => m.entry_id), marks.map((m) => m.change_id), marks.map((m) => m.part)],
  )
  await db.query(
    `UPDATE entries e SET undone_at = (SELECT max(u.at) FROM undone_sources u WHERE u.entry_id = e.id)
      WHERE e.id = ANY($1::text[])`,
    [[...new Set(marks.map((m) => m.entry_id))]],
  )
}

// What undoing these parts marks, known before it, and marked after it.
export type ToMark = { id: string; part: number; page_id: string }[]
export const sourcesOf = (db: Db, u: { changeId: string; parts: number[] }): Promise<ToMark> =>
  db.query<ToMark[number]>(`SELECT DISTINCT a.id, a.part, a.page_id FROM ${addedBy} a`, [u.changeId, u.parts])

export async function markUndone(
  db: Db,
  u: { brainId: string; changeId: string; at: Date },
  rows: ToMark,
): Promise<void> {
  if (rows.length === 0) return
  await db.query(
    `WITH marked AS (
       INSERT INTO undone_sources (brain_id, entry_id, change_id, part, page_id, at)
       SELECT $1, e.id, $2, a.part, a.page, $3 FROM unnest($4::text[], $5::int[], $6::text[]) AS a(id, part, page)
         JOIN entries e ON e.id = a.id AND e.state <> 'purged'
       ON CONFLICT (entry_id, change_id, part) DO UPDATE SET at = EXCLUDED.at RETURNING entry_id)
     UPDATE entries SET undone_at = greatest(undone_at, $3) WHERE id IN (SELECT entry_id FROM marked)`,
    [u.brainId, u.changeId, u.at, rows.map((r) => r.id), rows.map((r) => r.part), rows.map((r) => r.page_id)],
  )
}
