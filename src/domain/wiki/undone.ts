// What a person's undo brought back (spec rsc-brain-health-for-agents): they did not want the repair, so an agent is not
// asked for it again. The problems of the wiki are looked at before the undo and after it, and those that are there only
// after are written down, with who undid, when and their comment: whatever the change was (an edit, a merge, a page split in
// several, a link from another page), nothing is worked out from its operations. They wait for a person until one changes a
// page of theirs or marks them (health.ts, UNDONE).
import type { Ctx } from '../context.ts'
import { type Case, casesOf } from './health.ts'
import { HEALTH_KINDS, type HealthKind } from './health-todo.ts'

const PAIRED = new Set<HealthKind>(['conflicts', 'similarTitles'])
// A page just written is not behind the journal.
const KINDS = HEALTH_KINDS.filter((k) => k !== 'stale')

export type Seen = Map<string, { kind: HealthKind; x: Case }>
export async function problemsNow(c: Ctx, brainId: string): Promise<Seen> {
  const out: Seen = new Map()
  for (const kind of KINDS)
    for (const x of await casesOf(c, brainId, kind, { marked: false }))
      out.set([kind, ...(PAIRED.has(kind) ? [x.id, x.other].sort() : [x.id, x.other])].join(' '), { kind, x })
  return out
}

export async function broughtBack(c: Ctx, brainId: string, before: Seen, comment: string): Promise<void> {
  const now = await problemsNow(c, brainId)
  // A page that was too long all the time, and is longer again, had been cut in part.
  const back = [...now].flatMap(([k, p]) => {
    const was = before.get(k)
    return !was || (p.kind === 'long' && (p.x.n ?? 0) > (was.x.n ?? 0)) ? [p] : []
  })
  for (const kind of new Set(back.map((p) => p.kind))) {
    const these = back.filter((p) => p.kind === kind).map((p) => p.x)
    const pages = these.map((x) => x.id)
    const others = these.map((x) => x.other)
    await forgetUndone(c, brainId, kind, pages, others)
    await c.db.query(
      `INSERT INTO wiki_health_undone (brain_id, kind, page_id, other_page, to_address, entry_id, comment, undone_by, undone_at)
       SELECT $1, $2, CASE WHEN $7 THEN least(x.p, x.o) ELSE x.p END, CASE WHEN $7 THEN greatest(x.p, x.o) END,
              CASE WHEN $2 = 'broken' THEN x.o END, CASE WHEN $2 = 'unavailableSources' THEN x.o END, $5, $6, $8
         FROM unnest($3::text[], $4::text[]) x(p, o)`,
      [brainId, kind, pages, others, comment, c.who.accountId, PAIRED.has(kind), c.clock()],
    )
  }
}

// A person decided about these problems: what they undid says nothing any more.
export async function forgetUndone(
  c: Ctx,
  brainId: string,
  kind: HealthKind,
  pages: string[],
  others: (string | null)[],
): Promise<void> {
  await c.db.query(
    `DELETE FROM wiki_health_undone u USING unnest($3::text[], $4::text[]) x(p, o)
      WHERE u.brain_id = $1 AND u.kind = $2
        AND ((u.page_id = x.p AND coalesce(u.other_page, u.to_address, u.entry_id) IS NOT DISTINCT FROM x.o)
             OR (u.other_page IS NOT NULL AND u.page_id = x.o AND u.other_page = x.p))`,
    [brainId, kind, pages, others],
  )
}
