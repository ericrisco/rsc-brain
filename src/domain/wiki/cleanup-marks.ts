// What a person said of two pages that contradict each other (a known debate) goes with the link between them, and a merge
// passes it to another page. In a cleanup with permission a key may do that too, and undoing it gives everything back (spec
// rsc-brain-cleanup-with-permission, L9): what each of its changes took off, and what it put in its place, is kept beside the
// change, and comes back with it. The marks of the health need nothing: they stay, and hold again when their page is back
// (migration 0051).
import type { Db } from '../../db/db.ts'
import type { Merged } from './apply.ts'

export type Mark = {
  a: string
  b: string
  by: string
  // As the database says it, to the last digit.
  at: string
  reason: string
  key: string | null
}

export const marksNow = (db: Db, brainId: string): Promise<Mark[]> =>
  db.query<Mark>(
    `SELECT page_a AS a, page_b AS b, acknowledged_by AS by, acknowledged_at::text AS at, reason, key_name AS key
       FROM wiki_debates WHERE brain_id = $1`,
    [brainId],
  )
// Told apart by its pages, and by who made it and when: a merge passes a mark to another page with those.
const same = (x: Omit<Mark, 'reason'>) => JSON.stringify([x.a, x.b, x.by, x.at, x.key])

// Which of those that are new came from which of those that are gone, as a number of its own for each lot. By the merges of the
// change, in order; or, of an undo, as the change that it undoes wrote it down.
async function lots(
  db: Db,
  gone: Mark[],
  put: Mark[],
  { merged, undid }: { merged: Merged[]; undid: string | null },
): Promise<(x: Mark) => number> {
  const out = new Map<string, number>()
  let free = 0
  if (undid !== null)
    for (const r of await db.query<Omit<Mark, 'reason'> & { goes: number }>(
      `SELECT page_a AS a, page_b AS b, acknowledged_by AS by, acknowledged_at::text AS at, key_name AS key, goes
         FROM cleanup_marks WHERE change_id = $1`,
      [undid],
    )) {
      out.set(same(r), Number(r.goes))
      free = Math.max(free, Number(r.goes) + 1)
    }
  for (const x of put) if (!out.has(same(x))) out.set(same(x), free++)
  const leads = (id: string) => merged.reduce((at, m) => (m.from === at ? m.into : at), id)
  const isPut = new Set(put.map(same))
  for (const x of gone) {
    const [a, b] = [leads(x.a), leads(x.b)].sort() as [string, string]
    const to = same({ ...x, a, b })
    if (isPut.has(to)) out.set(same(x), out.get(to) as number)
    else if (!out.has(same(x))) out.set(same(x), free++)
  }
  return (x) => out.get(same(x)) as number
}

// Of a change made in a Sleep or a cleanup that has the permission of a person. `before`: those there were (apply.ts).
export async function keepMarks(
  db: Db,
  brainId: string,
  sleepId: string,
  changeId: string,
  before: Mark[],
  at: Date,
  how: { merged: Merged[]; undid: string | null },
): Promise<void> {
  if (!(await db.one('SELECT 1 FROM cleanup_permits WHERE sleep_id = $1 LIMIT 1', [sleepId]))) return
  const now = await marksNow(db, brainId)
  const [were, are] = [new Set(before.map(same)), new Set(now.map(same))]
  const [gone, put] = [before.filter((m) => !are.has(same(m))), now.filter((m) => !were.has(same(m)))]
  const lotOf = await lots(db, gone, put, how)
  const moved = [
    ...gone.map((m) => ({ ...m, gone: true, goes: lotOf(m) })),
    ...put.map((m) => ({ ...m, gone: false, goes: lotOf(m) })),
  ]
  // Two merges in one change pass a mark on twice: that it was for a moment between other two pages is nothing that ended.
  await db.query(
    `DELETE FROM wiki_health_ended e WHERE e.brain_id = $1 AND e.kind = 'conflicts' AND e.why IN ('link', 'merged') AND e.ended_at = $2
        AND NOT EXISTS (SELECT 1 FROM jsonb_to_recordset($3::jsonb) x(gone boolean, a text, b text, by text, at timestamptz, key text)
          WHERE x.gone AND x.a = e.page_id AND x.b = e.other_page AND x.by = e.marked_by AND x.at = e.marked_at
            AND x.key IS NOT DISTINCT FROM e.key_name)`,
    [brainId, at, JSON.stringify(moved)],
  )
  if (moved.length === 0) return
  await db.query(
    `INSERT INTO cleanup_marks (brain_id, change_id, gone, goes, page_a, page_b, acknowledged_by, acknowledged_at, reason, key_name)
     SELECT $1, $2, x.gone, x.goes, x.a, x.b, x.by, x.at, x.reason, x.key
       FROM jsonb_to_recordset($3::jsonb) x(gone boolean, goes integer, a text, b text, by text, at timestamptz, reason text, key text)`,
    [brainId, changeId, JSON.stringify(moved)],
  )
}

// Once a change is undone, whole or in part: each mark it took off is there again when its two pages contradict each other
// again, and what the change had put in its place is not. Unless somebody marked those two
// since: that holds. Their lines among the marks that ended go too, as those of the health do (0051).
export async function marksBack(db: Db, changeId: string): Promise<void> {
  const its = await db.query<{ gone: boolean; at: string; a: string; b: string }>(
    'SELECT gone, page_a AS a, page_b AS b, acknowledged_at::text AS at FROM cleanup_marks WHERE change_id = $1 ORDER BY 1, 2, 3',
    [changeId],
  )
  if (its.length === 0) return
  const BACK = `back AS MATERIALIZED (
      SELECT m.* FROM cleanup_marks m WHERE m.change_id = $1 AND m.gone AND EXISTS (
        SELECT 1 FROM page_links l WHERE l.kind = 'contradicts'
           AND ((l.from_page = m.page_a AND l.to_page = m.page_b) OR (l.from_page = m.page_b AND l.to_page = m.page_a))))`
  const SAME = (x: string, y: string) =>
    `${x}.acknowledged_by = ${y}.acknowledged_by AND ${x}.acknowledged_at = ${y}.acknowledged_at AND ${x}.key_name IS NOT DISTINCT FROM ${y}.key_name`
  const PLACE = `place AS MATERIALIZED (
      SELECT m.* FROM cleanup_marks m WHERE m.change_id = $1 AND NOT m.gone AND EXISTS (
        SELECT 1 FROM back b WHERE b.goes = m.goes))`
  await db.query(
    `WITH ${BACK}, ${PLACE} DELETE FROM wiki_debates d USING place p
      WHERE d.brain_id = p.brain_id AND d.page_a = p.page_a AND d.page_b = p.page_b AND ${SAME('d', 'p')}`,
    [changeId],
  )
  await db.query(
    `WITH ${BACK}, ${PLACE} DELETE FROM wiki_health_ended e USING (SELECT * FROM back UNION ALL SELECT * FROM place) m
      WHERE e.brain_id = m.brain_id AND e.kind = 'conflicts' AND e.why IN ('link', 'merged') AND e.page_id = m.page_a
        AND e.other_page = m.page_b AND e.marked_by = m.acknowledged_by AND e.marked_at = m.acknowledged_at
        AND e.key_name IS NOT DISTINCT FROM m.key_name`,
    [changeId],
  )
  await db.query(
    `WITH ${BACK} INSERT INTO wiki_debates (brain_id, page_a, page_b, acknowledged_by, acknowledged_at, reason, key_name)
     SELECT brain_id, page_a, page_b, acknowledged_by, acknowledged_at, reason, key_name FROM back
     ON CONFLICT (brain_id, page_a, page_b) DO UPDATE SET acknowledged_by = excluded.acknowledged_by,
       acknowledged_at = excluded.acknowledged_at, reason = excluded.reason, key_name = excluded.key_name
      WHERE wiki_debates.key_name IS NOT NULL AND excluded.key_name IS NULL`,
    [changeId],
  )
}
