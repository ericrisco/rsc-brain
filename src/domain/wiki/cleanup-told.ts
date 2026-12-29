// What a curator is told of the permissions of a cleanup, or of a Sleep that was given one (spec
// rsc-brain-cleanup-with-permission, L8; plan §6): who gave each, how and with which words, what it covered and what became
// of it, and the pages that a merge of it protected. For many at once, always with the same few queries.
import { curates } from '../../auth/principal.ts'
import type { Ctx } from '../context.ts'

type Who = { id: string; name: string }
// A title is null when that text is gone, and so are the words when they are ''.
export type PermitTold = {
  id: string
  at: string
  by: Who
  how: 'asked' | 'told'
  scope: 'all' | 'some'
  words: string
  proposals: { id: string; title: string | null; outcome: 'approved' | 'returned' | 'waits' | null }[]
  pages: { address: string; title: string | null; outcome: 'changed' | null }[]
  // What the agent had read that says those words (seen-in.ts). Without a title, it is gone, or forgotten and this reader does
  // not curate its brain. Of a brain they do not see there is no sign at all: it would tell them that there is something.
  seenIn?: { kind: 'entry' | 'page'; id: string; title?: string; address?: string }
}
export type ProtectedTold = { address: string; title: string | null; by: Who | null }

// A purge leaves its mark where the text was.
const gone = (text: unknown) => text == null || String(text).includes('[purged]')
const titleOf = (text: unknown) => (gone(text) ? null : String(text))

export async function permitsTold(ctx: Ctx, sleeps: string[]): Promise<Map<string, PermitTold[]>> {
  const { db } = ctx
  const out = new Map<string, PermitTold[]>()
  const permits = await db.query(
    `SELECT c.*, a.name FROM cleanup_permits c JOIN accounts a ON a.id = c.account_id
      WHERE c.sleep_id = ANY($1) ORDER BY c.at, c.id`,
    [sleeps],
  )
  if (permits.length === 0) return out
  const items = await db.query(
    `SELECT i.permit_id, i.kind, i.target_id, i.outcome, g.address, CASE i.kind WHEN 'page' THEN g.title ELSE p.title END AS title
       FROM cleanup_permit_items i LEFT JOIN pages g ON i.kind = 'page' AND g.id = i.target_id
       LEFT JOIN proposals p ON i.kind = 'proposal' AND p.id = i.target_id
      WHERE i.permit_id = ANY($1) ORDER BY coalesce(p.created_at, g.created_at), i.target_id`,
    [permits.map((p) => p.id)],
  )
  const seen = await seenTold(ctx, [
    ...new Set(permits.flatMap((p) => (p.seen_in == null ? [] : [String(p.seen_in)]))),
  ])
  for (const p of permits) {
    const its = items.filter((i) => i.permit_id === p.id)
    const told: PermitTold = {
      id: String(p.id),
      at: (p.at as Date).toISOString(),
      by: { id: String(p.account_id), name: String(p.name) },
      how: p.how as PermitTold['how'],
      scope: p.scope as PermitTold['scope'],
      words: gone(p.words) ? '' : String(p.words),
      proposals: its.flatMap((i) =>
        i.kind === 'proposal'
          ? [{ id: String(i.target_id), title: titleOf(i.title), outcome: i.outcome as null }]
          : [],
      ),
      // One that is there no more has no address to go to.
      pages: its.flatMap((i) =>
        i.kind === 'page' && i.address != null
          ? [{ address: String(i.address), title: titleOf(i.title), outcome: i.outcome as null }]
          : [],
      ),
    }
    const seenIn = p.seen_in == null ? undefined : seen.get(String(p.seen_in))
    if (seenIn) told.seenIn = seenIn
    const sleep = String(p.sleep_id)
    out.set(sleep, [...(out.get(sleep) ?? []), told])
  }
  return out
}

// Each of these, with its title if whoever asks may read it: it may be of another brain than the cleanup.
async function seenTold(ctx: Ctx, ids: string[]): Promise<Map<string, NonNullable<PermitTold['seenIn']>>> {
  if (ids.length === 0) return new Map()
  // The role of whoever asks is their membership in the brains that their key reaches (roleIn): only those who curate one are
  // told anything here, and they do with a key that writes.
  const reach = curates(ctx.who)
  const rows = reach
    ? await ctx.db.query(
        `SELECT x.id, CASE WHEN NOT x.hidden OR m.role = 'curator' THEN x.title END AS title, x.address FROM (
             SELECT e.id, e.brain_id, e.title, NULL AS address, e.state = 'forgotten' AS hidden FROM entries e
              WHERE e.id = ANY($1)
             UNION ALL SELECT p.id, p.brain_id, p.title, p.address, false FROM pages p WHERE p.id = ANY($1)
           ) x JOIN memberships m ON m.brain_id = x.brain_id AND m.account_id = $2
         WHERE $3 OR x.brain_id = ANY($4)`,
        [ids, ctx.who.accountId, reach.all, reach.brainIds],
      )
    : []
  return new Map(
    rows.map((r) => {
      const [id, title] = [String(r.id), titleOf(r.title)]
      return [
        id,
        {
          kind: id.startsWith('pg_') ? 'page' : 'entry',
          id,
          ...(title === null ? {} : { title }),
          ...(title === null || r.address == null ? {} : { address: String(r.address) }),
        },
      ]
    }),
  )
}

// The pages that each protected, by the last change of it that does and still stands (`stands`, of a change and a page).
export async function protectedTold(
  ctx: Ctx,
  sleeps: string[],
  stands: (change: string, page: string) => boolean,
): Promise<Map<string, ProtectedTold[]>> {
  const rows = await ctx.db.query(
    `SELECT c.sleep_id, x.change_id, x.page_id, g.address, g.title, a.id AS by, a.name
       FROM cleanup_protection x JOIN wiki_changes c ON c.id = x.change_id JOIN pages g ON g.id = x.page_id
       LEFT JOIN accounts a ON a.id = x.protected_by
      WHERE c.sleep_id = ANY($1) AND x."on" ORDER BY c.sleep_order DESC`,
    [sleeps],
  )
  const out = new Map<string, Map<string, ProtectedTold>>()
  for (const r of rows) {
    const [sleep, page] = [String(r.sleep_id), String(r.page_id)]
    if (!stands(String(r.change_id), page)) continue
    const its = out.get(sleep) ?? new Map()
    out.set(sleep, its)
    if (!its.has(page))
      its.set(page, {
        address: String(r.address),
        title: titleOf(r.title),
        by: r.by == null ? null : { id: String(r.by), name: String(r.name) },
      })
  }
  return new Map([...out].map(([id, its]) => [id, [...its.values()].reverse()]))
}
