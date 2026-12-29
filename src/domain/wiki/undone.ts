// What a person's undo brought back (spec rsc-brain-health-for-agents): they did not want the repair, so an agent is not
// asked for it again. The problems of the wiki are looked at before the undo and after it, and those that are there only
// after are written down, with who undid, when and their comment: whatever the change was (an edit, a merge, a page split in
// several, a link from another page), nothing is worked out from its operations. Only those the undo has a part in: of its
// pages, or of one linked with them when the problem is about links. The list of titles alike is cut, so any change may
// let others in. They wait for a person until one changes a page of theirs or marks them (health.ts, UNDONE).
import type { Ctx } from '../context.ts'
import { type Case, casesOf, factsFor, PAIRED } from './health.ts'
import { HEALTH_KINDS, type HealthKind } from './health-todo.ts'
import { settingsOf } from './pages.ts'

// A page just written is not behind the journal: whether it is again, after the undo, is asked apart (`behindAgain`).
const KINDS = HEALTH_KINDS.filter((k) => k !== 'stale')
// What the links of another page may make a problem of a page, or mend.
const LINKED = new Set<HealthKind>(['broken', 'orphans'])

type Found = Map<string, { kind: HealthKind; x: Case }>
// The pages of the undo, those linked with them, and the problems there were.
export type Before = { pages: Set<string>; near: Set<string>; found: Found }

async function problemsNow(c: Ctx, brainId: string): Promise<Found> {
  const out: Found = new Map()
  for (const kind of KINDS)
    for (const x of await casesOf(c, brainId, kind, { marked: false }))
      out.set([kind, ...(PAIRED.has(kind) ? [x.id, x.other].sort() : [x.id, x.other])].join(' '), { kind, x })
  return out
}

// A link by its address counts by the page that has that address.
async function linkedWith(c: Ctx, brainId: string, pages: Set<string>): Promise<string[]> {
  const rows = await c.db.query<{ a: string; b: string }>(
    `WITH l AS (SELECT l.from_page AS a, coalesce(l.to_page, t.page_id) AS b FROM page_links l
                  LEFT JOIN page_addresses t ON t.brain_id = l.brain_id AND t.address = l.to_address
                 WHERE l.brain_id = $1)
     SELECT a, b FROM l WHERE b IS NOT NULL AND (a = ANY($2) OR b = ANY($2))`,
    [brainId, [...pages]],
  )
  return rows.flatMap((r) => [r.a, r.b])
}

export async function beforeUndo(c: Ctx, brainId: string, pageIds: string[]): Promise<Before> {
  const pages = new Set(pageIds)
  return { pages, near: new Set(await linkedWith(c, brainId, pages)), found: await problemsNow(c, brainId) }
}

export async function broughtBack(c: Ctx, brainId: string, before: Before, comment: string): Promise<void> {
  const near = new Set([...before.near, ...(await linkedWith(c, brainId, before.pages)), ...before.pages])
  const now = await problemsNow(c, brainId)
  const partOf = ({ kind, x }: { kind: HealthKind; x: Case }) =>
    (LINKED.has(kind) ? near : before.pages).has(x.id) ||
    (PAIRED.has(kind) && before.pages.has(String(x.other)))
  // A page that was too long all the time, and is longer again, had been cut in part.
  const back = [...now].flatMap(([k, p]) => {
    const was = before.found.get(k)
    return partOf(p) && (!was || (p.kind === 'long' && (p.x.n ?? 0) > (was.x.n ?? 0))) ? [p] : []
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
  await behindAgain(c, brainId, [...before.pages], comment)
}

// A page whose text goes back is as old as that text (`since`), however many times it was put back, though it was written
// now: when the journal has said more since, it is behind again. Each is written down, and those that are not behind go.
async function behindAgain(c: Ctx, brainId: string, pages: string[], comment: string): Promise<void> {
  const none = pages.map(() => null)
  await forgetUndone(c, brainId, 'stale', pages, none)
  await c.db.query(
    `WITH RECURSIVE said AS (
       SELECT r.page_id, r.restores, r.created_at FROM pages p JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision
        WHERE p.brain_id = $1 AND p.id = ANY($2)
       UNION ALL
       SELECT r.page_id, r.restores, r.created_at FROM said s JOIN page_revisions r ON r.page_id = s.page_id AND r.revision = s.restores)
     INSERT INTO wiki_health_undone (brain_id, kind, page_id, comment, undone_by, undone_at, since)
     SELECT $1, 'stale', page_id, $3, $4, $5, created_at FROM said WHERE restores IS NULL AND created_at < $5`,
    [brainId, pages, comment, c.who.accountId, c.clock()],
  )
  // Marked as fine or not: the mark may go. What the journal says is read once for both: it goes through all of it.
  const facts = await factsFor(c, brainId, await settingsOf(c.db, brainId))
  const behind = new Set<string>()
  for (const marked of [false, true])
    for (const x of await casesOf(c, brainId, 'stale', { marked, pages, facts })) behind.add(x.id)
  const not = pages.filter((id) => !behind.has(id))
  await forgetUndone(
    c,
    brainId,
    'stale',
    not,
    not.map(() => null),
  )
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
