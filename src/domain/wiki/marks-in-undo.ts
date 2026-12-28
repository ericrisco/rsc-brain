// Whether undoing a change would take off what a person marked as fine (spec rsc-brain-health-for-agents, A1, A6): no
// «contradicts» link left between two pages said to disagree on purpose; two pages said to be different made one again; or
// a title, or a length, as a person did not see it. One answer for the undo, which refuses it to a key (undo.ts), and for
// the log, which does not offer it (pages.ts); worked out from what the change kept, without doing it.
// Where the links of the pair go in one page and come in another, it says that it would: a person undoes that.
import { type Ctx, personInWeb } from '../context.ts'
import { linksPutBack, type RestoreOp, type Settled } from './apply.ts'
import type { PartOfChange } from './corrected.ts'
import type { HealthKind } from './health-todo.ts'

// A part to undo. `keepsIncoming`: with «overwrite», which leaves the links into its page as they are.
export type Undoing = PartOfChange & { keepsIncoming?: boolean }

// For each undo (the parts undone together), what a person marked whose mark it would take off. None for a person in the web.
export async function marksInUndo<G extends Undoing[]>(
  ctx: Ctx,
  brainId: string,
  undos: G[],
): Promise<Map<G, Settled[]>> {
  const out = new Map<G, Settled[]>()
  if (personInWeb(ctx) || undos.length === 0) return out
  const add = (undo: G, m: Settled) => out.set(undo, [...(out.get(undo) ?? []), m])
  await inTexts(ctx, brainId, undos, add)
  await inLinks(ctx, brainId, undos, add)
  return out
}

type Add<G> = (undo: G, m: Settled) => void
const addressesBefore = (p: Undoing): string[] =>
  p.row.created ? [] : ((p.row.addresses_before as string[] | null) ?? [])
// The addresses an undo gives back to their pages (apply.ts, «restore»).
const ownersIn = (undo: Undoing[]) =>
  new Map(undo.flatMap((p) => addressesBefore(p).map((a) => [a, p.pageId] as const)))

// The marks of the pages themselves that hold now, and whether they would with the text each page goes back to; and the
// pairs said to be different, whether their mark holds or not, that would be one page again.
async function inTexts<G extends Undoing[]>(
  ctx: Ctx,
  brainId: string,
  undos: G[],
  add: Add<G>,
): Promise<void> {
  const parts = undos.flat().filter((p) => !p.row.created)
  const marks = await ctx.db.query(
    `SELECT m.ctid::text AS id, m.kind, m.page_id, m.other_page, m.chars, p.address AS a, q.address AS b,
            p.title AS title, q.title AS other_title, brain_mark_holds(m, p.title, p.body, q.title) AS holds,
            coalesce((SELECT a.page_id FROM page_addresses a WHERE a.brain_id = $1 AND a.address = p.address), p.id) AS at,
            coalesce((SELECT a.page_id FROM page_addresses a WHERE a.brain_id = $1 AND a.address = q.address), q.id) AS other_at
       FROM wiki_health_ok m JOIN pages p ON p.id = m.page_id LEFT JOIN pages q ON q.id = m.other_page
      WHERE m.brain_id = $1 AND m.key_name IS NULL AND m.kind IN ('long', 'orphans', 'similarTitles')
        AND (m.page_id = ANY($2) OR m.other_page = ANY($2)) AND (m.kind = 'similarTitles' OR brain_mark_holds(m, p.title, p.body, q.title))`,
    [brainId, parts.map((p) => p.pageId)],
  )
  if (marks.length === 0) return
  const marked = new Set(marks.flatMap((m) => [m.page_id, m.other_page]))
  const back = parts.filter((p) => marked.has(p.pageId))
  const was = new Map(
    (
      await ctx.db.query(
        `SELECT r.page_id, r.revision, r.title, length(r.body) AS chars
           FROM (SELECT DISTINCT * FROM unnest($1::text[], $2::int[])) x(page, revision)
                JOIN page_revisions r ON r.page_id = x.page AND r.revision = x.revision`,
        [back.map((p) => p.pageId), back.map((p) => p.row.revision_before)],
      )
    ).map((r) => [`${r.page_id} ${r.revision}`, { title: String(r.title), chars: Number(r.chars) }]),
  )
  for (const undo of undos) {
    const mine = new Map(undo.filter((p) => !p.row.created).map((p) => [p.pageId, p]))
    const owners = ownersIn(undo)
    const to = (page: unknown) => {
      const p = mine.get(String(page))
      return p && was.get(`${p.pageId} ${p.row.revision_before}`)
    }
    // Whether it goes back to being merged into that one: with no address of its own, and in its place.
    const into = (page: unknown, other: unknown) => {
      const p = mine.get(String(page))
      return p !== undefined && addressesBefore(p).length === 0 && p.row.superseded_by_before === other
    }
    for (const m of marks) {
      const [x, y] = [to(m.page_id), to(m.other_page)]
      const taken =
        m.kind === 'similarTitles'
          ? (m.holds &&
              [x?.title ?? m.title, y?.title ?? m.other_title].sort().join('\n') !==
                [m.title, m.other_title].sort().join('\n')) ||
            (m.at !== m.other_at &&
              (into(m.page_id, m.other_page) ||
                into(m.other_page, m.page_id) ||
                (owners.get(String(m.a)) ?? m.at) === (owners.get(String(m.b)) ?? m.other_at)))
          : x !== undefined && x.chars > Number(m.chars) * 1.25
      if (taken)
        add(undo, { kind: m.kind as HealthKind, a: String(m.a), b: m.b == null ? null : String(m.b) })
    }
  }
}

async function inLinks<G extends Undoing[]>(
  ctx: Ctx,
  brainId: string,
  undos: G[],
  add: Add<G>,
): Promise<void> {
  // The links that keep each mark, which are few.
  const links = await ctx.db.query<{ from: string; to: string; pair: string; a: string; b: string }>(
    `SELECT l.from_page AS "from", l.to_page AS "to", d.page_a || ' ' || d.page_b AS pair, p.address AS a, q.address AS b
       FROM wiki_debates d JOIN pages p ON p.id = d.page_a JOIN pages q ON q.id = d.page_b
            CROSS JOIN LATERAL (VALUES (d.page_a, d.page_b), (d.page_b, d.page_a)) x(f, t)
            JOIN page_links l ON l.from_page = x.f AND l.to_page = x.t AND l.kind = 'contradicts'
      WHERE d.brain_id = $1 AND d.key_name IS NULL`,
    [brainId],
  )
  if (links.length === 0) return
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
    // As the undo reads the links of a revision.
    const owners = ownersIn(undo)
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
    for (const m of taken.values()) add(undo, { kind: 'conflicts', ...m })
  }
}
