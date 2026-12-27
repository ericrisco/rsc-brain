// What a curator is told of a Sleep (spec rsc-brain-sleep, S15): who did it and when, what it changed and which part of that is
// as before it, what waits and what it leaves for a person. The same in how Sleep is (sleep-due.ts), in Memory use
// (memory-health.ts) and in the log of the wiki (wiki/pages.ts). To who does not curate the brain, nothing (S12).
import type { Role } from '../auth/can.ts'
import type { Brain, Ctx } from './context.ts'
import { runningIn, type Sleep, viewOf } from './sleep.ts'
import { mayWithChanges } from './wiki/changes.ts'

export type SleepTold = Sleep & {
  // Null when it ended half done, or its text was purged.
  summary: string | null
  // How many changes of the wiki it made, and the pages of them. `undone`: that page is as before it, as far as the Sleep goes.
  changes: number
  changedPages: { address: string; title: string; undone: boolean }[]
  // Of the pairs of entries it joined, how many, and how many are apart again.
  joined: number
  separated: number
  // Its proposals that still wait for a person.
  waiting: string[]
  // Something of it can be undone, by whoever asks.
  undoable: boolean
}

type Part = {
  sleep: string
  change: string
  page: string
  created: boolean
  // The revision it left the page at.
  after: number
  applied: boolean
  // What was before it is there still.
  kept: boolean
  // The revision that undid it, the last time.
  undoneAt: number | null
  // It is an undo.
  undo: boolean
  // The change it undid, when it is an undo: a purge takes the note that says it.
  undid: string | null
}

// Which revisions the text of each of these pages is. `is`: the one it has now, and those that one put back, as an undo of a
// Sleep asks it (wiki/undo-sleep.ts). `from`: those, and all that they were written over. Of a page that a purge left with no
// text at all, none.
type Page = { id: string; address: string; title: string; revision: number; status: string; empty: boolean }
type Lineage = { is: Set<number>; from: Set<number>; retired: boolean }
async function lineages(db: Ctx['db'], pages: Page[]): Promise<Map<string, Lineage>> {
  const back = new Map(
    (pages.length
      ? await db.query<{ page_id: string; revision: number; restores: number }>(
          'SELECT page_id, revision, restores FROM page_revisions WHERE page_id = ANY($1) AND restores IS NOT NULL',
          [pages.map((p) => p.id)],
        )
      : []
    ).map((r) => [`${r.page_id} ${r.revision}`, Number(r.restores)]),
  )
  return new Map(
    pages.map((p) => {
      const is = new Set<number>()
      const from = new Set<number>()
      let still = true
      for (let n = p.empty ? 0 : Number(p.revision); n > 0 && !from.has(n); ) {
        from.add(n)
        if (still) is.add(n)
        const to = back.get(`${p.id} ${n}`)
        if (to === undefined) still = false
        n = to ?? n - 1
      }
      return [p.id, { is, from, retired: p.status === 'retired' }]
    }),
  )
}

// Whether a change is in its page still. One undone is again when what undid it was undone in turn, by the Sleep or by
// anybody, or when a purge of what the undo put back left the page with its text (wiki/purge.ts): the page tells, for all of
// it may have been undone once more since. A page that it made and that was undone is no more, whatever its text is.
const stands = (p: Part, now: Lineage | undefined): boolean =>
  p.applied || (now !== undefined && (p.created ? !now.retired : now.from.has(p.after)))

// Of the parts of one page in a Sleep, those of its changes that stand. The undos of its own are none of them: what they
// undid says it.
function standing(parts: Part[], now: Lineage | undefined): Part[] {
  const its = new Set(parts.map((p) => p.change))
  const own = (p: Part) =>
    p.undo && ((p.undid !== null && its.has(p.undid)) || parts.some((x) => x.undoneAt === p.after))
  return parts.filter((p) => !own(p) && stands(p, now))
}

// Whether an undo of the Sleep would take back one that stands. It is applied; or it is there again as it left the page, which
// is what that undo looks for; or an undo of its own that is applied still brought it back, and goes first. One that somebody
// else brought back and that was written over since is left as it is.
function mayGo(p: Part, all: Part[], now: Lineage | undefined): boolean {
  if (p.applied || now?.is.has(p.after)) return true
  const undoOf = (x: Part | undefined) => all.find((u) => u.undo && u.after === x?.undoneAt)
  const again = undoOf(undoOf(p))
  return again !== undefined && mayGo(again, all, now)
}

export async function tellSleeps(
  ctx: Ctx,
  brain: Brain,
  role: Role,
  ids: string[],
): Promise<Map<string, SleepTold>> {
  const { db } = ctx
  if (ids.length === 0) return new Map()
  const rows = await db.query(
    `SELECT p.*, a.name AS account_name, u.name AS undone_name,
            (SELECT e.content FROM entries e WHERE e.session_id = p.session_id AND e.type = 'summary' AND e.state = 'active'
              ORDER BY e.created_at DESC, e.id DESC LIMIT 1) AS summary,
            (SELECT count(*)::int FROM wiki_changes c WHERE c.sleep_id = p.id) AS changes
       FROM sleeps p JOIN accounts a ON a.id = p.account_id LEFT JOIN accounts u ON u.id = p.undone_by
      WHERE p.id = ANY($1) AND p.brain_id = $2`,
    [ids, brain.id],
  )
  const parts = await db.query<Part>(
    `SELECT c.sleep_id AS sleep, c.id AS change, x.page_id AS page, x.created, x.revision_after AS after, x.state = 'applied' AS applied,
            x.undo_revision AS "undoneAt", l.kind = 'undo' AS undo,
            x.created OR (b.page_id IS NOT NULL AND b.purged_at IS NULL) AS kept,
            CASE WHEN l.kind = 'undo' THEN substr(r.note, length('undo of change ') + 1) END AS undid
       FROM wiki_changes c JOIN wiki_change_parts x ON x.change_id = c.id JOIN wiki_log l ON l.id = c.log_id
       LEFT JOIN page_revisions r ON r.page_id = x.page_id AND r.revision = x.revision_after
       LEFT JOIN page_revisions b ON b.page_id = x.page_id AND b.revision = x.revision_before
      WHERE c.sleep_id = ANY($1) ORDER BY c.sleep_order, x.part`,
    [ids],
  )
  const pages = new Map(
    (
      await db.query<Page>(
        `SELECT p.id, p.address, p.title, p.revision, p.status, r.purged_at IS NOT NULL AND r.restores IS NULL AS empty
           FROM pages p JOIN page_revisions r ON r.page_id = p.id AND r.revision = p.revision WHERE p.id = ANY($1)`,
        [[...new Set(rows.flatMap((r) => r.page_ids as string[]))]],
      )
    ).map((p) => [p.id, p]),
  )
  const undone = new Set(parts.filter((p) => !p.applied).map((p) => p.page))
  const now = await lineages(
    db,
    [...pages.values()].filter((p) => undone.has(p.id)),
  )
  const pairs = await db.query<{ sleep: string; status: string; person: boolean }>(
    `SELECT sleep_id AS sleep, status, decided_at IS NOT NULL AS person FROM relations
      WHERE brain_id = $2 AND sleep_id = ANY($1) AND kind = 'supersedes' AND status IN ('active', 'rejected')`,
    [ids, brain.id],
  )
  const waiting = await db.query<{ sleep: string; id: string }>(
    `SELECT sleep_id AS sleep, id FROM proposals WHERE sleep_id = ANY($1) AND status IN ('pending', 'partially_applied')
      ORDER BY created_at, id`,
    [ids],
  )
  const { undo } = await mayWithChanges(ctx, brain, role)
  return new Map(
    rows.map((r) => {
      const id = String(r.id)
      const its = parts.filter((p) => p.sleep === id)
      const there = new Map(
        (r.page_ids as string[]).map((page) => {
          const all = its.filter((p) => p.page === page)
          const left = standing(all, now.get(page))
          return [page, { left, goes: left.some((p) => p.kept && mayGo(p, all, now.get(page))) }]
        }),
      )
      const joined = pairs.filter((p) => p.sleep === id)
      return [
        id,
        {
          ...viewOf(r),
          summary: r.summary == null ? null : String(r.summary),
          changes: Number(r.changes),
          changedPages: [...there].flatMap(([page, { left }]) => {
            const p = pages.get(page)
            return p ? [{ address: p.address, title: p.title, undone: left.length === 0 }] : []
          }),
          joined: joined.length,
          separated: joined.filter((p) => p.status === 'rejected').length,
          waiting: waiting.filter((p) => p.sleep === id).map((p) => p.id),
          undoable:
            undo &&
            ([...there.values()].some((x) => x.goes) ||
              joined.some((p) => p.status === 'active' && !p.person)),
        },
      ]
    }),
  )
}

// The last one there was in a brain: not the one that somebody is doing now. One that nobody can go on with is.
export async function lastSleep(ctx: Ctx, brain: Brain, role: Role): Promise<SleepTold | null> {
  const r = await ctx.db.one<{ id: string }>(
    'SELECT id FROM sleeps WHERE brain_id = $1 AND id IS DISTINCT FROM $2 ORDER BY opened_at DESC LIMIT 1',
    [brain.id, await runningIn(ctx, brain.id)],
  )
  return r ? ((await tellSleeps(ctx, brain, role, [r.id])).get(r.id) ?? null) : null
}
