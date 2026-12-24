// Whether undoing a change would take off what a person marked as a known debate (spec rsc-brain-health-for-agents, A1, A6):
// it would when no «contradicts» link is left between the two pages. One answer for the undo, which refuses it to a key
// (undo.ts), and for the log, which does not offer it (pages.ts); worked out from what the change kept, without doing it.
// Where the links of the pair go in one page and come in another, it says that it would: a person undoes that.
import type { Row } from '../../db/db.ts'
import { type Ctx, personInWeb } from '../context.ts'
import { linksPutBack, type RestoreOp } from './apply.ts'
import type { PartOfChange } from './corrected.ts'

// A part to undo. `keepsIncoming`: with «overwrite», which leaves the links into its page as they are.
export type Undoing = PartOfChange & { keepsIncoming?: boolean }
export type Marked = { a: string; b: string }

// For each undo (the parts undone together), the contradictions a person marked whose mark it would take off, by address.
// None for a person in the web.
export async function marksInUndo<G extends Undoing[]>(
  ctx: Ctx,
  brainId: string,
  undos: G[],
): Promise<Map<G, Marked[]>> {
  const out = new Map<G, Marked[]>()
  if (personInWeb(ctx) || undos.length === 0) return out
  // The links that keep each mark, which are few.
  const links = await ctx.db.query<{ from: string; to: string; pair: string; a: string; b: string }>(
    `SELECT l.from_page AS "from", l.to_page AS "to", d.page_a || ' ' || d.page_b AS pair, p.address AS a, q.address AS b
       FROM wiki_debates d JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b
            CROSS JOIN LATERAL (VALUES (d.page_a, d.page_b), (d.page_b, d.page_a)) x(f, t)
            JOIN page_links l ON l.from_page = x.f AND l.to_page = x.t AND l.kind = 'contradicts'
      WHERE d.brain_id = $1 AND d.key_name IS NULL`,
    [brainId],
  )
  if (links.length === 0) return out
  const starts = new Set(links.map((l) => l.from))

  // What the pages those links start from said they contradict, at the revision each undo goes back to.
  const back = undos.flat().filter((p) => !p.row.created && starts.has(p.pageId))
  const said = await ctx.db.query<{ page_id: string; revision: number; to: string }>(
    `SELECT r.page_id, r.revision, l ->> 'to' AS "to"
       FROM unnest($1::text[], $2::int[]) x(page, revision)
            JOIN page_revisions r ON r.page_id = x.page AND r.revision = x.revision
            CROSS JOIN LATERAL jsonb_array_elements(r.links) l WHERE l ->> 'kind' = 'contradicts'`,
    [back.map((p) => p.pageId), back.map((p) => p.row.revision_before)],
  )
  const now = new Map(
    (
      await ctx.db.query<{ address: string; page_id: string }>(
        'SELECT address, page_id FROM page_addresses WHERE brain_id = $1 AND address = ANY($2)',
        [brainId, [...new Set(said.map((x) => x.to))]],
      )
    ).map((r) => [r.address, r.page_id]),
  )

  for (const undo of undos) {
    const parts = new Map(undo.map((p) => [p.pageId, p]))
    const kept = (p: Row): string[] => (p.addresses_before as string[] | null) ?? []
    // The addresses the undo gives back to their pages, as it reads the links of a revision (apply.ts, «restore»).
    const owners = new Map(
      undo.flatMap((p) => (p.row.created ? [] : kept(p.row).map((a) => [a, p.pageId] as const))),
    )
    const goes = (l: { from: string; to: string }): boolean => {
      const from = parts.get(l.from)
      if (from)
        return (
          Boolean(from.row.created) ||
          !said.some(
            (x) =>
              x.page_id === l.from &&
              Number(x.revision) === Number(from.row.revision_before) &&
              (owners.get(x.to) ?? now.get(x.to)) === l.to,
          )
        )
      const to = parts.get(l.to)
      if (!to || to.keepsIncoming || to.row.created) return false
      const { gone } = linksPutBack(
        l.to,
        (to.row.links_in_before as RestoreOp['linksInBefore'] | null) ?? [],
        (to.row.links_in_after as RestoreOp['linksInAfter']) ?? null,
        to.changePages,
      )
      return gone.some((g) => g.fromPage === l.from && g.kind === 'contradicts')
    }
    const left = new Set(links.filter((l) => !goes(l)).map((l) => l.pair))
    const taken = new Map(links.filter((l) => !left.has(l.pair)).map((l) => [l.pair, { a: l.a, b: l.b }]))
    if (taken.size > 0) out.set(undo, [...taken.values()])
  }
  return out
}
