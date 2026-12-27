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
  applied: boolean
  // What was before it is there still.
  kept: boolean
  // The change it undid, when it is an undo.
  undid: string | null
}

// Of the parts of one page in a Sleep, in their order: those of its changes that are there still. One that the Sleep undid
// itself is not, unless that undo was undone in turn.
function standing(parts: Part[]): Part[] {
  const its = new Set(parts.map((p) => p.change))
  const stands = (p: Part): boolean => {
    const undo = parts.findLast((x) => x.undid === p.change)
    return undo ? !stands(undo) : p.applied
  }
  return parts.filter((p) => !(p.undid !== null && its.has(p.undid)) && stands(p))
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
    `SELECT c.sleep_id AS sleep, c.id AS change, x.page_id AS page, x.state = 'applied' AS applied,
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
      await db.query<{ id: string; address: string; title: string }>(
        'SELECT id, address, title FROM pages WHERE id = ANY($1)',
        [[...new Set(rows.flatMap((r) => r.page_ids as string[]))]],
      )
    ).map((p) => [p.id, p]),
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
        (r.page_ids as string[]).map((page) => [page, standing(its.filter((p) => p.page === page))]),
      )
      const joined = pairs.filter((p) => p.sleep === id)
      return [
        id,
        {
          ...viewOf(r),
          summary: r.summary == null ? null : String(r.summary),
          changes: Number(r.changes),
          changedPages: [...there].flatMap(([page, parts]) => {
            const p = pages.get(page)
            return p ? [{ address: p.address, title: p.title, undone: parts.length === 0 }] : []
          }),
          joined: joined.length,
          separated: joined.filter((p) => p.status === 'rejected').length,
          waiting: waiting.filter((p) => p.sleep === id).map((p) => p.id),
          undoable:
            undo &&
            ([...there.values()].some((parts) => parts.some((p) => p.kept)) ||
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
